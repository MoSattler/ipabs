import CGpod
import Foundation

/// What an iPod is, as far as syncing cares.
public struct IpodInfo: Sendable {
	public var mountpoint: String
	/// The volume's name, which is the name the iPod was given.
	public var name: String
	public var modelNumber: String?
	public var modelName: String?
	public var generation: String?
	public var capacityGB: Double?
	public var firewireID: String?
	public var supportsArtwork: Bool
	/// Why its database can't be written, when it can't.
	public var writeBlocker: String?
	public var totalBytes: Int64
	public var freeBytes: Int64
	/// What a sync needs room for besides its files (`Space`): every file takes whole blocks
	/// of the disk; saving the database writes each new track's cover in the sizes the model
	/// shows (an album's tracks share one on newer models), and each database file anew.
	public var blockBytes: Int64 = 0
	public var coverBytes: Int64 = 0
	public var sharedCovers = false
	public var databaseBytes: Int64 = 0

	/// Who this iPod is across plug-ins and computers: its FireWire ID, else its model and name.
	public var identity: String { firewireID ?? "\(modelNumber ?? "ipod")-\(name)" }
}

/// A track on the iPod.
public struct IpodTrack: Sendable, Hashable {
	public enum Kind: String, Sendable { case music, audiobook, podcast, video }

	/// libgpod renumbers short ids on every write; the dbid stays.
	public var dbid: String
	public var title: String?
	public var artist: String?
	public var album: String?
	public var kind: Kind
	public var durationMs: Int
	public var size: Int64
	public var playCount: Int
	/// Seconds since 1970, or 0.
	public var lastPlayed: Double
	public var bookmarkMs: Int
	/// iTunes marks a podcast episode unplayed with 2 and played with 1.
	public var markUnplayed: Int
	public var podcastURL: String?
	public var hasArtwork = false
}

public struct IpodPlaylist: Sendable {
	public var name: String
	public var isMaster: Bool
	public var isPodcasts: Bool
	public var isSmart: Bool
	/// dbids, in order. Empty for the master playlist.
	public var tracks: [String]

	/// A playlist of the user's or this app's own, not one of the iPod's.
	public var isPlain: Bool { !isMaster && !isPodcasts && !isSmart }
}

/// A track to copy onto the iPod.
public struct IpodAddition: Sendable {
	public var file: String
	public var kind: Kind
	public var title: String
	public var artist: String
	public var album: String
	public var albumArtist: String
	public var genre: String?
	public var composer: String?
	public var description: String?
	public var filetype: String
	public var trackNumber = 0
	public var trackCount = 0
	public var discNumber = 1
	public var discCount = 1
	public var year = 0
	public var durationMs: Int
	public var bitrate: Int
	public var sampleRate: Int
	public var compilation = false
	public var chapters: [Chapter] = []
	public var bookmarkMs = 0
	public var played = false
	public var podcastURL: String?
	public var podcastRSS: String?
	public var releasedAt: Double = 0
	public var artwork: String?
}

/// A change to a track already on the iPod.
public struct IpodUpdate: Sendable {
	public var dbid: String
	public var bookmarkMs: Int?
	public var played: Bool?
}

/// A playlist set to exactly these tracks, in order: ones on the iPod already by dbid,
/// ones copied in the same run by their index in `adds`.
public struct IpodPlaylistChange: Sendable {
	public enum Member: Sendable {
		case existing(String)
		case added(Int)
	}

	public var name: String
	public var members: [Member]
}

public struct IpodChanges: Sendable {
	public var removes: [String] = []
	public var updates: [IpodUpdate] = []
	public var adds: [IpodAddition] = []
	public var playlists: [IpodPlaylistChange] = []
	public var removePlaylists: [String] = []

	public init() {}
}

public struct IpodResult: Sendable {
	public var removed: [String] = []
	public var updated: [String] = []
	/// Index in `adds` → the new track's dbid.
	public var added: [(index: Int, dbid: String)] = []
	public var failed: [(title: String, message: String)] = []
	public var playlists: [String] = []
	public var removedPlaylists: [String] = []
	/// The iPod filled up, so the rest wasn't copied.
	public var full = false
}

