import { statSync } from "node:fs";
import { extname } from "node:path";
import { formatBytes } from "../../shared/bytes";
import type { SyncProgress } from "../../shared/model";
import { type DeviceRecord, writeDeviceRecord } from "../ipod/device-file";
import type { AddSpec, IpodHelper } from "../ipod/helper";
import type { Source, SourceItem } from "../plugins/source";
import type { Converter } from "./convert";
import type { Spot } from "./listening";
import type { AddItem, Plan } from "./planner";
import { type Incoming, saveBytes, shortfall } from "./space";

export type SyncContext = {
	helper: IpodHelper;
	converter: Converter;
	/** The source each item comes from, by id: it delivers the files and covers. */
	sourceOf: (id: string) => Source | undefined;
	artDir: string;
	planPath: string;
	mountpoint: string;
	record: DeviceRecord;
	onProgress: (progress: Omit<SyncProgress, "summary">) => void;
};

export type SyncOutcome = { summary: string[]; failed: number };

function filetypeOf(path: string, codec?: string): string {
	const ext = extname(path).toLowerCase();
	if (ext === ".mp3") return "MPEG audio file";
	if (codec?.includes("alac")) return "Apple Lossless audio file";
	if (ext === ".aif" || ext === ".aiff") return "AIFF audio file";
	return "AAC audio file";
}

const kbps = (bytes: number, durationMs: number) => (durationMs > 0 ? Math.round((bytes * 8) / durationMs) : 128);

function itemOf(add: AddItem): { item: SourceItem; source: string } {
	if (add.kind === "music") return { item: { kind: "music", track: add.track }, source: add.track.source };
	if (add.kind === "audiobook") return { item: { kind: "audiobook", book: add.book }, source: add.book.source };
	return { item: { kind: "podcast", show: add.show, episode: add.episode }, source: add.show.source };
}

