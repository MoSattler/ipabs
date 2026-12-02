import AppKit
import IpabsCore
import SwiftUI

struct SettingsScreen: View {
	@Environment(Engine.self) private var engine
	let open: (Screen) -> Void
	let back: () -> Void
	@State private var atLogin = LoginItem.isOn
	@State private var loginError: String?
	@State private var exportError: String?

	var body: some View {
		VStack(spacing: 0) {
			SubHeader(title: "Settings", back: back)
			VStack(alignment: .leading, spacing: 16) {
				VStack(alignment: .leading, spacing: 7) {
					SectionTitle(text: "On the iPod")
					KindRows(open: open)
				}
				VStack(alignment: .leading, spacing: 7) {
					SectionTitle(text: "Syncing")
					Card {
						SwitchRow(title: "Sync when plugged in", isOn: setting(\.syncWhenPluggedIn))
						RowDivider()
						// Only an iPod that syncs when plugged in is checked.
						SwitchRow(title: "Sync changes every 30 minutes", isOn: setting(\.syncEvery30Minutes))
							.disabled(!engine.settings.syncWhenPluggedIn)
						RowDivider()
						SwitchRow(title: "Eject when done", isOn: setting(\.ejectWhenDone))
						RowDivider()
						SwitchRow(title: "Open at login", isOn: Binding(get: { atLogin }, set: { on in
							do {
								try LoginItem.set(on)
								loginError = nil
							} catch {
								loginError = error.localizedDescription
							}
							atLogin = LoginItem.isOn
						}))
					}
					if let loginError { Text(loginError).font(.system(size: 12.5)).foregroundStyle(Palette.warning).padding(.horizontal, 4) }
				}
				VStack(alignment: .leading, spacing: 7) {
					SectionTitle(text: "About")
					Card {
						HStack {
							Text("Version").font(.system(size: 14, weight: .medium))
							Spacer(minLength: 8)
							Text(AppInfo.version).font(.system(size: 13)).monospacedDigit().foregroundStyle(Palette.muted).textSelection(.enabled)
						}
						.padding(.horizontal, 14)
						.frame(minHeight: 48)
						RowDivider()
						HStack {
							Text("Logs").font(.system(size: 14, weight: .medium))
							Spacer(minLength: 8)
							Button("Export…") {
								do {
									_ = try LogExport.run(engine)
									exportError = nil
								} catch {
									exportError = "Couldn't save the log: \(error.localizedDescription)"
								}
							}
							.buttonStyle(.small)
						}
						.padding(.horizontal, 14)
						.frame(minHeight: 48)
					}
					if let exportError { Text(exportError).font(.system(size: 12.5)).foregroundStyle(Palette.warning).padding(.horizontal, 4) }
				}
				Button("Quit ipabs") { NSApp.terminate(nil) }.buttonStyle(SecondaryButton(wide: true))
			}
			.padding(.horizontal, 14)
			.padding(.vertical, 16)
		}
	}

	private func setting(_ key: WritableKeyPath<IpabsCore.Settings, Bool>) -> Binding<Bool> {
		Binding(get: { engine.settings[keyPath: key] }, set: { on in Task { await engine.update { $0[keyPath: key] = on } } })
	}
}

/// Where a kind comes from, and what of it goes on the iPod.
struct KindScreen: View {
	@Environment(Engine.self) private var engine
	let kind: Kind
	let back: () -> Void
	/// A switch away from the current source, waiting for the user to confirm it.
	@State private var switching: SourceName??

