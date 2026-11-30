/**
 * The plugin interface.
 *
 * A source is anything music, audiobooks or podcasts come from: the built-in
 * music folders, audiobook folders and podcast feeds, and every plugin once
 * it's connected. A source lists what it has and delivers files. The core owns
 * everything else: the iPod, conversion, the sync plan and its safety rules.
 */
import type { Kind, PluginField } from "../../shared/model";
import type { Browser } from "./browser";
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
	/** Ends its session on the server, when the plugin is disconnected or signs in again. */
	signOut?(): Promise<void>;
}

/** A plugin's settings by field key, as the user typed them. */
export type PluginSettings = Record<string, string>;

/** What a plugin keeps in the system keychain to reach its server: a session token or an API key, never a password. */
export type Credentials = Record<string, string>;

export type PluginContext = {
	/** Its own folder for what can be fetched again: downloads, covers, its last listing. */
	cacheDir: string;
	/** Its own folder for what can't, such as what it already sent back to the server. */
	dataDir: string;
	/** Keeps new credentials in the keychain, such as session tokens the server just renewed. */
	saveCredentials(credentials: Credentials): Promise<void>;
};

/** Who a sign-in is, such as "mo on abs.example.com", and the credentials to keep. */
export type SignedIn = { account: string; credentials: Credentials };

/** A plugin connects the app to a server, such as Audiobookshelf or Navidrome. */
export type PluginDefinition = {
	id: string;
	name: string;
	/** One line on what it brings and what it sends back. */
	description: string;
	kinds: Kind[];
	fields: PluginField[];
	/**
	 * Signs in on the server with what the user typed, and returns the
	 * credentials to keep: a session in place of a password, or an API key.
	 * Throws a message for the user when the server says no.
	 */
	signIn(settings: PluginSettings): Promise<SignedIn>;
	/** Signing in through the server's single sign-on instead, in the browser. */
	sso?: {
		/** The fields it needs, such as the server address. */
		fields: string[];
		/** What the server's admin has to allow first, in a few words. */
		help: string;
		signIn(settings: PluginSettings, browser: Browser): Promise<SignedIn>;
	};
	/**
	 * The source, from the settings that aren't secret and the credentials kept
	 * at sign-in. It must not wait on the server: until `refresh()` it lists
	 * what it had last time, or nothing.
	 */
	create(settings: PluginSettings, credentials: Credentials, context: PluginContext): Source;
};
