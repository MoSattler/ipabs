import { describe, expect, test } from "bun:test";
import type { HelperTrack } from "../src/bun/ipod/helper";
import type { LibraryBook } from "../src/bun/library/audiobooks";
import type { StoredShow } from "../src/bun/podcasts/store";
import { deviceUpdates, listeningChanges, reconcile, type Spot } from "../src/bun/sync/listening";
import type { Presence } from "../src/bun/sync/planner";

const at = (minutes: number): Spot => ({ positionMs: minutes * 60_000, finished: false });
const finished: Spot = { positionMs: 0, finished: true };

describe("keeping a book's place in step", () => {
	test("nothing to do when both sides are at the same place", () => {
		expect(reconcile(at(10), at(10), at(3))).toEqual({ toSource: null, toDevice: null });
	});

	test("a few seconds apart is the same place", () => {
		expect(reconcile({ positionMs: 600_000, finished: false }, { positionMs: 603_000, finished: false }, null)).toEqual({ toSource: null, toDevice: null });
	});

	test("the side that moved since they last agreed is taken by the other", () => {
		expect(reconcile(at(20), at(10), at(10))).toEqual({ toSource: at(20), toDevice: null });
		expect(reconcile(at(10), at(30), at(10))).toEqual({ toSource: null, toDevice: at(30) });
	});

	test("going back on one side goes back on the other too", () => {
		expect(reconcile(at(5), at(10), at(10))).toEqual({ toSource: at(5), toDevice: null });
	});

	test("when both moved, the one further along wins", () => {
		expect(reconcile(at(40), at(30), at(10))).toEqual({ toSource: at(40), toDevice: null });
		expect(reconcile(at(20), at(30), at(10))).toEqual({ toSource: null, toDevice: at(30) });
	});

	test("sides that never agreed: the one further along wins", () => {
		expect(reconcile(at(0), at(30), null)).toEqual({ toSource: null, toDevice: at(30) });
		expect(reconcile(at(30), at(0), null)).toEqual({ toSource: at(30), toDevice: null });
	});

	test("finished is further than any place", () => {
		expect(reconcile(finished, at(500), null)).toEqual({ toSource: finished, toDevice: null });
		expect(reconcile(at(500), finished, at(400))).toEqual({ toSource: null, toDevice: finished });
	});
});

describe("books and episodes on the iPod, and their sources", () => {
	const book = (key: string, listening: Spot | null): LibraryBook =>
		({ key, id: key, title: key, source: "server", files: [], chapters: [], listening }) as unknown as LibraryBook;
	const show = (episodes: { id: string; played: boolean; positionMs: number }[]): StoredShow =>
		({ id: "show", source: "server", title: "Show", episodes: episodes.map((e) => ({ ...e, title: e.id })) }) as unknown as StoredShow;
	const track = (dbid: string, bookmarkMs: number, more: Partial<HelperTrack> = {}): HelperTrack =>
		({ dbid, bookmarkMs, playCount: 0, markUnplayed: 2, kind: "audiobook", ...more }) as unknown as HelperTrack;
	const presence = (tracks: Record<string, HelperTrack>, agreed: Record<string, Spot> = {}): Presence => ({
		byKey: new Map(Object.entries(tracks)),
		managed: new Map(),
		agreed: new Map(Object.entries(agreed)),
	});
	const library = (books: LibraryBook[], shows: StoredShow[] = []) => ({ tracks: [], books, shows });

	test("the iPod's place goes to the source when the iPod moved", () => {
		const moved = book("book:a", at(10));
		const { toSources, agreed } = listeningChanges(library([moved]), presence({ "book:a": track("1", 25 * 60_000) }, { "1": at(10) }));
		expect(toSources).toEqual([{ item: { kind: "audiobook", book: moved }, dbid: "1", spot: at(25) }]);
		expect(agreed).toEqual([]);
	});

	test("a place both sides share is remembered, once", () => {
		const books = library([book("book:a", at(10))]);
		expect(listeningChanges(books, presence({ "book:a": track("1", 10 * 60_000) })).agreed).toEqual([{ dbid: "1", spot: at(10) }]);
		expect(listeningChanges(books, presence({ "book:a": track("1", 10 * 60_000) }, { "1": at(10) })).agreed).toEqual([]);
	});

	test("books whose source doesn't keep a place, or that aren't on the iPod, are left alone", () => {
		const { toSources, agreed } = listeningChanges(library([book("book:a", null), book("book:b", at(5))]), presence({ "book:a": track("1", 60_000) }));
		expect(toSources).toEqual([]);
		expect(agreed).toEqual([]);
	});

	test("an episode played on the iPod goes to its source as played", () => {
		const episodes = show([{ id: "e1", played: false, positionMs: 0 }]);
		const played = track("7", 0, { kind: "podcast", markUnplayed: 1 });
		const { toSources } = listeningChanges(library([], [episodes]), presence({ "episode:e1": played }, { "7": at(0) }));
		expect(toSources.map((change) => change.spot)).toEqual([{ positionMs: 0, finished: true }]);
	});

	test("an episode marked played at its source is marked played on the iPod at the next sync", () => {
		const episodes = show([{ id: "e1", played: true, positionMs: 0 }]);
		const unplayed = track("7", 0, { kind: "podcast" });
		const updates = deviceUpdates(library([], [episodes]), presence({ "episode:e1": unplayed }, { "7": at(0) }), new Set());
		expect(updates).toEqual([{ dbid: "7", kind: "podcast", title: "e1", played: true, bookmarkMs: undefined, agreed: { positionMs: 0, finished: true } }]);
		expect(deviceUpdates(library([], [episodes]), presence({ "episode:e1": unplayed }, { "7": at(0) }), new Set(["7"]))).toEqual([]);
	});

	test("a book's place moves on the iPod, but finished doesn't", () => {
		const updates = (spot: Spot) => deviceUpdates(library([book("book:a", spot)]), presence({ "book:a": track("1", 60_000) }, { "1": at(1) }), new Set());
		expect(updates(at(30)).map((u) => u.bookmarkMs)).toEqual([30 * 60_000]);
		expect(updates(finished)).toEqual([]);
	});
});
