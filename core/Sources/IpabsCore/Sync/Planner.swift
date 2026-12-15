import Foundation

/// Where library items are on the iPod.
struct Presence {
	/// The iPod's tracks by dbid.
	var tracks: [String: IpodTrack] = [:]
	/// Library key → the iPod track that holds it.
	var byKey: [String: IpodTrack] = [:]
	/// dbid → library key, for the tracks ipabs added.
	var managed: [String: String] = [:]
	/// dbid → the spot where the iPod and the item's source last agreed.
	var agreed: [String: Spot] = [:]
	/// The iPod's plain playlists by name, with their tracks' dbids in order.
	var playlists: [String: [String]] = [:]
	/// Playlist name → library playlist key, for the playlists ipabs made.
	var managedPlaylists: [String: String] = [:]
}

/// What a sync does to the iPod.
struct Plan {
	struct Add {
		var item: SourceItem
		var decision: Decision
		/// A book in several files, merged into one .m4b.
		var merge = false
		/// Where its source says you are in a book, so the iPod starts there.
		var startAt: Spot?
		/// Roughly how much room it takes on the iPod.
		var bytes: Int64
	}

	struct Remove {
		var dbid: String
		var key: String
		var kind: Kind
		var track: IpodTrack
	}

	/// Where you are in a book or an episode already on the iPod, or an episode marked played.
	struct Update {
		var dbid: String
		var kind: Kind
		var played: Bool?
		var bookmarkMs: Int?
		/// The spot the iPod and the item's source agree on once it's written.
		var agreed: Spot
	}

	/// A track of ipabs's whose flags aren't those of its kind (`KindFlags`), to set right.
	struct Fix {
		var dbid: String
		var kind: Kind
	}

	/// A playlist to set on the iPod: its tracks already there (by dbid) or copied in this sync (by key).
	struct PlaylistChange {
		struct Member {
			var key: String
			var dbid: String?
		}

		var name: String
		var key: String
		var members: [Member]
	}

	var adds: [Add] = []
	var removes: [Remove] = []
	var updates: [Update] = []
	var fixes: [Fix] = []
	var playlists: [PlaylistChange] = []
	/// Names of playlists ipabs made that aren't wanted any more.
	var removePlaylists: [String] = []
	/// Items that can't go on any iPod, with why.
	var skipped: [String] = []

	var addBytes: Int64 { adds.reduce(0) { $0 + $1.bytes } }
	var removeBytes: Int64 { removes.reduce(0) { $0 + $1.track.size } }

	/// How many changes the sync makes to the iPod for a kind.
	func count(_ kind: Kind) -> Int {
		adds.filter { $0.item.kind == kind }.count
			+ removes.filter { $0.kind == kind }.count
			+ updates.filter { $0.kind == kind }.count
			+ fixes.filter { $0.kind == kind }.count
			+ (kind == .music ? playlists.count + removePlaylists.count : 0)
	}

	var isEmpty: Bool { adds.isEmpty && removes.isEmpty && updates.isEmpty && fixes.isEmpty && playlists.isEmpty && removePlaylists.isEmpty }
}

/// Works out what a sync does, without doing it.
///
/// The iPod should hold what the settings' rules pick from each kind's source. Rules that
/// keep the user's iPod safe:
/// - Only tracks ipabs added (the device record) are ever removed.
/// - A track is removed when the rules don't want it any more, when its kind was turned
///   off, when its kind now comes from another source (once that source answers), or when
///   a server that answered doesn't have its item any more. A kind that was never set up
///   leaves its tracks alone.
/// - A track stays when its source can't say: a folder that doesn't list its item (maybe on
///   an unplugged drive), a server that hasn't answered or that is missing the item's files,
///   or a source ipabs doesn't know any more.
/// - Tracks another app put on the iPod are matched by their tags, so they aren't copied
///   a second time.
enum Planner {
	/// What goes on the iPod comes from these: each kind from the source chosen for it, of
	/// the sources that answered.
	static func library(_ catalogs: [SourceName: Catalog], settings: Settings) -> Catalog {
		var library = Catalog()
		if let source = settings.source(for: .music), let catalog = catalogs[source] {
			library.tracks = catalog.tracks.filter { $0.source == source }
			library.playlists = catalog.playlists.filter { $0.source == source }
			library.missing.formUnion(catalog.missing)
		}
		if let source = settings.source(for: .audiobook), let catalog = catalogs[source] {
			library.books = catalog.books.filter { $0.source == source }
			library.missing.formUnion(catalog.missing)
		}
		if let source = settings.source(for: .podcast), let catalog = catalogs[source] {
			library.shows = catalog.shows.filter { $0.source == source }
			library.missing.formUnion(catalog.missing)
		}
		return library
	}

	private static func tagKey(_ title: String?, _ artist: String?, _ album: String?) -> String {
		"\(normalize(title ?? ""))|\(normalize(artist ?? ""))|\(normalize(album ?? ""))"
	}

