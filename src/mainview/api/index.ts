import type { Pushes, Requests } from "../../shared/rpc";

/**
 * The only way the UI reaches the main process. Two implementations: `rpc`
 * inside the app, `mock` when the UI runs in a plain browser (`hutch run hmr`).
 */
export type Api = {
	[K in keyof Requests]: (params: Requests[K]["params"]) => Promise<Requests[K]["response"]>;
} & {
	onPush<K extends keyof Pushes>(type: K, handler: (payload: Pushes[K]) => void): void;
};

/** True inside the Electrobun webview (its preload sets this before any page script). */
export const inApp = "__electrobunWebviewId" in window;

export const api: Api = inApp ? (await import("./rpc")).createRpcApi() : (await import("./mock")).createMockApi();

// This module holds a live connection. Swapping it in place during development
// would open a second one, so reload the page instead.
if (import.meta.hot) import.meta.hot.accept(() => location.reload());
