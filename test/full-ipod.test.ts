/**
 * An iPod that runs out of room, for real: a small disk image the helper sets
 * up as an iPod Video, whose tracks each keep their own 100 KB cover. macOS
 * only (hdiutil); needs the built helper (`hutch run native`) and ffmpeg.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AddSpec, IpodHelper } from "../src/bun/ipod/helper";
import { findProgram, run } from "../src/bun/tools";

const HELPER = join(import.meta.dir, "..", "native", "build", "ipod-helper");
const ffmpeg = findProgram("ffmpeg");
const ready = process.platform === "darwin" && existsSync(HELPER) && !!ffmpeg;

describe.skipIf(!ready)("a full iPod", () => {
	const helper = new IpodHelper(HELPER);
	let root = "";
	let ipod = "";
	let cover = "";
	let kept: string[] = [];

	/** Stand-ins for songs, each with the cover: the helper copies files as they are. */
	const songs = (count: number, bytes: number, name: string): AddSpec[] =>
		Array.from({ length: count }, (_, i) => {
			const file = join(root, `${name}-${i}.mp3`);
			writeFileSync(file, randomBytes(bytes));
			return { file, kind: "music", title: `${name} ${i}`, album: name, filetype: "MPEG audio file", durationMs: 1000, bitrate: 128, sampleRate: 44100, artwork: cover };
		});
	const filesOnIpod = () =>
		readdirSync(join(ipod, "iPod_Control", "Music"), { recursive: true, encoding: "utf8" }).filter((path) =>
			statSync(join(ipod, "iPod_Control", "Music", path)).isFile(),
		);

	beforeAll(async () => {
		root = mkdtempSync(join(tmpdir(), "ipabs-full-"));
		ipod = join(root, "ipod");
		const image = join(root, "ipod.dmg");
		await run(["hdiutil", "create", "-quiet", "-size", "24m", "-fs", "HFS+", "-volname", "FullTest", image]);
		await run(["hdiutil", "attach", "-quiet", "-nobrowse", "-mountpoint", ipod, image]);
		await run([HELPER, "init", ipod, "MA147"]);
		cover = join(root, "cover.jpg");
		await run([ffmpeg!, "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=300x300", "-frames:v", "1", cover]);
	}, 60_000);

	afterAll(async () => {
		if (ipod) await run(["hdiutil", "detach", "-quiet", "-force", ipod]).catch(() => {});
		if (root) rmSync(root, { recursive: true, force: true });
	});

	test("copying stops while there's room left to save, and keeps what it copied", async () => {
		const { freeBytes = 0 } = await helper.info(ipod);
		// Room for about 20 of the 40 songs, with the rest kept free for saving.
		const reserveBytes = freeBytes - 20 * 200_000;
		const result = await helper.apply(ipod, { add: songs(40, 200_000, "Kept"), remove: [], update: [], reserveBytes }, join(root, "plan.json"), () => {});
		expect(result.full).toBe(true);
		expect(result.added.length).toBeGreaterThan(10);
		expect(result.added.length).toBeLessThan(40);
		const { tracks } = await helper.list(ipod);
		expect(tracks.map((track) => track.dbid).sort()).toEqual(result.added.map((added) => added.dbid).sort());
		expect(tracks.every((track) => track.hasArtwork)).toBe(true);
		expect(filesOnIpod()).toHaveLength(result.added.length);
		kept = result.added.map((added) => added.dbid);
	}, 60_000);

	test("a save that runs out of room takes the new files out, and still saves the removals", async () => {
		const removed = kept.slice(0, 5);
		const staying = kept.slice(5);
		// The files fit, but not their covers, which libgpod writes when it saves.
		const result = await helper.apply(ipod, { add: songs(260, 20_000, "Overflow"), remove: removed, update: [] }, join(root, "plan.json"), () => {});
		expect(result.error).toBeUndefined();
		expect(result.full).toBe(true);
		expect(result.added).toEqual([]);
		expect(result.removed.sort()).toEqual([...removed].sort());
		const { tracks } = await helper.list(ipod);
		expect(tracks.map((track) => track.dbid).sort()).toEqual([...staying].sort());
		expect(tracks.every((track) => track.hasArtwork)).toBe(true);
		expect(filesOnIpod()).toHaveLength(staying.length);
		// Only the covers of the tracks still there are left: on an iPod Video, 100 KB each.
		const artwork = join(ipod, "iPod_Control", "Artwork");
		const coverFiles = readdirSync(artwork).filter((name) => name.endsWith(".ithmb"));
		expect(coverFiles.reduce((sum, name) => sum + statSync(join(artwork, name)).size, 0)).toBe(staying.length * 100_000);
	}, 120_000);
});
