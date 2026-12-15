import Foundation
@testable import IpabsCore
import Testing

private final class MemorySecrets: SecretStore, @unchecked Sendable {
	private var values: [String: String] = [:]
	private let lock = NSLock()
	func get(_ account: String) -> String? { lock.withLock { values[account] } }
	func set(_ value: String, for account: String) throws { lock.withLock { values[account] = value } }
	func delete(_ account: String) { lock.withLock { values[account] = nil } }
}

/// The whole app, on a folder set up as an iPod Video: a new iPod is asked about, synced,
/// and emptied of ipabs's tracks when music is turned off.
@Test(.enabled(if: Shell.find("ffmpeg") != nil, "needs ffmpeg"))
@MainActor func syncsMusicFoldersToAStandInIpod() async throws {
	let root = FileManager.default.temporaryDirectory.appendingPathComponent("ipabs-test-\(UUID().uuidString)")
	defer { try? FileManager.default.removeItem(at: root) }
	let volumes = root.appendingPathComponent("Volumes")
	let pod = volumes.appendingPathComponent("TestPod").path
	try FileManager.default.createDirectory(atPath: pod, withIntermediateDirectories: true)
	try Ipod.initStandIn(at: pod)

	// An MP3, copied as it is, and a FLAC, which becomes Apple Lossless.
	let album = root.appendingPathComponent("Music/Artist/Album")
	try FileManager.default.createDirectory(at: album, withIntermediateDirectories: true)
	let ffmpeg = try #require(Shell.find("ffmpeg"))
	func make(_ title: String, _ file: String) async throws {
		_ = try await Shell.run(ffmpeg, [
			"-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
			"-metadata", "title=\(title)", "-metadata", "artist=Artist", "-metadata", "album=Album",
			album.appendingPathComponent(file).path,
		])
	}
	try await make("One", "01 One.mp3")
	try await make("Two", "02 Two.flac")

	let engine = Engine(
		paths: AppPaths(data: root.appendingPathComponent("data"), cache: root.appendingPathComponent("cache")),
		secrets: MemorySecrets(),
		volumes: [volumes.path],
		eject: { _ in }
	)
	await engine.update {
		$0.musicSource = .folder
		$0.musicFolders = [root.appendingPathComponent("Music").path]
		$0.ejectWhenDone = false
	}
	await engine.start()
	#expect(engine.ipod?.isNew == true)
	#expect(engine.changes[.music] == 2)

	await engine.setUpIpod(syncWhenPluggedIn: false)
	#expect(engine.failure == nil)
	#expect(engine.settings.lastSync?.added == 2)
	let synced = try Ipod.read(at: pod).tracks
	#expect(Set(synced.compactMap(\.title)) == ["One", "Two"])
	#expect(DeviceRecord.read(pod).items.count == 2)
	#expect(DeviceRecord.read(pod).autoSync == false)
	#expect(engine.changes[.music] == 0)
	// The conversion was only needed to copy it; the folder's own files stay.
	let converted = root.appendingPathComponent("cache/converted").path
	#expect(((try? FileManager.default.contentsOfDirectory(atPath: converted)) ?? []).filter { !$0.hasPrefix(".") }.isEmpty)
	#expect(FileManager.default.fileExists(atPath: album.appendingPathComponent("02 Two.flac").path))

	// A sync asks the sources again first: a song added since the iPod was read goes on too.
	try await make("Three", "03 Three.mp3")
	#expect(engine.changes[.music] == 0)
	await engine.sync()
	#expect(engine.failure == nil)
	#expect(Set(try Ipod.read(at: pod).tracks.compactMap(\.title)) == ["One", "Two", "Three"])

	// Plugged in again with a track's flags changed elsewhere: a sync gives it its kind's back.
	let away = root.appendingPathComponent("Away").path
	try FileManager.default.moveItem(atPath: pod, toPath: away)
	await engine.volumesChanged()
	let one = try #require(try Ipod.read(at: away).tracks.first { $0.title == "One" })
	do {
		let session = try IpodSession(at: away)
		_ = session.update(IpodUpdate(dbid: one.dbid, kind: .podcast))
		_ = try session.save()
	}
	try FileManager.default.moveItem(atPath: away, toPath: pod)
	await engine.volumesChanged()
	#expect(engine.changes[.music] == 1)
	await engine.sync()
	#expect(engine.failure == nil)
	#expect(try Ipod.read(at: pod).tracks.first { $0.dbid == one.dbid }?.flags == KindFlags(.music))

	await engine.update { $0.musicSource = .off }
	#expect(engine.changes[.music] == 3)
	await engine.sync()
	#expect(engine.failure == nil)
	#expect(try Ipod.read(at: pod).tracks.isEmpty)
	#expect(DeviceRecord.read(pod).items.isEmpty)
}

