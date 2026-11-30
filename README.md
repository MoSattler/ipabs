<div align="center">

<img src="assets/icon.svg" width="96" alt="">

# ipabs

**Your music, audiobooks and podcasts on a classic iPod.**

A menu-bar app for macOS that keeps an iPod in step with your servers and folders.<br>
Navidrome for music, Audiobookshelf for audiobooks and podcasts, or folders on your Mac.

[How it works](#how-it-works) · [Install](#install) · [Which iPods](#which-ipods) · [Syncing back](#syncing-back) · [Contributing](CONTRIBUTING.md)

</div>

> [!IMPORTANT]
> ipabs is alpha software, and its name is a working name. It only ever removes what it put on the iPod itself, but copy the iPod's `iPod_Control/iTunes` folder somewhere safe before your first sync.
>
> Bug reports are very welcome. If something breaks, please [open an issue](https://github.com/MoSattler/ipabs/issues/new). To help with code, start with [CONTRIBUTING.md](CONTRIBUTING.md).

## How it works

ipabs lives in the menu bar. Plug in the iPod and it syncs: what you listened to goes back to your servers, then the iPod gets what your rules pick, and ipabs ejects it.

- **One source for each kind.** Music comes from Navidrome or a folder on your Mac, audiobooks from Audiobookshelf or a folder, podcasts from Audiobookshelf.
- **Rules, not picking.** All music, or the Navidrome playlists you tick (your starred tracks too). All unfinished books, or only the ones you're in the middle of. The newest 1, 3 or 5 unplayed episodes of each show, or all of them. A book you finish or an episode you play comes off at the next sync.
- **Converted only when it has to be.** MP3, AAC and Apple Lossless go on as they are. FLAC, WAV, Ogg and Opus are converted, FLAC to Apple Lossless where the iPod plays it. Hi-res audio is resampled and surround is mixed down to stereo. A book in several files becomes one .m4b with chapters.
- **You decide once for each iPod.** The first time you plug one in, ipabs shows what would go on it and asks whether to sync it whenever it's plugged in. A sync that would take more than 50 tracks off waits for you.
- **Your iPod stays yours.** ipabs only removes tracks it put there itself. Music another app put on the iPod is recognised and left alone. What ipabs did is recorded on the iPod, so it behaves the same from any computer.

## Install

**macOS** (Apple Silicon, macOS 14 or newer). ipabs needs ffmpeg to convert music, and libgpod's libraries to write the iPod's database:

```bash
brew install ffmpeg glib gdk-pixbuf libplist libxml2
```

Download `macos-arm64-ipabs.dmg` from the [latest release](https://github.com/MoSattler/ipabs/releases/latest) and drag ipabs into Applications. ipabs isn't code-signed, so macOS refuses a copy taken straight from the DMG until you run this once:

```bash
xattr -dr com.apple.quarantine /Applications/ipabs.app
```

Then plug in the iPod with disk use turned on (in Finder: select the iPod and tick "Enable disk use").

**Linux:** not built yet. The sync itself (`core/`) is plain Swift and libgpod, ready for a Linux app; versions up to 0.4 run on Linux.

## Which iPods

| iPod | Works |
| --- | --- |
| Classic, nano 3rd and 4th generation | Yes. Their database is signed with the iPod's FireWire ID, which has to be in `iPod_Control/Device/SysInfo`; ipabs tells you if it isn't. |
| Video, Photo, mini, nano 1st and 2nd generation, earlier iPods | Yes |
| nano 5th generation | After one sync with Finder or iTunes, which leaves the file its database signature needs |
| shuffle | Not tried yet |
| nano 6th and 7th generation, iPod touch, iPhone | No: there's no open implementation of their database signature |

ipabs is used with a 6th-generation iPod Classic, and its tests sync to a stand-in iPod Video. Other models haven't been tried with a real iPod yet.

Not built yet: iPods running Rockbox.

## Syncing back

What you do on the iPod goes back to where it came from, at every sync.

- **Where you are** in an Audiobookshelf book or episode goes to the server, and the server's place comes to the iPod. For books from a folder, ipabs remembers it.
- **Played episodes** are marked played on the server. An episode you finished on your phone comes off the iPod.
- **Plays** of Navidrome music go back as scrobbles.

<details>
<summary>How it behaves</summary>

- The iPod remembers the place where it and the server last agreed, so a change on either side goes to the other. When both changed, the one further along wins: a place never moves backwards on its own.
- A book added to the iPod starts where the server has you.
- Each play is scrobbled once, even when the iPod moves between computers. Plays from before ipabs first saw a track aren't sent, since there's no telling when they happened.
- Playlists from Navidrome keep the server's order. ipabs only changes playlists it made; one of yours with the same name is left alone.
- Switching a kind to another source, or turning it off, takes what ipabs put on the iPod from the old source off; ipabs asks first. Signing out leaves it where it is.

</details>

## Contributing

ipabs is a Swift package that does the syncing (`core/`) and a SwiftUI menu-bar app that shows it (`mac/`). With Xcode and the dependencies in [CONTRIBUTING.md](CONTRIBUTING.md):

```bash
make -C mac dev
```

Testing without an iPod, the code layout and how releases work are in [CONTRIBUTING.md](CONTRIBUTING.md). The plan is in [docs/goals.md](docs/goals.md).
