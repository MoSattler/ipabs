import Foundation

/// Runs a plan in three stages at once, each at its own pace: items download, convert and copy
/// onto the iPod, in the plan's order. While one item copies, the ones after it download and
/// convert, as far ahead as `lookahead` bytes waiting on this computer allow, and each item's
/// download and conversion go once it's on the iPod. The iPod's database is saved every so often
/// and at the end, so an interrupted sync keeps what it copied. Cancelling its task stops it after
/// the item it's copying, cutting downloads and conversions short, and saves what it copied. A
/// sync is finished only once everything is on the iPod, not just handed to the OS, which can be
/// minutes ahead of a slow iPod.
@MainActor
enum Syncer {
	enum Stage: Sendable {
		/// A stage took up an item, with its title.
		case started(SyncProgress.Doing, String)
		/// How far that has got.
		case advanced(SyncProgress.Doing, SyncProgress.ItemProgress)
		/// A stage is done with an item, whether it had anything to do for it or not.
		case finished(SyncProgress.Doing)
		/// The database and ipabs's record, flushed to the iPod.
		case writing
	}

	struct Context: Sendable {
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
		/// How many bytes of downloads and conversions may wait on this computer to be copied:
		/// nil for `defaultLookahead`, or a quarter of the free space when that's less.
		var lookahead: Int64?
		/// The stage, which item (from 0), and how many there are.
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

	/// Room this computer keeps free beyond what a sync holds.
	nonisolated static let spareBytes: Int64 = 500_000_000
	/// The most that downloads and conversions run ahead of the copying, in bytes.
	nonisolated static let defaultLookahead: Int64 = 10_000_000_000

	/// An item on its way through the stages.
	private struct Fetched: Sendable {
		var index: Int
		var add: Plan.Add
		/// What it holds on this computer, counted in `Room`.
		var cost: Int64
		var files: [String]
		var artwork: String?
	}

	private struct Prepared: Sendable {
		var index: Int
		var add: Plan.Add
		var cost: Int64
		var addition: IpodAddition
		/// Files made for it, deleted once it's on the iPod.
		var temporary: [String]
	}

