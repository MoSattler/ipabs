import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LibraryTrack } from "../src/bun/library/music";
import { BrowserSignIn } from "../src/bun/plugins/browser";
import { PluginHost } from "../src/bun/plugins/host";
import type { SecretStore } from "../src/bun/plugins/secrets";
import type { Credentials, PluginDefinition } from "../src/bun/plugins/source";

class MemorySecrets implements SecretStore {
	readonly values = new Map<string, string>();
	async get(plugin: string, field: string) {
		return this.values.get(`${plugin}.${field}`) ?? null;
	}
	async set(plugin: string, field: string, value: string) {
		this.values.set(`${plugin}.${field}`, value);
	}
	async delete(plugin: string, field: string) {
		this.values.delete(`${plugin}.${field}`);
	}
}

const song = (id: string): LibraryTrack => ({
	codec: "mpeg 1 layer 3",
	container: "mpeg",
	sampleRate: 44100,
	bitsPerSample: null,
	channels: 2,
	bitrate: 128,
	durationMs: 1000,
	lossless: false,
	key: `track:pretend:${id}`,
	source: "pretend",
	path: `pretend://${id}`,
	size: 16_000,
	mtimeMs: 0,
	title: `Song ${id}`,
	artist: "Someone",
	album: "Pretend",
	albumArtist: "Someone",
	albumId: "album:pretend:1",
	genre: null,
	composer: null,
	trackNumber: Number(id),
	trackCount: 2,
	discNumber: 1,
	discCount: 1,
	year: null,
	compilation: false,
});

type Server = {
	down: boolean;
	/** Each source made, as "<url> <session>". */
	created: string[];
	/** Sessions ended on the server. */
	signedOut: string[];
	/** Renews the latest source's session, as a server does when one runs out. */
	renew: (credentials: Credentials) => Promise<void>;
};

/** A plugin for a pretend server: a password gives a session, single sign-on gives another, and it can be made to go down. */
function pretendPlugin(server: Server): PluginDefinition {
	return {
		id: "pretend",
		name: "Pretend",
		description: "A server that isn't there.",
		kinds: ["music"],
		fields: [
			{ key: "url", label: "Server address", kind: "url" },
			{ key: "password", label: "Password", kind: "secret" },
		],
		async signIn(settings) {
			if (settings.password !== "right") throw new Error("The server didn't take that password.");
			return { account: `me on ${settings.url}`, credentials: { session: "session-1" } };
		},
		sso: {
			fields: ["url"],
			help: "Allow ipabs first.",
			async signIn(settings, browser) {
				const back = await browser.open(`${settings.url}/sign-in`, "state-1");
				return { account: `sso on ${settings.url}`, credentials: { session: `sso-${back.get("code")}` } };
			},
		},
		create(settings, credentials, context) {
			server.created.push(`${settings.url} ${credentials.session}`);
			server.renew = context.saveCredentials;
			let tracks: LibraryTrack[] = [];
			return {
				id: "pretend",
				catalog: () => ({ tracks, books: [], shows: [] }),
				refresh: async () => {
					if (server.down) throw new Error("The server didn't answer.");
					tracks = [song("1"), song("2")];
				},
				files: async () => [],
				artwork: async () => null,
				signOut: async () => void server.signedOut.push(credentials.session),
			};
		},
	};
}

