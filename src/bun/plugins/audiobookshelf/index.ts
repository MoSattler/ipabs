/**
 * Audiobookshelf: audiobooks from the user's server, with their place in each
 * book kept in step both ways (the core does the comparing, `sync/listening.ts`).
 * Books made of several files are merged into one .m4b on this computer, with
 * the chapters Audiobookshelf knows.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readJson, writeJson } from "../../json-file";
import type { LibraryBook } from "../../library/audiobooks";
import type { Library } from "../../sync/planner";
import type { Listening, PluginContext, PluginDefinition, Source, SourceItem } from "../source";
import { type AbsBook, AbsClient, type AbsItem, type AbsProgress } from "./client";

export const AUDIOBOOKSHELF = "audiobookshelf";

/** How many books' details are asked for at once, when the listing leaves them out. */
const PARALLEL = 6;

/** A book's files are named "<ino><ext>", so a download keeps its extension. */
const fileName = (ino: string, ext: string) => `${ino}${!ext || ext.startsWith(".") ? ext : `.${ext}`}`;
const inoOf = (name: string) => name.replace(/\.[^.]+$/, "");

const spotOf = (progress: AbsProgress | undefined) =>
	progress ? { positionMs: Math.round(progress.currentTime * 1000), finished: progress.isFinished } : null;

/** A library item as a book, or null when it has no audio (an ebook). */
export function toBook(item: AbsItem, media: AbsBook, progress: AbsProgress | undefined): LibraryBook | null {
	const files = (media.audioFiles ?? []).filter((file) => !file.exclude).sort((a, b) => a.index - b.index);
	if (files.length === 0) return null;
	const first = files[0];
	const codec = (first.codec ?? "").toLowerCase();
	const ext = first.metadata.ext.replace(".", "").toLowerCase();
	const author = media.metadata.authorName?.trim() || media.metadata.authors?.map((a) => a.name).join(", ") || "Unknown author";
	return {
		id: `abs-${item.id}`,
		key: `book:abs:${item.id}`,
		source: AUDIOBOOKSHELF,
		path: item.id,
		files: files.map((file) => fileName(file.ino, file.metadata.ext)),
		title: media.metadata.title?.trim() || "Untitled",
		author,
		durationMs: Math.round((media.duration ?? files.reduce((sum, file) => sum + file.duration, 0)) * 1000),
		sizeBytes: media.size ?? files.reduce((sum, file) => sum + file.metadata.size, 0),
		chapters: (media.chapters ?? []).map((chapter) => ({ startMs: Math.round(chapter.start * 1000), title: chapter.title || `Chapter ${chapter.id + 1}` })),
		fileTitles: files.map((file) => file.metaTags?.tagTitle?.trim() || file.metadata.filename.replace(/\.[^.]+$/, "")),
		audio: {
			codec,
			container: ext === "m4b" ? "m4a" : ext,
			// Audiobookshelf doesn't say. Books are recorded at 44.1 or 48 kHz, which every iPod plays.
			sampleRate: 44100,
			bitsPerSample: null,
			channels: first.channels ?? 2,
			bitrate: Math.round((first.bitRate ?? 0) / 1000),
			durationMs: Math.round(first.duration * 1000),
			lossless: /flac|alac|pcm|wav/.test(codec),
		},
		signature: String(item.updatedAt),
		listening: spotOf(progress),
	};
}

async function eachLimited<T, R>(items: T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
	const results: R[] = new Array(items.length);
	let next = 0;
	const worker = async () => {
		while (next < items.length) {
			const index = next++;
			results[index] = await work(items[index]);
		}
	};
	await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
	return results;
}

class AudiobookshelfSource implements Source {
	readonly id = AUDIOBOOKSHELF;
	private books: LibraryBook[];
	private readonly listingPath: string;

	constructor(
		private readonly client: AbsClient,
		private readonly context: PluginContext,
	) {
		// What it listed last time, until the server answers. Places from back
		// then may be out of date, so none are trusted until it does.
		this.listingPath = join(context.cacheDir, "books.json");
		this.books = readJson<LibraryBook[]>(this.listingPath, []).map((book) => ({ ...book, listening: null }));
	}

