/**
 * The Navidrome plugin against a pretend Subsonic server, the planner's
 * playlists and plays, then end to end: a playlist from the server kept on a
 * stand-in iPod. The end-to-end part needs the built helper and ffmpeg.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readDeviceRecord } from "../src/bun/ipod/device-file";
import { type HelperTrack, IpodHelper } from "../src/bun/ipod/helper";
import type { LibraryTrack } from "../src/bun/library/music";
import { PluginHost } from "../src/bun/plugins/host";
import { navidrome, toTrack } from "../src/bun/plugins/navidrome";
import type { SubsonicSong } from "../src/bun/plugins/navidrome/client";
import type { Source } from "../src/bun/plugins/source";
import { Converter } from "../src/bun/sync/convert";
import { capsFor } from "../src/bun/sync/formats";
import { type Library, locate, type Presence, planSync } from "../src/bun/sync/planner";
import { newPlays } from "../src/bun/sync/plays";
import { runSync } from "../src/bun/sync/syncer";
import { findProgram, run } from "../src/bun/tools";

const HELPER = join(import.meta.dir, "..", "native", "build", "ipod-helper");
const ffmpeg = findProgram("ffmpeg");
const ready = existsSync(HELPER) && !!ffmpeg;

const song = (id: string, title: string, more: Partial<SubsonicSong> = {}): SubsonicSong => ({
	id,
	title,
	album: "Server Album",
	albumId: "al-1",
	artist: "Server Artist",
	track: Number(id.replace(/\D/g, "")) || 1,
	suffix: "mp3",
	duration: 2,
	bitRate: 128,
	samplingRate: 44100,
	channelCount: 1,
	size: 32_000,
	coverArt: "al-1",
	...more,
});

type Pretend = {
	url: string;
	songs: SubsonicSong[];
	playlist: string[];
	starred: string[];
	/** Make the empty search find nothing, as some servers do. */
	noEmptySearch: boolean;
	scrobbles: { id: string; time: number }[];
	calls: string[];
	/** The forms of the downloads asked for. */
	downloads: URLSearchParams[];
	/** Answer like a server from before API keys, which wants a username. */
	old: boolean;
	/** Every request's address query: the key must never be in one. */
	queries: string[];
	stop(): void;
};

const KEY = "nds_theRightKey0123456789";

function pretendServer(files: Record<string, string>): Pretend {
	const pretend = { songs: [], playlist: [], starred: [], noEmptySearch: false, scrobbles: [], calls: [], downloads: [], old: false, queries: [] } as unknown as Pretend;
	const ok = (body: Record<string, unknown> = {}) => Response.json({ "subsonic-response": { status: "ok", version: "1.16.1", type: "navidrome", ...body } });
	const failed = (code: number, message: string) => Response.json({ "subsonic-response": { status: "failed", error: { code, message } } });
	const server = Bun.serve({
		port: 0,
		async fetch(request) {
			const url = new URL(request.url);
			pretend.queries.push(url.search);
			// Form posts, as OpenSubsonic's formPost allows.
			const q = new URLSearchParams(request.method === "POST" ? await request.text() : url.search);
			const method = url.pathname.replace("/rest/", "");
			if (pretend.old && !q.has("u")) return failed(10, "Required parameter is missing: u");
			if (["u", "p", "t", "s"].some((name) => q.has(name))) return failed(43, "Multiple conflicting authentication mechanisms provided");
			if (q.get("apiKey") !== KEY) return failed(44, "Invalid API key");
			pretend.calls.push(method);
			const byId = (id: string) => pretend.songs.find((s) => s.id === id)!;
			switch (method) {
				case "tokenInfo":
					return ok({ tokenInfo: { username: "mo" } });
				case "search3": {
					const offset = Number(q.get("songOffset"));
					const count = Number(q.get("songCount"));
					const songs = pretend.noEmptySearch && q.get("query") === "" ? [] : pretend.songs.slice(offset, offset + count);
					return ok({ searchResult3: { song: songs } });
				}
				case "getAlbumList2":
					return ok({ albumList2: { album: Number(q.get("offset")) === 0 ? [{ id: "al-1" }] : [] } });
				case "getAlbum":
					return ok({ album: { id: "al-1", song: pretend.songs } });
				case "getPlaylists":
					return ok({ playlists: { playlist: [{ id: "pl-1", name: "Road Trip", songCount: pretend.playlist.length }] } });
				case "getPlaylist":
					return ok({ playlist: { id: "pl-1", name: "Road Trip", entry: pretend.playlist.map(byId) } });
				case "getStarred2":
					return ok({ starred2: { song: pretend.starred.map(byId) } });
				case "download": {
					pretend.downloads.push(q);
					const file = files[q.get("id") ?? ""];
					return file ? new Response(Bun.file(file)) : ok({ status: "failed", error: { code: 70, message: "Not found" } });
				}
				case "getCoverArt":
					return new Response("Not found", { status: 404 });
				case "scrobble":
					pretend.scrobbles.push({ id: q.get("id") ?? "", time: Number(q.get("time")) });
					return ok();
				default:
					return Response.json({ "subsonic-response": { status: "failed", error: { code: 0, message: "Unknown" } } });
			}
		},
	});
	return Object.assign(pretend, { url: `http://127.0.0.1:${server.port}`, stop: () => server.stop(true) });
}

