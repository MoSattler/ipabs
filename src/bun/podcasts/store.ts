import { existsSync, mkdirSync, rmSync } from "node:fs";
import { extname, join } from "node:path";
import type { KeepRule } from "../../shared/model";
import { download } from "../download";
import { shortHash } from "../ids";
import { readJson, writeJson } from "../json-file";
import { type CoverItem, FEEDS, type Listening, type Source, type SourceItem } from "../plugins/source";
import { showArtwork } from "../sync/artwork";
import type { Library } from "../sync/planner";
import { type FeedEpisode, fetchFeed } from "./feeds";
import type { ShowRule } from "./rules";

/** An episode, and where you are in it as its source knows. */
export type StoredEpisode = FeedEpisode & {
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
	refreshedAt: number;
	error: string | null;
	episodes: StoredEpisode[];
};

/** A show as saved, which may still carry the choices earlier versions kept with it, and no source. */
type SavedShow = Omit<StoredShow, "source" | "episodes"> & {
	source?: string;
	keep?: KeepRule;
	removePlayed?: boolean;
	episodes: (StoredEpisode & { picked?: boolean })[];
};

/**
 * The podcast feeds the user follows, their episodes and what's downloaded: a
 * built-in source. Kept in one JSON file.
 */
export class PodcastStore implements Source {
	readonly id = FEEDS;
	private shows: StoredShow[];
	private legacy: { rules: Record<string, ShowRule>; picked: string[] } | null = null;

	constructor(
		private readonly path: string,
		private readonly downloadsDir: string,
	) {
		const saved = readJson<SavedShow[]>(path, []);
		const rules: Record<string, ShowRule> = {};
		const picked: string[] = [];
		this.shows = saved.map(({ keep, removePlayed, ...show }) => {
			if (keep) rules[show.id] = { keep, removePlayed: removePlayed ?? true };
			return {
				...show,
				// Shows saved before shows named their source.
				source: show.source ?? FEEDS,
				episodes: show.episodes.map(({ picked: wasPicked, ...episode }) => {
					if (wasPicked) picked.push(episode.id);
					return episode;
				}),
			};
		});
		if (Object.keys(rules).length || picked.length) this.legacy = { rules, picked };
	}

	/**
	 * Hands over the keep rules and picks saved with the shows by earlier
	 * versions, once, for the app's settings, and saves the shows without them.
	 */
	takeLegacyChoices(): { rules: Record<string, ShowRule>; picked: string[] } | null {
		const legacy = this.legacy;
		this.legacy = null;
		if (legacy) this.save();
		return legacy;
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

	artwork(item: CoverItem, artDir: string): Promise<string | null> {
		if (item.kind !== "podcast") return Promise.resolve(null);
		return showArtwork(item.show.artworkUrl, artDir, `show-${item.show.id}`);
	}

	saveListening(item: SourceItem, listening: Listening) {
		if (item.kind === "podcast") this.updateEpisode(item.episode.id, listening);
	}

	private episodeFile(episode: FeedEpisode, showId: string): string {
		const ext = extname(new URL(episode.url).pathname).toLowerCase() || ".mp3";
		return join(this.downloadsDir, showId, `${episode.id}${ext}`);
	}

	async downloadEpisode(show: StoredShow, episode: StoredEpisode): Promise<string> {
		const file = this.episodeFile(episode, show.id);
		if (!existsSync(file)) {
			mkdirSync(join(this.downloadsDir, show.id), { recursive: true });
			await download(episode.url, file);
		}
		return file;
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
			refreshedAt: Date.now(),
			error: null,
			episodes: feed.episodes.map((episode) => ({ ...episode, played: false, positionMs: 0 })),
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

	/** Reads every show's feed again, keeping where you are in the episodes it still lists. */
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
					return { ...episode, played: old?.played ?? false, positionMs: old?.positionMs ?? 0 };
				});
				show.refreshedAt = Date.now();
				show.error = null;
			} catch (error) {
				show.error = (error as Error).message;
			}
		}
		this.save();
	}

	updateEpisode(id: string, change: Partial<Pick<StoredEpisode, "played" | "positionMs">>) {
		for (const show of this.shows) {
			const episode = show.episodes.find((e) => e.id === id);
			if (!episode) continue;
			Object.assign(episode, change);
			this.save();
			return;
		}
	}

	save() {
		writeJson(this.path, this.shows);
	}
}
