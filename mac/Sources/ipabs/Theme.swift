import IpabsCore
import SwiftUI

extension Color {
	init(hex: UInt32) {
		self.init(.sRGB, red: Double((hex >> 16) & 0xFF) / 255, green: Double((hex >> 8) & 0xFF) / 255, blue: Double(hex & 0xFF) / 255)
	}
}

/// The design's colours.
enum Palette {
	static let panel = Color(hex: 0xF5F4F1)
	static let ink = Color(hex: 0x17181B)
	static let header = Color(hex: 0x1B1C1F)
	static let headerText = Color(hex: 0xECEBE7)
	static let headerSubtle = Color(hex: 0xC9CBD0)
	static let headerButton = Color(hex: 0x2C2E33)
	static let line = Color(hex: 0xE4E2DD)
	static let divider = Color(hex: 0xF0EEEA)
	static let secondary = Color(hex: 0x6B6F76)
	static let muted = Color(hex: 0x565A61)
	static let accent = Color(hex: 0x2457D6)
	static let selected = Color(hex: 0xF7F9FE)
	static let pending = Color(hex: 0xE8A33D)
	static let syncing = Color(hex: 0x5B8DEF)
	static let warning = Color(hex: 0x8A5300)
	static let warningBackground = Color(hex: 0xFFFAF0)
	static let good = Color(hex: 0x1F7A4D)
	static let goodBackground = Color(hex: 0xE3F1E9)
	static let chevron = Color(hex: 0x8E9197)
	static let buttonLine = Color(hex: 0xD9D6D0)
	static let badge = Color(hex: 0x1A3A8F)
	static let badgeBackground = Color(hex: 0xEEF3FD)
	static let footer = Color(hex: 0xFAF9F7)
	static let goodText = Color(hex: 0x1D4D35)
	/// A step still to come.
	static let ring = Color(hex: 0xC9C6BF)
	static let segments = Color(hex: 0xF1EFEB)
	/// The stages of a sync, in its bar: downloaded and prepared; what's on the iPod is `accent`.
	static let downloaded = Color(hex: 0xEF9F27)
	static let prepared = Color(hex: 0x1D9E75)
}

extension Kind {
	var title: String {
		switch self {
		case .music: "Music"
		case .audiobook: "Audiobooks"
		case .podcast: "Podcasts"
		}
	}

	/// "3 tracks", or "tracks" when the count isn't known.
	func items(_ count: Int?) -> String {
		let (one, many) = switch self {
		case .music: ("track", "tracks")
		case .audiobook: ("book", "books")
		case .podcast: ("episode", "episodes")
		}
		guard let count else { return many }
		return "\(count.formatted()) \(count == 1 ? one : many)"
	}

	var symbol: String {
		switch self {
		case .music: "music.note"
		case .audiobook: "book"
		case .podcast: "mic"
		}
	}

	var tint: Color {
		switch self {
		case .music: Color(hex: 0x1E3A8A)
		case .audiobook: Color(hex: 0x8A5300)
		case .podcast: Color(hex: 0x2457D6)
		}
	}

	var tile: Color {
		switch self {
		case .music: Color(hex: 0xE8EDFA)
		case .audiobook: Color(hex: 0xFBF0DC)
		case .podcast: Color(hex: 0xE9F0FD)
		}
	}

	/// Its colour in the storage bar.
	var bar: Color {
		switch self {
		case .music: Color(hex: 0x1E3A8A)
		case .audiobook: Color(hex: 0xE8A33D)
		case .podcast: Color(hex: 0x5B8DEF)
		}
	}

	/// The sources it can come from, Off first.
	var choices: [SourceName?] {
		switch self {
		case .music: [nil, .musicFolders, .navidrome]
		case .audiobook: [nil, .audiobookFolders, .audiobookshelf]
		case .podcast: [nil, .audiobookshelf]
		}
	}
}

extension String {
	var capitalizedFirst: String { prefix(1).uppercased() + dropFirst() }
}

extension SourceName {
	/// Its name in the app: a folder is on this Mac.
	var label: String {
		switch self {
		case .musicFolders, .audiobookFolders: "Folder on this Mac"
		case .navidrome, .audiobookshelf: title
		}
	}

	var isFolder: Bool { self == .musicFolders || self == .audiobookFolders }
}

struct Card<Content: View>: View {
	/// Room above the first row and below the last.
	var inset: CGFloat = 0
	@ViewBuilder var content: Content

