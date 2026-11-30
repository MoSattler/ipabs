/**
 * Sample data for working on the UI in a plain browser (`hutch run hmr`).
 * `?nodevice` starts without an iPod.
 */
import type { AppState, Episode, Show, SyncPlan } from "../../shared/model";
import type { Pushes } from "../../shared/rpc";
import type { Api } from "./index";

const GB = 1_000_000_000;
const MIN = 60_000;

/** Items with a cover, as a hue for a stand-in gradient. The rest show their tile. */
const COVER_HUES: Record<string, number> = { x1: 205, x3: 15, x4: 160, b1: 260, b3: 30, radiolab: 340 };
const sampleCover = (hue: number) =>
	`data:image/svg+xml,${encodeURIComponent(
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><linearGradient id="g" x2="1" y2="1"><stop stop-color="hsl(${hue},60%,62%)"/><stop offset="1" stop-color="hsl(${hue + 40},55%,28%)"/></linearGradient><rect width="1" height="1" fill="url(#g)"/></svg>`,
	)}`;

const episodes = (showId: string, titles: string[]): Episode[] =>
	titles.map((title, index) => ({
		id: `${showId}-${index}`,
		showId,
		title,
		publishedAt: Date.UTC(2026, 10, 27 - index * 7),
		durationMs: (38 + index * 4) * MIN,
		sizeBytes: 45_000_000,
		picked: false,
		wanted: index < 3,
		onDevice: index === 2,
		played: index >= 3,
		positionMs: index === 2 ? 24 * MIN : 0,
	}));

const shows: Show[] = [
	{
		id: "radiolab",
		title: "Radiolab",
		author: "WNYC Studios",
		feedUrl: "https://example.com/radiolab.xml",
		keep: "latest3",
		removePlayed: true,
		refreshedAt: Date.now(),
		error: null,
		source: null,
		episodes: episodes("radiolab", ["Bliss", "Terminal Delirium", "There and Back Again", "More Perfect: Cruel and Unusual", "The Buried Bodies Case", "Octomom"]),
	},
	{
		id: "iot",
		title: "In Our Time",
		author: "BBC Radio 4",
		feedUrl: "https://example.com/iot.xml",
		keep: "latest1",
		removePlayed: true,
		refreshedAt: Date.now(),
		error: null,
		source: "Audiobookshelf",
		episodes: episodes("iot", ["The Printing Press", "Photosynthesis"]),
	},
];

const plan: SyncPlan = {
	adds: [
		{ key: "a1", kind: "music", title: "In Rainbows · Radiohead", detail: "10 tracks · MP3, copied as is", sizeBytes: 92_000_000, transform: "copy", reason: null },
		{ key: "a2", kind: "music", title: "Kind of Blue · Miles Davis", detail: "5 tracks · 5 converted to Apple Lossless", sizeBytes: 160_000_000, transform: "convert", reason: "iPods can't play FLAC; it becomes Apple Lossless" },
		{ key: "b1", kind: "audiobook", title: "Dune · Frank Herbert", detail: "Audiobook · 46 files merged into one .m4b with chapters · 21 h 2 min", sizeBytes: 600_000_000, transform: "merge", reason: null },
		{ key: "e1", kind: "podcast", title: "Bliss · Radiolab", detail: "Episode · 27 Nov · 38 min", sizeBytes: 45_000_000, transform: "download", reason: null },
	],
	removes: [{ dbid: "d1", kind: "podcast", title: "More Perfect: Cruel and Unusual", detail: "WNYC Studios · Radiolab", sizeBytes: 51_000_000 }],
	updates: [],
	playlists: [{ name: "Road Trip", detail: "New playlist · 18 tracks" }],
	skipped: ["Old Song: It's copy-protected (DRM), so no iPod outside iTunes can play it."],
	addBytes: 897_000_000,
	removeBytes: 51_000_000,
	tooBig: false,
};

const noDevice = new URLSearchParams(location.search).has("nodevice");

const state: AppState = {
	platform: "macos",
	ready: true,
	device: noDevice
		? null
		: {
				mountpoint: "/Volumes/iPod",
				name: "iPod",
				modelName: "Classic (Silver)",
				generation: "Classic (1st Gen.)",
				modelNumber: "xB029",
				capacityGB: 80,
				totalBytes: 125.7 * GB,
				freeBytes: 112.9 * GB,
				writeBlocker: null,
				macFormatted: true,
				supportsArtwork: true,
				loaded: true,
				error: null,
				counts: { music: 277, audiobook: 7, podcast: 9, other: 0 },
				usage: { music: 7.9 * GB, audiobook: 3.9 * GB, podcast: 0.6 * GB, other: 0.4 * GB },
				playlists: [{ name: "Favourite Songs", tracks: 0 }],
			},
	otherDevices: [],
	musicFolders: ["/Users/me/Music/Library"],
	audiobookFolders: ["/Users/me/Audiobooks"],
	scanning: false,
	albums: [
		{ id: "x1", title: "Transatlanticism", artist: "Death Cab for Cutie", year: 2003, tracks: 11, durationMs: 47 * MIN, sizeBytes: 98_000_000, formats: ["mp3"], wanted: true, onDevice: 11, source: null },
		{ id: "x2", title: "Idle Moments", artist: "Grant Green", year: 1965, tracks: 4, durationMs: 42 * MIN, sizeBytes: 250_000_000, formats: ["flac"], wanted: true, onDevice: 4, source: null },
		{ id: "x3", title: "Kind of Blue", artist: "Miles Davis", year: 1959, tracks: 5, durationMs: 46 * MIN, sizeBytes: 290_000_000, formats: ["flac"], wanted: true, onDevice: 0, source: "Navidrome" },
		{ id: "x4", title: "In Rainbows", artist: "Radiohead", year: 2007, tracks: 10, durationMs: 42 * MIN, sizeBytes: 92_000_000, formats: ["mp3"], wanted: true, onDevice: 0, source: null },
		{ id: "x5", title: "Black Noise", artist: "Pantha du Prince", year: 2010, tracks: 11, durationMs: 72 * MIN, sizeBytes: 160_000_000, formats: ["m4a"], wanted: false, onDevice: 0, source: "Navidrome" },
	],
	playlists: [
		{ id: "navidrome-starred", name: "Starred", source: "Navidrome", tracks: 42, wanted: true, onDevice: 42 },
		{ id: "navidrome-p1", name: "Road Trip", source: "Navidrome", tracks: 18, wanted: true, onDevice: 0 },
		{ id: "navidrome-p2", name: "Late Night", source: "Navidrome", tracks: 25, wanted: false, onDevice: 0 },
	],
	books: [
		{ id: "b1", title: "Service Model", author: "Adrian Tchaikovsky", durationMs: 740 * MIN, files: 1, chapters: 24, sizeBytes: 700_000_000, wanted: true, onDevice: true, positionMs: 372 * MIN, finished: false, source: "Audiobookshelf" },
		{ id: "b2", title: "Dune", author: "Frank Herbert", durationMs: 1262 * MIN, files: 46, chapters: 46, sizeBytes: 1_000_000_000, wanted: true, onDevice: false, positionMs: null, finished: false, source: null },
		{ id: "b3", title: "Cibola Burn", author: "James S. A. Corey", durationMs: 1207 * MIN, files: 1, chapters: 55, sizeBytes: 800_000_000, wanted: true, onDevice: true, positionMs: 0, finished: true, source: null },
		{ id: "b4", title: "Erebus: The Story of a Ship", author: "Michael Palin", durationMs: 666 * MIN, files: 1, chapters: 30, sizeBytes: 300_000_000, wanted: false, onDevice: false, positionMs: 95 * MIN, finished: false, source: "Audiobookshelf" },
	],
	shows,
	plugins: [
		{
			id: "audiobookshelf",
			name: "Audiobookshelf",
			description: "Audiobooks and podcasts from your Audiobookshelf server. Where you are in each is kept in step both ways.",
			kinds: ["audiobook", "podcast"],
			fields: [
				{ key: "url", label: "Server address", kind: "url", placeholder: "https://abs.example.com" },
				{ key: "username", label: "Username", kind: "text" },
				{ key: "password", label: "Password", kind: "secret", help: "Used once to sign in. Like the Audiobookshelf app, ipabs keeps a session, not your password." },
			],
			sso: { fields: ["url"], help: "Your Audiobookshelf has to allow ipabs once: in Settings, Authentication, add ipabs://oauth to Allowed Mobile Redirect URIs." },
			values: { url: "https://audiobooks.example.net", username: "me" },
			state: "connected",
			account: "me on audiobooks.example.net",
			error: null,
			items: { music: 0, audiobook: 212, podcast: 1 },
		},
		{
			id: "navidrome",
			name: "Navidrome",
			description: "Music from your Navidrome server, with its playlists and starred tracks. Plays on the iPod go back as scrobbles.",
			kinds: ["music"],
			fields: [
				{ key: "url", label: "Server address", kind: "url", placeholder: "https://music.example.com" },
				{
					key: "apiKey",
					label: "API key",
					kind: "secret",
					help: "In Navidrome 0.65 or later: Settings, Players, Create. Name the player ipabs, copy its API key, then save it. Revoking the key there signs ipabs out.",
				},
			],
			sso: null,
			values: { url: "https://music.example.net" },
			state: "connected",
			account: "me on music.example.net",
			error: null,
			items: { music: 2140, audiobook: 0, podcast: 0 },
		},
	],
	plan: noDevice ? null : plan,
	sync: null,
	tools: { ffmpeg: true, helper: true },
	lastSync: Date.UTC(2026, 10, 27, 18, 0),
};

export function createMockApi(): Api {
	const handlers: { [K in keyof Pushes]?: (payload: Pushes[K]) => void } = {};
	const patch = (change: Partial<AppState>) => {
		Object.assign(state, change);
		handlers.patch?.(change);
	};
	const done = Promise.resolve();
	const connect = (id: string, values: Record<string, string>) =>
		patch({
			plugins: state.plugins.map((plugin) =>
				plugin.id === id ? { ...plugin, state: "connected", values, account: `me on ${values.url ?? "the server"}`, error: null } : plugin,
			),
		});
	return {
		onPush: (type, handler) => {
			(handlers as Record<string, unknown>)[type] = handler;
		},
		getState: async () => state,
		addFolder: () => done,
		removeFolder: () => done,
		rescan: () => done,
		setPlaylistWanted: async ({ id, wanted }) => patch({ playlists: state.playlists.map((playlist) => (playlist.id === id ? { ...playlist, wanted } : playlist)) }),
		setAlbumsWanted: async ({ ids, wanted }) =>
			patch({ albums: state.albums.map((album) => (ids.includes(album.id) ? { ...album, wanted } : album)) }),
		setBookWanted: async ({ id, wanted }) => patch({ books: state.books.map((book) => (book.id === id ? { ...book, wanted } : book)) }),
		getCover: async ({ id }) => (id in COVER_HUES ? sampleCover(COVER_HUES[id]) : null),
		searchPodcasts: async ({ term }) => [
			{ title: `${term} (search result)`, author: "A Network", feedUrl: "https://example.com/feed.xml", artworkUrl: null, episodes: 120 },
		],
		followShow: () => done,
		unfollowShow: async ({ id }) => patch({ shows: state.shows.filter((show) => show.id !== id) }),
		refreshShows: () => done,
		setShowRule: async ({ id, keep, removePlayed }) =>
			patch({
				shows: state.shows.map((show) =>
					show.id === id ? { ...show, keep: keep ?? show.keep, removePlayed: removePlayed ?? show.removePlayed } : show,
				),
			}),
		setEpisodePicked: async ({ id, picked }) =>
			patch({ shows: state.shows.map((show) => ({ ...show, episodes: show.episodes.map((e) => (e.id === id ? { ...e, picked, wanted: picked || e.wanted } : e)) })) }),
		setEpisodePlayed: async ({ id, played }) =>
			patch({ shows: state.shows.map((show) => ({ ...show, episodes: show.episodes.map((e) => (e.id === id ? { ...e, played } : e)) })) }),
		importOpml: () => done,
		planSync: async () => state.plan,
		runSync: async () => {
			const wait = () => new Promise((resolve) => setTimeout(resolve, 1500));
			patch({ sync: { phase: "converting", done: 1, total: 4, current: "Kind of Blue", message: null, summary: [] } });
			await wait();
			patch({ sync: { phase: "copying", done: 2, total: 4, current: "So What", message: null, summary: [] } });
			await wait();
			patch({ sync: { phase: "writing", done: 4, total: 4, current: null, message: null, summary: [] } });
			await wait();
			patch({ sync: { phase: "done", done: 1, total: 1, current: null, message: null, summary: ["Added 15 tracks, 1 audiobook, 1 episode.", "Removed 1 track."] } });
		},
		refreshDevice: () => done,
		ejectDevice: () => done,
		selectDevice: () => done,
		connectPlugin: async ({ id, values }) => connect(id, values),
		connectPluginWithBrowser: async ({ id, values }) => connect(id, values),
		cancelBrowserSignIn: () => done,
		disconnectPlugin: async ({ id }) =>
			patch({ plugins: state.plugins.map((plugin) => (plugin.id === id ? { ...plugin, state: "off", account: null, values: {} } : plugin)) }),
		refreshPlugin: () => done,
	};
}
