import { ApplicationMenu, BrowserWindow, Screen } from "electrobun/main";

/** A size, or as much of it as the screen has room for. */
function fitScreen(width: number, height: number) {
	const { workArea } = Screen.getPrimaryDisplay();
	return {
		width: Math.min(width, workArea.width || width),
		height: Math.min(height, workArea.height || height),
	};
}

type Rpc = NonNullable<ConstructorParameters<typeof BrowserWindow>[0]>["rpc"];

export function createMainWindow(url: string, rpc: Rpc) {
	// Without an Edit menu, macOS has no copy/paste shortcuts in text fields.
	if (process.platform === "darwin") setApplicationMenu();
	const win = new BrowserWindow({
		title: "ipabs",
		url,
		rpc,
		frame: fitScreen(1280, 860),
	});
	win.center();
	return win;
}

function setApplicationMenu() {
	ApplicationMenu.setApplicationMenu([
		{
			label: "ipabs",
			submenu: [{ role: "hide" }, { role: "hideOthers" }, { role: "showAll" }, { type: "separator" }, { role: "quit" }],
		},
		{
			label: "Edit",
			submenu: [
				{ role: "undo" },
				{ role: "redo" },
				{ type: "separator" },
				{ role: "cut" },
				{ role: "copy" },
				{ role: "paste" },
				{ role: "selectAll" },
			],
		},
		{
			label: "Window",
			submenu: [{ role: "minimize" }, { role: "zoom" }, { role: "toggleFullScreen" }, { role: "close" }],
		},
	]);
}
