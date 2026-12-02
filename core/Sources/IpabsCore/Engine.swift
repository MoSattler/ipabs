import Foundation
import Observation

/// Where sign-ins are kept: the system keychain on a Mac.
public protocol SecretStore: Sendable {
	func get(_ account: String) -> String?
	func set(_ value: String, for account: String) throws
	func delete(_ account: String)
}

/// A plugged-in iPod, as last read.
public struct ConnectedIpod: Sendable {
	public var info: IpodInfo
	public var tracks: [IpodTrack]
	public var playlists: [IpodPlaylist]
	public var record: DeviceRecord

	/// Plugged in for the first time: the user hasn't said whether to sync it.
	public var isNew: Bool { record.autoSync == nil }

	/// Room each kind takes on it. The rest of the used space is everything else.
	public var bytes: [Kind: Int64] {
		var bytes: [Kind: Int64] = [:]
		for track in tracks {
			switch track.kind {
			case .music: bytes[.music, default: 0] += track.size
			case .audiobook: bytes[.audiobook, default: 0] += track.size
			case .podcast: bytes[.podcast, default: 0] += track.size
			case .video: break
			}
		}
		return bytes
	}
}

/// What the app is doing.
public enum Activity: Equatable, Sendable {
	case idle
	/// Reading the iPod and asking the sources what they have.
	case reading
	case syncing(SyncProgress)
}

public struct SyncProgress: Equatable, Sendable {
	public enum Step: Equatable, Sendable {
		/// Asking the sources what they have now, and where they have you.
		case asking
		/// Where you are in books and episodes, to Audiobookshelf.
		case progress
		/// Plays, to Navidrome.
		case plays
		case copying
		case writing
		case ejecting
	}

	/// The steps this sync takes, in order.
	public var steps: [Step]
	public var step: Step
	/// The sources it asks first.
	public var sources: [SourceName] = []
	/// The stages each item goes through. They run at once, each on its own item.
	public enum Doing: Hashable, Sendable { case downloading, converting, copying }
	/// How far an item has got: bytes while it downloads or copies, how much of its length while it converts.
	public enum ItemProgress: Equatable, Sendable {
		case bytes(Int64, of: Int64)
		case fraction(Double)
	}
	/// The stages this sync's items go through, each shown with its own count.
	public var stages: [Doing] = [.copying]
	/// The item a stage is working on, and how far it has got with it.
	public struct Lane: Equatable, Sendable {
		public var item: String
		/// Which item, from 0.
		public var index: Int
		public var progress: ItemProgress?
	}
	public var lanes: [Doing: Lane] = [:]
	/// How many items are copied, of how many, and how many are downloaded and ready to copy.
	public var done = 0
	public var total = 0
	public var downloaded = 0
	public var ready = 0
	/// Plays sent.
	public var plays = 0
	/// The user stopped it: it ends after the item it's on.
	public var stopping = false
}

/// The app without its window: settings, sources and the plugged-in iPod, and what's done
/// with them. The menu-bar app shows it and calls in.
@MainActor @Observable
public final class Engine {
	/// How often the sources are asked again, with "Sync changes every 30 minutes" on.
	public static let checkEvery: Duration = .seconds(30 * 60)
	/// How old the sources' answer can be when the panel opens before they're asked again.
	static let freshFor: Duration = .seconds(2 * 60)

	public private(set) var settings: Settings
	/// The plugged-in iPod, once read.
	public private(set) var ipod: ConnectedIpod?
	public private(set) var activity: Activity = .idle
	/// Why the iPod couldn't be read, synced or ejected.
	public private(set) var failure: String?
	/// What a sync would change, by kind: tracks to add or take off, places to move, plays to send.
	public private(set) var changes: [Kind: Int] = [:]
	/// How many tracks a sync would take off the iPod.
	public private(set) var removals = 0
	/// What each source has, for the settings, even when it can't be asked right now.
	public private(set) var listings: [SourceName: Catalog] = [:]
	public private(set) var tools = Tools(ffmpeg: nil, ffprobe: nil, audioToolbox: false)
	/// What the app did, for a problem report.
	public let log: ActivityLog

