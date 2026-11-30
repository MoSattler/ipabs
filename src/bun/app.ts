import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Album, Book, Device, Episode, Playlist, SearchResult, Show, SyncPlan } from "../shared/model";
import { naturalCompare } from "./ids";
import { type DeviceRecord, readDeviceRecord, writeDeviceRecord } from "./ipod/device-file";
import { eject, filesystemType, findIpods } from "./ipod/devices";
import { type HelperInfo, type HelperList, IpodHelper } from "./ipod/helper";
import { AudiobookLibrary } from "./library/audiobooks";
import { MusicLibrary } from "./library/music";
import { PLUGINS } from "./plugins";
import { BrowserSignIn } from "./plugins/browser";
import { PluginHost } from "./plugins/host";
import { Keychain, type SecretStore } from "./plugins/secrets";
import type { CoverItem, PluginDefinition, PluginSettings, SourceItem } from "./plugins/source";
import { parseOpml, searchPodcasts } from "./podcasts/feeds";
import { defaultRule, type ShowRule, wantedEpisodeIds } from "./podcasts/rules";
import { PodcastStore, type StoredShow } from "./podcasts/store";
import { SettingsFile } from "./settings";
import { getState, patchState, toast } from "./state";
import { thumbnail } from "./sync/artwork";
import { Converter } from "./sync/convert";
import { capsFor } from "./sync/formats";
import { deviceSpot, listeningChanges, type Spot } from "./sync/listening";
import { describePlan, type Library, locate, type Presence, planSync, type Wants } from "./sync/planner";
import { type NewPlays, newPlays } from "./sync/plays";
import { runSync } from "./sync/syncer";

export type AppPaths = {
	dataDir: string;
	cacheDir: string;
	helper: string | null;
	ffmpeg: string | null;
	ffprobe: string | null;
	audioToolbox: boolean;
};

type LoadedDevice = {
	mountpoint: string;
	name: string;
	info: HelperInfo;
	list: HelperList;
	record: DeviceRecord;
	fsType: string | null;
};

const EMPTY_PRESENCE: Presence = { byKey: new Map(), managed: new Map(), agreed: new Map() };
const POLL_MS = 2000;
/** Plugins' passwords and tokens are kept in the system keychain under this name. */
const KEYCHAIN_SERVICE = "com.mosattler.ipabs";

/** An item's library key, title and source. */
function aboutItem(item: SourceItem) {
	if (item.kind === "audiobook") return { key: item.book.key, title: item.book.title, source: item.book.source };
	if (item.kind === "podcast") return { key: `episode:${item.episode.id}`, title: item.episode.title, source: item.show.source };
	return { key: item.track.key, title: item.track.title, source: item.track.source };
}

/** The album, book or show the UI asks a cover for, by its id there, and its source's id. */
function coverItem(library: Library, kind: "album" | "book" | "show", id: string): { item: CoverItem; source: string } | null {
	if (kind === "album") {
		const track = library.tracks.find((t) => t.albumId === id);
		return track ? { item: { kind: "music", track }, source: track.source } : null;
	}
	if (kind === "book") {
		const book = library.books.find((b) => b.id === id);
		return book ? { item: { kind: "audiobook", book }, source: book.source } : null;
	}
	const show = library.shows.find((s) => s.id === id);
	return show ? { item: { kind: "podcast", show }, source: show.source } : null;
}

/** Everything the app does, apart from the window. index.ts connects it to the webview. */
export class App {
	private readonly settings: SettingsFile;
	private readonly music: MusicLibrary;
	private readonly books: AudiobookLibrary;
	private readonly podcasts: PodcastStore;
	/** Every source: the built-in folders and feeds, and the connected plugins. */
	private readonly plugins: PluginHost;
	private readonly helper: IpodHelper | null;
	private readonly converter: Converter | null;
	/** Single sign-on in the system browser, where the system hands links back to the app (macOS). */
	private readonly browser: BrowserSignIn | null;
	private device: LoadedDevice | null = null;
	private deviceError: { mountpoint: string; name: string; message: string } | null = null;
	private selected: string | null = null;
	private presence: Presence = EMPTY_PRESENCE;
	private busy = false;
	private mountsSeen = "";
	/** Books and episodes whose place is being sent to their source now, by key. */
	private readonly sendingPlace = new Set<string>();
	/** Books and episodes whose place couldn't be sent, so the user is told once, by key. */
	private readonly placeFailed = new Set<string>();
	/** Tracks whose plays are being sent to their source now, by dbid. */
	private readonly sendingPlays = new Set<string>();
	private playsFailed = false;

