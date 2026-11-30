import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import Electrobun, { BrowserView, BuildConfig, PATHS, Utils } from "electrobun/main";
import type { AppRPC } from "../shared/rpc";
import { App } from "./app";
import { connectSink, getState } from "./state";
import { findProgram, run } from "./tools";
import { createMainWindow } from "./window";

const DEV_SERVER_URL = "http://localhost:5174";
const { channel } = await BuildConfig.get();

// Dev builds use the Vite dev server when it's running (`hutch run dev:hmr`), so the UI hot-reloads.
async function getMainViewUrl(): Promise<string> {
	if (channel === "dev") {
		try {
			await fetch(DEV_SERVER_URL, { method: "HEAD" });
			return DEV_SERVER_URL;
		} catch {
			// No dev server: the bundled view.
		}
	}
	return "views://mainview/index.html";
}

const dataDir = Utils.paths.userData;
const cacheDir = Utils.paths.userCache;
console.log(`Data folder: ${dataDir}`);

const bundledHelper = join(PATHS.RESOURCES_FOLDER, "app", "bin", "ipod-helper");
const ffmpeg = findProgram("ffmpeg");
const audioToolbox =
	process.platform === "darwin" &&
	!!ffmpeg &&
	(await run([ffmpeg, "-hide_banner", "-encoders"]).then(
		(encoders) => encoders.includes("aac_at"),
		() => false,
	));

const app = new App(
	{
		dataDir,
		cacheDir,
		helper: existsSync(bundledHelper) ? bundledHelper : null,
		ffmpeg,
		ffprobe: findProgram("ffprobe"),
		audioToolbox,
	},
	// Electrobun registers the app's ipabs:// links with macOS only, and single sign-on needs them.
	{ openInBrowser: process.platform === "darwin" ? (url) => void Utils.openExternal(url) : undefined },
);

// Links the system hands the app, such as a server sending the browser back after a sign-in.
Electrobun.events.on("open-url", (event) => app.openLink(event.data.url));

async function pick(files: boolean, types = "*"): Promise<string | null> {
	const [picked] = await Utils.openFileDialog({
		startingFolder: homedir(),
		allowedFileTypes: types,
		canChooseFiles: files,
		canChooseDirectory: !files,
		allowsMultipleSelection: false,
	});
	return picked || null;
}

const rpc = BrowserView.defineRPC<AppRPC>({
	maxRequestTime: 30_000,
	handlers: {
		requests: {
			getState: () => getState(),
			addFolder: async ({ kind }) => {
				const folder = await pick(false);
				if (folder) await app.addFolder(kind, folder);
			},
			removeFolder: ({ kind, path }) => app.removeFolder(kind, path),
			rescan: () => app.rescan(),
			setAlbumsWanted: ({ ids, wanted }) => app.setAlbumsWanted(ids, wanted),
			setPlaylistWanted: ({ id, wanted }) => app.setPlaylistWanted(id, wanted),
			setBookWanted: ({ id, wanted }) => app.setBookWanted(id, wanted),
			getCover: ({ kind, id }) => app.cover(kind, id),
			searchPodcasts: ({ term }) => app.search(term),
			followShow: ({ feedUrl }) => app.follow(feedUrl),
			unfollowShow: ({ id }) => app.unfollow(id),
			refreshShows: () => app.refreshShows(),
			setShowRule: ({ id, ...change }) => app.setShowRule(id, change),
			setEpisodePicked: ({ id, picked }) => app.pickEpisode(id, picked),
			setEpisodePlayed: ({ id, played }) => app.markEpisode(id, played),
			importOpml: async () => {
				const file = await pick(true, "opml,xml");
				if (file) await app.importOpml(file);
			},
			planSync: () => app.planSync(),
			runSync: () => app.runSync(),
			refreshDevice: () => app.refreshDevice(),
			ejectDevice: () => app.ejectDevice(),
			selectDevice: ({ mountpoint }) => app.selectDevice(mountpoint),
			connectPlugin: ({ id, values }) => app.connectPlugin(id, values),
			connectPluginWithBrowser: ({ id, values }) => app.connectPluginWithBrowser(id, values),
			cancelBrowserSignIn: () => app.cancelBrowserSignIn(),
			disconnectPlugin: ({ id }) => app.disconnectPlugin(id),
			refreshPlugin: ({ id }) => app.refreshPlugin(id),
		},
		messages: {},
	},
});

createMainWindow(await getMainViewUrl(), rpc);
connectSink({
	patch: (patch) => rpc.send.patch(patch),
	toast: (message) => rpc.send.toast(message),
});
await app.start();
