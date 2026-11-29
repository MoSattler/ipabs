# PodCenter UI walkthrough

PodCenter 1.4.0, captured on 29 Nov 2026 with an iPod Classic 6th generation connected. The window is 1200×800 in dark mode. Nothing was synced or changed on the iPod.

## Videos

The videos are crossfaded slideshows built from the screenshots below. Live screen recording wasn't available in this session.

| Video | Length | Shows |
|---|---|---|
| [videos/tour.mp4](videos/tour.mp4) ([GIF](videos/tour.gif)) | 17 s | Welcome screen → songs → albums → iPod overview → iPod audiobooks → podcast search → Activity window |
| [videos/device-overview-scroll.mp4](videos/device-overview-scroll.mp4) | 5 s | Scrolling through the iPod's overview cards |
| [videos/settings-tour.mp4](videos/settings-tour.mp4) | 11 s | The General, Library, Audio Conversion, Storage and Services settings tabs |

![Tour](videos/tour.gif)

## Main window layout

There are three columns. On the left is a sidebar with **Libraries**, **Playlists**, **Podcasts** and **Devices**, each with a + button. In the middle is the content area. On the right is an optional **Inspector**. A top bar holds the player controls, a "now playing" box that also shows sync progress, search and the inspector toggle.

### Library: Songs

![Library songs](screenshots/01-library-songs.jpg)

A dense table of the library: 289 songs, 8.2 GB. The header shows **Sync to <iPod>** (active once something is selected) and **Refresh**. The orange triangle next to the library name marks a library warning, which wasn't explored.

### Library: Albums

![Library albums](screenshots/02-library-albums.jpg)

A cover grid with a size slider and a "Sorted by Name" menu. Picking an album opens its track list on the right. This library has little embedded artwork, so most covers are placeholders.

## iPod pages

Selecting the iPod expands it in the sidebar to **Overview**, **Songs**, **Albums**, **Artists**, **Audiobooks** and its **Playlists**. The header always shows **Sync from <library>**, **Refresh**, **Eject** and **More** (firmware, restore, cleanup).

### Overview, scrolled from top to bottom

![Device overview: info](screenshots/03-device-overview-1-info.jpg)

**Device Information** shows the model and capacity, with a warning and **Correct Model**. This iPod reports as an 80 GB model but has 126 GB, so its storage was probably upgraded. **Tracks That May Not Play** found 3 tracks from an earlier sync and offers **Fix Tracks**. The storage bar is pinned to the bottom and can be collapsed.

![Device overview: sync method](screenshots/04-device-overview-2-sync-method.jpg)

**Sync Method** says "Full Sync Support". **Conversion Settings** shows the iPod defaults in use (Apple Lossless, Match Source), with a switch to use device-specific settings instead.

![Device overview: sync options](screenshots/05-device-overview-3-sync-options.jpg)

**Sync Options:** "Use Album Artist for Grouping" and "Append Artist to Title", each explained in a sentence.

![Device overview: notes](screenshots/06-device-overview-4-notes.jpg)

**Notes:** free-text notes saved on the iPod itself.

### Audiobooks on the iPod, with the inspector

![iPod audiobooks](screenshots/07-device-audiobooks.jpg)

This is the window enlarged to full screen, which makes room for the inspector. The iPod's Audiobooks section is a plain table with Title, Artist, Album, Duration and Genre.

![Inspector for an audiobook](screenshots/08-inspector-audiobook.jpg)

The inspector for one audiobook, from top to bottom:

- Artwork, with its size.
- Core Metadata, where **Media Type** is set to **Audiobook**.
- Track Details and Playback Info (play count, last played).
- Technical Details, including the file's path on the iPod (`iPod_Control/Music/F20/….m4b`).
- Cached Versions and Extended Metadata.

## Podcasts

![Add a show](screenshots/09-podcasts-add-show.jpg)

The **Add a Show** sheet. Searching as you type returns results from the Apple Podcasts directory, each with a **Follow** button. Selecting a result previews the show's description and recent episodes. **Import Shows…** reads an OPML file. Nothing was followed during this capture.

## Activity

![Activity window](screenshots/10-activity-window.jpg)

The queue and history window, shown empty here. Syncs are listed on the left and details on the right, with **Pause**, **Remove All Waiting** and **Clear Completed** at the top.

## Welcome screen

![Welcome](screenshots/11-welcome-screen.jpg)

Shown on first launch, or from the PodCenter menu → Welcome. The welcome screen lists eight features:

- Sync Your iPod
- Podcasts
- Sync Queue
- Audio Conversion
- Other Music Players
- Metadata Editing
- Scrobbling
- Apple Music and Spotify

Below them is the trial allowance.

## Settings

| | |
|---|---|
| ![General](screenshots/12-settings-general.jpg) | ![Library](screenshots/13-settings-library.jpg) |
| **General:** updates and the beta channel, volume mode, the sync queue (iPods syncing at once, resume on reconnect), hidden alerts | **Library:** minimum file size, supported formats, metadata matching (beta), duplicate detection |
| ![Audio Conversion](screenshots/14-settings-audio-conversion.jpg) | ![Storage](screenshots/15-settings-storage.jpg) |
| **Audio Conversion:** iPod defaults (format, quality, bitrate strategy, effort), defaults for other devices (which formats they play, maximum bitrate, sample rate and bit depth), the conversion cache | **Storage:** how iPod cleanup handles files, podcast downloads, downloaded firmware |
| ![Services](screenshots/16-settings-services.jpg) | |
| **Services:** Apple Music, Spotify, sidebar visibility, Last.fm, ListenBrainz, scrobbling sources, auto-retry | |

The Appearance, License and Advanced tabs weren't captured. Advanced has "Write metadata to audio files" for iPod edits, anonymous diagnostics, log level and a support-session code field.

## Design notes

- **Mac-native and calm:** a dark, dense layout with system controls, and cards on the device page.
- **Explanations everywhere:** almost every setting has a sentence underneath saying what it does and when to use it.
- **The device is a place, not just a drop target:** it has its own pages, its own library sections and its own settings.
- **Progress lives in the top bar** next to "now playing", instead of in modal dialogs.
- **Empty states explain themselves.** For example: "Nothing Running. Syncs, refreshes and other work show up here."
