import { rmSync } from "node:fs";
import { join } from "node:path";
import type { PluginInfo } from "../../shared/model";
import { readJson, writeJson } from "../json-file";
import type { Library } from "../sync/planner";
import type { SecretStore } from "./secrets";
import type { PluginContext, PluginDefinition, PluginSettings, Source } from "./source";

/** What plugins.json keeps of a connected plugin: its settings without the secrets, and who it signed in as. */
type Saved = { values: PluginSettings; account: string };

type Active = {
	/** Null when it couldn't be brought back, such as when the keychain didn't answer. */
	source: Source | null;
	state: "connecting" | "connected" | "error";
	error: string | null;
	refreshing: Promise<void> | null;
};

export type PluginHostOptions = {
	/** plugins.json: which plugins are connected, and their settings. */
	configPath: string;
	secrets: SecretStore;
	/** Each plugin gets a folder of its own in these. */
	cacheDir: string;
	dataDir: string;
	/** Called when a plugin connects, fails, or has new items. */
	onChange: () => void;
};

/**
 * All the sources the app has: the built-in ones, and the plugins the user
 * connected. It keeps the plugins' settings (secrets in the keychain), brings
 * them back at start, and lists what every source has as one library.
 */
export class PluginHost {
	private saved: Record<string, Saved>;
	private readonly active = new Map<string, Active>();

	constructor(
		private readonly builtIn: Source[],
		private readonly definitions: PluginDefinition[],
		private readonly options: PluginHostOptions,
	) {
		this.saved = readJson<Record<string, Saved>>(options.configPath, {});
	}

	/** Brings back the plugins connected before. Each lists what it had last time, then reads its server in the background. */
	async start() {
		for (const definition of this.definitions) {
			if (!this.saved[definition.id]) continue;
			try {
				const settings: PluginSettings = { ...this.saved[definition.id].values };
				for (const field of definition.fields) {
					if (field.kind === "secret") settings[field.key] = (await this.options.secrets.get(definition.id, field.key)) ?? "";
				}
				this.activate(definition, settings);
				void this.refresh(definition.id);
			} catch (error) {
				this.active.set(definition.id, { source: null, state: "error", error: (error as Error).message, refreshing: null });
			}
		}
		this.options.onChange();
	}

	sources(): Source[] {
		const plugins = [...this.active.values()].flatMap((entry) => (entry.source ? [entry.source] : []));
		return [...this.builtIn, ...plugins];
	}

	sourceOf(id: string): Source | undefined {
		return this.sources().find((source) => source.id === id);
	}

	/** A plugin's name, to show next to what it brings. Null for the built-in sources. */
	nameOf(sourceId: string): string | null {
		return this.definitions.find((definition) => definition.id === sourceId)?.name ?? null;
	}

	/** What every source has, as one library. */
	library(): Library {
		let library: Library = { tracks: [], books: [], shows: [], playlists: [] };
		for (const source of this.sources()) {
			const catalog = source.catalog();
			library = {
				tracks: library.tracks.concat(catalog.tracks),
				books: library.books.concat(catalog.books),
				shows: library.shows.concat(catalog.shows),
				playlists: (library.playlists ?? []).concat(catalog.playlists ?? []),
			};
		}
		return library;
	}

	/**
	 * Tries the settings on the server, then saves them and brings the plugin's
	 * items in. A secret left empty keeps the one saved before. Throws a message
	 * for the user when the settings don't work; nothing is saved then.
	 */
	async connect(id: string, values: PluginSettings) {
		const definition = this.definition(id);
		const settings: PluginSettings = {};
		for (const field of definition.fields) {
			let value = values[field.key] ?? "";
			if (field.kind !== "secret") value = value.trim();
			if (!value && field.kind === "secret" && this.saved[id]) value = (await this.options.secrets.get(id, field.key)) ?? "";
			if (!value) throw new Error(`${field.label} is missing.`);
			settings[field.key] = value;
		}
		const account = await definition.check(settings);

		const plain: PluginSettings = {};
		for (const field of definition.fields) {
			if (field.kind === "secret") await this.options.secrets.set(id, field.key, settings[field.key]);
			else plain[field.key] = settings[field.key];
		}
		this.saved[id] = { values: plain, account };
		writeJson(this.options.configPath, this.saved);
		this.activate(definition, settings);
		await this.refresh(id);
	}

	/** Forgets a plugin: its settings, its secrets and its downloads. What it put on the iPod stays there. */
	async disconnect(id: string) {
		const definition = this.definition(id);
		this.active.delete(id);
		delete this.saved[id];
		writeJson(this.options.configPath, this.saved);
		for (const field of definition.fields) {
			if (field.kind !== "secret") continue;
			try {
				await this.options.secrets.delete(id, field.key);
			} catch {
				// A keychain that doesn't answer keeps the secret; it's unused from now on.
			}
		}
		const { cacheDir, dataDir } = this.context(id);
		rmSync(cacheDir, { recursive: true, force: true });
		rmSync(dataDir, { recursive: true, force: true });
		this.options.onChange();
	}

	/** Reads a plugin's server again, or every plugin's. */
	async refresh(id?: string) {
		const ids = id ? [id] : [...this.active.keys()];
		await Promise.all(ids.map((pluginId) => this.refreshOne(pluginId)));
	}

	private refreshOne(id: string): Promise<void> {
		const entry = this.active.get(id);
		if (!entry?.source) return Promise.resolve();
		if (entry.refreshing) return entry.refreshing;
		const source = entry.source;
		entry.state = "connecting";
		entry.error = null;
		this.options.onChange();
		entry.refreshing = (async () => {
			try {
				await source.refresh();
				entry.state = "connected";
			} catch (error) {
				entry.state = "error";
				entry.error = (error as Error).message;
			} finally {
				entry.refreshing = null;
			}
			// Unless it was disconnected meanwhile.
			if (this.active.get(id) === entry) this.options.onChange();
		})();
		return entry.refreshing;
	}

	describe(): PluginInfo[] {
		return this.definitions.map((definition) => {
			const entry = this.active.get(definition.id);
			const catalog = entry?.source?.catalog();
			return {
				id: definition.id,
				name: definition.name,
				description: definition.description,
				kinds: definition.kinds,
				fields: definition.fields,
				values: this.saved[definition.id]?.values ?? {},
				state: entry?.state ?? "off",
				account: this.saved[definition.id]?.account ?? null,
				error: entry?.error ?? null,
				items: {
					music: catalog?.tracks.length ?? 0,
					audiobook: catalog?.books.length ?? 0,
					podcast: catalog?.shows.length ?? 0,
				},
			};
		});
	}

	private activate(definition: PluginDefinition, settings: PluginSettings) {
		const source = definition.create(settings, this.context(definition.id));
		this.active.set(definition.id, { source, state: "connecting", error: null, refreshing: null });
	}

	private context(id: string): PluginContext {
		return { cacheDir: join(this.options.cacheDir, id), dataDir: join(this.options.dataDir, id) };
	}

	private definition(id: string): PluginDefinition {
		const definition = this.definitions.find((d) => d.id === id);
		if (!definition) throw new Error(`There's no plugin called ${id}.`);
		return definition;
	}
}
