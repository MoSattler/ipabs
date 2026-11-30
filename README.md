# ipabs

A desktop app that syncs music, audiobooks and podcasts to classic iPods, on macOS and Linux. Working name.

What it does today:

- **Music:** add your music folders and tick the albums that should be on the iPod. Formats the iPod can't play are converted: FLAC and WAV to Apple Lossless (AAC on iPods without it), Ogg and Opus to AAC. Hi-res audio is resampled and surround is mixed down to stereo.
- **Audiobooks:** a book is one file (.m4b, .m4a, .mp3) or a folder of files, which is merged into one .m4b with a chapter per file. Books remember where you stopped and stay out of shuffle. The app shows each book's position as the iPod reports it.
- **Podcasts:** search the Apple Podcasts directory or paste a feed address, or import OPML. Each show keeps its newest unplayed episodes on the iPod (1, 3, 5 or all), plus any you pick. Played episodes can be removed automatically, and plays on the iPod come back to the app.
- **Review before syncing:** every sync lists what it copies, converts, merges and removes. It only ever removes tracks it added itself, and only once you've unticked them.

Plugins connect servers on the Sources page; their passwords and tokens are kept in the system keychain. **Audiobookshelf** brings audiobooks and podcasts, and keeps where you are in each in step both ways. **Navidrome** brings music, with its playlists and starred tracks as iPod playlists, and plays on the iPod go back as scrobbles. See [docs/goals.md](docs/goals.md) for the plan and [research/](research/) for the notes it's based on.

## Running it

Needs macOS or Linux, [Hutch](https://docs.electrobun.dev/electrobun/) (Electrobun's CLI), ffmpeg, and libgpod's build dependencies.

macOS:

```bash
brew install ffmpeg glib gdk-pixbuf libplist libxml2 sqlite intltool pkgconf
```

```bash
hutch install
```

```bash
hutch run start
```

`hutch run start` builds libgpod (macOS only, into `native/deps`), then the iPod helper, then the app, and opens it.

Linux (Debian/Ubuntu): `sudo apt install ffmpeg libgpod-dev pkg-config` instead of the Homebrew line. The build uses the distro's libgpod.

Connect the iPod with disk use turned on (in Finder: select the iPod, tick "Enable disk use"). It shows up in the app a moment after it mounts.

## Tasks

| Task | What it does |
|---|---|
| `hutch run start` | Build and open the app |
| `hutch run dev` | The same, rebuilding on changes |
| `hutch run hmr` | The UI alone in a browser, on sample data (http://localhost:5174) |
| `hutch run native` | Build libgpod and the iPod helper |
| `hutch test` | Tests, including a full sync to a stand-in iPod made by libgpod |
| `hutch run typecheck` | TypeScript check |
| `hutch run build` | Stable installer for this OS, in `artifacts/` |
| `hutch run build:canary` | Canary installer for this OS |

## Releases

Versions come from the commit messages on `main` ([Conventional Commits](https://www.conventionalcommits.org)): `fix:` raises the patch version, `feat:` the minor version, and a breaking change (`feat!:`) also the minor version until 1.0. Other types release nothing.

[release-please](https://github.com/googleapis/release-please) keeps a release PR open with the next version and its changelog. Merging it tags the version, publishes the GitHub release and attaches installers for macOS (Apple Silicon) and Linux x64, with install notes from `.github/release-notes.md`. Run the Release workflow by hand (Actions → Release → Run workflow) for canary installers, kept on the run for 14 days.