	constructor(
		private readonly paths: AppPaths,
		/**
		 * Tests swap in their own plugins and secret store. `openInBrowser` opens
		 * a page in the system browser, where the system can hand the app its
		 * links back; without it, there's no single sign-on.
		 */
		options: { plugins?: PluginDefinition[]; secrets?: SecretStore; openInBrowser?: (url: string) => void } = {},
	) {
		this.browser = options.openInBrowser ? new BrowserSignIn(options.openInBrowser) : null;
		this.settings = new SettingsFile(join(paths.dataDir, "settings.json"));
		this.music = new MusicLibrary(join(paths.cacheDir, "music.json"), () => this.settings.get().musicFolders);
		this.books = new AudiobookLibrary(join(paths.cacheDir, "audiobooks.json"), () => this.settings.get().audiobookFolders);
		this.podcasts = new PodcastStore(join(paths.dataDir, "podcasts.json"), join(paths.dataDir, "episodes"));
		const legacy = this.podcasts.takeLegacyChoices();
		if (legacy) {
			const { showRules, pickedEpisodes } = this.settings.get();
			this.settings.update({
				showRules: { ...legacy.rules, ...showRules },
				pickedEpisodes: [...new Set([...pickedEpisodes, ...legacy.picked])],
			});
		}
		this.plugins = new PluginHost([this.music, this.books, this.podcasts], options.plugins ?? PLUGINS, {
			configPath: join(paths.dataDir, "plugins.json"),
			secrets: options.secrets ?? new Keychain(KEYCHAIN_SERVICE),
			cacheDir: join(paths.cacheDir, "plugins"),
			dataDir: join(paths.dataDir, "plugins"),
			onChange: () => {
				this.relocate();
				this.publish();
			},
		});
		this.helper = paths.helper ? new IpodHelper(paths.helper) : null;
		this.converter = paths.ffmpeg
			? new Converter(paths.ffmpeg, paths.ffprobe, join(paths.cacheDir, "converted"), paths.audioToolbox)
			: null;
	}

	async start() {
		patchState({ ready: true, tools: { ffmpeg: !!this.converter, helper: !!this.helper } });
		this.publish();
		await this.rescan();
		await this.plugins.start();
		await this.pollDevices();
		setInterval(() => void this.pollDevices(), POLL_MS);
		void this.refreshShows();
	}

	// --- Library --------------------------------------------------------------

	private library(): Library {
		return this.plugins.library();
	}

	private wants(): Wants {
		const settings = this.settings.get();
		const picked = new Set(settings.pickedEpisodes);
		return {
			albums: new Set(settings.wantedAlbums),
			books: new Set(settings.wantedBooks),
			episodes: (show) => wantedEpisodeIds(show, this.ruleFor(show), picked),
			playlists: new Set(settings.wantedPlaylists),
		};
	}

	private ruleFor(show: StoredShow): ShowRule {
		return this.settings.get().showRules[show.id] ?? defaultRule(show);
	}

	async rescan() {
		patchState({ scanning: true });
		const { unreadable } = await this.music.scan(this.settings.get().musicFolders);
		await this.books.refresh();
		patchState({ scanning: false });
		if (unreadable) toast(`${unreadable} ${unreadable === 1 ? "file" : "files"} couldn't be read`, "They're left out of the library.");
		this.relocate();
		this.publish();
	}

