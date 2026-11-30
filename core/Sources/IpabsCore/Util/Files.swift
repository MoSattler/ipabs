import Foundation

/// JSON files the app keeps: settings, listings, the record on the iPod.
enum JSONFile {
	static func read<T: Decodable>(_ type: T.Type, from url: URL) -> T? {
		guard let data = try? Data(contentsOf: url) else { return nil }
		return try? JSONDecoder().decode(type, from: data)
	}

	/// Writes through a temp file, so a crash never leaves half a file.
	static func write<T: Encodable>(_ value: T, to url: URL) throws {
		try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
		let encoder = JSONEncoder()
		encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
		try encoder.encode(value).write(to: url, options: .atomic)
	}
}

extension FileManager {
	func isDirectory(_ path: String) -> Bool {
		var isDirectory: ObjCBool = false
		return fileExists(atPath: path, isDirectory: &isDirectory) && isDirectory.boolValue
	}

	/// Size in bytes and modification time (seconds since 1970), or nil when the file isn't there.
	func stat(_ path: String) -> (size: Int64, modified: Double)? {
		guard let attributes = try? attributesOfItem(atPath: path) else { return nil }
		let size = (attributes[.size] as? NSNumber)?.int64Value ?? 0
		let modified = (attributes[.modificationDate] as? Date)?.timeIntervalSince1970 ?? 0
		return (size, modified)
	}
}

/// The folders the app keeps its files in.
public struct AppPaths: Sendable {
	/// What can't be fetched again: settings, progress of folder books.
	public let data: URL
	/// What can: downloads, conversions, listings, covers.
	public let cache: URL
	/// The activity log.
	public let logs: URL

	public init(data: URL, cache: URL, logs: URL? = nil) {
		self.data = data
		self.cache = cache
		self.logs = logs ?? cache.appendingPathComponent("logs")
	}
}
