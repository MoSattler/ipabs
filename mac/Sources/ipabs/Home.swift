import IpabsCore
import SwiftUI

enum Screen: Hashable {
	case settings
	case kind(Kind)
}

/// Everything the menu-bar icon opens. Screens are a stack: the main one at the bottom.
struct Popover: View {
	@State private var path: [Screen] = []

	var body: some View {
		Group {
			switch path.last {
			case nil: Home { path.append($0) }
			case .settings: SettingsScreen(open: { path.append($0) }, back: back)
			case .kind(let kind): KindScreen(kind: kind, back: back)
			}
		}
		.frame(width: 360)
		.background(Palette.panel)
		.foregroundStyle(Palette.ink)
		.clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
		.overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Palette.ink.opacity(0.14)))
		.environment(\.colorScheme, .light)
	}

	private func back() {
		path.removeLast()
	}
}

/// The main screen: what the plugged-in iPod needs, a sync under way, or no iPod.
struct Home: View {
	@Environment(Engine.self) private var engine
	let open: (Screen) -> Void

	var body: some View {
		if case .syncing(let progress) = engine.activity {
			SyncingView(name: engine.ipod?.info.name ?? "iPod", progress: progress, stop: { Task { await engine.stopSync() } }) { open(.settings) }
		} else if let ipod = engine.ipod {
			if ipod.isNew { NewIpodView(ipod: ipod, open: open) } else { ReadyView(ipod: ipod, open: open) }
		} else {
			NoIpodView(open: open)
		}
	}
}

/// A kind, where it comes from, and what's wrong with it or how much it changes.
struct KindRow: View {
	@Environment(Engine.self) private var engine
	let kind: Kind
	var count = 0
	/// Offer to ask a server that couldn't be reached again.
	var retry = false
	let open: () -> Void

	var body: some View {
		let problem = engine.problems[kind]
		let unreachable = retry && problem?.hasPrefix("Can't reach") == true
		Button(action: open) {
			HStack(spacing: 12) {
				KindTile(kind: kind)
				VStack(alignment: .leading, spacing: 1) {
					Text(kind.title).font(.system(size: 14, weight: .semibold))
					if let problem {
						Label(problem, systemImage: "exclamationmark.triangle")
							.font(.system(size: 12.5))
							.foregroundStyle(Palette.warning)
							.lineLimit(1)
					} else {
						Text(engine.settings.source(for: kind)?.label ?? "Off")
							.font(.system(size: 12.5))
							.foregroundStyle(Palette.secondary)
					}
				}
				Spacer(minLength: 8)
				if unreachable {
					Button("Retry") { Task { await engine.retry() } }.buttonStyle(.small)
				} else {
					if count > 0 { Badge(count: count, kind: kind) }
					Chevron()
				}
			}
			.padding(.leading, 12)
			.padding(.trailing, 10)
			.frame(minHeight: 58)
			.padding(.vertical, 8)
			.background(unreachable ? Palette.warningBackground : Color.clear)
			.contentShape(Rectangle())
		}
		.buttonStyle(.plain)
	}
}

struct KindRows: View {
	var counts: [Kind: Int] = [:]
	var retry = false
	let open: (Screen) -> Void

	var body: some View {
		Card {
			ForEach(Array(Kind.allCases.enumerated()), id: \.element) { index, kind in
				if index > 0 { RowDivider() }
				KindRow(kind: kind, count: counts[kind] ?? 0, retry: retry) { open(.kind(kind)) }
			}
		}
	}
}

/// An iPod that's been synced before: what a sync would change, and the buttons to sync or eject.
struct ReadyView: View {
	@Environment(Engine.self) private var engine
	let ipod: ConnectedIpod
	let open: (Screen) -> Void

	var body: some View {
		VStack(spacing: 0) {
			HomeHeader(title: ipod.info.name, subtitle: status.text, dot: status.dot) { open(.settings) }
			VStack(spacing: 12) {
				StorageBar(ipod: ipod)
				if let message = ipod.info.writeBlocker ?? engine.failure { Notice(message: message) }
				KindRows(counts: engine.changes, open: open)
				HStack(spacing: 8) {
					Button { Task { await engine.sync() } } label: {
						Label("Sync now", systemImage: "arrow.triangle.2.circlepath")
					}
					.buttonStyle(PrimaryButton())
					.disabled(engine.activity != .idle || ipod.info.writeBlocker != nil)
					Button { Task { await engine.eject() } } label: {
						Label("Eject", systemImage: "eject")
					}
					.buttonStyle(SecondaryButton())
					.disabled(engine.activity != .idle)
				}
			}
			.padding(14)
		}
	}

