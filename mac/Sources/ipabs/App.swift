import AppKit
import IpabsCore
import SwiftUI

/// ipabs lives in the menu bar: an AppKit app with a status item, whose panel is drawn in SwiftUI.
@main
enum Main {
	@MainActor
	static func main() {
		let app = NSApplication.shared
		let delegate = AppDelegate()
		app.delegate = delegate
		withExtendedLifetime(delegate) { app.run() }
	}
}

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
	private var engine: Engine?
	private var statusItem: StatusItem?
	private var keepAwake: KeepAwake?
	private var window: NSWindow?

	func applicationDidFinishLaunching(_ notification: Notification) {
		#if DEBUG
		// `--window` also shows the panel's screens in a window, and `--open` opens the panel at
		// start, so screen tools can look at them without clicking the menu bar.
		let showsWindow = CommandLine.arguments.contains("--window")
		if CommandLine.arguments.contains("--open") {
			DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in self?.statusItem?.open() }
		}
		#else
		let showsWindow = false
		#endif
		// Run straight from a build folder, without the bundle's Info.plist, it would get a Dock icon.
		NSApp.setActivationPolicy(showsWindow ? .regular : .accessory)

		var volumes = ["/Volumes"]
		#if DEBUG
		// `--volumes <folder>` looks for iPods there instead, to test without touching a real one.
		if let flag = CommandLine.arguments.firstIndex(of: "--volumes"), flag + 1 < CommandLine.arguments.count {
			volumes = [CommandLine.arguments[flag + 1]]
		}
		#endif
		let engine = Engine(paths: .app, secrets: Keychain.app, volumes: volumes) { try await Disks.eject($0) }
		self.engine = engine
		engine.log.write("ipabs \(AppInfo.version) started, \(AppInfo.system)")
		Disks.watch { Task { await engine.volumesChanged() } }
		statusItem = StatusItem(engine: engine)
		keepAwake = KeepAwake(while: engine)
		if showsWindow {
			let window = NSWindow(contentViewController: NSHostingController(rootView: Popover().environment(engine)))
			window.title = "ipabs"
			window.makeKeyAndOrderFront(nil)
			self.window = window
		}
		Task { await engine.start() }
	}

	/// Quitting stops a sync under way first, so what it copied is saved on the iPod.
	func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
		guard let engine, case .syncing = engine.activity else { return .terminateNow }
		Task {
			await engine.stopSync()
			sender.reply(toApplicationShouldTerminate: true)
		}
		return .terminateLater
	}
}