/// Reads and writes a classic iPod's database through libgpod. Every call is
/// synchronous and some take long (copying), so callers run them off the main
/// thread, one at a time (`IpodQueue`).
public enum Ipod {
	/// Mounted iPods in disk mode: volumes with an iPod_Control folder.
	public static func find(in roots: [String]) -> [(mountpoint: String, name: String)] {
		var found: [(String, String)] = []
		for root in roots {
			guard let names = try? FileManager.default.contentsOfDirectory(atPath: root) else { continue }
			for name in names.sorted() {
				let mountpoint = (root as NSString).appendingPathComponent(name)
				if FileManager.default.isDirectory((mountpoint as NSString).appendingPathComponent("iPod_Control")),
				   !found.contains(where: { $0.0 == mountpoint }) {
					found.append((mountpoint, name))
				}
			}
		}
		return found
	}

	public static func info(at mountpoint: String) -> IpodInfo {
		let device = openDevice(mountpoint)
		defer { itdb_device_free(device) }
		var info = IpodInfo(
			mountpoint: mountpoint,
			name: (mountpoint as NSString).lastPathComponent,
			supportsArtwork: itdb_device_supports_artwork(device) != 0,
			totalBytes: 0,
			freeBytes: 0
		)
		if let ipod = itdb_device_get_ipod_info(device), ipod.pointee.ipod_generation != ITDB_IPOD_GENERATION_UNKNOWN {
			info.modelNumber = string(ipod.pointee.model_number)
			info.modelName = string(itdb_info_get_ipod_model_name_string(ipod.pointee.ipod_model))
			info.generation = string(itdb_info_get_ipod_generation_string(ipod.pointee.ipod_generation))
			info.capacityGB = ipod.pointee.capacity
			info.coverBytes = info.supportsArtwork ? coverBytes(ipod.pointee.ipod_generation) : 0
			info.sharedCovers = sharesCovers(ipod.pointee.ipod_generation)
		}
		info.firewireID = sysinfo(device, "FirewireGuid")
		info.writeBlocker = writeBlocker(device, mountpoint: mountpoint)
		if let attributes = try? FileManager.default.attributesOfFileSystem(forPath: mountpoint) {
			info.totalBytes = (attributes[.systemSize] as? NSNumber)?.int64Value ?? 0
			info.freeBytes = (attributes[.systemFreeSize] as? NSNumber)?.int64Value ?? 0
		}
		var disk = statvfs()
		if statvfs(mountpoint, &disk) == 0 { info.blockBytes = Int64(disk.f_frsize) }
		info.databaseBytes = databaseBytes(mountpoint)
		return info
	}

	public static func read(at mountpoint: String) throws -> (tracks: [IpodTrack], playlists: [IpodPlaylist]) {
		let db = try parse(mountpoint)
		defer { itdb_free(db) }
		let tracks = items(db.pointee.tracks, as: Itdb_Track.self).map(trackInfo)
		let playlists = items(db.pointee.playlists, as: Itdb_Playlist.self).map { playlist in
			let master = itdb_playlist_is_mpl(playlist) != 0
			return IpodPlaylist(
				name: string(playlist.pointee.name) ?? "",
				isMaster: master,
				isPodcasts: itdb_playlist_is_podcasts(playlist) != 0,
				isSmart: playlist.pointee.is_spl != 0,
				// The master playlist lists every track; its members would only repeat them.
				tracks: master ? [] : items(playlist.pointee.members, as: Itdb_Track.self).map { dbidString($0.pointee.dbid) }
			)
		}
		return (tracks, playlists)
	}