let root = "";
let files: Record<string, string> = {};
let server: Pretend;

const source = (name: string): Source => {
	const cacheDir = join(root, name);
	mkdirSync(cacheDir, { recursive: true });
	return navidrome.create({ url: server.url }, { apiKey: KEY }, { cacheDir, dataDir: join(root, `${name}-data`), saveCredentials: async () => {} });
};

beforeAll(async () => {
	root = mkdtempSync(join(tmpdir(), "ipabs-navidrome-"));
	files = { s1: join(root, "s1.mp3"), s2: join(root, "s2.mp3"), s3: join(root, "s3.mp3") };
	for (const [id, path] of Object.entries(files)) {
		if (ffmpeg) await run([ffmpeg, "-loglevel", "error", "-y", "-f", "lavfi", "-i", `sine=frequency=${400 + id.length * 50}:duration=2`, "-c:a", "libmp3lame", "-b:a", "128k", path]);
		else writeFileSync(path, `audio ${id}`);
	}
	server = pretendServer(files);
	server.songs = [song("s1", "First"), song("s2", "Second"), song("s3", "Third"), song("v1", "A Video", { isVideo: true })];
	server.playlist = ["s3", "s1"];
	server.starred = ["s2"];
}, 60_000);

afterAll(() => {
	server?.stop();
	if (root) rmSync(root, { recursive: true, force: true });
});

