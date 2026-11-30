/**
 * The parts of the Subsonic API (as Navidrome serves it) the plugin uses.
 * Requests sign in with an API key (OpenSubsonic's apiKeyAuthentication,
 * Navidrome 0.65 and later), so the user's password is never needed. Each
 * request is a form post, which keeps the key out of addresses and server
 * logs. Durations are in seconds.
 */
import { download, REQUEST_TIMEOUT_MS, USER_AGENT } from "../../download";
import { serverAddress } from "../address";

export type SubsonicSong = {
	id: string;
	title?: string;
	album?: string;
	albumId?: string;
	artist?: string;
	/** OpenSubsonic: the album artist as one line, or the album artists. */
	displayAlbumArtist?: string;
	albumArtists?: { name: string }[];
	displayComposer?: string;
	track?: number;
	discNumber?: number;
	year?: number;
	genre?: string;
	coverArt?: string;
	size?: number;
	suffix?: string;
	duration?: number;
	/** kbit/s. */
	bitRate?: number;
	samplingRate?: number;
	bitDepth?: number;
	channelCount?: number;
	created?: string;
	isVideo?: boolean;
};

export type SubsonicPlaylist = { id: string; name: string; songCount?: number };

type Answer = { status: "ok" | "failed"; error?: { code?: number; message?: string } };

const API_VERSION = "1.16.1";
const PAGE_SIZE = 500;

/** Subsonic's error codes the plugin tells apart. */
const MISSING_PARAMETER = 10;
const AUTH_NOT_SUPPORTED = 42;
const INVALID_API_KEY = 44;

export class SubsonicClient {
	readonly address: string;

	constructor(
		url: string,
		private readonly apiKey: string,
	) {
		this.address = serverAddress(url);
	}

	get host(): string {
		return new URL(this.address).host;
	}

	/** A method's form, signed in with the key. */
	private form(query: Record<string, string | number> = {}): URLSearchParams {
		const form = new URLSearchParams({ apiKey: this.apiKey, v: API_VERSION, c: "ipabs", f: "json" });
		for (const [key, value] of Object.entries(query)) form.set(key, String(value));
		return form;
	}

	private async call<T>(method: string, query: Record<string, string | number> = {}): Promise<T> {
		let response: Response;
		try {
			response = await fetch(`${this.address}/rest/${method}`, {
				method: "POST",
				headers: { "User-Agent": USER_AGENT },
				body: this.form(query),
				signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
			});
		} catch (error) {
			throw new Error(`Couldn't reach ${this.host}: ${(error as Error).message}`);
		}
		if (!response.ok) throw new Error(`${this.host} answered ${response.status}.`);
		let answer: (Answer & T) | undefined;
		try {
			answer = ((await response.json()) as { "subsonic-response"?: Answer & T })["subsonic-response"];
		} catch {
			answer = undefined;
		}
		if (!answer) throw new Error(`${this.host} didn't answer like a Navidrome server.`);
		if (answer.status !== "ok") {
			const code = answer.error?.code;
			if (code === INVALID_API_KEY) throw new Error("Navidrome didn't accept that API key. It may have been revoked.");
			// A server from before API keys asks for a username instead.
			if (code === AUTH_NOT_SUPPORTED || code === MISSING_PARAMETER) throw new Error("This Navidrome doesn't take API keys yet. Update it to 0.65 or later.");
			throw new Error(answer.error?.message ? `Navidrome said: ${answer.error.message}` : "Navidrome refused.");
		}
		return answer;
	}

	/** Who the key belongs to. */
	async username(): Promise<string> {
		const { tokenInfo } = await this.call<{ tokenInfo?: { username?: string } }>("tokenInfo");
		if (!tokenInfo?.username) throw new Error(`${this.host} didn't answer like a Navidrome server.`);
		return tokenInfo.username;
	}

	/**
	 * Every song, a page at a time. An empty search lists everything (servers
	 * must allow it, for offline sync); one that finds nothing is asked album
	 * by album instead.
	 */
	async songs(): Promise<SubsonicSong[]> {
		const songs: SubsonicSong[] = [];
		for (let offset = 0; ; offset += PAGE_SIZE) {
			const { searchResult3 } = await this.call<{ searchResult3?: { song?: SubsonicSong[] } }>("search3", {
				query: "",
				songCount: PAGE_SIZE,
				songOffset: offset,
				albumCount: 0,
				artistCount: 0,
			});
			const page = searchResult3?.song ?? [];
			songs.push(...page);
			if (page.length < PAGE_SIZE) break;
		}
		return songs.length ? songs : this.songsByAlbum();
	}

	private async songsByAlbum(): Promise<SubsonicSong[]> {
		const albums: { id: string }[] = [];
		for (let offset = 0; ; offset += PAGE_SIZE) {
			const { albumList2 } = await this.call<{ albumList2?: { album?: { id: string }[] } }>("getAlbumList2", {
				type: "alphabeticalByName",
				size: PAGE_SIZE,
				offset,
			});
			const page = albumList2?.album ?? [];
			albums.push(...page);
			if (page.length < PAGE_SIZE) break;
		}
		const songs: SubsonicSong[] = [];
		for (const { id } of albums) {
			const { album } = await this.call<{ album?: { song?: SubsonicSong[] } }>("getAlbum", { id });
			songs.push(...(album?.song ?? []));
		}
		return songs;
	}

	async playlists(): Promise<SubsonicPlaylist[]> {
		return (await this.call<{ playlists?: { playlist?: SubsonicPlaylist[] } }>("getPlaylists")).playlists?.playlist ?? [];
	}

	async playlist(id: string): Promise<SubsonicSong[]> {
		return (await this.call<{ playlist?: { entry?: SubsonicSong[] } }>("getPlaylist", { id })).playlist?.entry ?? [];
	}

	async starred(): Promise<SubsonicSong[]> {
		return (await this.call<{ starred2?: { song?: SubsonicSong[] } }>("getStarred2")).starred2?.song ?? [];
	}

	/** The song's original file, as it is on the server, whatever the key's player transcodes to. */
	download(id: string, path: string) {
		return download(`${this.address}/rest/download`, path, { body: this.form({ id, format: "raw" }) });
	}

	cover(id: string, path: string) {
		return download(`${this.address}/rest/getCoverArt`, path, { body: this.form({ id, size: 600 }) });
	}

	/** Records a play that ended at `time` (ms since 1970). */
	async scrobble(id: string, time: number) {
		await this.call("scrobble", { id, time: Math.round(time), submission: "true" });
	}
}