	/// Changes the database in memory and writes it once, at the end, so an interrupted run
	/// never leaves a half-written database. Returns once everything is on the iPod itself.
	///
	/// Copying stops while `reserveBytes` are still free, for saving the database. If the save
	/// fails anyway, what was copied comes out again and the rest is saved, so no copied file
	/// is left on the iPod outside its database.
	public static func apply(_ changes: IpodChanges, at mountpoint: String, reserveBytes: Int64 = 0, progress: (Int, Int, String?) -> Void) throws -> IpodResult {
		let device = openDevice(mountpoint)
		let blocker = writeBlocker(device, mountpoint: mountpoint)
		let supportsArtwork = itdb_device_supports_artwork(device) != 0
		itdb_device_free(device)
		if let blocker { throw UserError(blocker) }

		let db = try parse(mountpoint)
		defer { itdb_free(db) }
		var result = IpodResult()
		let total = changes.removes.count + changes.updates.count + changes.adds.count
		var done = 0

		// Removals first, so their space is free for what comes in.
		for dbid in changes.removes {
			defer { done += 1 }
			guard let track = track(db, dbid) else {
				result.failed.append((dbid, "This track isn't on the iPod any more."))
				continue
			}
			progress(done, total, string(track.pointee.title))
			let file = takeString(itdb_filename_on_ipod(track))
			detach(db, track)
			if let file, insideMusicDir(mountpoint, file) { unlink(file) }
			result.removed.append(dbid)
		}

		for update in changes.updates {
			defer { done += 1 }
			guard let track = track(db, update.dbid) else {
				result.failed.append((update.dbid, "This track isn't on the iPod any more."))
				continue
			}
			if let bookmark = update.bookmarkMs { track.pointee.bookmark_time = UInt32(clamping: bookmark) }
			if let played = update.played {
				track.pointee.mark_unplayed = played ? 0x01 : 0x02
				// A play count also reads as played, so an episode marked unplayed loses it.
				if !played { track.pointee.playcount = 0 }
			}
			result.updated.append(update.dbid)
		}

		var added: [Int: UnsafeMutablePointer<Itdb_Track>] = [:]
		for (index, addition) in changes.adds.enumerated() {
			defer { done += 1 }
			progress(done, total, addition.title)
			guard let size = FileManager.default.stat(addition.file)?.size else {
				result.failed.append((addition.title, "The file to copy is missing."))
				continue
			}
			// What's copied stays; the rest doesn't fit.
			if !leavesRoom(mountpoint, size, reserveBytes) {
				result.full = true
				break
			}
			let track = newTrack(addition)
			track.pointee.size = UInt32(clamping: size)
			itdb_track_add(db, track, -1)
			itdb_playlist_add_track(itdb_playlist_mpl(db), track, -1)
			if addition.kind == .podcast { itdb_playlist_add_track(podcastsPlaylist(db), track, -1) }
			if let artwork = addition.artwork, supportsArtwork { itdb_track_set_thumbnails(track, artwork) }

			var error: UnsafeMutablePointer<GError>?
			var copied = itdb_cp_track_to_ipod(track, addition.file, &error) != 0
			let path = copied ? takeString(itdb_filename_on_ipod(track)) : nil
			var message = error.map { string($0.pointee.message) ?? "Copying failed." } ?? "Copying failed."
			let full = error.map(isNoSpace) ?? false
			if let error { g_error_free(error) }
			// The next file starts once this one is on the iPod, so progress keeps pace with the iPod.
			if let path, case let status = cgpod_flush_file(path), status != 0 {
				copied = false
				message = "It didn't finish writing to the iPod: \(String(cString: strerror(status)))"
			}
			if copied, let path {
				_ = path
				result.added.append((index, dbidString(track.pointee.dbid)))
				added[index] = track
			} else {
				result.failed.append((addition.title, message))
				detach(db, track)
				// A copy the iPod didn't take only uses up space.
				if let path, insideMusicDir(mountpoint, path) { unlink(path) }
				if full {
					result.full = true
					break
				}
			}
		}

		for change in changes.playlists where !change.name.isEmpty {
			let playlist = ensurePlaylist(db, change.name)
			while let first = playlist.pointee.members, let data = first.pointee.data {
				itdb_playlist_remove_track(playlist, data.assumingMemoryBound(to: Itdb_Track.self))
			}
			for member in change.members {
				let track: UnsafeMutablePointer<Itdb_Track>?
				switch member {
				case .existing(let dbid): track = self.track(db, dbid)
				case .added(let index): track = added[index]
				}
				if let track, itdb_playlist_contains_track(playlist, track) == 0 { itdb_playlist_add_track(playlist, track, -1) }
			}
			result.playlists.append(change.name)
		}

		for name in changes.removePlaylists {
			guard let playlist = findPlaylist(db, name) else { continue }
			itdb_playlist_remove(playlist)
			result.removedPlaylists.append(name)
		}

		progress(total, total, nil)
		let artworkBefore = artworkSizes(mountpoint)
		do {
			try save(db, mountpoint)
		} catch let failure as SaveFailure where !failure.written {
			// The database on the iPod is as it was, so the files copied for it would only take
			// up room there. Take them out and save the rest: the removed tracks' files are gone.
			for (index, track) in added {
				let path = takeString(itdb_filename_on_ipod(track))
				detach(db, track)
				if let path, insideMusicDir(mountpoint, path) { unlink(path) }
				if !failure.noRoom { result.failed.append((changes.adds[index].title, failure.message)) }
			}
			if failure.noRoom { result.full = true }
			restoreArtwork(mountpoint, before: artworkBefore)
			if added.isEmpty { throw UserError(failure.message) }
			result.added = []
			do {
				try save(db, mountpoint)
			} catch {
				throw UserError(failure.message)
			}
		} catch let failure as SaveFailure {
			throw UserError(failure.message)
		}
		return result
	}

