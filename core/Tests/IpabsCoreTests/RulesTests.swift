import Foundation
@testable import IpabsCore
import Testing

private func track(_ id: String, source: SourceName = .musicFolders, title: String? = nil, durationMs: Int = 200_000) -> Track {
	Track(
		key: source == .navidrome ? "track:navidrome:\(id)" : "track:\(id)", source: source, path: "/music/\(id).mp3",
		size: 5_000_000, modified: 0, title: title ?? id, artist: "Artist", album: "Album", albumArtist: "Artist", albumID: "album:a",
		genre: nil, composer: nil, trackNumber: nil, trackCount: nil, discNumber: nil, discCount: nil, year: nil, compilation: false,
		audio: AudioInfo(codec: "mp3", container: "mp3", sampleRate: 44100, bitsPerSample: nil, channels: 2, bitrate: 256, durationMs: durationMs, lossless: false),
		coverID: nil
	)
}

private func book(_ id: String, spot: Spot?) -> Book {
	Book(
		id: "abs-\(id)", key: "book:abs:\(id)", source: .audiobookshelf, path: id, files: ["\(id).m4b"], title: "Book \(id)", author: "Author",
		durationMs: 36_000_000, sizeBytes: 300_000_000, chapters: [], fileTitles: [],
		audio: AudioInfo(codec: "aac", container: "m4a", sampleRate: 44100, bitsPerSample: nil, channels: 2, bitrate: 64, durationMs: 36_000_000, lossless: false),
		signature: "1", spot: spot
	)
}

private func onIpod(_ dbid: String, kind: Kind = .music, title: String? = nil, durationMs: Int = 200_000, playCount: Int = 0, bookmarkMs: Int = 0) -> IpodTrack {
	IpodTrack(
		dbid: dbid, title: title, artist: "Artist", album: "Album", kind: IpodTrack.Kind(rawValue: kind.rawValue)!, durationMs: durationMs, size: 5_000_000,
		playCount: playCount, lastPlayed: 0, bookmarkMs: bookmarkMs, markUnplayed: 0, podcastURL: nil, flags: KindFlags(kind)
	)
}

private func record(_ items: [String: String]) -> DeviceRecord {
	var record = DeviceRecord()
	for (dbid, key) in items { record.items[dbid] = DeviceRecord.Item(key: key, title: key, addedAt: 0) }
	return record
}

private func plan(_ library: Catalog, _ settings: Settings, ready: Set<SourceName>, tracks: [IpodTrack], record: DeviceRecord) -> Plan {
	let presence = Planner.locate(tracks: tracks, playlists: [], record: record, library: library)
	return Planner.plan(library: library, settings: settings, ready: ready, presence: presence, caps: Caps.forGeneration("Video (1st Generation)"))
}

private var musicFromFolders: Settings {
	var settings = Settings()
	settings.musicSource = .folder
	settings.musicFolders = ["/music"]
	return settings
}

@Test func sha1MatchesTheStandard() {
	#expect(SHA1.hex(Array("abc".utf8)) == "a9993e364706816aba3e25717850c26c9cd0d89d")
	#expect(SHA1.hex([]) == "da39a3ee5e6b4b0d3255bfef95601890afd80709")
}

@Test func formatsTheIpodCantPlayAreConverted() {
	let caps = Caps.forGeneration("Video (1st Generation)")
	func info(_ codec: String, _ container: String, rate: Int = 44100) -> AudioInfo {
		AudioInfo(codec: codec, container: container, sampleRate: rate, bitsPerSample: 16, channels: 2, bitrate: 0, durationMs: 1000, lossless: codec == "flac" || codec == "alac")
	}
	#expect(decide(info("mp3", "mp3"), caps: caps) == .copy)
	#expect(decide(info("alac", "m4a"), caps: caps) == .copy)
	guard case .convert(.alac, nil, false, _) = decide(info("flac", "flac"), caps: caps) else { Issue.record("FLAC should become Apple Lossless"); return }
	guard case .convert(.aac, nil, false, _) = decide(info("flac", "flac"), caps: caps, spoken: true) else { Issue.record("A spoken FLAC should become AAC"); return }
	guard case .convert(.alac, 48000, false, _) = decide(info("alac", "m4a", rate: 96000), caps: caps) else { Issue.record("96 kHz should be resampled"); return }
	guard case .skip = decide(info("aac", "m4p"), caps: caps) else { Issue.record("Copy-protected files can't go on"); return }
}

