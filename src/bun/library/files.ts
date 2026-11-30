import { readdirSync } from "node:fs";
import { extname, join } from "node:path";
import { naturalCompare } from "../ids";

export const AUDIO_EXTENSIONS = new Set([
	".mp3",
	".m4a",
	".m4b",
	".aac",
	".flac",
	".ogg",
	".oga",
	".opus",
	".wav",
	".aif",
	".aiff",
]);

export const isAudioFile = (name: string) => AUDIO_EXTENSIONS.has(extname(name).toLowerCase());

/** The audio files directly in a folder, in natural order. Hidden files (macOS "._" files too) are left out. */
export function audioFilesIn(folder: string): string[] {
	try {
		return readdirSync(folder, { withFileTypes: true })
			.filter((entry) => entry.isFile() && !entry.name.startsWith(".") && isAudioFile(entry.name))
			.map((entry) => entry.name)
			.sort(naturalCompare)
			.map((name) => join(folder, name));
	} catch {
		return [];
	}
}

/** The visible subfolders of a folder, in natural order. */
export function subfoldersOf(folder: string): string[] {
	try {
		return readdirSync(folder, { withFileTypes: true })
			.filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
			.map((entry) => entry.name)
			.sort(naturalCompare)
			.map((name) => join(folder, name));
	} catch {
		return [];
	}
}

/** Every audio file under a folder, at any depth. */
export function allAudioFiles(folder: string): string[] {
	const files = audioFilesIn(folder);
	for (const sub of subfoldersOf(folder)) files.push(...allAudioFiles(sub));
	return files;
}