	private var status: (text: String, dot: Color?) {
		if engine.activity == .reading { return ("Reading…", nil) }
		if ipod.info.writeBlocker != nil { return ("Can't be synced", Palette.pending) }
		if let held = engine.held { return ("\(Kind.music.items(held)) to take off · sync to go ahead", Palette.pending) }
		if engine.failure != nil { return ("Didn't sync", Palette.pending) }
		let total = engine.changes.values.reduce(0, +)
		return total == 0 ? ("Up to date", nil) : ("\(total) \(total == 1 ? "change" : "changes") to sync", Palette.pending)
	}
}

/// How full the iPod is, by kind.
struct StorageBar: View {
	let ipod: ConnectedIpod

	var body: some View {
		let total = Double(max(ipod.info.totalBytes, 1))
		let bytes = ipod.bytes
		let used = max(0, ipod.info.totalBytes - ipod.info.freeBytes)
		let other = max(0, used - bytes.values.reduce(0, +))
		HStack(spacing: 10) {
			GeometryReader { geometry in
				HStack(spacing: 2) {
					ForEach(Kind.allCases, id: \.self) { kind in
						if let size = bytes[kind], size > 0 {
							Rectangle().fill(kind.bar).frame(width: max(2, geometry.size.width * Double(size) / total))
						}
					}
					if other > 0 { Rectangle().fill(Palette.chevron).frame(width: max(2, geometry.size.width * Double(other) / total)) }
					Spacer(minLength: 0)
				}
			}
			.frame(height: 8)
			.background(Palette.line)
			.clipShape(Capsule())
			Text("\(formatBytes(ipod.info.freeBytes)) free").font(.system(size: 12.5)).foregroundStyle(Palette.muted)
		}
		.accessibilityElement(children: .ignore)
		.accessibilityLabel("Storage: \(formatBytes(used)) used, \(formatBytes(ipod.info.freeBytes)) free")
	}
}

/// No iPod plugged in: how the last sync went, and whether the sources can be reached.
struct NoIpodView: View {
	@Environment(Engine.self) private var engine
	let open: (Screen) -> Void

	var body: some View {
		VStack(spacing: 0) {
			HomeHeader(title: "No iPod", subtitle: subtitle, plugged: false) { open(.settings) }
			VStack(spacing: 12) {
				if let failure = engine.failure { Notice(message: failure) }
				if let last = engine.settings.lastSync { LastSyncCard(last: last) }
				KindRows(retry: true, open: open)
			}
			.padding(14)
		}
	}

	private var subtitle: String {
		if engine.activity == .reading { return "Reading the iPod…" }
		return engine.settings.syncWhenPluggedIn ? "Syncs when you plug it in" : "Plug in your iPod to sync"
	}
}

struct LastSyncCard: View {
	let last: LastSync

	var body: some View {
		HStack(alignment: .top, spacing: 12) {
			Group { if last.stopped == true { StoppedMark() } else { DoneMark() } }.padding(.top, 2)
			VStack(alignment: .leading, spacing: 1) {
				Text("\(last.stopped == true ? "Stopped" : "Synced") \(when)").font(.system(size: 14, weight: .semibold))
				Text(what).font(.system(size: 12.5)).foregroundStyle(Palette.secondary)
				if let first = last.failures.first {
					Text(last.failures.count == 1 ? first : "\(last.failures.count) didn't sync. \(first)")
						.font(.system(size: 12.5))
						.foregroundStyle(Palette.warning)
						.fixedSize(horizontal: false, vertical: true)
				}
			}
			Spacer(minLength: 0)
		}
		.padding(.horizontal, 14)
		.frame(minHeight: 56)
		.padding(.vertical, 8)
		.background(Color.white, in: RoundedRectangle(cornerRadius: 12))
		.overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(Palette.line))
	}

	/// "today 16:44", "yesterday 9:02", "3 Nov 18:10".
	private var when: String {
		let time = last.date.formatted(date: .omitted, time: .shortened)
		let calendar = Calendar.current
		if calendar.isDateInToday(last.date) { return "today \(time)" }
		if calendar.isDateInYesterday(last.date) { return "yesterday \(time)" }
		return "\(last.date.formatted(.dateTime.day().month())) \(time)"
	}

	private var what: String {
		let parts = [
			last.added > 0 ? "\(last.added) added" : nil,
			last.removed > 0 ? "\(last.removed) removed" : nil,
			last.plays > 0 ? "\(last.plays) \(last.plays == 1 ? "play" : "plays") synced" : nil,
		].compactMap { $0 }
		return parts.isEmpty ? "Nothing changed" : parts.joined(separator: " · ")
	}
}

/// An iPod plugged in for the first time: what would go on it, and whether to sync it.
struct NewIpodView: View {
	@Environment(Engine.self) private var engine
	let ipod: ConnectedIpod
	let open: (Screen) -> Void
	@State private var auto = true

