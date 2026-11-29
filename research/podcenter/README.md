# PodCenter

PodCenter is a paid Mac app for managing classic iPods without iTunes or Finder. It's the closest existing app to what we want to build, so these notes cover what it does, what it looks like and how it's built.

| | |
|---|---|
| Version examined | 1.4.0 (build 109), released 27 Nov 2026 |
| Maker | Aurigrace: Spencer Curtis, an independent developer |
| Platform | macOS 15 or later, Intel and Apple Silicon. Native SwiftUI, Mac only |
| Price | $19.99 one-time, for up to 2 Macs. Free trial: 50 syncs, 50 metadata edits, 10 podcast episodes |
| History | First beta Jan 2026, 1.0 in Mar 2026, about one release a week since |
| Website | [podcenter.app](https://podcenter.app) |

## In this folder

| File | What's in it |
|---|---|
| [features.md](features.md) | Everything it does, grouped by area |
| [ui-walkthrough.md](ui-walkthrough.md) | Screenshots and videos of the running app, in order |
| [tech-notes.md](tech-notes.md) | How it's built: libraries, iPod handling, data on disk |
| [changelog.md](changelog.md) | Its whole release history in brief, and the pitfalls it hit that we should avoid |
| [screenshots/](screenshots/) | 16 captures of the app, taken with a real iPod Classic connected |
| [videos/](videos/) | Three short walkthroughs made from the screenshots |

## At a glance

- **Library:** Points at your music folders and leaves the files where they are. You browse by Songs, Albums or Artists, edit tags in an inspector (including many tracks at once) and play music in the app.
- **Sync:** You choose what goes on the iPod by dragging it there or right-clicking "Sync to". It converts only what the iPod can't play, catches duplicates, and queues every sync so it can resume after an unplug or crash.
- **Podcasts (new in 1.4):** Search the Apple Podcasts directory or paste a feed, then sync the episodes you pick. Played state and resume position sync in both directions. Supports OPML import and export.
- **Audiobooks:** The iPod's audiobooks get their own list, and the inspector can set a track's media type to Audiobook. Audiobooks are copied without re-encoding and keep their chapters. Managing an audiobook library and tracking progress are still on their roadmap.
- **Devices:** Every classic iPod, including the Nano 6th generation as of 1.4. A Rockbox iPod shows up as a second device that takes plain files. Other USB players and SD cards work as folders. An iPhone or iPod touch only gets files prepared for Finder.
- **Extras:** Scrobbling to Last.fm and ListenBrainz, firmware update and restore, artwork repair, rebuilding the iPod database, a fixer for tracks that won't play, and matching Apple Music or Spotify playlists to local files.

## What it doesn't do (gaps we can fill)

- **No server sources.** Music can only come from local folders. Nothing connects to Audiobookshelf, Navidrome/Subsonic, Jellyfin or Plex. Apple Music and Spotify are only used to match their playlists against local files.
- **No plugins.** Every source and service is built in.
- **Mac only.**
- **Audiobooks are basic.** Progress isn't synced anywhere, and nothing suggests it can merge a folder of MP3s into one `.m4b` with chapters.
- **No smart playlists, video or photos yet.** All three are on their roadmap.

## Ideas worth copying

1. **Show what will happen before syncing:** what gets copied, converted, skipped or is already on the device. This is their main selling point against Finder, which skips FLAC and OGG files without warning.
2. **Queue every sync:** per-device order, two iPods syncing at once, resume after unplugging or a crash, and an Activity window showing each track's outcome and why it failed.
3. **Convert only what the device can't play,** using a table of each model's limits (sample-rate ceiling, Apple Lossless support, 24-bit AIFF, surround, WAV). Each device can override the defaults, and podcasts and audiobooks are never re-encoded.
4. **Cache conversions by their settings** (format, bitrate, sample rate, quality), so a track is converted once. A size limit and a 30-day cleanup keep the cache in check.
5. **Device page made of cards:** information, problems found, sync method, conversion, options, notes, and a storage bar split into audio, podcasts and system.
6. **Store a settings file on the iPod itself** (`.PodCenterSysInfo`), so the device carries its identity, confirmed model and sync options from Mac to Mac.
7. **Rockbox as a separate target on the same iPod,** with its own folder layout and format rules.
8. **Safety by default:** deleted files go to the Trash, removing from a playlist is separate from deleting the song, and metadata writes are atomic. Nothing on an iPod is edited while a sync for it is waiting.
9. **Ship libgpod as one self-contained library,** with libgpod, GLib, SQLite, libxml2 and gdk-pixbuf compiled into a single universal dylib. This settles the packaging question raised earlier (see [tech-notes.md](tech-notes.md)).

## Sources

- The app bundle at `/Applications/PodCenter.app`: `Info.plist`, the 17 help guides in `Contents/Resources/*.md`, frameworks and strings in the binary.
- The running app, explored on 29 Nov 2026 with an iPod Classic 6th generation connected. Nothing was synced or changed on the iPod.
- [Website](https://podcenter.app), read 29 Nov 2026, and the [release notes feed](https://updates.podcenter.app/appcast.xml), all 118 entries read 30 Nov 2026.
