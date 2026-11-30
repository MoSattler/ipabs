import Foundation

/// What ipabs put on an iPod, kept on the iPod itself (`.ipabs/device.json`), so it
/// travels with the iPod from computer to computer. Tracks are listed by dbid, with
/// the key of the library item they came from. Only tracks listed here are ever
/// removed. The first version of ipabs wrote the same file.
public struct DeviceRecord: Codable, Sendable {
	public struct Item: Codable, Sendable {
		public var key: String
		public var title: String
		/// Milliseconds since 1970.
		public var addedAt: Double
	}

	public var version = 1
	public var items: [String: Item] = [:]
	/// By dbid: where the iPod and the item's source last agreed in a book or an episode.
	public var listening: [String: Spot] = [:]
	/// Playlists ipabs made, by name, with the key of the library playlist they hold.
	public var playlists: [String: String] = [:]
	/// By dbid: the play count already sent to the track's source.
	public var plays: [String: Int] = [:]
	/// Whether to sync whenever this iPod is plugged in. Nil until the user says, the first time.
	public var autoSync: Bool?

	public init() {}

	public init(from decoder: Decoder) throws {
		let c = try decoder.container(keyedBy: CodingKeys.self)
		version = (try? c.decodeIfPresent(Int.self, forKey: .version)) ?? 1
		items = (try? c.decodeIfPresent([String: Item].self, forKey: .items)) ?? [:]
		listening = (try? c.decodeIfPresent([String: Spot].self, forKey: .listening)) ?? [:]
		playlists = (try? c.decodeIfPresent([String: String].self, forKey: .playlists)) ?? [:]
		plays = (try? c.decodeIfPresent([String: Int].self, forKey: .plays)) ?? [:]
		autoSync = try? c.decodeIfPresent(Bool.self, forKey: .autoSync)
	}

	static func url(_ mountpoint: String) -> URL {
		URL(fileURLWithPath: mountpoint).appendingPathComponent(".ipabs/device.json")
	}

	public static func read(_ mountpoint: String) -> DeviceRecord {
		guard let record = JSONFile.read(DeviceRecord.self, from: url(mountpoint)), record.version == 1 else { return DeviceRecord() }
		return record
	}

	public func write(_ mountpoint: String) throws {
		try JSONFile.write(self, to: Self.url(mountpoint))
	}
}
