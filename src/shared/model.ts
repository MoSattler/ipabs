/** What the main process knows, mirrored in the webview. */

export type Platform = "macos" | "linux" | "windows";
export type Kind = "music" | "audiobook" | "podcast";

export type Device = {
	mountpoint: string;
	/** The volume's name, which is the name the iPod was given. */
	name: string;
	modelName: string | null;
	generation: string | null;
	modelNumber: string | null;
	capacityGB: number | null;
	totalBytes: number;
	freeBytes: number;
	/** Why the database can't be written, when it can't. */
	writeBlocker: string | null;
	/** Mac-formatted (HFS+): Linux can read it but not change it. */
	macFormatted: boolean;
	supportsArtwork: boolean;
	/** False until the iPod's database has been read. */
	loaded: boolean;
	error: string | null;
	counts: { music: number; audiobook: number; podcast: number; other: number };
	usage: { music: number; audiobook: number; podcast: number; other: number };
	playlists: { name: string; tracks: number }[];
};

/** An album from the music folders. Albums are what you put on the iPod. */
export type Album = {
	id: string;
	title: string;
	artist: string;
	year: number | null;
	tracks: number;
	durationMs: number;
	sizeBytes: number;
	/** File formats in the album, such as "mp3" or "flac". */
	formats: string[];
	wanted: boolean;
	/** How many of its tracks are on the iPod now. */
	onDevice: number;
	/** The plugin it comes from, such as "Navidrome". Null for the music folders. */
	source: string | null;
};

/** A playlist from a server. Picked, its tracks go on the iPod and the playlist is kept there. */
export type Playlist = {
	id: string;
	name: string;
	source: string | null;
	tracks: number;
	wanted: boolean;
	/** How many of its tracks are on the iPod now. */
	onDevice: number;
};

export type Book = {
	id: string;
	title: string;
	author: string;
	durationMs: number;
	/** Audio files the book is made of. More than one are merged into one .m4b at sync. */
	files: number;
	chapters: number;
	sizeBytes: number;
	wanted: boolean;
	onDevice: boolean;
	/** Where you are in the book: the iPod's place when it's there, else its source's. */
	positionMs: number | null;
	finished: boolean;
	/** The plugin it comes from, such as "Audiobookshelf". Null for the audiobook folders. */
	source: string | null;
};

export type KeepRule = "latest1" | "latest3" | "latest5" | "allUnplayed" | "manual";

export type Episode = {
	id: string;
	showId: string;
	title: string;
	publishedAt: number;
	durationMs: number;
	sizeBytes: number;
	/** Picked by hand to go on the iPod. */
	picked: boolean;
	/** Goes on the iPod at the next sync: picked, or chosen by the show's rule. */
	wanted: boolean;
	onDevice: boolean;
	played: boolean;
	positionMs: number;
};

export type Show = {
	id: string;
	title: string;
	author: string;
	feedUrl: string;
	keep: KeepRule;
	removePlayed: boolean;
	episodes: Episode[];
	refreshedAt: number;
	error: string | null;
	/** The plugin it comes from, such as "Audiobookshelf". Null for a feed the app follows itself. */
	source: string | null;
};

export type SearchResult = {
	title: string;
	author: string;
	feedUrl: string;
	artworkUrl: string | null;
	episodes: number;
};

export type PlanAdd = {
	key: string;
	kind: Kind;
	title: string;
	detail: string;
	sizeBytes: number;
	/** What happens to the file on the way: copied as it is, converted, or merged from several. */
	transform: "copy" | "convert" | "merge" | "download";
	reason: string | null;
};

export type PlanRemove = { dbid: string; kind: Kind; title: string; detail: string; sizeBytes: number };

export type PlanUpdate = { dbid: string; title: string; detail: string };

/** A playlist the sync makes, changes or removes on the iPod. */
export type PlanPlaylist = { name: string; detail: string };

export type SyncPlan = {
	adds: PlanAdd[];
	removes: PlanRemove[];
	updates: PlanUpdate[];
	playlists: PlanPlaylist[];
	/** Things left out, and why. */
	skipped: string[];
	addBytes: number;
	removeBytes: number;
	/**
	 * How much more room the sync needs than the iPod has, even after the
	 * removals, counting what saving the database adds (sync/space.ts): 0 when it fits.
	 */
	shortBy: number;
};

export type SyncProgress = {
	/** `writing`: everything is copied, and the sync waits until it's all on the iPod. */
	phase: "downloading" | "converting" | "copying" | "writing" | "done" | "failed";
	done: number;
	total: number;
	current: string | null;
	message: string | null;
	/** Plain-language outcome lines once it's finished. */
	summary: string[];
};

export type Toast = { id: number; text: string; sub?: string };

/**
 * A setting a plugin asks for. A secret is only used to sign in: it isn't
 * kept as typed, and never sent to the UI. What the plugin keeps instead (a
 * session or an API key) goes in the system keychain.
 */
export type PluginField = {
	key: string;
	label: string;
	kind: "text" | "url" | "secret";
	placeholder?: string;
	/** Where to find the value, in a few words. */
	help?: string;
};

export type PluginInfo = {
	id: string;
	name: string;
	description: string;
	kinds: Kind[];
	fields: PluginField[];
	/** Signing in through the server's single sign-on, in the browser: the fields it needs, and what the server's admin has to allow first. Null when the plugin or the system can't. */
	sso: { fields: string[]; help: string } | null;
	/** What was entered last time, without the secrets. */
	values: Record<string, string>;
	/** Off until it's connected. Connecting while it reads the server; an error when that failed. */
	state: "off" | "connecting" | "connected" | "error";
	/** Who it signs in as, such as "mo on abs.example.com". */
	account: string | null;
	error: string | null;
	/** How many items it brings now. */
	items: { music: number; audiobook: number; podcast: number };
};

export type AppState = {
	platform: Platform;
	ready: boolean;
	device: Device | null;
	/** Several iPods connected: the others, by mountpoint and name. */
	otherDevices: { mountpoint: string; name: string }[];
	musicFolders: string[];
	audiobookFolders: string[];
	scanning: boolean;
	albums: Album[];
	playlists: Playlist[];
	books: Book[];
	shows: Show[];
	plugins: PluginInfo[];
	plan: SyncPlan | null;
	sync: SyncProgress | null;
	tools: { ffmpeg: boolean; helper: boolean };
	lastSync: number | null;
};
