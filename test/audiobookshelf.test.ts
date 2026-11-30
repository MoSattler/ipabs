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
import type { Browser } from "../src/bun/plugins/browser";
import type { Credentials, Source } from "../src/bun/plugins/source";
import { Converter } from "../src/bun/sync/convert";
import { defaultRule, wantedEpisodeIds } from "../src/bun/podcasts/rules";
import type { StoredShow } from "../src/bun/podcasts/store";
import { capsFor } from "../src/bun/sync/formats";
import { listeningChanges } from "../src/bun/sync/listening";
import { locate, planSync } from "../src/bun/sync/planner";
import { runSync } from "../src/bun/sync/syncer";
import { findProgram, run } from "../src/bun/tools";

const USER = { username: "mo", password: "sesame" };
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

/** A podcast with two episodes the server downloaded, and one it hasn't. */
const PODCAST = {
	id: "li-pod",
	mediaType: "podcast",
	updatedAt: 5000,
	media: {
		metadata: { title: "Pretend Radio", author: "Pretend Network", feedUrl: "https://example.com/pretend.xml", imageUrl: "https://example.com/pretend.jpg" },
		episodes: [
			{
				id: "ep-old",
				title: "Old Episode",
				description: "<p>Older.</p>",
				publishedAt: 1_000,
				enclosure: { url: "https://example.com/old.mp3", type: "audio/mpeg" },
				audioFile: audio("301", "old.mp3", 30, 1),
			},
			{
				id: "ep-new",
				title: "New Episode",
				description: "<p>Newer &amp; <b>better</b>.</p>",
				publishedAt: 2_000,
				enclosure: { url: "https://example.com/new.mp3", type: "audio/mpeg" },
				audioFile: audio("302", "new.mp3", 30, 1),
			},
			{ id: "ep-queued", title: "Not Downloaded Yet", publishedAt: 3_000 },
		],
	},
};

type Pretend = {
	url: string;
	progress: AbsProgress[];
	/** Leave audio files out of the listing, as a short listing does. */
	short: boolean;
	requests: string[];
	patches: { path: string; body: Record<string, unknown> }[];
	/** The session's tokens now. */
	access: string;
	refresh: string;
	renewals: number;
	signedOut: string[];
	/** The app links single sign-on may send the browser back to. */
	allowedRedirects: string[];
	/** Lets the access token run out, as it does after an hour. */
	expire(): void;
	/** Ends the session, as an admin or a long absence does. */
	end(): void;
	stop(): void;
};

