import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { shortHash } from "../ids";
import { run } from "../tools";
import { aacBitrate, type Decision } from "./formats";

export type MergedBook = { path: string; chapters: { startMs: number; title: string }[]; durationMs: number };

/**
 * Converts files with ffmpeg into a cache folder, so each file is converted
 * once per setting. Output uses ffmpeg's "ipod" flavour of MP4.
 */
export class Converter {
	constructor(
		private readonly ffmpeg: string,
		private readonly ffprobe: string | null,
		private readonly cacheDir: string,
		/** macOS: Apple's own AAC encoder, which iPods were built for. */
		private readonly audioToolbox: boolean,
	) {
		mkdirSync(cacheDir, { recursive: true });
	}

	private aacArgs(kbps: number): string[] {
		// Constant bitrate: true-VBR AAC can make older iPods restart.
		if (this.audioToolbox) return ["-c:a", "aac_at", "-b:a", `${kbps}k`, "-aac_at_mode", "cbr"];
		// ffmpeg's own encoder squeaks on iPods unless noise substitution is off.
		return ["-c:a", "aac", "-b:a", `${kbps}k`, "-aac_pns", "0"];
	}

	/** Converts one file as decided. Returns the converted file's path. */
	async convert(source: string, signature: string, decision: Extract<Decision, { action: "convert" }>, spoken: boolean, channels: number) {
		const out = join(this.cacheDir, `${shortHash(`${source}|${signature}|${JSON.stringify(decision)}|${spoken}`)}.m4a`);
		if (existsSync(out)) return out;
		const codecArgs =
			decision.codec === "alac"
				? ["-c:a", "alac", "-sample_fmt", "s16p"]
				: this.aacArgs(aacBitrate(spoken, decision.downmix ? 2 : channels));
		await this.encode(
			["-i", source, "-map", "0:a:0", "-map_metadata", "0", "-vn"],
			[
				...(decision.sampleRate ? ["-ar", String(decision.sampleRate)] : []),
				...(decision.downmix ? ["-ac", "2"] : []),
				...codecArgs,
			],
			out,
		);
		return out;
	}

	/** How long a file plays, in milliseconds, by ffprobe. */
	async durationMs(file: string): Promise<number> {
		if (!this.ffprobe) return 0;
		const output = await run([this.ffprobe, "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file]);
		return Math.round(Number.parseFloat(output.trim()) * 1000) || 0;
	}

	/**
	 * Joins a book's files into one .m4b. Its chapters are the ones its source
	 * knows (Audiobookshelf has them), or else one per file.
	 */
	async mergeBook(
		files: string[],
		meta: { title: string; author: string; signature: string; channels: number; chapterTitles: string[]; chapters?: MergedBook["chapters"] },
	): Promise<MergedBook> {
		const out = join(this.cacheDir, `${shortHash(`${files.join("|")}|${meta.signature}`)}.m4b`);
		const perFile: MergedBook["chapters"] = [];
		let start = 0;
		for (const [index, file] of files.entries()) {
			const duration = await this.durationMs(file);
			perFile.push({ startMs: start, title: meta.chapterTitles[index] || basename(file, extname(file)) });
			start += duration;
		}
		const known = (meta.chapters ?? []).filter((chapter) => start === 0 || chapter.startMs < start);
		const chapters = known.length ? known : perFile;
		if (existsSync(out)) return { path: out, chapters, durationMs: start };

		const work = `${out}.work`;
		mkdirSync(work, { recursive: true });
		try {
			const list = join(work, "files.txt");
			writeFileSync(list, files.map((file) => `file '${file.replaceAll("'", "'\\''")}'`).join("\n"));
			const metadata = join(work, "chapters.txt");
			const lines = [";FFMETADATA1", `title=${escapeMeta(meta.title)}`, `album=${escapeMeta(meta.title)}`, `artist=${escapeMeta(meta.author)}`, "genre=Audiobook"];
			chapters.forEach((chapter, index) => {
				const end = index + 1 < chapters.length ? chapters[index + 1].startMs : start;
				lines.push("[CHAPTER]", "TIMEBASE=1/1000", `START=${chapter.startMs}`, `END=${end}`, `title=${escapeMeta(chapter.title)}`);
			});
			writeFileSync(metadata, `${lines.join("\n")}\n`);
			await this.encode(
				["-f", "concat", "-safe", "0", "-i", list, "-i", metadata],
				["-map", "0:a", "-map_metadata", "1", "-map_chapters", "1", "-vn", ...this.aacArgs(aacBitrate(true, meta.channels))],
				out,
			);
		} finally {
			rmSync(work, { recursive: true, force: true });
		}
		return { path: out, chapters, durationMs: start };
	}

	private async encode(input: string[], output: string[], out: string) {
		const temp = `${out}.part`;
		try {
			await run([this.ffmpeg, "-hide_banner", "-loglevel", "error", "-y", ...input, ...output, "-f", "ipod", "-movflags", "+faststart", temp]);
			renameSync(temp, out);
		} finally {
			rmSync(temp, { force: true });
		}
	}
}

/** ffmetadata values escape =, ;, #, \ and line breaks with a backslash. */
function escapeMeta(value: string): string {
	return value.replace(/[=;#\\\n]/g, (c) => `\\${c}`);
}
