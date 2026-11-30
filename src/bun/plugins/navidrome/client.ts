/**
 * The parts of the Subsonic API (as Navidrome serves it) the plugin uses.
 * Every request signs in with a fresh token, md5(password + salt), so the
 * password itself never travels. Durations are in seconds.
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

const md5 = (text: string) => new Bun.CryptoHasher("md5").update(text).digest("hex");
const salt = () => Buffer.from(crypto.getRandomValues(new Uint8Array(8))).toString("hex");

export class SubsonicClient {
	readonly address: string;

	constructor(
		url: string,
		private readonly username: string,
		private readonly password: string,
	) {
		this.address = serverAddress(url);
	}

	get host(): string {
		return new URL(this.address).host;
	}

	/** A method's address, signed in. */
	url(method: string, query: Record<string, string | number> = {}): string {
		const s = salt();
		const params = new URLSearchParams({ u: this.username, t: md5(this.password + s), s, v: API_VERSION, c: "ipabs", f: "json" });
		for (const [key, value] of Object.entries(query)) params.set(key, String(value));
		return `${this.address}/rest/${method}?${params}`;
	}

	private async call<T>(method: string, query: Record<string, string | number> = {}): Promise<T> {
		let response: Response;
		try {
			response = await fetch(this.url(method, query), { headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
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
			if (answer.error?.code === 40) throw new Error("Navidrome didn't accept that username and password.");
			throw new Error(answer.error?.message ? `Navidrome said: ${answer.error.message}` : "Navidrome refused.");
		}
		return answer;
	}

	ping() {
		return this.call<{ type?: string; serverVersion?: string }>("ping");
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

	/** The song's original file, as it is on the server. */
	download(id: string, path: string) {
		return download(this.url("download", { id }), path);
	}

	cover(id: string, path: string) {
		return download(this.url("getCoverArt", { id, size: 600 }), path);
	}

	/** Records a play that ended at `time` (ms since 1970). */
	async scrobble(id: string, time: number) {
		await this.call("scrobble", { id, time: Math.round(time), submission: "true" });
	}
}
