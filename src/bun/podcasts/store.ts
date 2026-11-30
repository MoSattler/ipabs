import { existsSync, mkdirSync, rmSync } from "node:fs";
import { extname, join } from "node:path";
import type { Episode, KeepRule, Show } from "../../shared/model";
import { download } from "../download";
import { shortHash } from "../ids";
import { readJson, writeJson } from "../json-file";
import { FEEDS, type Listening, type Source, type SourceItem } from "../plugins/source";
import { showArtwork } from "../sync/artwork";
import type { Library } from "../sync/planner";
import { type FeedEpisode, fetchFeed } from "./feeds";

export type StoredEpisode = FeedEpisode & {
	picked: boolean;
	played: boolean;
	positionMs: number;
};

export type StoredShow = {
	id: string;
	/** The id of the source it comes from. */
	source: string;
	feedUrl: string;
	title: string;
	author: string;
	artworkUrl: string | null;
	keep: KeepRule;
	removePlayed: boolean;
	refreshedAt: number;
	error: string | null;
	episodes: StoredEpisode[];
};

const RULE_COUNT: Record<KeepRule, number> = {
	latest1: 1,
	latest3: 3,
	latest5: 5,
	allUnplayed: Number.POSITIVE_INFINITY,
	manual: 0,
};

/**
 * The episodes a show puts on the iPod: the newest unplayed ones its rule asks
 * for, and any picked by hand. A played episode goes only if it was picked and
 * the show keeps played episodes.
 */
export function wantedEpisodeIds(show: StoredShow): Set<string> {
	const wanted = new Set<string>();
	const unplayed = show.episodes.filter((episode) => !episode.played);
	for (const episode of unplayed.slice(0, RULE_COUNT[show.keep])) wanted.add(episode.id);
	for (const episode of show.episodes) {
		if (episode.picked && !(episode.played && show.removePlayed)) wanted.add(episode.id);
	}
	return wanted;
}

/**
 * The podcast feeds the user follows, their episodes and what's downloaded: a
 * built-in source. Kept in one JSON file.
 */
export class PodcastStore implements Source {
	readonly id = FEEDS;
	private shows: StoredShow[];

	constructor(
		private readonly path: string,
		private readonly downloadsDir: string,
	) {
		// Shows saved before shows named their source.
		this.shows = readJson<StoredShow[]>(path, []).map((show) => ({ ...show, source: show.source ?? FEEDS }));
	}

	all(): StoredShow[] {
		return this.shows;
	}

	catalog(): Library {
		return { tracks: [], books: [], shows: this.shows };
	}

	async files(item: SourceItem): Promise<string[]> {
		if (item.kind !== "podcast") throw new Error("Podcast feeds only hold episodes.");
		return [await this.downloadEpisode(item.show, item.episode)];
	}

	artwork(item: SourceItem, artDir: string): Promise<string | null> {
		if (item.kind !== "podcast") return Promise.resolve(null);
		return showArtwork(item.show.artworkUrl, artDir, `show-${item.show.id}`);
	}

	saveListening(item: SourceItem, listening: Listening) {
		if (item.kind === "podcast") this.updateEpisode(item.episode.id, listening);
	}

	episodeFile(episode: FeedEpisode, showId: string): string {
		const ext = extname(new URL(episode.url).pathname).toLowerCase() || ".mp3";
		return join(this.downloadsDir, showId, `${episode.id}${ext}`);
	}

	isDownloaded(episode: FeedEpisode, showId: string): boolean {
		return existsSync(this.episodeFile(episode, showId));
	}

	async downloadEpisode(show: StoredShow, episode: StoredEpisode): Promise<string> {
		const file = this.episodeFile(episode, show.id);
		if (!existsSync(file)) {
			mkdirSync(join(this.downloadsDir, show.id), { recursive: true });
			await download(episode.url, file);
		}
		return file;
	}

	find(episodeId: string): { show: StoredShow; episode: StoredEpisode } | null {
		for (const show of this.shows) {
			const episode = show.episodes.find((e) => e.id === episodeId);
			if (episode) return { show, episode };
		}
		return null;
	}

	async follow(feedUrl: string): Promise<StoredShow> {
		const existing = this.shows.find((show) => show.feedUrl === feedUrl);
		if (existing) return existing;
		const feed = await fetchFeed(feedUrl);
		const show: StoredShow = {
			id: shortHash(feedUrl),
			source: FEEDS,
			feedUrl,
			title: feed.title,
			author: feed.author,
			artworkUrl: feed.artworkUrl,
			keep: "latest3",
			removePlayed: true,
			refreshedAt: Date.now(),
			error: null,
			episodes: feed.episodes.map((episode) => ({ ...episode, picked: false, played: false, positionMs: 0 })),
		};
		this.shows.push(show);
		this.save();
		return show;
	}

	unfollow(id: string) {
		this.shows = this.shows.filter((show) => show.id !== id);
		rmSync(join(this.downloadsDir, id), { recursive: true, force: true });
		this.save();
	}

	/** Reads every show's feed again, keeping what's known about the episodes it still lists. */
	async refresh() {
		for (const show of this.shows) {
			try {
				const feed = await fetchFeed(show.feedUrl);
				const known = new Map(show.episodes.map((episode) => [episode.id, episode]));
				show.title = feed.title;
				show.author = feed.author;
				show.artworkUrl = feed.artworkUrl;
				show.episodes = feed.episodes.map((episode) => {
					const old = known.get(episode.id);
					return { ...episode, picked: old?.picked ?? false, played: old?.played ?? false, positionMs: old?.positionMs ?? 0 };
				});
				show.refreshedAt = Date.now();
				show.error = null;
			} catch (error) {
				show.error = (error as Error).message;
			}
		}
		this.save();
	}

	update(id: string, change: Partial<Pick<StoredShow, "keep" | "removePlayed">>) {
		const show = this.shows.find((s) => s.id === id);
		if (!show) return;
		Object.assign(show, change);
		this.save();
	}

	updateEpisode(id: string, change: Partial<Pick<StoredEpisode, "picked" | "played" | "positionMs">>) {
		const found = this.find(id);
		if (!found) return;
		Object.assign(found.episode, change);
		this.save();
	}

	save() {
		writeJson(this.path, this.shows);
	}

	/** The shows as the UI shows them, with what's on the iPod. */
	describe(onDevice: Set<string>): Show[] {
		return this.shows.map((show) => {
			const wanted = wantedEpisodeIds(show);
			const episodes: Episode[] = show.episodes.map((episode) => ({
				id: episode.id,
				showId: show.id,
				title: episode.title,
				publishedAt: episode.publishedAt,
				durationMs: episode.durationMs,
				sizeBytes: episode.sizeBytes,
				downloaded: this.isDownloaded(episode, show.id),
				picked: episode.picked,
				wanted: wanted.has(episode.id),
				onDevice: onDevice.has(`episode:${episode.id}`),
				played: episode.played,
				positionMs: episode.positionMs,
			}));
			return {
				id: show.id,
				title: show.title,
				author: show.author,
				feedUrl: show.feedUrl,
				artworkUrl: show.artworkUrl,
				keep: show.keep,
				removePlayed: show.removePlayed,
				episodes,
				refreshedAt: show.refreshedAt,
				error: show.error,
			};
		});
	}
}
