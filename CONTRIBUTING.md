# Contributing to ipabs

ipabs is two Swift packages:

- `core/` (IpabsCore) syncs an iPod and has no UI: the sources (folders, Navidrome, Audiobookshelf), the sync rules, conversion with ffmpeg, and the iPod's database through libgpod. It needs only Foundation, so a Linux app can share it.
- `mac/` is the menu-bar app, in SwiftUI. It shows the core's state and calls into it.

The plan is in [docs/goals.md](docs/goals.md). How the parts fit together, and the rules a sync follows, are in [CLAUDE.md](CLAUDE.md).

## Setup

Xcode 16 or newer (Swift 6), and:

```bash
brew install ffmpeg glib gdk-pixbuf libplist libxml2 sqlite intltool pkgconf
```

Homebrew has no libgpod, so the first build makes one: `core/scripts/build-libgpod.sh` builds Debian's libgpod 0.8.3, with its patches, into `core/.deps`. The Makefiles point pkg-config there.

## Building and testing

| Command | What it does |
| --- | --- |
| `make -C core test` | Runs the tests, including a sync to a stand-in iPod, which needs ffmpeg. |
| `make -C mac dev` | Builds a debug app and opens it. It has its own bundle id (`com.mosattler.ipabs.dev`), so its settings and sign-ins stay apart from a release's. |
| `make -C mac app` | Builds `mac/build/ipabs.app`. |
| `make -C mac dmg` | Builds the app and `mac/build/ipabs.dmg`. |

## Testing without an iPod

- `make -C core test` syncs to a folder set up as an iPod Video, whose database needs no signature.
- For the whole app, make a Mac-formatted disk image and set it up as an iPod. It mounts under `/Volumes` like one:

  ```bash
  hdiutil create -size 600m -fs "Journaled HFS+" -volname TestPod /tmp/testpod.dmg && hdiutil attach /tmp/testpod.dmg && make -C core standin POD=/Volumes/TestPod
  ```

  `MODEL=MB029` makes it an iPod Classic instead, whose database is signed: add a `FirewireGuid: 0x…` line to its `iPod_Control/Device/SysInfo` and run it again.
- A debug build started with `--window` also shows the popover in a window.

## Layout

```
core/Sources/IpabsCore/
  Engine.swift         The app without its window: settings, sources, the plugged-in iPod, syncing
  Model/               Settings, and what sources list
  Library/             The Source protocol; music and audiobook folders
  Servers/             Navidrome and Audiobookshelf
  Sync/                The planner, progress and plays, formats and conversion, the syncer
  iPod/                The iPod's database through libgpod, and ipabs's record on the iPod
core/Sources/CGpod/    libgpod, for Swift
core/Sources/ipod-standin/  Sets up a folder or a disk image as an iPod
core/scripts/          Builds libgpod on macOS
core/Tests/            Tests (Swift Testing)
mac/Sources/ipabs/     The menu-bar app
mac/scripts/bundle.sh  Assembles and signs the app, and the DMG
docs/                  The plan
```

## Commits and releases

Versions come from the commit messages on `main` ([Conventional Commits](https://www.conventionalcommits.org)): `fix:` raises the patch version, `feat:` the minor version, and a breaking change (`feat!:`) also the minor version until 1.0. Other types release nothing, so write `feat:` and `fix:` subjects for the people who use ipabs.

[release-please](https://github.com/googleapis/release-please) keeps a release PR open with the next version and its changelog. Merging it tags the version, publishes the GitHub release and attaches the macOS app (Apple Silicon) as a DMG, with install notes from `.github/release-notes.md`. It also writes the Homebrew cask, `.github/homebrew/ipabs.rb`, into [MoSattler/homebrew-tap](https://github.com/MoSattler/homebrew-tap) with that release's version and checksum, so change the cask here, not in the tap. Run the Release workflow by hand (Actions → Release → Run workflow) for a test build, kept on the run for 14 days. Pull requests that change `core/` or `mac/` run the tests and build the app.

A release's app and DMG are signed with a Developer ID and the DMG is notarized by Apple, so the app opens like any downloaded app. Test and pull request builds are signed ad hoc. A release's build runs in the `release` environment (Settings → Environments), which only `main` may use. These secrets live in that environment, not in the repository, so other builds never see them; without them a release's build fails:

| Secret | What it holds |
| --- | --- |
| `MACOS_CERTIFICATE` | The Developer ID Application certificate and its private key, exported from Keychain Access as a `.p12` file, in base64 |
| `MACOS_CERTIFICATE_PASSWORD` | The password the `.p12` file was exported with |
| `APPLE_API_KEY` | An App Store Connect team API key with the Developer role, which notarizes: the downloaded `.p8` file, in base64 |
| `APPLE_API_KEY_ID` | That key's ID |
| `APPLE_API_ISSUER` | The issuer ID shown above the team keys in App Store Connect |

The same environment holds `HOMEBREW_TAP_DEPLOY_KEY`, the private half of a deploy key with write access on the tap, which the release pushes the cask with.

To sign a build on your own Mac, set `DEVELOPER_ID` to the identity that `security find-identity -v -p codesigning` shows (`DEVELOPER_ID="Developer ID Application: …" make -C mac dmg`). `NOTARY_KEY` (the `.p8` file's path), `NOTARY_KEY_ID` and `NOTARY_ISSUER` also have Apple notarize the DMG.