	async addFolder(kind: "music" | "audiobook", path: string) {
		const key = kind === "music" ? "musicFolders" : "audiobookFolders";
		const folders = this.settings.get()[key];
		if (folders.includes(path)) return;
		this.settings.update({ [key]: [...folders, path] });
		this.publish();
		await this.rescan();
	}

	async removeFolder(kind: "music" | "audiobook", path: string) {
		const key = kind === "music" ? "musicFolders" : "audiobookFolders";
		this.settings.update({ [key]: this.settings.get()[key].filter((folder) => folder !== path) });
		await this.rescan();
	}

	setPlaylistWanted(id: string, wanted: boolean) {
		const set = new Set(this.settings.get().wantedPlaylists);
		if (wanted) set.add(id);
		else set.delete(id);
		this.settings.update({ wantedPlaylists: [...set] });
		this.publish();
	}

	setAlbumsWanted(ids: string[], wanted: boolean) {
		const set = new Set(this.settings.get().wantedAlbums);
		for (const id of ids) {
			if (wanted) set.add(id);
			else set.delete(id);
		}
		this.settings.update({ wantedAlbums: [...set] });
		this.publish();
	}

	setBookWanted(id: string, wanted: boolean) {
		const set = new Set(this.settings.get().wantedBooks);
		if (wanted) set.add(id);
		else set.delete(id);
		this.settings.update({ wantedBooks: [...set] });
		this.publish();
	}

	// --- Covers -----------------------------------------------------------------

	/** Covers as their sources deliver them: the sync puts them on the iPod, and the lists show them small. */
	private get artDir() {
		return join(this.paths.cacheDir, "art");
	}

	/**
	 * An album's, book's or show's cover from its source, as a small JPEG's
	 * data URL, or null when it has none. Each thumbnail is made once and kept.
	 */
	async cover(kind: "album" | "book" | "show", id: string): Promise<string | null> {
		const found = coverItem(this.library(), kind, id);
		const source = found && this.plugins.sourceOf(found.source);
		if (!found || !source || !this.paths.ffmpeg) return null;
		try {
			const art = await source.artwork(found.item, this.artDir);
			if (!art) return null;
			const file = await thumbnail(this.paths.ffmpeg, art, join(this.paths.cacheDir, "thumbnails"));
			return `data:image/jpeg;base64,${readFileSync(file).toString("base64")}`;
		} catch {
			// A cover ffmpeg can't read: the list shows the tile, as for an item without one.
			return null;
		}
	}

	// --- Podcasts -------------------------------------------------------------

	search(term: string): Promise<SearchResult[]> {
		return searchPodcasts(term);
	}

	async follow(feedUrl: string) {
		const show = await this.podcasts.follow(feedUrl);
		this.relocate();
		this.publish();
		toast(`Following ${show.title}`, "Its newest 3 unplayed episodes go on the iPod at the next sync.");
	}

	unfollow(id: string) {
		this.podcasts.unfollow(id);
		const { [id]: _gone, ...showRules } = this.settings.get().showRules;
		this.settings.update({ showRules });
		this.publish();
	}

	/** Reads the feeds again, and the plugins' servers, which may have new episodes too. */
	async refreshShows() {
		await Promise.all([this.podcasts.refresh(), this.plugins.refresh()]);
		this.relocate();
		this.publish();
	}

	setShowRule(id: string, change: Partial<ShowRule>) {
		const show = this.library().shows.find((s) => s.id === id);
		if (!show) return;
		this.settings.update({ showRules: { ...this.settings.get().showRules, [id]: { ...this.ruleFor(show), ...change } } });
		this.publish();
	}

	pickEpisode(id: string, picked: boolean) {
		const set = new Set(this.settings.get().pickedEpisodes);
		if (picked) set.add(id);
		else set.delete(id);
		this.settings.update({ pickedEpisodes: [...set] });
		this.publish();
	}

	/** Marks an episode played or not at its source; the iPod follows at the next sync. */
	async markEpisode(id: string, played: boolean) {
		for (const show of this.library().shows) {
			const episode = show.episodes.find((e) => e.id === id);
			if (!episode) continue;
			try {
				await this.plugins.sourceOf(show.source)?.saveListening?.({ kind: "podcast", show, episode }, { played, positionMs: episode.positionMs });
			} catch (error) {
				toast(`Couldn't mark ${episode.title} ${played ? "played" : "unplayed"}`, (error as Error).message);
			}
		}
		this.publish();
	}

