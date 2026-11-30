import { renameSync, rmSync } from "node:fs";
import { XMLParser } from "fast-xml-parser";
import type { SearchResult } from "../../shared/model";
import { shortHash } from "../ids";

export type FeedEpisode = {
	id: string;
	guid: string;
	title: string;
	publishedAt: number;
	durationMs: number;
	sizeBytes: number;
	url: string;
	mimeType: string;
	description: string;
};

export type Feed = {
	title: string;
	author: string;
	artworkUrl: string | null;
	episodes: FeedEpisode[];
};

/** How many of a show's newest episodes are kept. Older ones are rarely wanted on an iPod. */
const EPISODE_LIMIT = 100;

const USER_AGENT = "ipabs/0.1 (podcast sync for classic iPods)";

const parser = new XMLParser({
	ignoreAttributes: false,
	attributeNamePrefix: "@_",
	textNodeName: "#text",
	parseTagValue: false,
	isArray: (name) => name === "item",
});

function text(value: unknown): string {
	if (value == null) return "";
	if (typeof value === "string" || typeof value === "number") return String(value).trim();
	if (Array.isArray(value)) return text(value[0]);
	if (typeof value === "object" && "#text" in value) return text((value as Record<string, unknown>)["#text"]);
	return "";
}

/** "1:02:03", "62:03" or "3723" as milliseconds. */
export function parseDuration(value: string): number {
	if (!value) return 0;
	const parts = value.split(":").map(Number);
	if (parts.some(Number.isNaN)) return 0;
	return Math.round(parts.reduce((total, part) => total * 60 + part, 0) * 1000);
}

const isAudio = (mimeType: string, url: string) =>
	mimeType.startsWith("audio/") || /\.(mp3|m4a|aac|mp4)(\?|$)/i.test(url);

export function parseFeed(xml: string): Feed {
	const doc = parser.parse(xml);
	const channel = doc?.rss?.channel;
	if (!channel) throw new Error("This address isn't a podcast feed.");
	const image = channel["itunes:image"]?.["@_href"] ?? text(channel.image?.url);
	const items: Record<string, unknown>[] = channel.item ?? [];
	const episodes: FeedEpisode[] = [];
	for (const item of items) {
		const enclosure = item.enclosure as Record<string, string> | undefined;
		const url = enclosure?.["@_url"];
		const mimeType = enclosure?.["@_type"] ?? "";
		if (!url || !isAudio(mimeType, url)) continue;
		const guid = text(item.guid) || url;
		const published = Date.parse(text(item.pubDate));
		episodes.push({
			id: shortHash(guid),
			guid,
			title: text(item.title) || "Untitled episode",
			publishedAt: Number.isNaN(published) ? 0 : published,
			durationMs: parseDuration(text(item["itunes:duration"])),
			sizeBytes: Number(enclosure?.["@_length"]) || 0,
			url,
			mimeType,
			description: text(item["itunes:summary"]) || text(item.description),
		});
	}
	episodes.sort((a, b) => b.publishedAt - a.publishedAt);
	return {
		title: text(channel.title) || "Untitled show",
		author: text(channel["itunes:author"]) || text(channel.author) || "",
		artworkUrl: image || null,
		episodes: episodes.slice(0, EPISODE_LIMIT),
	};
}

export async function fetchFeed(feedUrl: string): Promise<Feed> {
	const response = await fetch(feedUrl, { headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
	if (!response.ok) throw new Error(`The feed answered ${response.status}.`);
	return parseFeed(await response.text());
}

/** Searches the Apple Podcasts directory, which needs no account or key. */
export async function searchPodcasts(term: string): Promise<SearchResult[]> {
	const url = new URL("https://itunes.apple.com/search");
	url.searchParams.set("media", "podcast");
	url.searchParams.set("entity", "podcast");
	url.searchParams.set("limit", "25");
	url.searchParams.set("term", term);
	const response = await fetch(url, { headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
	if (!response.ok) throw new Error(`The podcast directory answered ${response.status}.`);
	const data = (await response.json()) as {
		results: { collectionName?: string; artistName?: string; feedUrl?: string; artworkUrl600?: string; trackCount?: number }[];
	};
	return data.results
		.filter((result) => result.feedUrl)
		.map((result) => ({
			title: result.collectionName ?? "Untitled show",
			author: result.artistName ?? "",
			feedUrl: result.feedUrl!,
			artworkUrl: result.artworkUrl600 ?? null,
			episodes: result.trackCount ?? 0,
		}));
}

/** The feed addresses in an OPML file. */
export function parseOpml(xml: string): string[] {
	const urls: string[] = [];
	for (const match of xml.matchAll(/xmlUrl\s*=\s*"([^"]+)"/gi)) urls.push(match[1].replaceAll("&amp;", "&"));
	return [...new Set(urls)];
}

/** How long a request may wait for an answer, or a download for its next bytes. */
const REQUEST_TIMEOUT_MS = 30_000;
const STALL_TIMEOUT_MS = 60_000;

/**
 * Downloads a file to a path, through a temp file so a broken download never
 * looks finished. The body is read chunk by chunk (`Bun.write(path, response)`
 * hangs on some redirected streams), and a download that gets no data for a
 * minute is given up.
 */
export async function download(url: string, path: string): Promise<number> {
	const controller = new AbortController();
	let timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
	const waitForData = () => {
		clearTimeout(timer);
		timer = setTimeout(() => controller.abort(), STALL_TIMEOUT_MS);
	};
	const temp = `${path}.part`;
	try {
		const response = await fetch(url, { headers: { "User-Agent": USER_AGENT }, signal: controller.signal });
		if (!response.ok || !response.body) throw new Error(`The download answered ${response.status}.`);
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
