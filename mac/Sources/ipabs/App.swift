import AppKit
import IpabsCore
import SwiftUI

@main
struct IpabsApp: App {
	@NSApplicationDelegateAdaptor private var delegate: AppDelegate
	@State private var engine: Engine

	init() {
		let engine = Engine(paths: .app, secrets: Keychain.app, volumes: ["/Volumes"]) { try await Disks.eject($0) }
		_engine = State(initialValue: engine)
		AppDelegate.engine = engine
		engine.log.write("ipabs \(AppInfo.version) started, \(AppInfo.system)")
		Disks.watch { Task { await engine.volumesChanged() } }
		Task { await engine.start() }
		#if DEBUG
		// `--window` also shows the popover in a window, which screen tools can look at.
		if AppDelegate.showsWindow {
			Task {
				let window = NSWindow(contentViewController: NSHostingController(rootView: Popover().environment(engine)))
				window.title = "ipabs"
				window.makeKeyAndOrderFront(nil)
				AppDelegate.window = window
			}
		}
		#endif
	}

	var body: some Scene {
		MenuBarExtra {
			Popover().environment(engine)
		} label: {
			MenuBarLabel(engine: engine)
		}
		.menuBarExtraStyle(.window)
	}
}

final class AppDelegate: NSObject, NSApplicationDelegate {
	#if DEBUG
	static let showsWindow = CommandLine.arguments.contains("--window")
	static var window: NSWindow?
	#else
	static let showsWindow = false
	#endif

	/// For quitting: a sync under way is stopped first, so what it copied is saved on the iPod.
	static var engine: Engine?

	func applicationDidFinishLaunching(_ notification: Notification) {
		// Run straight from a build folder, without the bundle's Info.plist, it would get a Dock icon.
		if !Self.showsWindow { NSApp.setActivationPolicy(.accessory) }
	}

	func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
		guard let engine = Self.engine, case .syncing = engine.activity else { return .terminateNow }
		Task {
			await engine.stopSync()
			sender.reply(toApplicationShouldTerminate: true)
		}
		return .terminateLater
	}
}

/// The menu-bar icon: an outline iPod with none plugged in, a filled one with one, turning
/// arrows while syncing, and a dot when the app needs you.
struct MenuBarLabel: View {
	let engine: Engine
	@State private var frame = 0

	var body: some View {
		let syncing = if case .syncing = engine.activity { true } else { false }
		let image = syncing
			? MenuBarIcon.syncing[NSWorkspace.shared.accessibilityDisplayShouldReduceMotion ? 0 : frame % MenuBarIcon.syncing.count]
			: MenuBarIcon.ipod(plugged: engine.ipod != nil, dot: engine.needsYou)
		Image(nsImage: image)
			.accessibilityLabel(syncing ? "ipabs, syncing" : engine.needsYou ? "ipabs, needs you" : "ipabs")
			.task(id: syncing) {
				while syncing, !Task.isCancelled {
					try? await Task.sleep(for: .milliseconds(110))
					frame += 1
				}
			}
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
