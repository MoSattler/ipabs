import type { KeepRule } from "../../shared/model";
import { FEEDS } from "../plugins/source";
import type { StoredShow } from "./store";

/** What the user chose for a show: which of its episodes go on the iPod. */
export type ShowRule = { keep: KeepRule; removePlayed: boolean };

/**
 * A show followed by its feed keeps its newest 3 unplayed episodes. A show
 * that came in with a server's whole library keeps only the episodes picked,
 * so connecting a server doesn't fill the iPod.
 */
export const defaultRule = (show: StoredShow): ShowRule => ({ keep: show.source === FEEDS ? "latest3" : "manual", removePlayed: true });

const RULE_COUNT: Record<KeepRule, number> = {
	latest1: 1,
	latest3: 3,
	latest5: 5,
	allUnplayed: Number.POSITIVE_INFINITY,
	manual: 0,
};

/**
 * The episodes a show puts on the iPod: the newest unplayed ones its rule asks
 * for, and any picked by hand. A played episode goes only if it was picked and
 * the show keeps played episodes.
 */
export function wantedEpisodeIds(show: StoredShow, rule: ShowRule, picked: Set<string>): Set<string> {
	const wanted = new Set<string>();
	const unplayed = show.episodes.filter((episode) => !episode.played);
	for (const episode of unplayed.slice(0, RULE_COUNT[rule.keep])) wanted.add(episode.id);
	for (const episode of show.episodes) {
		if (picked.has(episode.id) && !(episode.played && rule.removePlayed)) wanted.add(episode.id);
	}
	return wanted;
}
