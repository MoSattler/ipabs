/**
 * The parts of Audiobookshelf's API the plugin uses. Durations and places are
 * in seconds, timestamps in milliseconds, as Audiobookshelf sends them.
 *
 * The app signs in like Audiobookshelf's own apps, with a username and
 * password or through single sign-on, for a session of its own. The session is
 * a short-lived access token and a refresh token that renews it; the server
 * swaps both on every renewal, and the new pair is kept (`onRenewed`). The
 * password itself isn't kept.
 */
import { download, HttpError, REQUEST_TIMEOUT_MS, USER_AGENT } from "../../download";
import { serverAddress } from "../address";
import type { Browser } from "../browser";

export type AbsAudioFile = {
	index: number;
	ino: string;
	metadata: { filename: string; ext: string; size: number };
	duration: number;
	/** Bits per second. */
	bitRate?: number;
	codec?: string;
	channels?: number;
	exclude?: boolean;
	metaTags?: { tagTitle?: string };
};

export type AbsChapter = { id: number; start: number; end: number; title: string };

/** A podcast episode the server has downloaded: only those are listed. */
export type AbsEpisode = {
	id: string;
	title?: string | null;
	/** HTML. */
	description?: string | null;
	publishedAt?: number | null;
	pubDate?: string | null;
	enclosure?: { url?: string; type?: string } | null;
	audioFile?: AbsAudioFile | null;
	duration?: number;
};

/** A book's or a podcast's media. A short listing leaves out the audio files, chapters and episodes. */
export type AbsMedia = {
	metadata: {
		title: string | null;
		/** Books. */
		authorName?: string | null;
		authors?: { name: string }[];
		/** Podcasts. */
		author?: string | null;
		feedUrl?: string | null;
		imageUrl?: string | null;
	};
	duration?: number;
	size?: number;
	audioFiles?: AbsAudioFile[];
	chapters?: AbsChapter[];
	episodes?: AbsEpisode[];
};

export type AbsItem = {
	id: string;
	mediaType: "book" | "podcast";
	updatedAt: number;
	isMissing?: boolean;
	isInvalid?: boolean;
	media: AbsMedia;
};

export type AbsLibrary = { id: string; name: string; mediaType: "book" | "podcast" };

export type AbsProgress = {
	libraryItemId: string;
	episodeId?: string | null;
	currentTime: number;
	duration: number;
	isFinished: boolean;
	lastUpdate: number;
};

/** A session: the access token every request carries, and the refresh token that renews it. */
export type AbsSession = { accessToken: string; refreshToken: string };

const PAGE_SIZE = 200;

/** Where the server answers sign-ins with the tokens themselves, as for its apps, rather than a browser cookie. */
const RETURN_TOKENS = { "x-return-tokens": "true" };

type SignInAnswer = { user?: { username?: string; accessToken?: string | null; refreshToken?: string | null } };

const hostOf = (address: string) => new URL(address).host;

/** A request to the server outside the session: signing in, renewing, signing out. */
async function send(url: string, init: { method: "GET" | "POST"; headers: Record<string, string>; body?: unknown; redirect?: RequestRedirect }): Promise<Response> {
	try {
		return await fetch(url, {
			method: init.method,
			headers: { "User-Agent": USER_AGENT, ...(init.body ? { "Content-Type": "application/json" } : {}), ...init.headers },
			body: init.body ? JSON.stringify(init.body) : undefined,
			redirect: init.redirect,
			signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
		});
	} catch (error) {
		throw new Error(`Couldn't reach ${hostOf(url)}: ${(error as Error).message}`);
	}
}

const post = (url: string, headers: Record<string, string>, body?: unknown) => send(url, { method: "POST", headers, body });

/** Random text for a PKCE verifier or a sign-in's state. */
const randomText = (bytes: number) => Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString("base64url");

/** The session in a sign-in or renewal answer. */
async function sessionFrom(response: Response, address: string): Promise<{ username: string; session: AbsSession }> {
	const { user } = ((await response.json().catch(() => null)) ?? {}) as SignInAnswer;
	if (!user?.accessToken || !user.refreshToken) throw new Error(`${hostOf(address)} didn't answer like an Audiobookshelf server (2.26 or later).`);
	return { username: user.username ?? "", session: { accessToken: user.accessToken, refreshToken: user.refreshToken } };
}

