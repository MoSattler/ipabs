import type { AudioInfo } from "../library/music";

/** What an iPod model can play, as far as conversion cares. */
export type Caps = {
	alac: boolean;
	/** The firmware doesn't resample: anything faster plays at the wrong speed or not at all. */
	maxSampleRate: number;
};

/** From PodCenter's per-model table (research/podcenter/features.md). */
export function capsFor(generation: string | null): Caps {
	const g = (generation ?? "").toLowerCase();
	if (/regular \((1st|2nd)|shuffle \((1st|2nd)/.test(g)) return { alac: false, maxSampleRate: 48000 };
	if (/nano \((1st|2nd)|shuffle \((3rd|4th)/.test(g)) return { alac: true, maxSampleRate: 44100 };
	return { alac: true, maxSampleRate: 48000 };
}

export type Decision =
	| { action: "copy" }
	| {
			action: "convert";
			codec: "alac" | "aac";
			/** Resample to this rate; null keeps the source's. */
			sampleRate: number | null;
			downmix: boolean;
			reason: string;
	  }
	| { action: "skip"; reason: string };

function fitRate(rate: number, caps: Caps): number {
	const family = rate % 44100 === 0 ? 44100 : 48000;
	return Math.min(family, caps.maxSampleRate);
}

/**
 * Whether a file can go on the iPod as it is. Formats the iPod can't play are
 * converted: lossless ones to Apple Lossless where the model plays it, the rest
 * to AAC. Spoken word (audiobooks, podcasts) never becomes lossless.
 */
export function decide(info: AudioInfo, caps: Caps, spoken = false): Decision {
	const codec = info.codec;
	const container = info.container;
	if (container.includes("m4p") || codec.includes("drm")) {
		return { action: "skip", reason: "It's copy-protected (DRM), so no iPod outside iTunes can play it." };
	}

	const tooFast = info.sampleRate > caps.maxSampleRate;
	const tooManyChannels = info.channels > 2;
	const convert = (to: "alac" | "aac", reason: string): Decision => ({
		action: "convert",
		codec: to,
		sampleRate: tooFast ? fitRate(info.sampleRate, caps) : null,
		downmix: tooManyChannels,
		reason,
	});
	const limitReason = tooFast
		? `${info.sampleRate / 1000} kHz is faster than this iPod plays`
		: "iPods play stereo, not surround";

	const isMp3 = codec.includes("layer 3") || codec === "mp3";
	const isAac = codec.includes("aac");
	const isAlac = codec.includes("alac");
	const isPcm = codec.includes("pcm");
	const isAiff = container.includes("aif");
	const lossless = info.lossless || isAlac || isPcm || codec.includes("flac");

	if (isMp3 || isAac) return tooFast || tooManyChannels ? convert("aac", limitReason) : { action: "copy" };

	if (isAlac && !spoken) {
		if (!caps.alac) return convert("aac", "This iPod can't play Apple Lossless");
		return tooFast || tooManyChannels ? convert("alac", limitReason) : { action: "copy" };
	}

	// 16-bit AIFF plays natively up to 44.1 kHz. WAV doesn't, whatever old spec sheets said.
	if (isAiff && isPcm && (info.bitsPerSample ?? 16) <= 16 && info.sampleRate <= 44100 && !tooManyChannels && !spoken) {
		return { action: "copy" };
	}

	const name = codec.includes("flac") ? "FLAC" : isPcm ? (isAiff ? "This AIFF" : "WAV") : codec || container;
	const reason = `iPods can't play ${name}`;
	if (lossless && caps.alac && !spoken) return convert("alac", `${reason}; it becomes Apple Lossless`);
	return convert("aac", reason);
}

/** The bitrate an AAC conversion uses, in kbit/s. */
export const aacBitrate = (spoken: boolean, channels: number) => (spoken ? (channels > 1 ? 96 : 64) : 256);

/** Roughly how big a file is once it's on the iPod. */
export function estimateBytes(sizeBytes: number, durationMs: number, decision: Decision, spoken: boolean, channels: number) {
	if (decision.action !== "convert") return sizeBytes;
	if (decision.codec === "alac") return Math.round(sizeBytes * 0.6);
	return Math.round(((durationMs / 1000) * aacBitrate(spoken, channels) * 1000) / 8);
}
