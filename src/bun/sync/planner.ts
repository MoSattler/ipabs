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
import type { Kind, PlanAdd, PlanRemove, PlanUpdate, SyncPlan } from "../../shared/model";
import { normalize } from "../ids";
import type { DeviceRecord } from "../ipod/device-file";
import type { HelperTrack } from "../ipod/helper";
import type { LibraryBook } from "../library/audiobooks";
import type { LibraryTrack } from "../library/music";
import type { Listening } from "../plugins/source";
import type { StoredEpisode, StoredShow } from "../podcasts/store";
import { type Caps, type Decision, decide, estimateBytes } from "./formats";
import { deviceSpot, reconcile, type Spot } from "./listening";

/** What the sources have: everything that can go on the iPod. */
export type Library = {
	tracks: LibraryTrack[];
	books: LibraryBook[];
	shows: StoredShow[];
};

export type Wants = {
	albums: Set<string>;
	books: Set<string>;
	episodes: (show: StoredShow) => Set<string>;
};

/** Where library items are on the iPod. */
export type Presence = {
	/** Library key → the iPod track that holds it. */
	byKey: Map<string, HelperTrack>;
	/** dbid → library key, for the tracks this app added. */
	managed: Map<string, string>;
	/** dbid → the spot in a book where the iPod and its source last agreed. */
	agreed: Map<string, Spot>;
};

const tagKey = (title: string | null, artist: string | null, album: string | null) =>
	`${normalize(title)}|${normalize(artist)}|${normalize(album)}`;

const closeEnough = (a: number, b: number) => a === 0 || b === 0 || Math.abs(a - b) <= 3000;

export const isPlayedOnDevice = (track: HelperTrack) => track.playCount > 0 || track.markUnplayed === 1;

export function locate(deviceTracks: HelperTrack[], record: DeviceRecord, library: Library): Presence {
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
	return { byKey, managed, agreed: new Map(Object.entries(record.listening ?? {})) };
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

/** A change to a track already on the iPod: an episode marked played or not, or a book's place moved. */
export type UpdateItem = {
	dbid: string;
	title: string;
	played?: boolean;
	bookmarkMs?: number;
	/** For a book: the spot the iPod and its source agree on once this is done. */
	agreed?: Spot;
};

export type Plan = {
	adds: AddItem[];
	removes: RemoveItem[];
	updates: UpdateItem[];
	skipped: string[];
	addBytes: number;
	removeBytes: number;
};

export function planSync(library: Library, wants: Wants, presence: Presence, caps: Caps): Plan {
	const adds: AddItem[] = [];
	const skipped: string[] = [];

	for (const track of library.tracks) {
		if (!wants.albums.has(track.albumId) || presence.byKey.has(track.key)) continue;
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
			unwanted = item ? !wants.albums.has(item.albumId) : null;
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

	const updates: UpdateItem[] = [];
	const removing = new Set(removes.map((remove) => remove.dbid));
	for (const show of library.shows) {
		for (const episode of show.episodes) {
			const track = presence.byKey.get(`episode:${episode.id}`);
			if (track && isPlayedOnDevice(track) !== episode.played && !removing.has(track.dbid)) {
				updates.push({ dbid: track.dbid, title: episode.title, played: episode.played });
			}
		}
	}
	// A book's place that moved at its source since the iPod last agreed with it.
	// "Finished" isn't something the iPod can be told, so only places go over.
	for (const book of library.books) {
		const track = book.listening ? presence.byKey.get(book.key) : undefined;
		if (!book.listening || !track || removing.has(track.dbid)) continue;
		const { toDevice } = reconcile(deviceSpot(track), book.listening, presence.agreed.get(track.dbid) ?? null);
		if (toDevice && !toDevice.finished) updates.push({ dbid: track.dbid, title: book.title, bookmarkMs: toDevice.positionMs, agreed: toDevice });
	}

	return {
		adds,
		removes,
		updates,
		skipped,
		addBytes: adds.reduce((sum, add) => sum + add.bytes, 0),
		removeBytes: removes.reduce((sum, remove) => sum + remove.track.size, 0),
	};
}

/** Where the iPod says episodes were left, when that's news to their source. */
export function readBack(presence: Presence, library: Library) {
	const episodes: { show: StoredShow; episode: StoredEpisode; listening: Listening }[] = [];
	for (const show of library.shows) {
		for (const episode of show.episodes) {
			const track = presence.byKey.get(`episode:${episode.id}`);
			if (!track) continue;
			const played = episode.played || isPlayedOnDevice(track);
			if (played !== episode.played || track.bookmarkMs !== episode.positionMs) {
				episodes.push({ show, episode, listening: { played, positionMs: track.bookmarkMs } });
			}
		}
	}
	return { episodes };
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

/** The plan as the review screen shows it: music grouped by album. */
export function describePlan(plan: Plan, freeBytes: number): SyncPlan {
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
			update.bookmarkMs !== undefined
				? `Moves to ${clock(update.bookmarkMs)}, where the server has you`
				: update.played
					? "Marked played on the iPod"
					: "Marked unplayed on the iPod",
	}));

	return {
		adds,
		removes,
		updates,
		skipped: plan.skipped,
		addBytes: plan.addBytes,
		removeBytes: plan.removeBytes,
		tooBig: plan.addBytes > freeBytes + plan.removeBytes - 50_000_000,
	};
}
