import { renameSync, rmSync } from "node:fs";

export const USER_AGENT = "ipabs/0.1 (sync for classic iPods)";

/** How long a request may wait for an answer, or a download for its next bytes. */
export const REQUEST_TIMEOUT_MS = 30_000;
const STALL_TIMEOUT_MS = 60_000;

/** A server's answer that wasn't a success, with its status, so callers can tell an expired sign-in apart. */
export class HttpError extends Error {
	constructor(
		readonly status: number,
		message: string,
	) {
		super(message);
	}
}

/** What a download sends besides its address: a server's login in `headers`, or a form `body`, which makes it a POST. */
export type DownloadRequest = { headers?: Record<string, string>; body?: URLSearchParams };

/**
 * Downloads a file to a path, through a temp file so a broken download never
 * looks finished. The body is read chunk by chunk (`Bun.write(path, response)`
 * hangs on some redirected streams), and a download that gets no data for a
 * minute is given up.
 */
export async function download(url: string, path: string, request: DownloadRequest = {}): Promise<number> {
	const controller = new AbortController();
	let timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
	const waitForData = () => {
		clearTimeout(timer);
		timer = setTimeout(() => controller.abort(), STALL_TIMEOUT_MS);
	};
	// A temp file of its own, so two downloads of one file at once can't mix.
	const temp = `${path}.${crypto.randomUUID()}.part`;
	try {
		const response = await fetch(url, {
			method: request.body ? "POST" : "GET",
			headers: { "User-Agent": USER_AGENT, ...request.headers },
			body: request.body,
			signal: controller.signal,
		});
		if (!response.ok) throw new HttpError(response.status, `The download answered ${response.status}.`);
		if (!response.body) throw new Error("The download came back empty.");
		const sink = Bun.file(temp).writer();
		const reader = response.body.getReader();
		let bytes = 0;
		try {
			for (;;) {
				waitForData();
				const { done, value } = await reader.read();
				if (done) break;
				sink.write(value);
				bytes += value.length;
			}
		} finally {
			await sink.end();
		}
		renameSync(temp, path);
		return bytes;
	} catch (error) {
		rmSync(temp, { force: true });
		throw controller.signal.aborted ? new Error("The download stalled.") : error;
	} finally {
		clearTimeout(timer);
	}
}
