import Foundation

/// Plays on the iPod that a track's source hasn't heard about yet, for sources that take
/// them (Navidrome, as scrobbles). The iPod remembers how many plays of each track were sent
/// (`DeviceRecord.plays`), so a play is sent once even when the iPod moves between computers.
/// Plays from before ipabs first saw a track aren't sent: there's no telling when they happened.
enum Plays {
	struct New {
		var track: Track
		var dbid: String
		var count: Int
		var lastPlayedAt: Date
		/// The play count once these are sent.
		var total: Int
	}

	/// The plays to send, and counts to remember without sending anything: a track seen for
	/// the first time, or counts another app reset.
	static func new(_ library: Catalog, _ presence: Presence, sent: [String: Int], takesPlays: (SourceName) -> Bool) -> (plays: [New], counted: [String: Int]) {
		var plays: [New] = []
		var counted: [String: Int] = [:]
		for track in library.tracks where takesPlays(track.source) {
			guard let onDevice = presence.byKey[track.key] else { continue }
			let count = onDevice.playCount
			switch sent[onDevice.dbid] {
			case let before? where count > before:
				plays.append(New(
					track: track,
					dbid: onDevice.dbid,
					count: count - before,
					lastPlayedAt: Date(timeIntervalSince1970: onDevice.lastPlayed),
					total: count
				))
			case let before? where count == before:
				break
			default:
				counted[onDevice.dbid] = count
			}
		}
		return (plays, counted)
	}
}
