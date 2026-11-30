/**
 * Navidrome: music from the user's server, through the Subsonic API. Albums
 * are picked like local ones; playlists and starred tracks can go on the iPod
 * as playlists; plays on the iPod are sent back as scrobbles.
 */
import { closeSync, existsSync, mkdirSync, openSync, readSync, rmSync } from "node:fs";
import { join } from "node:path";
import { shortHash } from "../../ids";
import { readJson, writeJson } from "../../json-file";
import type { LibraryTrack } from "../../library/music";
import type { Library, LibraryPlaylist } from "../../sync/planner";
import type { CoverItem, PluginContext, PluginDefinition, Source, SourceItem } from "../source";
import { SubsonicClient, type SubsonicSong } from "./client";

export const NAVIDROME = "navidrome";

const LOSSLESS = new Set(["flac", "alac", "wav", "aif", "aiff", "ape", "wv"]);

const trackKey = (songId: string) => `track:navidrome:${songId}`;

/**
 * A song as a library track. The API doesn't name codecs, so they come from
 * the file type: an .m4a with a bit depth is Apple Lossless, without one AAC.
 */
export function toTrack(song: SubsonicSong): LibraryTrack {
	const suffix = (song.suffix ?? "").toLowerCase();
	const lossless = LOSSLESS.has(suffix) || (suffix === "m4a" && (song.bitDepth ?? 0) > 0);
	const codec = ["m4a", "mp4", "aac"].includes(suffix) ? (lossless ? "alac" : "aac") : ["wav", "aif", "aiff"].includes(suffix) ? "pcm" : suffix;
	const artist = song.artist?.trim() || "Unknown Artist";
	const albumArtist = song.displayAlbumArtist?.trim() || song.albumArtists?.map((a) => a.name).join(", ") || artist;
	const album = song.album?.trim() || "Unknown Album";
	return {
		codec,
		container: suffix === "aif" ? "aiff" : suffix,
		sampleRate: song.samplingRate || 44100,
		bitsPerSample: song.bitDepth || null,
		channels: song.channelCount || 2,
		bitrate: song.bitRate ?? 0,
		durationMs: Math.round((song.duration ?? 0) * 1000),
		lossless,
		key: trackKey(song.id),
		source: NAVIDROME,
		path: song.id,
		size: song.size ?? 0,
		mtimeMs: (song.created && Date.parse(song.created)) || 0,
		title: song.title?.trim() || "Untitled",
		artist,
		album,
		albumArtist,
		albumId: `album:navidrome:${song.albumId ?? shortHash(`${albumArtist}\u0000${album}`)}`,
		genre: song.genre ?? null,
		composer: song.displayComposer?.trim() || null,
		trackNumber: song.track ?? null,
		trackCount: null,
		discNumber: song.discNumber ?? null,
		discCount: null,
		year: song.year ?? null,
		compilation: false,
	};
}

/** What the plugin listed last time: songs, playlists, and each song's cover id. */
type Listing = { tracks: LibraryTrack[]; playlists: LibraryPlaylist[]; covers: Record<string, string> };

/** A server error answers a download with a short JSON or XML document instead of the file. */
function looksLikeError(path: string): boolean {
	const head = Buffer.alloc(32);
	const file = openSync(path, "r");
	try {
		const read = readSync(file, head, 0, head.length, 0);
		const text = head.subarray(0, read).toString("utf8").trimStart();
		return text.startsWith('{"subsonic-response"') || text.startsWith("<?xml") || text.startsWith("<subsonic-response");
	} finally {
		closeSync(file);
	}
}

class NavidromeSource implements Source {
	readonly id = NAVIDROME;
	private listing: Listing;
	private readonly listingPath: string;

	constructor(
		private readonly client: SubsonicClient,
		private readonly context: PluginContext,
	) {
		// What it listed last time, until the server answers.
		this.listingPath = join(context.cacheDir, "listing.json");
		this.listing = readJson<Listing>(this.listingPath, { tracks: [], playlists: [], covers: {} });
	}

	catalog(): Library {
		return { tracks: this.listing.tracks, books: [], shows: [], playlists: this.listing.playlists };
	}

	async refresh() {
		const songs = (await this.client.songs()).filter((song) => !song.isVideo);
		const known = new Set(songs.map((song) => song.id));
		const keys = (entries: SubsonicSong[]) => entries.filter((song) => known.has(song.id)).map((song) => trackKey(song.id));

		const playlists: LibraryPlaylist[] = [];
		const starred = keys(await this.client.starred());
		if (starred.length) playlists.push({ id: "navidrome-starred", key: "playlist:navidrome:starred", source: NAVIDROME, name: "Starred", trackKeys: starred });
		for (const playlist of await this.client.playlists()) {
			playlists.push({
				id: `navidrome-${playlist.id}`,
				key: `playlist:navidrome:${playlist.id}`,
				source: NAVIDROME,
				name: playlist.name,
				trackKeys: keys(await this.client.playlist(playlist.id)),
			});
		}

		const covers: Record<string, string> = {};
		for (const song of songs) if (song.coverArt) covers[song.id] = song.coverArt;
		this.listing = { tracks: songs.map(toTrack), playlists, covers };
		writeJson(this.listingPath, this.listing);
	}

	/** Downloads a song's original file once, into the plugin's cache. */
	async files(item: SourceItem): Promise<string[]> {
		if (item.kind !== "music") throw new Error("Navidrome brings music.");
		const { track } = item;
		const dir = join(this.context.cacheDir, "songs");
		mkdirSync(dir, { recursive: true });
		const path = join(dir, `${shortHash(track.path)}.${track.container || "audio"}`);
		if (!existsSync(path)) {
			await this.client.download(track.path, path);
			if (looksLikeError(path)) {
				rmSync(path, { force: true });
				throw new Error("Navidrome didn't hand over the file.");
			}
		}
		return [path];
	}

	async artwork(item: CoverItem, artDir: string): Promise<string | null> {
		if (item.kind !== "music") return null;
		const { track } = item;
		const path = join(artDir, `navidrome-${track.albumId.replaceAll(":", "-")}.jpg`);
		if (existsSync(path)) return path;
		mkdirSync(artDir, { recursive: true });
		try {
			await this.client.cover(this.listing.covers[track.path] ?? track.path, path);
			if (!looksLikeError(path)) return path;
		} catch {
			// No cover: the track goes without.
		}
		rmSync(path, { force: true });
		return null;
	}

	/** Sends new plays as scrobbles, spaced out by the track's length so each counts. */
	async savePlays(track: LibraryTrack, plays: { count: number; lastPlayedAt: number }) {
		for (let index = 0; index < plays.count; index++) {
			await this.client.scrobble(track.path, plays.lastPlayedAt - index * Math.max(track.durationMs, 1000));
		}
	}
}

export const navidrome: PluginDefinition = {
	id: NAVIDROME,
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
	async signIn(settings) {
		const client = new SubsonicClient(settings.url, settings.apiKey);
		return { account: `${await client.username()} on ${client.host}`, credentials: { apiKey: settings.apiKey } };
	},
	create(settings, credentials, context) {
		return new NavidromeSource(new SubsonicClient(settings.url, credentials.apiKey ?? ""), context);
	},
};
