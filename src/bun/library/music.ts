import { statSync } from "node:fs";
import { basename, extname } from "node:path";
import { parseFile } from "music-metadata";
import { normalize, pathKey, shortHash } from "../ids";
import { readJson, writeJson } from "../json-file";
import { allAudioFiles } from "./files";

/** What a music file says about itself. */
export type AudioInfo = {
	codec: string;
	container: string;
	sampleRate: number;
	bitsPerSample: number | null;
	channels: number;
	/** kbit/s. */
	bitrate: number;
	durationMs: number;
	lossless: boolean;
};

export type LibraryTrack = AudioInfo & {
	key: string;
	path: string;
	size: number;
	mtimeMs: number;
	title: string;
	artist: string;
	album: string;
	albumArtist: string;
	albumId: string;
	genre: string | null;
	composer: string | null;
	trackNumber: number | null;
	trackCount: number | null;
	discNumber: number | null;
	discCount: number | null;
	year: number | null;
	compilation: boolean;
};

/** Reads a file's tags and audio format. */
export async function readAudio(path: string) {
	const meta = await parseFile(path, { skipCovers: true });
	const { format, common } = meta;
	const durationMs = Math.round((format.duration ?? 0) * 1000);
	const info: AudioInfo = {
		codec: (format.codec ?? "").toLowerCase(),
		container: (format.container ?? extname(path).slice(1)).toLowerCase(),
		sampleRate: format.sampleRate ?? 44100,
		bitsPerSample: format.bitsPerSample ?? null,
		channels: format.numberOfChannels ?? 2,
		bitrate: format.bitrate ? Math.round(format.bitrate / 1000) : 0,
		durationMs,
		lossless: format.lossless ?? false,
	};
	return { info, common };
}

async function readTrack(path: string, size: number, mtimeMs: number): Promise<LibraryTrack> {
	const { info, common } = await readAudio(path);
	const title = common.title?.trim() || basename(path, extname(path));
	const artist = common.artist?.trim() || "Unknown Artist";
	const compilation = common.compilation ?? false;
	const albumArtist = common.albumArtist?.trim() || (compilation ? "Various Artists" : artist);
	const album = common.album?.trim() || "Unknown Album";
	return {
		...info,
		key: `track:${shortHash(pathKey(path))}`,
		path,
		size,
		mtimeMs,
		title,
		artist,
		album,
		albumArtist,
		albumId: albumId(albumArtist, album),
		genre: common.genres?.[0] ?? null,
		composer: common.composers?.[0] ?? null,
		trackNumber: common.trackNumber ?? null,
		trackCount: common.trackTotal ?? null,
		discNumber: common.discNumber ?? null,
		discCount: common.discTotal ?? null,
		year: common.year ?? null,
		compilation,
	};
}

export const albumId = (albumArtist: string, album: string) =>
	`album:${shortHash(`${normalize(albumArtist)}\u0000${normalize(album)}`)}`;

/**
 * The tracks in the music folders. Tags are read once per file and kept in a
 * cache, keyed by path, size and modification time.
 */
export class MusicLibrary {
	private tracks = new Map<string, LibraryTrack>();

	constructor(private readonly cachePath: string) {
		for (const track of readJson<LibraryTrack[]>(cachePath, [])) this.tracks.set(pathKey(track.path), track);
	}

	all(): LibraryTrack[] {
		return [...this.tracks.values()];
	}

	byKey(key: string): LibraryTrack | undefined {
		for (const track of this.tracks.values()) if (track.key === key) return track;
		return undefined;
	}

	async scan(folders: string[]): Promise<{ tracks: LibraryTrack[]; unreadable: number }> {
		const next = new Map<string, LibraryTrack>();
		let unreadable = 0;
		for (const folder of folders) {
			for (const path of allAudioFiles(folder)) {
				const key = pathKey(path);
				try {
					const stat = statSync(path);
					const cached = this.tracks.get(key);
					next.set(
						key,
						cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs
							? cached
							: await readTrack(path, stat.size, stat.mtimeMs),
					);
				} catch {
					unreadable++;
				}
			}
		}
		this.tracks = next;
		writeJson(this.cachePath, this.all());
		return { tracks: this.all(), unreadable };
	}
}
