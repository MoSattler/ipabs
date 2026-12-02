# ipabs

Syncs music, audiobooks and podcasts to classic iPods, from a macOS menu-bar app. Goals: `docs/goals.md`. Research on PodCenter, the closest existing app, and the pitfalls it hit: `research/podcenter/` in the main checkout, which git ignores (read `changelog.md` before touching sync or the iPod database). Design of the menu-bar popover: https://claude.ai/artifact/LFrBoX7i5L4ogsf3qs8neL.

Stack: Swift 6 (language mode 5), SwiftPM, SwiftUI in an AppKit status item and panel. The iPod's database through libgpod; ffmpeg for conversion.

## Layout

- `core/` (IpabsCore): everything that syncs, no UI, Foundation only, so a Linux app can share it. `make -C core test`.
- `mac/`: the menu-bar app. `make -C mac dev` builds a debug app (bundle id `com.mosattler.ipabs.dev`, data in `ipabs-dev`) and opens it; `make -C mac app` / `dmg` build a release.
- There's no `linux/` yet.
- libgpod: `core/scripts/build-libgpod.sh` builds Debian's 0.8.3 with its patches into `core/.deps` on macOS (Homebrew has none), statically; the Makefiles point pkg-config there. Linux would use `libgpod-dev`. `CGpod` is its system-library target.

## Architecture

- `Engine` (`core/Sources/IpabsCore/Engine.swift`) is the app without its window: it owns the `Settings`, the sources and the plugged-in iPod, and the UI observes it (`@Observable`, main actor). The Mac app adds what's the Mac's: the keychain (`SecretStore`), disks mounting (`volumesChanged()`), ejecting, the login item, single sign-on.
- The menu-bar icon and its panel are AppKit's (`mac/Sources/ipabs/StatusItem.swift`): a status item, and a borderless panel showing the SwiftUI screens, placed under the icon whenever their size changes. Not `MenuBarExtra`: its window keeps its bottom edge when the content changes height, so it drifted down the screen.
- `iPod/Ipod.swift` reads and writes the iPod's database through libgpod, always on `IpodQueue`. `apply` writes the database once, at the end. Tracks are named by dbid (`%016llx`); libgpod renumbers short ids on every write.
- A `Source` (`Library/Source.swift`) is an actor: `MusicFolders`, `AudiobookFolders`, `NavidromeSource`, `AudiobookshelfSource`. It lists what it has (`catalog()`, without waiting on a disk or server), `refresh()`es, and delivers local files and covers. Only sources that answered in this run change the iPod (`catalogs` in `Engine`).
- One source per kind, from the settings (`Settings.source(for:)`). A kind never set up (nil) leaves its tracks on the iPod alone; Off takes ipabs's tracks of it off. Podcasts come only from Audiobookshelf: the 0.x app's own feeds are gone.
- Credentials are a session or an API key, never a password, in the keychain (service `<bundle id>.accounts`). Audiobookshelf signs in like its own apps (password or single sign-on, for an access token and a refresh token it renews and keeps); Navidrome takes an API key (0.65 and later), sent in form posts so it stays out of addresses. Single sign-on runs in `ASWebAuthenticationSession`, which catches the redirect to `ipabs://oauth`; Audiobookshelf's admin adds that under Allowed Mobile Redirect URIs (its settings reject addresses with a port).
- Files: `~/Library/Application Support/ipabs` (settings, where you are in folder books) and `~/Library/Caches/ipabs` (listings, downloads, conversions, covers).

## Sync rules (`core/Sources/IpabsCore/Sync/`)

