import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LibraryTrack } from "../src/bun/library/music";
import { PluginHost } from "../src/bun/plugins/host";
import type { SecretStore } from "../src/bun/plugins/secrets";
import type { PluginDefinition } from "../src/bun/plugins/source";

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

/** A plugin for a pretend server that takes one token, and can be made to go down. */
function pretendPlugin(server: { down: boolean; created: string[] }): PluginDefinition {
	return {
		id: "pretend",
		name: "Pretend",
		description: "A server that isn't there.",
		kinds: ["music"],
		fields: [
			{ key: "url", label: "Server address", kind: "url" },
			{ key: "token", label: "Token", kind: "secret" },
		],
		async check(settings) {
			if (settings.token !== "right") throw new Error("The server didn't take that token.");
			return `me on ${settings.url}`;
		},
		create(settings) {
			server.created.push(`${settings.url} ${settings.token}`);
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
			};
		},
	};
}

describe("plugin host", () => {
	let dir = "";
	let secrets: MemorySecrets;
	let server: { down: boolean; created: string[] };

	const host = () =>
		new PluginHost([], [pretendPlugin(server)], {
			configPath: join(dir, "plugins.json"),
			secrets,
			cacheDir: join(dir, "cache"),
			dataDir: join(dir, "data"),
			onChange: () => {},
		});

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "ipabs-plugins-"));
		secrets = new MemorySecrets();
		server = { down: false, created: [] };
	});

	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	test("connecting keeps the secret in the keychain and the rest in plugins.json", async () => {
		const plugins = host();
		await plugins.connect("pretend", { url: " https://music.example ", token: "right" });

		const saved = readFileSync(join(dir, "plugins.json"), "utf8");
		expect(saved).toContain("https://music.example");
		expect(saved).not.toContain("right");
		expect(secrets.values.get("pretend.token")).toBe("right");
		expect(plugins.describe()[0]).toMatchObject({
			state: "connected",
			account: "me on https://music.example",
			values: { url: "https://music.example" },
			items: { music: 2 },
		});
		expect(plugins.library().tracks.map((track) => track.title)).toEqual(["Song 1", "Song 2"]);
		expect(plugins.sourceOf("pretend")).toBeDefined();
	});

	test("settings the server refuses are not saved", async () => {
		const plugins = host();
		await expect(plugins.connect("pretend", { url: "https://music.example", token: "wrong" })).rejects.toThrow("didn't take that token");
		expect(existsSync(join(dir, "plugins.json"))).toBe(false);
		expect(secrets.values.size).toBe(0);
		expect(plugins.describe()[0].state).toBe("off");
	});

	test("a missing setting is named", async () => {
		await expect(host().connect("pretend", { url: " ", token: "right" })).rejects.toThrow("Server address is missing.");
	});

	test("a connected plugin comes back at start, with its secret from the keychain", async () => {
		await host().connect("pretend", { url: "https://music.example", token: "right" });
		server.created = [];

		const again = host();
		await again.start();
		await again.refresh("pretend");
		expect(server.created).toEqual(["https://music.example right"]);
		expect(again.library().tracks).toHaveLength(2);
	});

	test("an empty secret keeps the saved one when the settings change", async () => {
		const plugins = host();
		await plugins.connect("pretend", { url: "https://music.example", token: "right" });
		await plugins.connect("pretend", { url: "https://other.example", token: "" });
		expect(plugins.describe()[0].account).toBe("me on https://other.example");
		expect(server.created.at(-1)).toBe("https://other.example right");
	});

	test("a server that's down shows why, and what was listed stays", async () => {
		const plugins = host();
		await plugins.connect("pretend", { url: "https://music.example", token: "right" });
		server.down = true;
		await plugins.refresh("pretend");
		expect(plugins.describe()[0]).toMatchObject({ state: "error", error: "The server didn't answer." });
		expect(plugins.library().tracks).toHaveLength(2);
	});

	test("disconnecting forgets the settings, the secret and the downloads", async () => {
		const plugins = host();
		await plugins.connect("pretend", { url: "https://music.example", token: "right" });
		mkdirSync(join(dir, "cache", "pretend"), { recursive: true });
		writeFileSync(join(dir, "cache", "pretend", "song.mp3"), "x");

		await plugins.disconnect("pretend");
		expect(secrets.values.size).toBe(0);
		expect(existsSync(join(dir, "cache", "pretend"))).toBe(false);
		expect(JSON.parse(readFileSync(join(dir, "plugins.json"), "utf8"))).toEqual({});
		expect(plugins.describe()[0].state).toBe("off");
		expect(plugins.library().tracks).toHaveLength(0);
	});
});
