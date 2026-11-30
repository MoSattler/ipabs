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

	await engine.update { $0.musicSource = .off }
	#expect(engine.changes[.music] == 2)
	await engine.sync()
	#expect(engine.failure == nil)
	#expect(try Ipod.read(at: pod).tracks.isEmpty)
	#expect(DeviceRecord.read(pod).items.isEmpty)
}