function pretendServer(files: Record<string, string>): Pretend {
	const pretend = { progress: [], short: false, requests: [], patches: [], access: "", refresh: "", renewals: 0, signedOut: [], allowedRedirects: ["ipabs://oauth"] } as unknown as Pretend;
	let issued = 0;
	const issue = () => {
		issued++;
		pretend.access = `access-${issued}`;
		pretend.refresh = `refresh-${issued}`;
		return Response.json({ user: { username: "mo", accessToken: pretend.access, refreshToken: pretend.refresh }, userDefaultLibraryId: "books" });
	};
	/** Single sign-ons the server started, by state: the PKCE challenge and the cookie it handed out. */
	const ssos = new Map<string, { challenge: string; cookie: string }>();
	const server = Bun.serve({
		port: 0,
		async fetch(request) {
			const url = new URL(request.url);
			const path = url.pathname;
			const q = url.searchParams;
			if (path === "/login" && request.method === "POST") {
				const body = (await request.json()) as typeof USER;
				if (body.username !== USER.username || body.password !== USER.password) return new Response("Unauthorized", { status: 401 });
				if (request.headers.get("x-return-tokens") !== "true") return Response.json({ user: { username: "mo", accessToken: "cookie-only" } });
				return issue();
			}
			if (path === "/auth/refresh" && request.method === "POST") {
				if (!pretend.refresh || request.headers.get("x-refresh-token") !== pretend.refresh) return Response.json({ error: "Invalid refresh token" }, { status: 401 });
				pretend.renewals++;
				return issue();
			}
			if (path === "/logout" && request.method === "POST") {
				pretend.signedOut.push(request.headers.get("x-refresh-token") ?? "");
				pretend.refresh = "";
				return Response.json({ redirect_url: null });
			}
			if (path === "/auth/openid") {
				const state = q.get("state") ?? "";
				if (!pretend.allowedRedirects.includes(q.get("redirect_uri") ?? "")) return new Response("Invalid redirect_uri", { status: 400 });
				if (q.get("response_type") !== "code" || q.get("code_challenge_method") !== "S256") return new Response("Bad request", { status: 400 });
				const cookie = `connect.sid=sid-${state}`;
				ssos.set(state, { challenge: q.get("code_challenge") ?? "", cookie });
				const headers = new Headers({ Location: `https://sso.example/authorize?state=${state}` });
				headers.append("Set-Cookie", `${cookie}; Path=/; HttpOnly`);
				headers.append("Set-Cookie", "auth_method=openid-mobile; Path=/; HttpOnly");
				return new Response(null, { status: 302, headers });
			}
			if (path === "/auth/openid/callback") {
				const started = ssos.get(q.get("state") ?? "");
				if (!started || !(request.headers.get("cookie") ?? "").includes(started.cookie)) return new Response("No session", { status: 400 });
				const proof = new Bun.CryptoHasher("sha256").update(q.get("code_verifier") ?? "").digest("base64url");
				if (proof !== started.challenge || q.get("code") !== "sso-code") return new Response("Unauthorized", { status: 401 });
				return issue();
			}
			if (!pretend.access || request.headers.get("authorization") !== `Bearer ${pretend.access}`) return new Response("Unauthorized", { status: 401 });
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
			if (path === "/api/libraries/pods/items") {
				const listed = pretend.short ? { ...PODCAST, media: { ...PODCAST.media, episodes: undefined } } : PODCAST;
				return Response.json({ results: url.searchParams.get("page") === "0" ? [listed] : [], total: 1 });
			}
			const item = path.match(/^\/api\/items\/([^/]+)$/);
			if (item) return Response.json([...ITEMS, PODCAST].find((i) => i.id === item[1]));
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
	return Object.assign(pretend, {
		url: `http://127.0.0.1:${server.port}`,
		expire: () => void (pretend.access = `expired-${issued}`),
		end: () => {
			pretend.access = `expired-${issued}`;
			pretend.refresh = "";
		},
		stop: () => server.stop(true),
	});
}

let root = "";
let files: Record<string, string> = {};
let server: Pretend;

/** Sessions the sources asked to keep, newest last. */
let kept: Credentials[] = [];

/** A source signed in with a password, as connecting it does. */
const source = async (name: string): Promise<Source> => {
	const cacheDir = join(root, name);
	mkdirSync(cacheDir, { recursive: true });
	const { credentials } = await audiobookshelf.signIn({ url: server.url, ...USER });
	return audiobookshelf.create({ url: server.url }, credentials, {
		cacheDir,
		dataDir: join(root, `${name}-data`),
		saveCredentials: async (renewed) => void kept.push(renewed),
	});
};

/** A browser that signs in at the provider and comes back to the app, as the user would. */
const browser = (opened: string[]): Browser => ({
	redirectUri: "ipabs://oauth",
	open: async (url, state) => {
		opened.push(url);
		return new URLSearchParams({ code: "sso-code", state });
	},
});

beforeAll(async () => {
	root = mkdtempSync(join(tmpdir(), "ipabs-abs-"));
	files = {
		"101": join(root, "one.mp3"),
		"201": join(root, "part1.mp3"),
		"202": join(root, "part2.mp3"),
		"301": join(root, "old.mp3"),
		"302": join(root, "new.mp3"),
	};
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
	test("signing in names the account and keeps a session, not the password", async () => {
		const { account, credentials } = await audiobookshelf.signIn({ url: server.url, ...USER });
		expect(account).toBe(`mo on ${new URL(server.url).host}`);
		expect(credentials).toEqual({ accessToken: server.access, refreshToken: server.refresh });
		expect(JSON.stringify(credentials)).not.toContain(USER.password);
		await expect(audiobookshelf.signIn({ url: server.url, username: "mo", password: "wrong" })).rejects.toThrow("didn't accept that username and password");
	});

	test("an expired session is renewed once for every request that needs it, and the new one is kept", async () => {
		const abs = await source("renewal");
		server.expire();
		kept = [];
		const renewals = server.renewals;
		await abs.refresh();
		expect(server.renewals).toBe(renewals + 1);
		expect(kept).toEqual([{ accessToken: server.access, refreshToken: server.refresh }]);
		expect(abs.catalog().books).toHaveLength(2);

		// Downloads renew it too.
		server.expire();
		const book = abs.catalog().books[0];
		expect(await abs.files({ kind: "audiobook", book })).toHaveLength(1);
		expect(server.renewals).toBe(renewals + 2);
	});

	test("a session the server ended asks to sign in again", async () => {
		const abs = await source("ended");
		server.end();
		await expect(abs.refresh()).rejects.toThrow("Audiobookshelf ended the app's session. Sign in again.");
	});

	test("signing out ends the session on the server", async () => {
		const abs = await source("sign-out");
		const refresh = server.refresh;
		await abs.signOut?.();
		expect(server.signedOut).toContain(refresh);
	});

	test("single sign-on: the server starts it, the browser comes back with a code, and the server swaps it for a session", async () => {
		const opened: string[] = [];
		const { account, credentials } = await audiobookshelf.sso!.signIn({ url: server.url }, browser(opened));
		expect(opened).toHaveLength(1);
		expect(opened[0]).toStartWith("https://sso.example/authorize?state=");
		expect(account).toBe(`mo on ${new URL(server.url).host}`);
		expect(credentials).toEqual({ accessToken: server.access, refreshToken: server.refresh });
	});

	test("single sign-on the server doesn't allow yet says what to allow", async () => {
		server.allowedRedirects = ["audiobookshelf://oauth"];
		try {
			await expect(audiobookshelf.sso!.signIn({ url: server.url }, browser([]))).rejects.toThrow("Add ipabs://oauth under Settings, Authentication, Allowed Mobile Redirect URIs.");
		} finally {
			server.allowedRedirects = ["ipabs://oauth"];
		}
	});

	test("lists the books with audio, their files in order, chapters and place", async () => {
		server.progress = [{ libraryItemId: "li-two", episodeId: null, currentTime: 10, duration: 60, isFinished: false, lastUpdate: 1 }];
		const abs = await source("listing");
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
			const abs = await source("short");
			server.requests = [];
			await abs.refresh();
			expect(abs.catalog().books.find((book) => book.title === "Two Parts")?.files).toEqual(["201.mp3", "202.mp3"]);
			expect(abs.catalog().shows[0]?.episodes).toHaveLength(2);
			expect(server.requests.filter((r) => r.startsWith("GET /api/items/"))).toHaveLength(4);

			server.requests = [];
			await abs.refresh();
			// The ebook, which isn't kept, and the podcast, whose episodes are always read again.
			expect(server.requests.filter((r) => r.startsWith("GET /api/items/")).sort()).toEqual(["GET /api/items/li-ebook", "GET /api/items/li-pod"]);
		} finally {
			server.short = false;
		}
	});

	test("downloads a book's files in order, once", async () => {
		const abs = await source("downloads");
		await abs.refresh();
		const book = abs.catalog().books.find((b) => b.title === "Two Parts") as LibraryBook;
		server.requests = [];
		const paths = await abs.files({ kind: "audiobook", book });
		expect(paths.map((path) => path.split("/").pop())).toEqual(["001-201.mp3", "002-202.mp3"]);
		expect(server.requests).toEqual(["GET /api/items/li-two/file/201/download", "GET /api/items/li-two/file/202/download"]);
		await abs.files({ kind: "audiobook", book });
		expect(server.requests).toHaveLength(2);
	});

	test("lists a podcast's downloaded episodes, newest first, with where you are in them", async () => {
		server.progress = [{ libraryItemId: "li-pod", episodeId: "ep-old", currentTime: 30, duration: 30, isFinished: true, lastUpdate: 1 }];
		const abs = await source("shows");
		await abs.refresh();
		const [show] = abs.catalog().shows;
		expect(show).toMatchObject({ id: "abs-li-pod", source: "audiobookshelf", title: "Pretend Radio", author: "Pretend Network", artworkUrl: "https://example.com/pretend.jpg" });
		expect(show.episodes.map((e) => [e.id, e.title, e.played, e.url])).toEqual([
			["abs-ep-new", "New Episode", false, "https://example.com/new.mp3"],
			["abs-ep-old", "Old Episode", true, "https://example.com/old.mp3"],
		]);
		expect(show.episodes[0].description).toBe("Newer & better.");

		server.requests = [];
		const [path] = await abs.files({ kind: "podcast", show, episode: show.episodes[0] });
		expect(path.endsWith("ep-new.mp3")).toBe(true);
		expect(server.requests).toEqual(["GET /api/items/li-pod/file/302/download"]);

		server.patches = [];
		await abs.saveListening?.({ kind: "podcast", show, episode: show.episodes[0] }, { played: false, positionMs: 12_000 });
		expect(server.patches).toEqual([{ path: "li-pod/ep-new", body: { currentTime: 12, duration: 30, isFinished: false, progress: 0.4 } }]);
		expect(abs.catalog().shows[0].episodes[0]).toMatchObject({ played: false, positionMs: 12_000 });

		// Its cover is the one the server has for its item, with or without episodes.
		server.requests = [];
		await abs.artwork({ kind: "podcast", show: { ...show, episodes: [] } }, join(root, "show-art"));
		expect(server.requests).toContain("GET /api/items/li-pod/cover");
	});

	test("sends a place to the server in seconds", async () => {
		const abs = await source("progress");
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
	const pickedEpisodes = new Set<string>();

	const sync = async () => {
		const list = await helper.list(ipod);
		const record = readDeviceRecord(ipod);
		const library = abs.catalog();
		const presence = locate(list.tracks, record, library);
		const episodes = (show: StoredShow) => wantedEpisodeIds(show, defaultRule(show), pickedEpisodes);
		const plan = planSync(library, { albums: new Set(), books: wanted, episodes }, presence, capsFor("Video (1st Gen.)"));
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
		return { plan, outcome, track: after.tracks.find((t) => t.title === "Two Parts"), episode: after.tracks.find((t) => t.title === "New Episode"), after };
	};

	beforeAll(async () => {
		ipod = join(root, "ipod");
		mkdirSync(ipod);
		await run([HELPER, "init", ipod, "MA147"]);
		converter = new Converter(ffmpeg!, findProgram("ffprobe"), join(root, "converted"), process.platform === "darwin");
		abs = await source("e2e");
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
		const { toSources } = listeningChanges(abs.catalog(), locate(list.tracks, readDeviceRecord(ipod), abs.catalog()));
		expect(toSources.map((change) => change.spot)).toEqual([{ positionMs: 55_000, finished: false }]);

		server.patches = [];
		for (const { item, spot } of toSources) await abs.saveListening?.(item, { played: spot.finished, positionMs: spot.positionMs });
		expect(server.patches.map((patch) => patch.body.currentTime)).toEqual([55]);
	}, 60_000);

	test("a picked episode goes on the iPod, and comes off once it's played on the server", async () => {
		server.progress = [];
		await abs.refresh();
		pickedEpisodes.add("abs-ep-new");
		const first = await sync();
		expect(first.plan.adds.map((add) => add.key)).toEqual(["episode:abs-ep-new"]);
		expect(first.episode).toMatchObject({ kind: "podcast", markUnplayed: 2, podcastUrl: "https://example.com/new.mp3" });

		server.progress = [{ libraryItemId: "li-pod", episodeId: "ep-new", currentTime: 30, duration: 30, isFinished: true, lastUpdate: 3 }];
		await abs.refresh();
		const second = await sync();
		expect(second.plan.removes.map((remove) => remove.key)).toEqual(["episode:abs-ep-new"]);
		expect(second.episode).toBeUndefined();
	}, 60_000);
});
