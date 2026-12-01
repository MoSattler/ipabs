import Foundation
import IpabsCore
import Observation

/// Keeps the Mac from going to sleep while a sync runs: when the Mac sleeps, the iPod drops off
/// and the sync is cut short. The display can still sleep, and closing the lid still does.
@MainActor
final class KeepAwake {
	private let engine: Engine
	private var activity: NSObjectProtocol?

	init(while engine: Engine) {
		self.engine = engine
		watch()
	}

	private func watch() {
		withObservationTracking {
			let syncing = if case .syncing = engine.activity { true } else { false }
			if syncing, activity == nil {
				activity = ProcessInfo.processInfo.beginActivity(options: [.userInitiated, .idleSystemSleepDisabled], reason: "Syncing an iPod")
			} else if !syncing, let activity {
				ProcessInfo.processInfo.endActivity(activity)
				self.activity = nil
			}
		} onChange: { [weak self] in
			Task { @MainActor in self?.watch() }
		}
	}
}
