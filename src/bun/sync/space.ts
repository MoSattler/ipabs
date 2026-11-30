/**
 * Whether a sync fits on the iPod. It takes more room than its files: each
 * file fills whole blocks of the iPod's disk, libgpod writes the cover art of
 * what's added when it saves the database, and it saves each database file as
 * a new copy beside the old one. Short of room for any of that, the save fails
 * at the very end, so all of it is counted before anything is copied.
 */
import type { HelperInfo } from "../ipod/helper";

/** The iPod's free space, and what its disk and model add to each file. */
export type Room = Pick<HelperInfo, "freeBytes" | "blockBytes" | "coverBytes" | "sharedCovers" | "databaseBytes">;

/**
 * A file to copy. libgpod tells covers apart by `album` and `cover` (the
 * image), so an album's tracks share one where the model allows; `cover` is
 * null for a file without one.
 */
export type Incoming = { bytes: number; album: string; cover: string | null };

/** Each added track's database record (1.6 KB on average), disk catalog entry and line in the device record. */
const TRACK_BYTES = 4096;
/** Never filled: room for what else the computer writes to the iPod. */
const SPARE_BYTES = 50_000_000;

const onDisk = (bytes: number, room: Room) => {
	const block = room.blockBytes || 1;
	return Math.ceil(bytes / block) * block;
};

/** What saving the database needs, besides the files: the covers, the new database, and a spare. */
export function saveBytes(room: Room, incoming: Incoming[]): number {
	const covers = new Set<string | number>();
	incoming.forEach((item, index) => {
		if (item.cover !== null) covers.add(room.sharedCovers ? `${item.album}\n${item.cover}` : index);
	});
	return covers.size * room.coverBytes + room.databaseBytes + incoming.length * TRACK_BYTES + SPARE_BYTES;
}

/** How much more room a sync needs than the iPod has: 0 when it fits. */
export function shortfall(room: Room, incoming: Incoming[], removedBytes: number[]): number {
	const needed = incoming.reduce((sum, item) => sum + onDisk(item.bytes, room), 0) + saveBytes(room, incoming);
	const freed = removedBytes.reduce((sum, bytes) => sum + onDisk(bytes, room), 0);
	return Math.max(0, needed - (room.freeBytes ?? 0) - freed);
}