	private struct SaveFailure: Error {
		var message: String
		/// The database was written, and only waiting for the iPod to take it failed.
		var written: Bool
		var noRoom: Bool
	}

	/// Writes the database, flushing the iPod before and after, so it's on the iPod once this returns.
	private static func save(_ db: UnsafeMutablePointer<Itdb_iTunesDB>, _ mountpoint: String) throws {
		func flushFailure(_ status: Int32, written: Bool) -> SaveFailure {
			SaveFailure(message: "Couldn't finish writing to the iPod: \(String(cString: strerror(status)))", written: written, noRoom: status == ENOSPC)
		}
		var status = cgpod_flush_volume(mountpoint)
		if status != 0 { throw flushFailure(status, written: false) }
		var error: UnsafeMutablePointer<GError>?
		if itdb_write(db, &error) == 0 {
			let message = error.map { string($0.pointee.message) ?? "unknown error" } ?? "unknown error"
			let noRoom = error.map(isNoSpace) ?? false
			if let error { g_error_free(error) }
			throw SaveFailure(message: "Couldn't save the iPod's database: \(message)", written: false, noRoom: noRoom)
		}
		status = cgpod_flush_volume(mountpoint)
		if status != 0 { throw flushFailure(status, written: true) }
	}

	private static func isNoSpace(_ error: UnsafeMutablePointer<GError>) -> Bool {
		error.pointee.domain == g_file_error_quark() && error.pointee.code == G_FILE_ERROR_NOSPC.rawValue
	}

	/// Whether copying a file this size still leaves `reserve` bytes free on the iPod.
	private static func leavesRoom(_ mountpoint: String, _ size: Int64, _ reserve: Int64) -> Bool {
		var disk = statvfs()
		// Can't tell: the copy finds out.
		guard statvfs(mountpoint, &disk) == 0, disk.f_frsize > 0 else { return true }
		let block = Int64(disk.f_frsize)
		return Int64(disk.f_bavail) * block >= (size + block - 1) / block * block + reserve
	}