describe("Navidrome plugin", () => {
	test("signing in names the account and keeps the API key; a wrong key is refused", async () => {
		expect(await navidrome.signIn({ url: server.url, apiKey: KEY })).toEqual({ account: `mo on ${new URL(server.url).host}`, credentials: { apiKey: KEY } });
		await expect(navidrome.signIn({ url: server.url, apiKey: "nds_wrong" })).rejects.toThrow("didn't accept that API key");
	});

	test("a server from before API keys is asked to update", async () => {
		server.old = true;
		try {
			await expect(navidrome.signIn({ url: server.url, apiKey: KEY })).rejects.toThrow("Update it to 0.65 or later.");
		} finally {
			server.old = false;
		}
	});

	test("the key travels in a form, never in an address", async () => {
		server.queries = [];
		const nd = source("form");
		await nd.refresh();
		await nd.files({ kind: "music", track: nd.catalog().tracks[1] });
		expect(server.queries.length).toBeGreaterThan(3);
		expect(server.queries.every((query) => query === "")).toBe(true);
	});

	test("lists the songs, its playlists and the starred ones as a playlist", async () => {
		const nd = source("listing");
		await nd.refresh();
		const { tracks, playlists } = nd.catalog();
		expect(tracks.map((t) => t.title)).toEqual(["First", "Second", "Third"]);
		expect(tracks[0]).toMatchObject({ key: "track:navidrome:s1", source: "navidrome", albumId: "album:navidrome:al-1", codec: "mp3", path: "s1" });
		expect(playlists?.map((p) => [p.name, p.trackKeys])).toEqual([
			["Starred", ["track:navidrome:s2"]],
			["Road Trip", ["track:navidrome:s3", "track:navidrome:s1"]],
		]);
	});

	test("a server whose empty search finds nothing is listed album by album", async () => {
		server.noEmptySearch = true;
		try {
			const nd = source("by-album");
			await nd.refresh();
			expect(nd.catalog().tracks).toHaveLength(3);
			expect(server.calls).toContain("getAlbum");
		} finally {
			server.noEmptySearch = false;
		}
	});

	test("file types say which codec a song is in", () => {
		expect(toTrack(song("a", "a", { suffix: "flac", bitDepth: 24, samplingRate: 96000 }))).toMatchObject({ codec: "flac", lossless: true, sampleRate: 96000 });
		expect(toTrack(song("b", "b", { suffix: "m4a", bitDepth: 16 }))).toMatchObject({ codec: "alac", lossless: true });
		expect(toTrack(song("c", "c", { suffix: "m4a" }))).toMatchObject({ codec: "aac", lossless: false });
		expect(toTrack(song("d", "d", { suffix: "aiff", bitDepth: 16 }))).toMatchObject({ codec: "pcm", container: "aiff" });
	});

	test("downloads a song once, and a server error isn't taken for the file", async () => {
		const nd = source("downloads");
		await nd.refresh();
		const first = nd.catalog().tracks[0];
		server.calls = [];
		await nd.files({ kind: "music", track: first });
		await nd.files({ kind: "music", track: first });
		expect(server.calls.filter((c) => c === "download")).toHaveLength(1);
		// The original file, whatever the key's player transcodes to.
		expect(server.downloads.at(-1)?.get("format")).toBe("raw");

		const missing: LibraryTrack = { ...first, path: "gone", key: "track:navidrome:gone" };
		await expect(nd.files({ kind: "music", track: missing })).rejects.toThrow("didn't hand over the file");
	});

	test("connected through the plugin host, its playlists reach the library", async () => {
		const memory = new Map<string, string>();
		const host = new PluginHost([], [navidrome], {
			configPath: join(root, "host", "plugins.json"),
			secrets: {
				get: async (plugin, field) => memory.get(`${plugin}.${field}`) ?? null,
				set: async (plugin, field, value) => void memory.set(`${plugin}.${field}`, value),
				delete: async (plugin, field) => void memory.delete(`${plugin}.${field}`),
			},
			cacheDir: join(root, "host", "cache"),
			dataDir: join(root, "host", "data"),
			onChange: () => {},
		});
		await host.connect("navidrome", { url: server.url, apiKey: KEY });
		expect(memory.get("navidrome.credentials")).toBe(JSON.stringify({ apiKey: KEY }));
		expect(host.library().playlists?.map((playlist) => playlist.name)).toEqual(["Starred", "Road Trip"]);
		expect(host.library().tracks).toHaveLength(3);
	});

	test("plays go back as scrobbles, one per play", async () => {
		const nd = source("plays");
		await nd.refresh();
		server.scrobbles = [];
		await nd.savePlays?.(nd.catalog().tracks[0], { count: 2, lastPlayedAt: 1_000_000 });
		expect(server.scrobbles).toEqual([
			{ id: "s1", time: 1_000_000 },
			{ id: "s1", time: 998_000 },
		]);
	});
});

describe("plays on the iPod", () => {
	const track = (key: string, source = "navidrome") => ({ key, source }) as LibraryTrack;
	const onDevice = (dbid: string, playCount: number) => ({ dbid, playCount, lastPlayed: 500 }) as HelperTrack;
	const presence = (tracks: Record<string, HelperTrack>): Presence => ({ byKey: new Map(Object.entries(tracks)), managed: new Map(), agreed: new Map() });
	const library = (tracks: LibraryTrack[]): Library => ({ tracks, books: [], shows: [] });
	const takes = (id: string) => id === "navidrome";

	test("a track seen for the first time is counted, not sent", () => {
		expect(newPlays(library([track("a")]), presence({ a: onDevice("1", 7) }), {}, takes)).toEqual({ plays: [], counted: [{ dbid: "1", count: 7 }] });
	});

	test("plays since the last count are sent", () => {
		const result = newPlays(library([track("a")]), presence({ a: onDevice("1", 9) }), { "1": 7 }, takes);
		expect(result.plays).toEqual([{ track: track("a"), dbid: "1", count: 2, lastPlayedAt: 500_000, total: 9 }]);
	});

	test("sources that don't take plays, and tracks not on the iPod, are left out", () => {
		const result = newPlays(library([track("a", "music-folders"), track("b")]), presence({ a: onDevice("1", 3) }), { "1": 1 }, takes);
		expect(result).toEqual({ plays: [], counted: [] });
	});
});