	async importOpml(path: string) {
		const urls = parseOpml(readFileSync(path, "utf8"));
		let followed = 0;
		for (const url of urls) {
			try {
				await this.podcasts.follow(url);
				followed++;
			} catch {
				// A dead feed in an old OPML file: skip it.
			}
		}
		this.relocate();
		this.publish();
		toast(`Followed ${followed} of ${urls.length} shows`);
	}

	// --- Devices ----------------------------------------------------------------

	selectDevice(mountpoint: string) {
		this.selected = mountpoint;
		this.mountsSeen = "";
		void this.pollDevices();
	}

	private async pollDevices() {
		if (this.busy) return;
		const found = findIpods();
		const signature = found.map((ipod) => ipod.mountpoint).join("|");
		if (signature === this.mountsSeen) return;
		this.mountsSeen = signature;

		const current = found.find((ipod) => ipod.mountpoint === this.selected) ?? found[0] ?? null;
		this.selected = current?.mountpoint ?? null;
		patchState({ otherDevices: found.filter((ipod) => ipod.mountpoint !== current?.mountpoint) });
		if (!current) {
			this.device = null;
			this.deviceError = null;
			this.presence = EMPTY_PRESENCE;
			this.publish();
			return;
		}
		if (this.device?.mountpoint !== current.mountpoint) await this.loadDevice(current.mountpoint, current.name);
	}

	async refreshDevice() {
		const target = this.device ?? this.deviceError;
		if (target) await this.loadDevice(target.mountpoint, target.name);
	}

	private async loadDevice(mountpoint: string, name: string) {
		if (!this.helper) {
			this.deviceError = { mountpoint, name, message: "The iPod helper is missing. Run `hutch run native` and start the app again." };
			this.publish();
			return;
		}
		this.busy = true;
		try {
			const [info, list, fsType] = await Promise.all([
				this.helper.info(mountpoint),
				this.helper.list(mountpoint),
				filesystemType(mountpoint),
			]);
			this.device = { mountpoint, name, info, list, record: readDeviceRecord(mountpoint), fsType };
			this.deviceError = null;
			this.relocate();
		} catch (error) {
			this.device = null;
			this.presence = EMPTY_PRESENCE;
			this.deviceError = { mountpoint, name, message: (error as Error).message };
		} finally {
			this.busy = false;
		}
		this.publish();
	}

	/** Matches what's on the iPod to the library, and tells the sources where the iPod is in their books and episodes. */
	private relocate() {
		if (!this.device) return;
		const library = this.library();
		this.presence = locate(this.device.list.tracks, this.device.record, library, this.device.list.playlists);
		const { toSources, agreed } = listeningChanges(library, this.presence);
		if (agreed.length) this.rememberAgreed(agreed);
		for (const change of toSources) void this.sendPlace(change);
		const { plays, counted } = newPlays(library, this.presence, this.device.record.plays ?? {}, (id) => !!this.plugins.sourceOf(id)?.savePlays);
		if (counted.length) this.rememberPlays(counted);
		for (const play of plays) void this.sendPlays(play);
	}

	/** Remembers on the iPod where it and items' sources agree, so the next change on either side is told apart. */
	private rememberAgreed(spots: { dbid: string; spot: Spot }[]) {
		const device = this.device;
		if (!device || this.busy) return;
		const listening = (device.record.listening ??= {});
		for (const { dbid, spot } of spots) listening[dbid] = spot;
		this.presence = { ...this.presence, agreed: new Map(Object.entries(listening)) };
		try {
			writeDeviceRecord(device.mountpoint, device.record);
		} catch {
			// A read-only iPod (Mac-formatted, on Linux): it's worked out again next time.
		}
	}

