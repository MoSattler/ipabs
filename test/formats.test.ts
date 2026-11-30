import { describe, expect, test } from "bun:test";
import type { AudioInfo } from "../src/bun/library/music";
import { capsFor, decide } from "../src/bun/sync/formats";

const audio = (over: Partial<AudioInfo>): AudioInfo => ({
	codec: "mpeg 1 layer 3",
	container: "mpeg",
	sampleRate: 44100,
	bitsPerSample: null,
	channels: 2,
	bitrate: 256,
	durationMs: 180_000,
	lossless: false,
	...over,
});

const classic = capsFor("Classic (1st Gen.)");

describe("decide", () => {
	test("MP3 and AAC are copied as they are", () => {
		expect(decide(audio({}), classic)).toEqual({ action: "copy" });
		expect(decide(audio({ codec: "mpeg-4/aac", container: "m4a/isom" }), classic)).toEqual({ action: "copy" });
	});

	test("FLAC becomes Apple Lossless on a Classic, AAC on an iPod without lossless", () => {
		const flac = audio({ codec: "flac", container: "flac", lossless: true });
		expect(decide(flac, classic)).toMatchObject({ action: "convert", codec: "alac" });
		expect(decide(flac, capsFor("Shuffle (2nd Gen.)"))).toMatchObject({ action: "convert", codec: "aac" });
	});

	test("hi-res is resampled into the model's range, and surround is mixed down", () => {
		const hires = audio({ codec: "alac", container: "m4a", sampleRate: 96000, lossless: true });
		expect(decide(hires, classic)).toMatchObject({ action: "convert", codec: "alac", sampleRate: 48000 });
		expect(decide(audio({ codec: "flac", sampleRate: 88200, lossless: true }), classic)).toMatchObject({ sampleRate: 44100 });
		expect(decide(audio({ channels: 6 }), classic)).toMatchObject({ action: "convert", downmix: true });
	});

	test("WAV is always converted, 16-bit AIFF isn't", () => {
		expect(decide(audio({ codec: "pcm", container: "wave", lossless: true }), classic)).toMatchObject({ action: "convert" });
		expect(decide(audio({ codec: "pcm", container: "aiff", bitsPerSample: 16, lossless: true }), classic)).toEqual({ action: "copy" });
		expect(decide(audio({ codec: "pcm", container: "aiff", bitsPerSample: 24, lossless: true }), classic)).toMatchObject({ action: "convert" });
	});

	test("spoken word never becomes lossless", () => {
		expect(decide(audio({ codec: "flac", lossless: true }), classic, true)).toMatchObject({ codec: "aac" });
	});

	test("copy-protected files are skipped", () => {
		expect(decide(audio({ container: "m4p" }), classic)).toMatchObject({ action: "skip" });
	});
});
