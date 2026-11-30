import Foundation

/// Music in folders on this computer, read where it is. Tags are read once per file
/// and kept in a cache, keyed by path, size and modification time.
public actor MusicFolders: Source {
	public nonisolated let name = SourceName.musicFolders
	private var folders: [String]
	private var tracks: [String: Track] = [:]
	private let cacheURL: URL
	private let probe: Probe?
	private let ffmpeg: String?

	init(folders: [String], cacheURL: URL, tools: Tools) {
		self.folders = folders
		self.cacheURL = cacheURL
		probe = tools.ffprobe.map(Probe.init)
		ffmpeg = tools.ffmpeg
		for track in JSONFile.read([Track].self, from: cacheURL) ?? [] { tracks[pathKey(track.path)] = track }
	}

	func setFolders(_ folders: [String]) {
		self.folders = folders
	}

	public func catalog() -> Catalog {
		let roots = folders.map(pathKey)
		return Catalog(tracks: tracks.values.filter { track in roots.contains { pathKey(track.path).hasPrefix($0) } })
	}

	public func refresh() async throws {
		guard let probe else { throw UserError("ffmpeg isn't installed.") }
		var next: [String: Track] = [:]
		for folder in folders {
			for path in AudioFiles.allFiles(under: folder) {
				let key = pathKey(path)
				guard let stat = FileManager.default.stat(path) else { continue }
				if let cached = tracks[key], cached.size == stat.size, cached.modified == stat.modified {
					next[key] = cached
				} else if let track = try? await read(path, probe: probe, size: stat.size, modified: stat.modified) {
					next[key] = track
				}
			}
		}
		tracks = next
		try? JSONFile.write(Array(tracks.values), to: cacheURL)
	}

	private func read(_ path: String, probe: Probe, size: Int64, modified: Double) async throws -> Track {
		let result = try await probe.read(path)
		let title = result.tag("title") ?? ((path as NSString).lastPathComponent as NSString).deletingPathExtension
		let artist = result.tag("artist") ?? "Unknown Artist"
		let compilation = ["1", "true"].contains(result.tag("compilation", "tcmp", "itunescompilation")?.lowercased() ?? "")
		let albumArtist = result.tag("album_artist", "albumartist", "album artist") ?? (compilation ? "Various Artists" : artist)
		let album = result.tag("album") ?? "Unknown Album"
		let (track, trackTotal) = result.number("track", "tracknumber")
		let (disc, discTotal) = result.number("disc", "discnumber")
		let year = result.tag("date", "year").flatMap { Int($0.prefix(4)) }
		return Track(
			key: "track:\(shortHash(pathKey(path)))",
			source: .musicFolders,
			path: path,
			size: size,
			modified: modified,
			title: title,
			artist: artist,
			album: album,
			albumArtist: albumArtist,
			albumID: Self.albumID(albumArtist, album),
			genre: result.tag("genre"),
			composer: result.tag("composer"),
			trackNumber: track,
			trackCount: trackTotal ?? result.tag("tracktotal", "totaltracks").flatMap { Int($0) },
			discNumber: disc,
			discCount: discTotal ?? result.tag("disctotal", "totaldiscs").flatMap { Int($0) },
			year: year,
			compilation: compilation,
			audio: result.audio
		)
	}

	static func albumID(_ albumArtist: String, _ album: String) -> String {
		"album:\(shortHash("\(normalize(albumArtist))\u{0}\(normalize(album))"))"
	}

	public func files(for item: SourceItem) async throws -> [String] {
		guard case .music(let track) = item else { throw UserError("Music folders only hold music.") }
		return [track.path]
	}

	public func artwork(for item: SourceItem, in dir: URL) async -> String? {
		guard case .music(let track) = item else { return nil }
		return await Artwork.find(files: [track.path], name: track.albumID.replacingOccurrences(of: ":", with: "-"), in: dir, ffmpeg: ffmpeg)
	}
}

