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
	public var flags: KindFlags

	/// What the iPod files the track under, from its media type.
	public var kind: Kind {
		let media = flags.mediatype
		return media & ITDB_MEDIATYPE_AUDIOBOOK.rawValue != 0 ? .audiobook
			: media & ITDB_MEDIATYPE_PODCAST.rawValue != 0 ? .podcast
			: media & (ITDB_MEDIATYPE_MOVIE.rawValue | ITDB_MEDIATYPE_MUSICVIDEO.rawValue | ITDB_MEDIATYPE_TVSHOW.rawValue) != 0 ? .video
			: .music
	}
}

/// The track fields that make the iPod treat a track as its kind, set as gtkpod and libgpod's
/// own bindings set them: books and episodes resume where you stopped and stay out of shuffle,
/// and episodes are listed under their show in Podcasts.
public struct KindFlags: Sendable, Hashable {
	public var mediatype: UInt32
	public var skipWhenShuffling: UInt8
	public var rememberPlaybackPosition: UInt8
	/// 1 for a podcast episode, else 0. A show whose episodes lack it is missing from the iPod's Podcasts menu.
	public var flag4: UInt8
}

extension KindFlags {
	public init(_ kind: Kind) {
		switch kind {
		case .music:
			self.init(mediatype: ITDB_MEDIATYPE_AUDIO.rawValue, skipWhenShuffling: 0, rememberPlaybackPosition: 0, flag4: 0)
		case .audiobook:
			self.init(mediatype: ITDB_MEDIATYPE_AUDIOBOOK.rawValue, skipWhenShuffling: 1, rememberPlaybackPosition: 1, flag4: 0)
		case .podcast:
			self.init(mediatype: ITDB_MEDIATYPE_PODCAST.rawValue, skipWhenShuffling: 1, rememberPlaybackPosition: 1, flag4: 1)
		}
	}

	init(of track: Itdb_Track) {
		self.init(mediatype: track.mediatype, skipWhenShuffling: track.skip_when_shuffling, rememberPlaybackPosition: track.remember_playback_position, flag4: track.flag4)
	}

	func set(on track: UnsafeMutablePointer<Itdb_Track>) {
		track.pointee.mediatype = mediatype
		track.pointee.skip_when_shuffling = skipWhenShuffling
		track.pointee.remember_playback_position = rememberPlaybackPosition
		track.pointee.flag4 = flag4
	}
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
	/// Sets the track's flags to those of this kind.
	public var kind: Kind?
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
		let session = try IpodSession(at: mountpoint)
		var result = IpodResult()
		let total = changes.removes.count + changes.updates.count + changes.adds.count
		var done = 0

		// Removals first, so their space is free for what comes in.
		for dbid in changes.removes {
			progress(done, total, nil)
			done += 1
			if let problem = session.remove(dbid) { result.failed.append((dbid, problem)) } else { result.removed.append(dbid) }
		}
		for update in changes.updates {
			done += 1
			if session.update(update) { result.updated.append(update.dbid) } else { result.failed.append((update.dbid, "This track isn't on the iPod any more.")) }
		}
		var added: [Int: String] = [:]
		for (index, addition) in changes.adds.enumerated() {
			progress(done, total, addition.title)
			done += 1
			switch session.add(addition, keepingFree: reserveBytes) {
			case .added(let dbid):
				result.added.append((index, dbid))
				added[index] = dbid
			case .failed(let message):
				result.failed.append((addition.title, message))
			case .full:
				result.full = true
			}
			// What's copied stays; the rest doesn't fit.
			if result.full { break }
		}
		for change in changes.playlists where !change.name.isEmpty {
			session.setPlaylist(change.name, to: change.members.compactMap { member in
				switch member {
				case .existing(let dbid): dbid
				case .added(let index): added[index]
				}
			})
			result.playlists.append(change.name)
		}
		for name in changes.removePlaylists where session.removePlaylist(name) { result.removedPlaylists.append(name) }

