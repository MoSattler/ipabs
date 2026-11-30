/**
 * Audiobookshelf: audiobooks and podcasts from the user's server, with where
 * they are in each kept in step both ways (the core does the comparing,
 * `sync/listening.ts`). Books made of several files are merged into one .m4b
 * on this computer, with the chapters Audiobookshelf knows.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readJson, writeJson } from "../../json-file";
import type { LibraryBook } from "../../library/audiobooks";
import type { StoredEpisode, StoredShow } from "../../podcasts/store";
import type { Library } from "../../sync/planner";
import { serverAddress } from "../address";
import { REDIRECT_URI } from "../browser";
import type { CoverItem, Listening, PluginContext, PluginDefinition, SignedIn, Source, SourceItem } from "../source";
import { AbsClient, type AbsItem, type AbsMedia, type AbsProgress, type AbsSession } from "./client";

export const AUDIOBOOKSHELF = "audiobookshelf";

/** How many items' details are asked for at once, when the listing leaves them out. */
const PARALLEL = 6;

/** A book's files are named "<ino><ext>", so a download keeps its extension. */
const fileName = (ino: string, ext: string) => `${ino}${!ext || ext.startsWith(".") ? ext : `.${ext}`}`;
const inoOf = (name: string) => name.replace(/\.[^.]+$/, "");

const spotOf = (progress: AbsProgress | undefined) =>
	progress ? { positionMs: Math.round(progress.currentTime * 1000), finished: progress.isFinished } : null;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** An episode's notes as plain text, for the iPod: breaks become spaces, other tags go, entities are decoded. */
export function plainText(html: string): string {
	return html
		.replace(/<(br|\/p|\/div|\/li|\/h\d)\b[^>]*>/gi, " ")
		.replace(/<[^>]+>/g, "")
		.replace(/&(#\d+|#x[\da-f]+|\w+);/gi, (entity, name: string) => {
			if (name[0] !== "#") return ENTITIES[name.toLowerCase()] ?? entity;
			const code = name[1].toLowerCase() === "x" ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
			return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
		})
		.replace(/\s+/g, " ")
		.trim();
}