/// A two-second song with tags, for a music folder.
private func tone(_ title: String, to file: URL) async throws {
	let ffmpeg = try #require(Shell.find("ffmpeg"))
	_ = try await Shell.run(ffmpeg, [
		"-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
		"-metadata", "title=\(title)", "-metadata", "artist=Artist", "-metadata", "album=Album",
		file.path,
	])
}

/// With "Sync changes every 30 minutes" on, each check syncs what a source has new to a plugged-in
/// iPod. Off, or with "Sync when plugged in" off, a check leaves it for the next sync.
@Test(.enabled(if: Shell.find("ffmpeg") != nil, "needs ffmpeg"))
@MainActor func checksSyncWhatChangedWhileTheIpodIsPluggedIn() async throws {
	let root = FileManager.default.temporaryDirectory.appendingPathComponent("ipabs-test-\(UUID().uuidString)")
	defer { try? FileManager.default.removeItem(at: root) }
	let volumes = root.appendingPathComponent("Volumes")
	let pod = volumes.appendingPathComponent("TestPod").path
	try FileManager.default.createDirectory(atPath: pod, withIntermediateDirectories: true)
	try Ipod.initStandIn(at: pod)
	let album = root.appendingPathComponent("Music/Artist/Album")
	try FileManager.default.createDirectory(at: album, withIntermediateDirectories: true)
	try await tone("One", to: album.appendingPathComponent("1.mp3"))
	func onIpod() throws -> Set<String> { Set(try Ipod.read(at: pod).tracks.compactMap(\.title)) }

	let engine = Engine(
		paths: AppPaths(data: root.appendingPathComponent("data"), cache: root.appendingPathComponent("cache")),
		secrets: MemorySecrets(),
		volumes: [volumes.path],
		eject: { _ in }
	)
	await engine.update {
		$0.musicSource = .folder
		$0.musicFolders = [root.appendingPathComponent("Music").path]
		$0.ejectWhenDone = false
	}
	await engine.start()
	await engine.setUpIpod(syncWhenPluggedIn: true)
	#expect(try onIpod() == ["One"])

	// Off at first.
	try await tone("Two", to: album.appendingPathComponent("2.mp3"))
	await engine.checkForChanges()
	#expect(try onIpod() == ["One"])

	await engine.update { $0.syncEvery30Minutes = true }
	await engine.checkForChanges()
	#expect(engine.failure == nil)
	#expect(try onIpod() == ["One", "Two"])

	await engine.update { $0.syncWhenPluggedIn = false }
	try await tone("Three", to: album.appendingPathComponent("3.mp3"))
	await engine.checkForChanges()
	#expect(try onIpod() == ["One", "Two"])
}

