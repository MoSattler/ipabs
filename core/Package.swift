// swift-tools-version:6.0
// IpabsCore: everything that syncs an iPod, with no UI. The Mac app uses it,
// and so can a Linux app later: it needs only Foundation, ffmpeg and libgpod.
import PackageDescription

let package = Package(
	name: "IpabsCore",
	platforms: [.macOS(.v14)],
	products: [
		.library(name: "IpabsCore", targets: ["IpabsCore"]),
	],
	targets: [
		// libgpod reads and writes the iPod's database. macOS: core/scripts/build-libgpod.sh
		// builds it into core/.deps (the Makefile points pkg-config there). Linux: libgpod-dev.
		.systemLibrary(
			name: "CGpod",
			pkgConfig: "libgpod-1.0",
			providers: [.apt(["libgpod-dev"])]
		),
		.target(name: "IpabsCore", dependencies: ["CGpod"]),
		// Sets up a folder or a disk image as an iPod, for trying ipabs without one.
		.executableTarget(name: "ipod-standin", dependencies: ["IpabsCore"]),
		.testTarget(name: "IpabsCoreTests", dependencies: ["IpabsCore"]),
	],
	swiftLanguageModes: [.v5]
)