	var body: some View {
		VStack(spacing: 0) { content }
			.padding(.vertical, inset)
			.background(Color.white)
			.clipShape(RoundedRectangle(cornerRadius: 12))
			.overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(Palette.line))
	}
}

struct RowDivider: View {
	var body: some View {
		Palette.divider.frame(height: 1)
	}
}

struct SectionTitle: View {
	let text: String

	var body: some View {
		Text(text.uppercased())
			.font(.system(size: 11, weight: .semibold))
			.tracking(0.9)
			.foregroundStyle(Palette.secondary)
			.padding(.horizontal, 4)
			.accessibilityAddTraits(.isHeader)
	}
}

struct KindTile: View {
	let kind: Kind
	var size: CGFloat = 34

	var body: some View {
		Image(systemName: kind.symbol)
			.font(.system(size: size * 0.5, weight: .medium))
			.foregroundStyle(kind.tint)
			.frame(width: size, height: size)
			.background(kind.tile, in: RoundedRectangle(cornerRadius: size * 0.26))
			.accessibilityHidden(true)
	}
}

struct Chevron: View {
	var body: some View {
		Image(systemName: "chevron.right")
			.font(.system(size: 12, weight: .semibold))
			.foregroundStyle(Palette.chevron)
			.accessibilityHidden(true)
	}
}

struct Badge: View {
	let count: Int
	let kind: Kind

	var body: some View {
		Text("\(count)")
			.font(.system(size: 12, weight: .semibold))
			.monospacedDigit()
			.foregroundStyle(Palette.badge)
			.padding(.horizontal, 7)
			.frame(minWidth: 22, minHeight: 22)
			.background(Palette.badgeBackground, in: Capsule())
			.accessibilityLabel("\(count) \(count == 1 ? "change" : "changes")")
	}
}

/// A check in a green circle.
struct DoneMark: View {
	var body: some View {
		Image(systemName: "checkmark")
			.font(.system(size: 11, weight: .bold))
			.foregroundStyle(Palette.good)
			.frame(width: 22, height: 22)
			.background(Palette.goodBackground, in: Circle())
			.accessibilityHidden(true)
	}
}

/// A square in a grey circle: a sync the user stopped.
struct StoppedMark: View {
	var body: some View {
		Image(systemName: "stop.fill")
			.font(.system(size: 8, weight: .bold))
			.foregroundStyle(Palette.secondary)
			.frame(width: 22, height: 22)
			.background(Palette.segments, in: Circle())
			.accessibilityHidden(true)
	}
}

/// Something wrong, in a box.
struct Notice: View {
	let message: String

	var body: some View {
		HStack(alignment: .firstTextBaseline, spacing: 8) {
			Image(systemName: "exclamationmark.triangle")
			Text(message).fixedSize(horizontal: false, vertical: true)
			Spacer(minLength: 0)
		}
		.font(.system(size: 13))
		.foregroundStyle(Palette.warning)
		.padding(12)
		.background(Palette.warningBackground, in: RoundedRectangle(cornerRadius: 12))
		.overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(Palette.pending.opacity(0.35)))
	}
}

struct PrimaryButton: ButtonStyle {
	@Environment(\.isEnabled) private var isEnabled

	func makeBody(configuration: Configuration) -> some View {
		configuration.label
			.font(.system(size: 14, weight: .semibold))
			.foregroundStyle(.white)
			.frame(maxWidth: .infinity, minHeight: 44)
			.background(Palette.accent.opacity(isEnabled ? (configuration.isPressed ? 0.85 : 1) : 0.45), in: RoundedRectangle(cornerRadius: 10))
			.contentShape(Rectangle())
	}
}

struct SecondaryButton: ButtonStyle {
	@Environment(\.isEnabled) private var isEnabled
	var wide = false
	var height: CGFloat = 44

	func makeBody(configuration: Configuration) -> some View {
		configuration.label
			.font(.system(size: height < 44 ? 13 : 14, weight: .medium))
			.foregroundStyle(isEnabled ? Palette.ink : Palette.muted)
			.padding(.horizontal, height < 44 ? 10 : 14)
			.frame(maxWidth: wide ? .infinity : nil, minHeight: height)
			.background(configuration.isPressed ? Palette.divider : Color.white, in: RoundedRectangle(cornerRadius: height < 44 ? 8 : 10))
			.overlay(RoundedRectangle(cornerRadius: height < 44 ? 8 : 10).strokeBorder(Palette.buttonLine))
			.contentShape(Rectangle())
	}
}

extension ButtonStyle where Self == SecondaryButton {
	static var small: SecondaryButton { SecondaryButton(height: 32) }
}