	private let paths: AppPaths
	private let secrets: SecretStore
	/// Where disks are mounted: "/Volumes" on a Mac.
	private let volumes: [String]
	private let ejectVolume: @Sendable (String) async throws -> Void
	private var sources: [SourceName: any Source] = [:]
	/// The catalogs of the sources that answered: only these change the iPod.
	private var catalogs: [SourceName: Catalog] = [:]
	private var sourceErrors: [SourceName: String] = [:]
	/// When each source last answered, or failed to.
	@ObservationIgnored private var answered: [SourceName: ContinuousClock.Instant] = [:]
	/// The sources being asked again as the panel opened.
	private var check: Task<Void, Never>?
	@ObservationIgnored private var library = Catalog()
	@ObservationIgnored private var presence = Presence()
	@ObservationIgnored private var plan = Plan()
	/// The mountpoint of an iPod the user said not to sync, until it's unplugged.
	@ObservationIgnored private var dismissed: String?
	@ObservationIgnored private var volumesChangedMeanwhile = false
	/// The sync under way, to stop it.
	@ObservationIgnored private var running: Task<Void, Never>?

	public init(paths: AppPaths, secrets: SecretStore, volumes: [String], eject: @escaping @Sendable (String) async throws -> Void) {
		self.paths = paths
		self.secrets = secrets
		self.volumes = volumes
		ejectVolume = eject
		log = ActivityLog(folder: paths.logs)
		settings = JSONFile.read(Settings.self, from: paths.data.appendingPathComponent("settings.json")) ?? Settings()
	}

	/// What's wrong with each kind's source, such as "Can't reach Navidrome".
	public var problems: [Kind: String] {
		var problems: [Kind: String] = [:]
		for kind in Kind.allCases {
			guard let name = settings.source(for: kind) else { continue }
			if sources[name] == nil {
				problems[kind] = "Not signed in"
			} else if (name == .musicFolders && settings.musicFolders.isEmpty) || (name == .audiobookFolders && settings.audiobookFolders.isEmpty) {
				problems[kind] = "No folder yet"
			} else if let error = sourceErrors[name] {
				problems[kind] = error
			}
		}
		return problems
	}

	public var needsYou: Bool { ipod?.isNew == true || failure != nil }

	/// Whether the sources are being asked again, as the panel opened.
	public var checking: Bool { check != nil }

	/// Navidrome's playlists, Starred first.
	public var playlists: [LibraryPlaylist] { listings[.navidrome]?.playlists ?? [] }

	// MARK: - Starting, and iPods coming and going