@Test func onlyIpabssOwnTracksComeOff() {
	let tracks = [onIpod("1", title: "Theirs"), onIpod("2", title: "a")]
	var settings = Settings()
	settings.musicSource = .off
	let plan = plan(Catalog(tracks: [track("a")]), settings, ready: [], tracks: tracks, record: record(["2": "track:a"]))
	// Music is off: ipabs's track comes off, the other app's stays.
	#expect(plan.removes.map(\.dbid) == ["2"])
}

@Test func kindsNeverSetUpLeaveTheirTracksAlone() {
	let plan = plan(Catalog(), Settings(), ready: [], tracks: [onIpod("1", kind: .audiobook)], record: record(["1": "book:abs:a"]))
	#expect(plan.removes.isEmpty)
}

@Test func whatAFolderDoesntListStays() {
	let plan = plan(Catalog(tracks: []), musicFromFolders, ready: [.musicFolders], tracks: [onIpod("1")], record: record(["1": "track:gone"]))
	#expect(plan.removes.isEmpty)
}

@Test func whatAServerDeletedComesOffOnceItAnswers() {
	var settings = Settings()
	settings.podcastSource = .audiobookshelf
	let tracks = [onIpod("1", kind: .podcast), onIpod("2", kind: .podcast)]
	let record = record(["1": "episode:abs-deleted", "2": "episode:abs-missing"])
	// The episode whose files the server can't find right now stays until they're back.
	let answered = plan(Catalog(missing: ["episode:abs-missing"]), settings, ready: [.audiobookshelf], tracks: tracks, record: record)
	#expect(answered.removes.map(\.dbid) == ["1"])
	let silent = plan(Catalog(), settings, ready: [], tracks: tracks, record: record)
	#expect(silent.removes.isEmpty)
}

@Test func switchingSourcesTakesTheOldOnesTracksOffOnceTheNewOneAnswers() {
	var settings = musicFromFolders
	settings.musicSource = .navidrome
	let tracks = [onIpod("1")]
	let held = plan(Catalog(), settings, ready: [], tracks: tracks, record: record(["1": "track:a"]))
	#expect(held.removes.isEmpty)
	let switched = plan(Catalog(), settings, ready: [.navidrome], tracks: tracks, record: record(["1": "track:a"]))
	#expect(switched.removes.map(\.dbid) == ["1"])
}

/// An episode ipabs copied without the podcast flag gets it, in place; one that's right, one
/// coming off and another app's track are left alone.
@Test func ipabsTracksGetTheirKindsFlags() {
	var unflagged = onIpod("1", kind: .podcast)
	unflagged.flags.flag4 = 0
	var theirs = onIpod("9", kind: .podcast)
	theirs.flags.flag4 = 0
	var leaving = onIpod("3")
	leaving.flags.flag4 = 1
	var settings = Settings()
	settings.podcastSource = .audiobookshelf
	settings.musicSource = .off
	let plan = plan(
		Catalog(), settings, ready: [], tracks: [unflagged, onIpod("2", kind: .podcast), leaving, theirs],
		record: record(["1": "episode:abs-1", "2": "episode:abs-2", "3": "track:a"])
	)
	#expect(plan.removes.map(\.dbid) == ["3"])
	#expect(plan.fixes.map(\.dbid) == ["1"])
	#expect(plan.fixes.first?.kind == .podcast)
	#expect(plan.count(.podcast) == 1)
	#expect(!plan.isEmpty)
}

@Test func tracksFromSourcesIpabsDoesntKnowStay() {
	let plan = plan(Catalog(), Settings(), ready: [], tracks: [onIpod("1", kind: .podcast)], record: record(["1": "episode:feed-123"]))
	#expect(plan.removes.isEmpty)
}

@Test func anotherAppsCopyIsntAddedAgain() {
	let theirs = onIpod("9", title: "Song", durationMs: 201_500)
	let plan = plan(Catalog(tracks: [track("a", title: "Song"), track("b", title: "Other")]), musicFromFolders, ready: [.musicFolders], tracks: [theirs], record: DeviceRecord())
	#expect(plan.adds.map(\.item.key) == ["track:b"])
}