	/// What a stage hands on: an item, or why it couldn't go on, so the copier notes it in turn.
	private enum Handed<Item: Sendable>: Sendable {
		case ready(Item)
		case failed(index: Int, message: String)
	}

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
		// ...and on this computer, which holds what waits to be copied: downloads and conversions.
		let costs = plan.adds.map(cost)
		var lookahead: Int64 = 0
		if let largest = costs.max(), largest > 0 {
			try? FileManager.default.createDirectory(at: context.cacheDir, withIntermediateDirectories: true)
			let free = freeBytes(context.cacheDir) ?? .max
			let needed = largest + spareBytes
			if free < needed {
				throw UserError("This computer needs \(formatBytes(needed)) free to sync this, and has \(formatBytes(free)).")
			}
			// Always far enough for the biggest item, which then goes on its own.
			lookahead = max(largest, context.lookahead ?? min(defaultLookahead, (free - spareBytes) / 4))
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
		let fixes = plan.fixes
		let updated = try await IpodQueue.run {
			for fix in fixes { _ = session.update(IpodUpdate(dbid: fix.dbid, kind: fix.kind)) }
			return updates.filter { session.update(IpodUpdate(dbid: $0.dbid, bookmarkMs: $0.bookmarkMs, played: $0.played)) }
		}
		for update in updated { record.listening[update.dbid] = update.agreed }
		// The removed tracks' files are gone: the database stops naming them before anything else happens.
		if outcome.removed > 0 { try await save() }

		// Downloading and converting run in tasks of their own, ahead of the copying here, which
		// is the only stage that touches the iPod.
		let room = Room(limit: lookahead, disk: context.cacheDir)
		let held = Held()
		let (fetched, toConvert) = AsyncStream.makeStream(of: Handed<Fetched>.self)
		let (prepared, toCopy) = AsyncStream.makeStream(of: Handed<Prepared>.self)
		var handled = 0
		do {
			try await withThrowingTaskGroup(of: Void.self) { group in
				group.addTask { await fetchAll(plan, costs, context, room, held, toConvert) }
				group.addTask { await prepareAll(fetched, total, context, room, held, toCopy) }
				var unsaved = 0
				var lastSave = Date()
				for await handed in prepared {
					// Stopped: what's copied is saved below, and the rest waits for the next sync.
					if Task.isCancelled { break }
					switch handed {
					case .failed(let index, let message):
						outcome.failures.append(message)
						context.progress(.finished(.copying), index, total)
					case .ready(let item):
						let add = item.add
						let index = item.index
						let addition = item.addition
						let progress = context.progress
						let pacer = Pacer()
						progress(.started(.copying, add.item.title), index, total)
						let copy = try await IpodQueue.run {
							session.add(addition, keepingFree: reserve) { across, size in
								if pacer.due() { progress(.advanced(.copying, .bytes(across, of: size)), index, total) }
							}
						}
						// The download and the conversion were only needed to copy it.
						for file in item.temporary { try? FileManager.default.removeItem(atPath: file) }
						await context.sources[add.item.source]?.discard(add.item)
						held.release(add.item, item.temporary)
						await room.give(item.cost)
						switch copy {
						case .added(let dbid):
							record.items[dbid] = DeviceRecord.Item(key: add.item.key, title: addition.title, addedAt: Date().timeIntervalSince1970 * 1000)
							// A book whose source keeps your place: where both sides stand once it's on the iPod.
							if case .audiobook(let book) = add.item, let spot = book.spot, !spot.finished {
								record.listening[dbid] = Spot(positionMs: add.startAt?.positionMs ?? 0, finished: false)
							}
							copied[add.item.key] = dbid
							outcome.added[add.item.kind, default: 0] += 1
							unsaved += 1
						case .failed(let message):
							outcome.failures.append("\(add.item.title): \(message)")
						case .full:
							outcome.full = true
						}
						progress(.finished(.copying), index, total)
					}
					handled += 1
					if outcome.full { break }
					if unsaved >= context.saveEvery || (unsaved > 0 && Date().timeIntervalSince(lastSave) >= context.saveAfter) {
						try await save()
						unsaved = 0
						lastSave = Date()
					}
				}
				// Stopped, or the iPod is full: the downloading and converting stop too.
				group.cancelAll()
			}
		} catch {
			await held.clear(context.sources)
			throw error
		}
		// What was downloaded or converted but didn't get copied goes.
		await held.clear(context.sources)
		outcome.stopped = handled < total && !outcome.full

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

	// MARK: - The stages ahead of the copying

	/// Downloads the items in turn, as far ahead of the copying as `room` allows, and hands them on.
	private static func fetchAll(_ plan: Plan, _ costs: [Int64], _ context: Context, _ room: Room, _ held: Held, _ out: AsyncStream<Handed<Fetched>>.Continuation) async {
		defer { out.finish() }
		let total = plan.adds.count
		for (index, add) in plan.adds.enumerated() {
			do {
				try await room.take(costs[index])
			} catch {
				return
			}
			do {
				let item = try await fetch(add, index, total, costs[index], context)
				held.hold(add.item)
				out.yield(.ready(item))
			} catch {
				await room.give(costs[index])
				// What came of a download cut short, or one that failed, goes.
				await context.sources[add.item.source]?.discard(add.item)
				if Task.isCancelled { return }
				out.yield(.failed(index: index, message: "\(add.item.title): \(error.localizedDescription)"))
			}
			context.progress(.finished(.downloading), index, total)
		}
	}

	/// Converts or merges what's downloaded, in turn, and hands it on to be copied.
	private static func prepareAll(_ fetched: AsyncStream<Handed<Fetched>>, _ total: Int, _ context: Context, _ room: Room, _ held: Held, _ out: AsyncStream<Handed<Prepared>>.Continuation) async {
		defer { out.finish() }
		for await handed in fetched {
			switch handed {
			case .failed(let index, let message):
				out.yield(.failed(index: index, message: message))
				context.progress(.finished(.converting), index, total)
			case .ready(let item):
				do {
					let ready = try await prepare(item, total, context)
					held.hold(ready.temporary)
					out.yield(.ready(ready))
				} catch {
					held.release(item.add.item, [])
					await room.give(item.cost)
					await context.sources[item.add.item.source]?.discard(item.add.item)
					if Task.isCancelled { return }
					out.yield(.failed(index: item.index, message: "\(item.add.item.title): \(error.localizedDescription)"))
				}
				context.progress(.finished(.converting), item.index, total)
			}
		}
	}

	/// How much the stages may hold on this computer at once, so downloads can run ahead without
	/// filling its disk.
	private actor Room {
		private let limit: Int64
		private let disk: URL
		private var used: Int64 = 0

		init(limit: Int64, disk: URL) {
			self.limit = limit
			self.disk = disk
		}

		/// Waits until `bytes` more fit, then counts them. With nothing else held, an item goes
		/// whatever its size: the free space was checked for the biggest before the sync started.
		func take(_ bytes: Int64) async throws {
			while used > 0, used + bytes > limit || (Syncer.freeBytes(disk) ?? .max) < bytes + Syncer.spareBytes {
				try await Task.sleep(for: .milliseconds(200))
			}
			used += bytes
		}

		func give(_ bytes: Int64) {
			used = max(0, used - bytes)
		}
	}

	/// What the stages hold on this computer that isn't on the iPod yet: downloads, by item, and
	/// conversions. Whatever is left when a sync ends goes.
	private final class Held: @unchecked Sendable {
		private let lock = NSLock()
		private var items: [String: SourceItem] = [:]
		private var files: Set<String> = []

		func hold(_ item: SourceItem) {
			lock.withLock { items[item.key] = item }
		}

		func hold(_ temporary: [String]) {
			lock.withLock { files.formUnion(temporary) }
		}

		func release(_ item: SourceItem, _ temporary: [String]) {
			lock.withLock {
				items[item.key] = nil
				files.subtract(temporary)
			}
		}

		func clear(_ sources: [SourceName: any Source]) async {
			let left = lock.withLock {
				defer {
					items = [:]
					files = []
				}
				return (items: Array(items.values), files: files)
			}
			for file in left.files { try? FileManager.default.removeItem(atPath: file) }
			for item in left.items { await sources[item.source]?.discard(item) }
		}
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

	/// The stages a plan's items go through: downloading only for items from a server,
	/// converting only for items that need it.
	static func stages(_ plan: Plan) -> [SyncProgress.Doing] {
		var stages: [SyncProgress.Doing] = []
		if plan.adds.contains(where: { isRemote($0.item) }) { stages.append(.downloading) }
		if plan.adds.contains(where: converts) { stages.append(.converting) }
		return stages + [.copying]
	}

	private static func converts(_ add: Plan.Add) -> Bool {
		if case .convert = add.decision { return true }
		return add.merge
	}

	/// Whether the item comes from a server, so it's downloaded first.
	private static func isRemote(_ item: SourceItem) -> Bool {
		item.source == .navidrome || item.source == .audiobookshelf
	}

	/// What the item takes on this computer until it's on the iPod: its download, if it comes from
	/// a server, and its conversion, if it needs one.
	private static func cost(_ add: Plan.Add) -> Int64 {
		(isRemote(add.item) ? sourceBytes(add.item) : 0) + (converts(add) ? add.bytes : 0)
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

	nonisolated private static func freeBytes(_ url: URL) -> Int64? {
		(try? FileManager.default.attributesOfFileSystem(forPath: url.path))?[.systemFreeSize].flatMap { ($0 as? NSNumber)?.int64Value }
	}

	/// Has an item's source deliver its files, and its cover.
	private static func fetch(_ add: Plan.Add, _ index: Int, _ total: Int, _ cost: Int64, _ context: Context) async throws -> Fetched {
		guard let source = context.sources[add.item.source] else { throw UserError("Its source isn't connected.") }
		if isRemote(add.item) { context.progress(.started(.downloading, add.item.title), index, total) }
		let expected = sourceBytes(add.item)
		let downloads = Pacer()
		let files = try await HTTP.$onBytes.withValue({ new in
			let arrived = downloads.add(new)
			if downloads.due() { context.progress(.advanced(.downloading, .bytes(arrived, of: max(arrived, expected))), index, total) }
		}) {
			try await source.files(for: add.item)
		}
		guard !files.isEmpty else { throw UserError("It has no audio.") }
		// A cover is a nice extra: an item without one still goes on the iPod.
		var artwork: String?
		if let dir = context.artDir { artwork = await source.artwork(for: add.item, in: dir) }
		return Fetched(index: index, add: add, cost: cost, files: files, artwork: artwork)
	}

	/// Gets a downloaded item's file ready to copy: converts or merges it, if it needs it.
	private static func prepare(_ fetched: Fetched, _ total: Int, _ context: Context) async throws -> Prepared {
		let add = fetched.add
		let index = fetched.index
		let files = fetched.files
		let first = files[0]
		let artwork = fetched.artwork
		// How much of it a conversion has done, from the seconds ffmpeg reports.
		let length = Double(durationMs(add.item)) / 1000
		let conversions = Pacer()
		let converted: @Sendable (Double) -> Void = { seconds in
			if length > 0, conversions.due() { context.progress(.advanced(.converting, .fraction(min(seconds / length, 1))), index, total) }
		}
		func converter() throws -> Converter {
			context.progress(.started(.converting, add.item.title), index, total)
			guard let converter = context.converter else { throw UserError("It needs converting, and ffmpeg isn't installed.") }
			return converter
		}
		func ready(_ addition: IpodAddition, _ temporary: [String]) -> Prepared {
			Prepared(index: index, add: add, cost: fetched.cost, addition: addition, temporary: temporary)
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
			return ready(addition, temporary)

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
			return ready(addition, temporary)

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
			return ready(addition, temporary)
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
