# PodCenter changelog notes

Source: PodCenter's release notes feed ([appcast](https://updates.podcenter.app/appcast.xml)). It has 118 entries from 26 Jan to 27 Nov 2026, 67 of them with distinct notes. Read in full on 30 Nov 2026 and summarised here in our own words.

## Timeline

| When | Versions | What shipped |
|---|---|---|
| Jan–Feb 2026 | 0.1 betas | Spotify and Apple Music playlist matching, early Shuffle and Nano 5G support, Qobuz/Bandcamp search, the "Matcher" metadata service |
| Early Mar | 0.9 | A full tag inspector (lyrics, ISRC, copyright), onboarding, transfers to the iPhone app (an early iOS companion) |
| 17 Mar | 1.0 | First release: sync to 9+ iPod models, conversion, local library, metadata editor, streaming playlist import |
| Late Mar | 1.0.3–1.0.10 | Scrobbling (Last.fm, ListenBrainz), Rockbox, search scopes, a faster track table, a movable conversion cache, per-device passthrough limits |
| Apr–May | 1.1–1.1.8 | Drag-and-drop import, Sound Check, gapless playback, storage tools. A fix for orphan cleanup deleting library files, and a conversion-failures log |
| Jun–Aug | 1.2.0–1.2.5 | **File safety overhaul.** DRM files skipped, surround downmixed, Classic artwork fixed, 7th-gen Classic corruption fixed, ratings fixed. **Audiobook media type** (remembers position, skips shuffle), compilations |
| Aug–Oct | 1.3.0–1.3.8 | Apple Lossless on iPod, smarter conversion, playlist export, external-drive libraries, sort-name fixes, Grouping and Compilation editing, album artwork tools |
| Oct–Nov | 1.4.0 betas → 1.4.0 (27 Nov) | **Podcasts, the Sync Queue and Activity**, plays and marks read from Nanos, lyrics on the iPod, conversion fixes, Fix Tracks, Nano 6G direct sync, firmware restore, repairs to identity files |

Audiobooks arrived late and stay basic. The media type came in August, and chapters survive only since 1.4.0. Podcasts came last of all.

## Pitfalls they hit, and what we should do

Each bug below cost PodCenter a release. Most apply to us directly.

### The iPod database

- **Track IDs changed mid-sync,** and iPods showed "0 songs" afterwards. Save the database once, at the end of a sync, and never reuse or renumber track IDs during it.
- **A wrong model means a wrong signature.** A misidentified 7th-gen Classic got a corrupt database on every sync. Never write a database for a model we haven't identified for sure. Refuse instead.
- **Ratings** are stored 0–100 (20 per star). A scaling bug turned every rating into 1 star.
- **Audiobooks need flags** set on the track, not just the right file. The media type, "remember playback position" and "skip when shuffling" are what make a book resume and stay out of shuffle. Chapters have to be carried over explicitly.
- **Missing tags show up on the iPod.** A missing disc number sorted a track above the rest of its album. Songs with no artist or album didn't appear on 5th- and 7th-gen Nanos. Fill sensible defaults.
- **Sort names:** the same artist with different sort names showed up twice on the iPod. Artist sort should ignore "The".
- **Special playlists:** playlists named like an iPod category ("Music", "Audiobooks") were deleted by mistake. Treat the master and podcast playlists carefully.
- **Finder compatibility:** after PodCenter added podcasts, Finder said the iPod couldn't be read and offered to restore it. Our database must stay readable by Finder.
- **Identity files:** PodCenter once wrote an iPod's identity onto a neighbouring disk image or card reader, and over an iPod's own `SysInfo`. Check the target before writing anything identifying.
- **Nano 5th gen** needs a file that only a Finder or iTunes sync creates. Keep a copy, because a restore erases it.

### Audio files

- **Surround** (5.1) sources made unplayable files. Mix down to stereo before encoding.
- **Hi-res** above a model's sample-rate ceiling plays at the wrong speed. Resample to fit.
- **ffmpeg's native AAC encoder squeaks on iPods** (perceptual noise substitution). Turn that off (`-aac_pns 0`) or use Apple's encoder on macOS.
- **Some files crash or skip older iPods.** True-VBR AAC rebooted a 3rd-gen iPod or iPod mini. 24-bit AIFF and very high-bitrate AAC skip.
- **MP4 layout matters.** PodCenter ended up remuxing every MP4 for every iPod model because of chunk layout.
- **DRM (FairPlay) files** can't be synced. Skip them with a clear message.
- **Artwork** looked distorted on the Classic until the per-model artwork formats were right.

### Library and files

- **Orphan cleanup deleted files from users' music libraries** (fixed in 1.1.4). Only ever delete inside the iPod's `iPod_Control/Music`, and send deletes through one guarded function.
- **NFC vs NFD file names** (macOS) made the same file look like two. Normalise paths before comparing.
- **Copying to FAT volumes left `._` files** beside each track. Copy without extended attributes.
- **External and network libraries** lost tracks when unplugged or remounted under another name. Identify libraries by more than their path.

### The sync process

- **Wait for the iPod's database to finish loading** before comparing, or everything gets copied again.
- **A full iPod** should pause the sync and keep what was already copied.
- **Finder interferes.** It ejects iPods that don't have disk use turned on, and it may change an iPod while we're syncing.
- **Stalls happen.** Syncs stalled when an alert replaced another, and when the app quit during a logout. Make a sync resumable and its progress visible.