	var body: some View {
		let current = engine.settings.source(for: kind)
		ZStack {
			VStack(spacing: 0) {
				SubHeader(title: kind.title, kind: kind, back: back)
				ScrollView {
					VStack(alignment: .leading, spacing: 16) {
						VStack(alignment: .leading, spacing: 7) {
							SectionTitle(text: "Source")
							Card {
								ForEach(Array(kind.choices.enumerated()), id: \.offset) { index, choice in
									if index > 0 { RowDivider() }
									RadioRow(title: choice?.label ?? "Off", selected: choice == current, pick: { choose(choice) }) {
										if let choice { SourceDetail(kind: kind, source: choice) }
									}
								}
							}
						}
						if current != nil {
							VStack(alignment: .leading, spacing: 7) {
								SectionTitle(text: "On the iPod")
								Rules(kind: kind)
							}
						}
						if kind == .music, current == .navidrome {
							Label {
								Text("Plays sync to Navidrome").foregroundStyle(Palette.goodText)
							} icon: {
								Image(systemName: "checkmark").fontWeight(.semibold).foregroundStyle(Palette.good)
							}
							.font(.system(size: 13))
							.padding(.horizontal, 4)
						}
					}
					.padding(.horizontal, 14)
					.padding(.vertical, 16)
				}
				.frame(maxHeight: 560)
				.fixedSize(horizontal: false, vertical: true)
			}
			if let switching, let current {
				ConfirmSheet(
					title: switching == nil ? "Turn off \(kind.title.lowercased())?" : switching!.isFolder ? "Switch to a folder?" : "Switch to \(switching!.title)?",
					message: message(from: current),
					confirm: switching == nil ? "Turn off" : "Switch",
					cancel: { self.switching = nil },
					accept: {
						self.switching = nil
						set(switching)
					}
				)
			}
		}
	}

	private func message(from current: SourceName) -> String {
		let count = engine.syncedCount(kind)
		let owner = current.isFolder ? "Your folder’s" : "\(current.title)’s"
		return "\(owner) \(kind.items(count)) \(count == 1 ? "comes" : "come") off the iPod at the next sync."
	}

	/// Switching from Off needs no asking: nothing comes off the iPod.
	private func choose(_ source: SourceName?) {
		let current = engine.settings.source(for: kind)
		guard source != current else { return }
		if current == nil { set(source) } else { switching = .some(source) }
	}

	private func set(_ source: SourceName?) {
		let kind = kind
		Task {
			await engine.update { settings in
				switch kind {
				case .music: settings.musicSource = source == .navidrome ? .navidrome : source == .musicFolders ? .folder : .off
				case .audiobook: settings.audiobookSource = source == .audiobookshelf ? .audiobookshelf : source == .audiobookFolders ? .folder : .off
				case .podcast: settings.podcastSource = source == .audiobookshelf ? .audiobookshelf : .off
				}
			}
		}
	}
}

/// Under a chosen source: its folders, or the server it's signed in to.
struct SourceDetail: View {
	@Environment(Engine.self) private var engine
	let kind: Kind
	let source: SourceName

	var body: some View {
		VStack(alignment: .leading, spacing: 8) {
			switch source {
			case .musicFolders, .audiobookFolders:
				Folders(kind: kind)
			case .navidrome:
				if let account = engine.settings.navidrome { Account(account: account, source: source) } else { NavidromeSignIn() }
			case .audiobookshelf:
				if let account = engine.settings.audiobookshelf { Account(account: account, source: source) } else { AudiobookshelfSignIn() }
			}
			if let problem = engine.problems[kind], problem != "Not signed in", problem != "No folder yet" {
				HStack(spacing: 8) {
					Label(problem, systemImage: "exclamationmark.triangle").font(.system(size: 12.5)).foregroundStyle(Palette.warning)
					Spacer(minLength: 0)
					Button("Retry") { Task { await engine.retry() } }.buttonStyle(.small)
				}
			}
		}
	}
}

struct Folders: View {
	@Environment(Engine.self) private var engine
	let kind: Kind

	private var folders: [String] { kind == .music ? engine.settings.musicFolders : engine.settings.audiobookFolders }

