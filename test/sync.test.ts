/**
 * End to end against a stand-in iPod: a folder the helper sets up with
 * libgpod, as an iPod Video (whose database needs no signature). Needs the
 * built helper (`hutch run native`) and ffmpeg; skipped without them.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readDeviceRecord } from "../src/bun/ipod/device-file";
import { IpodHelper } from "../src/bun/ipod/helper";
import { AudiobookLibrary } from "../src/bun/library/audiobooks";
import { type LibraryTrack, MusicLibrary } from "../src/bun/library/music";
import type { Source } from "../src/bun/plugins/source";
import { defaultRule, wantedEpisodeIds } from "../src/bun/podcasts/rules";
import { PodcastStore } from "../src/bun/podcasts/store";
import { Converter } from "../src/bun/sync/convert";
import { capsFor } from "../src/bun/sync/formats";
import { type Library, locate, planSync, type Wants } from "../src/bun/sync/planner";
import { runSync } from "../src/bun/sync/syncer";
import { findProgram, run } from "../src/bun/tools";

const HELPER = join(import.meta.dir, "..", "native", "build", "ipod-helper");
const ffmpeg = findProgram("ffmpeg");
const ready = existsSync(HELPER) && !!ffmpeg;

let root = "";
const tone = async (out: string, seconds: number, tags: Record<string, string>, codec: string[]) => {
	const meta = Object.entries(tags).flatMap(([key, value]) => ["-metadata", `${key}=${value}`]);
	await run([ffmpeg!, "-loglevel", "error", "-y", "-f", "lavfi", "-i", `sine=frequency=440:duration=${seconds}`, ...meta, ...codec, out]);
};

describe.skipIf(!ready)("sync to a stand-in iPod", () => {
	const helper = new IpodHelper(HELPER);
	let ipod = "";
	let music: MusicLibrary;
	let books: AudiobookLibrary;
	let podcasts: PodcastStore;
	let converter: Converter;
	const wanted = { albums: new Set<string>(), books: new Set<string>() };
	const wants = (): Wants => ({ ...wanted, episodes: (show) => wantedEpisodeIds(show, defaultRule(show), new Set()) });
	/** Sources a test adds, as a connected plugin would be. */
	const plugins: Source[] = [];
	const sources = (): Source[] => [music, books, podcasts, ...plugins];
	const library = (): Library => {
		const catalogs = sources().map((source) => source.catalog());
		return { tracks: catalogs.flatMap((c) => c.tracks), books: catalogs.flatMap((c) => c.books), shows: catalogs.flatMap((c) => c.shows) };
	};

	beforeAll(async () => {
		root = mkdtempSync(join(tmpdir(), "ipabs-test-"));
		ipod = join(root, "ipod");
		mkdirSync(ipod);
		await run([HELPER, "init", ipod, "MA147"]);

		const album = join(root, "music", "Test Artist", "Test Album");
		mkdirSync(album, { recursive: true });
		const albumTags = { artist: "Test Artist", album_artist: "Test Artist", album: "Test Album" };
		await tone(join(album, "01 One.mp3"), 3, { ...albumTags, title: "One", track: "1/2" }, ["-c:a", "libmp3lame", "-b:a", "128k"]);
		await tone(join(album, "02 Two.flac"), 3, { ...albumTags, title: "Two", track: "2/2" }, ["-c:a", "flac"]);

		const book = join(root, "books", "Book A");
		mkdirSync(book, { recursive: true });
		const bookTags = { artist: "An Author", album: "Book A" };
		await tone(join(book, "01.mp3"), 4, { ...bookTags, title: "Part 1" }, ["-c:a", "libmp3lame", "-b:a", "64k"]);
		await tone(join(book, "02.mp3"), 4, { ...bookTags, title: "Part 2" }, ["-c:a", "libmp3lame", "-b:a", "64k"]);

		const data = join(root, "data");
		music = new MusicLibrary(join(data, "music.json"), () => [join(root, "music")]);
		books = new AudiobookLibrary(join(data, "books.json"), () => [join(root, "books")]);
		podcasts = new PodcastStore(join(data, "podcasts.json"), join(data, "episodes"));
		converter = new Converter(ffmpeg!, findProgram("ffprobe"), join(data, "converted"), process.platform === "darwin");
		await music.refresh();
		await books.refresh();
	}, 60_000);

	afterAll(() => {
		if (root) rmSync(root, { recursive: true, force: true });
	});

	const sync = async (ipodHelper = helper) => {
		const list = await helper.list(ipod);
		const record = readDeviceRecord(ipod);
		const presence = locate(list.tracks, record, library());
		const plan = planSync(library(), wants(), presence, capsFor("Video (1st Gen.)"));
		const phases: string[] = [];
		const outcome = await runSync(plan, {
			helper: ipodHelper,
			converter,
			sourceOf: (id) => sources().find((source) => source.id === id),
			artDir: join(root, "data", "art"),
			planPath: join(root, "data", "plan.json"),
			mountpoint: ipod,
			record,
			onProgress: (progress) => phases.push(progress.phase),
		});
		return { plan, outcome, phases, list: await helper.list(ipod) };
	};

	test("scans the album and the book", () => {
		expect(music.all().map((track) => track.title).sort()).toEqual(["One", "Two"]);
		expect(books.all()).toHaveLength(1);
		expect(books.all()[0].files).toHaveLength(2);
	});

	test("a sync that doesn't fit stops before anything is copied", async () => {
		wanted.albums.add(music.all()[0].albumId);
		wanted.books.add(books.all()[0].id);
		// Room for the files, but not for saving the database with them.
		const nearlyFull = Object.assign(Object.create(helper), {
			info: async (mountpoint: string) => ({ ...(await helper.info(mountpoint)), freeBytes: 1_000_000 }),
		}) as IpodHelper;
		await expect(sync(nearlyFull)).rejects.toThrow(/doesn't fit on the iPod. Unpick at least \d+ MB/);
		expect((await helper.list(ipod)).tracks).toHaveLength(0);
	}, 120_000);

	test("adds picked music and books, converting FLAC and merging the book", async () => {
		const { plan, outcome, phases, list } = await sync();
		expect(plan.adds).toHaveLength(3);
		expect(outcome.failed).toBe(0);
		// It isn't over when the copies are: last comes waiting for the iPod to take everything.
		expect(phases).toContain("copying");
		expect(phases.at(-1)).toBe("writing");

		const two = list.tracks.find((track) => track.title === "Two")!;
		expect(two.filetype).toBe("Apple Lossless audio file");
		const book = list.tracks.find((track) => track.kind === "audiobook")!;
		expect(book.rememberPosition).toBe(true);
		expect(book.skipShuffle).toBe(true);
		expect(book.chapters.map((chapter) => chapter.title)).toEqual(["Part 1", "Part 2"]);
		expect(Object.keys(readDeviceRecord(ipod).items)).toHaveLength(3);
	}, 120_000);

	test("a second sync changes nothing", async () => {
		const { plan } = await sync();
		expect(plan.adds).toHaveLength(0);
		expect(plan.removes).toHaveLength(0);
	}, 60_000);

	test("unpicking an album removes only its tracks", async () => {
		wanted.albums.clear();
		const { plan, list } = await sync();
		expect(plan.removes).toHaveLength(2);
		expect(list.tracks.map((track) => track.kind)).toEqual(["audiobook"]);
		expect(Object.keys(readDeviceRecord(ipod).items)).toHaveLength(1);
	}, 60_000);

	test("tracks another app added are matched, never removed", async () => {
		// A track that isn't in the device record, as if Finder had put it there.
		const file = join(root, "other.mp3");
		await tone(file, 2, { title: "Other", artist: "Someone", album: "Elsewhere" }, ["-c:a", "libmp3lame"]);
		const planFile = join(root, "data", "other-plan.json");
		writeFileSync(planFile, "{}");
		await helper.apply(
			ipod,
			{ add: [{ file, kind: "music", title: "Other", artist: "Someone", album: "Elsewhere", filetype: "MPEG audio file", durationMs: 2000, bitrate: 128, sampleRate: 44100 }], remove: [], update: [] },
			planFile,
			() => {},
		);
		const { plan, list } = await sync();
		expect(plan.removes).toHaveLength(0);
		expect(list.tracks.some((track) => track.title === "Other")).toBe(true);
	}, 60_000);

	test("a plugin's track is fetched through its source", async () => {
		const file = join(root, "server-download.mp3");
		await tone(file, 2, { title: "Tags in the file" }, ["-c:a", "libmp3lame", "-b:a", "128k"]);
		const track: LibraryTrack = {
			codec: "mpeg 1 layer 3",
			container: "mpeg",
			sampleRate: 44100,
			bitsPerSample: null,
			channels: 1,
			bitrate: 128,
			durationMs: 2000,
			lossless: false,
			key: "track:server:1",
			source: "server",
			path: "server://songs/1",
			size: 32_000,
			mtimeMs: 0,
			title: "From the Server",
			artist: "Server Artist",
			album: "Server Album",
			albumArtist: "Server Artist",
			albumId: "album:server:1",
			genre: null,
			composer: null,
			trackNumber: 1,
			trackCount: 1,
			discNumber: 1,
			discCount: 1,
			year: null,
			compilation: false,
		};
		const fetched: string[] = [];
		plugins.push({
			id: "server",
			catalog: () => ({ tracks: [track], books: [], shows: [] }),
			refresh: async () => {},
			files: async (item) => {
				if (item.kind === "music") fetched.push(item.track.path);
				return [file];
			},
			artwork: async () => null,
		});
		wanted.albums.add(track.albumId);

		const { plan, outcome, list } = await sync();
		expect(plan.adds.map((add) => add.key)).toEqual(["track:server:1"]);
		expect(outcome.failed).toBe(0);
		expect(fetched).toEqual(["server://songs/1"]);
		expect(list.tracks.find((t) => t.title === "From the Server")?.artist).toBe("Server Artist");
		expect(Object.values(readDeviceRecord(ipod).items).map((item) => item.key)).toContain("track:server:1");
	}, 60_000);
});
