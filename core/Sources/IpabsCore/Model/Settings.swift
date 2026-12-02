import Foundation

/// The three kinds of things that go on an iPod.
public enum Kind: String, Codable, CaseIterable, Sendable {
	case music, audiobook, podcast
}

/// Where music comes from. One source per kind; Off takes ipabs's tracks of the kind off the iPod.
public enum MusicSource: String, Codable, CaseIterable, Sendable {
	case off, folder, navidrome
}

public enum AudiobookSource: String, Codable, CaseIterable, Sendable {
	case off, folder, audiobookshelf
}

public enum PodcastSource: String, Codable, CaseIterable, Sendable {
	case off, audiobookshelf
}

/// Which music goes on the iPod: all of it, or the tracks of chosen playlists.
public enum MusicRule: String, Codable, Sendable {
	case all, playlists
}

/// Which books go on the iPod. "In progress" needs a server that knows where
/// you are, so a folder only offers unfinished books.
public enum BookRule: String, Codable, Sendable {
	case unfinished, inProgress
}

/// What the app keeps between runs. Sign-ins are in the system's secret store, not here.
///
/// A kind whose source is nil hasn't been set up: what ipabs put on the iPod of it before
/// (in an earlier version, say) stays. Turning a kind off takes that off.
public struct Settings: Codable, Equatable, Sendable {
	public var musicSource: MusicSource?
	public var musicFolders: [String] = []
	public var musicRule: MusicRule = .all
	/// Playlist ids, for the playlists rule.
	public var musicPlaylists: [String] = []

	public var audiobookSource: AudiobookSource?
	public var audiobookFolders: [String] = []
	public var bookRule: BookRule = .unfinished

	public var podcastSource: PodcastSource?
	/// The newest this many unplayed episodes of each show; 0 means all of them.
	public var podcastNewest: Int = 3

	public var syncWhenPluggedIn = true
	/// While an iPod that syncs when plugged in stays plugged in, asks its sources again every
	/// 30 minutes and syncs what changed (`Engine.checkForChanges`).
	public var syncEvery30Minutes = false
	public var ejectWhenDone = true

	public var navidrome: ServerAccount?
	public var audiobookshelf: ServerAccount?

	public var lastSync: LastSync?

	public init() {}

	public init(from decoder: Decoder) throws {
		let c = try decoder.container(keyedBy: CodingKeys.self)
		let d = Settings()
		musicSource = try? c.decodeIfPresent(MusicSource.self, forKey: .musicSource)
		musicFolders = (try? c.decodeIfPresent([String].self, forKey: .musicFolders)) ?? d.musicFolders
		musicRule = (try? c.decodeIfPresent(MusicRule.self, forKey: .musicRule)) ?? d.musicRule
		musicPlaylists = (try? c.decodeIfPresent([String].self, forKey: .musicPlaylists)) ?? d.musicPlaylists
		audiobookSource = try? c.decodeIfPresent(AudiobookSource.self, forKey: .audiobookSource)
		audiobookFolders = (try? c.decodeIfPresent([String].self, forKey: .audiobookFolders)) ?? d.audiobookFolders
		bookRule = (try? c.decodeIfPresent(BookRule.self, forKey: .bookRule)) ?? d.bookRule
		podcastSource = try? c.decodeIfPresent(PodcastSource.self, forKey: .podcastSource)
		podcastNewest = (try? c.decodeIfPresent(Int.self, forKey: .podcastNewest)) ?? d.podcastNewest
		syncWhenPluggedIn = (try? c.decodeIfPresent(Bool.self, forKey: .syncWhenPluggedIn)) ?? d.syncWhenPluggedIn
		syncEvery30Minutes = (try? c.decodeIfPresent(Bool.self, forKey: .syncEvery30Minutes)) ?? d.syncEvery30Minutes
		ejectWhenDone = (try? c.decodeIfPresent(Bool.self, forKey: .ejectWhenDone)) ?? d.ejectWhenDone
		navidrome = try? c.decodeIfPresent(ServerAccount.self, forKey: .navidrome)
		audiobookshelf = try? c.decodeIfPresent(ServerAccount.self, forKey: .audiobookshelf)
		lastSync = try? c.decodeIfPresent(LastSync.self, forKey: .lastSync)
	}
}

extension Settings {
	/// The source a kind comes from now, or nil when it's off or not set up.
	public func source(for kind: Kind) -> SourceName? {
		switch kind {
		case .music:
			switch musicSource {
			case .folder: .musicFolders
			case .navidrome: .navidrome
			case .off, nil: nil
			}
		case .audiobook:
			switch audiobookSource {
			case .folder: .audiobookFolders
			case .audiobookshelf: .audiobookshelf
			case .off, nil: nil
			}
		case .podcast:
			podcastSource == .audiobookshelf ? .audiobookshelf : nil
		}
	}

	/// The settings in a line, for the log: where each kind comes from and what of it goes on.
	public var summary: String {
		let music = musicSource.map { source in
			source == .navidrome ? "navidrome, \(musicRule.rawValue)\(musicRule == .playlists ? " (\(musicPlaylists.count))" : "")" : source.rawValue
		} ?? "not set up"
		let books = audiobookSource.map { source in
			source == .off ? "off" : "\(source.rawValue), \(source == .audiobookshelf ? bookRule.rawValue : BookRule.unfinished.rawValue)"
		} ?? "not set up"
		let podcasts = podcastSource.map { source in
			source == .off ? "off" : "\(source.rawValue), newest \(podcastNewest == 0 ? "all" : String(podcastNewest))"
		} ?? "not set up"
		return "music: \(music); audiobooks: \(books); podcasts: \(podcasts); sync when plugged in: \(syncWhenPluggedIn ? "on" : "off"); sync changes every 30 minutes: \(syncEvery30Minutes ? "on" : "off"); eject when done: \(ejectWhenDone ? "on" : "off")"
	}

	/// Whether the user turned a kind off, as opposed to never setting it up.
	public func isOff(_ kind: Kind) -> Bool {
		switch kind {
		case .music: musicSource == .off
		case .audiobook: audiobookSource == .off
		case .podcast: podcastSource == .off
		}
	}
}

/// A server the app signed in to: its address and who it signed in as.
public struct ServerAccount: Codable, Equatable, Sendable {
	public var url: String
	public var username: String

	public var host: String { URL(string: url)?.host ?? url }
}

/// What the last sync did, for the "No iPod" screen.
public struct LastSync: Codable, Equatable, Sendable {
	public var date: Date
	public var added: Int
	public var removed: Int
	public var plays: Int
	/// Items that couldn't be synced, with why.
	public var failures: [String]
	/// The user stopped it before everything was copied. Kept only then, so settings saved
	/// before there was a way to stop read as finished.
	public var stopped: Bool?
}