	var body: some View {
		let problems = engine.problems
		let chosen = Kind.allCases.filter { engine.settings.source(for: $0) != nil }
		// Only kinds whose source can be asked go on the iPod.
		let ready = chosen.filter { problems[$0] == nil }
		let total = ready.reduce(Int64(0)) { $0 + engine.bytes($1) }
		VStack(spacing: 0) {
			HomeHeader(title: "New iPod", subtitle: "\(formatBytes(ipod.info.freeBytes)) free") { open(.settings) }
			VStack(alignment: .leading, spacing: 12) {
				Text("Sync this iPod?").font(.system(size: 19, weight: .semibold)).padding(.horizontal, 2)
				if let blocker = ipod.info.writeBlocker { Notice(message: blocker) }
				Card {
					ForEach(Array(Kind.allCases.enumerated()), id: \.element) { index, kind in
						if index > 0 { RowDivider() }
						// Each kind leads to its settings, to set it up or put right what's wrong.
						Button { open(.kind(kind)) } label: {
							HStack(spacing: 12) {
								KindTile(kind: kind, size: 30)
								VStack(alignment: .leading, spacing: 1) {
									Text(kind.title).font(.system(size: 14, weight: .semibold))
									if let problem = problems[kind] {
										Label(problem, systemImage: "exclamationmark.triangle")
											.font(.system(size: 12.5))
											.foregroundStyle(Palette.warning)
											.lineLimit(1)
									}
								}
								Spacer(minLength: 8)
								if engine.settings.source(for: kind) == nil {
									Text("Off").font(.system(size: 13)).foregroundStyle(Palette.secondary)
								} else if problems[kind] == nil {
									Text(formatBytes(engine.bytes(kind))).font(.system(size: 13)).monospacedDigit().foregroundStyle(Palette.muted)
								}
								Chevron()
							}
							.padding(.leading, 12)
							.padding(.trailing, 12)
							.frame(minHeight: 48)
							.padding(.vertical, problems[kind] == nil ? 0 : 6)
							.contentShape(Rectangle())
						}
						.buttonStyle(.plain)
					}
					if !ready.isEmpty {
						RowDivider()
						HStack {
							Text(total <= ipod.info.freeBytes ? "Fits" : "Doesn't fit").foregroundStyle(total <= ipod.info.freeBytes ? Palette.muted : Palette.warning)
							Spacer()
							Text("\(formatBytes(total)) of \(formatBytes(ipod.info.freeBytes))").fontWeight(.semibold).monospacedDigit()
						}
						.font(.system(size: 13))
						.padding(.horizontal, 14)
						.frame(minHeight: 42)
						.background(Palette.footer)
					}
				}
				if engine.removals == 0 {
					Label {
						Text("Songs already on it stay.").foregroundStyle(Palette.goodText)
					} icon: {
						Image(systemName: "checkmark").fontWeight(.semibold).foregroundStyle(Palette.good)
					}
					.font(.system(size: 13))
					.padding(.horizontal, 2)
				}
				Card { SwitchRow(title: "Sync whenever it's plugged in", isOn: $auto) }
				HStack(spacing: 8) {
					Button { Task { await engine.setUpIpod(syncWhenPluggedIn: auto) } } label: {
						Label("Sync now", systemImage: "arrow.triangle.2.circlepath")
					}
					.buttonStyle(PrimaryButton())
					.disabled(ready.isEmpty || ipod.info.writeBlocker != nil || engine.activity != .idle)
					Button("Not this iPod") { Task { await engine.dismissIpod() } }.buttonStyle(SecondaryButton())
				}
			}
			.padding(.horizontal, 14)
			.padding(.top, 16)
			.padding(.bottom, 14)
		}
	}
}

/// A sync under way, step by step.
struct SyncingView: View {
	let name: String
	let progress: SyncProgress
	let stop: () -> Void
	let settings: () -> Void

	var body: some View {
		VStack(spacing: 0) {
			HomeHeader(title: name, subtitle: "Syncing · don't unplug", dot: Palette.syncing, settings: settings)
			VStack(spacing: 12) {
				Card(inset: 4) {
					ForEach(Array(progress.steps.enumerated()), id: \.offset) { index, step in
						// Copying is three stages at once, a row each: downloading, preparing, copying.
						if step == .copying {
							ForEach(progress.stages, id: \.self) { stage in stageRow(stage, state: state(index)) }
						} else {
							row(step, state: state(index))
						}
					}
				}
				// Finishing up and ejecting are left to finish.
				if progress.step != .writing, progress.step != .ejecting {
					Button(progress.stopping ? "Stopping…" : "Stop syncing", action: stop)
						.buttonStyle(SecondaryButton(wide: true))
						.disabled(progress.stopping)
				}
			}
			.padding(14)
		}
	}

	private enum State { case done, current, waiting }