describe.skipIf(!ready)("a Navidrome playlist on a stand-in iPod", () => {
	const helper = new IpodHelper(HELPER);
	let ipod = "";
	let nd: Source;
	let converter: Converter;
	const wantedPlaylists = new Set(["navidrome-pl-1"]);

	const sync = async () => {
		const list = await helper.list(ipod);
		const record = readDeviceRecord(ipod);
		const library = nd.catalog();
		const presence = locate(list.tracks, record, library, list.playlists);
		const plan = planSync(library, { albums: new Set(), books: new Set(), episodes: () => new Set(), playlists: wantedPlaylists }, presence, capsFor("Video (1st Gen.)"));
		const info = await helper.info(ipod);
		const outcome = await runSync(plan, {
			helper,
			converter,
			sourceOf: (id) => (id === nd.id ? nd : undefined),
			artDir: join(root, "art"),
			planPath: join(root, "plan.json"),
			mountpoint: ipod,
			freeBytes: info.freeBytes ?? 0,
			record,
			onProgress: () => {},
		});
		const after = await helper.list(ipod);
		const titles = (dbids: string[]) => dbids.map((dbid) => after.tracks.find((t) => t.dbid === dbid)?.title);
		const roadTrip = after.playlists.find((p) => p.name === "Road Trip");
		return { plan, outcome, after, roadTrip: roadTrip ? titles(roadTrip.tracks) : null };
	};

	beforeAll(async () => {
		ipod = join(root, "ipod");
		mkdirSync(ipod);
		await run([HELPER, "init", ipod, "MA147"]);
		converter = new Converter(ffmpeg!, findProgram("ffprobe"), join(root, "converted"), process.platform === "darwin");
		server.playlist = ["s3", "s1"];
		nd = source("e2e");
		await nd.refresh();
	});

	test("a picked playlist brings its tracks, and is made on the iPod in the server's order", async () => {
		const { plan, outcome, after, roadTrip } = await sync();
		expect(plan.adds.map((add) => add.key).sort()).toEqual(["track:navidrome:s1", "track:navidrome:s3"]);
		expect(outcome.failed).toBe(0);
		expect(after.tracks.map((t) => t.title).sort()).toEqual(["First", "Third"]);
		expect(roadTrip).toEqual(["Third", "First"]);
		expect(readDeviceRecord(ipod).playlists).toEqual({ "Road Trip": "playlist:navidrome:pl-1" });
	}, 60_000);

	test("nothing changes when nothing changed", async () => {
		const { plan } = await sync();
		expect([plan.adds.length, plan.removes.length, plan.playlists.length, plan.removePlaylists.length]).toEqual([0, 0, 0, 0]);
	}, 60_000);

	test("a change on the server changes the playlist, and a track it dropped comes off", async () => {
		server.playlist = ["s1", "s2"];
		await nd.refresh();
		const { plan, after, roadTrip } = await sync();
		expect(plan.removes.map((remove) => remove.key)).toEqual(["track:navidrome:s3"]);
		expect(roadTrip).toEqual(["First", "Second"]);
		expect(after.tracks.map((t) => t.title).sort()).toEqual(["First", "Second"]);
	}, 60_000);

	test("an unpicked playlist comes off with its tracks", async () => {
		wantedPlaylists.clear();
		const { plan, after, roadTrip } = await sync();
		expect(plan.removePlaylists).toEqual(["Road Trip"]);
		expect(roadTrip).toBeNull();
		expect(after.tracks).toHaveLength(0);
		expect(readDeviceRecord(ipod).playlists).toEqual({});
	}, 60_000);

	test("a playlist of the user's own with the same name is left alone", async () => {
		// As if made in another app: a track with a "Road Trip" playlist, not in the record.
		await helper.apply(
			ipod,
			{ add: [{ file: files.s1, kind: "music", title: "Mine", filetype: "MPEG audio file", durationMs: 2000, bitrate: 128, sampleRate: 44100, playlists: ["Road Trip"] }], remove: [], update: [] },
			join(root, "own.json"),
			() => {},
		);
		wantedPlaylists.add("navidrome-pl-1");
		const { plan, roadTrip } = await sync();
		expect(plan.playlists).toEqual([]);
		expect(plan.skipped.some((line) => line.includes('"Road Trip"'))).toBe(true);
		expect(roadTrip).toEqual(["Mine"]);
	}, 60_000);
});
