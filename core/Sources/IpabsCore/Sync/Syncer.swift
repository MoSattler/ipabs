import Foundation

/// Runs a plan, one item at a time: each is downloaded or converted, copied onto the iPod,
/// and its download and conversion deleted, so this computer only ever holds about one item.
/// The iPod's database is saved every so often and at the end, so an interrupted sync keeps
/// what it copied. Cancelling its task stops it after the item it's on, cutting a download or
/// conversion short, and saves what it copied. A sync is finished only once everything is on
/// the iPod, not just handed to the OS, which can be minutes ahead of a slow iPod.
@MainActor
enum Syncer {
	enum Stage: Sendable {
		case downloading(String)
		case converting(String)
		case copying(String)
		/// How far the item has got with what it's doing.
		case advanced(SyncProgress.Doing, SyncProgress.ItemProgress)
		/// The database and ipabs's record, flushed to the iPod.
		case writing
	}

	struct Context {
		var ipod: IpodInfo
		var record: DeviceRecord
		var converter: Converter?
		/// Where covers are kept; nil for an iPod that can't show them.
		var artDir: URL?
		var sources: [SourceName: any Source]
		/// Where downloads and conversions go while they're copied.
		var cacheDir: URL
		/// Save the database after this many tracks, or this long, whichever comes first.
		var saveEvery = 25
		var saveAfter: TimeInterval = 300
		/// The stage, how many items are done, and how many there are.
		var progress: @Sendable (Stage, Int, Int) -> Void
	}

	struct Outcome {
		var record: DeviceRecord
		var added: [Kind: Int] = [:]
		var removed = 0
		var failures: [String] = []
		/// The iPod filled up, so the rest wasn't copied.
		var full = false
		/// Stopped before everything was copied.
		var stopped = false
	}

	/// Room this computer keeps free beyond the one item a sync holds at a time.
	static let spareBytes: Int64 = 500_000_000