/// The panel counts what a sync would change from the sources' last answer, which can be hours old
/// while the iPod stays plugged in. Opened once that answer is a few minutes old, it asks them again.
@Test(.enabled(if: Shell.find("ffmpeg") != nil, "needs ffmpeg"))
@MainActor func openingThePanelAsksTheSourcesAgainOnceTheirAnswerIsOld() async throws {
	let root = FileManager.default.temporaryDirectory.appendingPathComponent("ipabs-test-\(UUID().uuidString)")
	defer { try? FileManager.default.removeItem(at: root) }
	let volumes = root.appendingPathComponent("Volumes")
	let pod = volumes.appendingPathComponent("TestPod").path
	try FileManager.default.createDirectory(atPath: pod, withIntermediateDirectories: true)
	try Ipod.initStandIn(at: pod)
	let album = root.appendingPathComponent("Music/Artist/Album")
	try FileManager.default.createDirectory(at: album, withIntermediateDirectories: true)
	try await tone("One", to: album.appendingPathComponent("1.mp3"))

	let engine = Engine(
		paths: AppPaths(data: root.appendingPathComponent("data"), cache: root.appendingPathComponent("cache")),
		secrets: MemorySecrets(),
		volumes: [volumes.path],
		eject: { _ in }
	)
	await engine.update {
		$0.musicSource = .folder
		$0.musicFolders = [root.appendingPathComponent("Music").path]
		$0.ejectWhenDone = false
	}
	await engine.start()
	await engine.setUpIpod(syncWhenPluggedIn: false)
	#expect(engine.changes[.music] == 0)

	// The sync asked a moment ago: opened now, the panel shows that answer.
	try await tone("Two", to: album.appendingPathComponent("2.mp3"))
	await engine.askAgainIfStale()
	#expect(engine.changes[.music] == 0)

	// Opened later, it asks again, and shows the new song as a change to sync.
	await engine.askAgainIfStale(at: .now + Engine.freshFor + .seconds(1))
	#expect(engine.changes[.music] == 1)
	#expect(!engine.checking)

	// Not without an iPod.
	await engine.eject()
	try await tone("Three", to: album.appendingPathComponent("3.mp3"))
	await engine.askAgainIfStale(at: .now + Engine.freshFor * 2)
	#expect(engine.listings[.musicFolders]?.tracks.count == 2)
}

private func song(_ name: String, in folder: URL) throws -> IpodAddition {
	let file = folder.appendingPathComponent("\(name).mp3")
	try Data((0..<20_000).map { _ in UInt8.random(in: 0 ... 255) }).write(to: file)
	return IpodAddition(file: file.path, kind: .music, title: name, artist: "Artist", album: "Album", albumArtist: "Artist", filetype: "MPEG audio file", durationMs: 1000, bitrate: 128, sampleRate: 44100)
}

/// A long sync saves as it goes: what it saved stays on the iPod even when it's cut short.
@Test func whatASyncSavedStaysWhenItsCutShort() throws {
	let root = FileManager.default.temporaryDirectory.appendingPathComponent("ipabs-test-\(UUID().uuidString)")
	defer { try? FileManager.default.removeItem(at: root) }
	let pod = root.appendingPathComponent("pod").path
	try FileManager.default.createDirectory(atPath: pod, withIntermediateDirectories: true)
	try Ipod.initStandIn(at: pod)
	do {
		let session = try IpodSession(at: pod)
		_ = session.add(try song("One", in: root), keepingFree: 0)
		_ = session.add(try song("Two", in: root), keepingFree: 0)
		_ = try session.save()
		// Cut short: the third is copied, but the database isn't saved again.
		_ = session.add(try song("Three", in: root), keepingFree: 0)
	}
	#expect(Set(try Ipod.read(at: pod).tracks.compactMap(\.title)) == ["One", "Two"])
}

/// A sync holds one item at a time on this computer, and checks there's room for the biggest first.
@Test @MainActor func aSyncChecksThisComputerHasRoomFirst() async throws {
	let root = FileManager.default.temporaryDirectory.appendingPathComponent("ipabs-test-\(UUID().uuidString)")
	defer { try? FileManager.default.removeItem(at: root) }
	let pod = root.appendingPathComponent("pod").path
	try FileManager.default.createDirectory(atPath: pod, withIntermediateDirectories: true)
	try Ipod.initStandIn(at: pod)
	// Small on the iPod once converted, but far too big to download.
	let huge = Track(
		key: "track:huge", source: .navidrome, path: "/music/huge.flac", size: 100_000_000_000_000_000, modified: 0,
		title: "Huge", artist: "Artist", album: "Album", albumArtist: "Artist", albumID: "album:a",
		genre: nil, composer: nil, trackNumber: nil, trackCount: nil, discNumber: nil, discCount: nil, year: nil, compilation: false,
		audio: AudioInfo(codec: "flac", container: "flac", sampleRate: 44100, bitsPerSample: 16, channels: 2, bitrate: 1000, durationMs: 1000, lossless: true),
		coverID: nil
	)
	var plan = Plan()
	plan.adds = [Plan.Add(item: .music(huge), decision: .convert(codec: .alac, sampleRate: nil, downmix: false, reason: ""), bytes: 1_000_000)]
	let context = Syncer.Context(ipod: Ipod.info(at: pod), record: DeviceRecord(), converter: nil, artDir: nil, sources: [:], cacheDir: root, progress: { _, _, _ in })
	do {
		_ = try await Syncer.run(plan, context)
		Issue.record("The sync should have stopped before downloading anything.")
	} catch let error as UserError {
		#expect(error.message.hasPrefix("This computer needs"))
	}
	#expect(try Ipod.read(at: pod).tracks.isEmpty)
}

