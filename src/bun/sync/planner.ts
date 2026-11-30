/**
 * Works out what a sync does, without doing it.
 *
 * The iPod should hold what the user picked: albums, books, and the episodes
 * each show's rule chooses. Rules that keep the user's iPod safe:
 * - Only tracks this app added (the device record) are ever removed.
 * - A track is removed only when its library item is still there and was
 *   unpicked. An item that vanished (an unplugged drive, a removed folder)
 *   leaves its track where it is.
 * - Tracks another app put on the iPod are matched by their tags, so they
 *   aren't copied a second time.
 */
import type { Kind, PlanAdd, PlanPlaylist, PlanRemove, PlanUpdate, SyncPlan } from "../../shared/model";
import { normalize } from "../ids";
import type { DeviceRecord } from "../ipod/device-file";
import type { HelperPlaylist, HelperTrack } from "../ipod/helper";
import type { LibraryBook } from "../library/audiobooks";
import type { LibraryTrack } from "../library/music";
import type { StoredEpisode, StoredShow } from "../podcasts/store";
import { type Caps, type Decision, decide, estimateBytes } from "./formats";
import { deviceUpdates, type Spot } from "./listening";
import { type Incoming, type Room, shortfall } from "./space";

/** A playlist from a source, such as Navidrome. Its tracks are named by their library keys. */
export type LibraryPlaylist = { id: string; key: string; source: string; name: string; trackKeys: string[] };

/** What the sources have: everything that can go on the iPod. */
export type Library = {
	tracks: LibraryTrack[];
	books: LibraryBook[];
	shows: StoredShow[];
	/** From sources that have playlists. */
	playlists?: LibraryPlaylist[];
};

export type Wants = {
	albums: Set<string>;
	books: Set<string>;
	episodes: (show: StoredShow) => Set<string>;
	/** Playlist ids picked: their tracks go on the iPod, and the playlist is kept there. */
	playlists?: Set<string>;
};

/** Where library items are on the iPod. */
export type Presence = {
	/** Library key → the iPod track that holds it. */
	byKey: Map<string, HelperTrack>;
	/** dbid → library key, for the tracks this app added. */
	managed: Map<string, string>;
	/** dbid → the spot in a book where the iPod and its source last agreed. */
	agreed: Map<string, Spot>;
	/** The iPod's plain playlists by name, with their tracks' dbids in order. */
	playlists?: Map<string, string[]>;
	/** Playlist name → library playlist key, for the playlists this app made. */
	managedPlaylists?: Map<string, string>;
};

const tagKey = (title: string | null, artist: string | null, album: string | null) =>
	`${normalize(title)}|${normalize(artist)}|${normalize(album)}`;

const closeEnough = (a: number, b: number) => a === 0 || b === 0 || Math.abs(a - b) <= 3000;

export function locate(deviceTracks: HelperTrack[], record: DeviceRecord, library: Library, devicePlaylists: HelperPlaylist[] = []): Presence {
	const byDbid = new Map(deviceTracks.map((track) => [track.dbid, track]));
	const byKey = new Map<string, HelperTrack>();
	const managed = new Map<string, string>();
	for (const [dbid, item] of Object.entries(record.items)) {
		const track = byDbid.get(dbid);
		if (!track) continue;
		managed.set(dbid, item.key);
		byKey.set(item.key, track);
	}

	const music = new Map<string, LibraryTrack[]>();
	for (const track of library.tracks) {
		const key = tagKey(track.title, track.artist, track.album);
		music.set(key, [...(music.get(key) ?? []), track]);
	}
	const books = new Map<string, LibraryBook>();
	for (const book of library.books) books.set(normalize(book.title), book);
	const episodes = new Map<string, string>();
	for (const show of library.shows) for (const episode of show.episodes) episodes.set(episode.url, `episode:${episode.id}`);

	for (const track of deviceTracks) {
		if (managed.has(track.dbid)) continue;
		if (track.kind === "music") {
			const match = (music.get(tagKey(track.title, track.artist, track.album)) ?? []).find(
				(candidate) => !byKey.has(candidate.key) && closeEnough(candidate.durationMs, track.durationMs),
			);
			if (match) byKey.set(match.key, track);
		} else if (track.kind === "audiobook") {
			const book = books.get(normalize(track.album)) ?? books.get(normalize(track.title));
			if (book && !byKey.has(book.key)) byKey.set(book.key, track);
		} else if (track.kind === "podcast" && track.podcastUrl) {
			const key = episodes.get(track.podcastUrl);
			if (key && !byKey.has(key)) byKey.set(key, track);
		}
	}
	const playlists = new Map<string, string[]>();
	for (const playlist of devicePlaylists) {
		if (!playlist.master && !playlist.podcasts && !playlist.smart && playlist.name) playlists.set(playlist.name, playlist.tracks);
	}
	return {
		byKey,
		managed,
		agreed: new Map(Object.entries(record.listening ?? {})),
		playlists,
		managedPlaylists: new Map(Object.entries(record.playlists ?? {})),
	};
}