/// Audiobooks in folders on this computer. A book is an audio file directly in an
/// audiobook folder, or a folder with audio files in it, which are merged into one
/// .m4b, in name order, when the book goes on the iPod.
///
/// A folder can't say where you are in a book, so ipabs remembers what the iPod
/// says (`progress.json`): that's how a finished book stays off the iPod.
public actor AudiobookFolders: Source {
	public nonisolated let name = SourceName.audiobookFolders
	public nonisolated let keepsProgress = true
	private var folders: [String]
	private var books: [String: Book] = [:]
	private var progress: [String: Spot]
	private let cacheURL: URL
	private let progressURL: URL
	private let probe: Probe?
	private let ffmpeg: String?

	init(folders: [String], cacheURL: URL, progressURL: URL, tools: Tools) {
		self.folders = folders
		self.cacheURL = cacheURL
		self.progressURL = progressURL
		probe = tools.ffprobe.map(Probe.init)
		ffmpeg = tools.ffmpeg
		progress = JSONFile.read([String: Spot].self, from: progressURL) ?? [:]
		for book in JSONFile.read([Book].self, from: cacheURL) ?? [] { books[book.id] = book }
	}

	func setFolders(_ folders: [String]) {
		self.folders = folders
	}

	public func catalog() -> Catalog {
		let roots = folders.map(pathKey)
		let listed = books.values.filter { book in roots.contains { pathKey(book.path).hasPrefix($0) } }
		return Catalog(books: listed.map { book in
			var book = book
			book.spot = progress[book.key] ?? Spot(positionMs: 0, finished: false)
			return book
		})
	}

	public func refresh() async throws {
		guard let probe else { throw UserError("ffmpeg isn't installed.") }
		var next: [String: Book] = [:]
		for folder in folders {
			for file in AudioFiles.files(in: folder) { await add(&next, path: file, files: [file], probe: probe) }
			for sub in AudioFiles.subfolders(of: folder) { await scan(&next, folder: sub, probe: probe) }
		}
		books = next
		try? JSONFile.write(Array(books.values), to: cacheURL)
	}

	/// A folder with audio files in it is a book; one without may hold books (an author's folder).
	private func scan(_ next: inout [String: Book], folder: String, probe: Probe) async {
		let files = AudioFiles.files(in: folder)
		if !files.isEmpty { await add(&next, path: folder, files: files, probe: probe) }
		for sub in AudioFiles.subfolders(of: folder) { await scan(&next, folder: sub, probe: probe) }
	}

	private func add(_ next: inout [String: Book], path: String, files: [String], probe: Probe) async {
		let id = shortHash(pathKey(path))
		var size: Int64 = 0
		var latest: Double = 0
		for file in files {
			guard let stat = FileManager.default.stat(file) else { return }
			size += stat.size
			latest = max(latest, stat.modified)
		}
		let signature = "\(files.count):\(size):\(Int(latest * 1000))"
		if let cached = books[id], cached.signature == signature {
			next[id] = cached
			return
		}
		guard let first = try? await probe.read(files[0]) else { return }
		var durationMs = first.audio.durationMs
		func titleOf(_ file: String, _ result: Probe.Result) -> String {
			result.tag("title") ?? ((file as NSString).lastPathComponent as NSString).deletingPathExtension
		}
		var fileTitles = [titleOf(files[0], first)]
		for file in files.dropFirst() {
			guard let result = try? await probe.read(file) else { return }
			durationMs += result.audio.durationMs
			fileTitles.append(titleOf(file, result))
		}
		let single = files.count == 1
		let fallback = single && AudioFiles.isAudio(path)
			? ((path as NSString).lastPathComponent as NSString).deletingPathExtension
			: (path as NSString).lastPathComponent
		next[id] = Book(
			id: id,
			key: "book:\(id)",
			source: .audiobookFolders,
			path: path,
			files: files,
			title: (single ? first.tag("album", "title") : first.tag("album")) ?? fallback,
			author: first.tag("album_artist", "albumartist", "artist") ?? "Unknown author",
			durationMs: durationMs,
			sizeBytes: size,
			chapters: single ? first.chapters : [],
			fileTitles: fileTitles,
			audio: first.audio,
			signature: signature
		)
	}

	public func files(for item: SourceItem) async throws -> [String] {
		guard case .audiobook(let book) = item else { throw UserError("Audiobook folders only hold audiobooks.") }
		return book.files
	}

	public func artwork(for item: SourceItem, in dir: URL) async -> String? {
		guard case .audiobook(let book) = item else { return nil }
		return await Artwork.find(files: book.files, name: "book-\(book.id)", in: dir, ffmpeg: ffmpeg)
	}

	/// Remembers where the iPod is in a book.
	public func saveProgress(_ spot: Spot, for item: SourceItem) async throws {
		guard case .audiobook(let book) = item else { return }
		progress[book.key] = spot
		try JSONFile.write(progress, to: progressURL)
	}
}
