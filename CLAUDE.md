# ipabs

Syncs music, audiobooks and podcasts to classic iPods (macOS and Linux). Goals: `docs/goals.md`. Research on PodCenter, the closest existing app, and the pitfalls it hit: `research/podcenter/` in the main checkout, which git ignores (read `changelog.md` before touching sync or the iPod database). First-look design: `design/first-look/`.

Stack: Electrobun 2 (Bun main process + system webview), React 19, Vite 7, plain CSS. iPod database through libgpod, in a C helper.

## Electrobun 2.x and Hutch

- The CLI is Hutch. Tasks live in `hutch.config.ts` and run as `hutch run <task>`; `package.json` scripts are not used. `hutch test` runs the tests.
- The SDK isn't an npm package: Hutch copies it into `.hutch/devkit` (git-ignored), and `electrobun/main` / `electrobun/view` resolve there through `tsconfig.json` and `vite.config.ts`. Never add `electrobun` to `dependencies`.
- Install packages with `hutch install` (lockfile `hutch.lock`); run local binaries with `hutch pm exec -- <bin>`.
- Docs: https://docs.electrobun.dev/electrobun/ (older examples are wrong for 2.x). Stault (`~/stault`) uses the same setup.
- `Bun.write(path, response)` hangs on some redirected, streamed downloads. Read the body chunk by chunk (`podcasts/feeds.ts` `download`).

## Architecture

- `native/ipod-helper/main.c` reads and writes the iPod's database through libgpod: `info`, `list`, `apply <plan.json>`, `flush`, and `init` (sets up a stand-in iPod in a folder, for tests). JSON on stdout, progress on stderr. `apply` writes the database once, at the end. Tracks are named by dbid; libgpod renumbers short ids on every write.
- libgpod: `native/scripts/build-libgpod.sh` builds Debian's 0.8.3 with its patches into `native/deps` on macOS (Homebrew has none). Linux uses the distro's `libgpod-dev`.
- `src/bun/` is the main process. `index.ts` is the only file that imports `electrobun/main`; `app.ts` holds everything else, so it can be driven without a window.
- `src/mainview/` is UI only and reaches the main process through `api/` (`rpc.ts` in the app, `mock.ts` in a browser). `src/shared/rpc.ts` is the contract: a new request needs its type there, a handler in `index.ts` and a mock.
- The main process owns `AppState` (`state.ts`) and pushes patches; `App.publish()` recomputes what the UI shows.
- Covers reach the UI through the `getCover` request, never in pushed state: the album's, book's or show's source delivers it (`Source.artwork`, with a plugin's own sign-in), and `App.cover()` shrinks it once into `thumbnails/` in the cache folder and answers with a data URL.

## Plugins (`src/bun/plugins/`)

