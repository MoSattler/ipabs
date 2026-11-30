import { audiobookshelf } from "./audiobookshelf";
import type { PluginDefinition } from "./source";

/** The plugins the app comes with. Each connects one kind of server. */
export const PLUGINS: PluginDefinition[] = [audiobookshelf];