export type AddItem =
	| { key: string; kind: "music"; track: LibraryTrack; decision: Decision; bytes: number }
	| {
			key: string;
			kind: "audiobook";
			book: LibraryBook;
			decision: Decision;
			merge: boolean;
			bytes: number;
			/** Where its source says you are, so the iPod starts there. */
			startAt: Spot | null;
	  }
	| { key: string; kind: "podcast"; show: StoredShow; episode: StoredEpisode; bytes: number };

export type RemoveItem = { dbid: string; key: string; track: HelperTrack };

/** A change to a track already on the iPod: where you are in a book or an episode, or an episode marked played. */
export type UpdateItem = {
	dbid: string;
	kind: "audiobook" | "podcast";
	title: string;
	played?: boolean;
	bookmarkMs?: number;
	/** The spot the iPod and the item's source agree on once this is done. */
	agreed: Spot;
};

/** A playlist to set on the iPod: its tracks already there (by dbid) or copied in this sync (by key). */
export type PlaylistItem = { name: string; key: string; members: { key: string; dbid: string | null }[]; isNew: boolean };

export type Plan = {
	adds: AddItem[];
	removes: RemoveItem[];
	updates: UpdateItem[];
	playlists: PlaylistItem[];
	/** Names of playlists this app made that aren't picked any more. */
	removePlaylists: string[];
	skipped: string[];
	addBytes: number;
	removeBytes: number;
};

