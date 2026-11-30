import { statSync } from "node:fs";
import { basename, extname } from "node:path";
import { parseFile } from "music-metadata";
import { pathKey, shortHash } from "../ids";
import { readJson, writeJson } from "../json-file";
import { audioFilesIn, isAudioFile, subfoldersOf } from "./files";
import { type AudioInfo, readAudio } from "./music";

export type Chapter = { startMs: number; title: string };

export type LibraryBook = {
	id: string;
	key: string;
	/** The book's file, or its folder when it's made of several files. */
	path: string;
	files: string[];
	title: string;
	author: string;
	durationMs: number;
	sizeBytes: number;
	/** Chapters inside a single-file book. A book of several files gets one chapter per file when merged. */
	chapters: Chapter[];
	/** Each file's title tag, or its name: the chapter names when the files are merged. */
	fileTitles: string[];
	/** The first file's audio format, which decides whether a single-file book is copied as it is. */
	audio: AudioInfo;
	signature: string;
};

/**
 * The books in the audiobook folders. A book is either an audio file directly
 * in an audiobook folder, or a folder with audio files in it: those are merged
 * into one file, in name order, when the book goes on the iPod.
 */
export class AudiobookLibrary {
	private books = new Map<string, LibraryBook>();

	constructor(private readonly cachePath: string) {
		for (const book of readJson<LibraryBook[]>(cachePath, [])) this.books.set(book.id, book);
	}

	all(): LibraryBook[] {
		return [...this.books.values()];
	}

	byKey(key: string): LibraryBook | undefined {
		for (const book of this.books.values()) if (book.key === key) return book;
		return undefined;
	}

	async scan(folders: string[]): Promise<LibraryBook[]> {
		const next = new Map<string, LibraryBook>();
		for (const folder of folders) {
			for (const file of audioFilesIn(folder)) await this.add(next, file, [file]);
			for (const sub of subfoldersOf(folder)) await this.scanFolder(next, sub);
		}
		this.books = next;
		writeJson(this.cachePath, this.all());
		return this.all();
	}

	/** A folder with audio files in it is a book; one without may hold books (an author's folder). */
	private async scanFolder(next: Map<string, LibraryBook>, folder: string) {
		const files = audioFilesIn(folder);
		if (files.length > 0) await this.add(next, folder, files);
		for (const sub of subfoldersOf(folder)) await this.scanFolder(next, sub);
	}

	private async add(next: Map<string, LibraryBook>, path: string, files: string[]) {
		const id = shortHash(pathKey(path));
		let size = 0;
		let latest = 0;
		for (const file of files) {
			const stat = statSync(file);
			size += stat.size;
			latest = Math.max(latest, stat.mtimeMs);
		}
		const signature = `${files.length}:${size}:${latest}`;
		const cached = this.books.get(id);
		if (cached && cached.signature === signature) {
			next.set(id, cached);
			return;
		}
		try {
			next.set(id, await readBook(id, path, files, size, signature));
		} catch {
			// Unreadable files: the book is left out until they can be read.
		}
	}
}

async function readBook(id: string, path: string, files: string[], size: number, signature: string): Promise<LibraryBook> {
	const first = await readAudio(files[0]);
	const titleOf = (file: string, title: string | undefined) => title?.trim() || basename(file, extname(file));
	let durationMs = first.info.durationMs;
	const fileTitles = [titleOf(files[0], first.common.title)];
	for (const file of files.slice(1)) {
		const { info, common } = await readAudio(file);
		durationMs += info.durationMs;
		fileTitles.push(titleOf(file, common.title));
	}

	const single = files.length === 1;
	const fallbackTitle = single && isAudioFile(path) ? basename(path, extname(path)) : basename(path);
	return {
		id,
		key: `book:${id}`,
		path,
		files,
		title: (single ? first.common.album || first.common.title : first.common.album)?.trim() || fallbackTitle,
		author: first.common.albumArtist?.trim() || first.common.artist?.trim() || "Unknown author",
		durationMs,
		sizeBytes: size,
		chapters: single ? await readChapters(files[0]) : [],
		fileTitles,
		audio: first.info,
		signature,
	};
}

/** The chapters inside a file, when it has any. */
export async function readChapters(file: string): Promise<Chapter[]> {
	try {
		const meta = await parseFile(file, { skipCovers: true, includeChapters: true });
		return (meta.format.chapters ?? []).map((chapter, index) => ({
			startMs: Math.round((chapter.start / (chapter.timeScale ?? 1)) * 1000),
			title: chapter.title || `Chapter ${index + 1}`,
		}));
	} catch {
		return [];
	}
}
