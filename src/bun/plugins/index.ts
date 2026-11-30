import { audiobookshelf } from "./audiobookshelf";
import { navidrome } from "./navidrome";
import type { PluginDefinition } from "./source";

/** The plugins the app comes with. Each connects one kind of server. */
export const PLUGINS: PluginDefinition[] = [audiobookshelf, navidrome];