	/** Remembers on the iPod how many plays of tracks their sources have heard about. */
	private rememberPlays(counts: { dbid: string; count: number }[]) {
		const device = this.device;
		if (!device || this.busy) return;
		const plays = (device.record.plays ??= {});
		for (const { dbid, count } of counts) plays[dbid] = count;
		try {
			writeDeviceRecord(device.mountpoint, device.record);
		} catch {
			// A read-only iPod (Mac-formatted, on Linux): the plays are sent from a computer that can write to it.
		}
	}

	/** Sends a track's new plays to its source, as scrobbles. */
	private async sendPlays({ track, dbid, count, lastPlayedAt, total }: NewPlays) {
		const source = this.plugins.sourceOf(track.source);
		if (!source?.savePlays || this.sendingPlays.has(dbid)) return;
		this.sendingPlays.add(dbid);
		try {
			await source.savePlays(track, { count, lastPlayedAt });
			this.rememberPlays([{ dbid, count: total }]);
		} catch (error) {
			// Tried again the next time the iPod is read; said once.
			if (!this.playsFailed) toast("Couldn't send plays to the server", (error as Error).message);
			this.playsFailed = true;
		} finally {
			this.sendingPlays.delete(dbid);
		}
	}

	/** Sends the iPod's place in a book or episode to its source. */
	private async sendPlace({ item, dbid, spot }: { item: SourceItem; dbid: string; spot: Spot }) {
		const { key, title, source: sourceId } = aboutItem(item);
		const source = this.plugins.sourceOf(sourceId);
		if (!source?.saveListening || this.sendingPlace.has(key)) return;
		this.sendingPlace.add(key);
		try {
			await source.saveListening(item, { played: spot.finished, positionMs: spot.positionMs });
			this.placeFailed.delete(key);
			this.rememberAgreed([{ dbid, spot }]);
		} catch (error) {
			if (!this.placeFailed.has(key)) toast(`Couldn't send your place in ${title}`, (error as Error).message);
			this.placeFailed.add(key);
		} finally {
			this.sendingPlace.delete(key);
		}
		this.publish();
	}

	async ejectDevice() {
		if (!this.device || this.busy) return;
		await eject(this.device.mountpoint);
		toast(`${this.device.name} can be unplugged`);
		this.device = null;
		this.presence = EMPTY_PRESENCE;
		this.mountsSeen = "";
		this.publish();
	}

	// --- Sync -------------------------------------------------------------------

	private writeBlocker(): string | null {
		if (!this.device) return "No iPod is connected.";
		if (this.device.info.writeBlocker) return this.device.info.writeBlocker;
		if (getState().platform === "linux" && this.device.fsType?.includes("hfs")) {
			return "This iPod is Mac-formatted, and Linux can only read Mac-formatted disks unless their journaling is turned off.";
		}
		if (!this.converter) return "ffmpeg wasn't found, so files can't be converted. Install it (brew install ffmpeg, or your distro's ffmpeg package).";
		return null;
	}

	planSync(): SyncPlan | null {
		if (!this.device) return null;
		const plan = planSync(this.library(), this.wants(), this.presence, capsFor(this.device.info.generation));
		return describePlan(plan, this.device.info.freeBytes ?? 0);
	}

	async runSync() {
		const device = this.device;
		const blocker = this.writeBlocker();
		if (!device || blocker || this.busy || !this.helper || !this.converter) {
			if (blocker) toast("Can't sync", blocker);
			return;
		}
		this.busy = true;
		const plan = planSync(this.library(), this.wants(), this.presence, capsFor(device.info.generation));
		patchState({ sync: { phase: "converting", done: 0, total: plan.adds.length, current: null, message: null, summary: [] } });
		try {
			const outcome = await runSync(plan, {
				helper: this.helper,
				converter: this.converter,
				sourceOf: (id) => this.plugins.sourceOf(id),
				artDir: this.artDir,
				planPath: join(this.paths.cacheDir, "sync-plan.json"),
				mountpoint: device.mountpoint,
				freeBytes: device.info.freeBytes ?? 0,
				record: device.record,
				onProgress: (progress) => patchState({ sync: { ...progress, summary: [] } }),
			});
			this.settings.update({ lastSync: Date.now() });
			patchState({ sync: { phase: "done", done: 1, total: 1, current: null, message: null, summary: outcome.summary } });
		} catch (error) {
			patchState({ sync: { phase: "failed", done: 0, total: 0, current: null, message: (error as Error).message, summary: [] } });
		} finally {
			this.busy = false;
		}
		await this.loadDevice(device.mountpoint, device.name);
	}

