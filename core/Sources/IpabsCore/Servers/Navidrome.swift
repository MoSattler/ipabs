import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// The parts of the Subsonic API (as Navidrome serves it) ipabs uses. Requests sign
/// in with an API key (Navidrome 0.65 and later), so the user's password is never
/// needed. Each request is a form post, which keeps the key out of addresses and
/// server logs.
public struct NavidromeClient: Sendable {
	public let address: URL
	let apiKey: String

	public init(url: String, apiKey: String) throws {
		address = try HTTP.serverAddress(url)
		self.apiKey = apiKey
	}

	public var host: String { address.host ?? address.absoluteString }

	struct Song: Decodable {
		var id: String
		var title: String?
		var album: String?
		var albumId: String?
		var artist: String?
		var displayAlbumArtist: String?
		var albumArtists: [Artist]?
		var displayComposer: String?
		var track: Int?
		var discNumber: Int?
		var year: Int?
		var genre: String?
		var coverArt: String?
		var size: Int64?
		var suffix: String?
		var duration: Double?
		var bitRate: Int?
		var samplingRate: Int?
		var bitDepth: Int?
		var channelCount: Int?
		var created: String?
		var isVideo: Bool?

		struct Artist: Decodable { var name: String }
	}

	struct PlaylistEntry: Decodable {
		var id: String
		var name: String
	}

	private struct Envelope<T: Decodable>: Decodable {
		var response: T

		enum CodingKeys: String, CodingKey { case response = "subsonic-response" }
	}

	private struct Status: Decodable {
		var status: String
		var error: Failure?

		struct Failure: Decodable {
			var code: Int?
			var message: String?
		}
	}

	private func form(_ fields: [String: String]) -> [String: String] {
		fields.merging(["apiKey": apiKey, "v": "1.16.1", "c": "ipabs", "f": "json"]) { a, _ in a }
	}

	private func call<T: Decodable>(_ method: String, _ fields: [String: String] = [:], as type: T.Type) async throws -> T {
		let request = HTTP.request(address.appendingPathComponent("rest/\(method)"), method: "POST", form: form(fields))
		let (data, response) = try await HTTP.data(request)
		guard (200..<300).contains(response.statusCode) else { throw UserError("\(host) answered \(response.statusCode).") }
		guard let status = try? JSONDecoder().decode(Envelope<Status>.self, from: data).response else {
			throw UserError("\(host) didn't answer like a Navidrome server.")
		}
		if status.status != "ok" {
			switch status.error?.code {
			case 44: throw UserError("Navidrome didn't accept that API key. It may have been revoked.")
			case 42, 10: throw UserError("This Navidrome doesn't take API keys yet. Update it to 0.65 or later.")
			default: throw UserError(status.error?.message.map { "Navidrome said: \($0)" } ?? "Navidrome refused.")
			}
		}
		do {
			return try JSONDecoder().decode(Envelope<T>.self, from: data).response
		} catch {
			throw UserError("\(host) didn't answer like a Navidrome server.")
		}
	}

	/// Who the key belongs to.
	public func username() async throws -> String {
		struct Answer: Decodable { var tokenInfo: Info?; struct Info: Decodable { var username: String? } }
		guard let name = try await call("tokenInfo", as: Answer.self).tokenInfo?.username else {
			throw UserError("\(host) didn't answer like a Navidrome server.")
		}
		return name
	}

	/// Every song, a page at a time. An empty search lists everything.
	func songs() async throws -> [Song] {
		struct Answer: Decodable { var searchResult3: Result?; struct Result: Decodable { var song: [Song]? } }
		var songs: [Song] = []
		let pageSize = 500
		var offset = 0
		while true {
			let page = try await call("search3", ["query": "", "songCount": "\(pageSize)", "songOffset": "\(offset)", "albumCount": "0", "artistCount": "0"], as: Answer.self).searchResult3?.song ?? []
			songs += page
			if page.count < pageSize { break }
			offset += pageSize
		}
		return songs
	}

	func playlists() async throws -> [PlaylistEntry] {
		struct Answer: Decodable { var playlists: List?; struct List: Decodable { var playlist: [PlaylistEntry]? } }
		return try await call("getPlaylists", as: Answer.self).playlists?.playlist ?? []
	}