- Everything music, audiobooks and podcasts come from is a `Source` (`source.ts`): the built-in music folders (`MusicLibrary`), audiobook folders (`AudiobookLibrary`) and podcast feeds (`PodcastStore`), and each connected plugin. A source lists what it has (`catalog()`) and delivers local files and covers; the core does the rest.
- Library items name their source in `source`. The syncer asks that source for the files (`files()`), so a server's item is downloaded just before it's converted or copied.
- A plugin is a `PluginDefinition`: its settings fields, `signIn()` (signs in with what the user typed, returns who that is and the credentials to keep), optionally `sso` (the same through the server's single sign-on, in the browser) and `create()` (the source, which must list what it had last time without waiting on the server). Plugins are listed in `plugins/index.ts`.
- Credentials are a session or an API key, never a password: Audiobookshelf signs in like its own apps (password or SSO, for an access token and a refresh token it renews and keeps); Navidrome takes an API key (0.65 and later), sent in form posts so it stays out of addresses.
- Single sign-on opens the system browser, and the server sends it back to `ipabs://oauth` (`urlSchemes` in `electrobun.config.ts`; Electrobun registers it on macOS only), which `index.ts` hands to `App.openLink()` (`plugins/browser.ts`). Audiobookshelf's admin adds `ipabs://oauth` to Allowed Mobile Redirect URIs; its settings reject addresses with a port, so a loopback redirect can't work.
- What the user picks is the app's, whatever the source: wanted albums and books, each show's keep rule and picked episodes, all in the settings (`podcasts/rules.ts` for shows; a server's show starts with only picked episodes).
- `PluginHost` (`host.ts`) keeps settings in `plugins.json` and each plugin's credentials in the system keychain (`Bun.secrets`, service `com.mosattler.ipabs`; a source keeps renewed ones through `saveCredentials`), brings connected plugins back at start, and merges every catalog into one library. Disconnecting ends the plugin's session and deletes its settings, credentials and downloads, never what it put on an iPod.

## Sync rules (`src/bun/sync/planner.ts`)

- What the app put on an iPod is recorded on the iPod itself, in `.ipabs/device.json` (dbid → library key). Only those tracks are ever removed, and only when their library item is still there and was unpicked. A vanished item (unplugged drive, removed folder) leaves its track alone.
- Tracks another app put on the iPod are matched by tags (music), title (audiobooks) or enclosure URL (podcasts), so they aren't copied twice and are never removed.
- Where you are in a book or an episode is kept in step with its source (`sync/listening.ts`): Audiobookshelf, or the app's own feed store. The spot where the iPod and the source last agreed is kept in `.ipabs/device.json` (`listening`, by dbid). The iPod's change goes to the source whenever the iPod is read; the source's change goes to the iPod at the next sync. When both changed, the one further along wins. A source's places from before it last answered aren't trusted.
- A picked playlist (from a source such as Navidrome) brings its tracks, and is kept on the iPod as a playlist in the server's order (the helper's `playlists` and `removePlaylists`). Only playlists the app made are changed or removed (`playlists` in `.ipabs/device.json`); a playlist of the user's own with the same name is left alone.
- Plays go back to sources that take them (Navidrome, as scrobbles; `sync/plays.ts`). The iPod remembers how many plays of each track were sent (`plays` in `.ipabs/device.json`); plays from before the app first saw a track aren't sent.
- `sync/formats.ts` decides copy or convert per iPod model (PodCenter's table). Conversion uses ffmpeg's `ipod` muxer, constant-bitrate AAC (`aac_at` on macOS, `aac -aac_pns 0` elsewhere) and 16-bit ALAC.
- The database is never written for a model libgpod can't identify, or without what its signature needs (`write_blocker` in the helper).
- A sync is finished only once everything is on the iPod, not just handed to the OS, which can be minutes ahead of a slow iPod. `apply` fsyncs each file as it's copied, then flushes the whole volume (drive cache included) before and after writing the database; the syncer writes `device.json` and runs `flush`. The UI shows this as "Writing to the iPod".
- A sync must leave room to save the database, which comes last: libgpod writes the covers then (per model sizes in the helper; an album's tracks share one on newer models), and each database file as a new copy. `sync/space.ts` counts that, plus whole disk blocks per file, for the review screen and again before copying; `apply` stops copying before it would take the room it's told to keep (`reserveBytes`). If the save still fails, `apply` takes out what it copied, sets the cover files back and saves again, so nothing it copied is left on the iPod outside the database.

## Commits and releases

- Commit messages follow Conventional Commits (`feat:`, `fix:`, `docs:`, `chore:`, `ci:`, `refactor:`, `test:`; `!` marks a breaking change). release-please reads them on `main` to pick the next version and write the changelog: only `feat` and `fix` release anything. PRs are merged with merge commits, so every commit on the branch counts, not just the PR title.
- Never edit `version` in `package.json`, `CHANGELOG.md` or `.release-please-manifest.json`, and never push a version tag. Merging the release PR does all of it (`.github/workflows/release.yml`).
- How to install each download (unsigned DMG, the Homebrew libraries and ffmpeg it needs) is `.github/release-notes.md`, which the workflow puts under every release's changelog.

## Testing without an iPod

- `hutch test` syncs to a folder the helper sets up as an iPod Video.
- For the whole app: make a Mac-formatted disk image and set it up as an iPod. It mounts under /Volumes like one.
  ```bash
  hdiutil create -size 600m -fs "Journaled HFS+" -volname TestPod /tmp/testpod.dmg && hdiutil attach /tmp/testpod.dmg && native/build/ipod-helper init /Volumes/TestPod MA147
  ```