	static func run(_ plan: Plan, _ context: Context) async throws -> Outcome {
		var outcome = Outcome(record: context.record)
		let mountpoint = context.ipod.mountpoint
		let total = plan.adds.count

		// Room, before anything is downloaded. On the iPod, from what the plan expects each item
		// to take, with a cover for each album, book or show...
		let incoming = plan.adds.map {
			Space.Incoming(bytes: $0.bytes, album: collection($0.item), cover: context.artDir == nil ? nil : collection($0.item))
		}
		let shortfall = Space.shortfall(context.ipod, incoming, removed: plan.removes.map(\.track.size))
		if shortfall > 0 { throw UserError("It doesn't fit on the iPod: it's about \(formatBytes(shortfall)) too much.") }
		// ...and on this computer, which holds one item at a time: its download and its conversion.
		if let largest = plan.adds.map({ sourceBytes($0.item) + $0.bytes }).max() {
			try? FileManager.default.createDirectory(at: context.cacheDir, withIntermediateDirectories: true)
			let needed = largest + spareBytes
			if let free = freeBytes(context.cacheDir), free < needed {
				throw UserError("This computer needs \(formatBytes(needed)) free to sync this, and has \(formatBytes(free)).")
			}
		}
		// Copying stops while this much is still free on the iPod, for saving the database.
		let reserve = Space.saveBytes(context.ipod, incoming)

		let session = try await IpodQueue.run { try IpodSession(at: mountpoint) }
		var record = context.record
		/// Library key → dbid, for the tracks copied in this sync, so playlists can name them.
		var copied: [String: String] = [:]

		/// Saves the database, then the record, so the iPod holds what's done so far.
		func save() async throws {
			let saved = try await IpodQueue.run { try session.save() }
			for dbid in saved.takenOut {
				guard let item = record.items[dbid] else { continue }
				record.items[dbid] = nil
				record.listening[dbid] = nil
				copied = copied.filter { $0.value != dbid }
				if let kind = kindOfKey(item.key) { outcome.added[kind, default: 1] -= 1 }
				if !saved.noRoom { outcome.failures.append("\(item.title): \(saved.message ?? "")") }
			}
			if saved.noRoom { outcome.full = true }
			try await IpodQueue.run { [record] in
				try record.write(mountpoint)
				try Ipod.flush(mountpoint)
			}
		}

		// What comes off first, so its room is free for what comes in.
		let removals = plan.removes
		let removed = try await IpodQueue.run {
			removals.map { (remove: $0, problem: session.remove($0.dbid)) }
		}
		for (remove, problem) in removed {
			if let problem {
				outcome.failures.append("\(remove.track.title ?? "A track"): \(problem)")
			} else {
				record.items[remove.dbid] = nil
				record.listening[remove.dbid] = nil
				record.plays[remove.dbid] = nil
				outcome.removed += 1
			}
		}
		let updates = plan.updates
		let updated = try await IpodQueue.run {
			updates.filter { session.update(IpodUpdate(dbid: $0.dbid, bookmarkMs: $0.bookmarkMs, played: $0.played)) }
		}
		for update in updated { record.listening[update.dbid] = update.agreed }
		// The removed tracks' files are gone: the database stops naming them before anything else happens.
		if outcome.removed > 0 { try await save() }

		var unsaved = 0
		var lastSave = Date()
		for (index, add) in plan.adds.enumerated() {
			// Stopped: what's copied is saved below, and the rest waits for the next sync.
			if Task.isCancelled {
				outcome.stopped = true
				break
			}
			let title = add.item.title
			do {
				let prepared = try await prepare(add, context, index, total)
				context.progress(.copying(title), index, total)
				let pacer = Pacer()
				let progress = context.progress
				let copy = try await IpodQueue.run {
					session.add(prepared.addition, keepingFree: reserve) { across, size in
						if pacer.due() { progress(.advanced(.copying, .bytes(across, of: size)), index, total) }
					}
				}
				// The download and the conversion were only needed to copy it.
				for file in prepared.temporary { try? FileManager.default.removeItem(atPath: file) }
				if let source = context.sources[add.item.source] { await source.discard(add.item) }
				switch copy {
				case .added(let dbid):
					record.items[dbid] = DeviceRecord.Item(key: add.item.key, title: prepared.addition.title, addedAt: Date().timeIntervalSince1970 * 1000)
					// A book whose source keeps your place: where both sides stand once it's on the iPod.
					if case .audiobook(let book) = add.item, let spot = book.spot, !spot.finished {
						record.listening[dbid] = Spot(positionMs: add.startAt?.positionMs ?? 0, finished: false)
					}
					copied[add.item.key] = dbid
					outcome.added[add.item.kind, default: 0] += 1
					unsaved += 1
				case .failed(let message):
					outcome.failures.append("\(title): \(message)")
				case .full:
					outcome.full = true
				}
			} catch {
				if Task.isCancelled {
					// Stopping cut its download or conversion short, which isn't a failure. Its download goes too.
					if let source = context.sources[add.item.source] { await source.discard(add.item) }
					outcome.stopped = true
					break
				}
				outcome.failures.append("\(title): \(error.localizedDescription)")
			}
			if outcome.full { break }
			if unsaved >= context.saveEvery || (unsaved > 0 && Date().timeIntervalSince(lastSave) >= context.saveAfter) {
				try await save()
				unsaved = 0
				lastSave = Date()
			}
		}

		context.progress(.writing, total, total)
		// Picked playlists, with the tracks of theirs the iPod has now.
		let playlists = plan.playlists.map { playlist in
			(name: playlist.name, key: playlist.key, dbids: playlist.members.compactMap { $0.dbid ?? copied[$0.key] })
		}
		let removePlaylists = plan.removePlaylists
		let removedPlaylists = try await IpodQueue.run {
			for playlist in playlists { session.setPlaylist(playlist.name, to: playlist.dbids) }
			return removePlaylists.filter { session.removePlaylist($0) }
		}
		for name in removedPlaylists { record.playlists[name] = nil }
		for playlist in playlists { record.playlists[playlist.name] = playlist.key }
		try await save()
		outcome.record = record
		return outcome
	}

