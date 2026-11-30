import { join } from "node:path";
import { readJson, writeJson } from "../json-file";
import type { Spot } from "../sync/listening";

/**
 * What this app put on an iPod, kept on the iPod itself (`.ipabs/device.json`),
 * so it travels with the iPod from computer to computer. Tracks are listed by
 * dbid, which stays the same across database writes, with the key of the
 * library item they came from. Only tracks listed here are ever removed.
 */
export type DeviceRecord = {
	version: 1;
	items: Record<string, { key: string; title: string; addedAt: number }>;
	/** By dbid: the spot in a book where the iPod and the book's source last agreed. */
	listening?: Record<string, Spot>;
	/** Playlists this app made, by name, with the key of the library playlist they hold. Only these are changed or removed. */
	playlists?: Record<string, string>;
	/** By dbid: the play count already sent to a track's source as scrobbles. */
	plays?: Record<string, number>;
};

const recordPath = (mountpoint: string) => join(mountpoint, ".ipabs", "device.json");

export function readDeviceRecord(mountpoint: string): DeviceRecord {
	const record = readJson<DeviceRecord>(recordPath(mountpoint), { version: 1, items: {} });
	return record.version === 1 && record.items ? record : { version: 1, items: {} };
}

export function writeDeviceRecord(mountpoint: string, record: DeviceRecord) {
	writeJson(recordPath(mountpoint), record);
}
