import type { RPCSchema } from "electrobun/view";
import type { AppState, KeepRule, SearchResult, SyncPlan, Toast } from "./model";

type Req<P, R = void> = { params: P; response: R };

/** Requests the UI makes of the main process. */
export type Requests = {
	getState: Req<{}, AppState>;
	/** Opens the native folder picker. Resolves once a folder is added or the picker is cancelled. */
	addFolder: Req<{ kind: "music" | "audiobook" }>;
	removeFolder: Req<{ kind: "music" | "audiobook"; path: string }>;
	rescan: Req<{}>;
	setAlbumsWanted: Req<{ ids: string[]; wanted: boolean }>;
	setPlaylistWanted: Req<{ id: string; wanted: boolean }>;
	setBookWanted: Req<{ id: string; wanted: boolean }>;
	/** An album's, book's or show's cover from its source, as a small JPEG's data URL. Null when it has none. */
	getCover: Req<{ kind: "album" | "book" | "show"; id: string }, string | null>;
	searchPodcasts: Req<{ term: string }, SearchResult[]>;
	/** Follows a show by its feed address. Resolves once its episodes are read. */
	followShow: Req<{ feedUrl: string }>;
	unfollowShow: Req<{ id: string }>;
	refreshShows: Req<{}>;
	setShowRule: Req<{ id: string; keep?: KeepRule; removePlayed?: boolean }>;
	setEpisodePicked: Req<{ id: string; picked: boolean }>;
	setEpisodePlayed: Req<{ id: string; played: boolean }>;
	/** Opens the native file picker for an OPML file and follows the shows in it. */
	importOpml: Req<{}>;
	/** Works out what the next sync would do, without doing it. */
	planSync: Req<{}, SyncPlan | null>;
	/** Runs the sync that `planSync` showed. Resolves when it's finished. */
	runSync: Req<{}>;
	refreshDevice: Req<{}>;
	ejectDevice: Req<{}>;
	selectDevice: Req<{ mountpoint: string }>;
	/**
	 * Signs in to a plugin's server with what the user typed, keeps the
	 * sign-in and brings its items in. Rejects with a message for the user when
	 * the server says no.
	 */
	connectPlugin: Req<{ id: string; values: Record<string, string> }>;
	/** The same through the server's single sign-on: resolves once the user has signed in, in the browser. */
	connectPluginWithBrowser: Req<{ id: string; values: Record<string, string> }>;
	/** Gives up on the single sign-on that's waiting for the browser. */
	cancelBrowserSignIn: Req<{}>;
	/** Forgets a plugin's settings and downloads. What it put on the iPod stays. */
	disconnectPlugin: Req<{ id: string }>;
	/** Reads a plugin's server again. */
	refreshPlugin: Req<{ id: string }>;
};

/** One-way messages the main process pushes to the UI. */
export type Pushes = {
	patch: Partial<AppState>;
	toast: Omit<Toast, "id">;
};

export type AppRPC = {
	bun: RPCSchema<{ requests: Requests; messages: {} }>;
	webview: RPCSchema<{ requests: {}; messages: Pushes }>;
};