export function planSync(library: Library, wants: Wants, presence: Presence, caps: Caps): Plan {
	const adds: AddItem[] = [];
	const skipped: string[] = [];

	const wantedPlaylists = (library.playlists ?? []).filter((playlist) => wants.playlists?.has(playlist.id));
	const inPlaylists = new Set(wantedPlaylists.flatMap((playlist) => playlist.trackKeys));
	const wantsTrack = (track: LibraryTrack) => wants.albums.has(track.albumId) || inPlaylists.has(track.key);

	for (const track of library.tracks) {
		if (!wantsTrack(track) || presence.byKey.has(track.key)) continue;
		const decision = decide(track, caps);
		if (decision.action === "skip") skipped.push(`${track.title}: ${decision.reason}`);
		else
			adds.push({
				key: track.key,
				kind: "music",
				track,
				decision,
				bytes: estimateBytes(track.size, track.durationMs, decision, false, track.channels),
			});
	}

	for (const book of library.books) {
		if (!wants.books.has(book.id) || presence.byKey.has(book.key)) continue;
		const merge = book.files.length > 1;
		const decision: Decision = merge
			? { action: "convert", codec: "aac", sampleRate: null, downmix: false, reason: `${book.files.length} files become one .m4b with chapters` }
			: decide(book.audio, caps, true);
		if (decision.action === "skip") {
			skipped.push(`${book.title}: ${decision.reason}`);
			continue;
		}
		adds.push({
			key: book.key,
			kind: "audiobook",
			book,
			decision,
			merge,
			bytes: estimateBytes(book.sizeBytes, book.durationMs, decision, true, book.audio.channels),
			startAt: book.listening && !book.listening.finished && book.listening.positionMs > 0 ? book.listening : null,
		});
	}

	const wantedEpisodes = new Map<string, boolean>();
	for (const show of library.shows) {
		const wanted = wants.episodes(show);
		for (const episode of show.episodes) {
			const key = `episode:${episode.id}`;
			wantedEpisodes.set(key, wanted.has(episode.id));
			if (wanted.has(episode.id) && !presence.byKey.has(key)) {
				adds.push({ key, kind: "podcast", show, episode, bytes: episode.sizeBytes || (episode.durationMs / 1000) * 16000 });
			}
		}
	}

	const tracksByKey = new Map(library.tracks.map((track) => [track.key, track]));
	const booksByKey = new Map(library.books.map((book) => [book.key, book]));
	const removes: RemoveItem[] = [];
	let gone = 0;
	for (const [dbid, key] of presence.managed) {
		const track = presence.byKey.get(key)!;
		let unwanted: boolean | null = null;
		if (key.startsWith("track:")) {
			const item = tracksByKey.get(key);
			unwanted = item ? !wantsTrack(item) : null;
		} else if (key.startsWith("book:")) {
			const item = booksByKey.get(key);
			unwanted = item ? !wants.books.has(item.id) : null;
		} else if (key.startsWith("episode:")) {
			unwanted = wantedEpisodes.has(key) ? !wantedEpisodes.get(key) : null;
		}
		if (unwanted === null) gone++;
		else if (unwanted) removes.push({ dbid, key, track });
	}
	if (gone > 0) {
		skipped.push(
			`${gone} ${gone === 1 ? "item stays" : "items stay"} on the iPod because ${gone === 1 ? "its source isn't" : "their sources aren't"} in the library right now.`,
		);
	}

	// Where you are in books and episodes, from sources that moved since the iPod last agreed with them.
	const updates = deviceUpdates(library, presence, new Set(removes.map((remove) => remove.dbid)));

	// Picked playlists, set to the tracks of theirs the iPod will have. Only playlists this app made are
	// changed or removed; one of the user's own with the same name is left alone.
	const playlists: PlaylistItem[] = [];
	const adding = new Set(adds.map((add) => add.key));
	const removing = new Set(removes.map((remove) => remove.dbid));
	const managedPlaylists = presence.managedPlaylists ?? new Map<string, string>();
	for (const playlist of wantedPlaylists) {
		const onDevice = presence.playlists?.get(playlist.name);
		if (onDevice && managedPlaylists.get(playlist.name) !== playlist.key) {
			skipped.push(`The playlist "${playlist.name}" is already on the iPod and wasn't made by this app, so it's left alone.`);
			continue;
		}
		const members = playlist.trackKeys.flatMap((key): PlaylistItem["members"] => {
			const track = presence.byKey.get(key);
			if (track && !removing.has(track.dbid)) return [{ key, dbid: track.dbid }];
			return adding.has(key) ? [{ key, dbid: null }] : [];
		});
		const unchanged = onDevice && onDevice.length === members.length && members.every((member, index) => member.dbid === onDevice[index]);
		if (!unchanged) playlists.push({ name: playlist.name, key: playlist.key, members, isNew: !onDevice });
	}
	const removePlaylists: string[] = [];
	for (const [name, key] of managedPlaylists) {
		const playlist = (library.playlists ?? []).find((p) => p.key === key);
		// A playlist whose source isn't here right now stays, like its tracks.
		if (playlist && (!wants.playlists?.has(playlist.id) || playlist.name !== name)) removePlaylists.push(name);
	}

	return {
		adds,
		removes,
		updates,
		playlists,
		removePlaylists,
		skipped,
		addBytes: adds.reduce((sum, add) => sum + add.bytes, 0),
		removeBytes: removes.reduce((sum, remove) => sum + remove.track.size, 0),
	};
}

const minutes = (ms: number) => {
	const total = Math.round(ms / 60000);
	return total >= 60 ? `${Math.floor(total / 60)} h ${total % 60} min` : `${total} min`;
};

/** "6:12:40", "38:05". */
const clock = (ms: number) => {
	const total = Math.floor(ms / 1000);
	const pad = (n: number) => String(n).padStart(2, "0");
	const h = Math.floor(total / 3600);
	const m = Math.floor((total % 3600) / 60);
	return h > 0 ? `${h}:${pad(m)}:${pad(total % 60)}` : `${m}:${pad(total % 60)}`;
};

const TRANSFORM_TEXT = (decision: Decision) =>
	decision.action === "convert" ? (decision.codec === "alac" ? "to Apple Lossless" : "to AAC") : "";

