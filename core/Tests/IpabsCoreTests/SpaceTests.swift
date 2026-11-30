import Foundation
@testable import IpabsCore
import Testing

/// An iPod classic on a card with 16 KB blocks.
private func classic(_ freeBytes: Int64) -> IpodInfo {
	var ipod = IpodInfo(mountpoint: "/Volumes/iPod", name: "iPod", supportsArtwork: true, totalBytes: 0, freeBytes: freeBytes)
	ipod.blockBytes = 16384
	ipod.coverBytes = 276_608
	ipod.sharedCovers = true
	ipod.databaseBytes = 600_000
	return ipod
}

private func album(_ name: String, _ tracks: Int, _ bytes: Int64) -> [Space.Incoming] {
	Array(repeating: Space.Incoming(bytes: bytes, album: name, cover: "/art/\(name).jpg"), count: tracks)
}

@Test func roomCountsWholeBlocksTheCoverTheNewDatabaseAndASpare() {
	let one = [Space.Incoming(bytes: 1, album: "A", cover: "/art/a.jpg")]
	let needed: Int64 = 16384 + 276_608 + 600_000 + 4096 + 50_000_000
	#expect(Space.saveBytes(classic(0), one) == needed - 16384)
	#expect(Space.shortfall(classic(needed), one, removed: []) == 0)
	#expect(Space.shortfall(classic(needed - 1), one, removed: []) == 1)
}

@Test func anAlbumsTracksShareOneCoverWhereTheModelAllows() {
	let tracks = album("A", 12, 1000)
	#expect(Space.saveBytes(classic(0), tracks) - Space.saveBytes(classic(0), Array(tracks.prefix(1))) == 11 * 4096)
	var video = classic(0)
	video.coverBytes = 100_000
	video.sharedCovers = false
	#expect(Space.saveBytes(video, tracks) - Space.saveBytes(video, Array(tracks.prefix(1))) == 11 * (100_000 + 4096))
}

@Test func filesWithoutACoverNeedNone() {
	#expect(Space.saveBytes(classic(0), [Space.Incoming(bytes: 1000, album: "A", cover: nil)]) == 600_000 + 4096 + 50_000_000)
}

@Test func removedFilesFreeWholeBlocks() {
	let one = [Space.Incoming(bytes: 1, album: "A", cover: nil)]
	// Room for the save, but not for the file's block.
	let free = Space.saveBytes(classic(0), one)
	#expect(Space.shortfall(classic(free), one, removed: []) == 16384)
	#expect(Space.shortfall(classic(free), one, removed: [1]) == 0)
}

@Test func fillingACardTakesMoreThanTheFilesAnd50MB() {
	let files = (0..<1500).flatMap { album("Album \($0)", 12, 7_000_000) }
	// What a check of only the files and 50 MB allowed.
	let free = files.reduce(0) { $0 + $1.bytes } + 50_000_000
	// Cover art alone is 1,500 × 0.28 MB.
	#expect(Space.shortfall(classic(free), files, removed: []) > 1500 * 276_608)
}

/// An iPod that runs out of room, for real: a small disk image set up as an iPod Video,
/// whose tracks each keep their own 100 KB cover. Needs hdiutil (macOS) and ffmpeg.
@Suite(.serialized, .enabled(if: FileManager.default.fileExists(atPath: "/usr/bin/hdiutil") && Shell.find("ffmpeg") != nil))
struct FullIpodTests {
	@Test func copyingStopsWhileThereIsRoomToSaveAndASaveThatRunsOutTakesTheNewFilesOut() async throws {
		let root = FileManager.default.temporaryDirectory.appendingPathComponent("ipabs-full-\(UUID().uuidString)")
		try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
		let pod = root.appendingPathComponent("ipod").path
		let image = root.appendingPathComponent("ipod.dmg").path
		_ = try await Shell.run("/usr/bin/hdiutil", ["create", "-quiet", "-size", "24m", "-fs", "HFS+", "-volname", "FullTest", image])
		_ = try await Shell.run("/usr/bin/hdiutil", ["attach", "-quiet", "-nobrowse", "-mountpoint", pod, image])
		defer {
			_ = try? Process.run(URL(fileURLWithPath: "/usr/bin/hdiutil"), arguments: ["detach", "-quiet", "-force", pod]).waitUntilExit()
			try? FileManager.default.removeItem(at: root)
		}
		try Ipod.initStandIn(at: pod)
		let cover = root.appendingPathComponent("cover.jpg").path
		_ = try await Shell.run(try #require(Shell.find("ffmpeg")), ["-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=300x300", "-frames:v", "1", cover])

		// Stand-ins for songs, each with the cover: files are copied as they are.
		func songs(_ count: Int, _ bytes: Int, _ name: String) throws -> IpodChanges {
			var changes = IpodChanges()
			for index in 0..<count {
				let file = root.appendingPathComponent("\(name)-\(index).mp3")
				try Data((0..<bytes).map { _ in UInt8.random(in: 0 ... 255) }).write(to: file)
				var song = IpodAddition(file: file.path, kind: .music, title: "\(name) \(index)", artist: "Artist", album: name, albumArtist: "Artist", filetype: "MPEG audio file", durationMs: 1000, bitrate: 128, sampleRate: 44100)
				song.artwork = cover
				changes.adds.append(song)
			}
			return changes
		}
		func filesOnIpod() -> Int {
			let music = (pod as NSString).appendingPathComponent("iPod_Control/Music")
			return (FileManager.default.subpaths(atPath: music) ?? []).filter { !FileManager.default.isDirectory((music as NSString).appendingPathComponent($0)) }.count
		}

		// Room for about 20 of the 40 songs, with the rest kept free for saving.
		let free = Ipod.info(at: pod).freeBytes
		let first = try Ipod.apply(try songs(40, 200_000, "Kept"), at: pod, reserveBytes: free - 20 * 200_000) { _, _, _ in }
		#expect(first.full)
		#expect(first.added.count > 10 && first.added.count < 40)
		var tracks = try Ipod.read(at: pod).tracks
		#expect(Set(tracks.map(\.dbid)) == Set(first.added.map(\.dbid)))
		let covered = tracks.allSatisfy(\.hasArtwork)
		#expect(covered)
		#expect(filesOnIpod() == first.added.count)

		// The files fit, but not their covers, which libgpod writes when it saves.
		let kept = first.added.map(\.dbid)
		var overflow = try songs(260, 20_000, "Overflow")
		overflow.removes = Array(kept.prefix(5))
		let second = try Ipod.apply(overflow, at: pod) { _, _, _ in }
		#expect(second.full)
		#expect(second.added.isEmpty)
		#expect(Set(second.removed) == Set(kept.prefix(5)))
		tracks = try Ipod.read(at: pod).tracks
		#expect(Set(tracks.map(\.dbid)) == Set(kept.dropFirst(5)))
		let stillCovered = tracks.allSatisfy(\.hasArtwork)
		#expect(stillCovered)
		#expect(filesOnIpod() == kept.count - 5)
		// Only the covers of the tracks still there are left: on an iPod Video, 100 KB each.
		let artwork = (pod as NSString).appendingPathComponent("iPod_Control/Artwork")
		let coverBytes = (try FileManager.default.contentsOfDirectory(atPath: artwork)).filter { $0.hasSuffix(".ithmb") }
			.reduce(Int64(0)) { $0 + (FileManager.default.stat((artwork as NSString).appendingPathComponent($1))?.size ?? 0) }
		#expect(coverBytes == Int64(kept.count - 5) * 100_000)
	}
}