	// --- Plugins ----------------------------------------------------------------

	/** Tries a plugin's settings on its server and connects it. Throws a message for the user when that fails. */
	async connectPlugin(id: string, values: PluginSettings) {
		await this.plugins.connect(id, values);
		const plugin = this.plugins.describe().find((p) => p.id === id);
		if (plugin) toast(`${plugin.name} is connected`, plugin.account ?? undefined);
	}

	/** Signs in through a plugin's single sign-on, in the browser, and connects it. Throws a message for the user when that fails. */
	async connectPluginWithBrowser(id: string, values: PluginSettings) {
		if (!this.browser) throw new Error("Single sign-on works on macOS only for now.");
		await this.plugins.connectWithBrowser(id, values, this.browser);
		const plugin = this.plugins.describe().find((p) => p.id === id);
		if (plugin) toast(`${plugin.name} is connected`, plugin.account ?? undefined);
	}

	cancelBrowserSignIn() {
		this.browser?.cancel();
	}

	/** A link the system handed to the app, such as the end of a single sign-on. */
	openLink(url: string) {
		this.browser?.receive(url);
	}

	async disconnectPlugin(id: string) {
		await this.plugins.disconnect(id);
	}

	async refreshPlugin(id: string) {
		await this.plugins.refresh(id);
	}

	// --- State for the UI -------------------------------------------------------

	private describeDevice(): Device | null {
		if (this.deviceError) {
			return {
				mountpoint: this.deviceError.mountpoint,
				name: this.deviceError.name,
				modelName: null,
				generation: null,
				modelNumber: null,
				capacityGB: null,
				totalBytes: 0,
				freeBytes: 0,
				writeBlocker: this.deviceError.message,
				macFormatted: false,
				supportsArtwork: false,
				loaded: false,
				error: this.deviceError.message,
				counts: { music: 0, audiobook: 0, podcast: 0, other: 0 },
				usage: { music: 0, audiobook: 0, podcast: 0, other: 0 },
				playlists: [],
			};
		}
		if (!this.device) return null;
		const { info, list, fsType } = this.device;
		const counts = { music: 0, audiobook: 0, podcast: 0, other: 0 };
		const usage = { music: 0, audiobook: 0, podcast: 0, other: 0 };
		for (const track of list.tracks) {
			const kind = track.kind === "video" ? "other" : track.kind;
			counts[kind]++;
			usage[kind] += track.size;
		}
		const total = info.totalBytes ?? 0;
		const free = info.freeBytes ?? 0;
		usage.other += Math.max(0, total - free - usage.music - usage.audiobook - usage.podcast - usage.other);
		return {
			mountpoint: this.device.mountpoint,
			name: this.device.name,
			modelName: info.modelName,
			generation: info.generation,
			modelNumber: info.sysinfoModel ?? info.modelNumber,
			capacityGB: info.capacityGB,
			totalBytes: total,
			freeBytes: free,
			writeBlocker: this.writeBlocker(),
			macFormatted: !!fsType?.includes("hfs"),
			supportsArtwork: info.supportsArtwork,
			loaded: true,
			error: null,
			counts,
			usage,
			playlists: list.playlists
				.filter((playlist) => !playlist.master && !playlist.podcasts)
				.map((playlist) => ({ name: playlist.name ?? "Untitled", tracks: playlist.tracks.length })),
		};
	}

