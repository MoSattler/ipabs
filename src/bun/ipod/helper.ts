/**
 * Runs native/ipod-helper, the program that reads and writes the iPod's
 * database through libgpod. Its commands and output are described in
 * native/ipod-helper/main.c.
 */

export type HelperInfo = {
	modelNumber: string | null;
	modelName: string | null;
	generation: string | null;
	capacityGB: number | null;
	signing: string | null;
	sysinfoModel: string | null;
	hasFirewireId: boolean;
	supportsArtwork: boolean;
	supportsPodcasts: boolean;
	supportsVideo: boolean;
	writeBlocker: string | null;
	/** What one cover takes on this model; 0 without cover art. */
	coverBytes: number;
	/** Whether an album's tracks share one cover, or each keeps a copy. */
	sharedCovers: boolean;
	/** The database files, which a save writes anew beside the old ones. */
	databaseBytes: number;
	totalBytes?: number;
	freeBytes?: number;
	/** The disk's block size: every file takes whole blocks. */
	blockBytes?: number;
};

export type HelperTrack = {
	dbid: string;
	title: string | null;
	artist: string | null;
	album: string | null;
	albumArtist: string | null;
	genre: string | null;
	composer: string | null;
	trackNumber: number;
	discNumber: number;
	year: number;
	durationMs: number;
	size: number;
	bitrate: number;
	sampleRate: number;
	filetype: string | null;
	kind: "music" | "audiobook" | "podcast" | "video";
	mediaType: number;
	playCount: number;
	rating: number;
	lastPlayed: number;
	added: number;
	bookmarkMs: number;
	rememberPosition: boolean;
	skipShuffle: boolean;
	/** 2 means an unplayed podcast episode, 1 a played one. */
	markUnplayed: number;
	compilation: boolean;
	hasArtwork: boolean;
	podcastUrl: string | null;
	podcastRss: string | null;
	path: string | null;
	chapters: { startMs: number; title: string | null }[];
};

export type HelperPlaylist = {
	name: string | null;
	master: boolean;
	podcasts: boolean;
	smart: boolean;
	tracks: string[];
};

export type HelperList = { tracks: HelperTrack[]; playlists: HelperPlaylist[] };

/** A track to put on the iPod. `file` is ready to copy as it is. */
export type AddSpec = {
	file: string;
	kind: "music" | "audiobook" | "podcast";
	title: string;
	artist?: string;
	album?: string;
	albumArtist?: string;
	genre?: string;
	composer?: string;
	comment?: string;
	description?: string;
	filetype: string;
	trackNumber?: number;
	trackCount?: number;
	discNumber?: number;
	discCount?: number;
	year?: number;
	durationMs: number;
	bitrate: number;
	sampleRate: number;
	compilation?: boolean;
	artwork?: string;
	chapters?: { startMs: number; title: string }[];
	podcastUrl?: string;
	podcastRss?: string;
	category?: string;
	releasedAt?: number;
	played?: boolean;
	bookmarkMs?: number;
	playlists?: string[];
};

export type UpdateSpec = { dbid: string; bookmarkMs?: number; played?: boolean };

/**
 * A playlist the app keeps, set to exactly these tracks in this order: a dbid
 * for a track already on the iPod, or an index into `add` for one copied now.
 */
export type PlaylistSpec = { name: string; tracks: (string | number)[] };

export type ApplyPlan = {
	add: AddSpec[];
	remove: string[];
	update: UpdateSpec[];
	playlists?: PlaylistSpec[];
	/** Names of playlists the app made that it doesn't keep any more. */
	removePlaylists?: string[];
	/** Room to keep free for saving the database: copying stops before it would take it. */
	reserveBytes?: number;
};

export type ApplyResult = {
	added: { index: number; dbid: string; path: string | null }[];
	removed: string[];
	updated: string[];
	failed: { index?: number; dbid?: string; error: string }[];
	/** The playlists that were set, and those removed, by name. */
	playlists?: string[];
	removedPlaylists?: string[];
	/** The iPod ran out of room: what's in `added` is on it, and the rest isn't. */
	full?: boolean;
	error?: string;
};

/** `writing`: every file is copied; the database is being written, and the iPod is catching up. */
export type ApplyProgress = { stage: "copying" | "writing"; done: number; total: number; title: string | null };

export class IpodHelper {
	constructor(private readonly path: string) {}

	info(mountpoint: string) {
		return this.call<HelperInfo>(["info", mountpoint]);
	}

	list(mountpoint: string) {
		return this.call<HelperList>(["list", mountpoint]);
	}

	/** Waits until everything written to the iPod is on it, not just in the computer's memory. */
	async flush(mountpoint: string) {
		await this.call<{ ok: true }>(["flush", mountpoint]);
	}

	/**
	 * Applies a plan in one database write, and returns once it's all on the
	 * iPod. Failures of single tracks come back in `failed`; a failure to save
	 * the database, or to get it onto the iPod, throws.
	 */
	async apply(
		mountpoint: string,
		plan: ApplyPlan,
		planPath: string,
		onProgress: (progress: ApplyProgress) => void,
	): Promise<ApplyResult> {
		await Bun.write(planPath, JSON.stringify(plan));
		const proc = Bun.spawn([this.path, "apply", mountpoint, planPath], { stdout: "pipe", stderr: "pipe" });
		const readProgress = (async () => {
			const decoder = new TextDecoder();
			const reader = proc.stderr.getReader();
			let buffer = "";
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				buffer += decoder.decode(value, { stream: true });
				let newline = buffer.indexOf("\n");
				while (newline >= 0) {
					const line = buffer.slice(0, newline).trim();
					buffer = buffer.slice(newline + 1);
					if (line.startsWith("{")) {
						try {
							onProgress(JSON.parse(line) as ApplyProgress);
						} catch {
							// Not a progress line; libgpod may print warnings.
						}
					}
					newline = buffer.indexOf("\n");
				}
			}
		})();
		const [stdout] = await Promise.all([new Response(proc.stdout).text(), readProgress, proc.exited]);
		const result = parse<ApplyResult & { error?: string }>(stdout);
		if (result.error) throw new Error(result.error);
		return result;
	}

	private async call<T>(args: string[]): Promise<T> {
		const proc = Bun.spawn([this.path, ...args], { stdout: "pipe", stderr: "pipe" });
		const [stdout] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
		const result = parse<T & { error?: string }>(stdout);
		if (result.error) throw new Error(result.error);
		return result;
	}
}

function parse<T>(stdout: string): T {
	try {
		return JSON.parse(stdout) as T;
	} catch {
		throw new Error(`The iPod helper answered with something unreadable: ${stdout.slice(0, 200)}`);
	}
}