describe("plugin host", () => {
	let dir = "";
	let secrets: MemorySecrets;
	let server: Server;

	const host = () =>
		new PluginHost([], [pretendPlugin(server)], {
			configPath: join(dir, "plugins.json"),
			secrets,
			cacheDir: join(dir, "cache"),
			dataDir: join(dir, "data"),
			onChange: () => {},
		});
	const kept = () => secrets.values.get("pretend.credentials");

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "ipabs-plugins-"));
		secrets = new MemorySecrets();
		server = { down: false, created: [], signedOut: [], renew: async () => {} };
	});

	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	test("signing in keeps the session in the keychain and the settings in plugins.json, never the password", async () => {
		const plugins = host();
		await plugins.connect("pretend", { url: " https://music.example ", password: "right" });

		const saved = readFileSync(join(dir, "plugins.json"), "utf8");
		expect(saved).toContain("https://music.example");
		expect(saved).not.toContain("right");
		expect(kept()).toBe(JSON.stringify({ session: "session-1" }));
		expect([...secrets.values.values()].join()).not.toContain("right");
		expect(plugins.describe()[0]).toMatchObject({
			state: "connected",
			account: "me on https://music.example",
			values: { url: "https://music.example" },
			sso: { fields: ["url"], help: "Allow ipabs first." },
			items: { music: 2 },
		});
		expect(plugins.library().tracks.map((track) => track.title)).toEqual(["Song 1", "Song 2"]);
		expect(plugins.sourceOf("pretend")).toBeDefined();
	});

	test("a password the server refuses saves nothing", async () => {
		const plugins = host();
		await expect(plugins.connect("pretend", { url: "https://music.example", password: "wrong" })).rejects.toThrow("didn't take that password");
		expect(existsSync(join(dir, "plugins.json"))).toBe(false);
		expect(secrets.values.size).toBe(0);
		expect(plugins.describe()[0].state).toBe("off");
	});

	test("a missing setting is named", async () => {
		await expect(host().connect("pretend", { url: " ", password: "right" })).rejects.toThrow("Server address is missing.");
		await expect(host().connect("pretend", { url: "https://music.example", password: "" })).rejects.toThrow("Password is missing.");
	});

	test("a connected plugin comes back at start, with its session from the keychain", async () => {
		await host().connect("pretend", { url: "https://music.example", password: "right" });
		server.created = [];

		const again = host();
		await again.start();
		await again.refresh("pretend");
		expect(server.created).toEqual(["https://music.example session-1"]);
		expect(again.library().tracks).toHaveLength(2);
	});

	test("a renewed session is kept for next time, but not once the plugin is disconnected", async () => {
		const plugins = host();
		await plugins.connect("pretend", { url: "https://music.example", password: "right" });
		const renew = server.renew;
		await renew({ session: "session-2" });
		expect(kept()).toBe(JSON.stringify({ session: "session-2" }));

		const again = host();
		await again.start();
		expect(server.created.at(-1)).toBe("https://music.example session-2");

		await plugins.disconnect("pretend");
		await renew({ session: "session-3" });
		expect(kept()).toBeUndefined();
	});

	test("a plugin whose sign-in is gone from the keychain asks to sign in again", async () => {
		await host().connect("pretend", { url: "https://music.example", password: "right" });
		secrets.values.clear();

		const again = host();
		await again.start();
		expect(again.describe()[0]).toMatchObject({ state: "error", error: "Its sign-in isn't in the keychain any more. Sign in to Pretend again." });
		expect(again.sourceOf("pretend")).toBeUndefined();
	});

	test("signing in again ends the session from before", async () => {
		const plugins = host();
		await plugins.connect("pretend", { url: "https://music.example", password: "right" });
		await plugins.connect("pretend", { url: "https://other.example", password: "right" });
		expect(plugins.describe()[0].account).toBe("me on https://other.example");
		expect(server.signedOut).toEqual(["session-1"]);
	});

	test("single sign-on opens the browser, waits for the link back, and keeps its session", async () => {
		const opened: string[] = [];
		const browser = new BrowserSignIn((url) => {
			opened.push(url);
			// The server sends the browser back: first with another sign-in's state, then with this one's.
			setTimeout(() => {
				expect(browser.receive("ipabs://oauth?code=7&state=someone-else")).toBe(false);
				expect(browser.receive("ipabs://oauth?code=42&state=state-1")).toBe(true);
			}, 5);
		});
		const plugins = host();
		await plugins.connectWithBrowser("pretend", { url: "https://music.example", password: "" }, browser);

		expect(opened).toEqual(["https://music.example/sign-in"]);
		expect(kept()).toBe(JSON.stringify({ session: "sso-42" }));
		expect(plugins.describe()[0]).toMatchObject({ state: "connected", account: "sso on https://music.example", values: { url: "https://music.example" } });
	});

	test("a server that's down shows why, and what was listed stays", async () => {
		const plugins = host();
		await plugins.connect("pretend", { url: "https://music.example", password: "right" });
		server.down = true;
		await plugins.refresh("pretend");
		expect(plugins.describe()[0]).toMatchObject({ state: "error", error: "The server didn't answer." });
		expect(plugins.library().tracks).toHaveLength(2);
	});

	test("disconnecting ends the session and forgets the settings, the sign-in and the downloads", async () => {
		const plugins = host();
		await plugins.connect("pretend", { url: "https://music.example", password: "right" });
		mkdirSync(join(dir, "cache", "pretend"), { recursive: true });
		writeFileSync(join(dir, "cache", "pretend", "song.mp3"), "x");

		await plugins.disconnect("pretend");
		expect(server.signedOut).toEqual(["session-1"]);
		expect(secrets.values.size).toBe(0);
		expect(existsSync(join(dir, "cache", "pretend"))).toBe(false);
		expect(JSON.parse(readFileSync(join(dir, "plugins.json"), "utf8"))).toEqual({});
		expect(plugins.describe()[0].state).toBe("off");
		expect(plugins.library().tracks).toHaveLength(0);
	});
});

describe("single sign-on in the browser", () => {
	test("only its own link, with the state it waits for, finishes a sign-in", async () => {
		const browser = new BrowserSignIn(() => {});
		const waiting = browser.open("https://sso.example", "abc");
		expect(browser.receive("ipabs://elsewhere?state=abc")).toBe(false);
		expect(browser.receive("other://oauth?state=abc")).toBe(false);
		expect(browser.receive("ipabs://oauth?state=abd")).toBe(false);
		expect(browser.receive("ipabs://oauth?code=1&state=abc")).toBe(true);
		expect((await waiting).get("code")).toBe("1");
		expect(browser.receive("ipabs://oauth?code=1&state=abc")).toBe(false);
	});

	test("a sign-in can be given up on, and one that takes too long ends by itself", async () => {
		const browser = new BrowserSignIn(() => {}, 20);
		const cancelled = browser.open("https://sso.example", "one");
		browser.cancel();
		await expect(cancelled).rejects.toThrow("Signing in was cancelled.");
		await expect(browser.open("https://sso.example", "two")).rejects.toThrow("took too long");
	});

	test("a new sign-in replaces the one that was waiting", async () => {
		const browser = new BrowserSignIn(() => {});
		const first = browser.open("https://sso.example", "one");
		const second = browser.open("https://sso.example", "two");
		await expect(first).rejects.toThrow("Another sign-in started.");
		browser.receive("ipabs://oauth?code=2&state=two");
		expect((await second).get("code")).toBe("2");
	});
});
