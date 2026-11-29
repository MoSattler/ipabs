# How PodCenter is built

Findings from the app bundle (`/Applications/PodCenter.app`, v1.4.0): its `Info.plist`, frameworks, exported symbols, and file and type names in the binary. Anything worked out from names alone is marked "likely".

## Stack

- **Swift 6 and SwiftUI,** with AppKit for the heavy views: an `NSTableView` track table and an `NSCollectionView` album grid, which also has a Cover Flow layout in the code. It targets macOS 15 or later and ships one universal (Intel and Apple Silicon) build.
- **Size:** about 780 Swift source files are named in the binary, in two modules: the app itself and `iPodKit`, the iPod device layer (about 20 files). The main executable is 106 MB, and the whole app is about 150 MB.
- **App data** is stored with SwiftData (likely, from about 60 references): library, playlists, conversion versions and sync history.
- **macOS permissions:** it asks for access to removable volumes (the iPod), network volumes, the Desktop, Documents and Downloads folders, Apple Music, and the local network (to find iPhones). Library folders and devices are remembered with security-scoped bookmarks.

## Bundled libraries

| Library | Used for |
|---|---|
| `LibGPod.framework` | libgpod, statically linked together with **GLib, SQLite, libxml2 and gdk-pixbuf (with libtiff)** into one universal dylib. It only depends on macOS system frameworks, `libiconv` and `libc++`. It exports `itdb_*` (including chapter data) and **`calcHashAB`**, the database signature needed by the Nano 6th and 7th generation, which upstream libgpod doesn't include |
| `FLAC`, `ogg`, `vorbis`, `opus`, `mpg123`, `lame`, `sndfile`, `wavpack`, `mpc`, `tta-cpp` | Decoding, plus MP3 encoding with LAME |
| TagLib, mp4v2, SFBAudioEngine (built into the main binary) | Reading and writing tags, MP4 chapters, decoding |
| AudioToolbox (macOS) | AAC and Apple Lossless encoding |
| Sparkle | Updates (`updates.podcenter.app/appcast.xml`, with a beta channel) |
| Sentry, OpenTelemetry tracing | Crash reports and diagnostics |
| SwiftNIO, NIOSSL, SwiftProtobuf | Networking. Probably for telemetry or the planned iPhone companion app (unclear) |

There's **no ffmpeg**. Conversion runs on Apple's encoders and the codec libraries above.

## iPod handling

- **Needs disk mode:** the iPod has to show up as a disk ("Enable disk use" in Finder). It's detected by USB plus volume mount (`USBDeviceDetector`, `iPodMountManager`).
- **Database:** iTunesDB and ArtworkDB are written through libgpod. On the 6th- and 7th-generation Classic, the database is signed with the iPod's FireWire GUID. PodCenter reads the GUID, writes `SysInfoExtended` when it's missing, and repairs identity files that other apps wrote wrong.
- **Model detection:** a firmware catalog (`iPodFirmwareCatalog.json`), a list of model numbers with their prefixes (engraved, refurbished, demo units) and a manual **Correct Model** picker for iPods that misreport. The model each iPod was confirmed as is remembered.
- **Its own file on the iPod: `.PodCenterSysInfo`.** It sits in the iPod's root folder as LZFSE-compressed JSON. It holds the device's identity (FireWire GUID, USB serial, capacity, model), the confirmed model, per-device sync options and sync history. The iPod therefore carries its own settings between Macs.
- **Changes made elsewhere** to the iPod's database are noticed and refreshed incrementally (`OutsideChanges`, `IncrementalRefresh`).
- **Plays come back** by comparing play counts between connections. Those increases feed the scrobbling.
- **Shuffle:** there's a separate step for iPod Shuffle databases (`ShufflePostProcessor`).
- **Firmware restore** writes Apple's firmware files with administrator rights (it asks for your password). It formats the disk as Mac (HFS+) or Windows (FAT32).

## Sync pipeline

From the type names, likely in this order:

1. **TrackSupply:** pick and resolve the source files.
2. **DuplicateDetection:** check against what's already on the iPod.
3. **ConversionAnalysis:** decide per track whether to copy or convert, and with which settings.
4. **Conversion / ConvertAndTransfer:** convert in chunks, starting ahead of the copy so the two overlap ("convert ahead"), then copy to the iPod.
5. **PlaylistAssembly / PlaylistCreation:** build the playlists.
6. **Database write:** save iTunesDB and the artwork.

A `SyncQueueRunner` runs a separate "lane" for each device. It has a write guard (no edits while syncing), a free-space check, hold and release on disconnect, and resume after a crash, using a ledger of each track's progress.

## Data on the Mac

| Path | What |
|---|---|
| `~/Library/Application Support/PodCenter/Versions/Artists/<artist>/<album>/<track>/` | Converted versions, such as `m4a-256k-44100-high.m4a`, plus `metadata.json` (owning track, last used) |
| `…/PodCenter/Podcast Episodes/` | Downloaded episodes, next to the version cache |
| Keychain | Last.fm session, ListenBrainz token, Spotify client ID, trial state |

## What this means for us

- **Packaging libgpod is a solved problem.** PodCenter compiles libgpod and all its dependencies into one self-contained library. We can do the same for a helper binary on macOS. On Linux, libgpod comes from the distro or is built the same way.
- **The Nano 6th and 7th generation need `hashAB`.** PodCenter has an implementation (`calcHashAB`). Before promising support for those Nanos, find an open-source one we can use.
- **Audiobooks and podcasts need the right database fields.** libgpod track fields cover this: media type (audiobook or podcast), "remember playback position", the bookmark time, "skip when shuffling" and chapter data. PodCenter uses chapter data. Writing these correctly is what makes a book resume where you left off on the iPod.
- **Keep per-device state on the device,** like `.PodCenterSysInfo`. It fits a Mac + Linux app, where the same iPod may be plugged into different computers.
