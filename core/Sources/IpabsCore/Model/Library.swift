import Foundation

/// The sources the app knows. Library keys and record entries name them.
public enum SourceName: String, Codable, Sendable {
	case musicFolders = "music-folders"
	case audiobookFolders = "audiobook-folders"
	case navidrome
	case audiobookshelf
}

extension SourceName {
	/// What the user calls it.
	public var title: String {
		switch self {
		case .musicFolders, .audiobookFolders: "Folder"
		case .navidrome: "Navidrome"
		case .audiobookshelf: "Audiobookshelf"
		}
	}

	/// A server lists everything it has whenever it answers, so what it stops listing was
	/// deleted there. A folder may be on a drive that isn't plugged in.
	public var isServer: Bool {
		switch self {
		case .navidrome, .audiobookshelf: true
		case .musicFolders, .audiobookFolders: false
		}
	}
}

/// What a file says about its audio.
public struct AudioInfo: Codable, Hashable, Sendable {
	/// ffprobe's codec name: "mp3", "aac", "alac", "flac", "pcm_s16le", "opus".
	public var codec: String
	/// The file's extension: "mp3", "m4a", "flac", "aiff".
	public var container: String
	public var sampleRate: Int
	public var bitsPerSample: Int?
	public var channels: Int
	/// kbit/s.
	public var bitrate: Int
	public var durationMs: Int
	public var lossless: Bool
}

/// A track a source has.
public struct Track: Codable, Hashable, Sendable {
	/// Stable across runs and computers: "track:<hash of path>" for a folder, "track:navidrome:<id>" for Navidrome.
	public var key: String
	public var source: SourceName
	/// Where the source keeps it: a file's path, or a song id on a server.
	public var path: String
	public var size: Int64
	/// When it last changed (seconds since 1970), so a converted copy is made again after a change.
	public var modified: Double
	public var title: String
	public var artist: String
	public var album: String
	public var albumArtist: String
	public var albumID: String
	public var genre: String?
	public var composer: String?
	public var trackNumber: Int?
	public var trackCount: Int?
	public var discNumber: Int?
	public var discCount: Int?
	public var year: Int?
	public var compilation: Bool
	public var audio: AudioInfo
	/// The server's cover id, for servers that have one.
	public var coverID: String?
}

public struct Chapter: Codable, Hashable, Sendable {
	public var startMs: Int
	public var title: String
}

/// Where someone is in a book or an episode.
public struct Spot: Codable, Hashable, Sendable {
	public var positionMs: Int
	public var finished: Bool

	public init(positionMs: Int, finished: Bool) {
		self.positionMs = positionMs
		self.finished = finished
	}
}

public struct Book: Codable, Hashable, Sendable {
	public var id: String
	/// "book:<hash of path>" for a folder, "book:abs:<item id>" for Audiobookshelf.
	public var key: String
	public var source: SourceName
	/// A file or folder, or an item id on a server.
	public var path: String
	/// Its audio files, in playing order. More than one are merged into one .m4b.
	public var files: [String]
	public var title: String
	public var author: String
	public var durationMs: Int
	public var sizeBytes: Int64
	public var chapters: [Chapter]
	/// Each file's title: the chapter names when the files are merged.
	public var fileTitles: [String]
	public var audio: AudioInfo
	/// Changes when the book's files change, so a merged copy is made again.
	public var signature: String
	/// Where the source says you are, for sources that keep track.
	public var spot: Spot?
}

public struct Episode: Codable, Hashable, Sendable {
	public var id: String
	public var title: String
	/// Seconds since 1970.
	public var publishedAt: Double
	public var durationMs: Int
	public var sizeBytes: Int64
	/// The feed's address for its audio: how the same episode put on by another app is recognised.
	public var url: String
	public var description: String
	public var played: Bool
	public var positionMs: Int

	public var key: String { "episode:\(id)" }
}

public struct Show: Codable, Hashable, Sendable {
	public var id: String
	public var source: SourceName
	public var title: String
	public var author: String
	public var feedURL: String
	/// Newest first.
	public var episodes: [Episode]
}

/// A playlist from a source, such as Navidrome. Its tracks are named by their keys.
public struct LibraryPlaylist: Codable, Hashable, Sendable {
	public var id: String
	public var key: String
	public var source: SourceName
	public var name: String
	public var trackKeys: [String]
}

/// Everything a source has right now.
public struct Catalog: Sendable {
	public var tracks: [Track] = []
	public var books: [Book] = []
	public var shows: [Show] = []
	public var playlists: [LibraryPlaylist] = []
	/// Keys of what the source has but can't deliver right now, such as Audiobookshelf's items
	/// whose files are missing: none of it is added, and what's on the iPod of it stays.
	public var missing: Set<String> = []

	public init(tracks: [Track] = [], books: [Book] = [], shows: [Show] = [], playlists: [LibraryPlaylist] = [], missing: Set<String> = []) {
		self.tracks = tracks
		self.books = books
		self.shows = shows
		self.playlists = playlists
		self.missing = missing
	}
}

/// Something that becomes one track on the iPod.
public enum SourceItem: Sendable {
	case music(Track)
	case audiobook(Book)
	case podcast(Show, Episode)

	public var key: String {
		switch self {
		case .music(let track): track.key
		case .audiobook(let book): book.key
		case .podcast(_, let episode): episode.key
		}
	}

	public var title: String {
		switch self {
		case .music(let track): track.title
		case .audiobook(let book): book.title
		case .podcast(_, let episode): episode.title
		}
	}

	public var kind: Kind {
		switch self {
		case .music: .music
		case .audiobook: .audiobook
		case .podcast: .podcast
		}
	}

	public var source: SourceName {
		switch self {
		case .music(let track): track.source
		case .audiobook(let book): book.source
		case .podcast(let show, _): show.source
		}
	}
}

/// The source a library key comes from, or nil for a key from a source the app doesn't have now
/// (such as the first version's own podcast feeds).
func sourceOfKey(_ key: String) -> SourceName? {
	if key.hasPrefix("track:navidrome:") || key.hasPrefix("playlist:navidrome:") { return .navidrome }
	if key.hasPrefix("track:") { return .musicFolders }
	if key.hasPrefix("book:abs:") { return .audiobookshelf }
	if key.hasPrefix("book:") { return .audiobookFolders }
	if key.hasPrefix("episode:abs-") { return .audiobookshelf }
	return nil
}

/// The kind a library key is, from its prefix.
func kindOfKey(_ key: String) -> Kind? {
	if key.hasPrefix("track:") || key.hasPrefix("playlist:") { return .music }
	if key.hasPrefix("book:") { return .audiobook }
	if key.hasPrefix("episode:") { return .podcast }
	return nil
}