	/// The sizes of the cover art files (.ithmb), by path.
	private static func artworkSizes(_ mountpoint: String) -> [String: Int64] {
		guard let dir = takeString(itdb_get_artwork_dir(mountpoint)),
		      let names = try? FileManager.default.contentsOfDirectory(atPath: dir) else { return [:] }
		var sizes: [String: Int64] = [:]
		for name in names where name.hasSuffix(".ithmb") {
			let path = (dir as NSString).appendingPathComponent(name)
			if let size = FileManager.default.stat(path)?.size { sizes[path] = size }
		}
		return sizes
	}

	/// Sets the cover art files back to their sizes before a save that failed: it left the
	/// covers it was writing in them, the last one cut short. libgpod only tidies a file that
	/// holds a whole number of covers, so it would never tidy those files again.
	private static func restoreArtwork(_ mountpoint: String, before: [String: Int64]) {
		for (path, size) in artworkSizes(mountpoint) {
			if let was = before[path] {
				if was != size { truncate(path, off_t(was)) }
			} else {
				unlink(path)
			}
		}
	}

	/// Waits until everything written to the iPod is on it, not just handed to the OS.
	public static func flush(_ mountpoint: String) throws {
		let status = cgpod_flush_volume(mountpoint)
		if status != 0 { throw UserError("Couldn't finish writing to the iPod: \(String(cString: strerror(status)))") }
	}

	/// Sets up an empty iPod database in a folder: a stand-in iPod for tests.
	public static func initStandIn(at folder: String, model: String = "MA147") throws {
		var error: UnsafeMutablePointer<GError>?
		if itdb_init_ipod(folder, model, "Test iPod", &error) == 0 {
			let message = error.map { string($0.pointee.message) ?? "" } ?? ""
			if let error { g_error_free(error) }
			throw UserError("Couldn't set up the iPod: \(message)")
		}
	}

	// MARK: - libgpod details

	private static func openDevice(_ mountpoint: String) -> OpaquePointer {
		let device = itdb_device_new()!
		itdb_device_set_mountpoint(device, mountpoint)
		itdb_device_read_sysinfo(device)
		return device
	}

	private static func parse(_ mountpoint: String) throws -> UnsafeMutablePointer<Itdb_iTunesDB> {
		var error: UnsafeMutablePointer<GError>?
		guard let db = itdb_parse(mountpoint, &error) else {
			let message = error.map { string($0.pointee.message) ?? "unknown error" } ?? "unknown error"
			if let error { g_error_free(error) }
			throw UserError("Couldn't read the iPod's database: \(message)")
		}
		return db
	}

	private enum Signing { case none, hash58, hash72, unsupported }

	private static func signing(_ generation: Itdb_IpodGeneration) -> Signing {
		switch generation {
		case ITDB_IPOD_GENERATION_CLASSIC_1, ITDB_IPOD_GENERATION_CLASSIC_2, ITDB_IPOD_GENERATION_CLASSIC_3,
		     ITDB_IPOD_GENERATION_NANO_3, ITDB_IPOD_GENERATION_NANO_4:
			.hash58
		case ITDB_IPOD_GENERATION_NANO_5:
			.hash72
		case ITDB_IPOD_GENERATION_NANO_6, ITDB_IPOD_GENERATION_TOUCH_1, ITDB_IPOD_GENERATION_TOUCH_2,
		     ITDB_IPOD_GENERATION_TOUCH_3, ITDB_IPOD_GENERATION_TOUCH_4, ITDB_IPOD_GENERATION_IPHONE_1,
		     ITDB_IPOD_GENERATION_IPHONE_2, ITDB_IPOD_GENERATION_IPHONE_3, ITDB_IPOD_GENERATION_IPHONE_4,
		     ITDB_IPOD_GENERATION_IPAD_1, ITDB_IPOD_GENERATION_MOBILE:
			.unsupported
		default:
			.none
		}
	}