	private describeAlbums(): Album[] {
		const wanted = new Set(this.settings.get().wantedAlbums);
		const albums = new Map<string, Album>();
		for (const track of this.library().tracks) {
			const album = albums.get(track.albumId) ?? {
				id: track.albumId,
				title: track.album,
				artist: track.albumArtist,
				year: track.year,
				tracks: 0,
				durationMs: 0,
				sizeBytes: 0,
				formats: [],
				wanted: wanted.has(track.albumId),
				onDevice: 0,
				source: this.plugins.nameOf(track.source),
			};
			album.tracks++;
			album.durationMs += track.durationMs;
			album.sizeBytes += track.size;
			if (!album.formats.includes(track.container)) album.formats.push(track.container);
			if (this.presence.byKey.has(track.key)) album.onDevice++;
			albums.set(track.albumId, album);
		}
		return [...albums.values()].sort((a, b) => naturalCompare(a.artist, b.artist) || naturalCompare(a.title, b.title));
	}

	private describePlaylists(): Playlist[] {
		const wanted = new Set(this.settings.get().wantedPlaylists);
		return (this.library().playlists ?? []).map((playlist) => ({
			id: playlist.id,
			name: playlist.name,
			source: this.plugins.nameOf(playlist.source),
			tracks: playlist.trackKeys.length,
			wanted: wanted.has(playlist.id),
			onDevice: playlist.trackKeys.filter((key) => this.presence.byKey.has(key)).length,
		}));
	}

	private describeBooks(): Book[] {
		const wanted = new Set(this.settings.get().wantedBooks);
		return this.library()
			.books.map((book) => {
				const track = this.presence.byKey.get(book.key);
				const spot = track ? deviceSpot(track) : book.listening;
				return {
					id: book.id,
					title: book.title,
					author: book.author,
					durationMs: book.durationMs,
					files: book.files.length,
					chapters: book.chapters.length || (book.files.length > 1 ? book.files.length : 0),
					sizeBytes: book.sizeBytes,
					wanted: wanted.has(book.id),
					onDevice: !!track,
					positionMs: spot && !spot.finished ? spot.positionMs : null,
					finished: !!spot?.finished || !!book.listening?.finished,
					source: this.plugins.nameOf(book.source),
				};
			})
			.sort((a, b) => naturalCompare(a.author, b.author) || naturalCompare(a.title, b.title));
	}

	private describeShows(): Show[] {
		const picked = new Set(this.settings.get().pickedEpisodes);
		return this.library().shows.map((show) => {
			const rule = this.ruleFor(show);
			const wanted = wantedEpisodeIds(show, rule, picked);
			const episodes: Episode[] = show.episodes.map((episode) => {
				const track = this.presence.byKey.get(`episode:${episode.id}`);
				const spot = track ? deviceSpot(track) : null;
				return {
					id: episode.id,
					showId: show.id,
					title: episode.title,
					publishedAt: episode.publishedAt,
					durationMs: episode.durationMs,
					sizeBytes: episode.sizeBytes,
					picked: picked.has(episode.id),
					wanted: wanted.has(episode.id),
					onDevice: !!track,
					played: spot?.finished || episode.played,
					positionMs: spot ? spot.positionMs : episode.positionMs,
				};
			});
			return {
				id: show.id,
				title: show.title,
				author: show.author,
				feedUrl: show.feedUrl,
				keep: rule.keep,
				removePlayed: rule.removePlayed,
				episodes,
				refreshedAt: show.refreshedAt,
				error: show.error,
				source: this.plugins.nameOf(show.source),
			};
		});
	}

	/** Recomputes everything the UI shows from the services' state. */
	publish() {
		const settings = this.settings.get();
		patchState({
			musicFolders: settings.musicFolders,
			audiobookFolders: settings.audiobookFolders,
			lastSync: settings.lastSync,
			device: this.describeDevice(),
			albums: this.describeAlbums(),
			playlists: this.describePlaylists(),
			books: this.describeBooks(),
			shows: this.describeShows(),
			plugins: this.plugins.describe().map((plugin) => (this.browser ? plugin : { ...plugin, sso: null })),
			plan: this.busy ? getState().plan : this.planSync(),
		});
	}
}
