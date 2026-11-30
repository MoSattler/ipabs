/**
 * Plays on the iPod that a track's source hasn't heard about yet, for sources
 * that take them (Navidrome, as scrobbles). The iPod remembers how many plays
 * of each track were sent (`.ipabs/device.json`, `plays`), so a play is sent
 * once even when the iPod moves between computers. Plays from before the app
 * first saw a track aren't sent: there's no telling when they happened.
 */
import type { LibraryTrack } from "../library/music";
import type { Library, Presence } from "./planner";

export type NewPlays = { track: LibraryTrack; dbid: string; count: number; lastPlayedAt: number; total: number };

export function newPlays(library: Library, presence: Presence, sent: Record<string, number>, takesPlays: (sourceId: string) => boolean) {
	const plays: NewPlays[] = [];
	/** Counts to remember without sending anything: a track seen for the first time, or counts reset by another app. */
	const counted: { dbid: string; count: number }[] = [];
	for (const track of library.tracks) {
		if (!takesPlays(track.source)) continue;
		const onDevice = presence.byKey.get(track.key);
		if (!onDevice) continue;
		const before = sent[onDevice.dbid];
		if (before === undefined || onDevice.playCount < before) counted.push({ dbid: onDevice.dbid, count: onDevice.playCount });
		else if (onDevice.playCount > before) {
			plays.push({
				track,
				dbid: onDevice.dbid,
				count: onDevice.playCount - before,
				lastPlayedAt: onDevice.lastPlayed * 1000,
				total: onDevice.playCount,
			});
		}
	}
	return { plays, counted };
}