/** A library item as a book, or null when it has no audio (an ebook). */
export function toBook(item: AbsItem, media: AbsMedia, progress: AbsProgress | undefined): LibraryBook | null {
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

/** Where an episode's audio is on the server. */
type EpisodeFile = { itemId: string; episodeId: string; ino: string; ext: string };

/** A podcast item as a show, with the episodes the server has downloaded, newest first. */
export function toShow(item: AbsItem, media: AbsMedia, progress: Map<string, AbsProgress>): { show: StoredShow; files: Map<string, EpisodeFile> } {
	const files = new Map<string, EpisodeFile>();
	const episodes: StoredEpisode[] = [];
	for (const episode of media.episodes ?? []) {
		const audio = episode.audioFile;
		if (!audio) continue;
		const id = `abs-${episode.id}`;
		const published = episode.publishedAt ?? (episode.pubDate ? Date.parse(episode.pubDate) : 0);
		const place = progress.get(`${item.id}/${episode.id}`);
		files.set(id, { itemId: item.id, episodeId: episode.id, ino: audio.ino, ext: audio.metadata.ext });
		episodes.push({
			id,
			guid: episode.id,
			title: episode.title?.trim() || "Untitled episode",
			publishedAt: Number.isNaN(published) ? 0 : published,
			durationMs: Math.round((audio.duration || episode.duration || 0) * 1000),
			sizeBytes: audio.metadata.size,
			// The feed's address for it: how the same episode put on by another app is recognised.
			url: episode.enclosure?.url ?? "",
			mimeType: episode.enclosure?.type ?? "audio/mpeg",
			description: plainText(episode.description ?? ""),
			played: place?.isFinished ?? false,
			positionMs: place ? Math.round(place.currentTime * 1000) : 0,
		});
	}
	episodes.sort((a, b) => b.publishedAt - a.publishedAt);
	return {
		show: {
			id: `abs-${item.id}`,
			source: AUDIOBOOKSHELF,
			feedUrl: media.metadata.feedUrl ?? "",
			title: media.metadata.title?.trim() || "Untitled show",
			author: media.metadata.author?.trim() ?? "",
			artworkUrl: media.metadata.imageUrl ?? null,
			refreshedAt: Date.now(),
			error: null,
			episodes,
		},
		files,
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
	/** Shows aren't kept between runs: they appear once the server answers. */
	private shows: StoredShow[] = [];
	private episodeFiles = new Map<string, EpisodeFile>();
	private readonly listingPath: string;

	constructor(
		private readonly client: AbsClient,
		private readonly context: PluginContext,
	) {
		// The books it listed last time, until the server answers. Places from
		// back then may be out of date, so none are trusted until it does.
		this.listingPath = join(context.cacheDir, "books.json");
		this.books = readJson<LibraryBook[]>(this.listingPath, []).map((book) => ({ ...book, listening: null }));
	}

	catalog(): Library {
		return { tracks: [], books: this.books, shows: this.shows };
	}

	signOut() {
		return this.client.signOut();
	}

	async refresh() {
		const [{ mediaProgress }, libraries] = await Promise.all([this.client.me(), this.client.libraries()]);
		const progress = new Map(mediaProgress.map((p) => [p.episodeId ? `${p.libraryItemId}/${p.episodeId}` : p.libraryItemId, p]));
		const before = new Map(this.books.map((book) => [book.path, book]));
		const books: LibraryBook[] = [];
		const shows: StoredShow[] = [];
		const episodeFiles = new Map<string, EpisodeFile>();

		for (const library of libraries) {
			const items = (await this.client.items(library.id)).filter((item) => !item.isMissing && !item.isInvalid);
			if (library.mediaType === "book") {
				const listed = await eachLimited(items, PARALLEL, async (item) => {
					if (Array.isArray(item.media.audioFiles)) return toBook(item, item.media, progress.get(item.id));
					// A short listing: reuse what's known of an unchanged book, or ask for its details.
					const known = before.get(item.id);
					if (known && known.signature === String(item.updatedAt)) return { ...known, listening: spotOf(progress.get(item.id)) };
					const full = await this.client.item(item.id);
					return toBook(full, full.media, progress.get(item.id));
				});
				for (const book of listed) if (book) books.push(book);
			} else if (library.mediaType === "podcast") {
				const listed = await eachLimited(items, PARALLEL, async (item) =>
					Array.isArray(item.media.episodes) ? item : await this.client.item(item.id),
				);
				for (const item of listed) {
					const { show, files } = toShow(item, item.media, progress);
					shows.push(show);
					for (const [id, file] of files) episodeFiles.set(id, file);
				}
			}
		}
		this.books = books;
		this.shows = shows;
		this.episodeFiles = episodeFiles;
		writeJson(this.listingPath, books);
	}

	/** Downloads an item's files once, into the plugin's cache. A book changed on the server is downloaded again. */
	async files(item: SourceItem): Promise<string[]> {
		if (item.kind === "podcast") {
			const where = this.episodeFiles.get(item.episode.id);
			if (!where) throw new Error("Audiobookshelf doesn't list this episode any more.");
			const dir = join(this.context.cacheDir, "podcasts", where.itemId);
			mkdirSync(dir, { recursive: true });
			const path = join(dir, fileName(where.episodeId, where.ext));
			if (!existsSync(path)) await this.client.downloadFile(where.itemId, where.ino, path);
			return [path];
		}
		if (item.kind !== "audiobook") throw new Error("Audiobookshelf brings audiobooks and podcasts.");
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

	/** The cover the server has for a book or a show: its library item's. A show's id is its item's, after "abs-". */
	async artwork(item: CoverItem, artDir: string): Promise<string | null> {
		const target =
			item.kind === "audiobook"
				? { itemId: item.book.path, name: `abs-${item.book.path}-${item.book.signature}.jpg` }
				: item.kind === "podcast"
					? { itemId: item.show.id.slice("abs-".length), name: `abs-show-${item.show.id}.jpg` }
					: null;
		if (!target?.itemId) return null;
		const path = join(artDir, target.name);
		if (existsSync(path)) return path;
		mkdirSync(artDir, { recursive: true });
		try {
			await this.client.downloadCover(target.itemId, path);
			return path;
		} catch {
			return null;
		}
	}

	/** Saves where the iPod is in a book or an episode to the server. */
	async saveListening(item: SourceItem, listening: Listening) {
		const place = { positionMs: listening.positionMs, finished: listening.played };
		if (item.kind === "audiobook") {
			const { book } = item;
			await this.client.saveProgress(book.path, null, {
				currentTime: listening.positionMs / 1000,
				duration: book.durationMs / 1000,
				isFinished: listening.played,
			});
			this.books = this.books.map((b) => (b.key === book.key ? { ...b, listening: place } : b));
			writeJson(this.listingPath, this.books);
		} else if (item.kind === "podcast") {
			const where = this.episodeFiles.get(item.episode.id);
			if (!where) return;
			await this.client.saveProgress(where.itemId, where.episodeId, {
				currentTime: listening.positionMs / 1000,
				duration: item.episode.durationMs / 1000,
				isFinished: listening.played,
			});
			this.shows = this.shows.map((show) =>
				show.id !== item.show.id
					? show
					: { ...show, episodes: show.episodes.map((e) => (e.id === item.episode.id ? { ...e, played: listening.played, positionMs: listening.positionMs } : e)) },
			);
		}
	}
}

/** Who a new session is, and the session to keep. */
function signedIn(url: string, { username, session }: { username: string; session: AbsSession }): SignedIn {
	return { account: `${username} on ${new URL(serverAddress(url)).host}`, credentials: session };
}

export const audiobookshelf: PluginDefinition = {
	id: AUDIOBOOKSHELF,
	name: "Audiobookshelf",
	description: "Audiobooks and podcasts from your Audiobookshelf server. Where you are in each is kept in step both ways.",
	kinds: ["audiobook", "podcast"],
	fields: [
		{ key: "url", label: "Server address", kind: "url", placeholder: "https://abs.example.com" },
		{ key: "username", label: "Username", kind: "text" },
		{ key: "password", label: "Password", kind: "secret", help: "Used once to sign in. Like the Audiobookshelf app, ipabs keeps a session, not your password." },
	],
	async signIn(settings) {
		return signedIn(settings.url, await AbsClient.signIn(settings.url, settings.username, settings.password));
	},
	sso: {
		fields: ["url"],
		help: `Your Audiobookshelf has to allow ipabs once: in Settings, Authentication, add ${REDIRECT_URI} to Allowed Mobile Redirect URIs.`,
		async signIn(settings, browser) {
			return signedIn(settings.url, await AbsClient.signInWithBrowser(settings.url, browser));
		},
	},
	create(settings, credentials, context) {
		const session = { accessToken: credentials.accessToken ?? "", refreshToken: credentials.refreshToken ?? "" };
		return new AudiobookshelfSource(new AbsClient(settings.url, session, (renewed) => context.saveCredentials(renewed)), context);
	},
};
