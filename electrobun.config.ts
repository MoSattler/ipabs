import type { ElectrobunConfig } from "electrobun";
import packageJson from "./package.json";

export default {
	app: {
		name: "ipabs",
		identifier: "com.mosattler.ipabs",
		// release-please bumps the version in package.json when it prepares a release.
		version: packageJson.version,
		// ipabs://oauth: where a server sends the browser back after single sign-on (macOS only in Electrobun).
		urlSchemes: ["ipabs"],
	},
	build: {
		mainProcess: "bun",
		bun: {
			entrypoint: "src/bun/index.ts",
		},
		copy: {
			// Vite builds the webview into dist/.
			"dist/index.html": "views/mainview/index.html",
			"dist/assets": "views/mainview/assets",
			// The program that reads and writes the iPod's database (`hutch run native`).
			"native/build/ipod-helper": "bin/ipod-helper",
		},
		// Vite owns dist/, so it must not retrigger the watch loop.
		watchIgnore: ["dist/**"],
		// The system webview on every platform, no bundled Chromium.
		mac: { bundleCEF: false },
		linux: { bundleCEF: false },
		win: { bundleCEF: false },
	},
} satisfies ElectrobunConfig;
