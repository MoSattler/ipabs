/**
 * The Audiobookshelf plugin against a pretend server, then end to end: a book
 * from the server merged onto a stand-in iPod, and its place kept in step both
 * ways. The end-to-end part needs the built helper and ffmpeg.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readDeviceRecord } from "../src/bun/ipod/device-file";
import { IpodHelper } from "../src/bun/ipod/helper";
import type { LibraryBook } from "../src/bun/library/audiobooks";
import { audiobookshelf } from "../src/bun/plugins/audiobookshelf";
import type { AbsProgress } from "../src/bun/plugins/audiobookshelf/client";
import type { Source } from "../src/bun/plugins/source";
import { Converter } from "../src/bun/sync/convert";
import { capsFor } from "../src/bun/sync/formats";
import { bookListening } from "../src/bun/sync/listening";
import { locate, planSync } from "../src/bun/sync/planner";
import { runSync } from "../src/bun/sync/syncer";
import { findProgram, run } from "../src/bun/tools";

const KEY = "the-right-key";
const HELPER = join(import.meta.dir, "..", "native", "build", "ipod-helper");
const ffmpeg = findProgram("ffmpeg");
const ready = existsSync(HELPER) && !!ffmpeg;

const audio = (ino: string, filename: string, duration: number, index: number) => ({
	index,
	ino,
	metadata: { filename, ext: ".mp3", size: 25_000 },
	duration,
	bitRate: 64_000,
	codec: "mp3",
	channels: 1,
});

/** A server with two books (one in two files, listed out of order) and an ebook without audio. */
const ITEMS = [
	{
		id: "li-one",
		mediaType: "book",
		updatedAt: 1000,
		media: {
			metadata: { title: "One File", authorName: "An Author" },
			duration: 30,
			size: 25_000,
			audioFiles: [audio("101", "one.mp3", 30, 1)],
			chapters: [],
		},
	},
	{
		id: "li-two",
		mediaType: "book",
		updatedAt: 2000,
		media: {
			metadata: { title: "Two Parts", authors: [{ name: "Other Author" }] },
			duration: 60,
			size: 50_000,
			audioFiles: [audio("202", "part 2.mp3", 30, 2), audio("201", "part 1.mp3", 30, 1)],
			chapters: [
				{ id: 0, start: 0, end: 30, title: "Opening" },
				{ id: 1, start: 30, end: 60, title: "Closing" },
			],
		},
	},
	{ id: "li-ebook", mediaType: "book", updatedAt: 3000, media: { metadata: { title: "Only an Ebook" }, audioFiles: [], chapters: [] } },
];

type Pretend = {
	url: string;
	progress: AbsProgress[];
	/** Leave audio files out of the listing, as a short listing does. */
	short: boolean;
	requests: string[];
	patches: { path: string; body: Record<string, unknown> }[];
	stop(): void;
};

function pretendServer(files: Record<string, string>): Pretend {
	const pretend = { progress: [], short: false, requests: [], patches: [] } as unknown as Pretend;
	const server = Bun.serve({
		port: 0,
		async fetch(request) {
			const url = new URL(request.url);
			const path = url.pathname;
			if (request.headers.get("authorization") !== `Bearer ${KEY}`) return new Response("Unauthorized", { status: 401 });
			pretend.requests.push(`${request.method} ${path}`);
			if (path === "/api/me") return Response.json({ id: "u1", username: "mo", mediaProgress: pretend.progress });
			if (path === "/api/libraries") {
				return Response.json({
					libraries: [
						{ id: "books", name: "Audiobooks", mediaType: "book" },
						{ id: "pods", name: "Podcasts", mediaType: "podcast" },
					],
				});
			}
			if (path === "/api/libraries/books/items") {
				const listed = ITEMS.map((item) => (pretend.short ? { ...item, media: { ...item.media, audioFiles: undefined, chapters: undefined } } : item));
				return Response.json({ results: url.searchParams.get("page") === "0" ? listed : [], total: ITEMS.length });
			}
			if (path === "/api/libraries/pods/items") return Response.json({ results: [], total: 0 });
			const item = path.match(/^\/api\/items\/([^/]+)$/);
			if (item) return Response.json(ITEMS.find((i) => i.id === item[1]));
			const file = path.match(/^\/api\/items\/[^/]+\/file\/([^/]+)\/download$/);
			if (file) return files[file[1]] ? new Response(Bun.file(files[file[1]])) : new Response("Not found", { status: 404 });
			if (/^\/api\/items\/[^/]+\/cover$/.test(path)) return new Response("Not found", { status: 404 });
			const progress = path.match(/^\/api\/me\/progress\/(.+)$/);
			if (progress && request.method === "PATCH") {
				pretend.patches.push({ path: progress[1], body: (await request.json()) as Record<string, unknown> });
				return new Response("OK");
			}
			return new Response("Not found", { status: 404 });
		},
	});
	// The same object the server reads, so tests can change what it answers.
	return Object.assign(pretend, { url: `http://127.0.0.1:${server.port}`, stop: () => server.stop(true) });
}

