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
