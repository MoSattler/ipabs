import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
#if canImport(CryptoKit)
import CryptoKit
#else
import Crypto
#endif

/// A session: the access token every request carries, and the refresh token that renews it.
public struct AbsSession: Codable, Sendable {
	public var accessToken: String
	public var refreshToken: String
}

/// The parts of Audiobookshelf's API ipabs uses. Durations and places are in seconds.
///
/// ipabs signs in like Audiobookshelf's own apps, with a username and password or
/// through single sign-on, for a session of its own: a short-lived access token and
/// a refresh token that renews it. The password itself isn't kept.
public actor AudiobookshelfClient {
	public nonisolated let address: URL
	private var session: AbsSession
	private let onRenewed: @Sendable (AbsSession) async -> Void
	private var renewing: Task<Void, Error>?

	public init(url: String, session: AbsSession, onRenewed: @escaping @Sendable (AbsSession) async -> Void = { _ in }) throws {
		address = try HTTP.serverAddress(url)
		self.session = session
		self.onRenewed = onRenewed
	}

	public nonisolated var host: String { address.host ?? address.absoluteString }

	private struct SignInAnswer: Decodable {
		var user: User?
		struct User: Decodable {
			var username: String?
			var accessToken: String?
			var refreshToken: String?
		}
	}

	private static func session(from data: Data, host: String) throws -> (username: String, session: AbsSession) {
		guard let user = try? JSONDecoder().decode(SignInAnswer.self, from: data).user,
		      let access = user.accessToken, let refresh = user.refreshToken else {
			throw UserError("\(host) didn't answer like an Audiobookshelf server (2.26 or later).")
		}
		return (user.username ?? "", AbsSession(accessToken: access, refreshToken: refresh))
	}

	/// Signs in with a username and password, for a session of ipabs's own.
	public static func signIn(url: String, username: String, password: String) async throws -> (username: String, session: AbsSession) {
		let address = try HTTP.serverAddress(url)
		let request = HTTP.request(address.appendingPathComponent("login"), method: "POST", headers: ["x-return-tokens": "true"], json: ["username": username, "password": password])
		let (data, response) = try await HTTP.data(request)
		switch response.statusCode {
		case 200..<300: return try session(from: data, host: address.host ?? "")
		case 401: throw UserError("Audiobookshelf didn't accept that username and password.")
		case 429: throw UserError("Audiobookshelf turned away too many sign-ins. Try again in a few minutes.")
		default: throw UserError("Audiobookshelf answered \(response.statusCode).")
		}
	}

	/// Signs in through the server's single sign-on (OpenID Connect), as the Audiobookshelf
	/// apps do. The server starts the sign-in for ipabs with a PKCE challenge and a cookie of
	/// its own; `open` shows the sign-in page in a browser and returns the address the browser
	/// comes back to (`redirectURI`, with a code), which the server swaps for a session.
	public static func signInWithBrowser(url: String, redirectURI: String, open: (URL) async throws -> URL) async throws -> (username: String, session: AbsSession) {
		let address = try HTTP.serverAddress(url)
		let verifier = randomText(32)
		let state = randomText(16)
		let challenge = base64URL(Data(SHA256.hash(data: Data(verifier.utf8))))
		var start = URLComponents(url: address.appendingPathComponent("auth/openid"), resolvingAgainstBaseURL: false)!
		start.queryItems = [
			URLQueryItem(name: "response_type", value: "code"),
			URLQueryItem(name: "redirect_uri", value: redirectURI),
			URLQueryItem(name: "code_challenge", value: challenge),
			URLQueryItem(name: "code_challenge_method", value: "S256"),
			URLQueryItem(name: "state", value: state),
		]
		// The server answers with the sign-in page to open, and its cookie for the rest of the sign-in.
		let (body, answer) = try await HTTP.data(HTTP.request(start.url!), session: HTTP.unredirected)
		if answer.statusCode == 400, String(decoding: body, as: UTF8.self).range(of: "redirect_uri", options: .caseInsensitive) != nil {
			throw UserError("This Audiobookshelf doesn't let ipabs sign in yet. Add \(redirectURI) under Settings, Authentication, Allowed Mobile Redirect URIs.")
		}
		guard answer.statusCode == 302, let location = answer.value(forHTTPHeaderField: "Location"), let page = URL(string: location) else {
			throw UserError("This Audiobookshelf couldn't start single sign-on. Check that OpenID Connect is set up under Settings, Authentication.")
		}
		let headers = answer.allHeaderFields.reduce(into: [String: String]()) { fields, field in
			if let name = field.key as? String, let value = field.value as? String { fields[name] = value }
		}
		let cookie = HTTPCookie.cookies(withResponseHeaderFields: headers, for: start.url!).map { "\($0.name)=\($0.value)" }.joined(separator: "; ")

		let back = URLComponents(url: try await open(page), resolvingAgainstBaseURL: false)?.queryItems ?? []
		guard back.first(where: { $0.name == "state" })?.value == state, let code = back.first(where: { $0.name == "code" })?.value else {
			throw UserError("Audiobookshelf didn't finish the sign-in.")
		}
		var finish = URLComponents(url: address.appendingPathComponent("auth/openid/callback"), resolvingAgainstBaseURL: false)!
		finish.queryItems = [
			URLQueryItem(name: "state", value: state),
			URLQueryItem(name: "code", value: code),
			URLQueryItem(name: "code_verifier", value: verifier),
		]
		var request = HTTP.request(finish.url!, headers: ["Cookie": cookie])
		request.httpShouldHandleCookies = false
		let (data, response) = try await HTTP.data(request)
		switch response.statusCode {
		case 200..<300: return try session(from: data, host: address.host ?? "")
		case 401: throw UserError("Your sign-in provider didn't let you in.")
		default: throw UserError("Audiobookshelf couldn't finish the sign-in (\(response.statusCode)).")
		}
	}

	private static func randomText(_ bytes: Int) -> String {
		var generator = SystemRandomNumberGenerator()
		return base64URL(Data((0..<bytes).map { _ in UInt8.random(in: .min ... .max, using: &generator) }))
	}

	private static func base64URL(_ data: Data) -> String {
		data.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
	}

	/// Ends the session on the server.
	public func signOut() async {
		_ = try? await HTTP.data(HTTP.request(address.appendingPathComponent("logout"), method: "POST", headers: ["x-refresh-token": session.refreshToken]))
	}

	/// Runs a request with the session's access token. When the server says the token ran
	/// out, the session is renewed and the request runs once more.
	private func signedIn(_ make: (String) -> URLRequest) async throws -> Data {
		let token = session.accessToken
		let (data, response) = try await HTTP.data(make(token))
		if response.statusCode == 401 {
			try await renew(expired: token)
			let (data, response) = try await HTTP.data(make(session.accessToken))
			return try check(data, response)
		}
		return try check(data, response)
	}

	private func check(_ data: Data, _ response: HTTPURLResponse) throws -> Data {
		switch response.statusCode {
		case 200..<300: return data
		case 401: throw HTTPError(status: 401, message: "Audiobookshelf didn't accept ipabs's session. Sign in again.")
		case 403: throw HTTPError(status: 403, message: "This Audiobookshelf account isn't allowed to do that.")
		default: throw HTTPError(status: response.statusCode, message: "Audiobookshelf answered \(response.statusCode).")
		}
	}

	/// Swaps the refresh token for a new session, once for all the requests whose token ran out.
	private func renew(expired: String) async throws {
		if session.accessToken != expired { return }
		if let renewing { return try await renewing.value }
		let task = Task {
			let (data, response) = try await HTTP.data(HTTP.request(address.appendingPathComponent("auth/refresh"), method: "POST", headers: ["x-refresh-token": session.refreshToken]))
			if response.statusCode == 401 { throw UserError("Audiobookshelf ended ipabs's session. Sign in again.") }
			guard (200..<300).contains(response.statusCode) else { throw UserError("Audiobookshelf answered \(response.statusCode).") }
			session = try Self.session(from: data, host: host).session
			await onRenewed(session)
		}
		renewing = task
		defer { renewing = nil }
		try await task.value
	}

	private func get<T: Decodable>(_ path: String, query: [URLQueryItem] = [], as type: T.Type) async throws -> T {
		var components = URLComponents(url: address.appendingPathComponent(path), resolvingAgainstBaseURL: false)!
		if !query.isEmpty { components.queryItems = query }
		let url = components.url!
		let data = try await signedIn { token in HTTP.request(url, headers: ["Authorization": "Bearer \(token)"]) }
		do {
			return try JSONDecoder().decode(type, from: data)
		} catch {
			throw UserError("\(host) didn't answer like an Audiobookshelf server.")
		}
	}

	// MARK: - What the server has

	struct Progress: Decodable {
		var libraryItemId: String
		var episodeId: String?
		var currentTime: Double?
		var isFinished: Bool?
	}

	struct Library: Decodable {
		var id: String
		var mediaType: String
	}

	struct AudioFile: Decodable {
		var index: Int?
		var ino: String
		var metadata: Metadata
		var duration: Double?
		var bitRate: Int?
		var codec: String?
		var channels: Int?
		var exclude: Bool?
		var metaTags: Tags?

		struct Metadata: Decodable {
			var filename: String?
			var ext: String?
			var size: Int64?
		}

		struct Tags: Decodable { var tagTitle: String? }
	}

	struct AbsChapter: Decodable {
		var id: Int?
		var start: Double
		var title: String?
	}

	struct AbsEpisode: Decodable {
		var id: String
		var title: String?
		var description: String?
		var publishedAt: Double?
		var enclosure: Enclosure?
		var audioFile: AudioFile?
		var duration: Double?

		struct Enclosure: Decodable { var url: String? }
	}

	struct Media: Decodable {
		var metadata: Metadata
		var duration: Double?
		var size: Int64?
		var audioFiles: [AudioFile]?
		var chapters: [AbsChapter]?
		var episodes: [AbsEpisode]?

		struct Metadata: Decodable {
			var title: String?
			var authorName: String?
			var authors: [Author]?
			var author: String?
			var feedUrl: String?
		}

		struct Author: Decodable { var name: String }
	}

	struct Item: Decodable {
		var id: String
		var mediaType: String?
		var updatedAt: Double?
		var isMissing: Bool?
		var isInvalid: Bool?
		var media: Media
	}

	/// Who the session belongs to, and where they are in everything they've played.
	func me() async throws -> (username: String, progress: [Progress]) {
		struct Me: Decodable { var username: String?; var mediaProgress: [Progress]? }
		let me = try await get("api/me", as: Me.self)
		guard let username = me.username else { throw UserError("\(host) didn't answer like an Audiobookshelf server.") }
		return (username, me.mediaProgress ?? [])
	}

	func libraries() async throws -> [Library] {
		struct Answer: Decodable { var libraries: [Library]? }
		return try await get("api/libraries", as: Answer.self).libraries ?? []
	}

	/// Every item in a library, a page at a time.
	func items(_ libraryID: String) async throws -> [Item] {
		struct Page: Decodable { var results: [Item]; var total: Int? }
		var items: [Item] = []
		let pageSize = 200
		var page = 0
		while true {
			let answer = try await get("api/libraries/\(libraryID)/items", query: [
				URLQueryItem(name: "limit", value: "\(pageSize)"),
				URLQueryItem(name: "page", value: "\(page)"),
				URLQueryItem(name: "minified", value: "0"),
			], as: Page.self)
			items += answer.results
			if answer.results.count < pageSize || items.count >= (answer.total ?? Int.max) { return items }
			page += 1
		}
	}

	/// One item in full: a book's audio files and chapters, or a podcast's episodes.
	func item(_ id: String) async throws -> Item {
		try await get("api/items/\(id)", query: [URLQueryItem(name: "expanded", value: "1")], as: Item.self)
	}

	func downloadFile(item: String, ino: String, to path: URL) async throws {
		let url = address.appendingPathComponent("api/items/\(item)/file/\(ino)/download")
		try await download(url, to: path)
	}

	func downloadCover(item: String, to path: URL) async throws {
		var components = URLComponents(url: address.appendingPathComponent("api/items/\(item)/cover"), resolvingAgainstBaseURL: false)!
		components.queryItems = [URLQueryItem(name: "width", value: "600"), URLQueryItem(name: "format", value: "jpeg")]
		try await download(components.url!, to: path)
	}

	private func download(_ url: URL, to path: URL) async throws {
		let token = session.accessToken
		do {
			try await HTTP.download(HTTP.request(url, headers: ["Authorization": "Bearer \(token)"]), to: path)
		} catch let error as HTTPError where error.status == 401 {
			try await renew(expired: token)
			try await HTTP.download(HTTP.request(url, headers: ["Authorization": "Bearer \(session.accessToken)"]), to: path)
		}
	}

	/// Saves where the user is in a book, or with an episode id, an episode.
	func saveProgress(item: String, episode: String?, currentTime: Double, duration: Double, finished: Bool) async throws {
		let progress = finished ? 1 : duration > 0 ? min(1, currentTime / duration) : 0
		let path = "api/me/progress/\(item)" + (episode.map { "/\($0)" } ?? "")
		let url = address.appendingPathComponent(path)
		let body: [String: Any] = ["currentTime": currentTime, "duration": duration, "isFinished": finished, "progress": progress]
		_ = try await signedIn { token in HTTP.request(url, method: "PATCH", headers: ["Authorization": "Bearer \(token)"], json: body) }
	}
}