	/// Why this iPod's database can't be written, or nil when it can. Writing a database for a
	/// model we can't identify, or without what its signature needs, leaves an iPod that shows no music.
	private static func writeBlocker(_ device: OpaquePointer, mountpoint: String) -> String? {
		guard let info = itdb_device_get_ipod_info(device), info.pointee.ipod_generation != ITDB_IPOD_GENERATION_UNKNOWN else {
			return "This iPod's model couldn't be identified, so its database isn't written."
		}
		switch signing(info.pointee.ipod_generation) {
		case .unsupported:
			let name = string(itdb_info_get_ipod_generation_string(info.pointee.ipod_generation)) ?? "iPod"
			return "Writing to an \(name) isn't supported yet."
		case .hash58:
			if sysinfo(device, "FirewireGuid") == nil {
				return "The iPod's FireWire ID is missing from its SysInfo file, so its database can't be signed."
			}
		case .hash72:
			let hashInfo = (mountpoint as NSString).appendingPathComponent("iPod_Control/Device/HashInfo")
			if !FileManager.default.fileExists(atPath: hashInfo) {
				return "This iPod nano needs one sync with Finder or iTunes first, to create the file its database signature needs."
			}
		case .none:
			break
		}
		return nil
	}

	/// What one cover takes on the iPod: libgpod writes it in each size the model shows, at 16
	/// bits a pixel. The sizes are libgpod 0.8.3's own (itdb_device.c), which it doesn't make public.
	private static func coverBytes(_ generation: Itdb_IpodGeneration) -> Int64 {
		switch generation {
		case ITDB_IPOD_GENERATION_PHOTO:
			2 * (56 * 56 + 140 * 140)
		case ITDB_IPOD_GENERATION_NANO_1, ITDB_IPOD_GENERATION_NANO_2:
			2 * (42 * 42 + 100 * 100)
		case ITDB_IPOD_GENERATION_VIDEO_1, ITDB_IPOD_GENERATION_VIDEO_2:
			2 * (100 * 100 + 200 * 200)
		case ITDB_IPOD_GENERATION_NANO_3, ITDB_IPOD_GENERATION_CLASSIC_1, ITDB_IPOD_GENERATION_CLASSIC_2, ITDB_IPOD_GENERATION_CLASSIC_3:
			2 * (56 * 56 + 128 * 128 + 128 * 128 + 320 * 320)
		case ITDB_IPOD_GENERATION_NANO_4:
			2 * (128 * 128 + 128 * 128 + 240 * 240 + 50 * 50 + 80 * 80 + 240 * 240)
		case ITDB_IPOD_GENERATION_NANO_5:
			2 * (128 * 128 + 80 * 80 + 240 * 240 + 50 * 50)
		default:
			0
		}
	}

	/// Whether an album's tracks share one cover (libgpod's "sparse artwork"), or each keeps
	/// a copy of its own, as on older models.
	private static func sharesCovers(_ generation: Itdb_IpodGeneration) -> Bool {
		switch generation {
		case ITDB_IPOD_GENERATION_NANO_3, ITDB_IPOD_GENERATION_NANO_4, ITDB_IPOD_GENERATION_NANO_5,
		     ITDB_IPOD_GENERATION_CLASSIC_1, ITDB_IPOD_GENERATION_CLASSIC_2, ITDB_IPOD_GENERATION_CLASSIC_3:
			true
		default:
			false
		}
	}

	/// The database files a save writes anew, each beside the old one until it replaces it.
	private static func databaseBytes(_ mountpoint: String) -> Int64 {
		[itdb_get_itunesdb_path(mountpoint), itdb_get_itunescdb_path(mountpoint), itdb_get_artworkdb_path(mountpoint)]
			.compactMap { takeString($0) }
			.reduce(0) { $0 + (FileManager.default.stat($1)?.size ?? 0) }
	}

	private static func sysinfo(_ device: OpaquePointer, _ field: String) -> String? {
		guard let value = takeString(itdb_device_get_sysinfo(device, field)), !value.isEmpty else { return nil }
		return value
	}