let root = "";
let files: Record<string, string> = {};
let server: Pretend;

const source = (name: string): Source => {
	const cacheDir = join(root, name);
	mkdirSync(cacheDir, { recursive: true });
	return audiobookshelf.create({ url: server.url, apiKey: KEY }, { cacheDir, dataDir: join(root, `${name}-data`) });
};

beforeAll(async () => {
	root = mkdtempSync(join(tmpdir(), "ipabs-abs-"));
	files = { "101": join(root, "one.mp3"), "201": join(root, "part1.mp3"), "202": join(root, "part2.mp3") };
	for (const [ino, path] of Object.entries(files)) {
		if (ffmpeg) {
			await run([ffmpeg, "-loglevel", "error", "-y", "-f", "lavfi", "-i", `sine=frequency=${300 + Number(ino)}:duration=30`, "-c:a", "libmp3lame", "-b:a", "64k", path]);
		} else {
			writeFileSync(path, `audio ${ino}`);
		}
	}
	server = pretendServer(files);
}, 60_000);

afterAll(() => {
	server?.stop();
	if (root) rmSync(root, { recursive: true, force: true });
});

describe("Audiobookshelf plugin", () => {
	test("checking the settings names the account, and a wrong key is refused", async () => {
		expect(await audiobookshelf.check({ url: server.url, apiKey: KEY })).toBe(`mo on ${new URL(server.url).host}`);
		await expect(audiobookshelf.check({ url: server.url, apiKey: "wrong" })).rejects.toThrow("didn't accept that API key");
	});

	test("lists the books with audio, their files in order, chapters and place", async () => {
		server.progress = [{ libraryItemId: "li-two", episodeId: null, currentTime: 10, duration: 60, isFinished: false, lastUpdate: 1 }];
		const abs = source("listing");
		await abs.refresh();
		const books = abs.catalog().books;
		expect(books.map((book) => book.title)).toEqual(["One File", "Two Parts"]);
		const two = books[1];
		expect(two).toMatchObject({
			id: "abs-li-two",
			key: "book:abs:li-two",
			source: "audiobookshelf",
			author: "Other Author",
			files: ["201.mp3", "202.mp3"],
			durationMs: 60_000,
			listening: { positionMs: 10_000, finished: false },
		});
		expect(two.chapters.map((chapter) => chapter.title)).toEqual(["Opening", "Closing"]);
		expect(books[0].listening).toBeNull();
	});

	test("a short listing is filled in from each book's details, and an unchanged book isn't asked for twice", async () => {
		server.short = true;
		try {
			const abs = source("short");
			server.requests = [];
			await abs.refresh();
			expect(abs.catalog().books.find((book) => book.title === "Two Parts")?.files).toEqual(["201.mp3", "202.mp3"]);
			expect(server.requests.filter((r) => r.startsWith("GET /api/items/"))).toHaveLength(3);

			server.requests = [];
			await abs.refresh();
			expect(server.requests.filter((r) => r.startsWith("GET /api/items/"))).toHaveLength(1); // only the ebook, which isn't kept
		} finally {
			server.short = false;
		}
	});

	test("downloads a book's files in order, once", async () => {
		const abs = source("downloads");
		await abs.refresh();
		const book = abs.catalog().books.find((b) => b.title === "Two Parts") as LibraryBook;
		server.requests = [];
		const paths = await abs.files({ kind: "audiobook", book });
		expect(paths.map((path) => path.split("/").pop())).toEqual(["001-201.mp3", "002-202.mp3"]);
		expect(server.requests).toEqual(["GET /api/items/li-two/file/201/download", "GET /api/items/li-two/file/202/download"]);
		await abs.files({ kind: "audiobook", book });
		expect(server.requests).toHaveLength(2);
	});

	test("sends a place to the server in seconds", async () => {
		const abs = source("progress");
		await abs.refresh();
		const book = abs.catalog().books.find((b) => b.title === "Two Parts") as LibraryBook;
		server.patches = [];
		await abs.saveListening?.({ kind: "audiobook", book }, { played: false, positionMs: 45_000 });
		expect(server.patches).toEqual([{ path: "li-two", body: { currentTime: 45, duration: 60, isFinished: false, progress: 0.75 } }]);
		expect(abs.catalog().books.find((b) => b.title === "Two Parts")?.listening).toEqual({ positionMs: 45_000, finished: false });
	});
});

