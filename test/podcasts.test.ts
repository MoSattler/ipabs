import { describe, expect, test } from "bun:test";
import { parseDuration, parseFeed, parseOpml } from "../src/bun/podcasts/feeds";
import { type StoredShow, wantedEpisodeIds } from "../src/bun/podcasts/store";

const FEED = `<?xml version="1.0"?>
<rss xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd" version="2.0"><channel>
<title>A Show</title><itunes:author>Someone</itunes:author><itunes:image href="https://example.com/art.jpg"/>
<item><title>Old</title><guid>old</guid><pubDate>Mon, 01 Jan 2024 10:00:00 GMT</pubDate>
<enclosure url="https://example.com/old.mp3" length="1000" type="audio/mpeg"/><itunes:duration>45:30</itunes:duration></item>
<item><title>New &amp; Better</title><guid isPermaLink="false">new</guid><pubDate>Tue, 02 Jan 2024 10:00:00 GMT</pubDate>
<enclosure url="https://example.com/new.m4a" length="2000" type="audio/x-m4a"/><itunes:duration>3723</itunes:duration></item>
<item><title>Video</title><guid>video</guid><enclosure url="https://example.com/v.mp4v" type="video/mp4"/></item>
</channel></rss>`;

describe("feeds", () => {
	test("reads a show and its audio episodes, newest first", () => {
		const feed = parseFeed(FEED);
		expect(feed.title).toBe("A Show");
		expect(feed.author).toBe("Someone");
		expect(feed.artworkUrl).toBe("https://example.com/art.jpg");
		expect(feed.episodes.map((episode) => episode.title)).toEqual(["New & Better", "Old"]);
		expect(feed.episodes[0].durationMs).toBe(3_723_000);
		expect(feed.episodes[1].durationMs).toBe(2_730_000);
	});

	test("durations come in several shapes", () => {
		expect(parseDuration("1:02:03")).toBe(3_723_000);
		expect(parseDuration("62:03")).toBe(3_723_000);
		expect(parseDuration("")).toBe(0);
		expect(parseDuration("soon")).toBe(0);
	});

	test("OPML gives its feed addresses", () => {
		const opml = `<opml><body><outline text="A" xmlUrl="https://a.example/feed?x=1&amp;y=2"/><outline xmlUrl="https://b.example/rss"/></body></opml>`;
		expect(parseOpml(opml)).toEqual(["https://a.example/feed?x=1&y=2", "https://b.example/rss"]);
	});
});

describe("which episodes go on the iPod", () => {
	const show = (over: Partial<StoredShow>): StoredShow => ({
		id: "s",
		source: "feeds",
		feedUrl: "",
		title: "",
		author: "",
		artworkUrl: null,
		keep: "latest3",
		removePlayed: true,
		refreshedAt: 0,
		error: null,
		episodes: ["e1", "e2", "e3", "e4", "e5"].map((id) => ({
			id,
			guid: id,
			title: id,
			publishedAt: 0,
			durationMs: 0,
			sizeBytes: 0,
			url: id,
			mimeType: "audio/mpeg",
			description: "",
			picked: false,
			played: false,
			positionMs: 0,
		})),
		...over,
	});

	test("the newest unplayed ones, as many as the rule says", () => {
		const s = show({});
		s.episodes[0].played = true;
		expect([...wantedEpisodeIds(s)]).toEqual(["e2", "e3", "e4"]);
	});

	test("picked episodes too, unless they're played and the show removes played ones", () => {
		const s = show({ keep: "manual" });
		s.episodes[4].picked = true;
		s.episodes[3].picked = true;
		s.episodes[3].played = true;
		expect([...wantedEpisodeIds(s)]).toEqual(["e5"]);
		expect([...wantedEpisodeIds({ ...s, removePlayed: false })].sort()).toEqual(["e4", "e5"]);
	});
});