- Rules pick what goes on: all music, or ticked Navidrome playlists (Starred is one); all unfinished books, or (Audiobookshelf only) books in progress; the newest N unplayed episodes of each show. A finished book or a played episode comes off at the next sync.
- What the app put on an iPod is recorded on the iPod itself, in `.ipabs/device.json` (dbid → library key), the same file the 0.x app wrote. Only those tracks are ever removed: when the rules stop wanting them, when their kind is turned off, when the kind switched to another source once that one has answered, or when a server (Navidrome, Audiobookshelf) answers without them, since a server lists everything it has. An item a folder doesn't list right now (unplugged drive, removed folder) stays, and so do Audiobookshelf's missing items (files it can't find right now, `Catalog.missing`) and keys from sources ipabs no longer has.
- Tracks another app put on the iPod are matched by tags (music), title (audiobooks) or enclosure URL (podcasts), so they aren't copied twice and are never removed.
- A sync first asks the sources what they have again: they were last asked when the iPod was plugged in, maybe hours ago (a sync on plugging in or after a 30-minute check skips this, as they were just asked). Then it sends progress and plays to them (`Listening.swift`, `Plays.swift`) and records them on the iPod at once, plans again with their answers, then runs three stages at once (`Syncer.swift`): items download, convert and copy, each stage on its own item, in the plan's order. Downloads and conversions run ahead of the copying as far as 10 GB waiting on the Mac allows (a quarter of its free space, if that's less), and an item's download and conversion go once it's copied. Only the copying touches the iPod. The database is saved every 25 items or 5 minutes, and at the end. Stopping a sync (the Stop button, or quitting) cancels its task: it ends after the item it's copying, cutting downloads and conversions short, throws away what was downloaded or converted ahead, and saves what it copied. `device.json` also keeps where the iPod and a source last agreed (`listening`), plays already sent (`plays`), the playlists the app made (`playlists`) and whether to sync the iPod when it's plugged in (`autoSync`, nil until the user answers).
- Where you are: when both sides changed, the one further along wins. A source's places from before it last answered aren't trusted. Plays from before the app first saw a track aren't sent.
- With "Sync changes every 30 minutes" on (off by default), an iPod that syncs when plugged in (the setting, and its `autoSync`) is checked every 30 minutes while it stays plugged in: the sources are asked again, and it syncs if it has changes to sync (`Engine.checkForChanges`). Ejecting it ends the checks.
- The popover's status line ("Up to date", "3 changes to sync") and the kinds' counts come from the sources' last answer. When the panel opens with an iPod plugged in, the sources whose answer is more than 2 minutes old are asked again in the background, and the header says "Checking for changes…" meanwhile (`Engine.askAgainIfStale`). Only while nothing else is under way: Sync now and Eject stay usable, and a sync or a read that starts meanwhile stops the check, as they ask the sources themselves.
- `Sync/Formats.swift` decides copy or convert per iPod model (PodCenter's table). Conversion uses ffmpeg's `ipod` muxer, constant-bitrate AAC (`aac_at` on macOS, `aac -aac_pns 0` elsewhere) and 16-bit ALAC.
- The database is never written for a model libgpod can't identify, or without what its signature needs (`writeBlocker`).
- A sync is finished only once everything is on the iPod, not just handed to the OS, which can be minutes ahead of a slow iPod: each copied file is fsynced, the volume (drive cache included) is flushed before and after the database is written, and the record is written and flushed last. The UI shows this as "Finishing up", after the Writing to iPod row, whose bar shows what is downloaded, prepared and on the iPod in a colour each.
- A sync must leave room to save the database, which comes last: libgpod writes the covers then (per-model sizes in `Ipod.info`; an album's tracks share one on newer models), and each database file as a new copy. `Sync/Space.swift` counts that, plus whole disk blocks per file, before anything is copied; `apply` stops copying before it would take the room it's told to keep (`reserveBytes`). If the save still fails, `apply` takes out what it copied, sets the cover files back and saves again, so nothing it copied is left on the iPod outside the database.

## Commits and releases

- Commit messages follow Conventional Commits (`feat:`, `fix:`, `docs:`, `chore:`, `ci:`, `refactor:`, `test:`; `!` marks a breaking change). release-please reads them on `main` to pick the next version and write the changelog: only `feat` and `fix` release anything. PRs are merged with merge commits, so every commit on the branch counts, not just the PR title.
- Never edit `version` in `package.json`, `CHANGELOG.md` or `.release-please-manifest.json`, and never push a version tag. Merging the release PR does all of it (`.github/workflows/release.yml`), and `mac/scripts/bundle.sh` reads the app's version from `package.json`.
- ipabs installs only with Homebrew: `brew install --cask mosattler/tap/ipabs`, as `.github/release-notes.md` says under every release's changelog. The cask is `.github/homebrew/ipabs.rb`; each release fills in its version and checksum and pushes it to MoSattler/homebrew-tap with the deploy key in `HOMEBREW_TAP_DEPLOY_KEY` (`release` environment). Change the cask here, not in the tap.
- A release is signed with a Developer ID and notarized (`mac/scripts/bundle.sh`, given `DEVELOPER_ID` and `NOTARY_*`), from secrets in the `release` environment, which only `main` can use (CONTRIBUTING.md). Other builds are signed ad hoc. Every build has the hardened runtime and `mac/Resources/ipabs.entitlements`, without which a signed app can't load Homebrew's libraries and dies at launch.

## Testing without an iPod

- `make -C core test` syncs to a folder set up as an iPod Video.
- For the whole app: make a Mac-formatted disk image and set it up as an iPod. It mounts under /Volumes like one.
  ```bash
  hdiutil create -size 600m -fs "Journaled HFS+" -volname TestPod /tmp/testpod.dmg && hdiutil attach /tmp/testpod.dmg && make -C core standin POD=/Volumes/TestPod
  ```
- Screen tools don't offer a menu-bar (LSUIElement) app. To look at the popover with them, set `LSUIElement` to false in the built `Info.plist`, re-sign (`codesign --force --sign - mac/build/ipabs.app`) and open a debug build with `--args --window`, which shows the popover in a window too.
- A debug build also takes `--open`, which opens the panel at start, and `--volumes <folder>`, which looks for iPods in that folder instead of /Volumes, so a test can't touch a real iPod. A plain folder in it set up with `make -C core standin POD=<folder>/TestPod` shows as a plugged-in iPod once any disk mounts or unmounts.