@Test func finishedBooksComeOffAndUnstartedOnesWaitForInProgress() {
	var settings = Settings()
	settings.audiobookSource = .audiobookshelf
	let library = Catalog(books: [book("done", spot: Spot(positionMs: 0, finished: true)), book("new", spot: Spot(positionMs: 0, finished: false)), book("half", spot: Spot(positionMs: 60_000, finished: false))])
	let tracks = [onIpod("1", kind: .audiobook, title: "Book done")]
	let unfinished = plan(library, settings, ready: [.audiobookshelf], tracks: tracks, record: record(["1": "book:abs:done"]))
	#expect(unfinished.removes.map(\.dbid) == ["1"])
	#expect(Set(unfinished.adds.map(\.item.key)) == ["book:abs:new", "book:abs:half"])
	#expect(unfinished.adds.first { $0.item.key == "book:abs:half" }?.startAt?.positionMs == 60_000)

	settings.bookRule = .inProgress
	let inProgress = plan(library, settings, ready: [.audiobookshelf], tracks: tracks, record: record(["1": "book:abs:done"]))
	#expect(inProgress.adds.map(\.item.key) == ["book:abs:half"])
}

@Test func placesGoToWhicheverSideStayedPut() {
	let agreed = Spot(positionMs: 60_000, finished: false)
	let ahead = Spot(positionMs: 600_000, finished: false)
	#expect(Listening.reconcile(device: ahead, source: agreed, agreed: agreed).toSource == ahead)
	#expect(Listening.reconcile(device: agreed, source: ahead, agreed: agreed).toDevice == ahead)
	// Both moved, or they never agreed: the one further along wins.
	let behind = Spot(positionMs: 30_000, finished: false)
	#expect(Listening.reconcile(device: behind, source: ahead, agreed: agreed).toDevice == ahead)
	#expect(Listening.reconcile(device: ahead, source: behind, agreed: nil).toSource == ahead)
	#expect(Listening.reconcile(device: Spot(positionMs: 61_000, finished: false), source: agreed, agreed: nil) == (nil, nil))
	// A book played to the end has its place reset and its play count raised.
	#expect(Listening.onDevice(onIpod("1", kind: .audiobook, playCount: 1)).finished)
	#expect(!Listening.onDevice(onIpod("1", kind: .audiobook, playCount: 1, bookmarkMs: 5_000)).finished)
}

@Test func theIpodsPlaceInABookGoesToItsSource() {
	let library = Catalog(books: [book("a", spot: Spot(positionMs: 0, finished: false))])
	let presence = Planner.locate(tracks: [onIpod("1", kind: .audiobook, bookmarkMs: 900_000)], playlists: [], record: record(["1": "book:abs:a"]), library: library)
	let changes = Listening.changes(library, presence)
	#expect(changes.toSources.map(\.spot) == [Spot(positionMs: 900_000, finished: false)])
}

@Test func onlyNewPlaysAreSent() {
	let library = Catalog(tracks: [track("a", source: .navidrome)])
	var presence = Planner.locate(tracks: [onIpod("1", playCount: 4)], playlists: [], record: record(["1": "track:navidrome:a"]), library: library)
	// The first time, the count is only remembered: there's no telling when those plays were.
	let first = Plays.new(library, presence, sent: [:]) { _ in true }
	#expect(first.plays.isEmpty && first.counted == ["1": 4])
	presence.byKey["track:navidrome:a"]?.playCount = 6
	let later = Plays.new(library, presence, sent: ["1": 4]) { _ in true }
	#expect(later.plays.map(\.count) == [2])
}

@Test func theLogKeepsWhatHappenedAndRollsOver() throws {
	let folder = FileManager.default.temporaryDirectory.appendingPathComponent("ipabs-log-\(UUID().uuidString)")
	defer { try? FileManager.default.removeItem(at: folder) }
	let log = ActivityLog(folder: folder, limit: 200)
	for index in 1...20 { log.write("line \(index)") }
	let text = log.contents()
	// Each line is about 35 bytes, so the file rolled over more than once: the oldest are gone, the newest kept, in order.
	#expect(!text.contains("line 1\n"))
	#expect(text.contains("line 20\n"))
	let numbers = text.split(separator: "\n").compactMap { Int($0.split(separator: " ").last ?? "") }
	#expect(numbers == numbers.sorted())
	#expect(FileManager.default.fileExists(atPath: folder.appendingPathComponent("ipabs.log.1").path))
}

@Test func theSettingsSummaryNamesEachKindsSource() {
	var settings = Settings()
	settings.musicSource = .navidrome
	settings.musicRule = .playlists
	settings.musicPlaylists = ["a", "b"]
	settings.podcastSource = .off
	#expect(settings.summary == "music: navidrome, playlists (2); audiobooks: not set up; podcasts: off; sync when plugged in: on; sync changes every 30 minutes: off; eject when done: on")
}
