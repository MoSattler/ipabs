<div align="center">

<img src="assets/icon.svg" width="96" alt="">

# ipabs

**Your music, audiobooks and podcasts on a classic iPod.**

A desktop app that fills an iPod from your folders, podcast feeds and servers.<br>
For macOS and Linux, with Audiobookshelf and Navidrome built in.

![Platforms](https://img.shields.io/badge/platforms-macOS%20·%20Linux-2457d6?labelColor=1b1c1f)

[Install](#install) · [Features](#features) · [Which iPods](#which-ipods) · [Syncing back](#syncing-back) · [Contributing](CONTRIBUTING.md)

<img src="docs/screenshots/ipod.webp" alt="The iPod's page in ipabs: storage by kind, and what the next sync adds and removes for music, audiobooks and podcasts">

</div>

> [!IMPORTANT]
> ipabs is alpha software, and its name is a working name. It only ever removes what it put on the iPod itself, but copy the iPod's `iPod_Control/iTunes` folder somewhere safe before your first sync.
>
> Bug reports are very welcome. If something breaks, please [open an issue](https://github.com/MoSattler/ipabs/issues/new). To help with code, start with [CONTRIBUTING.md](CONTRIBUTING.md).

## Features

- **Music, converted only when it has to be.** Pick albums from your music folders or a Navidrome server. MP3, AAC and Apple Lossless go on as they are. FLAC, WAV, Ogg and Opus are converted, FLAC to Apple Lossless where the iPod plays it. Hi-res audio is resampled and surround is mixed down to stereo.
- **Audiobooks with chapters.** A book is one file, or a folder of files that's merged into one .m4b with a chapter per file. Books remember where you stopped and stay out of shuffle.
- **Podcasts in the Podcasts menu.** Search Apple Podcasts, paste a feed address, import OPML, or bring them from Audiobookshelf. Each show keeps its newest unplayed episodes on the iPod, plus any you pick, and played ones can come off on their own.
- **Your servers.** Audiobookshelf brings audiobooks and podcasts; sign in with your password or, on macOS, through SSO. Navidrome (0.65 or later) brings music, its playlists and your starred tracks, with an API key. ipabs keeps a session or the key in the system keychain, never your password.
- **See it before it happens.** Every sync lists what it copies, converts, merges and removes, then changes the iPod's database in one write.
- **Your iPod stays yours.** ipabs only removes tracks it put there itself, and only once you've unticked them. Music another app put on the iPod is recognised and left alone. What ipabs did is recorded on the iPod, so it behaves the same from any computer.

<p align="center">
<img src="docs/screenshots/review.webp" width="49%" alt="The review before a sync: albums to copy and convert, a book to merge, an episode to remove and a playlist to make">
<img src="docs/screenshots/audiobooks.webp" width="49%" alt="Audiobooks from a folder and from Audiobookshelf, with where you are in each">
</p>

## Install

ipabs needs ffmpeg to convert music, and libgpod's libraries to write the iPod's database.

**macOS** (Apple Silicon, macOS 14 or newer)

```bash
brew install ffmpeg glib gdk-pixbuf libplist libxml2
```

Download `macos-arm64-ipabs.dmg` from the [latest release](https://github.com/MoSattler/ipabs/releases/latest) and drag ipabs into Applications. ipabs isn't code-signed, so macOS refuses a copy taken straight from the DMG until you run this once:

```bash
xattr -dr com.apple.quarantine /Applications/ipabs.app
```

**Linux** (x64, built on Ubuntu 24.04)

```bash
sudo apt install ffmpeg libgpod4t64
```

Download `linux-x64-ipabs-Setup.tar.gz` from the [latest release](https://github.com/MoSattler/ipabs/releases/latest), then:

```bash
tar -xzf linux-x64-ipabs-Setup.tar.gz -C /tmp && /tmp/installer
```

This installs ipabs into `~/.local/share` without root, adds it to the application menu and starts it.

Then plug in the iPod with disk use turned on (in Finder: select the iPod and tick "Enable disk use"). It shows up in ipabs a moment after it mounts.

## Which iPods

| iPod | Works |
| --- | --- |
| Classic, nano 3rd and 4th generation | Yes. Their database is signed with the iPod's FireWire ID, which has to be in `iPod_Control/Device/SysInfo`; ipabs tells you if it isn't. |
| Video, Photo, mini, nano 1st and 2nd generation, earlier iPods | Yes |
| nano 5th generation | After one sync with Finder or iTunes, which leaves the file its database signature needs |
| shuffle | Not tried yet |
| nano 6th and 7th generation, iPod touch, iPhone | No: there's no open implementation of their database signature |

On Linux, a Mac-formatted iPod can be read but not changed unless its journaling is turned off. A Windows-formatted iPod works on both. ipabs says which yours is.

ipabs is used on macOS with a 6th-generation iPod Classic, and its tests sync to a stand-in iPod Video. Other models, and Linux, haven't been tried with a real iPod yet.

Not built yet: iPods running Rockbox.

## Syncing back

What you do on the iPod goes back to where it came from.

- **Where you are** in an Audiobookshelf book or episode goes to the server whenever the iPod is plugged in, and the server's place comes to the iPod at the next sync.
- **Played episodes** are marked played on the server, or in ipabs for the feeds it follows itself. An episode you finished on your phone comes off the iPod.
- **Plays** of Navidrome music go back as scrobbles.

<details>
<summary>How it behaves</summary>

- The iPod remembers the place where it and the server last agreed, so a change on either side goes to the other. When both changed, the one further along wins: a place never moves backwards on its own.
- A book added to the iPod starts where the server has you.
- Each play is scrobbled once, even when the iPod moves between computers. Plays from before ipabs first saw a track aren't sent, since there's no telling when they happened.
- Playlists from Navidrome keep the server's order. ipabs only changes playlists it made; one of yours with the same name is left alone.
- Disconnecting a server leaves what it put on the iPod where it is.

</details>

## Contributing

ipabs is built with [Electrobun](https://docs.electrobun.dev/electrobun/) 2 (Bun main process, system webview), React and Vite, and a small C program that reads and writes the iPod's database through libgpod. With [Hutch](https://docs.electrobun.dev/electrobun/guides/hutch/) and the build dependencies in [CONTRIBUTING.md](CONTRIBUTING.md) installed:

```bash
hutch run install
```

```bash
hutch run start
```

Tasks, testing without an iPod, the code layout and how releases work are in [CONTRIBUTING.md](CONTRIBUTING.md). The plan is in [docs/goals.md](docs/goals.md), notes on PodCenter (the closest existing app) are in [research/](research/), and design boards are in [design/](design/first-look/README.md).