/// The dark header of the main screens: the iPod, what's going on, and the way to the settings.
struct HomeHeader: View {
	let title: String
	let subtitle: String
	var dot: Color?
	var plugged = true
	let settings: () -> Void

	var body: some View {
		HStack(spacing: 14) {
			IpodGlyph(plugged: plugged)
			VStack(alignment: .leading, spacing: 3) {
				Text(title)
					.font(.system(size: 19, weight: .semibold))
					.foregroundStyle(Palette.headerText)
					.lineLimit(1)
				HStack(spacing: 7) {
					if let dot { Circle().fill(dot).frame(width: 8, height: 8).accessibilityHidden(true) }
					Text(subtitle).font(.system(size: 13)).foregroundStyle(Palette.headerSubtle).lineLimit(1)
				}
			}
			Spacer(minLength: 0)
			Button(action: settings) {
				Image(systemName: "switch.2")
					.font(.system(size: 16))
					.frame(width: 40, height: 40)
					.background(Palette.headerButton, in: RoundedRectangle(cornerRadius: 10))
					.contentShape(Rectangle())
			}
			.buttonStyle(.plain)
			.foregroundStyle(Palette.headerText)
			.accessibilityLabel("Settings")
		}
		.padding(16)
		.background(Palette.header)
	}
}

/// The iPod in the header: drawn solid when one is plugged in, dashed when not.
struct IpodGlyph: View {
	let plugged: Bool

	var body: some View {
		ZStack {
			if plugged {
				RoundedRectangle(cornerRadius: 8).fill(Palette.panel)
				RoundedRectangle(cornerRadius: 3).fill(Palette.accent).frame(width: 25, height: 18).offset(y: -12.5)
				Circle().fill(Color(hex: 0xDCD9D3)).frame(width: 19, height: 19).offset(y: 10.5)
				Circle().fill(Palette.panel).frame(width: 6.8, height: 6.8).offset(y: 10.5)
			} else {
				RoundedRectangle(cornerRadius: 7.5).strokeBorder(Palette.secondary, style: StrokeStyle(lineWidth: 1.6, dash: [4, 3]))
				RoundedRectangle(cornerRadius: 2.5).strokeBorder(Palette.secondary, lineWidth: 1.4).frame(width: 24, height: 17).offset(y: -12.5)
				Circle().strokeBorder(Palette.secondary, lineWidth: 1.4).frame(width: 18, height: 18).offset(y: 10.5)
			}
		}
		.frame(width: 34, height: 52)
		.accessibilityHidden(true)
	}
}

/// The header of the settings screens: back, and the screen's name.
struct SubHeader: View {
	let title: String
	var kind: Kind?
	let back: () -> Void

	var body: some View {
		HStack(spacing: 4) {
			Button(action: back) {
				Image(systemName: "chevron.left")
					.font(.system(size: 15, weight: .semibold))
					.frame(width: 40, height: 40)
					.contentShape(Rectangle())
			}
			.buttonStyle(.plain)
			.accessibilityLabel("Back")
			if let kind { KindTile(kind: kind, size: 26).padding(.trailing, 6) }
			Text(title).font(.system(size: 17, weight: .semibold)).accessibilityAddTraits(.isHeader)
			Spacer()
		}
		.padding(.horizontal, 8)
		.frame(minHeight: 52)
		.overlay(alignment: .bottom) { Palette.line.frame(height: 1) }
	}
}

/// A choice in a list of choices, with what opens up under it once chosen.
struct RadioRow<Extra: View>: View {
	let title: String
	var detail: String?
	let selected: Bool
	let pick: () -> Void
	@ViewBuilder var extra: Extra

	var body: some View {
		VStack(alignment: .leading, spacing: 0) {
			Button(action: pick) {
				HStack(spacing: 11) {
					Image(systemName: selected ? "largecircle.fill.circle" : "circle")
						.font(.system(size: 16))
						.foregroundStyle(selected ? Palette.accent : Palette.chevron)
					Text(title).font(.system(size: 14, weight: .semibold))
					Spacer(minLength: 8)
					if let detail { Text(detail).font(.system(size: 13)).monospacedDigit().foregroundStyle(Palette.muted) }
				}
				.frame(minHeight: 48)
				.contentShape(Rectangle())
			}
			.buttonStyle(.plain)
			.accessibilityAddTraits(selected ? .isSelected : [])
			// Lined up under the title, past the radio button.
			if selected { extra.padding(.leading, 27).padding(.bottom, 12) }
		}
		.padding(.horizontal, 14)
		.background(selected ? Palette.selected : Color.clear)
	}
}