	public func start() async {
		tools = await Tools.find()
		log.write("ffmpeg: \(tools.ffmpeg ?? "not found")\(tools.audioToolbox ? ", with Apple's AAC encoder" : "")")
		log.write("Settings: \(settings.summary)")
		sources[.musicFolders] = MusicFolders(folders: settings.musicFolders, cacheURL: paths.cache.appendingPathComponent("music.json"), tools: tools)
		sources[.audiobookFolders] = AudiobookFolders(
			folders: settings.audiobookFolders,
			cacheURL: paths.cache.appendingPathComponent("audiobooks.json"),
			progressURL: paths.data.appendingPathComponent("audiobook-progress.json"),
			tools: tools
		)
		if let account = settings.navidrome, let key = secrets.get(SourceName.navidrome.rawValue), let client = try? NavidromeClient(url: account.url, apiKey: key) {
			sources[.navidrome] = NavidromeSource(client: client, cacheDir: cacheDir(.navidrome))
		}
		if let account = settings.audiobookshelf, let saved = secrets.get(SourceName.audiobookshelf.rawValue),
		   let session = try? JSONDecoder().decode(AbsSession.self, from: Data(saved.utf8)) {
			_ = try? useAudiobookshelf(url: account.url, session: session)
		}
		for (name, source) in sources { listings[name] = await source.catalog() }
		await volumesChanged()
		if ipod == nil {
			await ask(nil)
			relocate()
		}
		Task { [weak self] in
			while true {
				try? await Task.sleep(for: Self.checkEvery)
				guard let self else { return }
				await checkForChanges()
			}
		}
	}

	/// Looks for a plugged-in iPod. Call it at start, and whenever a disk mounts or unmounts.
	public func volumesChanged() async {
		guard activity == .idle else {
			volumesChangedMeanwhile = true
			return
		}
		let mounts = Ipod.find(in: volumes)
		if let dismissed, !mounts.contains(where: { $0.mountpoint == dismissed }) { self.dismissed = nil }
		if let ipod, mounts.contains(where: { $0.mountpoint == ipod.info.mountpoint }) { return }
		if ipod != nil || failure != nil {
			if let ipod { log.write("\(ipod.info.name) is gone") }
			ipod = nil
			failure = nil
			relocate()
		}
		if let mount = mounts.first(where: { $0.mountpoint != dismissed }) { await load(mount.mountpoint) }
	}

	private func load(_ mountpoint: String) async {
		// Reading an iPod asks the sources itself.
		check?.cancel()
		activity = .reading
		log.write("Reading the iPod at \(mountpoint)")
		async let asked: Void = ask(nil)
		do {
			let ipod = try await read(mountpoint)
			self.ipod = ipod
			let info = ipod.info
			log.write("Read \(info.name): \(info.modelName ?? "unknown model") (\(info.modelNumber ?? "?"), \(info.generation ?? "unknown generation")), \(ipod.tracks.count) tracks, \(ipod.record.items.count) of them ipabs's, \(formatBytes(info.freeBytes)) free\(ipod.isNew ? ", new" : "")")
			if let blocker = info.writeBlocker { log.write("Can't sync it: \(blocker)") }
		} catch {
			failure = "Couldn't read the iPod: \(error.localizedDescription)"
			log.write(failure!)
		}
		await asked
		activity = .idle
		relocate()
		if syncsOnItsOwn { await syncOnItsOwn("Syncing it, as it's plugged in") }
		await catchUpOnVolumes()
	}

	private func read(_ mountpoint: String) async throws -> ConnectedIpod {
		try await IpodQueue.run {
			let contents = try Ipod.read(at: mountpoint)
			return ConnectedIpod(info: Ipod.info(at: mountpoint), tracks: contents.tracks, playlists: contents.playlists, record: DeviceRecord.read(mountpoint))
		}
	}

	/// Reads the iPod again after a sync, if it's still there.
	private func reload(_ mountpoint: String) async {
		guard ipod?.info.mountpoint == mountpoint else { return }
		if let fresh = try? await read(mountpoint) { ipod = fresh }
		relocate()
	}

	private func catchUpOnVolumes() async {
		guard volumesChangedMeanwhile else { return }
		volumesChangedMeanwhile = false
		await volumesChanged()
	}

	/// The answer for a new iPod: whether to sync it whenever it's plugged in. Syncs it now.
	public func setUpIpod(syncWhenPluggedIn: Bool) async {
		guard var ipod, activity == .idle else { return }
		ipod.record.autoSync = syncWhenPluggedIn
		self.ipod = ipod
		log.write("\(ipod.info.name) is set up to sync \(syncWhenPluggedIn ? "whenever it's plugged in" : "when asked")")
		let record = ipod.record
		let mountpoint = ipod.info.mountpoint
		try? await IpodQueue.run { try record.write(mountpoint) }
		await sync()
	}

	/// "Not this iPod": it's left alone until it's unplugged. Another plugged-in iPod takes its place.
	public func dismissIpod() async {
		guard let ipod, activity == .idle else { return }
		log.write("Leaving \(ipod.info.name) alone until it's unplugged")
		dismissed = ipod.info.mountpoint
		self.ipod = nil
		failure = nil
		relocate()
		await volumesChanged()
	}

	public func eject() async {
		guard let ipod, activity == .idle else { return }
		do {
			try await ejectVolume(ipod.info.mountpoint)
			log.write("Ejected \(ipod.info.name)")
			self.ipod = nil
			failure = nil
			relocate()
		} catch {
			failure = "Couldn't eject the iPod: \(error.localizedDescription)"
			log.write(failure!)
		}
	}

	// MARK: - Sources

	/// Asks the sources the kinds come from what they have now, again.
	public func retry() async {
		await ask(nil)
		relocate()
	}

	/// For the panel that just opened, whose counts of what a sync would change come from the
	/// sources' last answer: asks again those whose answer is more than `freshFor` old. In the
	/// background, with an iPod plugged in and nothing else under way. A sync or a read that starts
	/// meanwhile stops it, as they ask the sources themselves.
	public func askAgainIfStale(at now: ContinuousClock.Instant = .now) async {
		guard ipod != nil, activity == .idle, check == nil else { return }
		let stale = inUse.filter { name in answered[name].map { now - $0 > Self.freshFor } ?? true }
		guard !stale.isEmpty else { return }
		let task = Task {
			await ask(Set(stale))
			if !Task.isCancelled { relocate() }
		}
		check = task
		await task.value
		check = nil
	}

	/// The sources the kinds come from that ipabs can ask, in the kinds' order.
	private var inUse: [SourceName] {
		var names: [SourceName] = []
		for kind in Kind.allCases {
			if let name = settings.source(for: kind), sources[name] != nil, !names.contains(name) { names.append(name) }
		}
		return names
	}

	/// Asks sources what they have; nil asks every source a kind comes from. Those that answer change the iPod.
	private func ask(_ only: Set<SourceName>?) async {
		let asked = inUse.filter { only?.contains($0) ?? true }.compactMap { name in sources[name].map { (name, $0) } }
		// What went wrong, as the app shows it and in full for the log.
		await withTaskGroup(of: (SourceName, (shown: String, full: String)?).self) { group in
			for (name, source) in asked {
				group.addTask {
					do {
						try await source.refresh()
						return (name, nil)
					} catch let error as Unreachable {
						return (name, ("Can't reach \(name.title)", error.localizedDescription))
					} catch {
						return (name, (error.localizedDescription, error.localizedDescription))
					}
				}
			}
			for await (name, error) in group {
				// A stopped sync cut the asking short: the sources stay as they were last asked.
				if Task.isCancelled { continue }
				guard let source = sources[name] else { continue }
				answered[name] = .now
				let catalog = await source.catalog()
				listings[name] = catalog
				sourceErrors[name] = error?.shown
				catalogs[name] = error == nil ? catalog : nil
				if let error {
					log.write("\(name.rawValue): \(error.full)")
				} else {
					let counts = [(catalog.tracks.count, "tracks"), (catalog.playlists.count, "playlists"), (catalog.books.count, "books"), (catalog.shows.count, "shows")]
						.filter { $0.0 > 0 }.map { "\($0.0) \($0.1)" }
					log.write("\(name.rawValue): \(counts.isEmpty ? "nothing" : counts.joined(separator: ", "))")
				}
			}
		}
	}

	private func cacheDir(_ name: SourceName) -> URL {
		paths.cache.appendingPathComponent(name.rawValue)
	}

	/// Signs in to Navidrome with an API key (Navidrome 0.65 and later).
	public func signInToNavidrome(url: String, apiKey: String) async throws {
		let client = try NavidromeClient(url: url, apiKey: apiKey)
		let username = try await client.username()
		try secrets.set(apiKey, for: SourceName.navidrome.rawValue)
		settings.navidrome = ServerAccount(url: client.address.absoluteString, username: username)
		save()
		log.write("Signed in to Navidrome at \(client.host) as \(username)")
		sources[.navidrome] = NavidromeSource(client: client, cacheDir: cacheDir(.navidrome))
		await ask([.navidrome])
		relocate()
	}

	/// Signs in to Audiobookshelf with a username and password. Only the session it gives is kept.
	public func signInToAudiobookshelf(url: String, username: String, password: String) async throws {
		let (name, session) = try await AudiobookshelfClient.signIn(url: url, username: username, password: password)
		try await connectAudiobookshelf(url: url, username: name, session: session)
	}

	/// Signs in to Audiobookshelf through its single sign-on. `browser` shows the sign-in page
	/// and returns the address it came back to.
	public func signInToAudiobookshelf(url: String, redirectURI: String, browser: (URL) async throws -> URL) async throws {
		let (name, session) = try await AudiobookshelfClient.signInWithBrowser(url: url, redirectURI: redirectURI, open: browser)
		try await connectAudiobookshelf(url: url, username: name, session: session)
	}

	private func connectAudiobookshelf(url: String, username: String, session: AbsSession) async throws {
		try secrets.set(String(decoding: try JSONEncoder().encode(session), as: UTF8.self), for: SourceName.audiobookshelf.rawValue)
		let client = try useAudiobookshelf(url: url, session: session)
		settings.audiobookshelf = ServerAccount(url: client.address.absoluteString, username: username)
		save()
		log.write("Signed in to Audiobookshelf at \(client.host) as \(username)")
		await ask([.audiobookshelf])
		relocate()
	}

	private func useAudiobookshelf(url: String, session: AbsSession) throws -> AudiobookshelfClient {
		let secrets = self.secrets
		let client = try AudiobookshelfClient(url: url, session: session) { renewed in
			// The renewed session replaces the old one, which no longer works.
			if let data = try? JSONEncoder().encode(renewed) {
				try? secrets.set(String(decoding: data, as: UTF8.self), for: SourceName.audiobookshelf.rawValue)
			}
		}
		sources[.audiobookshelf] = AudiobookshelfSource(client: client, cacheDir: cacheDir(.audiobookshelf))
		return client
	}

	/// Ends the session and forgets the server, with its downloads. What it put on the iPod stays.
	public func signOut(_ name: SourceName) async {
		if let source = sources[name] as? AudiobookshelfSource { await source.signOut() }
		sources[name] = nil
		catalogs[name] = nil
		listings[name] = nil
		sourceErrors[name] = nil
		secrets.delete(name.rawValue)
		switch name {
		case .navidrome: settings.navidrome = nil
		case .audiobookshelf: settings.audiobookshelf = nil
		case .musicFolders, .audiobookFolders: break
		}
		save()
		log.write("Signed out of \(name.title)")
		try? FileManager.default.removeItem(at: cacheDir(name))
		relocate()
	}

	// MARK: - Settings

	/// Changes the settings: what goes on the iPod, and from where.
	public func update(_ change: (inout Settings) -> Void) async {
		let before = settings
		change(&settings)
		guard settings != before else { return }
		save()
		if settings.summary != before.summary { log.write("Settings: \(settings.summary)") }
		var stale = Set<SourceName>()
		if settings.musicFolders != before.musicFolders, let source = sources[.musicFolders] as? MusicFolders {
			await source.setFolders(settings.musicFolders)
			stale.insert(.musicFolders)
		}
		if settings.audiobookFolders != before.audiobookFolders, let source = sources[.audiobookFolders] as? AudiobookFolders {
			await source.setFolders(settings.audiobookFolders)
			stale.insert(.audiobookFolders)
		}
		// A source that's newly in use is asked first.
		for kind in Kind.allCases {
			if let name = settings.source(for: kind), catalogs[name] == nil { stale.insert(name) }
		}
		for name in stale { catalogs[name] = nil }
		relocate()
		if !stale.isEmpty {
			await ask(stale)
			relocate()
		}
	}

	private func save() {
		try? JSONFile.write(settings, to: paths.data.appendingPathComponent("settings.json"))
	}

	/// Roughly how much room a kind takes on the iPod with the settings as they are, or as `change` makes them.
	public func bytes(_ kind: Kind, with change: (inout Settings) -> Void = { _ in }) -> Int64 {
		var settings = self.settings
		change(&settings)
		return Planner.wantedBytes(Planner.library(listings, settings: settings), settings: settings, caps: Caps.forGeneration(ipod?.info.generation))[kind] ?? 0
	}

	/// How many of a kind's tracks on the plugged-in iPod came from its source; nil without an iPod.
	public func syncedCount(_ kind: Kind) -> Int? {
		guard let ipod, let source = settings.source(for: kind) else { return nil }
		let present = Set(ipod.tracks.map(\.dbid))
		return ipod.record.items.filter { present.contains($0.key) && kindOfKey($0.value.key) == kind && sourceOfKey($0.value.key) == source }.count
	}

	// MARK: - Syncing

	/// Matches the iPod to the sources and works out what a sync would do.
	private func relocate() {
		library = Planner.library(catalogs, settings: settings)
		guard let ipod else {
			presence = Presence()
			plan = Plan()
			changes = [:]
			removals = 0
			return
		}
		presence = Planner.locate(tracks: ipod.tracks, playlists: ipod.playlists, record: ipod.record, library: library)
		plan = Planner.plan(library: library, settings: settings, ready: Set(catalogs.keys), presence: presence, caps: Caps.forGeneration(ipod.info.generation))
		var changes: [Kind: Int] = [:]
		for kind in Kind.allCases { changes[kind] = plan.count(kind) }
		for change in Listening.changes(library, presence).toSources { changes[change.item.kind, default: 0] += 1 }
		changes[.music, default: 0] += newPlays().plays.count
		self.changes = changes
		removals = plan.removes.count
	}

	private func newPlays() -> (plays: [Plays.New], counted: [String: Int]) {
		let sources = sources
		return Plays.new(library, presence, sent: ipod?.record.plays ?? [:]) { sources[$0]?.takesPlays ?? false }
	}

	private var converter: Converter? {
		tools.ffmpeg.map { Converter(ffmpeg: $0, ffprobe: tools.ffprobe, cacheDir: paths.cache.appendingPathComponent("converted"), audioToolbox: tools.audioToolbox) }
	}

	/// Whether the plugged-in iPod syncs without being asked: the user said so for it, and in the settings.
	private var syncsOnItsOwn: Bool {
		guard let ipod else { return false }
		return ipod.record.autoSync == true && settings.syncWhenPluggedIn && ipod.info.writeBlocker == nil
	}

	/// Syncs the plugged-in iPod without being asked.
	private func syncOnItsOwn(_ why: String) async {
		log.write(why)
		// The sources were asked a moment ago: as the iPod was read, or by the check.
		await sync(asking: false)
	}

	/// Every `checkEvery`, with "Sync changes every 30 minutes" on: asks the sources what they have
	/// now, and syncs the plugged-in iPod if it has changes to sync, theirs or what an earlier sync
	/// left. Only an iPod that syncs on its own, while nothing else is under way.
	func checkForChanges() async {
		var due: Bool { settings.syncEvery30Minutes && syncsOnItsOwn && activity == .idle }
		guard due else { return }
		await ask(nil)
		relocate()
		let total = changes.values.reduce(0, +)
		// While the sources answered, the iPod may have gone, or a sync started.
		guard total > 0, due else { return }
		await syncOnItsOwn("Checked the sources: \(total) \(total == 1 ? "change" : "changes") to sync")
	}

	/// Syncs the plugged-in iPod: the sources are asked what they have now, as their last answer
	/// may be hours old; where you are in books and episodes, and plays, go to them; then the iPod
	/// gets what the rules pick from each kind's source.
	public func sync() async {
		await sync(asking: true)
	}

	/// `asking`: whether to ask the sources first, unless they were asked a moment ago.
	private func sync(asking: Bool) async {
		guard let ipod, activity == .idle, ipod.info.writeBlocker == nil else { return }
		// It asks the sources itself, or they were asked a moment ago.
		check?.cancel()
		failure = nil
		let asked = asking ? inUse : []
		var steps: [SyncProgress.Step] = asked.isEmpty ? [] : [.asking]
		steps += [.copying, .writing]
		if settings.ejectWhenDone { steps.append(.ejecting) }
		var progress = SyncProgress(steps: steps, step: steps[0])
		progress.sources = asked
		progress.stages = Syncer.stages(plan)
		activity = .syncing(progress)
		// A task of its own, so stopping it can cut a download or conversion short.
		let task = Task { await run(ipod, asking: asked) }
		running = task
		await task.value
		running = nil
		await catchUpOnVolumes()
	}

	/// Stops the sync under way after the item it's on, and returns once it has ended. What it
	/// copied stays on the iPod, saved; the rest waits for the next sync. Writing to the iPod
	/// and ejecting it are left to finish.
	public func stopSync() async {
		if let running, case .syncing(var progress) = activity, !progress.stopping, progress.step != .writing, progress.step != .ejecting {
			progress.stopping = true
			// A stopped sync leaves the iPod plugged in.
			progress.steps.removeAll { $0 == .ejecting }
			activity = .syncing(progress)
			log.write("Stopping the sync")
			running.cancel()
		}
		await running?.value
	}

	private func run(_ connected: ConnectedIpod, asking: [SourceName]) async {
		var ipod = connected
		let mountpoint = ipod.info.mountpoint
		var failures: [String] = []
		if !asking.isEmpty {
			await ask(Set(asking))
			relocate()
			// A source that didn't answer leaves its kinds on the iPod as they are.
			if !Task.isCancelled { failures += asking.compactMap { sourceErrors[$0] } }
		}
		let back = Listening.changes(library, presence)
		let plays = newPlays()
		log.write("Syncing \(ipod.info.name): \(back.toSources.count) places and \(plays.plays.count) tracks' plays to send")
		// What you listened to goes back first, in steps of its own when there's any.
		var sending: [SyncProgress.Step] = []
		if back.toSources.contains(where: { $0.item.source == .audiobookshelf }) { sending.append(.progress) }
		if !plays.plays.isEmpty { sending.append(.plays) }
		updateProgress {
			$0.steps.insert(contentsOf: sending, at: $0.steps.firstIndex(of: .copying) ?? 0)
			if let first = sending.first { $0.step = first }
		}
		var record = ipod.record
		for change in back.toSources {
			guard !Task.isCancelled else { break }
			guard let source = sources[change.item.source] else { continue }
			do {
				try await source.saveProgress(change.spot, for: change.item)
				record.listening[change.dbid] = change.spot
			} catch {
				if Task.isCancelled { break }
				failures.append("\(change.item.title): \(error.localizedDescription)")
				if error is Unreachable { break }
			}
		}
		for (dbid, spot) in back.agreed { record.listening[dbid] = spot }
		if !plays.plays.isEmpty { updateProgress { $0.step = .plays } }
		var sent = 0
		for play in plays.plays {
			guard !Task.isCancelled else { break }
			guard let source = sources[play.track.source] else { continue }
			do {
				try await source.savePlays(play.count, lastPlayedAt: play.lastPlayedAt, for: play.track)
				record.plays[play.dbid] = play.total
				sent += play.count
				updateProgress { $0.plays = sent }
			} catch {
				if Task.isCancelled { break }
				failures.append("Plays of \(play.track.title): \(error.localizedDescription)")
				if error is Unreachable { break }
			}
		}
		for (dbid, count) in plays.counted { record.plays[dbid] = count }
		// What the sources were told goes on the iPod right away, so it's never sent twice, even
		// when the sync stops or fails before anything is copied.
		if !back.toSources.isEmpty || !back.agreed.isEmpty || !plays.plays.isEmpty || !plays.counted.isEmpty {
			try? await IpodQueue.run { [record] in
				try record.write(mountpoint)
				try Ipod.flush(mountpoint)
			}
		}

		// The sources took the iPod's places, which can change what the rules pick: a finished book comes off.
		for name in Set(back.toSources.map(\.item.source)) where catalogs[name] != nil {
			if let source = sources[name] { catalogs[name] = await source.catalog() }
		}
		ipod.record = record
		self.ipod = ipod
		relocate()

		var outcome = Syncer.Outcome(record: record)
		if Task.isCancelled {
			outcome.stopped = true
		} else {
			// The sources' answers can change the plan, and with it the stages its items go through.
			let stages = Syncer.stages(plan)
			updateProgress {
				$0.step = .copying
				$0.stages = stages
			}
			log.write("Plan: \(plan.adds.count) to add, \(plan.removes.count) to take off, \(plan.updates.count) places to move, \(plan.playlists.count + plan.removePlaylists.count) playlists to change")
			for skipped in plan.skipped { log.write("Skipped: \(skipped)") }
			do {
				outcome = try await Syncer.run(plan, Syncer.Context(
					ipod: ipod.info,
					record: record,
					converter: converter,
					artDir: ipod.info.supportsArtwork ? paths.cache.appendingPathComponent("covers") : nil,
					sources: sources,
					cacheDir: paths.cache,
					progress: { [weak self] stage, done, total in Task { @MainActor in self?.report(stage, done, total) } }
				))
			} catch {
				failure = error.localizedDescription
				log.write("Sync failed: \(error.localizedDescription)")
				activity = .idle
				await reload(mountpoint)
				return
			}
		}
		failures += outcome.failures
		if outcome.full { failures.insert("The iPod is full, so not everything was copied.", at: 0) }
		let added = outcome.added.values.reduce(0, +)
		settings.lastSync = LastSync(date: Date(), added: added, removed: outcome.removed, plays: sent, failures: failures, stopped: outcome.stopped ? true : nil)
		save()
		log.write("\(outcome.stopped ? "Stopped syncing" : "Synced") \(ipod.info.name): \(added) added, \(outcome.removed) removed, \(sent) plays sent, \(failures.count) didn't sync")
		for failed in failures { log.write("Didn't sync: \(failed)") }
		ipod.record = outcome.record
		self.ipod = ipod

		if settings.ejectWhenDone, !stopping {
			updateProgress { $0.step = .ejecting }
			do {
				try await ejectVolume(mountpoint)
				log.write("Ejected \(ipod.info.name)")
				self.ipod = nil
				activity = .idle
				relocate()
				return
			} catch {
				failure = "Couldn't eject the iPod: \(error.localizedDescription)"
				log.write(failure!)
			}
		}
		if failure == nil, let first = failures.first {
			failure = failures.count == 1 ? first : "\(failures.count) items didn't sync. \(first)"
		}
		activity = .idle
		await reload(mountpoint)
	}

	/// Changes what the sync under way shows.
	private func updateProgress(_ change: (inout SyncProgress) -> Void) {
		guard case .syncing(var progress) = activity else { return }
		change(&progress)
		activity = .syncing(progress)
	}

	/// Whether the user stopped the sync under way.
	private var stopping: Bool {
		if case .syncing(let progress) = activity { progress.stopping } else { false }
	}

	private func report(_ stage: Syncer.Stage, _ index: Int, _ total: Int) {
		guard case .syncing(var progress) = activity, progress.step == .copying || progress.step == .writing else { return }
		switch stage {
		case .started(let doing, let title):
			// Progress reports can arrive late: they never move a sync back a step.
			guard progress.step == .copying else { return }
			progress.lanes[doing] = SyncProgress.Lane(item: title, index: index)
			progress.total = total
		case .advanced(let doing, let along):
			// Only for the item the stage is on now: a late report about the one before is dropped.
			guard progress.step == .copying, progress.lanes[doing]?.index == index else { return }
			progress.lanes[doing]?.progress = along
		case .finished(let doing):
			if progress.lanes[doing]?.index == index { progress.lanes[doing] = nil }
			switch doing {
			case .downloading: progress.downloaded = max(progress.downloaded, index + 1)
			case .converting: progress.ready = max(progress.ready, index + 1)
			case .copying: progress.done = max(progress.done, index + 1)
			}
			progress.total = total
		case .writing:
			progress.step = .writing
			progress.lanes = [:]
		}
		activity = .syncing(progress)
	}
}
