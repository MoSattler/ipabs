/**
 * Keeps the place in a book in step between the iPod and the book's source,
 * such as Audiobookshelf. The iPod remembers the spot both sides last agreed
 * on (`.ipabs/device.json`), so a change on either side since then goes to the
 * other. When both changed, or they never agreed before, the one further along
 * wins: a place never moves backwards on its own.
 */
import type { HelperTrack } from "../ipod/helper";
import type { LibraryBook } from "../library/audiobooks";
import type { Presence } from "./planner";

/** Where someone is in a book. */
export type Spot = { positionMs: number; finished: boolean };

/** Places this close are the same: the iPod and servers round differently. */
const SAME_MS = 5_000;

export function sameSpot(a: Spot, b: Spot): boolean {
	if (a.finished || b.finished) return a.finished === b.finished;
	return Math.abs(a.positionMs - b.positionMs) <= SAME_MS;
}

/** Where the iPod is in a track. A book played to the end has its place reset and its play count raised. */
export function deviceSpot(track: HelperTrack): Spot {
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

/**
 * For books on the iPod whose source keeps their place: the iPod's spots the
 * sources should take now, and the spots where both sides already agree, to
 * remember on the iPod. Spots going the other way wait for a sync (the planner).
 */
export function bookListening(books: LibraryBook[], presence: Presence) {
	const toSources: { book: LibraryBook; dbid: string; spot: Spot }[] = [];
	const agreed: { dbid: string; spot: Spot }[] = [];
	for (const book of books) {
		if (!book.listening) continue;
		const track = presence.byKey.get(book.key);
		if (!track) continue;
		const device = deviceSpot(track);
		const before = presence.agreed.get(track.dbid) ?? null;
		if (sameSpot(device, book.listening)) {
			if (!before || !sameSpot(before, device)) agreed.push({ dbid: track.dbid, spot: device });
			continue;
		}
		const { toSource } = reconcile(device, book.listening, before);
		if (toSource) toSources.push({ book, dbid: track.dbid, spot: toSource });
	}
	return { toSources, agreed };
}