/// Stopping a sync keeps what it copied, saved, and leaves the rest for the next one.
@Test @MainActor func aStoppedSyncKeepsWhatItCopied() async throws {
	let root = FileManager.default.temporaryDirectory.appendingPathComponent("ipabs-test-\(UUID().uuidString)")
	defer { try? FileManager.default.removeItem(at: root) }
	let pod = root.appendingPathComponent("pod").path
	try FileManager.default.createDirectory(atPath: pod, withIntermediateDirectories: true)
	try Ipod.initStandIn(at: pod)
	let plan: Plan = try {
		var plan = Plan()
		plan.adds = try ["One", "Two", "Three"].map { name in
			let track = Track(
				key: "track:\(name)", source: .musicFolders, path: try song(name, in: root).file, size: 20_000, modified: 0,
				title: name, artist: "Artist", album: "Album", albumArtist: "Artist", albumID: "album:a",
				genre: nil, composer: nil, trackNumber: nil, trackCount: nil, discNumber: nil, discCount: nil, year: nil, compilation: false,
				audio: AudioInfo(codec: "mp3", container: "mp3", sampleRate: 44100, bitsPerSample: 16, channels: 2, bitrate: 128, durationMs: 1000, lossless: false),
				coverID: nil
			)
			return Plan.Add(item: .music(track), decision: .copy, bytes: 20_000)
		}
		return plan
	}()
	let music = MusicFolders(folders: [], cacheURL: root.appendingPathComponent("music.json"), tools: Tools(ffmpeg: nil, ffprobe: nil, audioToolbox: false))
	let stopper = Stopper()
	let context = Syncer.Context(
		ipod: Ipod.info(at: pod), record: DeviceRecord(), converter: nil, artDir: nil, sources: [.musicFolders: music], cacheDir: root,
		// Stopped while the second one is copied: it still goes on, the third doesn't.
		progress: { stage, index, _ in if case .started(.copying, _) = stage, index == 1 { stopper.stop() } }
	)
	let task = Task { try await Syncer.run(plan, context) }
	stopper.task = task
	let outcome = try await task.value
	#expect(outcome.stopped)
	#expect(outcome.added[.music] == 2)
	#expect(outcome.failures.isEmpty)
	#expect(Set(try Ipod.read(at: pod).tracks.compactMap(\.title)) == ["One", "Two"])
	#expect(DeviceRecord.read(pod).items.count == 2)
}

/// Cancels a task from a callback.
private final class Stopper: @unchecked Sendable {
	var task: Task<Syncer.Outcome, Error>?
	func stop() { task?.cancel() }
}

/// Stopping a sync stops the conversion under way, rather than waiting for it.
@Test func cancellingStopsTheProgram() async throws {
	let started = Date()
	let task = Task { try await Shell.run("/bin/sleep", ["30"]) }
	try await Task.sleep(for: .milliseconds(300))
	task.cancel()
	await #expect(throws: (any Error).self) { try await task.value }
	#expect(Date().timeIntervalSince(started) < 10)
}

