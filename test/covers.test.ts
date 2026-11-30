/**
 * Covers for the app's lists: an album's, book's or show's comes from its
 * source and is shrunk once into a small JPEG. Needs ffmpeg and ffprobe;
 * skipped without them.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { App } from "../src/bun/app";
import type { SecretStore } from "../src/bun/plugins/secrets";
import { getState } from "../src/bun/state";
import { findProgram, run } from "../src/bun/tools";

const ffmpeg = findProgram("ffmpeg");
const ffprobe = findProgram("ffprobe");

/** Only built-in sources here, so nothing is kept in the keychain. */
const noKeychain: SecretStore = { get: async () => null, set: async () => {}, delete: async () => {} };

describe.skipIf(!ffmpeg || !ffprobe)("covers for the lists", () => {
	let root = "";
	let app: App;
	let server: ReturnType<typeof Bun.serve>;

	/** A second of tone with tags; `inputs` adds a picture to it. */
	const tone = (out: string, tags: Record<string, string>, inputs: string[] = []) =>
		run([
			ffmpeg!,
			"-loglevel",
			"error",
			"-y",
			"-f",
			"lavfi",
			"-i",
			"sine=duration=1",
			...inputs,
			...Object.entries(tags).flatMap(([key, value]) => ["-metadata", `${key}=${value}`]),
			"-c:a",
			"libmp3lame",
			out,
		]);

	/** What ffprobe says a data URL's image is: "codec,width,height". */
	const probe = async (dataUrl: string) => {
		const file = join(root, `${crypto.randomUUID()}.jpg`);
		writeFileSync(file, Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64"));
		return (await run([ffprobe!, "-v", "error", "-show_entries", "stream=codec_name,width,height", "-of", "csv=p=0", file])).trim();
	};

	beforeAll(async () => {
		root = mkdtempSync(join(tmpdir(), "ipabs-covers-"));
		const cover = join(root, "cover.png");
		await run([ffmpeg!, "-loglevel", "error", "-y", "-f", "lavfi", "-i", "mandelbrot=size=600x600", "-frames:v", "1", cover]);

		// An album with its cover inside the file, and one without any.
		for (const album of ["Pictured", "Plain"]) mkdirSync(join(root, "music", album), { recursive: true });
		const picture = ["-i", cover, "-map", "0:a", "-map", "1:v", "-c:v", "copy", "-disposition:v", "attached_pic"];
		await tone(join(root, "music", "Pictured", "01.mp3"), { artist: "Someone", album: "Pictured" }, picture);
		await tone(join(root, "music", "Plain", "01.mp3"), { artist: "Someone", album: "Plain" });

		// A book with its cover beside its file.
		const book = join(root, "books", "A Book");
		mkdirSync(book, { recursive: true });
		await tone(join(book, "01.mp3"), { artist: "An Author", album: "A Book" });
		await run([ffmpeg!, "-loglevel", "error", "-y", "-i", cover, join(book, "cover.jpg")]);

		// A feed whose show has a cover.
		server = Bun.serve({
			port: 0,
			fetch(request) {
				const { origin, pathname } = new URL(request.url);
				if (pathname === "/art.png") return new Response(Bun.file(cover));
				if (pathname !== "/feed.xml") return new Response("Not found", { status: 404 });
				return new Response(
					`<rss xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel><title>A Show</title><itunes:image href="${origin}/art.png"/>` +
						`<item><title>One</title><guid>one</guid><enclosure url="${origin}/one.mp3" type="audio/mpeg" length="1000"/></item></channel></rss>`,
				);
			},
		});

		const paths = { dataDir: join(root, "data"), cacheDir: join(root, "cache"), helper: null, ffmpeg, ffprobe, audioToolbox: false };
		app = new App(paths, { plugins: [], secrets: noKeychain });
		await app.addFolder("music", join(root, "music"));
		await app.addFolder("audiobook", join(root, "books"));
		await app.follow(`http://127.0.0.1:${server.port}/feed.xml`);
	}, 60_000);

	afterAll(() => {
		server?.stop(true);
		if (root) rmSync(root, { recursive: true, force: true });
	});

	test("an album's, a book's and a show's cover come as small JPEGs: from the file, the folder and the feed", async () => {
		const { albums, books, shows } = getState();
		const pictured = albums.find((album) => album.title === "Pictured");
		const covers = [await app.cover("album", pictured?.id ?? ""), await app.cover("book", books[0].id), await app.cover("show", shows[0].id)];
		for (const cover of covers) {
			expect(cover).toStartWith("data:image/jpeg;base64,");
			expect(await probe(cover ?? "")).toBe("mjpeg,176,176");
		}
	});

	test("an album without a cover has none, nor does an item that isn't there", async () => {
		const plain = getState().albums.find((album) => album.title === "Plain");
		expect(await app.cover("album", plain?.id ?? "")).toBeNull();
		expect(await app.cover("book", "gone")).toBeNull();
	});

	test("a thumbnail is made once, then kept", async () => {
		const book = getState().books[0];
		const first = await app.cover("book", book.id);
		const dir = join(root, "cache", "thumbnails");
		const made = () => readdirSync(dir).map((name) => `${name} ${statSync(join(dir, name)).mtimeMs}`);
		const before = made();
		expect(await app.cover("book", book.id)).toBe(first);
		expect(made()).toEqual(before);
	});
});
