/**
 * Single sign-on in the system browser. The app opens the server's sign-in
 * page; once the user is in, the server sends the browser back to
 * `ipabs://oauth`, the system hands that link to the app (the "open-url"
 * event), and the sign-in that was waiting for it carries on.
 *
 * Electrobun registers the link with macOS only, so this is macOS only.
 */

/** Where servers send the browser back to. Their admins allow it once. */
export const REDIRECT_URI = "ipabs://oauth";

/** How long the user has to sign in, in the browser. */
const WAIT_MS = 5 * 60_000;

/** What a plugin's single sign-on uses: the browser, and where the server sends it back to. */
export type Browser = {
	redirectUri: string;
	/** Opens a page and waits until the server sends the browser back with this `state`. Resolves with that link's query. */
	open(url: string, state: string): Promise<URLSearchParams>;
};

/** One sign-in at a time, waiting for its link to come back. */
export class BrowserSignIn implements Browser {
	readonly redirectUri = REDIRECT_URI;
	private waiting: { state: string; done: (result: URLSearchParams | Error) => void } | null = null;

	constructor(
		private readonly openExternal: (url: string) => void,
		private readonly waitMs = WAIT_MS,
	) {}

	open(url: string, state: string): Promise<URLSearchParams> {
		this.cancel("Another sign-in started.");
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => this.cancel("Signing in took too long. Try again."), this.waitMs);
			this.waiting = {
				state,
				done: (result) => {
					clearTimeout(timer);
					if (result instanceof Error) reject(result);
					else resolve(result);
				},
			};
			this.openExternal(url);
		});
	}

	/** A link the system handed to the app. True when a sign-in was waiting for it. */
	receive(link: string): boolean {
		const url = URL.parse(link);
		const waiting = this.waiting;
		if (!url || `${url.protocol}//${url.host}` !== REDIRECT_URI || !waiting || url.searchParams.get("state") !== waiting.state) return false;
		this.waiting = null;
		waiting.done(url.searchParams);
		return true;
	}

	/** Gives up on the sign-in that's waiting, if any. */
	cancel(message = "Signing in was cancelled.") {
		const waiting = this.waiting;
		this.waiting = null;
		waiting?.done(new Error(message));
	}
}