		progress(total, total, nil)
		let saved = try session.save()
		if !saved.takenOut.isEmpty {
			let takenOut = Set(saved.takenOut)
			if !saved.noRoom {
				for (index, dbid) in result.added where takenOut.contains(dbid) { result.failed.append((changes.adds[index].title, saved.message ?? "")) }
			}
			result.added.removeAll { takenOut.contains($0.dbid) }
			if saved.noRoom { result.full = true }
		}
		return result
	}

	fileprivate struct SaveFailure: Error {
		var message: String
		/// The database was written, and only waiting for the iPod to take it failed.
		var written: Bool
		var noRoom: Bool
	}

	/// Writes the database, flushing the iPod before and after, so it's on the iPod once this returns.
	fileprivate static func save(_ db: UnsafeMutablePointer<Itdb_iTunesDB>, _ mountpoint: String) throws {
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

	fileprivate static func isNoSpace(_ error: UnsafeMutablePointer<GError>) -> Bool {
		error.pointee.domain == g_file_error_quark() && error.pointee.code == G_FILE_ERROR_NOSPC.rawValue
	}

	/// Whether copying a file this size still leaves `reserve` bytes free on the iPod.
	fileprivate static func leavesRoom(_ mountpoint: String, _ size: Int64, _ reserve: Int64) -> Bool {
		var disk = statvfs()
		// Can't tell: the copy finds out.
		guard statvfs(mountpoint, &disk) == 0, disk.f_frsize > 0 else { return true }
		let block = Int64(disk.f_frsize)
		return Int64(disk.f_bavail) * block >= (size + block - 1) / block * block + reserve
	}

	/// The sizes of the cover art files (.ithmb), by path.
	fileprivate static func artworkSizes(_ mountpoint: String) -> [String: Int64] {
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
	fileprivate static func restoreArtwork(_ mountpoint: String, before: [String: Int64]) {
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

	fileprivate static func openDevice(_ mountpoint: String) -> OpaquePointer {
		let device = itdb_device_new()!
		itdb_device_set_mountpoint(device, mountpoint)
		itdb_device_read_sysinfo(device)
		return device
	}

	fileprivate static func parse(_ mountpoint: String) throws -> UnsafeMutablePointer<Itdb_iTunesDB> {
		var error: UnsafeMutablePointer<GError>?
		guard let db = itdb_parse(mountpoint, &error) else {
			let message = error.map { string($0.pointee.message) ?? "unknown error" } ?? "unknown error"
			if let error { g_error_free(error) }
			throw UserError("Couldn't read the iPod's database: \(message)")
		}
		return db
	}

	fileprivate enum Signing { case none, hash58, hash72, unsupported }

	fileprivate static func signing(_ generation: Itdb_IpodGeneration) -> Signing {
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
	fileprivate static func writeBlocker(_ device: OpaquePointer, mountpoint: String) -> String? {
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
	fileprivate static func coverBytes(_ generation: Itdb_IpodGeneration) -> Int64 {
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
	fileprivate static func sharesCovers(_ generation: Itdb_IpodGeneration) -> Bool {
		switch generation {
		case ITDB_IPOD_GENERATION_NANO_3, ITDB_IPOD_GENERATION_NANO_4, ITDB_IPOD_GENERATION_NANO_5,
		     ITDB_IPOD_GENERATION_CLASSIC_1, ITDB_IPOD_GENERATION_CLASSIC_2, ITDB_IPOD_GENERATION_CLASSIC_3:
			true
		default:
			false
		}
	}

	/// The database files a save writes anew, each beside the old one until it replaces it.
	fileprivate static func databaseBytes(_ mountpoint: String) -> Int64 {
		[itdb_get_itunesdb_path(mountpoint), itdb_get_itunescdb_path(mountpoint), itdb_get_artworkdb_path(mountpoint)]
			.compactMap { takeString($0) }
			.reduce(0) { $0 + (FileManager.default.stat($1)?.size ?? 0) }
	}

	fileprivate static func sysinfo(_ device: OpaquePointer, _ field: String) -> String? {
		guard let value = takeString(itdb_device_get_sysinfo(device, field)), !value.isEmpty else { return nil }
		return value
	}

	fileprivate static func trackInfo(_ track: UnsafeMutablePointer<Itdb_Track>) -> IpodTrack {
		let t = track.pointee
		return IpodTrack(
			dbid: dbidString(t.dbid),
			title: string(t.title),
			artist: string(t.artist),
			album: string(t.album),
			durationMs: Int(t.tracklen),
			size: Int64(t.size),
			playCount: Int(t.playcount),
			lastPlayed: Double(t.time_played),
			bookmarkMs: Int(t.bookmark_time),
			markUnplayed: Int(t.mark_unplayed),
			podcastURL: string(t.podcasturl),
			hasArtwork: itdb_track_has_thumbnails(track) != 0,
			flags: KindFlags(of: t)
		)
	}

	fileprivate static func newTrack(_ a: IpodAddition) -> UnsafeMutablePointer<Itdb_Track> {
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

		KindFlags(a.kind).set(on: track)
		if a.kind == .podcast {
			track.pointee.mark_unplayed = a.played ? 0x01 : 0x02
			track.pointee.podcasturl = dup(a.podcastURL)
			track.pointee.podcastrss = dup(a.podcastRSS)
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

	fileprivate static func track(_ db: UnsafeMutablePointer<Itdb_iTunesDB>, _ dbid: String) -> UnsafeMutablePointer<Itdb_Track>? {
		guard let value = UInt64(dbid, radix: 16) else { return nil }
		return items(db.pointee.tracks, as: Itdb_Track.self).first { $0.pointee.dbid == value }
	}

	fileprivate static func podcastsPlaylist(_ db: UnsafeMutablePointer<Itdb_iTunesDB>) -> UnsafeMutablePointer<Itdb_Playlist> {
		if let podcasts = itdb_playlist_podcasts(db) { return podcasts }
		let podcasts = itdb_playlist_new("Podcasts", 0)!
		itdb_playlist_set_podcasts(podcasts)
		itdb_playlist_add(db, podcasts, -1)
		return podcasts
	}

	/// A plain playlist by name: not the master playlist, the Podcasts one or a smart one.
	fileprivate static func findPlaylist(_ db: UnsafeMutablePointer<Itdb_iTunesDB>, _ name: String) -> UnsafeMutablePointer<Itdb_Playlist>? {
		items(db.pointee.playlists, as: Itdb_Playlist.self).first { playlist in
			itdb_playlist_is_mpl(playlist) == 0 && itdb_playlist_is_podcasts(playlist) == 0 && playlist.pointee.is_spl == 0
				&& string(playlist.pointee.name) == name
		}
	}

	fileprivate static func ensurePlaylist(_ db: UnsafeMutablePointer<Itdb_iTunesDB>, _ name: String) -> UnsafeMutablePointer<Itdb_Playlist> {
		if let playlist = findPlaylist(db, name) { return playlist }
		let playlist = itdb_playlist_new(name, 0)!
		itdb_playlist_add(db, playlist, -1)
		return playlist
	}

	/// Takes a track out of every playlist and the database, and frees it.
	fileprivate static func detach(_ db: UnsafeMutablePointer<Itdb_iTunesDB>, _ track: UnsafeMutablePointer<Itdb_Track>) {
		for playlist in items(db.pointee.playlists, as: Itdb_Playlist.self) {
			while itdb_playlist_contains_track(playlist, track) != 0 { itdb_playlist_remove_track(playlist, track) }
		}
		itdb_track_remove(track)
	}

	/// True when a path lies inside the iPod's music folder: the only place this app deletes files.
	fileprivate static func insideMusicDir(_ mountpoint: String, _ path: String) -> Bool {
		guard var music = takeString(itdb_get_music_dir(mountpoint)) else { return false }
		if !music.hasSuffix("/") { music += "/" }
		return path.hasPrefix(music) && !path.contains("..")
	}

	static func dbidString(_ dbid: UInt64) -> String {
		String(format: "%016llx", dbid)
	}

	fileprivate static func items<T>(_ list: UnsafeMutablePointer<GList>?, as type: T.Type) -> [UnsafeMutablePointer<T>] {
		var result: [UnsafeMutablePointer<T>] = []
		var node = list
		while let current = node {
			if let data = current.pointee.data { result.append(data.assumingMemoryBound(to: T.self)) }
			node = current.pointee.next
		}
		return result
	}

	fileprivate static func string(_ pointer: UnsafePointer<CChar>?) -> String? {
		pointer.map { String(cString: $0) }
	}

	fileprivate static func string(_ pointer: UnsafeMutablePointer<CChar>?) -> String? {
		pointer.map { String(cString: $0) }
	}

	/// A string libgpod handed over to free.
	fileprivate static func takeString(_ pointer: UnsafeMutablePointer<CChar>?) -> String? {
		guard let pointer else { return nil }
		defer { g_free(pointer) }
		return String(cString: pointer)
	}

	fileprivate static func dup(_ text: String?) -> UnsafeMutablePointer<CChar>? {
		guard let text, !text.isEmpty else { return nil }
		return g_strdup(text)
	}
}

/// The iPod's database, open while a sync changes it: tracks come off, places move, and
/// tracks are copied one at a time as they're ready. `save()` writes the database; a long
/// sync saves now and then, so an interrupted one keeps what it copied. Every call runs on
/// `IpodQueue`.
public final class IpodSession: @unchecked Sendable {
	public enum Copy: Sendable {
		case added(dbid: String)
		case failed(String)
		/// No room left for it, past what saving the database needs.
		case full
	}

	public struct Saved: Sendable {
		/// Tracks copied since the last save that had to come out again, because the save failed.
		public var takenOut: [String] = []
		/// It failed for lack of room.
		public var noRoom = false
		public var message: String?
	}

	public let mountpoint: String
	private let db: UnsafeMutablePointer<Itdb_iTunesDB>
	private let supportsArtwork: Bool
	/// Tracks copied since the last save: a save that fails takes them out again.
	private var unsaved: [(dbid: String, track: UnsafeMutablePointer<Itdb_Track>)] = []

	public init(at mountpoint: String) throws {
		let device = Ipod.openDevice(mountpoint)
		let blocker = Ipod.writeBlocker(device, mountpoint: mountpoint)
		let artwork = itdb_device_supports_artwork(device) != 0
		itdb_device_free(device)
		if let blocker { throw UserError(blocker) }
		self.mountpoint = mountpoint
		supportsArtwork = artwork
		db = try Ipod.parse(mountpoint)
	}

	deinit {
		itdb_free(db)
	}

	/// Takes one of the iPod's tracks off, file and all. Nil, or why it couldn't.
	public func remove(_ dbid: String) -> String? {
		guard let track = Ipod.track(db, dbid) else { return "This track isn't on the iPod any more." }
		let file = Ipod.takeString(itdb_filename_on_ipod(track))
		Ipod.detach(db, track)
		if let file, Ipod.insideMusicDir(mountpoint, file) { unlink(file) }
		return nil
	}

	/// Moves where you are in a track, marks an episode played, or sets a track's kind flags.
	/// False when the track is gone.
	public func update(_ update: IpodUpdate) -> Bool {
		guard let track = Ipod.track(db, update.dbid) else { return false }
		if let kind = update.kind { KindFlags(kind).set(on: track) }
		if let bookmark = update.bookmarkMs { track.pointee.bookmark_time = UInt32(clamping: bookmark) }
		if let played = update.played {
			track.pointee.mark_unplayed = played ? 0x01 : 0x02
			// A play count also reads as played, so an episode marked unplayed loses it.
			if !played { track.pointee.playcount = 0 }
		}
		return true
	}

	/// Copies a track onto the iPod, as long as `reserve` bytes stay free for saving the database.
	/// `progress` hears how many bytes of it are across, of how many.
	public func add(_ addition: IpodAddition, keepingFree reserve: Int64, progress: ((Int64, Int64) -> Void)? = nil) -> Copy {
		guard let size = FileManager.default.stat(addition.file)?.size else { return .failed("The file to copy is missing.") }
		if !Ipod.leavesRoom(mountpoint, size, reserve) { return .full }
		let track = Ipod.newTrack(addition)
		track.pointee.size = UInt32(clamping: size)
		itdb_track_add(db, track, -1)
		itdb_playlist_add_track(itdb_playlist_mpl(db), track, -1)
		if addition.kind == .podcast { itdb_playlist_add_track(Ipod.podcastsPlaylist(db), track, -1) }
		if let artwork = addition.artwork, supportsArtwork { itdb_track_set_thumbnails(track, artwork) }

		var error: UnsafeMutablePointer<GError>?
		var copied = false
		var message = "Copying failed."
		var noRoom = false
		// libgpod's itdb_cp_track_to_ipod, in its three steps, with the copy itself here so it can tell how far it is.
		if let dest = itdb_cp_get_dest_filename(track, nil, addition.file, &error) {
			let failure = copyFile(addition.file, to: dest, size: size, progress: progress)
			if failure == 0 {
				copied = itdb_cp_finalize(track, nil, dest, &error) != nil
				if !copied { unlink(dest) }
			} else {
				noRoom = failure == ENOSPC
				message = "Copying failed: \(String(cString: strerror(failure)))."
			}
			g_free(dest)
		}
		let path = copied ? Ipod.takeString(itdb_filename_on_ipod(track)) : nil
		if let error {
			message = Ipod.string(error.pointee.message) ?? message
			if Ipod.isNoSpace(error) { noRoom = true }
			g_error_free(error)
		}
		// The next file starts once this one is on the iPod, so progress keeps pace with the iPod.
		if let path, case let status = cgpod_flush_file(path), status != 0 {
			copied = false
			message = "It didn't finish writing to the iPod: \(String(cString: strerror(status)))"
		}
		if copied {
			let dbid = Ipod.dbidString(track.pointee.dbid)
			unsaved.append((dbid, track))
			return .added(dbid: dbid)
		}
		Ipod.detach(db, track)
		// A copy the iPod didn't take only uses up space.
		if let path, Ipod.insideMusicDir(mountpoint, path) { unlink(path) }
		return noRoom ? .full : .failed(message)
	}

	/// Sets a playlist to exactly these tracks, in order, making it if need be.
	public func setPlaylist(_ name: String, to dbids: [String]) {
		let playlist = Ipod.ensurePlaylist(db, name)
		while let first = playlist.pointee.members, let data = first.pointee.data {
			itdb_playlist_remove_track(playlist, data.assumingMemoryBound(to: Itdb_Track.self))
		}
		for dbid in dbids {
			if let track = Ipod.track(db, dbid), itdb_playlist_contains_track(playlist, track) == 0 { itdb_playlist_add_track(playlist, track, -1) }
		}
	}

	/// False when there's no such playlist.
	public func removePlaylist(_ name: String) -> Bool {
		guard let playlist = Ipod.findPlaylist(db, name) else { return false }
		itdb_playlist_remove(playlist)
		return true
	}

	/// Writes the database and waits until it's on the iPod. When that fails before anything
	/// was written, the tracks copied since the last save come out again and the rest is saved.
	/// Throws when even that fails.
	public func save() throws -> Saved {
		let artworkBefore = Ipod.artworkSizes(mountpoint)
		do {
			try Ipod.save(db, mountpoint)
			unsaved = []
			return Saved()
		} catch let failure as Ipod.SaveFailure where !failure.written {
			let takenOut = unsaved.map(\.dbid)
			for (_, track) in unsaved {
				let path = Ipod.takeString(itdb_filename_on_ipod(track))
				Ipod.detach(db, track)
				if let path, Ipod.insideMusicDir(mountpoint, path) { unlink(path) }
			}
			unsaved = []
			Ipod.restoreArtwork(mountpoint, before: artworkBefore)
			if takenOut.isEmpty { throw UserError(failure.message) }
			do {
				try Ipod.save(db, mountpoint)
			} catch {
				throw UserError(failure.message)
			}
			return Saved(takenOut: takenOut, noRoom: failure.noRoom, message: failure.message)
		} catch let failure as Ipod.SaveFailure {
			throw UserError(failure.message)
		}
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

/// Copies a file in 4 MB blocks, as libgpod's itdb_cp does, telling `progress` how many bytes
/// are across. Returns 0, or the errno it stopped at; what it wrote by then is deleted. It lives
/// out here so `read` is the C library's, not Ipod's.
private func copyFile(_ from: String, to: UnsafePointer<CChar>, size: Int64, progress: ((Int64, Int64) -> Void)?) -> Int32 {
	let input = open(from, O_RDONLY)
	guard input >= 0 else { return errno }
	defer { close(input) }
	let output = open(to, O_CREAT | O_WRONLY | O_TRUNC, 0o777)
	guard output >= 0 else { return errno }
	let block = 4 * 1024 * 1024
	let buffer = UnsafeMutableRawPointer.allocate(byteCount: block, alignment: 16)
	defer { buffer.deallocate() }
	var failure: Int32 = 0
	var across: Int64 = 0
	while true {
		let count = read(input, buffer, block)
		if count < 0 { failure = errno; break }
		if count == 0 { break }
		let written = write(output, buffer, count)
		if written != count {
			failure = written < 0 ? errno : ENOSPC
			break
		}
		across += Int64(count)
		progress?(across, size)
	}
	if close(output) != 0, failure == 0 { failure = errno }
	if failure != 0 { unlink(to) }
	return failure
}