	/// Finds the library's items on the iPod: by the record for ipabs's own tracks, by tags for others.
	static func locate(tracks: [IpodTrack], playlists: [IpodPlaylist], record: DeviceRecord, library: Catalog) -> Presence {
		var presence = Presence()
		for track in tracks { presence.tracks[track.dbid] = track }
		for (dbid, item) in record.items {
			guard let track = presence.tracks[dbid] else { continue }
			presence.managed[dbid] = item.key
			presence.byKey[item.key] = track
		}

		var music: [String: [Track]] = [:]
		for track in library.tracks { music[tagKey(track.title, track.artist, track.album), default: []].append(track) }
		var books: [String: Book] = [:]
		for book in library.books { books[normalize(book.title)] = book }
		var episodes: [String: String] = [:]
		for show in library.shows {
			for episode in show.episodes where !episode.url.isEmpty { episodes[episode.url] = episode.key }
		}
		func closeEnough(_ a: Int, _ b: Int) -> Bool { a == 0 || b == 0 || abs(a - b) <= 3000 }

		for track in tracks where presence.managed[track.dbid] == nil {
			switch track.kind {
			case .music:
				let match = music[tagKey(track.title, track.artist, track.album)]?.first {
					presence.byKey[$0.key] == nil && closeEnough($0.audio.durationMs, track.durationMs)
				}
				if let match { presence.byKey[match.key] = track }
			case .audiobook:
				let book = books[normalize(track.album ?? "")] ?? books[normalize(track.title ?? "")]
				if let book, presence.byKey[book.key] == nil { presence.byKey[book.key] = track }
			case .podcast:
				if let url = track.podcastURL, let key = episodes[url], presence.byKey[key] == nil { presence.byKey[key] = track }
			case .video:
				break
			}
		}
		for playlist in playlists where playlist.isPlain && !playlist.name.isEmpty {
			presence.playlists[playlist.name] = playlist.tracks
		}
		presence.agreed = record.listening
		presence.managedPlaylists = record.playlists
		return presence
	}

	/// What the rules want on the iPod: items by key, and the playlists to keep there.
	static func wants(_ library: Catalog, settings: Settings) -> (keys: Set<String>, playlists: [LibraryPlaylist]) {
		var keys = Set<String>()
		var playlists: [LibraryPlaylist] = []
		// Only Navidrome has playlists; Audiobookshelf alone knows which books are in progress.
		if settings.musicSource == .navidrome && settings.musicRule == .playlists {
			let picked = Set(settings.musicPlaylists)
			playlists = library.playlists.filter { picked.contains($0.id) }
			keys.formUnion(playlists.flatMap(\.trackKeys))
		} else {
			keys.formUnion(library.tracks.map(\.key))
		}
		let inProgressOnly = settings.audiobookSource == .audiobookshelf && settings.bookRule == .inProgress
		for book in library.books {
			let spot = book.spot ?? Spot(positionMs: 0, finished: false)
			if !spot.finished && (!inProgressOnly || spot.positionMs > 0) { keys.insert(book.key) }
		}
		for show in library.shows {
			let unplayed = show.episodes.filter { !$0.played }
			keys.formUnion((settings.podcastNewest > 0 ? Array(unplayed.prefix(settings.podcastNewest)) : unplayed).map(\.key))
		}
		return (keys, playlists)
	}

