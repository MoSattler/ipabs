import Foundation

/// Keeps where you are in books and episodes in step between the iPod and their source:
/// Audiobookshelf, or ipabs's own record for audiobook folders. The iPod remembers the
/// spot both sides last agreed on (`DeviceRecord.listening`), so a change on either side
/// since then goes to the other. When both changed, or they never agreed before, the one
/// further along wins: a place never moves backwards on its own.
enum Listening {
	/// Places this close are the same: the iPod and servers round differently.
	static let sameMs = 5_000

	static func same(_ a: Spot, _ b: Spot) -> Bool {
		if a.finished || b.finished { return a.finished == b.finished }
		return abs(a.positionMs - b.positionMs) <= sameMs
	}

	/// Where the iPod is in a track. An episode carries a played flag; a book played to the
	/// end has its place reset and its play count raised.
	static func onDevice(_ track: IpodTrack) -> Spot {
		if track.kind == .podcast {
			return Spot(positionMs: track.bookmarkMs, finished: track.playCount > 0 || track.markUnplayed == 1)
		}
		return Spot(positionMs: track.bookmarkMs, finished: track.playCount > 0 && track.bookmarkMs == 0)
	}

	private static func further(_ a: Spot, _ b: Spot) -> Spot {
		a.finished ? a : b.finished ? b : a.positionMs >= b.positionMs ? a : b
	}

	/// Which side should take the other's spot, if they differ.
	static func reconcile(device: Spot, source: Spot, agreed: Spot?) -> (toSource: Spot?, toDevice: Spot?) {
		if same(device, source) { return (nil, nil) }
		let deviceMoved = agreed.map { !same(device, $0) } ?? true
		let sourceMoved = agreed.map { !same(source, $0) } ?? true
		let deviceWins = deviceMoved && sourceMoved ? further(device, source) == device : deviceMoved
		return deviceWins ? (device, nil) : (nil, source)
	}

	/// A book or an episode on the iPod whose source knows where you are in it.
	struct Kept {
		var item: SourceItem
		var track: IpodTrack
		var spot: Spot
	}

	static func kept(_ library: Catalog, _ presence: Presence) -> [Kept] {
		var items: [Kept] = []
		for book in library.books {
			if let track = presence.byKey[book.key], let spot = book.spot {
				items.append(Kept(item: .audiobook(book), track: track, spot: spot))
			}
		}
		for show in library.shows {
			for episode in show.episodes {
				if let track = presence.byKey[episode.key] {
					items.append(Kept(item: .podcast(show, episode), track: track, spot: Spot(positionMs: episode.positionMs, finished: episode.played)))
				}
			}
		}
		return items
	}

	struct ToSource {
		var item: SourceItem
		var dbid: String
		var spot: Spot
	}

	/// The iPod's spots the sources should take, and the spots where both sides already
	/// agree, to remember on the iPod. Spots going the other way are in the sync plan.
	static func changes(_ library: Catalog, _ presence: Presence) -> (toSources: [ToSource], agreed: [String: Spot]) {
		var toSources: [ToSource] = []
		var agreed: [String: Spot] = [:]
		for kept in kept(library, presence) {
			let device = onDevice(kept.track)
			let before = presence.agreed[kept.track.dbid]
			if same(device, kept.spot) {
				if before.map({ !same($0, device) }) ?? true { agreed[kept.track.dbid] = device }
				continue
			}
			if let spot = reconcile(device: device, source: kept.spot, agreed: before).toSource {
				toSources.append(ToSource(item: kept.item, dbid: kept.track.dbid, spot: spot))
			}
		}
		return (toSources, agreed)
	}

	/// Spots that moved at the source since the iPod last agreed, for a sync to write. An
	/// episode is marked played or not; a book's place moves, but "finished" isn't something
	/// the iPod can be told about a book.
	static func deviceUpdates(_ library: Catalog, _ presence: Presence, removing: Set<String>) -> [Plan.Update] {
		var updates: [Plan.Update] = []
		for kept in kept(library, presence) where !removing.contains(kept.track.dbid) {
			guard let spot = reconcile(device: onDevice(kept.track), source: kept.spot, agreed: presence.agreed[kept.track.dbid]).toDevice else { continue }
			switch kept.item {
			case .podcast:
				updates.append(Plan.Update(dbid: kept.track.dbid, kind: .podcast, played: spot.finished, bookmarkMs: spot.finished ? nil : spot.positionMs, agreed: spot))
			case .audiobook where !spot.finished:
				updates.append(Plan.Update(dbid: kept.track.dbid, kind: .audiobook, played: nil, bookmarkMs: spot.positionMs, agreed: spot))
			default:
				break
			}
		}
		return updates
	}
}
