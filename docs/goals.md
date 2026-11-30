# Goals

**ipabs** (working name) is a menu-bar app that syncs **music, audiobooks and podcasts** to classic iPods from the services people use now: Navidrome for music, Audiobookshelf for audiobooks and podcasts, or folders on the computer. Each kind has one source and a rule for what goes on, the iPod syncs when it's plugged in, and listening progress and plays go back to the servers.

The closest existing app is PodCenter, a Mac-only paid app with no server sources or plugins.

Design of the menu-bar popover (ready to sync, syncing, no iPod, new iPod, settings, and a screen for each kind): [design canvas](https://claude.ai/artifact/LFrBoX7i5L4ogsf3qs8neL). The 0.x app's window design: [first-look canvas](https://claude.ai/artifact/2e2FwNhTokqkSrUrfuFs3L).

## Platforms

- **macOS** first, as a menu-bar app.
- **Linux** later: the sync (`core/`) is Swift and libgpod with no UI, so a Linux app can share it. Versions 0.x ran on Linux.
- **Windows: not planned for now.** It would cost us a libgpod build (via MSYS2), and many users would have to wipe their iPods: Windows can't read Mac-formatted iPods.
- **On Linux,** a Mac-formatted iPod (journaled HFS+) is read-only unless journaling is turned off. A Windows-formatted (FAT32) iPod works on both platforms. The app should detect this and explain the fix rather than fail.

## Devices

| Device | How we write to it | When |
|---|---|---|
| Classic iPods with Apple firmware (Classic, Video, Nano 1st–5th gen, Mini, Photo, early Shuffles) | The iPod database via libgpod: tracks, playlists, artwork, positions, play counts | First version |
| iPods running Rockbox | Plain files in folders, no database. Positions from Rockbox's bookmark files | Later |
| Nano 6th and 7th generation | Need the `hashAB` database signature, which libgpod lacks | Only if we find an open implementation |
| iPhone, iPod touch, other players | n/a | Not planned |

A Nano 5th generation needs one sync with Finder or iTunes first, to create the signing file libgpod relies on.

**Test device:** iPod Classic 6th generation. It reports as MB029 (an 80 GB model) but has about 126 GB, so its storage was probably upgraded. It is Mac-formatted (journaled HFS+).

## What syncing means for each type

| | Music | Audiobooks | Podcasts |
|---|---|---|---|
| Where it shows on the iPod | Music menu | Audiobooks menu | Podcasts menu |
| What goes to the iPod | Tracks, albums, playlists, artwork. MP3/AAC/ALAC copied as they are; other formats converted | One `.m4b` per book with chapters and cover, marked to remember its position | Chosen episodes with artwork and notes, marked to remember their position |
| What comes back | Play counts, ratings | Listening position, finished or not | Played or unplayed, position |

As in PodCenter, audiobooks and podcasts are never re-encoded unless the iPod can't play them.

## Sources

### Built in (first version)

- **Local music folders:** scanned in place, with no copying into a library.
- **Local audiobook folders:** a book is either one `.m4b` or a folder of MP3s. A folder is merged into one `.m4b` with chapters using ffmpeg.
- **Podcasts:** from Audiobookshelf. The 0.x app followed feeds itself; that's dropped for now.

### Plugins (after that)

| Plugin | Brings | Syncs back |
|---|---|---|
| **Audiobookshelf** | Audiobooks, plus podcasts if you keep them there | Listening position and finished state, both ways |
| **Navidrome** (Subsonic API) | Music, playlists, starred tracks | Play counts as scrobbles, maybe stars |
| Others (Jellyfin, Plex, …) | Only if wanted later | |

Audiobookshelf doesn't serve music. Music from a server comes from Navidrome or a similar music server.

## Plugin requirements

A source plugin must be able to:

1. **Connect:** a server URL and a token or login. Credentials are kept in the OS keychain or secret store.
2. **List what it has** (books, albums, playlists, shows) with metadata and artwork, so the user can pick what goes on the iPod.
3. **Deliver the files** for chosen items: download them, or ask the server to convert them first.
4. **Write back** what happened on the iPod: position, finished or played, play counts, ratings. This is optional per plugin.
5. **Report what changed** since the last sync, so each sync only moves the difference.

The core app owns everything else: device access, conversion, the sync queue, the local cache and the rules for conflicts. The built-in sources (local folders, podcast feeds) use the same plugin interface, so the interface works from day one.

## Principles

- **Show before doing:** before a sync, list what will be copied, converted, skipped or is already there.
- **Never lose data:** deletes go through the Trash or need confirmation, and the iPod isn't edited while a sync for it is waiting. Every sync can resume after an unplug or crash.
- **Settings live with the iPod:** the iPod's identity and its options are stored on the iPod, so it behaves the same on any computer.
- **Convert only what the iPod can't play,** using a table of each model's limits, and cache the results.

## Milestones

1. **Read the iPod:** list its tracks, playlists, audiobooks and podcasts, on macOS and Linux.
2. **Music:** local folders to the iPod, with conversion, artwork and playlists. Play counts come back.
3. **Audiobooks:** local folders to the iPod as chaptered `.m4b` files that remember their position. Positions come back.
4. **Podcasts:** feeds, search, OPML, episode sync. Played state and position come back.
5. **Plugin interface,** with the built-in sources moved onto it.
6. **Audiobookshelf plugin,** with two-way progress sync.
7. **Navidrome plugin,** with playlists and scrobbles.

## Not planned for now

Windows, iPhone/iPod touch, video, photos, firmware restore, Spotify/Apple Music matching, and being a full music player or tag editor. Any of these can be revisited.

## Open decisions

| Decision | Options and notes |
|---|---|
| App stack | **Decided:** Swift. A package with no UI (`core/`) syncs, through libgpod; a SwiftUI menu-bar app (`mac/`) shows it. Versions 0.x were Electrobun (TypeScript and React) with a C helper |
| Sources | **Decided:** Swift actors that ship with the app, each a `Source` (`core/Sources/IpabsCore/Library/Source.swift`), with secrets in the system keychain. One source per kind, chosen in the settings; third-party sources aren't loaded |
| Podcast directory | Apple's search API for now (no key, what PodCenter uses). Podcast Index (open, needs a free API key) is the alternative |
| Audiobook merging | Merge locally with ffmpeg (works for any account), or use Audiobookshelf's M4B tool (admin only, and it permanently replaces the files on the server) |
| Conflict rule for positions | **Decided:** the iPod keeps the place where it and the server last agreed, so a change on one side goes to the other. When both changed, the one further along wins: a place never moves backwards on its own. (Timestamps can't decide it: the iPod only stamps a track when it's played to the end.) |
| Nano 6th and 7th generation | Supported only if an open `hashAB` implementation exists |
| Name | "ipabs" is a placeholder |
