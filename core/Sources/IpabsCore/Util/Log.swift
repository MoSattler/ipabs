import Foundation

/// What the app did, as lines of text in a file the user can export with a problem report.
/// It never holds passwords, keys or tokens. Past `limit` the file rolls over to
/// `ipabs.log.1`, so the two together keep the recent past.
public final class ActivityLog: @unchecked Sendable {
	public let url: URL
	private let previous: URL
	private let limit: Int64
	private let queue = DispatchQueue(label: "ipabs.log")

	public init(folder: URL, limit: Int64 = 2_000_000) {
		url = folder.appendingPathComponent("ipabs.log")
		previous = folder.appendingPathComponent("ipabs.log.1")
		self.limit = limit
	}

	/// Adds a line, stamped with the local time.
	public func write(_ message: String) {
		let line = Data("\(Date.ISO8601FormatStyle(timeZone: .current).format(Date())) \(message)\n".utf8)
		queue.async { [url, previous, limit] in
			let files = FileManager.default
			try? files.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
			if let size = files.stat(url.path)?.size, size > limit {
				try? files.removeItem(at: previous)
				try? files.moveItem(at: url, to: previous)
			}
			if let handle = try? FileHandle(forWritingTo: url) {
				defer { try? handle.close() }
				_ = try? handle.seekToEnd()
				try? handle.write(contentsOf: line)
			} else {
				try? line.write(to: url)
			}
		}
	}

	/// Everything still kept, oldest first.
	public func contents() -> String {
		queue.sync {
			[previous, url].compactMap { try? String(contentsOf: $0, encoding: .utf8) }.joined()
		}
	}
}
