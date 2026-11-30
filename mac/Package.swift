// swift-tools-version:6.0
import PackageDescription

// The menu-bar app. Everything that isn't the Mac's own (sync rules, sources, the iPod's
// database) is in ../core, which a Linux app can share.
let package = Package(
	name: "ipabs",
	platforms: [.macOS(.v14)],
	dependencies: [.package(path: "../core")],
	targets: [
		.executableTarget(name: "ipabs", dependencies: [.product(name: "IpabsCore", package: "core")]),
	],
	swiftLanguageModes: [.v5]
)
