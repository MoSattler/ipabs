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
	for (title, file) in [("One", "01 One.mp3"), ("Two", "02 Two.flac")] {
		_ = try await Shell.run(ffmpeg, [
			"-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
			"-metadata", "title=\(title)", "-metadata", "artist=Artist", "-metadata", "album=Album",
			album.appendingPathComponent(file).path,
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

	await engine.update { $0.musicSource = .off }
	#expect(engine.changes[.music] == 2)
	await engine.sync()
	#expect(engine.failure == nil)
	#expect(try Ipod.read(at: pod).tracks.isEmpty)
	#expect(DeviceRecord.read(pod).items.isEmpty)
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
		key: "track:huge", source: .musicFolders, path: "/music/huge.flac", size: 100_000_000_000_000_000, modified: 0,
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
		progress: { stage, done, _ in if case .copying = stage, done == 1 { stopper.stop() } }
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
