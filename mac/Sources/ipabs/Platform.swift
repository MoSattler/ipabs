import AppKit
import AuthenticationServices
import IpabsCore
import ServiceManagement

extension AppPaths {
	/// Release builds keep their files apart from development builds.
	static let app: AppPaths = {
		let name = Bundle.main.bundleIdentifier == "com.mosattler.ipabs" ? "ipabs" : "ipabs-dev"
		let files = FileManager.default
		return AppPaths(
			data: files.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent(name),
			cache: files.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent(name)
		)
	}()
}

/// Sign-ins, in the login keychain. Each build keeps its own, by bundle id.
struct Keychain: SecretStore {
	let service: String

	static let app = Keychain(service: (Bundle.main.bundleIdentifier ?? "com.mosattler.ipabs.dev") + ".accounts")

	private func query(_ account: String) -> [CFString: Any] {
		[kSecClass: kSecClassGenericPassword, kSecAttrService: service, kSecAttrAccount: account]
	}

	func get(_ account: String) -> String? {
		var query = query(account)
		query[kSecReturnData] = true
		query[kSecMatchLimit] = kSecMatchLimitOne
		var item: CFTypeRef?
		guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess, let data = item as? Data else { return nil }
		return String(decoding: data, as: UTF8.self)
	}

	func set(_ value: String, for account: String) throws {
		let data = Data(value.utf8)
		var status = SecItemUpdate(query(account) as CFDictionary, [kSecValueData: data] as CFDictionary)
		if status == errSecItemNotFound {
			var item = query(account)
			item[kSecValueData] = data
			status = SecItemAdd(item as CFDictionary, nil)
		}
		guard status == errSecSuccess else { throw UserError("The keychain didn't save the sign-in (\(status)).") }
	}

	func delete(_ account: String) {
		SecItemDelete(query(account) as CFDictionary)
	}
}

/// Disks coming and going, and ejecting the iPod.
enum Disks {
	private static var observers: [NSObjectProtocol] = []

	static func watch(_ changed: @escaping @MainActor () -> Void) {
		let center = NSWorkspace.shared.notificationCenter
		for name in [NSWorkspace.didMountNotification, NSWorkspace.didUnmountNotification] {
			observers.append(center.addObserver(forName: name, object: nil, queue: .main) { _ in
				MainActor.assumeIsolated { changed() }
			})
		}
	}

	static func eject(_ mountpoint: String) async throws {
		try await Task.detached {
			try NSWorkspace.shared.unmountAndEjectDevice(at: URL(fileURLWithPath: mountpoint))
		}.value
	}
}

/// "Open at login".
enum LoginItem {
	static var isOn: Bool { SMAppService.mainApp.status == .enabled }

	static func set(_ on: Bool) throws {
		if on { try SMAppService.mainApp.register() } else { try SMAppService.mainApp.unregister() }
	}
}

/// Single sign-on in the system's sign-in sheet, which hands back the `ipabs://` address
/// the server sends the browser to.
@MainActor
final class WebSignIn: NSObject, ASWebAuthenticationPresentationContextProviding {
	static let shared = WebSignIn()
	/// Audiobookshelf's admin adds this under Allowed Mobile Redirect URIs.
	static let redirectURI = "ipabs://oauth"
	private var session: ASWebAuthenticationSession?

	func open(_ page: URL) async throws -> URL {
		defer { session = nil }
		return try await withCheckedThrowingContinuation { continuation in
			let session = ASWebAuthenticationSession(url: page, callbackURLScheme: "ipabs") { url, error in
				if let url {
					continuation.resume(returning: url)
				} else {
					continuation.resume(throwing: error ?? UserError("The sign-in didn't finish."))
				}
			}
			session.presentationContextProvider = self
			session.prefersEphemeralWebBrowserSession = false
			self.session = session
			if !session.start() { continuation.resume(throwing: UserError("The sign-in page didn't open.")) }
		}
	}

	nonisolated func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
		MainActor.assumeIsolated { NSApp.keyWindow ?? NSApp.windows.first ?? ASPresentationAnchor() }
	}

	static func cancelled(_ error: Error) -> Bool {
		(error as? ASWebAuthenticationSessionError)?.code == .canceledLogin
	}
}

/// Asks for a folder. Nil when the user cancels.
@MainActor
func chooseFolder() -> String? {
	let panel = NSOpenPanel()
	panel.canChooseDirectories = true
	panel.canChooseFiles = false
	panel.allowsMultipleSelection = false
	panel.prompt = "Add"
	NSApp.activate(ignoringOtherApps: true)
	return panel.runModal() == .OK ? panel.url?.path : nil
}

/// "~/Music" for a folder in the home folder.
func abbreviated(_ path: String) -> String {
	(path as NSString).abbreviatingWithTildeInPath
}