	/// What a cover belongs to: an album, a book or a show.
	private static func collection(_ item: SourceItem) -> String {
		switch item {
		case .music(let track): track.albumID
		case .audiobook(let book): book.key
		case .podcast(let show, _): show.id
		}
	}

	/// How long the item plays.
	private static func durationMs(_ item: SourceItem) -> Int {
		switch item {
		case .music(let track): track.audio.durationMs
		case .audiobook(let book): book.durationMs
		case .podcast(_, let episode): episode.durationMs
		}
	}

	/// Passes on how far an item has got at most four times a second: more would only redraw the panel.
	private final class Pacer: @unchecked Sendable {
		private let lock = NSLock()
		private var last = Date.distantPast
		private var bytes: Int64 = 0

		/// Whether it's time to pass on another report.
		func due() -> Bool {
			lock.withLock {
				let now = Date()
				guard now.timeIntervalSince(last) >= 0.25 else { return false }
				last = now
				return true
			}
		}

		/// Counts bytes that came in, and returns how many have so far.
		func add(_ new: Int64) -> Int64 {
			lock.withLock {
				bytes += new
				return bytes
			}
		}
	}

	/// How big the item's own files are, downloaded.
	private static func sourceBytes(_ item: SourceItem) -> Int64 {
		switch item {
		case .music(let track): track.size
		case .audiobook(let book): book.sizeBytes
		case .podcast(_, let episode): episode.sizeBytes
		}
	}

	private static func freeBytes(_ url: URL) -> Int64? {
		(try? FileManager.default.attributesOfFileSystem(forPath: url.path))?[.systemFreeSize].flatMap { ($0 as? NSNumber)?.int64Value }
	}

