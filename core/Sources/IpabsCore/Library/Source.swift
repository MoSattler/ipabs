import Foundation

/// Anything music, audiobooks or podcasts come from: a folder on this computer or a
/// server. A source lists what it has and delivers files; the core does the rest.
public protocol Source: Actor {
	nonisolated var name: SourceName { get }
	/// What it has now, without waiting on a disk or a server.
	func catalog() -> Catalog
	/// Reads its folders or server again.
	func refresh() async throws
	/// Local files holding an item's audio, in playing order: its own files, or downloads of them.
	func files(for item: SourceItem) async throws -> [String]
	/// Deletes what `files(for:)` downloaded for an item, once it's on the iPod. A folder's own files stay.
	func discard(_ item: SourceItem) async
	/// The item's cover as an image file in `dir`, or nil when it has none.
	func artwork(for item: SourceItem, in dir: URL) async -> String?
	/// Whether it keeps where you are in books and episodes.
	nonisolated var keepsProgress: Bool { get }
	func saveProgress(_ spot: Spot, for item: SourceItem) async throws
	/// Whether it takes plays back, as scrobbles.
	nonisolated var takesPlays: Bool { get }
	func savePlays(_ count: Int, lastPlayedAt: Date, for track: Track) async throws
}

extension Source {
	public func discard(_ item: SourceItem) async {}
	public nonisolated var keepsProgress: Bool { false }
	public func saveProgress(_ spot: Spot, for item: SourceItem) async throws {}
	public nonisolated var takesPlays: Bool { false }
	public func savePlays(_ count: Int, lastPlayedAt: Date, for track: Track) async throws {}
}

/// Where audio files are, and what's in them.
enum AudioFiles {
	static let extensions: Set<String> = ["mp3", "m4a", "m4b", "aac", "flac", "ogg", "oga", "opus", "wav", "aif", "aiff"]

	static func isAudio(_ name: String) -> Bool {
		extensions.contains((name as NSString).pathExtension.lowercased())
	}

	/// The audio files directly in a folder, in natural order. Hidden files (macOS "._" files too) are left out.
	static func files(in folder: String) -> [String] {
		entries(folder).filter { !FileManager.default.isDirectory($0) && isAudio($0) }
	}

	/// The visible subfolders of a folder, in natural order.
	static func subfolders(of folder: String) -> [String] {
		entries(folder).filter { FileManager.default.isDirectory($0) }
	}

	/// Every audio file under a folder, at any depth.
	static func allFiles(under folder: String) -> [String] {
		files(in: folder) + subfolders(of: folder).flatMap { allFiles(under: $0) }
	}

	private static func entries(_ folder: String) -> [String] {
		guard let names = try? FileManager.default.contentsOfDirectory(atPath: folder) else { return [] }
		return names.filter { !$0.hasPrefix(".") }.sorted(by: naturalLess).map { (folder as NSString).appendingPathComponent($0) }
	}
}

/// Reads a file's tags, audio format and chapters with ffprobe.
struct Probe: Sendable {
	let ffprobe: String

	struct Result {
		var audio: AudioInfo
		var tags: [String: String]
		var chapters: [Chapter]

		func tag(_ names: String...) -> String? {
			for name in names {
				if let value = tags[name]?.trimmingCharacters(in: .whitespacesAndNewlines), !value.isEmpty { return value }
			}
			return nil
		}

		/// "3/12" → (3, 12).
		func number(_ names: String...) -> (Int?, Int?) {
			for name in names {
				guard let value = tags[name] else { continue }
				let parts = value.split(separator: "/").map { Int($0.trimmingCharacters(in: .whitespaces)) }
				return (parts.first ?? nil, parts.count > 1 ? parts[1] : nil)
			}
			return (nil, nil)
		}
	}

	private struct Output: Decodable {
		struct Stream: Decodable {
			var codec_type: String?
			var codec_name: String?
			var sample_rate: String?
			var channels: Int?
			var bits_per_sample: Int?
			var bits_per_raw_sample: String?
			var bit_rate: String?
			var tags: [String: String]?
		}

		struct Format: Decodable {
			var duration: String?
			var bit_rate: String?
			var tags: [String: String]?
		}

