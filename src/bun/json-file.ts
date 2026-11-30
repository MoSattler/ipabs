import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** Reads a JSON file, or returns the fallback when it is missing or unreadable. */
export function readJson<T>(path: string, fallback: T): T {
	try {
		return JSON.parse(readFileSync(path, "utf8")) as T;
	} catch {
		return fallback;
	}
}

/**
 * Writes JSON through a temp file, which is on the disk before it replaces the
 * old file, so neither a crash nor a pulled cable leaves half a file.
 */
export function writeJson(path: string, value: unknown) {
	mkdirSync(dirname(path), { recursive: true });
	const temp = `${path}.tmp`;
	const fd = openSync(temp, "w");
	try {
		writeFileSync(fd, JSON.stringify(value, null, "\t"));
		fsyncSync(fd);
	} finally {
		closeSync(fd);
	}
	renameSync(temp, path);
}