describe.skipIf(!ready)("an Audiobookshelf book on a stand-in iPod", () => {
	const helper = new IpodHelper(HELPER);
	let ipod = "";
	let abs: Source;
	let converter: Converter;
	const wanted = new Set(["abs-li-two"]);

	const sync = async () => {
		const list = await helper.list(ipod);
		const record = readDeviceRecord(ipod);
		const library = abs.catalog();
		const presence = locate(list.tracks, record, library);
		const plan = planSync(library, { albums: new Set(), books: wanted, episodes: () => new Set() }, presence, capsFor("Video (1st Gen.)"));
		const info = await helper.info(ipod);
		const outcome = await runSync(plan, {
			helper,
			converter,
			sourceOf: (id) => (id === abs.id ? abs : undefined),
			artDir: join(root, "art"),
			planPath: join(root, "plan.json"),
			mountpoint: ipod,
			freeBytes: info.freeBytes ?? 0,
			record,
			onProgress: () => {},
		});
		const after = await helper.list(ipod);
		return { plan, outcome, track: after.tracks.find((t) => t.title === "Two Parts"), after };
	};

	beforeAll(async () => {
		ipod = join(root, "ipod");
		mkdirSync(ipod);
		await run([HELPER, "init", ipod, "MA147"]);
		converter = new Converter(ffmpeg!, findProgram("ffprobe"), join(root, "converted"), process.platform === "darwin");
		abs = source("e2e");
	});

	test("the book is merged with the server's chapters and starts where the server has you", async () => {
		server.progress = [{ libraryItemId: "li-two", episodeId: null, currentTime: 10, duration: 60, isFinished: false, lastUpdate: 1 }];
		await abs.refresh();
		const { plan, outcome, track } = await sync();
		expect(plan.adds.map((add) => add.kind === "audiobook" && add.merge)).toEqual([true]);
		expect(outcome.failed).toBe(0);
		expect(track?.chapters.map((chapter) => chapter.title)).toEqual(["Opening", "Closing"]);
		expect(track?.bookmarkMs).toBe(10_000);
		expect(Object.values(readDeviceRecord(ipod).listening ?? {})).toEqual([{ positionMs: 10_000, finished: false }]);
	}, 120_000);

	test("a place that moved on the server moves the iPod at the next sync", async () => {
		server.progress = [{ libraryItemId: "li-two", episodeId: null, currentTime: 40, duration: 60, isFinished: false, lastUpdate: 2 }];
		await abs.refresh();
		const { plan, track } = await sync();
		expect(plan.updates).toEqual([expect.objectContaining({ bookmarkMs: 40_000 })]);
		expect(track?.bookmarkMs).toBe(40_000);
	}, 60_000);

	test("a place that moved on the iPod goes to the server", async () => {
		const before = (await helper.list(ipod)).tracks.find((t) => t.title === "Two Parts")!;
		// As if the book were played on the iPod.
		await helper.apply(ipod, { add: [], remove: [], update: [{ dbid: before.dbid, bookmarkMs: 55_000 }] }, join(root, "listen.json"), () => {});
		const list = await helper.list(ipod);
		const { toSources } = bookListening(abs.catalog().books, locate(list.tracks, readDeviceRecord(ipod), abs.catalog()));
		expect(toSources.map((change) => change.spot)).toEqual([{ positionMs: 55_000, finished: false }]);

		server.patches = [];
		for (const { book, spot } of toSources) await abs.saveListening?.({ kind: "audiobook", book }, { played: spot.finished, positionMs: spot.positionMs });
		expect(server.patches.map((patch) => patch.body.currentTime)).toEqual([55]);
	}, 60_000);
});