		struct ProbedChapter: Decodable {
			var start_time: String?
			var tags: [String: String]?
		}

		var streams: [Stream]?
		var format: Format?
		var chapters: [ProbedChapter]?
	}

	static let losslessCodecs: Set<String> = ["flac", "alac", "wavpack", "ape", "tta", "mlp", "truehd"]

	func read(_ path: String) async throws -> Result {
		let data = try await Shell.run(ffprobe, ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", "-show_chapters", path])
		let output = try JSONDecoder().decode(Output.self, from: data)
		guard let stream = output.streams?.first(where: { $0.codec_type == "audio" }) else {
			throw UserError("\((path as NSString).lastPathComponent) has no audio.")
		}
		var tags: [String: String] = [:]
		for (key, value) in output.format?.tags ?? [:] { tags[key.lowercased()] = value }
		for (key, value) in stream.tags ?? [:] where tags[key.lowercased()] == nil { tags[key.lowercased()] = value }

		let codec = (stream.codec_name ?? "").lowercased()
		var container = (path as NSString).pathExtension.lowercased()
		if container == "m4b" { container = "m4a" }
		if container == "aif" { container = "aiff" }
		let bits = stream.bits_per_raw_sample.flatMap { Int($0) } ?? stream.bits_per_sample
		let bitrate = Int(stream.bit_rate ?? output.format?.bit_rate ?? "") ?? 0
		let audio = AudioInfo(
			codec: codec,
			container: container,
			sampleRate: Int(stream.sample_rate ?? "") ?? 44100,
			bitsPerSample: bits.flatMap { $0 > 0 ? $0 : nil },
			channels: stream.channels ?? 2,
			bitrate: bitrate / 1000,
			durationMs: Int(((Double(output.format?.duration ?? "") ?? 0) * 1000).rounded()),
			lossless: Self.losslessCodecs.contains(codec) || codec.hasPrefix("pcm_")
		)
		let chapters = (output.chapters ?? []).enumerated().map { index, chapter in
			Chapter(
				startMs: Int(((Double(chapter.start_time ?? "") ?? 0) * 1000).rounded()),
				title: chapter.tags?["title"] ?? "Chapter \(index + 1)"
			)
		}
		return Result(audio: audio, tags: tags, chapters: chapters)
	}
}

/// Cover art from files: the first file's embedded picture, else an image beside it.
enum Artwork {
	static let coverNames = ["cover", "folder", "front", "album", "artwork"]

	static func find(files: [String], name: String, in dir: URL, ffmpeg: String?) async -> String? {
		try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
		for ext in ["jpg", "png"] {
			let cached = dir.appendingPathComponent("\(name).\(ext)").path
			if FileManager.default.fileExists(atPath: cached) { return cached }
		}
		if let ffmpeg, let first = files.first {
			let out = dir.appendingPathComponent("\(name).jpg").path
			let temp = out + ".part.jpg"
			if (try? await Shell.run(ffmpeg, ["-v", "error", "-y", "-i", first, "-an", "-map", "0:v:0", "-frames:v", "1", temp])) != nil,
			   FileManager.default.fileExists(atPath: temp) {
				try? FileManager.default.moveItem(atPath: temp, toPath: out)
				return out
			}
			try? FileManager.default.removeItem(atPath: temp)
		}
		guard let folder = files.first.map({ ($0 as NSString).deletingLastPathComponent }),
		      let images = try? FileManager.default.contentsOfDirectory(atPath: folder) else { return nil }
		for wanted in coverNames {
			if let match = images.first(where: {
				let ext = ($0 as NSString).pathExtension.lowercased()
				return ["jpg", "jpeg", "png"].contains(ext) && ($0 as NSString).deletingPathExtension.lowercased() == wanted
			}) {
				let ext = (match as NSString).pathExtension.lowercased() == "png" ? "png" : "jpg"
				let out = dir.appendingPathComponent("\(name).\(ext)").path
				try? FileManager.default.copyItem(atPath: (folder as NSString).appendingPathComponent(match), toPath: out)
				return out
			}
		}
		return nil
	}
}
