import AppKit
import IpabsCore
import Observation
import SwiftUI

/// The menu-bar icon and the panel it opens: AppKit's own status item, with a panel that ipabs
/// places under the icon itself. The screens differ in height, so whenever the panel's content
/// changes size it's placed again, top edge under the icon, and never drifts down the screen.
@MainActor
final class StatusItem: NSObject {
	private let engine: Engine
	private let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
	private let panel = Panel()
	private let content: NSHostingController<AnyView>
	private var sizeWatch: NSKeyValueObservation?
	private var clickWatches: [Any] = []
	private var spinner: Timer?
	private var frame = 0

	/// Room between the menu bar and the panel, and between the panel and the screen's edge.
	private static let gap: CGFloat = 4
	private static let margin: CGFloat = 6

	init(engine: Engine) {
		self.engine = engine
		content = NSHostingController(rootView: AnyView(Popover().environment(engine)))
		super.init()
		// The content only reports the size it wants; the panel's frame is set here, never by AppKit.
		content.sizingOptions = [.preferredContentSize]
		panel.contentView = content.view
		panel.onCancel = { [weak self] in self?.close() }
		sizeWatch = content.observe(\.preferredContentSize) { [weak self] _, _ in
			MainActor.assumeIsolated { self?.place() }
		}
		if let button = item.button {
			button.target = self
			button.action = #selector(toggle)
			// Like a menu: it opens as the button goes down.
			button.sendAction(on: [.leftMouseDown, .rightMouseDown])
		}
		watchIcon()
	}

	// MARK: - The panel

	@objc private func toggle() {
		if panel.isVisible { close() } else { open() }
	}

	func open() {
		content.view.layoutSubtreeIfNeeded()
		place()
		panel.makeKeyAndOrderFront(nil)
		// The icon shows pressed while the panel is open, as a menu's does. The click that opened it
		// unpresses the button as the mouse goes up, so it's pressed again once that click is over:
		// the button follows a click in the event-tracking run-loop mode, and this waits for the default one.
		item.button?.highlight(true)
		RunLoop.main.perform(inModes: [.default]) { [weak self] in
			MainActor.assumeIsolated {
				guard let self else { return }
				self.item.button?.highlight(self.panel.isVisible)
			}
		}
		// A click anywhere else closes it, as it would a menu: in another app, or in another of ipabs's windows.
		if let outside = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown, .otherMouseDown], handler: { [weak self] _ in
			MainActor.assumeIsolated { self?.close() }
		}) { clickWatches.append(outside) }
		if let inside = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown, .otherMouseDown], handler: { [weak self] event in
			MainActor.assumeIsolated {
				if let self, event.window !== self.panel, event.window !== self.item.button?.window { self.close() }
			}
			return event
		}) { clickWatches.append(inside) }
		// What it shows a sync would change comes from the sources' last answer, maybe hours old.
		Task { await engine.askAgainIfStale() }
	}

	private func close() {
		guard panel.isVisible else { return }
		panel.orderOut(nil)
		item.button?.highlight(false)
		for watch in clickWatches { NSEvent.removeMonitor(watch) }
		clickWatches = []
	}

	/// Puts the panel under the icon, at the size its content wants, within the screen.
	private func place() {
		guard let button = item.button, let buttonWindow = button.window, let screen = buttonWindow.screen ?? NSScreen.main else { return }
		var size = content.preferredContentSize
		if size.width <= 0 || size.height <= 0 { size = content.view.fittingSize }
		guard size.width > 0, size.height > 0 else { return }
		let icon = buttonWindow.convertToScreen(button.convert(button.bounds, to: nil))
		let visible = screen.visibleFrame
		size.height = min(size.height, visible.height - Self.gap - Self.margin)
		let x = min(max(icon.minX, visible.minX + Self.margin), visible.maxX - size.width - Self.margin)
		let top = min(icon.minY, visible.maxY) - Self.gap
		panel.setFrame(NSRect(x: x, y: top - size.height, width: size.width, height: size.height), display: true)
		panel.invalidateShadow()
	}

	// MARK: - The icon

	/// Shows the icon for what the app is doing, and again whenever that changes.
	private func watchIcon() {
		withObservationTracking {
			showIcon()
		} onChange: { [weak self] in
			Task { @MainActor in self?.watchIcon() }
		}
	}

	/// An outline iPod with none plugged in, a filled one with one, turning arrows while
	/// syncing, and a dot when the app needs you.
	private func showIcon() {
		let syncing = if case .syncing = engine.activity { true } else { false }
		if syncing {
			if spinner == nil && !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
				spinner = Timer.scheduledTimer(withTimeInterval: 0.11, repeats: true) { [weak self] _ in
					MainActor.assumeIsolated { self?.turn() }
				}
			}
			item.button?.image = MenuBarIcon.syncing[frame % MenuBarIcon.syncing.count]
		} else {
			spinner?.invalidate()
			spinner = nil
			item.button?.image = MenuBarIcon.ipod(plugged: engine.ipod != nil, dot: engine.needsYou)
		}
		item.button?.setAccessibilityLabel(syncing ? "ipabs, syncing" : engine.needsYou ? "ipabs, needs you" : "ipabs")
	}

	private func turn() {
		frame += 1
		item.button?.image = MenuBarIcon.syncing[frame % MenuBarIcon.syncing.count]
	}
}