export class AbsClient {
	readonly address: string;
	/** The renewal under way, which requests that find their token expired wait for together. */
	private renewing: Promise<void> | null = null;

	constructor(
		url: string,
		private session: AbsSession,
		/** Keeps a renewed session, so the next start begins with it. */
		private readonly onRenewed: (session: AbsSession) => Promise<void> = async () => {},
	) {
		this.address = serverAddress(url);
	}

	/** Signs in with a username and password, for a session of the app's own. */
	static async signIn(url: string, username: string, password: string): Promise<{ username: string; session: AbsSession }> {
		const address = serverAddress(url);
		const response = await post(`${address}/login`, RETURN_TOKENS, { username, password });
		if (response.status === 401) throw new Error("Audiobookshelf didn't accept that username and password.");
		if (response.status === 429) throw new Error("Audiobookshelf turned away too many sign-ins. Try again in a few minutes.");
		if (!response.ok) throw new Error(`Audiobookshelf answered ${response.status}.`);
		return sessionFrom(response, address);
	}

	/**
	 * Signs in through the server's single sign-on (OpenID Connect) in the
	 * browser, as the Audiobookshelf apps do. The server starts the sign-in for
	 * the app, with a PKCE challenge and its own cookie; the browser comes back
	 * to the app with a code; the server swaps the code for a session.
	 */
	static async signInWithBrowser(url: string, browser: Browser): Promise<{ username: string; session: AbsSession }> {
		const address = serverAddress(url);
		const verifier = randomText(32);
		const state = randomText(16);
		const challenge = new Bun.CryptoHasher("sha256").update(verifier).digest("base64url");
		const query = new URLSearchParams({ response_type: "code", redirect_uri: browser.redirectUri, code_challenge: challenge, code_challenge_method: "S256", state });

		// The server answers with the sign-in page to open, and its cookie for the rest of the sign-in.
		const start = await send(`${address}/auth/openid?${query}`, { method: "GET", headers: {}, redirect: "manual" });
		const page = start.headers.get("location");
		if (start.status === 400 && /redirect_uri/i.test(await start.text())) {
			throw new Error(`This Audiobookshelf doesn't let ipabs sign in yet. Add ${browser.redirectUri} under Settings, Authentication, Allowed Mobile Redirect URIs.`);
		}
		if (start.status !== 302 || !page) throw new Error("This Audiobookshelf couldn't start single sign-on. Check that OpenID Connect is set up under Settings, Authentication.");
		const cookie = start.headers
			.getSetCookie()
			.map((line) => line.split(";")[0])
			.join("; ");

		const back = await browser.open(page, state);
		const code = back.get("code");
		if (!code) throw new Error("Audiobookshelf didn't finish the sign-in.");
		const done = await send(`${address}/auth/openid/callback?${new URLSearchParams({ state, code, code_verifier: verifier })}`, { method: "GET", headers: { Cookie: cookie } });
		if (done.status === 401) throw new Error("Your sign-in provider didn't let you in.");
		if (!done.ok) throw new Error(`Audiobookshelf couldn't finish the sign-in (${done.status}).`);
		return sessionFrom(done, address);
	}

	get host(): string {
		return hostOf(this.address);
	}

	/** Ends the session on the server. */
	async signOut() {
		await post(`${this.address}/logout`, { "x-refresh-token": this.session.refreshToken });
	}

	/**
	 * Runs a request with the session's access token. When the server says the
	 * token ran out, the session is renewed and the request runs once more.
	 */
	private async signedIn<T>(attempt: (auth: Record<string, string>) => Promise<T>): Promise<T> {
		const token = this.session.accessToken;
		try {
			return await attempt({ Authorization: `Bearer ${token}` });
		} catch (error) {
			if (!(error instanceof HttpError) || error.status !== 401) throw error;
			await this.renew(token);
			return attempt({ Authorization: `Bearer ${this.session.accessToken}` });
		}
	}