	func playlist(_ id: String) async throws -> [Song] {
		struct Answer: Decodable { var playlist: List?; struct List: Decodable { var entry: [Song]? } }
		return try await call("getPlaylist", ["id": id], as: Answer.self).playlist?.entry ?? []
	}

	func starred() async throws -> [Song] {
		struct Answer: Decodable { var starred2: List?; struct List: Decodable { var song: [Song]? } }
		return try await call("getStarred2", as: Answer.self).starred2?.song ?? []
	}

	/// The song's original file, as it is on the server.
	func download(_ id: String, to path: URL) async throws {
		try await HTTP.download(HTTP.request(address.appendingPathComponent("rest/download"), method: "POST", form: form(["id": id, "format": "raw"])), to: path)
	}

	func cover(_ id: String, to path: URL) async throws {
		try await HTTP.download(HTTP.request(address.appendingPathComponent("rest/getCoverArt"), method: "POST", form: form(["id": id, "size": "600"])), to: path)
	}

	/// Records a play that ended at `time`.
	func scrobble(_ id: String, at time: Date) async throws {
		struct Empty: Decodable {}
		_ = try await call("scrobble", ["id": id, "time": "\(Int(time.timeIntervalSince1970 * 1000))", "submission": "true"], as: Empty.self)
	}
}