/// A borderless panel that takes typing without making ipabs the active app, as a menu-bar panel should.
final class Panel: NSPanel {
	var onCancel: (() -> Void)?

	init() {
		super.init(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: true)
		isOpaque = false
		backgroundColor = .clear
		hasShadow = true
		level = .popUpMenu
		collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .transient, .ignoresCycle]
		isMovable = false
		hidesOnDeactivate = false
		isReleasedWhenClosed = false
		appearance = NSAppearance(named: .aqua)
	}

	override var canBecomeKey: Bool { true }

	/// Escape closes it.
	override func cancelOperation(_ sender: Any?) {
		onCancel?()
	}
}

enum MenuBarIcon {
	private static let size = NSSize(width: 18, height: 18)
	/// The design's 24-point drawing, at menu-bar size.
	private static let scale: CGFloat = 18 / 24

	private static let variants: [[Bool]: NSImage] = {
		var variants: [[Bool]: NSImage] = [:]
		for plugged in [false, true] {
			for dot in [false, true] { variants[[plugged, dot]] = draw(plugged: plugged, dot: dot) }
		}
		return variants
	}()

	static func ipod(plugged: Bool, dot: Bool) -> NSImage {
		variants[[plugged, dot]]!
	}

	private static func rect(_ x: CGFloat, _ y: CGFloat, _ width: CGFloat, _ height: CGFloat) -> NSRect {
		NSRect(x: x * scale, y: y * scale, width: width * scale, height: height * scale)
	}

	private static func circle(_ x: CGFloat, _ y: CGFloat, _ radius: CGFloat) -> NSBezierPath {
		NSBezierPath(ovalIn: rect(x - radius, y - radius, radius * 2, radius * 2))
	}

	private static func draw(plugged: Bool, dot: Bool) -> NSImage {
		let image = NSImage(size: size, flipped: true) { _ in
			NSColor.black.set()
			let body = NSBezierPath(roundedRect: rect(5, 2.5, 14, 19), xRadius: 3 * scale, yRadius: 3 * scale)
			let screen = NSBezierPath(roundedRect: rect(8, 5.5, 8, 5), xRadius: scale, yRadius: scale)
			let wheel = circle(12, 15.5, 2.8)
			if plugged {
				let filled = NSBezierPath()
				for part in [body, screen, wheel] { filled.append(part) }
				filled.windingRule = .evenOdd
				filled.fill()
			} else {
				for part in [body, screen, wheel] {
					part.lineWidth = 2 * scale
					part.stroke()
				}
			}
			if dot {
				NSGraphicsContext.current?.compositingOperation = .clear
				circle(20, 4, 4.4).fill()
				NSGraphicsContext.current?.compositingOperation = .sourceOver
				circle(20, 4, 3.6).fill()
			}
			return true
		}
		image.isTemplate = true
		return image
	}

	/// Arrows turning a full circle, a frame per twelfth.
	static let syncing: [NSImage] = {
		let symbol = NSImage(systemSymbolName: "arrow.triangle.2.circlepath", accessibilityDescription: nil)!
			.withSymbolConfiguration(NSImage.SymbolConfiguration(pointSize: 13, weight: .semibold))!
		return (0..<12).map { frame in
			let image = NSImage(size: size, flipped: false) { bounds in
				let turn = NSAffineTransform()
				turn.translateX(by: bounds.midX, yBy: bounds.midY)
				turn.rotate(byDegrees: CGFloat(frame) * 30)
				turn.translateX(by: -bounds.midX, yBy: -bounds.midY)
				turn.concat()
				let s = symbol.size
				symbol.draw(in: NSRect(x: bounds.midX - s.width / 2, y: bounds.midY - s.height / 2, width: s.width, height: s.height))
				return true
			}
			image.isTemplate = true
			return image
		}
	}()
}