extension RadioRow where Extra == EmptyView {
	init(title: String, detail: String? = nil, selected: Bool, pick: @escaping () -> Void) {
		self.init(title: title, detail: detail, selected: selected, pick: pick) { EmptyView() }
	}
}

/// One of a few values, as the design draws it: segments on a light track.
struct Segmented<Value: Hashable>: View {
	let options: [(label: String, value: Value)]
	@Binding var selection: Value

	var body: some View {
		HStack(spacing: 2) {
			ForEach(options.indices, id: \.self) { index in
				let option = options[index]
				let on = option.value == selection
				Button { selection = option.value } label: {
					Text(option.label)
						.font(.system(size: 14, weight: on ? .semibold : .medium))
						.foregroundStyle(on ? Palette.ink : Palette.muted)
						.frame(maxWidth: .infinity, minHeight: 34)
						.background {
							if on {
								RoundedRectangle(cornerRadius: 7).fill(Color.white).shadow(color: Palette.ink.opacity(0.18), radius: 1, y: 1)
							}
						}
						.contentShape(Rectangle())
				}
				.buttonStyle(.plain)
				.accessibilityAddTraits(on ? .isSelected : [])
			}
		}
		.padding(3)
		.background(Palette.segments, in: RoundedRectangle(cornerRadius: 9))
	}
}

extension View {
	/// The design's look for a text field: white, with a light border.
	func field() -> some View {
		textFieldStyle(.plain)
			.font(.system(size: 13))
			.padding(.horizontal, 10)
			.frame(minHeight: 34)
			.background(Color.white, in: RoundedRectangle(cornerRadius: 8))
			.overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Palette.buttonLine))
	}
}

/// The design's spinner: a blue arc turning on a grey ring.
struct ArcSpinner: View {
	@Environment(\.accessibilityReduceMotion) private var reduceMotion

	var body: some View {
		// Turned by the clock, once a second. A repeating animation would also repeat, forever,
		// every layout change made in the same update, and the rows around it would sway.
		TimelineView(.animation(paused: reduceMotion)) { timeline in
			let turn = reduceMotion ? 0 : timeline.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 1)
			ZStack {
				Circle().stroke(Palette.buttonLine, lineWidth: 2.2)
				Circle().trim(from: 0, to: 0.25)
					.stroke(Palette.accent, style: StrokeStyle(lineWidth: 2.2, lineCap: .round))
					.rotationEffect(.degrees(turn * 360 - 90))
			}
		}
		.frame(width: 16.5, height: 16.5)
		.frame(width: 22, height: 22)
		.accessibilityHidden(true)
	}
}

/// How far a step has got.
struct ProgressBar: View {
	let fraction: Double

	var body: some View {
		GeometryReader { geometry in
			Capsule().fill(Palette.line)
				.overlay(alignment: .leading) {
					Capsule().fill(Palette.accent).frame(width: geometry.size.width * min(max(fraction, 0), 1))
				}
		}
		.frame(height: 5)
		.accessibilityElement()
		.accessibilityValue("\(Int((fraction * 100).rounded())) percent")
	}
}

/// Several things' progress in one bar, each drawn over the one before it.
struct LayeredBar: View {
	/// From the back: each part's colour and how far it has got.
	let parts: [(color: Color, fraction: Double)]

	var body: some View {
		GeometryReader { geometry in
			Capsule().fill(Palette.line)
				.overlay(alignment: .leading) {
					ZStack(alignment: .leading) {
						ForEach(Array(parts.enumerated()), id: \.offset) { _, part in
							Capsule().fill(part.color).frame(width: geometry.size.width * min(max(part.fraction, 0), 1))
						}
					}
				}
		}
		.frame(height: 5)
		.accessibilityElement()
		.accessibilityValue("\(Int(((parts.last?.fraction ?? 0) * 100).rounded())) percent")
	}
}

/// A switch in a row.
struct SwitchRow: View {
	@Environment(\.isEnabled) private var isEnabled
	let title: String
	@Binding var isOn: Bool

	var body: some View {
		Toggle(isOn: $isOn) {
			Text(title).font(.system(size: 14, weight: .medium)).foregroundStyle(isEnabled ? Palette.ink : Palette.muted)
				.frame(maxWidth: .infinity, alignment: .leading)
		}
		.toggleStyle(.switch)
		.tint(Palette.accent)
		.padding(.horizontal, 14)
		.frame(minHeight: 48)
	}
}
