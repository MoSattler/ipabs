# Contributing to ipabs

ipabs is built with [Electrobun](https://docs.electrobun.dev/electrobun/) 2 (Bun main process, system webview), React, plain CSS and Vite. A small C program, `native/ipod-helper`, reads and writes the iPod's database through libgpod. The plan is in [docs/goals.md](docs/goals.md), and design boards are in [design/](design/first-look/README.md).

## Setup

Install [Hutch](https://docs.electrobun.dev/electrobun/guides/hutch/), Electrobun's build CLI, and the build dependencies.

macOS:

```bash
brew install ffmpeg glib gdk-pixbuf libplist libxml2 sqlite intltool pkgconf
```

Linux (Debian, Ubuntu):

```bash
sudo apt install ffmpeg libgpod-dev pkg-config
```

Then:

```bash
hutch run install
```

```bash
hutch run start
```

`hutch run start` builds libgpod (on macOS, into `native/deps`; Linux uses the distro's), then the iPod helper, then the app, and opens it.

## Tasks

Tasks are defined in `hutch.config.ts` and run with `hutch run <task>`.

| Task | What it does |
| --- | --- |
| `start` | Builds and opens the app. |
| `dev` | The same, rebuilding and relaunching when code changes. |
| `dev:hmr` | Runs the app against the Vite dev server, so UI edits hot-reload. Restart after main-process edits. |
| `hmr` | Serves only the UI at http://localhost:5174, on sample data, for work in a browser. `?nodevice` starts it without an iPod. |
| `native` | Builds libgpod (on macOS) and the iPod helper. |
| `test` | Runs the tests, including syncs to a stand-in iPod. The sync tests need the helper and ffmpeg and are skipped without them. |
| `typecheck` | Type-checks `src/` and `test/`. |
| `build` | Builds a stable installer for this OS, in `artifacts/`. |
| `build:canary` | Builds a canary installer for this OS. |

Hutch builds only for the OS it runs on, so the Linux installer has to be made on Linux. The Release workflow makes both.

## Testing without an iPod

- `hutch run test` syncs to a folder the helper sets up as an iPod Video (`native/build/ipod-helper init <folder> MA147`), whose database needs no signature.
- The plugins are tested against pretend Audiobookshelf and Navidrome servers, started by the tests themselves.
- For the whole app, make a Mac-formatted disk image and set it up as an iPod. It mounts under `/Volumes` like one:

  ```bash
  hdiutil create -size 600m -fs "Journaled HFS+" -volname TestPod /tmp/testpod.dmg && hdiutil attach /tmp/testpod.dmg && native/build/ipod-helper init /Volumes/TestPod MA147
  ```

## Layout

```
src/shared/            Types shared by both sides, including the RPC contract
src/bun/               Main process: libraries, the sync planner and syncer, the iPod helper's client
src/bun/plugins/       The plugin interface and host, Audiobookshelf and Navidrome
src/mainview/          Webview UI: React and plain CSS, built by Vite
native/ipod-helper/    The C program that reads and writes the iPod's database through libgpod
native/scripts/        Builds libgpod on macOS
test/                  Tests (Bun's test runner)
docs/                  The plan, and the README's screenshots
research/              Notes on PodCenter, the closest existing app
design/                Design boards
electrobun.config.ts   App identity and how the bundle is assembled
hutch.config.ts        Tasks and the pinned Electrobun version
```

How the parts fit together, and the rules a sync follows, are in [CLAUDE.md](CLAUDE.md).

## Commits and releases

Versions come from the commit messages on `main` ([Conventional Commits](https://www.conventionalcommits.org)): `fix:` raises the patch version, `feat:` the minor version, and a breaking change (`feat!:`) also the minor version until 1.0. Other types release nothing, so write `feat:` and `fix:` subjects for the people who use ipabs.

[release-please](https://github.com/googleapis/release-please) keeps a release PR open with the next version and its changelog. Merging it tags the version, publishes the GitHub release and attaches installers for macOS (Apple Silicon) and Linux x64, with install notes from `.github/release-notes.md`. Run the Release workflow by hand (Actions → Release → Run workflow) for canary installers, kept on the run for 14 days.