	/** Swaps the refresh token for a new session, once for all the requests whose token ran out. */
	private renew(expired: string): Promise<void> {
		if (this.session.accessToken !== expired) return Promise.resolve();
		this.renewing ??= (async () => {
			try {
				const response = await post(`${this.address}/auth/refresh`, { "x-refresh-token": this.session.refreshToken });
				if (response.status === 401) throw new Error("Audiobookshelf ended the app's session. Sign in again.");
				if (!response.ok) throw new Error(`Audiobookshelf answered ${response.status}.`);
				this.session = (await sessionFrom(response, this.address)).session;
				await this.onRenewed(this.session);
			} finally {
				this.renewing = null;
			}
		})();
		return this.renewing;
	}

	private request<T>(path: string, method = "GET", body?: unknown): Promise<T> {
		return this.signedIn(async (auth) => {
			let response: Response;
			try {
				response = await fetch(`${this.address}${path}`, {
					method,
					headers: { ...auth, "User-Agent": USER_AGENT, ...(body ? { "Content-Type": "application/json" } : {}) },
					body: body ? JSON.stringify(body) : undefined,
					signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
				});
			} catch (error) {
				throw new Error(`Couldn't reach ${this.host}: ${(error as Error).message}`);
			}
			if (response.status === 401) throw new HttpError(401, "Audiobookshelf didn't accept the app's session. Sign in again.");
			if (response.status === 403) throw new HttpError(403, "This Audiobookshelf account isn't allowed to do that.");
			if (!response.ok) throw new HttpError(response.status, `Audiobookshelf answered ${response.status}.`);
			const text = await response.text();
			// Changes are answered with a plain "OK".
			if (method !== "GET") return null as T;
			try {
				return JSON.parse(text) as T;
			} catch {
				throw new Error(`${this.host} didn't answer like an Audiobookshelf server.`);
			}
		});
	}

	/** Who the session belongs to, and where they are in everything they've played. */
	async me(): Promise<{ username: string; mediaProgress: AbsProgress[] }> {
		const me = await this.request<{ username?: string; mediaProgress?: AbsProgress[] } | null>("/api/me");
		if (!me?.username) throw new Error(`${this.host} didn't answer like an Audiobookshelf server.`);
		return { username: me.username, mediaProgress: me.mediaProgress ?? [] };
	}

	async libraries(): Promise<AbsLibrary[]> {
		return (await this.request<{ libraries: AbsLibrary[] }>("/api/libraries")).libraries ?? [];
	}

	/** Every item in a library, a page at a time. */
	async items(libraryId: string): Promise<AbsItem[]> {
		const items: AbsItem[] = [];
		for (let page = 0; ; page++) {
			const { results, total } = await this.request<{ results: AbsItem[]; total: number }>(
				`/api/libraries/${encodeURIComponent(libraryId)}/items?limit=${PAGE_SIZE}&page=${page}&minified=0`,
			);
			items.push(...results);
			if (results.length < PAGE_SIZE || items.length >= total) return items;
		}
	}

	/** One item in full: a book's audio files and chapters, or a podcast's episodes. */
	item(id: string): Promise<AbsItem> {
		return this.request<AbsItem>(`/api/items/${encodeURIComponent(id)}?expanded=1`);
	}

	downloadFile(itemId: string, ino: string, path: string) {
		const url = `${this.address}/api/items/${encodeURIComponent(itemId)}/file/${encodeURIComponent(ino)}/download`;
		return this.signedIn((headers) => download(url, path, { headers }));
	}

	downloadCover(itemId: string, path: string) {
		const url = `${this.address}/api/items/${encodeURIComponent(itemId)}/cover?width=600&format=jpeg`;
		return this.signedIn((headers) => download(url, path, { headers }));
	}

	/** Saves where the user is in a book (or, with an episode id, an episode). */
	async saveProgress(itemId: string, episodeId: string | null, place: { currentTime: number; duration: number; isFinished: boolean }) {
		const progress = place.isFinished ? 1 : place.duration > 0 ? Math.min(1, place.currentTime / place.duration) : 0;
		const path = `/api/me/progress/${encodeURIComponent(itemId)}${episodeId ? `/${encodeURIComponent(episodeId)}` : ""}`;
		await this.request(path, "PATCH", { ...place, progress });
	}
}
