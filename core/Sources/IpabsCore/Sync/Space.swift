import Foundation

/// Whether a sync fits on the iPod. It takes more room than its files: each file fills
/// whole blocks of the iPod's disk, libgpod writes the cover art of what's added when it
/// saves the database, and it saves each database file as a new copy beside the old one.
/// Short of room for any of that, the save fails at the very end, so all of it is counted
/// before anything is copied.
enum Space {
	/// Each added track's database record (1.6 KB on average), disk catalog entry and line in the record.
	static let trackBytes: Int64 = 4096
	/// Never filled: room for what else the computer writes to the iPod.
	static let spareBytes: Int64 = 50_000_000

	/// A file to copy. libgpod tells covers apart by album and image, so an album's tracks
	/// share one where the model allows.
	struct Incoming {
		var bytes: Int64
		var album: String
		var cover: String?
	}

	static func onDisk(_ bytes: Int64, _ ipod: IpodInfo) -> Int64 {
		let block = max(ipod.blockBytes, 1)
		return (bytes + block - 1) / block * block
	}

	/// What saving the database needs, besides the files: the covers, the new database and a spare.
	static func saveBytes(_ ipod: IpodInfo, _ incoming: [Incoming]) -> Int64 {
		var covers = Set<String>()
		for (index, item) in incoming.enumerated() {
			guard let cover = item.cover else { continue }
			covers.insert(ipod.sharedCovers ? "\(item.album)\n\(cover)" : "\(index)")
		}
		return Int64(covers.count) * ipod.coverBytes + ipod.databaseBytes + Int64(incoming.count) * trackBytes + spareBytes
	}

	/// How much more room a sync needs than the iPod has: 0 when it fits.
	static func shortfall(_ ipod: IpodInfo, _ incoming: [Incoming], removed: [Int64]) -> Int64 {
		let needed = incoming.reduce(0) { $0 + onDisk($1.bytes, ipod) } + saveBytes(ipod, incoming)
		let freed = removed.reduce(0) { $0 + onDisk($1, ipod) }
		return max(0, needed - ipod.freeBytes - freed)
	}
}