	private func state(_ index: Int) -> State {
		let current = progress.steps.firstIndex(of: progress.step) ?? 0
		return index < current ? .done : index == current ? .current : .waiting
	}

	private func mark(_ state: State) -> some View {
		Group {
			switch state {
			case .done: DoneMark()
			case .current: ArcSpinner()
			case .waiting: Circle().strokeBorder(Palette.ring, lineWidth: 2).frame(width: 17, height: 17).frame(width: 22, height: 22).accessibilityHidden(true)
			}
		}
	}

	private func row(_ step: SyncProgress.Step, state: State) -> some View {
		HStack(spacing: 11) {
			mark(state)
			Text(title(step, state)).font(.system(size: 14, weight: state == .current ? .semibold : .regular))
				.foregroundStyle(state == .waiting ? Palette.muted : Palette.ink)
			Spacer(minLength: 0)
		}
		.padding(.horizontal, 14)
		.padding(.vertical, state == .current ? 11 : 0)
		.frame(minHeight: 44)
		.background(state == .current ? Palette.selected : Color.clear)
		.accessibilityElement(children: .combine)
	}

	/// A stage of copying: its count, its bar, and what it's working on. A stage that has done
	/// every item is done, while the others still run.
	private func stageRow(_ stage: SyncProgress.Doing, state step: State) -> some View {
		let count = switch stage {
		case .downloading: progress.downloaded
		case .converting: progress.ready
		case .copying: progress.done
		}
		let state = step == .current && progress.total > 0 && count >= progress.total ? .done : step
		let lane = progress.lanes[stage]
		return HStack(alignment: state == .current ? .top : .center, spacing: 11) {
			mark(state)
			VStack(alignment: .leading, spacing: 7) {
				HStack {
					Text(title(stage, state)).font(.system(size: 14, weight: state == .current ? .semibold : .regular))
						.foregroundStyle(state == .waiting ? Palette.muted : Palette.ink)
					Spacer(minLength: 8)
					// The item it's on, as Finder counts.
					if state == .current, progress.total > 0 {
						Text("\(min(count + 1, progress.total)) of \(progress.total)")
							.font(.system(size: 12.5).monospacedDigit())
							.foregroundStyle(Palette.muted)
					}
				}
				if state == .current, progress.total > 0 {
					ProgressBar(fraction: fraction(stage, count))
					// What it's working on. The amount stays whole; a long title gives way.
					if let lane, lane.index == count {
						HStack(spacing: 4) {
							Text(lane.item).lineLimit(1).truncationMode(.tail)
							if let amount = amount(lane.progress) { Text("· \(amount)").fixedSize() }
						}
						.font(.system(size: 12.5))
						.foregroundStyle(Palette.muted)
					}
				}
			}
			Spacer(minLength: 0)
		}
		.padding(.horizontal, 14)
		.padding(.vertical, state == .current ? 11 : 0)
		.frame(minHeight: 44)
		.background(state == .current ? Palette.selected : Color.clear)
		.accessibilityElement(children: .combine)
	}

	private func title(_ step: SyncProgress.Step, _ state: State) -> String {
		switch step {
		case .progress: state == .done ? "Progress synced with Audiobookshelf" : "Syncing progress with Audiobookshelf"
		case .plays: state == .done ? "\(progress.plays) \(progress.plays == 1 ? "play" : "plays") synced with Navidrome" : "Syncing plays with Navidrome"
		case .copying: state == .done ? "Written to iPod" : "Writing to iPod"
		// Saves the iPod's list of what's on it, once everything is copied.
		case .writing: "Finishing up"
		case .ejecting: "Ejecting"
		}
	}

	private func title(_ stage: SyncProgress.Doing, _ state: State) -> String {
		switch stage {
		case .downloading: state == .done ? "Downloaded" : "Downloading"
		case .converting: state == .done ? "Prepared" : "Preparing"
		case .copying: state == .done ? "Written to iPod" : "Writing to iPod"
		}
	}

	/// How far an item has got: "1.2 GB of 2.4 GB", or "45%".
	private func amount(_ progress: SyncProgress.ItemProgress?) -> String? {
		switch progress {
		case .bytes(let done, let of)?: "\(formatBytes(done)) of \(formatBytes(of))"
		case .fraction(let fraction)?: "\(Int(fraction * 100))%"
		case nil: nil
		}
	}

	/// How far a stage is through the items, with the one it's on counted as far as it has got.
	private func fraction(_ stage: SyncProgress.Doing, _ count: Int) -> Double {
		var part = 0.0
		if let lane = progress.lanes[stage], lane.index == count {
			switch lane.progress {
			case .bytes(let done, let of)?: part = of > 0 ? Double(done) / Double(of) : 0
			case .fraction(let fraction)?: part = fraction
			case nil: break
			}
		}
		return (Double(count) + min(max(part, 0), 1)) / Double(progress.total)
	}
}