	catalog(): Library {
		return { tracks: [], books: this.books, shows: [] };
	}

	async refresh() {
		const [{ mediaProgress }, libraries] = await Promise.all([this.client.me(), this.client.libraries()]);
		const progress = new Map(mediaProgress.filter((p) => !p.episodeId).map((p) => [p.libraryItemId, p]));
		const before = new Map(this.books.map((book) => [book.path, book]));
		const books: LibraryBook[] = [];
		for (const library of libraries.filter((l) => l.mediaType === "book")) {
			const items = (await this.client.items(library.id)).filter((item) => !item.isMissing && !item.isInvalid);
			const listed = await eachLimited(items, PARALLEL, async (item) => {
				if (Array.isArray(item.media.audioFiles)) return toBook(item, item.media, progress.get(item.id));
				// A short listing: reuse what's known of an unchanged book, or ask for its details.
				const known = before.get(item.id);
				if (known && known.signature === String(item.updatedAt)) return { ...known, listening: spotOf(progress.get(item.id)) };
				const full = await this.client.item(item.id);
				return toBook(full, full.media, progress.get(item.id));
			});
			for (const book of listed) if (book) books.push(book);
		}
		this.books = books;
		writeJson(this.listingPath, books);
	}

	/** Downloads a book's files once, into the plugin's cache. A book changed on the server is downloaded again. */
	async files(item: SourceItem): Promise<string[]> {
		if (item.kind !== "audiobook") throw new Error("Audiobookshelf brings audiobooks.");
		const { book } = item;
		const dir = join(this.context.cacheDir, "books", book.path);
		const stamp = join(dir, "signature");
		if (existsSync(stamp) && readFileSync(stamp, "utf8") !== book.signature) rmSync(dir, { recursive: true, force: true });
		mkdirSync(dir, { recursive: true });
		writeFileSync(stamp, book.signature);
		const paths: string[] = [];
		for (const [index, name] of book.files.entries()) {
			const path = join(dir, `${String(index + 1).padStart(3, "0")}-${name}`);
			if (!existsSync(path)) await this.client.downloadFile(book.path, inoOf(name), path);
			paths.push(path);
		}
		return paths;
	}

	async artwork(item: SourceItem, artDir: string): Promise<string | null> {
		if (item.kind !== "audiobook") return null;
		const { book } = item;
		const path = join(artDir, `abs-${book.path}-${book.signature}.jpg`);
		if (existsSync(path)) return path;
		mkdirSync(artDir, { recursive: true });
		try {
			await this.client.downloadCover(book.path, path);
			return path;
		} catch {
			return null;
		}
	}

	/** Saves the iPod's place in a book to the server. */
	async saveListening(item: SourceItem, listening: Listening) {
		if (item.kind !== "audiobook") return;
		const { book } = item;
		await this.client.saveProgress(book.path, null, {
			currentTime: listening.positionMs / 1000,
			duration: book.durationMs / 1000,
			isFinished: listening.played,
		});
		const spot = { positionMs: listening.positionMs, finished: listening.played };
		this.books = this.books.map((b) => (b.key === book.key ? { ...b, listening: spot } : b));
		writeJson(this.listingPath, this.books);
	}
}

export const audiobookshelf: PluginDefinition = {
	id: AUDIOBOOKSHELF,
	name: "Audiobookshelf",
	description: "Audiobooks from your Audiobookshelf server. Your place in each book is kept in step both ways.",
	kinds: ["audiobook"],
	fields: [
		{ key: "url", label: "Server address", kind: "url", placeholder: "https://abs.example.com" },
		{
			key: "apiKey",
			label: "API key",
			kind: "secret",
			help: "In Audiobookshelf: Settings, API Keys, Add API Key. Older servers show an API token on your user's page instead.",
		},
	],
	async check(settings) {
		const client = new AbsClient(settings.url, settings.apiKey);
		const { username } = await client.me();
		return `${username} on ${client.host}`;
	},
	create(settings, context) {
		return new AudiobookshelfSource(new AbsClient(settings.url, settings.apiKey), context);
	},
};
