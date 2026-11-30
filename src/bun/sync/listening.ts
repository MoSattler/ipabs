/**
 * Keeps where you are in books and episodes in step between the iPod and their
 * source: Audiobookshelf, or the app's own podcast feeds. The iPod remembers
 * the spot both sides last agreed on (`.ipabs/device.json`), so a change on
 * either side since then goes to the other. When both changed, or they never
 * agreed before, the one further along wins: a place never moves backwards on
 * its own.
 */
import type { HelperTrack } from "../ipod/helper";
import type { SourceItem } from "../plugins/source";
import type { Library, Presence, UpdateItem } from "./planner";

/** Where someone is in a book or an episode. */
export type Spot = { positionMs: number; finished: boolean };

/** Places this close are the same: the iPod and servers round differently. */
const SAME_MS = 5_000;

export function sameSpot(a: Spot, b: Spot): boolean {
	if (a.finished || b.finished) return a.finished === b.finished;
	return Math.abs(a.positionMs - b.positionMs) <= SAME_MS;
}

/**
 * Where the iPod is in a track. An episode carries a played flag; a book
 * played to the end has its place reset and its play count raised.
 */
export function deviceSpot(track: HelperTrack): Spot {
	if (track.kind === "podcast") return { positionMs: track.bookmarkMs, finished: track.playCount > 0 || track.markUnplayed === 1 };
	return { positionMs: track.bookmarkMs, finished: track.playCount > 0 && track.bookmarkMs === 0 };
}

const further = (a: Spot, b: Spot) => (a.finished ? a : b.finished ? b : a.positionMs >= b.positionMs ? a : b);

/** Which side should take the other's spot, if they differ. */
export function reconcile(device: Spot, source: Spot, agreed: Spot | null): { toSource: Spot | null; toDevice: Spot | null } {
	if (sameSpot(device, source)) return { toSource: null, toDevice: null };
	const deviceMoved = !agreed || !sameSpot(device, agreed);
	const sourceMoved = !agreed || !sameSpot(source, agreed);
	const deviceWins = deviceMoved && sourceMoved ? further(device, source) === device : deviceMoved;
	return deviceWins ? { toSource: device, toDevice: null } : { toSource: null, toDevice: source };
}

/** The books and episodes on the iPod whose source knows where you are in them, with that spot. */
function kept(library: Library, presence: Presence) {
	const items: { item: SourceItem; title: string; track: HelperTrack; spot: Spot }[] = [];
	for (const book of library.books) {
		const track = presence.byKey.get(book.key);
		if (track && book.listening) items.push({ item: { kind: "audiobook", book }, title: book.title, track, spot: book.listening });
	}
	for (const show of library.shows) {
		for (const episode of show.episodes) {
			const track = presence.byKey.get(`episode:${episode.id}`);
			const spot = { positionMs: episode.positionMs, finished: episode.played };
			if (track) items.push({ item: { kind: "podcast", show, episode }, title: episode.title, track, spot });
		}
	}
	return items;
}

/**
 * The iPod's spots the sources should take now, and the spots where both sides
 * already agree, to remember on the iPod. Spots going the other way wait for a
 * sync (`deviceUpdates`).
 */
export function listeningChanges(library: Library, presence: Presence) {
	const toSources: { item: SourceItem; dbid: string; spot: Spot }[] = [];
	const agreed: { dbid: string; spot: Spot }[] = [];
	for (const { item, track, spot } of kept(library, presence)) {
		const device = deviceSpot(track);
		const before = presence.agreed.get(track.dbid) ?? null;
		if (sameSpot(device, spot)) {
			if (!before || !sameSpot(before, device)) agreed.push({ dbid: track.dbid, spot: device });
			continue;
		}
		const { toSource } = reconcile(device, spot, before);
		if (toSource) toSources.push({ item, dbid: track.dbid, spot: toSource });
	}
	return { toSources, agreed };
}

/**
 * Spots that moved at the source since the iPod last agreed, for the next sync
 * to write. An episode is marked played or not; a book's place moves, but
 * "finished" isn't something the iPod can be told about a book.
 */
export function deviceUpdates(library: Library, presence: Presence, removing: Set<string>): UpdateItem[] {
	const updates: UpdateItem[] = [];
	for (const { item, title, track, spot } of kept(library, presence)) {
		if (removing.has(track.dbid)) continue;
		const { toDevice } = reconcile(deviceSpot(track), spot, presence.agreed.get(track.dbid) ?? null);
		if (!toDevice) continue;
		if (item.kind === "podcast") {
			updates.push({
				dbid: track.dbid,
				kind: "podcast",
				title,
				played: toDevice.finished,
				bookmarkMs: toDevice.finished ? undefined : toDevice.positionMs,
				agreed: toDevice,
			});
		} else if (!toDevice.finished) {
			updates.push({ dbid: track.dbid, kind: "audiobook", title, bookmarkMs: toDevice.positionMs, agreed: toDevice });
		}
	}
	return updates;
}
