# PodCenter features (v1.4.0)

Everything PodCenter does, grouped by area. Sources: its built-in help guides, the menus and settings of the running app, the website and the release notes. Screens referred to here are shown in [ui-walkthrough.md](ui-walkthrough.md).

## Library

- **Folders, not imports.** You add one or more folders as "Libraries". PodCenter scans them, including subfolders, and leaves the files where they are. A large scan shows progress and picks up where it stopped if you quit. It watches the folders for changes, and **Refresh** rescans by hand.
- **Formats read:** MP3, AAC/M4A, Apple Lossless (ALAC), AIFF, WAV, FLAC and Ogg Vorbis. It can't import Opus or APE files. A setting skips files below a given size.
- **Views:** Songs (a sortable table where you choose the columns), Albums (a cover grid with a size slider and a detail pane listing the album's tracks) and Artists. Search can be limited to Songs, Artists, Albums, Composers or Genres.
- **Inspector** (⌥⌘I), a side panel for the selected tracks:
  - Artwork: drop or choose an image, embed a cover found in the album folder, or copy one cover to every track.
  - Tags: title, artists, album, genre, media type (Music, Audiobook, Podcast and others), year, track and disc number, composer, grouping, BPM, rating.
  - Extended tags: comments, lyrics, ISRC, copyright, explicit/clean.
  - A **Sorting** section that edits the sort tags, so the iPod sorts things the way you want.
  - **Sound Check** (volume levelling) values.
  - Read-only details: duration, size, bitrate, sample rate, file type, date added, path, play count, last played, and the cached converted versions of the track.
- **Bulk editing:** change hundreds of tracks at once, find and replace text across tracks, or set titles from file names. Clearing a field removes that tag from the file.
- **Metadata matching (beta):** "Enhance Metadata with Matcher…" looks tracks up in an online service, called Selene in the code, and lets you review the changes before applying them. It has to be turned on in Settings → Library.
- **Playlists:** create, rename, duplicate and delete them, reorder tracks (then **Apply** or **Discard**), and export to `.m3u8`. Playlists on the iPod can be imported into the library. There are no smart playlists.
- **Player:** a full music player with a queue, shuffle by song or album, repeat, a Dock menu and Go to Current Song (⌘L). The last session is restored at launch.

## Syncing to an iPod

- **Manual, pick-what-you-want sync.** You drag tracks, albums or playlists onto the iPod, right-click and choose "Sync N Tracks to <iPod>", or click **Sync to <iPod>** above a list. **Sync All Playlists** sends every playlist at once. The iPod page also has a **Sync from <library>** button, which wasn't tried here.
- **Each track:** check the format, convert it if needed, copy it, then add it to the iPod database. The database entry carries artwork, Sound Check, lyrics, BPM and sort tags, and audiobooks keep their chapters.
- **Duplicates:** when a track looks like one already on the iPod, it asks whether to skip, replace or keep both. That behaviour can be set in advance.
- **Playlists replace rather than merge.** Syncing a playlist whose name already exists on the iPod asks first, then swaps the whole playlist. Songs already on the iPod are linked, not copied again.
- **Per-device sync options:** "Use Album Artist for grouping" overwrites the iPod's Artist tag so albums stay together, and "Append artist to title" keeps featured artists visible in song titles.
- **What comes back from the iPod:** play counts, ratings (including from Nano 5th to 7th generation), and podcast played state and positions. Play-count increases are turned into scrobbles.
- **The iPod in the sidebar:** an Overview page plus Songs, Albums, Artists, Audiobooks, Podcasts and Playlists sections. You can delete tracks from the iPod, create or rename playlists on it, or copy songs back to the Mac with **Add to Library**.
- **Overview cards:**
  - **Device Information:** the model, with a **Correct Model** button for iPods that report the wrong one.
  - **Tracks That May Not Play:** offers **Fix Tracks**.
  - **Sync Method:** whether it can fully manage this iPod.
  - **Conversion Settings**, **Sync Options** and **Notes** (notes are saved on the iPod itself).
  - A **storage bar** split into audio, podcasts, Rockbox and system.
- **Maintenance commands:**
  - Rebuild Database (from the files on the iPod)
  - Embed Artwork from Files
  - Fix Tracks
  - Clean Up Orphaned Files
  - Empty Trash (deleted iPod files are held for recovery)
  - Rename and Eject
- **Firmware:** check for and install updates, or restore the iPod as Mac- or Windows-formatted. It downloads Apple's firmware files and asks for your password before writing. It keeps a copy of the Nano 5th generation's special file across restores.
- **Guards:** nothing on an iPod is edited while a sync for it is running or waiting. It stops cleanly when the iPod is full, offers to quit once a sync finishes, and warns when Finder ejects an iPod that doesn't have disk use turned on.

## Sync queue and Activity

- Every sync goes into a queue. Syncs to the same iPod run in the order you started them. Two iPods can sync at once, or one at a time if you prefer.
- **Pause**, **Resume** and **Cancel** are in the top bar, along with a queue counter.
- **After an unplug, quit or crash,** waiting syncs are kept. When the iPod comes back, the app asks whether to resume or drop them; a setting can resume automatically after an unplug.
- **The Activity window** (⌘4) lists syncs as Running, Queued and Completed. For each track it shows whether it was copied, converted, already on the iPod, or why it failed. You can reorder waiting syncs by dragging. Library refreshes show up there too.

## Audio conversion

- **The default is to convert only what the iPod can't play,** into AAC (MP3 for the 1st-generation iPod). Turning on **Convert audio** also shrinks lossless files and high-bitrate MP3/AAC to fit more music, much like Finder's "Convert higher bit rate songs".
- **Settings** have Simple and Advanced modes:
  - Format: Automatic, AAC, MP3 or Apple Lossless.
  - Bitrate strategy: constant, average, constrained variable, or variable by quality.
  - Bitrate and encoding effort.
  - Each iPod can use the global defaults or its own settings, and can cap the quality of files copied as they are.
- **Hardware limits always apply, whatever the settings:**
  - Each model has a sample-rate ceiling (44.1 or 48 kHz), because the firmware doesn't resample.
  - More than two channels are mixed down to stereo.
  - 24-bit AIFF becomes 16-bit, except on the Nano 6th and 7th generation.
  - WAV, FLAC and Ogg files are always converted.
  - AAC made with ffmpeg's noise substitution is re-encoded, because it squeaks on iPods.
  - True-VBR AAC gets an average bitrate filled in, because older iPods restart on files without one.
- **Podcasts and audiobooks are copied as they are,** unless the iPod can't play them.
- **Tags and artwork carry over** into converted files. Star ratings always reach the iPod through its database, even for formats that can't store them.
- **A fixer for earlier syncs:** if an earlier sync left tracks the iPod can't play, it rewrites those files and keeps their play counts, ratings and playlists.
- **Conversion cache:** converted files are kept per track and per settings, with names like `m4a-256k-44100-high.m4a`. You can set a size limit (1 GB to unlimited) and move the cache to another drive. Versions unused for 30 days are removed.
- **Other players** declare what they can play (AAC, MP3, Apple Lossless, FLAC, WAV, Ogg Vorbis) plus a maximum bitrate, sample rate and bit depth.

## Podcasts (new in 1.4)

- **Following a show:** search the Apple Podcasts directory, or paste a feed address or Apple Podcasts link. You can preview a show's episodes before following it. The search sheet also suggests shows already on the iPod or in your library. OPML import and export are supported.
- Shows refresh on their own. When a show moves to a new feed address, the app follows it; if a feed breaks, **Find Show…** reconnects it.
- **Syncing episodes:** choose the episodes and sync them like songs. Only audio episodes are synced. They appear in the iPod's own Podcasts menu, with their artwork and show notes.
- **Played state works both ways.** Marks made in the app reach the iPod, and episodes finished on the iPod show as played in the app. A resume point carries over to the next iPod the episode is synced to.
- Episodes can be downloaded to the Mac and played there. Downloads are cached, with size or age limits.
- Other players get a folder per show, with naming options.

## Audiobooks

- The iPod's **Audiobooks** section lists the books on it. The inspector shows the media type as Audiobook, and you can change it.
- Audiobooks are never re-encoded unless the iPod can't play them. Since 1.4 their chapters survive conversion. They aren't scrobbled.
- On the website roadmap: "Audiobook support", meaning managing an audiobook library with chapters and progress tracking. So the Mac-side audiobook workflow isn't built yet.

## Other devices

- **Rockbox:**
  - Detected from `.rockbox/rockbox-info.txt` and shown as a second sidebar entry for the same iPod.
  - Plain file copies into a folder layout you choose (Artist/Album, Album Artist/Album, flat, or mirroring the library), with no database.
  - Formats are kept as they are by default, so FLAC stays FLAC.
  - Can shrink artwork to 200×200 and export `cover.jpg`.
  - Imports Rockbox's scrobble log.
- **USB players, DAPs, USB sticks and SD cards:** a "Direct Sync" folder target with the format rules described above.
- **iPhone, iPad and iPod touch:** detected but not written to. **Prepare for Finder Transfer** converts the music into a folder that you then drag into Finder or the Music app. The same tool can prepare MP3-only files for a car stereo.

## Services

- **Scrobbling to Last.fm and ListenBrainz** from three sources: playback in the app, iPod play counts (changes since the last connect, with estimated times) and Rockbox's scrobble log.
  - Failed scrobbles wait in a Pending Scrobbles window (⌘2) and can be retried automatically.
  - Last.fm rejects plays older than two weeks, so older plays are moved forward in time; this can be turned off.
- **Streaming playlists:**
  - Apple Music, through library access on the Mac, and Spotify, through your own developer client ID.
  - Their playlists are matched to local tracks, and you review the links. Missing songs get a search on Qobuz or Bandcamp.
  - Hidden by default.

## Settings tabs

| Tab | What's in it |
|---|---|
| General | Updates (including beta updates), volume control mode, how many iPods sync at once, resume after reconnect, alerts you've hidden |
| Appearance | Look of the app (not captured) |
| Library | Ignore files smaller than a size, the list of supported formats, metadata matching (beta), duplicate detection and what to do with duplicates |
| Audio Conversion | iPod defaults, defaults for other devices, the conversion cache |
| Storage | How iPod cleanup handles orphaned files (Trash, backup reminder, confirmation), podcast downloads, downloaded firmware |
| License | License key (not captured) |
| Services | Apple Music, Spotify, hiding streaming services from the sidebar, Last.fm, ListenBrainz, what gets scrobbled, auto-retry |
| Advanced | Write metadata into files on the iPod, anonymous diagnostics, diagnostic log level, support sessions |

## Business and support

- **Licensing:** licenses are sold through Lemon Squeezy. Trial counts are kept in the Keychain and tied to the Mac's hardware ID.
- **Telemetry:** usage analytics go to their own server, crash reports to Sentry. You can attach encrypted diagnostic logs to feedback, or enter a code from the developer to start a detailed diagnostic session.
- **Updates:** through Sparkle, with an optional beta channel.
- **Help:** 17 built-in guides (Help → Guides), the same Markdown files shipped in the app bundle.

## Roadmap (website, Nov 2026)

1. Audiobook support, with chapters and progress tracking.
2. Firmware restore and updates. This shipped in 1.4.
3. Video and photos.
4. Smart playlists.
5. An iOS companion app for playing the Mac library on an iPhone without Apple Music. The app already contains a Bonjour service and peer-to-peer transfer code for it.
