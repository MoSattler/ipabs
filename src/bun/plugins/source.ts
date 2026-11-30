/**
 * The plugin interface.
 *
 * A source is anything music, audiobooks or podcasts come from: the built-in
 * music folders, audiobook folders and podcast feeds, and every plugin once
 * it's connected. A source lists what it has and delivers files. The core owns
 * everything else: the iPod, conversion, the sync plan and its safety rules.
 */
import type { Kind, PluginField } from "../../shared/model";
import type { LibraryBook } from "../library/audiobooks";
import type { LibraryTrack } from "../library/music";
import type { StoredEpisode, StoredShow } from "../podcasts/store";
import type { Library } from "../sync/planner";

/** The built-in sources. Every library item names its source in `source`. */
export const MUSIC_FOLDERS = "music-folders";
export const AUDIOBOOK_FOLDERS = "audiobook-folders";
export const FEEDS = "feeds";

/** Something that becomes one track on the iPod. */
export type SourceItem =
	| { kind: "music"; track: LibraryTrack }
	| { kind: "audiobook"; book: LibraryBook }
	| { kind: "podcast"; show: StoredShow; episode: StoredEpisode };

/** Something with a cover: an album, through any of its tracks, a book, or a show. A `SourceItem` is one too. */
export type CoverItem =
	| { kind: "music"; track: LibraryTrack }
	| { kind: "audiobook"; book: LibraryBook }
	| { kind: "podcast"; show: StoredShow };

/** Where an episode was left: from the iPod, or from the user marking it played. */
export type Listening = { played: boolean; positionMs: number };

export interface Source {
	readonly id: string;
	/** What it has now, without waiting on a disk or a server. */
	catalog(): Library;
	/** Reads its folders, feeds or server again. */
	refresh(): Promise<void>;
	/** Local files holding an item's audio, in playing order: its own files, or downloads of them. */
	files(item: SourceItem): Promise<string[]>;
	/**
	 * The cover of an album, book or show, saved as an image file in `artDir`,
	 * or null when it has none: the one a server has, for a plugin. The sync
	 * puts it on the iPod, and the app's lists show it.
	 */
	artwork(item: CoverItem, artDir: string): Promise<string | null>;
	/** Takes in where an episode was left. Sources without episodes leave it out. */
	saveListening?(item: SourceItem, listening: Listening): void | Promise<void>;
	/**
	 * Takes in new plays of a track on the iPod, such as for scrobbles. `count`
	 * plays since the last report; `lastPlayedAt` is when the latest ended.
	 */
	savePlays?(track: LibraryTrack, plays: { count: number; lastPlayedAt: number }): Promise<void>;
}

/** A plugin's settings by field key. Secret fields come from the keychain. */
export type PluginSettings = Record<string, string>;

export type PluginContext = {
	/** Its own folder for what can be fetched again: downloads, covers, its last listing. */
	cacheDir: string;
	/** Its own folder for what can't, such as what it already sent back to the server. */
	dataDir: string;
};

/** A plugin connects the app to a server, such as Audiobookshelf or Navidrome. */
export type PluginDefinition = {
	id: string;
	name: string;
	/** One line on what it brings and what it sends back. */
	description: string;
	kinds: Kind[];
	fields: PluginField[];
	/**
	 * Tries the settings on the server and says who they sign in as, such as
	 * "mo on abs.example.com". Throws a message for the user when they don't work.
	 */
	check(settings: PluginSettings): Promise<string>;
	/**
	 * The source, from settings that worked before. It must not wait on the
	 * server: until `refresh()` it lists what it had last time, or nothing.
	 */
	create(settings: PluginSettings, context: PluginContext): Source;
};