	/// Gets one item's file ready to copy: has its source deliver it, then converts or merges it.
	/// `temporary`: files made for it, deleted once it's on the iPod.
	private static func prepare(_ add: Plan.Add, _ context: Context, _ index: Int, _ total: Int) async throws -> (addition: IpodAddition, temporary: [String]) {
		guard let source = context.sources[add.item.source] else { throw UserError("Its source isn't connected.") }
		let title = add.item.title
		if add.item.source == .navidrome || add.item.source == .audiobookshelf { context.progress(.downloading(title), index, total) }
		let expected = sourceBytes(add.item)
		let downloads = Pacer()
		let files = try await HTTP.$onBytes.withValue({ new in
			let arrived = downloads.add(new)
			if downloads.due() { context.progress(.advanced(.downloading, .bytes(arrived, of: max(arrived, expected))), index, total) }
		}) {
			try await source.files(for: add.item)
		}
		guard let first = files.first else { throw UserError("It has no audio.") }
		// A cover is a nice extra: an item without one still goes on the iPod.
		var artwork: String?
		if let dir = context.artDir { artwork = await source.artwork(for: add.item, in: dir) }
		// How much of it a conversion has done, from the seconds ffmpeg reports.
		let length = Double(durationMs(add.item)) / 1000
		let conversions = Pacer()
		let converted: @Sendable (Double) -> Void = { seconds in
			if length > 0, conversions.due() { context.progress(.advanced(.converting, .fraction(min(seconds / length, 1))), index, total) }
		}
		func converter() throws -> Converter {
			context.progress(.converting(title), index, total)
			guard let converter = context.converter else { throw UserError("It needs converting, and ffmpeg isn't installed.") }
			return converter
		}
		var temporary: [String] = []

		switch add.item {
		case .music(let track):
			var file = first
			var codec = track.audio.codec
			var sampleRate = track.audio.sampleRate
			if case .convert(let to, let rate, let downmix, _) = add.decision {
				file = try await converter().convert(first, signature: "\(track.size):\(track.modified)", codec: to, sampleRate: rate, downmix: downmix, spoken: false, channels: track.audio.channels, progress: converted)
				temporary.append(file)
				codec = to.rawValue
				sampleRate = rate ?? sampleRate
			}
			let size = FileManager.default.stat(file)?.size ?? track.size
			let copied = file == first && track.audio.bitrate > 0
			var addition = IpodAddition(
				file: file, kind: .music, title: track.title, artist: track.artist, album: track.album, albumArtist: track.albumArtist,
				filetype: filetype(file, codec: codec), durationMs: track.audio.durationMs,
				bitrate: copied ? track.audio.bitrate : kbps(size, track.audio.durationMs), sampleRate: sampleRate
			)
			addition.genre = track.genre
			addition.composer = track.composer
			addition.trackNumber = track.trackNumber ?? 0
			addition.trackCount = track.trackCount ?? 0
			// A missing disc number sorts a track above the rest of its album on the iPod.
			addition.discNumber = track.discNumber ?? 1
			addition.discCount = track.discCount ?? 1
			addition.year = track.year ?? 0
			addition.compilation = track.compilation
			addition.artwork = artwork
			return (addition, temporary)

		case .audiobook(let book):
			var file = first
			var codec = book.audio.codec
			var chapters = book.chapters
			var durationMs = book.durationMs
			if add.merge {
				let merged = try await converter().mergeBook(files, title: book.title, author: book.author, signature: book.signature, channels: book.audio.channels, fileTitles: book.fileTitles, known: book.chapters, progress: converted)
				file = merged.path
				temporary.append(file)
				codec = "aac"
				chapters = merged.chapters
				if merged.durationMs > 0 { durationMs = merged.durationMs }
			} else if case .convert(let to, let rate, let downmix, _) = add.decision {
				file = try await converter().convert(first, signature: book.signature, codec: to, sampleRate: rate, downmix: downmix, spoken: true, channels: book.audio.channels, progress: converted)
				temporary.append(file)
				codec = to.rawValue
			}
			let size = FileManager.default.stat(file)?.size ?? book.sizeBytes
			var addition = IpodAddition(
				file: file, kind: .audiobook, title: book.title, artist: book.author, album: book.title, albumArtist: book.author,
				filetype: filetype(file, codec: codec), durationMs: durationMs, bitrate: kbps(size, durationMs), sampleRate: book.audio.sampleRate
			)
			addition.genre = "Audiobook"
			addition.chapters = chapters
			addition.bookmarkMs = add.startAt?.positionMs ?? 0
			addition.artwork = artwork
			return (addition, temporary)

		case .podcast(let show, let episode):
			let size = FileManager.default.stat(first)?.size ?? episode.sizeBytes
			var durationMs = episode.durationMs
			if durationMs == 0, let converter = context.converter { durationMs = await converter.durationMs(first) }
			let artist = show.author.isEmpty ? show.title : show.author
			var addition = IpodAddition(
				file: first, kind: .podcast, title: episode.title, artist: artist, album: show.title, albumArtist: artist,
				filetype: filetype(first, codec: ""), durationMs: durationMs, bitrate: kbps(size, durationMs), sampleRate: 44100
			)
			addition.genre = "Podcast"
			addition.description = String(episode.description.prefix(1000))
			addition.podcastURL = episode.url
			addition.podcastRSS = show.feedURL
			addition.releasedAt = episode.publishedAt
			addition.played = episode.played
			addition.bookmarkMs = episode.positionMs
			addition.artwork = artwork
			return (addition, temporary)
		}
	}

	private static func filetype(_ path: String, codec: String) -> String {
		let ext = (path as NSString).pathExtension.lowercased()
		if ext == "mp3" { return "MPEG audio file" }
		if codec.contains("alac") { return "Apple Lossless audio file" }
		if ext == "aif" || ext == "aiff" { return "AIFF audio file" }
		return "AAC audio file"
	}

	private static func kbps(_ bytes: Int64, _ durationMs: Int) -> Int {
		durationMs > 0 ? Int((Double(bytes) * 8 / Double(durationMs)).rounded()) : 128
	}
}
