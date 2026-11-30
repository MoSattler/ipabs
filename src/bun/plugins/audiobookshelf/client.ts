/**
 * The parts of Audiobookshelf's API the plugin uses. Durations and places are
 * in seconds, timestamps in milliseconds, as Audiobookshelf sends them.
 */
import { download, REQUEST_TIMEOUT_MS, USER_AGENT } from "../../download";

export type AbsAudioFile = {
	index: number;
	ino: string;
	metadata: { filename: string; ext: string; size: number };
	duration: number;
	/** Bits per second. */
	bitRate?: number;
	codec?: string;
	channels?: number;
	exclude?: boolean;
	metaTags?: { tagTitle?: string };
};

export type AbsChapter = { id: number; start: number; end: number; title: string };

/** A podcast episode the server has downloaded: only those are listed. */
export type AbsEpisode = {
	id: string;
	title?: string | null;
	/** HTML. */
	description?: string | null;
	publishedAt?: number | null;
	pubDate?: string | null;
	enclosure?: { url?: string; type?: string } | null;
	audioFile?: AbsAudioFile | null;
	duration?: number;
};

/** A book's or a podcast's media. A short listing leaves out the audio files, chapters and episodes. */
export type AbsMedia = {
	metadata: {
		title: string | null;
		/** Books. */
		authorName?: string | null;
		authors?: { name: string }[];
		/** Podcasts. */
		author?: string | null;
		feedUrl?: string | null;
		imageUrl?: string | null;
	};
	duration?: number;
	size?: number;
	audioFiles?: AbsAudioFile[];
	chapters?: AbsChapter[];
	episodes?: AbsEpisode[];
};

export type AbsItem = {
	id: string;
	mediaType: "book" | "podcast";
	updatedAt: number;
	isMissing?: boolean;
	isInvalid?: boolean;
	media: AbsMedia;
};

export type AbsLibrary = { id: string; name: string; mediaType: "book" | "podcast" };

export type AbsProgress = {
	libraryItemId: string;
	episodeId?: string | null;
	currentTime: number;
	duration: number;
	isFinished: boolean;
	lastUpdate: number;
};

const PAGE_SIZE = 200;

/** "abs.example.com/" → "https://abs.example.com". */
export function serverAddress(url: string): string {
	let address = url.trim().replace(/\/+$/, "");
	if (!/^https?:\/\//i.test(address)) address = `https://${address}`;
	try {
		return new URL(address).toString().replace(/\/+$/, "");
	} catch {
		throw new Error("That server address doesn't look right.");
	}
}

export class AbsClient {
	readonly address: string;

	constructor(
		url: string,
		private readonly apiKey: string,
	) {
		this.address = serverAddress(url);
	}

	get host(): string {
		return new URL(this.address).host;
	}

	private get auth() {
		return { Authorization: `Bearer ${this.apiKey}` };
	}

	private async request<T>(path: string, method = "GET", body?: unknown): Promise<T> {
		let response: Response;
		try {
			response = await fetch(`${this.address}${path}`, {
				method,
				headers: { ...this.auth, "User-Agent": USER_AGENT, ...(body ? { "Content-Type": "application/json" } : {}) },
				body: body ? JSON.stringify(body) : undefined,
				signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
			});
		} catch (error) {
			throw new Error(`Couldn't reach ${this.host}: ${(error as Error).message}`);
		}
		if (response.status === 401) throw new Error("Audiobookshelf didn't accept that API key.");
		if (response.status === 403) throw new Error("This Audiobookshelf account isn't allowed to do that.");
		if (!response.ok) throw new Error(`Audiobookshelf answered ${response.status}.`);
		const text = await response.text();
		// Changes are answered with a plain "OK".
		if (method !== "GET") return null as T;
		try {
			return JSON.parse(text) as T;
		} catch {
			throw new Error(`${this.host} didn't answer like an Audiobookshelf server.`);
		}
	}

	/** Who the key belongs to, and where they are in everything they've played. */
	async me(): Promise<{ username: string; mediaProgress: AbsProgress[] }> {
		const me = await this.request<{ username?: string; mediaProgress?: AbsProgress[] } | null>("/api/me");
		if (!me?.username) throw new Error(`${this.host} didn't answer like an Audiobookshelf server.`);
		return { username: me.username, mediaProgress: me.mediaProgress ?? [] };
	}

	async libraries(): Promise<AbsLibrary[]> {
		return (await this.request<{ libraries: AbsLibrary[] }>("/api/libraries")).libraries ?? [];
	}

	/** Every item in a library, a page at a time. */
	async items(libraryId: string): Promise<AbsItem[]> {
		const items: AbsItem[] = [];
		for (let page = 0; ; page++) {
			const { results, total } = await this.request<{ results: AbsItem[]; total: number }>(
				`/api/libraries/${encodeURIComponent(libraryId)}/items?limit=${PAGE_SIZE}&page=${page}&minified=0`,
			);
			items.push(...results);
			if (results.length < PAGE_SIZE || items.length >= total) return items;
		}
	}

	/** One item in full: a book's audio files and chapters, or a podcast's episodes. */
	item(id: string): Promise<AbsItem> {
		return this.request<AbsItem>(`/api/items/${encodeURIComponent(id)}?expanded=1`);
	}

	downloadFile(itemId: string, ino: string, path: string) {
		return download(`${this.address}/api/items/${encodeURIComponent(itemId)}/file/${encodeURIComponent(ino)}/download`, path, this.auth);
	}

	downloadCover(itemId: string, path: string) {
		return download(`${this.address}/api/items/${encodeURIComponent(itemId)}/cover?width=600&format=jpeg`, path, this.auth);
	}

	/** Saves where the user is in a book (or, with an episode id, an episode). */
	async saveProgress(itemId: string, episodeId: string | null, place: { currentTime: number; duration: number; isFinished: boolean }) {
		const progress = place.isFinished ? 1 : place.duration > 0 ? Math.min(1, place.currentTime / place.duration) : 0;
		const path = `/api/me/progress/${encodeURIComponent(itemId)}${episodeId ? `/${encodeURIComponent(episodeId)}` : ""}`;
		await this.request(path, "PATCH", { ...place, progress });
	}
}