	var body: some View {
		VStack(alignment: .leading, spacing: 6) {
			ForEach(folders, id: \.self) { folder in
				HStack(spacing: 8) {
					Image(systemName: "folder").foregroundStyle(Palette.secondary).accessibilityHidden(true)
					Text(abbreviated(folder)).lineLimit(1).truncationMode(.middle)
					Spacer(minLength: 0)
					Button { change { $0.removeAll { $0 == folder } } } label: {
						Image(systemName: "xmark").frame(width: 24, height: 24).contentShape(Rectangle())
					}
					.buttonStyle(.plain)
					.foregroundStyle(Palette.secondary)
					.accessibilityLabel("Remove \(abbreviated(folder))")
				}
				.font(.system(size: 13))
				.padding(.leading, 10)
				.padding(.trailing, 4)
				.frame(minHeight: 34)
				.background(Color.white, in: RoundedRectangle(cornerRadius: 8))
				.overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Palette.line))
			}
			Button {
				if let folder = chooseFolder() { change { if !$0.contains(folder) { $0.append(folder) } } }
			} label: {
				Label("Add a folder", systemImage: "plus")
			}
			.buttonStyle(.small)
		}
	}

	private func change(_ edit: @escaping (inout [String]) -> Void) {
		let kind = kind
		Task {
			await engine.update { settings in
				if kind == .music { edit(&settings.musicFolders) } else { edit(&settings.audiobookFolders) }
			}
		}
	}
}

/// Who the app is signed in as, and the way out.
struct Account: View {
	@Environment(Engine.self) private var engine
	let account: ServerAccount
	let source: SourceName

	var body: some View {
		HStack(spacing: 8) {
			Text("\(account.username) · \(account.host)").font(.system(size: 13)).foregroundStyle(Palette.muted).lineLimit(1)
			Spacer(minLength: 0)
			Button("Sign out") { Task { await engine.signOut(source) } }.buttonStyle(.small)
		}
	}
}

struct NavidromeSignIn: View {
	@Environment(Engine.self) private var engine
	@State private var server = ""
	@State private var apiKey = ""
	@State private var busy = false
	@State private var error: String?

	var body: some View {
		VStack(alignment: .leading, spacing: 8) {
			TextField("Server address", text: $server).textContentType(.URL).field()
			SecureField("API key", text: $apiKey).field()
			if let error { Text(error).font(.system(size: 12.5)).foregroundStyle(Palette.warning).fixedSize(horizontal: false, vertical: true) }
			Button(busy ? "Signing in…" : "Sign in") {
				Task {
					busy = true
					defer { busy = false }
					do {
						try await engine.signInToNavidrome(url: server, apiKey: apiKey)
					} catch {
						self.error = error.localizedDescription
					}
				}
			}
			.buttonStyle(.small)
			.disabled(busy || server.isEmpty || apiKey.isEmpty)
		}
	}
}

struct AudiobookshelfSignIn: View {
	@Environment(Engine.self) private var engine
	@State private var server = ""
	@State private var username = ""
	@State private var password = ""
	@State private var busy = false
	@State private var error: String?

	var body: some View {
		VStack(alignment: .leading, spacing: 8) {
			TextField("Server address", text: $server).textContentType(.URL).field()
			TextField("Username", text: $username).textContentType(.username).field()
			SecureField("Password", text: $password).textContentType(.password).field()
			if let error { Text(error).font(.system(size: 12.5)).foregroundStyle(Palette.warning).fixedSize(horizontal: false, vertical: true) }
			HStack(spacing: 8) {
				Button(busy ? "Signing in…" : "Sign in") {
					signIn { try await engine.signInToAudiobookshelf(url: server, username: username, password: password) }
				}
				.disabled(busy || server.isEmpty || username.isEmpty || password.isEmpty)
				Button("Single sign-on") {
					signIn { try await engine.signInToAudiobookshelf(url: server, redirectURI: WebSignIn.redirectURI, browser: WebSignIn.shared.open) }
				}
				.disabled(busy || server.isEmpty)
			}
			.buttonStyle(.small)
		}
	}

	private func signIn(_ attempt: @escaping () async throws -> Void) {
		Task {
			busy = true
			defer { busy = false }
			do {
				try await attempt()
				error = nil
			} catch where WebSignIn.cancelled(error) {
				return
			} catch {
				self.error = error.localizedDescription
			}
		}
	}
}

/// What of a kind goes on the iPod.
struct Rules: View {
	@Environment(Engine.self) private var engine
	let kind: Kind