	private static func trackInfo(_ track: UnsafeMutablePointer<Itdb_Track>) -> IpodTrack {
		let t = track.pointee
		let media = t.mediatype
		let kind: IpodTrack.Kind =
			media & ITDB_MEDIATYPE_AUDIOBOOK.rawValue != 0 ? .audiobook
			: media & ITDB_MEDIATYPE_PODCAST.rawValue != 0 ? .podcast
			: media & (ITDB_MEDIATYPE_MOVIE.rawValue | ITDB_MEDIATYPE_MUSICVIDEO.rawValue | ITDB_MEDIATYPE_TVSHOW.rawValue) != 0 ? .video
			: .music
		return IpodTrack(
			dbid: dbidString(t.dbid),
			title: string(t.title),
			artist: string(t.artist),
			album: string(t.album),
			kind: kind,
			durationMs: Int(t.tracklen),
			size: Int64(t.size),
			playCount: Int(t.playcount),
			lastPlayed: Double(t.time_played),
			bookmarkMs: Int(t.bookmark_time),
			markUnplayed: Int(t.mark_unplayed),
			podcastURL: string(t.podcasturl),
			hasArtwork: itdb_track_has_thumbnails(track) != 0
		)
	}

	private static func newTrack(_ a: IpodAddition) -> UnsafeMutablePointer<Itdb_Track> {
		let track = itdb_track_new()!
		track.pointee.title = dup(a.title)
		track.pointee.artist = dup(a.artist)
		track.pointee.album = dup(a.album)
		track.pointee.albumartist = dup(a.albumArtist)
		track.pointee.genre = dup(a.genre)
		track.pointee.composer = dup(a.composer)
		track.pointee.description = dup(a.description)
		track.pointee.filetype = dup(a.filetype)
		track.pointee.track_nr = Int32(clamping: a.trackNumber)
		track.pointee.tracks = Int32(clamping: a.trackCount)
		track.pointee.cd_nr = Int32(clamping: a.discNumber)
		track.pointee.cds = Int32(clamping: a.discCount)
		track.pointee.year = Int32(clamping: a.year)
		track.pointee.tracklen = Int32(clamping: a.durationMs)
		track.pointee.bitrate = Int32(clamping: a.bitrate)
		track.pointee.samplerate = UInt16(clamping: a.sampleRate)
		track.pointee.bookmark_time = UInt32(clamping: a.bookmarkMs)
		track.pointee.compilation = a.compilation ? 1 : 0
		let now = time(nil)
		track.pointee.time_added = now
		track.pointee.time_modified = now
		track.pointee.time_released = time_t(a.releasedAt)
		track.pointee.visible = 1

		switch a.kind {
		case .audiobook:
			// What makes a book resume where you stopped, and stay out of shuffle.
			track.pointee.mediatype = ITDB_MEDIATYPE_AUDIOBOOK.rawValue
			track.pointee.remember_playback_position = 1
			track.pointee.skip_when_shuffling = 1
		case .podcast:
			track.pointee.mediatype = ITDB_MEDIATYPE_PODCAST.rawValue
			track.pointee.remember_playback_position = 1
			track.pointee.skip_when_shuffling = 1
			track.pointee.mark_unplayed = a.played ? 0x01 : 0x02
			track.pointee.podcasturl = dup(a.podcastURL)
			track.pointee.podcastrss = dup(a.podcastRSS)
		case .music:
			track.pointee.mediatype = ITDB_MEDIATYPE_AUDIO.rawValue
		}

		if !a.chapters.isEmpty {
			let data = itdb_chapterdata_new()
			for chapter in a.chapters {
				let title = dup(chapter.title.isEmpty ? " " : chapter.title)
				itdb_chapterdata_add_chapter(data, UInt32(clamping: chapter.startMs), title)
				g_free(title)
			}
			track.pointee.chapterdata = data
		}
		return track
	}

	private static func track(_ db: UnsafeMutablePointer<Itdb_iTunesDB>, _ dbid: String) -> UnsafeMutablePointer<Itdb_Track>? {
		guard let value = UInt64(dbid, radix: 16) else { return nil }
		return items(db.pointee.tracks, as: Itdb_Track.self).first { $0.pointee.dbid == value }
	}

