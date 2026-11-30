import { describe, expect, test } from "bun:test";
import { type Incoming, type Room, saveBytes, shortfall } from "../src/bun/sync/space";

/** An iPod classic on a card with 16 KB blocks, as the helper reports one. */
const classic = (freeBytes: number): Room => ({ freeBytes, blockBytes: 16384, coverBytes: 276_608, sharedCovers: true, databaseBytes: 600_000 });

const album = (name: string, tracks: number, bytes: number): Incoming[] =>
	Array.from({ length: tracks }, () => ({ bytes, album: name, cover: `/art/${name}.jpg` }));

describe("room for a sync", () => {
	test("counts whole blocks, the cover, the new database and a spare", () => {
		const one = [{ bytes: 1, album: "A", cover: "/art/a.jpg" }];
		const needed = 16384 + 276_608 + 600_000 + 4096 + 50_000_000;
		expect(saveBytes(classic(0), one)).toBe(needed - 16384);
		expect(shortfall(classic(needed), one, [])).toBe(0);
		expect(shortfall(classic(needed - 1), one, [])).toBe(1);
	});

	test("an album's tracks share one cover where the model allows, and keep one each where it doesn't", () => {
		const tracks = album("A", 12, 1000);
		expect(saveBytes(classic(0), tracks) - saveBytes(classic(0), tracks.slice(0, 1))).toBe(11 * 4096);
		const video = { ...classic(0), coverBytes: 100_000, sharedCovers: false };
		expect(saveBytes(video, tracks) - saveBytes(video, tracks.slice(0, 1))).toBe(11 * (100_000 + 4096));
	});

	test("files without a cover need none", () => {
		const bare = [{ bytes: 1000, album: "A", cover: null }];
		expect(saveBytes(classic(0), bare)).toBe(600_000 + 4096 + 50_000_000);
	});

	test("removed files free whole blocks", () => {
		const one = [{ bytes: 1, album: "A", cover: null }];
		// Room for the save, but not for the file's block.
		const free = saveBytes(classic(0), one);
		expect(shortfall(classic(free), one, [])).toBe(16384);
		expect(shortfall(classic(free), one, [1])).toBe(0);
	});

	test("filling a card with 1,500 albums takes more than the files and 50 MB", () => {
		// What the old check allowed: the files fit with 50 MB to spare.
		const files = Array.from({ length: 1500 }, (_, i) => album(`Album ${i}`, 12, 7_000_000)).flat();
		const free = files.reduce((sum, file) => sum + file.bytes, 0) + 50_000_000;
		// Cover art alone is 1,500 × 0.28 MB.
		expect(shortfall(classic(free), files, [])).toBeGreaterThan(1500 * 276_608);
	});
});