	var body: some View {
		let settings = engine.settings
		switch kind {
		case .music:
			let playlists = settings.musicSource == .navidrome
			Card {
				RadioRow(title: "All music", detail: size { $0.musicRule = .all }, selected: !playlists || settings.musicRule == .all) {
					update { $0.musicRule = .all }
				}
				if playlists {
					RowDivider()
					RadioRow(title: "Playlists", detail: size { $0.musicRule = .playlists }, selected: settings.musicRule == .playlists, pick: { update { $0.musicRule = .playlists } }) {
						Playlists()
					}
				}
			}
		case .audiobook:
			let inProgress = settings.audiobookSource == .audiobookshelf
			Card {
				RadioRow(title: "All unfinished books", detail: size { $0.bookRule = .unfinished }, selected: !inProgress || settings.bookRule == .unfinished) {
					update { $0.bookRule = .unfinished }
				}
				if inProgress {
					RowDivider()
					RadioRow(title: "Books in progress", detail: size { $0.bookRule = .inProgress }, selected: settings.bookRule == .inProgress) {
						update { $0.bookRule = .inProgress }
					}
				}
			}
		case .podcast:
			Card {
				VStack(alignment: .leading, spacing: 10) {
					HStack {
						Text("Newest unplayed of each show").font(.system(size: 14, weight: .semibold))
						Spacer(minLength: 8)
						if let size = size({ _ in }) { Text(size).font(.system(size: 13)).monospacedDigit().foregroundStyle(Palette.muted) }
					}
					Segmented(
						options: [("1", 1), ("3", 3), ("5", 5), ("All", 0)],
						selection: Binding(get: { settings.podcastNewest }, set: { count in update { $0.podcastNewest = count } })
					)
				}
				.padding(.horizontal, 14)
				.padding(.vertical, 12)
			}
		}
	}

	/// How much room the rule takes, when the source has said what it has.
	private func size(_ change: (inout IpabsCore.Settings) -> Void) -> String? {
		let bytes = engine.bytes(kind, with: change)
		return bytes > 0 ? formatBytes(bytes) : nil
	}

	private func update(_ change: @escaping (inout IpabsCore.Settings) -> Void) {
		Task { await engine.update(change) }
	}
}

/// Navidrome's playlists, to tick.
struct Playlists: View {
	@Environment(Engine.self) private var engine

	var body: some View {
		VStack(alignment: .leading, spacing: 0) {
			if engine.playlists.isEmpty {
				Text("No playlists yet").font(.system(size: 13)).foregroundStyle(Palette.secondary)
			}
			ForEach(engine.playlists, id: \.id) { playlist in
				Toggle(isOn: Binding(
					get: { engine.settings.musicPlaylists.contains(playlist.id) },
					set: { on in
						Task {
							await engine.update { settings in
								settings.musicPlaylists.removeAll { $0 == playlist.id }
								if on { settings.musicPlaylists.append(playlist.id) }
							}
						}
					}
				)) {
					HStack {
						Text(playlist.name).lineLimit(1)
						Spacer(minLength: 8)
						Text(playlist.trackKeys.count.formatted()).font(.system(size: 13)).monospacedDigit().foregroundStyle(Palette.muted)
					}
					.font(.system(size: 13.5))
				}
				.toggleStyle(.checkbox)
				.frame(minHeight: 36)
			}
		}
	}
}

/// Asks before a switch takes things off the iPod.
struct ConfirmSheet: View {
	let title: String
	let message: String
	let confirm: String
	let cancel: () -> Void
	let accept: () -> Void

	var body: some View {
		ZStack {
			Color.black.opacity(0.28).onTapGesture(perform: cancel)
			VStack(alignment: .leading, spacing: 8) {
				Text(title).font(.system(size: 16, weight: .semibold)).accessibilityAddTraits(.isHeader)
				Text(message).font(.system(size: 13)).foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
				HStack(spacing: 8) {
					Button("Cancel", action: cancel).buttonStyle(SecondaryButton(wide: true)).keyboardShortcut(.cancelAction)
					Button(confirm, action: accept).buttonStyle(PrimaryButton()).keyboardShortcut(.defaultAction)
				}
				.padding(.top, 8)
			}
			.padding(16)
			.background(Color.white, in: RoundedRectangle(cornerRadius: 14))
			.shadow(color: .black.opacity(0.2), radius: 18, y: 8)
			.padding(20)
			.accessibilityAddTraits(.isModal)
		}
	}
}