/// Stopping a sync in the app: what it copied stays, saved, nothing counts as failed, the rest
/// waits for the next sync, and the last sync says it was stopped.
@Test(.enabled(if: Shell.find("ffmpeg") != nil, "needs ffmpeg"))
@MainActor func aSyncCanBeStopped() async throws {
	let root = FileManager.default.temporaryDirectory.appendingPathComponent("ipabs-test-\(UUID().uuidString)")
	defer { try? FileManager.default.removeItem(at: root) }
	let volumes = root.appendingPathComponent("Volumes")
	let pod = volumes.appendingPathComponent("TestPod").path
	try FileManager.default.createDirectory(atPath: pod, withIntermediateDirectories: true)
	try Ipod.initStandIn(at: pod)
	// Ten FLACs, each converted to Apple Lossless on its way.
	let album = root.appendingPathComponent("Music/Artist/Album")
	try FileManager.default.createDirectory(at: album, withIntermediateDirectories: true)
	let ffmpeg = try #require(Shell.find("ffmpeg"))
	for n in 1 ... 10 {
		_ = try await Shell.run(ffmpeg, [
			"-v", "error", "-f", "lavfi", "-i", "sine=frequency=\(200 + n * 50):duration=20",
			"-metadata", "title=Song \(n)", "-metadata", "artist=Artist", "-metadata", "album=Album",
			album.appendingPathComponent("\(n).flac").path,
		])
	}
	let engine = Engine(
		paths: AppPaths(data: root.appendingPathComponent("data"), cache: root.appendingPathComponent("cache")),
		secrets: MemorySecrets(),
		volumes: [volumes.path],
		eject: { _ in }
	)
	await engine.update {
		$0.musicSource = .folder
		$0.musicFolders = [root.appendingPathComponent("Music").path]
	}
	await engine.start()
	#expect(engine.changes[.music] == 10)

	let syncing = Task { await engine.setUpIpod(syncWhenPluggedIn: false) }
	// Stopped once the first song is on.
	for _ in 0 ..< 1000 {
		if case .syncing(let progress) = engine.activity, progress.done >= 1 { break }
		try await Task.sleep(for: .milliseconds(10))
	}
	await engine.stopSync()
	await syncing.value

	let added = try #require(engine.settings.lastSync?.added)
	#expect(engine.settings.lastSync?.stopped == true)
	#expect(added >= 1 && added < 10)
	#expect(engine.failure == nil)
	#expect(try Ipod.read(at: pod).tracks.count == added)
	#expect(DeviceRecord.read(pod).items.count == added)
	#expect(engine.changes[.music] == 10 - added)
	// Stopped, it isn't ejected, and the conversion it cut short is gone.
	#expect(engine.ipod != nil)
	let converted = root.appendingPathComponent("cache/converted").path
	#expect(((try? FileManager.default.contentsOfDirectory(atPath: converted)) ?? []).filter { !$0.hasPrefix(".") }.isEmpty)
}

/// What a callback heard, from whichever thread it was called on.
private final class Heard<Value>: @unchecked Sendable {
	private let lock = NSLock()
	private var values: [Value] = []
	func append(_ value: Value) { lock.withLock { values.append(value) } }
	var all: [Value] { lock.withLock { values } }
}

/// A program's lines reach a listener.
@Test func aProgramsLinesReachAListener() async throws {
	let heard = Heard<String>()
	_ = try await Shell.run("/bin/sh", ["-c", "echo one; echo two"]) { heard.append($0) }
	#expect(heard.all == ["one", "two"])
}