	/// The plan for a sync. `ready`: the sources that answered, whose items are in `library`.
	static func plan(library: Catalog, settings: Settings, ready: Set<SourceName>, presence: Presence, caps: Caps) -> Plan {
		let wants = wants(library, settings: settings)
		var plan = Plan()

		for track in library.tracks where wants.keys.contains(track.key) && presence.byKey[track.key] == nil {
			let decision = decide(track.audio, caps: caps)
			if case .skip(let reason) = decision {
				plan.skipped.append("\(track.title): \(reason)")
				continue
			}
			plan.adds.append(Plan.Add(
				item: .music(track),
				decision: decision,
				bytes: estimateBytes(size: track.size, durationMs: track.audio.durationMs, decision: decision, spoken: false, channels: track.audio.channels)
			))
		}

		for book in library.books where wants.keys.contains(book.key) && presence.byKey[book.key] == nil {
			let merge = book.files.count > 1
			let decision: Decision = merge
				? .convert(codec: .aac, sampleRate: nil, downmix: false, reason: "\(book.files.count) files become one .m4b with chapters")
				: decide(book.audio, caps: caps, spoken: true)
			if case .skip(let reason) = decision {
				plan.skipped.append("\(book.title): \(reason)")
				continue
			}
			plan.adds.append(Plan.Add(
				item: .audiobook(book),
				decision: decision,
				merge: merge,
				startAt: book.spot.flatMap { !$0.finished && $0.positionMs > 0 ? $0 : nil },
				bytes: estimateBytes(size: book.sizeBytes, durationMs: book.durationMs, decision: decision, spoken: true, channels: book.audio.channels)
			))
		}

		for show in library.shows {
			for episode in show.episodes where wants.keys.contains(episode.key) && presence.byKey[episode.key] == nil {
				plan.adds.append(Plan.Add(
					item: .podcast(show, episode),
					decision: .copy,
					bytes: episode.sizeBytes > 0 ? episode.sizeBytes : Int64(episode.durationMs) * 16
				))
			}
		}

		// Whether ipabs's own track or playlist from `source` comes off: when its kind is off, when
		// the kind now comes from a source that answered, or when the rules don't want it any more.
		// What a server that answered doesn't list was deleted there; what a folder doesn't list
		// may be on a drive that isn't plugged in, so it stays.
		var listed = Set(library.tracks.map(\.key))
		listed.formUnion(library.books.map(\.key))
		for show in library.shows { listed.formUnion(show.episodes.map(\.key)) }
		func comesOff(kind: Kind, source: SourceName, listed: Bool, wanted: Bool) -> Bool {
			guard let current = settings.source(for: kind) else { return settings.isOff(kind) }
			if current != source { return ready.contains(current) }
			return !wanted && (listed || (source.isServer && ready.contains(source)))
		}

		for (dbid, key) in presence.managed.sorted(by: { $0.key < $1.key }) {
			guard let kind = kindOfKey(key), let source = sourceOfKey(key), let track = presence.tracks[dbid] else { continue }
			// What its source has but can't deliver right now stays, whatever the rules say.
			let wanted = wants.keys.contains(key) || library.missing.contains(key)
			if comesOff(kind: kind, source: source, listed: listed.contains(key), wanted: wanted) {
				plan.removes.append(Plan.Remove(dbid: dbid, key: key, kind: kind, track: track))
			}
		}

		let removing = Set(plan.removes.map(\.dbid))
		plan.updates = Listening.deviceUpdates(library, presence, removing: removing)

		// ipabs's own tracks carry their kind's flags: one that doesn't gets them in place.
		for (dbid, key) in presence.managed.sorted(by: { $0.key < $1.key }) where !removing.contains(dbid) {
			guard let kind = kindOfKey(key), let track = presence.tracks[dbid], track.flags != KindFlags(kind) else { continue }
			plan.fixes.append(Plan.Fix(dbid: dbid, kind: kind))
		}

		// Picked playlists, set to the tracks of theirs the iPod will have. Only playlists ipabs
		// made are changed or removed; one of the user's own with the same name is left alone.
		let adding = Set(plan.adds.map(\.item.key))
		for playlist in wants.playlists {
			let onDevice = presence.playlists[playlist.name]
			if onDevice != nil && presence.managedPlaylists[playlist.name] != playlist.key {
				plan.skipped.append("The playlist \"\(playlist.name)\" is already on the iPod and isn't ipabs's, so it's left alone.")
				continue
			}
			let members = playlist.trackKeys.compactMap { key -> Plan.PlaylistChange.Member? in
				if let track = presence.byKey[key], !removing.contains(track.dbid) { return .init(key: key, dbid: track.dbid) }
				return adding.contains(key) ? .init(key: key, dbid: nil) : nil
			}
			let dbids = members.compactMap(\.dbid)
			if onDevice != dbids || dbids.count != members.count {
				plan.playlists.append(Plan.PlaylistChange(name: playlist.name, key: playlist.key, members: members))
			}
		}
		for (name, key) in presence.managedPlaylists.sorted(by: { $0.key < $1.key }) {
			guard let source = sourceOfKey(key) else { continue }
			let playlist = library.playlists.first { $0.key == key }
			let wanted = playlist?.name == name && wants.playlists.contains { $0.key == key }
			if comesOff(kind: .music, source: source, listed: playlist != nil, wanted: wanted) { plan.removePlaylists.append(name) }
		}
		return plan
	}

	/// Roughly how much room what the rules want takes on the iPod, by kind.
	static func wantedBytes(_ library: Catalog, settings: Settings, caps: Caps) -> [Kind: Int64] {
		let keys = wants(library, settings: settings).keys
		var bytes: [Kind: Int64] = [:]
		for track in library.tracks where keys.contains(track.key) {
			bytes[.music, default: 0] += estimateBytes(size: track.size, durationMs: track.audio.durationMs, decision: decide(track.audio, caps: caps), spoken: false, channels: track.audio.channels)
		}
		for book in library.books where keys.contains(book.key) {
			let decision: Decision = book.files.count > 1 ? .convert(codec: .aac, sampleRate: nil, downmix: false, reason: "") : decide(book.audio, caps: caps, spoken: true)
			bytes[.audiobook, default: 0] += estimateBytes(size: book.sizeBytes, durationMs: book.durationMs, decision: decision, spoken: true, channels: book.audio.channels)
		}
		for show in library.shows {
			for episode in show.episodes where keys.contains(episode.key) {
				bytes[.podcast, default: 0] += episode.sizeBytes > 0 ? episode.sizeBytes : Int64(episode.durationMs) * 16
			}
		}
		return bytes
	}
}