/// Audiobooks and podcasts from an Audiobookshelf server, with where you are in each
/// kept in step both ways. Books made of several files are merged into one .m4b here,
/// with the chapters Audiobookshelf knows.
public actor AudiobookshelfSource: Source {
	public nonisolated let name = SourceName.audiobookshelf
	public nonisolated let keepsProgress = true
	let client: AudiobookshelfClient
	private let cacheDir: URL
	private var books: [Book]
	/// Shows aren't kept between runs: they appear once the server answers.
	private var shows: [Show] = []
	/// Keys of the books and episodes whose files the server can't find right now.
	private var missing: Set<String> = []
	/// Where each episode's audio is on the server, by episode id.
	private var episodeFiles: [String: (item: String, episode: String, ino: String, ext: String)] = [:]

	init(client: AudiobookshelfClient, cacheDir: URL) {
		self.client = client
		self.cacheDir = cacheDir
		// The books it listed last time, until the server answers. Places from back then
		// may be out of date, so none are trusted until it does.
		books = (JSONFile.read([Book].self, from: cacheDir.appendingPathComponent("books.json")) ?? []).map { book in
			var book = book
			book.spot = nil
			return book
		}
	}

	public func catalog() -> Catalog {
		Catalog(books: books, shows: shows, missing: missing)
	}

	public func refresh() async throws {
		let (_, progress) = try await client.me()
		var places: [String: Client.Progress] = [:]
		for p in progress { places[p.episodeId.map { "\(p.libraryItemId)/\($0)" } ?? p.libraryItemId] = p }
		let before = Dictionary(books.map { ($0.path, $0) }, uniquingKeysWith: { a, _ in a })
		var nextBooks: [Book] = []
		var nextShows: [Show] = []
		var nextFiles: [String: (item: String, episode: String, ino: String, ext: String)] = [:]
		var nextMissing = Set<String>()

		for library in try await client.libraries() {
			// A missing item's files aren't where the server keeps them, maybe only for now (a drive
			// that isn't mounted), so it's kept apart. An invalid one has nothing left to play.
			let items = try await client.items(library.id).filter { $0.isInvalid != true }
			if library.mediaType == "book" {
				for item in items {
					if item.isMissing == true {
						nextMissing.insert(Self.bookKey(item.id))
					} else if item.media.audioFiles != nil {
						if let book = Self.book(item, item.media, progress: places[item.id]) { nextBooks.append(book) }
					} else if let known = before[item.id], known.signature == String(Int(item.updatedAt ?? 0)) {
						var book = known
						book.spot = Self.spot(places[item.id])
						nextBooks.append(book)
					} else {
						let full = try await client.item(item.id)
						if let book = Self.book(full, full.media, progress: places[item.id]) { nextBooks.append(book) }
					}
				}
			} else if library.mediaType == "podcast" {
				for listed in items {
					let item = listed.media.episodes != nil ? listed : try await client.item(listed.id)
					let (show, files) = Self.show(item, progress: places)
					if listed.isMissing == true {
						nextMissing.formUnion(show.episodes.map(\.key))
						continue
					}
					nextShows.append(show)
					for (id, file) in files { nextFiles[id] = file }
				}
			}
		}
		books = nextBooks
		shows = nextShows
		episodeFiles = nextFiles
		missing = nextMissing
		try? JSONFile.write(books, to: cacheDir.appendingPathComponent("books.json"))
	}

	typealias Client = AudiobookshelfClient

	/// Where the server has you. No progress at all means you haven't started.
	static func spot(_ progress: Client.Progress?) -> Spot {
		Spot(positionMs: Int(((progress?.currentTime ?? 0) * 1000).rounded()), finished: progress?.isFinished ?? false)
	}

	static func bookKey(_ itemID: String) -> String { "book:abs:\(itemID)" }

	/// A library item as a book, or nil when it has no audio (an ebook).
	static func book(_ item: Client.Item, _ media: Client.Media, progress: Client.Progress?) -> Book? {
		let files = (media.audioFiles ?? []).filter { $0.exclude != true }.sorted { ($0.index ?? 0) < ($1.index ?? 0) }
		guard let first = files.first else { return nil }
		let codec = (first.codec ?? "").lowercased()
		var ext = (first.metadata.ext ?? "").replacingOccurrences(of: ".", with: "").lowercased()
		if ext == "m4b" { ext = "m4a" }
		let author = media.metadata.authorName?.nilIfEmpty ?? media.metadata.authors?.map(\.name).joined(separator: ", ").nilIfEmpty ?? "Unknown author"
		return Book(
			id: "abs-\(item.id)",
			key: bookKey(item.id),
			source: .audiobookshelf,
			path: item.id,
			files: files.map { fileName($0.ino, $0.metadata.ext ?? "") },
			title: media.metadata.title?.trimmingCharacters(in: .whitespaces).nilIfEmpty ?? "Untitled",
			author: author,
			durationMs: Int(((media.duration ?? files.reduce(0) { $0 + ($1.duration ?? 0) }) * 1000).rounded()),
			sizeBytes: media.size ?? files.reduce(0) { $0 + ($1.metadata.size ?? 0) },
			chapters: (media.chapters ?? []).enumerated().map { index, chapter in
				Chapter(startMs: Int((chapter.start * 1000).rounded()), title: chapter.title?.nilIfEmpty ?? "Chapter \(index + 1)")
			},
			fileTitles: files.map { $0.metaTags?.tagTitle?.nilIfEmpty ?? (($0.metadata.filename ?? "") as NSString).deletingPathExtension },
			audio: AudioInfo(
				codec: codec,
				container: ext,
				// Audiobookshelf doesn't say. Books are recorded at 44.1 or 48 kHz, which every iPod plays.
				sampleRate: 44100,
				bitsPerSample: nil,
				channels: first.channels ?? 2,
				bitrate: (first.bitRate ?? 0) / 1000,
				durationMs: Int(((first.duration ?? 0) * 1000).rounded()),
				lossless: ["flac", "alac"].contains(codec) || codec.hasPrefix("pcm")
			),
			signature: String(Int(item.updatedAt ?? 0)),
			spot: spot(progress)
		)
	}

	/// A podcast item as a show, with the episodes the server has downloaded, newest first.
	static func show(_ item: Client.Item, progress: [String: Client.Progress]) -> (Show, [String: (item: String, episode: String, ino: String, ext: String)]) {
		var files: [String: (item: String, episode: String, ino: String, ext: String)] = [:]
		var episodes: [Episode] = []
		for episode in item.media.episodes ?? [] {
			guard let audio = episode.audioFile else { continue }
			let id = "abs-\(episode.id)"
			let place = progress["\(item.id)/\(episode.id)"]
			files[id] = (item.id, episode.id, audio.ino, audio.metadata.ext ?? "")
			episodes.append(Episode(
				id: id,
				title: episode.title?.trimmingCharacters(in: .whitespaces).nilIfEmpty ?? "Untitled episode",
				publishedAt: (episode.publishedAt ?? 0) / 1000,
				durationMs: Int(((audio.duration ?? episode.duration ?? 0) * 1000).rounded()),
				sizeBytes: audio.metadata.size ?? 0,
				url: episode.enclosure?.url ?? "",
				description: plainText(episode.description ?? ""),
				played: place?.isFinished ?? false,
				positionMs: Int(((place?.currentTime ?? 0) * 1000).rounded())
			))
		}
		episodes.sort { $0.publishedAt > $1.publishedAt }
		let show = Show(
			id: "abs-\(item.id)",
			source: .audiobookshelf,
			title: item.media.metadata.title?.nilIfEmpty ?? "Untitled show",
			author: item.media.metadata.author ?? "",
			feedURL: item.media.metadata.feedUrl ?? "",
			episodes: episodes
		)
		return (show, files)
	}

	/// A book's files are named "<ino><ext>", so a download keeps its extension.
	static func fileName(_ ino: String, _ ext: String) -> String {
		ext.isEmpty || ext.hasPrefix(".") ? ino + ext : "\(ino).\(ext)"
	}

	public func discard(_ item: SourceItem) async {
		switch item {
		case .audiobook(let book):
			try? FileManager.default.removeItem(at: cacheDir.appendingPathComponent("books/\(book.path)"))
		case .podcast(_, let episode):
			if let where_ = episodeFiles[episode.id] {
				try? FileManager.default.removeItem(at: cacheDir.appendingPathComponent("podcasts/\(where_.item)/\(Self.fileName(where_.episode, where_.ext))"))
			}
		case .music:
			break
		}
	}

	/// Downloads an item's files into the cache, until it's on the iPod. A book changed on the server is downloaded again.
	public func files(for item: SourceItem) async throws -> [String] {
		switch item {
		case .podcast(_, let episode):
			guard let where_ = episodeFiles[episode.id] else { throw UserError("Audiobookshelf doesn't list this episode any more.") }
			let path = cacheDir.appendingPathComponent("podcasts/\(where_.item)/\(Self.fileName(where_.episode, where_.ext))")
			if !FileManager.default.fileExists(atPath: path.path) { try await client.downloadFile(item: where_.item, ino: where_.ino, to: path) }
			return [path.path]
		case .audiobook(let book):
			let dir = cacheDir.appendingPathComponent("books/\(book.path)")
			let stamp = dir.appendingPathComponent("signature")
			if let old = try? String(contentsOf: stamp, encoding: .utf8), old != book.signature { try? FileManager.default.removeItem(at: dir) }
			try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
			try book.signature.write(to: stamp, atomically: true, encoding: .utf8)
			var paths: [String] = []
			for (index, name) in book.files.enumerated() {
				let path = dir.appendingPathComponent(String(format: "%03d-%@", index + 1, name))
				let ino = (name as NSString).deletingPathExtension
				if let size = FileManager.default.stat(path.path)?.size {
					// Here from an earlier sync that was cut short: it counts as downloaded.
					HTTP.onBytes?(size)
				} else {
					try await client.downloadFile(item: book.path, ino: ino, to: path)
				}
				paths.append(path.path)
			}
			return paths
		case .music:
			throw UserError("Audiobookshelf brings audiobooks and podcasts.")
		}
	}

	public func artwork(for item: SourceItem, in dir: URL) async -> String? {
		let target: (item: String, name: String)
		switch item {
		case .audiobook(let book): target = (book.path, "abs-\(book.path)-\(book.signature).jpg")
		case .podcast(let show, _): target = (String(show.id.dropFirst("abs-".count)), "abs-show-\(show.id).jpg")
		case .music: return nil
		}
		let path = dir.appendingPathComponent(target.name)
		if FileManager.default.fileExists(atPath: path.path) { return path.path }
		return (try? await client.downloadCover(item: target.item, to: path)) != nil ? path.path : nil
	}

	/// Saves where the iPod is in a book or an episode to the server.
	public func saveProgress(_ spot: Spot, for item: SourceItem) async throws {
		switch item {
		case .audiobook(let book):
			try await client.saveProgress(item: book.path, episode: nil, currentTime: Double(spot.positionMs) / 1000, duration: Double(book.durationMs) / 1000, finished: spot.finished)
			if let index = books.firstIndex(where: { $0.key == book.key }) { books[index].spot = spot }
		case .podcast(let show, let episode):
			guard let where_ = episodeFiles[episode.id] else { return }
			try await client.saveProgress(item: where_.item, episode: where_.episode, currentTime: Double(spot.positionMs) / 1000, duration: Double(episode.durationMs) / 1000, finished: spot.finished)
			if let s = shows.firstIndex(where: { $0.id == show.id }), let e = shows[s].episodes.firstIndex(where: { $0.id == episode.id }) {
				shows[s].episodes[e].played = spot.finished
				shows[s].episodes[e].positionMs = spot.positionMs
			}
		case .music:
			return
		}
	}

	public func signOut() async {
		await client.signOut()
	}
}

/// An episode's notes as plain text, for the iPod: breaks become spaces, other tags go, entities are decoded.
func plainText(_ html: String) -> String {
	var text = html.replacingOccurrences(of: "<(br|/p|/div|/li|/h[0-9])\\b[^>]*>", with: " ", options: [.regularExpression, .caseInsensitive])
	text = text.replacingOccurrences(of: "<[^>]+>", with: "", options: .regularExpression)
	for (entity, value) in ["&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": "\"", "&apos;": "'", "&#39;": "'", "&nbsp;": " "] {
		text = text.replacingOccurrences(of: entity, with: value)
	}
	return text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
}
