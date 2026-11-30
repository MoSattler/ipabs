import Foundation

/// The programs the app runs.
public struct Tools: Sendable {
	public var ffmpeg: String?
	public var ffprobe: String?
	/// macOS: Apple's own AAC encoder, which iPods were built for.
	public var audioToolbox: Bool

	public init(ffmpeg: String?, ffprobe: String?, audioToolbox: Bool) {
		self.ffmpeg = ffmpeg
		self.ffprobe = ffprobe
		self.audioToolbox = audioToolbox
	}

	public static func find() async -> Tools {
		let ffmpeg = Shell.find("ffmpeg")
		var audioToolbox = false
		#if os(macOS)
		if let ffmpeg, let encoders = try? await Shell.run(ffmpeg, ["-hide_banner", "-encoders"]) {
			audioToolbox = String(decoding: encoders, as: UTF8.self).contains("aac_at")
		}
		#endif
		return Tools(ffmpeg: ffmpeg, ffprobe: Shell.find("ffprobe"), audioToolbox: audioToolbox)
	}
}

public struct MergedBook: Sendable {
	public var path: String
	public var chapters: [Chapter]
	public var durationMs: Int
}

/// Converts files with ffmpeg into a cache folder, so each file is converted once per
/// setting. Output uses ffmpeg's "ipod" flavour of MP4.
struct Converter: Sendable {
	let ffmpeg: String
	let ffprobe: String?
	let cacheDir: URL
	let audioToolbox: Bool

	private func aacArguments(_ kbps: Int) -> [String] {
		// Constant bitrate: true-VBR AAC can make older iPods restart.
		if audioToolbox { return ["-c:a", "aac_at", "-b:a", "\(kbps)k", "-aac_at_mode", "cbr"] }
		// ffmpeg's own encoder squeaks on iPods unless noise substitution is off.
		return ["-c:a", "aac", "-b:a", "\(kbps)k", "-aac_pns", "0"]
	}

	/// Converts one file as decided. Returns the converted file's path. `progress` hears how many
	/// seconds of it are done.
	func convert(_ source: String, signature: String, codec: Decision.Codec, sampleRate: Int?, downmix: Bool, spoken: Bool, channels: Int, progress: (@Sendable (Double) -> Void)? = nil) async throws -> String {
		let out = cacheDir.appendingPathComponent("\(shortHash("\(source)|\(signature)|\(codec)|\(sampleRate ?? 0)|\(downmix)|\(spoken)")).m4a").path
		if FileManager.default.fileExists(atPath: out) { return out }
		var output: [String] = []
		if let sampleRate { output += ["-ar", String(sampleRate)] }
		if downmix { output += ["-ac", "2"] }
		output += codec == .alac ? ["-c:a", "alac", "-sample_fmt", "s16p"] : aacArguments(aacBitrate(spoken: spoken, channels: downmix ? 2 : channels))
		try await encode(input: ["-i", source, "-map", "0:a:0", "-map_metadata", "0", "-vn"], output: output, to: out, progress: progress)
		return out
	}

	/// How long a file plays, by ffprobe.
	func durationMs(_ file: String) async -> Int {
		guard let ffprobe,
		      let data = try? await Shell.run(ffprobe, ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file]),
		      let seconds = Double(String(decoding: data, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)) else { return 0 }
		return Int((seconds * 1000).rounded())
	}

	/// Joins a book's files into one .m4b. Its chapters are the ones its source knows
	/// (Audiobookshelf has them), or else one per file. `progress` hears how many seconds of it are done.
	func mergeBook(_ files: [String], title: String, author: String, signature: String, channels: Int, fileTitles: [String], known: [Chapter], progress: (@Sendable (Double) -> Void)? = nil) async throws -> MergedBook {
		let out = cacheDir.appendingPathComponent("\(shortHash("\(files.joined(separator: "|"))|\(signature)")).m4b").path
		var perFile: [Chapter] = []
		var start = 0
		for (index, file) in files.enumerated() {
			perFile.append(Chapter(startMs: start, title: index < fileTitles.count ? fileTitles[index] : ((file as NSString).lastPathComponent as NSString).deletingPathExtension))
			start += await durationMs(file)
		}
		let knownInside = known.filter { start == 0 || $0.startMs < start }
		let chapters = knownInside.isEmpty ? perFile : knownInside
		if FileManager.default.fileExists(atPath: out) { return MergedBook(path: out, chapters: chapters, durationMs: start) }

		let work = URL(fileURLWithPath: out + ".work")
		try FileManager.default.createDirectory(at: work, withIntermediateDirectories: true)
		defer { try? FileManager.default.removeItem(at: work) }
		let list = work.appendingPathComponent("files.txt")
		try files.map { "file '\($0.replacingOccurrences(of: "'", with: "'\\''"))'" }.joined(separator: "\n").write(to: list, atomically: true, encoding: .utf8)
		var lines = [";FFMETADATA1", "title=\(escape(title))", "album=\(escape(title))", "artist=\(escape(author))", "genre=Audiobook"]
		for (index, chapter) in chapters.enumerated() {
			let end = index + 1 < chapters.count ? chapters[index + 1].startMs : start
			lines += ["[CHAPTER]", "TIMEBASE=1/1000", "START=\(chapter.startMs)", "END=\(end)", "title=\(escape(chapter.title))"]
		}
		let metadata = work.appendingPathComponent("chapters.txt")
		try (lines.joined(separator: "\n") + "\n").write(to: metadata, atomically: true, encoding: .utf8)
		try await encode(
			input: ["-f", "concat", "-safe", "0", "-i", list.path, "-i", metadata.path],
			output: ["-map", "0:a", "-map_metadata", "1", "-map_chapters", "1", "-vn"] + aacArguments(aacBitrate(spoken: true, channels: channels)),
			to: out,
			progress: progress
		)
		return MergedBook(path: out, chapters: chapters, durationMs: start)
	}

	private func encode(input: [String], output: [String], to out: String, progress: (@Sendable (Double) -> Void)?) async throws {
		try FileManager.default.createDirectory(at: cacheDir, withIntermediateDirectories: true)
		let temp = out + ".part"
		defer { try? FileManager.default.removeItem(atPath: temp) }
		// With someone listening, ffmpeg prints how far it is, as "out_time_us=…" lines.
		var report: [String] = []
		var onLine: (@Sendable (String) -> Void)?
		if let progress {
			report = ["-progress", "pipe:1", "-nostats"]
			onLine = { line in
				if line.hasPrefix("out_time_us="), let microseconds = Double(line.dropFirst("out_time_us=".count)) { progress(microseconds / 1_000_000) }
			}
		}
		_ = try await Shell.run(ffmpeg, ["-hide_banner", "-loglevel", "error", "-y"] + report + input + output + ["-f", "ipod", "-movflags", "+faststart", temp], onLine: onLine)
		try? FileManager.default.removeItem(atPath: out)
		try FileManager.default.moveItem(atPath: temp, toPath: out)
	}

	/// ffmetadata values escape =, ;, #, \ and line breaks with a backslash.
	private func escape(_ value: String) -> String {
		var escaped = ""
		for character in value {
			if "=;#\\\n".contains(character) { escaped.append("\\") }
			escaped.append(character)
		}
		return escaped
	}
}
