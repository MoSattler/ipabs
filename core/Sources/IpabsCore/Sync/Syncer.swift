import Foundation

/// Runs a plan: gets every file ready (downloads, conversions, merged books), then changes
/// the iPod's database in one write. A sync is finished only once everything is on the
/// iPod, not just handed to the OS, which can be minutes ahead of a slow iPod.
@MainActor
enum Syncer {
	enum Stage: Sendable {
		/// Downloading and converting, before anything is copied.
		case preparing
		case copying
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
		var progress: @Sendable (Stage, Int, Int) -> Void
	}

	struct Outcome {
		var record: DeviceRecord
		var added: [Kind: Int] = [:]
		var removed = 0
		var failures: [String] = []
		/// The iPod filled up, so the rest wasn't copied.
		var full = false
	}

	private struct Prepared {
		var addition: IpodAddition
		var key: String
		var kind: Kind
		/// For a book whose source keeps your place: where both sides stand once it's on the iPod.
		var agreed: Spot?
	}

	static func run(_ plan: Plan, _ context: Context) async throws -> Outcome {
		var prepared: [Prepared] = []
		var outcome = Outcome(record: context.record)
		for (index, add) in plan.adds.enumerated() {
			context.progress(.preparing, index, plan.adds.count)
			do {
				var agreed: Spot?
				if case .audiobook(let book) = add.item, let spot = book.spot, !spot.finished {
					agreed = Spot(positionMs: add.startAt?.positionMs ?? 0, finished: false)
				}
				prepared.append(Prepared(addition: try await prepare(add, context), key: add.item.key, kind: add.item.kind, agreed: agreed))
			} catch {
				outcome.failures.append("\(add.item.title): \(error.localizedDescription)")
			}
		}

		let incoming = prepared.map {
			Space.Incoming(bytes: FileManager.default.stat($0.addition.file)?.size ?? 0, album: $0.addition.album, cover: $0.addition.artwork)
		}
		let shortfall = Space.shortfall(context.ipod, incoming, removed: plan.removes.map(\.track.size))
		if shortfall > 0 { throw UserError("It doesn't fit on the iPod: it's \(formatBytes(shortfall)) too much.") }
		// Copying stops while this much is still free, for saving the database.
		let reserve = Space.saveBytes(context.ipod, incoming)

		var record = context.record
		let mountpoint = context.ipod.mountpoint
		if !prepared.isEmpty || !plan.removes.isEmpty || !plan.updates.isEmpty || !plan.playlists.isEmpty || !plan.removePlaylists.isEmpty {
			var changes = IpodChanges()
			changes.adds = prepared.map(\.addition)
			changes.removes = plan.removes.map(\.dbid)
			changes.updates = plan.updates.map { IpodUpdate(dbid: $0.dbid, bookmarkMs: $0.bookmarkMs, played: $0.played) }
			// A playlist's tracks copied in this sync are named by their place in `adds`; one that failed is left out.
			let added = Dictionary(prepared.enumerated().map { ($1.key, $0) }, uniquingKeysWith: { first, _ in first })
			changes.playlists = plan.playlists.map { playlist in
				IpodPlaylistChange(name: playlist.name, members: playlist.members.compactMap { member in
					if let dbid = member.dbid { return .existing(dbid) }
					return added[member.key].map { .added($0) }
				})
			}
			changes.removePlaylists = plan.removePlaylists
			let progress = context.progress
			let result = try await IpodQueue.run { [changes] in
				try Ipod.apply(changes, at: mountpoint, reserveBytes: reserve) { done, total, _ in progress(done < total ? .copying : .writing, done, total) }
			}

			let now = Date().timeIntervalSince1970 * 1000
			for (index, dbid) in result.added {
				let item = prepared[index]
				record.items[dbid] = DeviceRecord.Item(key: item.key, title: item.addition.title, addedAt: now)
				if let agreed = item.agreed { record.listening[dbid] = agreed }
				outcome.added[item.kind, default: 0] += 1
			}
			for dbid in result.removed {
				record.items[dbid] = nil
				record.listening[dbid] = nil
				record.plays[dbid] = nil
			}
			let updated = Set(result.updated)
			for update in plan.updates where updated.contains(update.dbid) { record.listening[update.dbid] = update.agreed }
			for name in result.removedPlaylists { record.playlists[name] = nil }
			for name in result.playlists {
				if let playlist = plan.playlists.first(where: { $0.name == name }) { record.playlists[name] = playlist.key }
			}
			outcome.removed = result.removed.count
			outcome.failures += result.failed.map { "\($0.title): \($0.message)" }
			outcome.full = result.full
		}

		// Like the database, the record has to be on the iPod, not just in the computer's memory.
		context.progress(.writing, 0, 0)
		try await IpodQueue.run { [record] in
			try record.write(mountpoint)
			try Ipod.flush(mountpoint)
		}
		outcome.record = record
		return outcome
	}

	/// Gets one item's file ready to copy: has its source deliver it, then converts or merges it.
	private static func prepare(_ add: Plan.Add, _ context: Context) async throws -> IpodAddition {
		guard let source = context.sources[add.item.source] else { throw UserError("Its source isn't connected.") }
		let files = try await source.files(for: add.item)
		guard let first = files.first else { throw UserError("It has no audio.") }
		// A cover is a nice extra: an item without one still goes on the iPod.
		var artwork: String?
		if let dir = context.artDir { artwork = await source.artwork(for: add.item, in: dir) }
		func converter() throws -> Converter {
			guard let converter = context.converter else { throw UserError("It needs converting, and ffmpeg isn't installed.") }
			return converter
		}

		switch add.item {
		case .music(let track):
			var file = first
			var codec = track.audio.codec
			var sampleRate = track.audio.sampleRate
			if case .convert(let to, let rate, let downmix, _) = add.decision {
				file = try await converter().convert(first, signature: "\(track.size):\(track.modified)", codec: to, sampleRate: rate, downmix: downmix, spoken: false, channels: track.audio.channels)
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
			return addition

		case .audiobook(let book):
			var file = first
			var codec = book.audio.codec
			var chapters = book.chapters
			var durationMs = book.durationMs
			if add.merge {
				let merged = try await converter().mergeBook(files, title: book.title, author: book.author, signature: book.signature, channels: book.audio.channels, fileTitles: book.fileTitles, known: book.chapters)
				file = merged.path
				codec = "aac"
				chapters = merged.chapters
				if merged.durationMs > 0 { durationMs = merged.durationMs }
			} else if case .convert(let to, let rate, let downmix, _) = add.decision {
				file = try await converter().convert(first, signature: book.signature, codec: to, sampleRate: rate, downmix: downmix, spoken: true, channels: book.audio.channels)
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
			return addition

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
			return addition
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
