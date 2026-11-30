import { useSyncExternalStore } from "react";
import type { AppState, Toast } from "../../shared/model";
import { api } from "../api";

function createStore<T extends object>(initial: T) {
	let state = initial;
	const listeners = new Set<() => void>();
	return {
		get: () => state,
		set(patch: Partial<T>) {
			state = { ...state, ...patch };
			for (const listener of listeners) listener();
		},
		subscribe(listener: () => void) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
	};
}

// --- App state: owned by the main process, mirrored here. ---

const app = createStore<AppState>({
	platform: "macos",
	ready: false,
	device: null,
	otherDevices: [],
	musicFolders: [],
	audiobookFolders: [],
	scanning: false,
	albums: [],
	playlists: [],
	books: [],
	shows: [],
	plugins: [],
	plan: null,
	sync: null,
	tools: { ffmpeg: true, helper: true },
	lastSync: null,
});

api.onPush("patch", (patch) => app.set(patch));
api.onPush("toast", (toast) => showToast(toast.text, toast.sub));
api.getState({}).then((state) => app.set(state));

export function useApp<T>(select: (state: AppState) => T): T {
	return useSyncExternalStore(app.subscribe, () => select(app.get()));
}

// --- UI state: lives only in the webview. ---

export type Page = "device" | "music" | "audiobooks" | "podcasts" | "review" | "sources";

const ui = createStore<{ page: Page; toasts: Toast[] }>({ page: "device", toasts: [] });

export function useUi<T>(select: (state: { page: Page; toasts: Toast[] }) => T): T {
	return useSyncExternalStore(ui.subscribe, () => select(ui.get()));
}

export function go(page: Page) {
	ui.set({ page });
}

let nextToast = 1;
export function showToast(text: string, sub?: string) {
	const toast = { id: nextToast++, text, sub };
	ui.set({ toasts: [...ui.get().toasts, toast] });
	setTimeout(() => ui.set({ toasts: ui.get().toasts.filter((t) => t.id !== toast.id) }), 5000);
}