/// Music from a Navidrome server: its songs and playlists, with its starred tracks as
/// a "Starred" playlist. Plays on the iPod go back as scrobbles.
public actor NavidromeSource: Source {
	public nonisolated let name = SourceName.navidrome
	public nonisolated let takesPlays = true
	private let client: NavidromeClient
	private let cacheDir: URL
	private var listing: Listing

	struct Listing: Codable {
		var tracks: [Track] = []
		var playlists: [LibraryPlaylist] = []
	}

	init(client: NavidromeClient, cacheDir: URL) {
		self.client = client
		self.cacheDir = cacheDir
		// What it listed last time, until the server answers.
		listing = JSONFile.read(Listing.self, from: cacheDir.appendingPathComponent("listing.json")) ?? Listing()
	}

	public func catalog() -> Catalog {
		Catalog(tracks: listing.tracks, playlists: listing.playlists)
	}

	static func key(_ songID: String) -> String { "track:navidrome:\(songID)" }

	public func refresh() async throws {
		let songs = try await client.songs().filter { $0.isVideo != true }
		let known = Set(songs.map(\.id))
		func keys(_ entries: [NavidromeClient.Song]) -> [String] { entries.filter { known.contains($0.id) }.map { Self.key($0.id) } }

		var playlists: [LibraryPlaylist] = []
		let starred = keys(try await client.starred())
		if !starred.isEmpty {
			playlists.append(LibraryPlaylist(id: "navidrome-starred", key: "playlist:navidrome:starred", source: .navidrome, name: "Starred", trackKeys: starred))
		}
		for playlist in try await client.playlists() {
			playlists.append(LibraryPlaylist(
				id: "navidrome-\(playlist.id)",
				key: "playlist:navidrome:\(playlist.id)",
				source: .navidrome,
				name: playlist.name,
				trackKeys: keys(try await client.playlist(playlist.id))
			))
		}
		listing = Listing(tracks: songs.map(Self.track), playlists: playlists)
		try? JSONFile.write(listing, to: cacheDir.appendingPathComponent("listing.json"))
	}

	/// A song as a track. The API doesn't name codecs, so they come from the file type:
	/// an .m4a with a bit depth is Apple Lossless, without one AAC.
	static func track(_ song: NavidromeClient.Song) -> Track {
		let suffix = (song.suffix ?? "").lowercased()
		let lossless = ["flac", "alac", "wav", "aif", "aiff", "ape", "wv"].contains(suffix) || (suffix == "m4a" && (song.bitDepth ?? 0) > 0)
		let codec: String = switch suffix {
		case "m4a", "mp4", "aac": lossless ? "alac" : "aac"
		case "wav", "aif", "aiff": "pcm_s16le"
		case "ogg", "oga": "vorbis"
		default: suffix
		}
		let artist = song.artist?.trimmingCharacters(in: .whitespaces).nilIfEmpty ?? "Unknown Artist"
		let albumArtist = song.displayAlbumArtist?.trimmingCharacters(in: .whitespaces).nilIfEmpty
			?? song.albumArtists?.map(\.name).joined(separator: ", ").nilIfEmpty
			?? artist
		let album = song.album?.trimmingCharacters(in: .whitespaces).nilIfEmpty ?? "Unknown Album"
		let durationMs = Int(((song.duration ?? 0) * 1000).rounded())
		return Track(
			key: key(song.id),
			source: .navidrome,
			path: song.id,
			size: song.size ?? 0,
			modified: ISO8601DateFormatter().date(from: song.created ?? "")?.timeIntervalSince1970 ?? 0,
			title: song.title?.trimmingCharacters(in: .whitespaces).nilIfEmpty ?? "Untitled",
			artist: artist,
			album: album,
			albumArtist: albumArtist,
			albumID: "album:navidrome:\(song.albumId ?? shortHash("\(albumArtist)\u{0}\(album)"))",
			genre: song.genre,
			composer: song.displayComposer?.nilIfEmpty,
			trackNumber: song.track,
			trackCount: nil,
			discNumber: song.discNumber,
			discCount: nil,
			year: song.year,
			compilation: false,
			audio: AudioInfo(
				codec: codec,
				container: suffix == "aif" ? "aiff" : suffix,
				sampleRate: song.samplingRate ?? 44100,
				bitsPerSample: song.bitDepth.flatMap { $0 > 0 ? $0 : nil },
				channels: song.channelCount ?? 2,
				bitrate: song.bitRate ?? 0,
				durationMs: durationMs,
				lossless: lossless
			),
			coverID: song.coverArt
		)
	}

	private func download(_ track: Track) -> URL {
		cacheDir.appendingPathComponent("songs/\(shortHash(track.path)).\(track.audio.container.isEmpty ? "audio" : track.audio.container)")
	}

	public func discard(_ item: SourceItem) async {
		if case .music(let track) = item { try? FileManager.default.removeItem(at: download(track)) }
	}

	/// Downloads a song's original file into the cache, until it's on the iPod.
	public func files(for item: SourceItem) async throws -> [String] {
		guard case .music(let track) = item else { throw UserError("Navidrome brings music.") }
		let path = download(track)
		if !FileManager.default.fileExists(atPath: path.path) {
			try await client.download(track.path, to: path)
			if Self.looksLikeError(path.path) {
				try? FileManager.default.removeItem(at: path)
				throw UserError("Navidrome didn't hand over the file.")
			}
		}
		return [path.path]
	}

	public func artwork(for item: SourceItem, in dir: URL) async -> String? {
		guard case .music(let track) = item else { return nil }
		let path = dir.appendingPathComponent("navidrome-\(track.albumID.replacingOccurrences(of: ":", with: "-")).jpg")
		if FileManager.default.fileExists(atPath: path.path) { return path.path }
		if (try? await client.cover(track.coverID ?? track.path, to: path)) != nil, !Self.looksLikeError(path.path) { return path.path }
		try? FileManager.default.removeItem(at: path)
		return nil
	}

	/// Sends new plays as scrobbles, spaced out by the track's length so each counts.
	public func savePlays(_ count: Int, lastPlayedAt: Date, for track: Track) async throws {
		for index in 0..<count {
			let gap = Double(max(track.audio.durationMs, 1000)) / 1000 * Double(index)
			try await client.scrobble(track.path, at: lastPlayedAt.addingTimeInterval(-gap))
		}
	}

	/// A server error answers a download with a short JSON or XML document instead of the file.
	static func looksLikeError(_ path: String) -> Bool {
		guard let handle = FileHandle(forReadingAtPath: path) else { return true }
		defer { try? handle.close() }
		let head = String(decoding: handle.readData(ofLength: 32), as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
		return head.hasPrefix("{\"subsonic-response\"") || head.hasPrefix("<?xml") || head.hasPrefix("<subsonic-response")
	}
}

extension String {
	var nilIfEmpty: String? { isEmpty ? nil : self }
}