	private static func podcastsPlaylist(_ db: UnsafeMutablePointer<Itdb_iTunesDB>) -> UnsafeMutablePointer<Itdb_Playlist> {
		if let podcasts = itdb_playlist_podcasts(db) { return podcasts }
		let podcasts = itdb_playlist_new("Podcasts", 0)!
		itdb_playlist_set_podcasts(podcasts)
		itdb_playlist_add(db, podcasts, -1)
		return podcasts
	}

	/// A plain playlist by name: not the master playlist, the Podcasts one or a smart one.
	private static func findPlaylist(_ db: UnsafeMutablePointer<Itdb_iTunesDB>, _ name: String) -> UnsafeMutablePointer<Itdb_Playlist>? {
		items(db.pointee.playlists, as: Itdb_Playlist.self).first { playlist in
			itdb_playlist_is_mpl(playlist) == 0 && itdb_playlist_is_podcasts(playlist) == 0 && playlist.pointee.is_spl == 0
				&& string(playlist.pointee.name) == name
		}
	}

	private static func ensurePlaylist(_ db: UnsafeMutablePointer<Itdb_iTunesDB>, _ name: String) -> UnsafeMutablePointer<Itdb_Playlist> {
		if let playlist = findPlaylist(db, name) { return playlist }
		let playlist = itdb_playlist_new(name, 0)!
		itdb_playlist_add(db, playlist, -1)
		return playlist
	}

	/// Takes a track out of every playlist and the database, and frees it.
	private static func detach(_ db: UnsafeMutablePointer<Itdb_iTunesDB>, _ track: UnsafeMutablePointer<Itdb_Track>) {
		for playlist in items(db.pointee.playlists, as: Itdb_Playlist.self) {
			while itdb_playlist_contains_track(playlist, track) != 0 { itdb_playlist_remove_track(playlist, track) }
		}
		itdb_track_remove(track)
	}

	/// True when a path lies inside the iPod's music folder: the only place this app deletes files.
	private static func insideMusicDir(_ mountpoint: String, _ path: String) -> Bool {
		guard var music = takeString(itdb_get_music_dir(mountpoint)) else { return false }
		if !music.hasSuffix("/") { music += "/" }
		return path.hasPrefix(music) && !path.contains("..")
	}

	static func dbidString(_ dbid: UInt64) -> String {
		String(format: "%016llx", dbid)
	}

	private static func items<T>(_ list: UnsafeMutablePointer<GList>?, as type: T.Type) -> [UnsafeMutablePointer<T>] {
		var result: [UnsafeMutablePointer<T>] = []
		var node = list
		while let current = node {
			if let data = current.pointee.data { result.append(data.assumingMemoryBound(to: T.self)) }
			node = current.pointee.next
		}
		return result
	}

	private static func string(_ pointer: UnsafePointer<CChar>?) -> String? {
		pointer.map { String(cString: $0) }
	}

	private static func string(_ pointer: UnsafeMutablePointer<CChar>?) -> String? {
		pointer.map { String(cString: $0) }
	}

	/// A string libgpod handed over to free.
	private static func takeString(_ pointer: UnsafeMutablePointer<CChar>?) -> String? {
		guard let pointer else { return nil }
		defer { g_free(pointer) }
		return String(cString: pointer)
	}

	private static func dup(_ text: String?) -> UnsafeMutablePointer<CChar>? {
		guard let text, !text.isEmpty else { return nil }
		return g_strdup(text)
	}
}

/// Runs iPod database work one job at a time, off the main thread.
public enum IpodQueue {
	private static let queue = DispatchQueue(label: "ipabs.ipod")

	public static func run<T: Sendable>(_ work: @escaping @Sendable () throws -> T) async throws -> T {
		try await withCheckedThrowingContinuation { continuation in
			queue.async {
				do { continuation.resume(returning: try work()) } catch { continuation.resume(throwing: error) }
			}
		}
	}
}