/** An item's file as far as room goes, before it's ready: every album, book and episode is taken to have a cover. */
function incoming(add: AddItem): Incoming {
	if (add.kind === "music") return { bytes: add.bytes, album: add.track.album, cover: add.track.albumId };
	if (add.kind === "audiobook") return { bytes: add.bytes, album: add.book.title, cover: add.book.id };
	return { bytes: add.bytes, album: add.show.title, cover: add.episode.id };
}

/** The plan as the review screen shows it: music grouped by album. */
export function describePlan(plan: Plan, room: Room): SyncPlan {
	const adds: PlanAdd[] = [];
	const albums = new Map<string, { items: Extract<AddItem, { kind: "music" }>[] }>();
	for (const add of plan.adds) {
		if (add.kind === "music") {
			const group = albums.get(add.track.albumId) ?? { items: [] };
			group.items.push(add);
			albums.set(add.track.albumId, group);
		}
	}
	for (const [albumId, { items }] of albums) {
		const first = items[0].track;
		const converted = items.filter((item) => item.decision.action === "convert");
		const formats = [...new Set(items.map((item) => item.track.container.toUpperCase()))].join(", ");
		adds.push({
			key: albumId,
			kind: "music",
			title: `${first.album} · ${first.albumArtist}`,
			detail: `${items.length} ${items.length === 1 ? "track" : "tracks"} · ${
				converted.length ? `${converted.length} converted ${TRANSFORM_TEXT(converted[0].decision)}` : `${formats}, copied as is`
			}`,
			sizeBytes: items.reduce((sum, item) => sum + item.bytes, 0),
			transform: converted.length ? "convert" : "copy",
			reason: converted.length && converted[0].decision.action === "convert" ? converted[0].decision.reason : null,
		});
	}
	for (const add of plan.adds) {
		if (add.kind === "audiobook") {
			adds.push({
				key: add.key,
				kind: "audiobook",
				title: `${add.book.title} · ${add.book.author}`,
				detail: add.merge
					? `Audiobook · ${add.book.files.length} files merged into one .m4b with chapters · ${minutes(add.book.durationMs)}`
					: `Audiobook · ${add.book.chapters.length ? `${add.book.chapters.length} chapters · ` : ""}${minutes(add.book.durationMs)}`,
				sizeBytes: add.bytes,
				transform: add.merge ? "merge" : add.decision.action === "convert" ? "convert" : "copy",
				reason: add.decision.action === "convert" && !add.merge ? add.decision.reason : null,
			});
		} else if (add.kind === "podcast") {
			adds.push({
				key: add.key,
				kind: "podcast",
				title: `${add.episode.title} · ${add.show.title}`,
				detail: `Episode · ${add.episode.publishedAt ? new Date(add.episode.publishedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : ""}${add.episode.durationMs ? ` · ${minutes(add.episode.durationMs)}` : ""}`,
				sizeBytes: add.bytes,
				transform: "download",
				reason: null,
			});
		}
	}

	const removes: PlanRemove[] = plan.removes.map((remove) => ({
		dbid: remove.dbid,
		kind: (remove.track.kind === "video" ? "music" : remove.track.kind) as Kind,
		title: remove.track.title ?? "Untitled",
		detail: [remove.track.artist, remove.track.album].filter(Boolean).join(" · "),
		sizeBytes: remove.track.size,
	}));
	const updates: PlanUpdate[] = plan.updates.map((update) => ({
		dbid: update.dbid,
		title: update.title,
		detail:
			update.kind === "audiobook"
				? `Moves to ${clock(update.bookmarkMs ?? 0)}, where the server has you`
				: update.played
					? "Marked played on the iPod"
					: update.bookmarkMs
						? `Marked unplayed, and moves to ${clock(update.bookmarkMs)}`
						: "Marked unplayed on the iPod",
	}));

	const playlists: PlanPlaylist[] = [
		...plan.playlists.map((playlist) => ({
			name: playlist.name,
			detail: `${playlist.isNew ? "New playlist" : "Updated"} · ${playlist.members.length} ${playlist.members.length === 1 ? "track" : "tracks"}`,
		})),
		...plan.removePlaylists.map((name) => ({ name, detail: "Removed from the iPod" })),
	];

	return {
		adds,
		removes,
		updates,
		playlists,
		skipped: plan.skipped,
		addBytes: plan.addBytes,
		removeBytes: plan.removeBytes,
		shortBy: shortfall(room, plan.adds.map(incoming), plan.removes.map((remove) => remove.track.size)),
	};
}