/// A conversion says how far it is, in seconds of the track, up to its end.
@Test(.enabled(if: Shell.find("ffmpeg") != nil, "needs ffmpeg"))
func aConversionSaysHowFarItIs() async throws {
	let root = FileManager.default.temporaryDirectory.appendingPathComponent("ipabs-test-\(UUID().uuidString)")
	defer { try? FileManager.default.removeItem(at: root) }
	try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
	let ffmpeg = try #require(Shell.find("ffmpeg"))
	let source = root.appendingPathComponent("long.flac").path
	_ = try await Shell.run(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=120", source])
	let converter = Converter(ffmpeg: ffmpeg, ffprobe: Shell.find("ffprobe"), cacheDir: root.appendingPathComponent("converted"), audioToolbox: false)
	let heard = Heard<Double>()
	_ = try await converter.convert(source, signature: "test", codec: .alac, sampleRate: nil, downmix: false, spoken: false, channels: 1) { heard.append($0) }
	let seconds = heard.all
	#expect(!seconds.isEmpty)
	#expect(seconds == seconds.sorted())
	#expect((seconds.last ?? 0) > 110)
}

/// An episode is copied with the podcast flags, and a track without its kind's flags gets them in place.
@Test func tracksCarryTheirKindsFlags() throws {
	let root = FileManager.default.temporaryDirectory.appendingPathComponent("ipabs-test-\(UUID().uuidString)")
	defer { try? FileManager.default.removeItem(at: root) }
	let pod = root.appendingPathComponent("pod").path
	try FileManager.default.createDirectory(atPath: pod, withIntermediateDirectories: true)
	try Ipod.initStandIn(at: pod)
	var episode = try song("Episode", in: root)
	episode.kind = .podcast
	let unflagged = try song("Unflagged", in: root)
	do {
		let session = try IpodSession(at: pod)
		_ = session.add(episode, keepingFree: 0)
		_ = session.add(unflagged, keepingFree: 0)
		_ = try session.save()
	}
	var tracks = try Ipod.read(at: pod).tracks
	#expect(tracks.first { $0.title == "Episode" }?.flags == KindFlags(.podcast))
	let fixed = try #require(tracks.first { $0.title == "Unflagged" })
	#expect(fixed.flags == KindFlags(.music))

	do {
		let session = try IpodSession(at: pod)
		#expect(session.update(IpodUpdate(dbid: fixed.dbid, kind: .podcast)))
		_ = try session.save()
	}
	tracks = try Ipod.read(at: pod).tracks
	#expect(tracks.count == 2)
	#expect(tracks.first { $0.dbid == fixed.dbid }?.flags == KindFlags(.podcast))
}

/// Copying onto the iPod says how many bytes are across, a block at a time, up to the whole file.
@Test func copyingOntoTheIpodSaysHowFarItIs() throws {
	let root = FileManager.default.temporaryDirectory.appendingPathComponent("ipabs-test-\(UUID().uuidString)")
	defer { try? FileManager.default.removeItem(at: root) }
	let pod = root.appendingPathComponent("pod").path
	try FileManager.default.createDirectory(atPath: pod, withIntermediateDirectories: true)
	try Ipod.initStandIn(at: pod)
	let file = root.appendingPathComponent("Big.mp3")
	try Data(count: 9_000_000).write(to: file)
	let addition = IpodAddition(file: file.path, kind: .music, title: "Big", artist: "Artist", album: "Album", albumArtist: "Artist", filetype: "MPEG audio file", durationMs: 1000, bitrate: 128, sampleRate: 44100)
	let session = try IpodSession(at: pod)
	var reports: [(across: Int64, size: Int64)] = []
	let copy = session.add(addition, keepingFree: 0) { reports.append(($0, $1)) }
	guard case .added = copy else {
		Issue.record("It wasn't copied: \(copy)")
		return
	}
	#expect(reports.map(\.across) == [4_194_304, 8_388_608, 9_000_000])
	#expect(reports.allSatisfy { $0.size == 9_000_000 })
	_ = try session.save()
	#expect(try Ipod.read(at: pod).tracks.compactMap(\.title) == ["Big"])
}

/// Things that happened, in the order they did, from whichever thread.
private final class Log: @unchecked Sendable {
	private let lock = NSLock()
	private var lines: [String] = []
	func add(_ line: String) { lock.withLock { lines.append(line) } }
	var all: [String] { lock.withLock { lines } }
}

/// A server, for tests: hands over a copy of `file` for each track after `delay`, and is slow to
/// throw a download away, which holds up the copying the way a slow iPod would.
private actor TestServer: Source {
	nonisolated var name: SourceName { .navidrome }
	let dir: URL
	let file: URL
	let delay: Duration
	let discardDelay: Duration
	let log: Log

	init(dir: URL, file: URL, delay: Duration = .zero, discardDelay: Duration = .zero, log: Log) throws {
		try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
		self.dir = dir
		self.file = file
		self.delay = delay
		self.discardDelay = discardDelay
		self.log = log
	}

	func catalog() -> Catalog { Catalog() }
	func refresh() async throws {}
	func artwork(for item: SourceItem, in dir: URL) async -> String? { nil }

	private func path(_ item: SourceItem) -> URL {
		dir.appendingPathComponent("\(item.title).\(file.pathExtension)")
	}

	func files(for item: SourceItem) async throws -> [String] {
		log.add("download \(item.title)")
		try await Task.sleep(for: delay)
		try? FileManager.default.removeItem(at: path(item))
		try FileManager.default.copyItem(at: file, to: path(item))
		log.add("downloaded \(item.title)")
		return [path(item).path]
	}

	func discard(_ item: SourceItem) async {
		try? await Task.sleep(for: discardDelay)
		try? FileManager.default.removeItem(at: path(item))
		log.add("discarded \(item.title)")
	}
}

/// Songs "Song 0", "Song 1", … from the test server, as a plan adds them.
private func songsFromTheServer(_ count: Int, size: Int64, convert: Bool) -> Plan {
	var plan = Plan()
	plan.adds = (0 ..< count).map { n in
		let track = Track(
			key: "track:\(n)", source: .navidrome, path: "song\(n)", size: size, modified: 0,
			title: "Song \(n)", artist: "Artist", album: "Album", albumArtist: "Artist", albumID: "album:a",
			genre: nil, composer: nil, trackNumber: n + 1, trackCount: count, discNumber: nil, discCount: nil, year: nil, compilation: false,
			audio: AudioInfo(codec: convert ? "flac" : "mp3", container: convert ? "flac" : "mp3", sampleRate: 44100, bitsPerSample: 16, channels: 1, bitrate: 128, durationMs: 120_000, lossless: convert),
			coverID: nil
		)
		return Plan.Add(item: .music(track), decision: convert ? .convert(codec: .alac, sampleRate: nil, downmix: false, reason: "") : .copy, bytes: size)
	}
	return plan
}

/// The stages run at once: the next song downloads while the one before converts. Songs still
/// go onto the iPod in the plan's order.
@Test(.enabled(if: Shell.find("ffmpeg") != nil, "needs ffmpeg"))
@MainActor func laterItemsDownloadWhileEarlierOnesConvert() async throws {
	let root = FileManager.default.temporaryDirectory.appendingPathComponent("ipabs-test-\(UUID().uuidString)")
	defer { try? FileManager.default.removeItem(at: root) }
	let pod = root.appendingPathComponent("pod").path
	try FileManager.default.createDirectory(atPath: pod, withIntermediateDirectories: true)
	try Ipod.initStandIn(at: pod)
	let ffmpeg = try #require(Shell.find("ffmpeg"))
	let flac = root.appendingPathComponent("song.flac")
	_ = try await Shell.run(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=120", flac.path])
	let log = Log()
	let server = try TestServer(dir: root.appendingPathComponent("server"), file: flac, delay: .milliseconds(50), log: log)
	let context = Syncer.Context(
		ipod: Ipod.info(at: pod), record: DeviceRecord(),
		converter: Converter(ffmpeg: ffmpeg, ffprobe: Shell.find("ffprobe"), cacheDir: root.appendingPathComponent("cache/converted"), audioToolbox: false),
		artDir: nil, sources: [.navidrome: server], cacheDir: root.appendingPathComponent("cache"),
		progress: { stage, index, _ in
			if case .finished(.converting) = stage { log.add("converted \(index)") }
		}
	)
	let outcome = try await Syncer.run(songsFromTheServer(3, size: FileManager.default.stat(flac.path)?.size ?? 0, convert: true), context)
	#expect(outcome.added[.music] == 3)
	#expect(outcome.failures.isEmpty)
	let events = log.all
	let secondDownload = try #require(events.firstIndex(of: "download Song 1"))
	let firstConverted = try #require(events.firstIndex(of: "converted 0"))
	#expect(secondDownload < firstConverted)
	#expect(try Ipod.read(at: pod).tracks.compactMap(\.title) == ["Song 0", "Song 1", "Song 2"])
}

/// Downloads run ahead of the copying, but only as far as there's room for on this computer.
@Test @MainActor func downloadsRunAheadOnlyAsFarAsThereIsRoom() async throws {
	let root = FileManager.default.temporaryDirectory.appendingPathComponent("ipabs-test-\(UUID().uuidString)")
	defer { try? FileManager.default.removeItem(at: root) }
	let pod = root.appendingPathComponent("pod").path
	try FileManager.default.createDirectory(atPath: pod, withIntermediateDirectories: true)
	try Ipod.initStandIn(at: pod)
	let mp3 = root.appendingPathComponent("song.mp3")
	try Data((0 ..< 100_000).map { _ in UInt8.random(in: 0 ... 255) }).write(to: mp3)
	let log = Log()
	let server = try TestServer(dir: root.appendingPathComponent("server"), file: mp3, discardDelay: .milliseconds(150), log: log)
	// Room for three songs at a time.
	let context = Syncer.Context(
		ipod: Ipod.info(at: pod), record: DeviceRecord(), converter: nil, artDir: nil,
		sources: [.navidrome: server], cacheDir: root.appendingPathComponent("cache"), lookahead: 300_000,
		progress: { _, _, _ in }
	)
	let outcome = try await Syncer.run(songsFromTheServer(8, size: 100_000, convert: false), context)
	#expect(outcome.added[.music] == 8)
	var held = 0
	var most = 0
	for event in log.all {
		if event.hasPrefix("downloaded ") { held += 1 }
		if event.hasPrefix("discarded ") { held -= 1 }
		most = max(most, held)
	}
	#expect(most == 3)
	#expect(held == 0)
	#expect(((try? FileManager.default.contentsOfDirectory(atPath: root.appendingPathComponent("server").path)) ?? []).isEmpty)
}

/// Stopping throws away what was downloaded ahead and not copied yet.
@Test @MainActor func stoppingThrowsAwayWhatWasDownloadedAhead() async throws {
	let root = FileManager.default.temporaryDirectory.appendingPathComponent("ipabs-test-\(UUID().uuidString)")
	defer { try? FileManager.default.removeItem(at: root) }
	let pod = root.appendingPathComponent("pod").path
	try FileManager.default.createDirectory(atPath: pod, withIntermediateDirectories: true)
	try Ipod.initStandIn(at: pod)
	let mp3 = root.appendingPathComponent("song.mp3")
	try Data((0 ..< 100_000).map { _ in UInt8.random(in: 0 ... 255) }).write(to: mp3)
	let log = Log()
	let server = try TestServer(dir: root.appendingPathComponent("server"), file: mp3, discardDelay: .milliseconds(100), log: log)
	let stopper = Stopper()
	let context = Syncer.Context(
		ipod: Ipod.info(at: pod), record: DeviceRecord(), converter: nil, artDir: nil,
		sources: [.navidrome: server], cacheDir: root.appendingPathComponent("cache"),
		// Stopped once the first song is on.
		progress: { stage, index, _ in if case .finished(.copying) = stage, index == 0 { stopper.stop() } }
	)
	let plan = songsFromTheServer(8, size: 100_000, convert: false)
	let task = Task { try await Syncer.run(plan, context) }
	stopper.task = task
	let outcome = try await task.value
	#expect(outcome.stopped)
	#expect(outcome.failures.isEmpty)
	let added = outcome.added[.music] ?? 0
	#expect(added >= 1 && added < 8)
	#expect(try Ipod.read(at: pod).tracks.count == added)
	let events = log.all
	let downloaded = Set(events.filter { $0.hasPrefix("downloaded ") }.map { $0.dropFirst("downloaded ".count) })
	let discarded = Set(events.filter { $0.hasPrefix("discarded ") }.map { $0.dropFirst("discarded ".count) })
	#expect(downloaded.count > added)
	#expect(downloaded.isSubset(of: discarded))
	#expect(((try? FileManager.default.contentsOfDirectory(atPath: root.appendingPathComponent("server").path)) ?? []).isEmpty)
}