/** Gets one item's file ready to copy: has its source deliver it, then converts or merges it. */
async function prepare(add: AddItem, ctx: SyncContext): Promise<AddSpec> {
	const { item, source: sourceId } = itemOf(add);
	const source = ctx.sourceOf(sourceId);
	if (!source) throw new Error("Its source isn't connected.");
	const files = await source.files(item);
	// Art is a nice extra: an item without it still goes on the iPod.
	const artwork = (await source.artwork(item, ctx.artDir).catch(() => null)) ?? undefined;

	if (add.kind === "music") {
		const { track, decision } = add;
		const file =
			decision.action === "convert"
				? await ctx.converter.convert(files[0], `${track.size}:${track.mtimeMs}`, decision, false, track.channels)
				: files[0];
		const size = statSync(file).size;
		return {
			file,
			kind: "music",
			title: track.title,
			artist: track.artist,
			album: track.album,
			albumArtist: track.albumArtist,
			genre: track.genre ?? undefined,
			composer: track.composer ?? undefined,
			filetype: filetypeOf(file, decision.action === "convert" ? decision.codec : track.codec),
			trackNumber: track.trackNumber ?? undefined,
			trackCount: track.trackCount ?? undefined,
			// A missing disc number sorts a track above the rest of its album on the iPod.
			discNumber: track.discNumber ?? 1,
			discCount: track.discCount ?? 1,
			year: track.year ?? undefined,
			durationMs: track.durationMs,
			bitrate: decision.action === "convert" ? kbps(size, track.durationMs) : track.bitrate || kbps(size, track.durationMs),
			sampleRate: decision.action === "convert" && decision.sampleRate ? decision.sampleRate : track.sampleRate,
			compilation: track.compilation,
			artwork,
		};
	}

	if (add.kind === "audiobook") {
		const { book, decision } = add;
		let file = files[0];
		let chapters = book.chapters;
		let durationMs = book.durationMs;
		if (add.merge) {
			const merged = await ctx.converter.mergeBook(files, {
				title: book.title,
				author: book.author,
				signature: book.signature,
				channels: book.audio.channels,
				chapterTitles: book.fileTitles ?? [],
				chapters: book.chapters,
			});
			file = merged.path;
			chapters = merged.chapters;
			durationMs = merged.durationMs || durationMs;
		} else if (decision.action === "convert") {
			file = await ctx.converter.convert(file, book.signature, decision, true, book.audio.channels);
		}
		const size = statSync(file).size;
		return {
			file,
			kind: "audiobook",
			title: book.title,
			artist: book.author,
			album: book.title,
			albumArtist: book.author,
			genre: "Audiobook",
			filetype: filetypeOf(file),
			durationMs,
			bitrate: kbps(size, durationMs),
			sampleRate: book.audio.sampleRate,
			chapters,
			bookmarkMs: add.startAt?.positionMs,
			artwork,
		};
	}

	const { show, episode } = add;
	const file = files[0];
	const size = statSync(file).size;
	const durationMs = episode.durationMs || (await ctx.converter.durationMs(file));
	return {
		file,
		kind: "podcast",
		title: episode.title,
		artist: show.author || show.title,
		album: show.title,
		albumArtist: show.author || show.title,
		genre: "Podcast",
		description: episode.description.slice(0, 1000),
		filetype: filetypeOf(file),
		durationMs,
		bitrate: kbps(size, durationMs),
		sampleRate: 44100,
		podcastUrl: episode.url,
		podcastRss: show.feedUrl,
		releasedAt: Math.round(episode.publishedAt / 1000),
		played: episode.played,
		bookmarkMs: episode.positionMs,
		artwork,
	};
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** Runs a plan: prepares every file, then changes the iPod's database in one write. Returns once it's all on the iPod. */
export async function runSync(plan: Plan, ctx: SyncContext): Promise<SyncOutcome> {
	/** `agreed`: for a book whose source keeps its place, where both sides stand once it's on the iPod. */
	const specs: (AddSpec & { key: string; agreed?: Spot })[] = [];
	const failures: string[] = [];
	const total = plan.adds.length;

	for (const [index, add] of plan.adds.entries()) {
		const title = add.kind === "music" ? add.track.title : add.kind === "audiobook" ? add.book.title : add.episode.title;
		const downloading = add.kind === "podcast";
		ctx.onProgress({ phase: downloading ? "downloading" : "converting", done: index, total, current: title, message: null });
		try {
			const agreed =
				add.kind === "audiobook" && add.book.listening && !add.book.listening.finished
					? { positionMs: add.startAt?.positionMs ?? 0, finished: false }
					: undefined;
			specs.push({ ...(await prepare(add, ctx)), key: add.key, agreed });
		} catch (error) {
			failures.push(`${title}: ${(error as Error).message}`);
		}
	}

	// The files as they came out, against the iPod as it is now: preparing them can take a while.
	const room = await ctx.helper.info(ctx.mountpoint);
	const incoming: Incoming[] = specs.map((spec) => ({ bytes: statSync(spec.file).size, album: spec.album ?? "", cover: spec.artwork ?? null }));
	const short = shortfall(room, incoming, plan.removes.map((remove) => remove.track.size));
	if (short > 0) throw new Error(`What's picked doesn't fit on the iPod. Unpick at least ${formatBytes(short)} and sync again.`);

	// Playlist tracks copied in this sync are named by their place in `add`; one that failed is left out.
	const added = new Map(specs.map((spec, index) => [spec.key, index]));
	const playlists = plan.playlists.map((playlist) => ({
		name: playlist.name,
		tracks: playlist.members.flatMap((member) => member.dbid ?? added.get(member.key) ?? []),
	}));

	ctx.onProgress({ phase: "copying", done: 0, total: specs.length + plan.removes.length + plan.updates.length, current: null, message: null });
	const result = await ctx.helper.apply(
		ctx.mountpoint,
		{
			add: specs.map(({ key: _key, agreed: _agreed, ...spec }) => spec),
			remove: plan.removes.map((remove) => remove.dbid),
			update: plan.updates.map((update) => ({ dbid: update.dbid, played: update.played, bookmarkMs: update.bookmarkMs })),
			playlists,
			removePlaylists: plan.removePlaylists,
			reserveBytes: saveBytes(room, incoming),
		},
		ctx.planPath,
		(progress) => ctx.onProgress({ phase: progress.stage, done: progress.done, total: progress.total, current: progress.title, message: null }),
	);

	const now = Date.now();
	const listening = (ctx.record.listening ??= {});
	for (const added of result.added) {
		const spec = specs[added.index];
		ctx.record.items[added.dbid] = { key: spec.key, title: spec.title, addedAt: now };
		if (spec.agreed) listening[added.dbid] = spec.agreed;
	}
	for (const dbid of result.removed) {
		delete ctx.record.items[dbid];
		delete listening[dbid];
	}
	const updated = new Set(result.updated);
	for (const update of plan.updates) if (updated.has(update.dbid)) listening[update.dbid] = update.agreed;
	const managedPlaylists = (ctx.record.playlists ??= {});
	for (const name of result.removedPlaylists ?? []) delete managedPlaylists[name];
	for (const name of result.playlists ?? []) {
		const playlist = plan.playlists.find((p) => p.name === name);
		if (playlist) managedPlaylists[name] = playlist.key;
	}
	writeDeviceRecord(ctx.mountpoint, ctx.record);
	// Like the database, the record has to be on the iPod, not just in the computer's memory, before the sync is done.
	await ctx.helper.flush(ctx.mountpoint);

	for (const failure of result.failed) {
		const name = failure.index !== undefined ? specs[failure.index]?.title : failure.dbid;
		failures.push(`${name ?? "A track"}: ${failure.error}`);
	}

	const kinds = { music: 0, audiobook: 0, podcast: 0 };
	for (const added of result.added) kinds[specs[added.index].kind]++;
	const summary: string[] = [];
	const addedParts = [
		kinds.music && plural(kinds.music, "track", "tracks"),
		kinds.audiobook && plural(kinds.audiobook, "audiobook", "audiobooks"),
		kinds.podcast && plural(kinds.podcast, "episode", "episodes"),
	].filter(Boolean);
	if (addedParts.length) summary.push(`Added ${addedParts.join(", ")}.`);
	else if (!result.full) summary.push("Nothing new to add.");
	if (result.removed.length) summary.push(`Removed ${plural(result.removed.length, "track", "tracks")}.`);
	const moved = plan.updates.filter((update) => update.kind === "audiobook" && updated.has(update.dbid)).length;
	const marked = updated.size - moved;
	if (marked) summary.push(`Updated ${plural(marked, "episode", "episodes")}.`);
	if (moved) summary.push(`Moved your place in ${plural(moved, "book", "books")} to where the server has you.`);
	const set = new Set(result.playlists ?? []);
	const made = plan.playlists.filter((playlist) => playlist.isNew && set.has(playlist.name)).length;
	const changed = set.size - made;
	const removedPlaylists = result.removedPlaylists?.length ?? 0;
	if (made) summary.push(`Made ${plural(made, "playlist", "playlists")}.`);
	if (changed) summary.push(`Updated ${plural(changed, "playlist", "playlists")}.`);
	if (removedPlaylists) summary.push(`Removed ${plural(removedPlaylists, "playlist", "playlists")}.`);
	if (result.full) {
		// What the iPod had no room for is neither added nor failed.
		const left = specs.length - result.added.length - result.failed.filter((failure) => failure.index !== undefined).length;
		summary.push(`The iPod ran out of room, so ${plural(left, "item wasn't", "items weren't")} copied.`);
	}
	if (failures.length) summary.push(`${plural(failures.length, "item", "items")} failed: ${failures.slice(0, 3).join("; ")}${failures.length > 3 ? "…" : ""}`);
	return { summary, failed: failures.length };
}
