import { rmSync } from "node:fs";
import { join } from "node:path";
import type { PluginField, PluginInfo } from "../../shared/model";
import { readJson, writeJson } from "../json-file";
import type { Library } from "../sync/planner";
import type { Browser } from "./browser";
import type { SecretStore } from "./secrets";
import type { Credentials, PluginContext, PluginDefinition, PluginSettings, SignedIn, Source } from "./source";

/** What plugins.json keeps of a connected plugin: its settings without the secrets, and who it signed in as. */
type Saved = { values: PluginSettings; account: string };

/** The keychain entry that holds a plugin's credentials, as JSON. */
const CREDENTIALS = "credentials";

/** The fields' values as typed, the ones that aren't secret trimmed. Throws for one that's missing. */
function collect(fields: PluginField[], values: PluginSettings): PluginSettings {
	const settings: PluginSettings = {};
	for (const field of fields) {
		const value = field.kind === "secret" ? (values[field.key] ?? "") : (values[field.key] ?? "").trim();
		if (!value) throw new Error(`${field.label} is missing.`);
		settings[field.key] = value;
	}
	return settings;
}

function parseCredentials(text: string | null): Credentials | null {
	try {
		return text ? (JSON.parse(text) as Credentials) : null;
	} catch {
		return null;
	}
}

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
 * connected. It keeps the plugins' settings, and their sign-ins in the
 * keychain, brings them back at start, and lists what every source has as one
 * library.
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
			const saved = this.saved[definition.id];
			if (!saved) continue;
			try {
				const credentials = parseCredentials(await this.options.secrets.get(definition.id, CREDENTIALS));
				if (!credentials) throw new Error(`Its sign-in isn't in the keychain any more. Sign in to ${definition.name} again.`);
				this.activate(definition, saved.values, credentials);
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
	 * Signs in on the server with what the user typed, then keeps the settings
	 * that aren't secret in plugins.json, the plugin's credentials in the
	 * keychain, and brings its items in. What was typed as a secret isn't kept.
	 * Throws a message for the user when the server says no; nothing is saved then.
	 */
	async connect(id: string, values: PluginSettings) {
		const definition = this.definition(id);
		const settings = collect(definition.fields, values);
		await this.keep(definition, settings, await definition.signIn(settings));
	}

	/** Signs in through the plugin's single sign-on, in the browser, then keeps it as `connect` does. */
	async connectWithBrowser(id: string, values: PluginSettings, browser: Browser) {
		const definition = this.definition(id);
		const { sso } = definition;
		if (!sso) throw new Error(`${definition.name} has no single sign-on.`);
		const settings = collect(
			definition.fields.filter((field) => sso.fields.includes(field.key)),
			values,
		);
		await this.keep(definition, settings, await sso.signIn(settings, browser));
	}

	private async keep(definition: PluginDefinition, settings: PluginSettings, { account, credentials }: SignedIn) {
		const { id } = definition;
		const plain: PluginSettings = {};
		for (const field of definition.fields) if (field.kind !== "secret" && settings[field.key]) plain[field.key] = settings[field.key];
		await this.options.secrets.set(id, CREDENTIALS, JSON.stringify(credentials));
		this.saved[id] = { values: plain, account };
		writeJson(this.options.configPath, this.saved);
		const before = this.active.get(id)?.source;
		this.activate(definition, plain, credentials);
		// Its session from before is ended; one the server can't be told about runs out on its own.
		void before?.signOut?.().catch(() => {});
		await this.refresh(id);
	}

	/** Forgets a plugin: its settings, its sign-in and its downloads. What it put on the iPod stays there. */
	async disconnect(id: string) {
		this.definition(id);
		const source = this.active.get(id)?.source;
		this.active.delete(id);
		delete this.saved[id];
		writeJson(this.options.configPath, this.saved);
		void source?.signOut?.().catch(() => {});
		try {
			await this.options.secrets.delete(id, CREDENTIALS);
		} catch {
			// A keychain that doesn't answer keeps the entry; it's unused from now on.
		}
		const { cacheDir, dataDir } = this.folders(id);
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
				sso: definition.sso ? { fields: definition.sso.fields, help: definition.sso.help } : null,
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

	private activate(definition: PluginDefinition, settings: PluginSettings, credentials: Credentials) {
		const { id } = definition;
		const entry: Active = { source: null, state: "connecting", error: null, refreshing: null };
		const context: PluginContext = {
			...this.folders(id),
			saveCredentials: async (renewed) => {
				// Not once the plugin is disconnected, or signed in again.
				if (this.active.get(id) === entry) await this.options.secrets.set(id, CREDENTIALS, JSON.stringify(renewed));
			},
		};
		entry.source = definition.create(settings, credentials, context);
		this.active.set(id, entry);
	}

	private folders(id: string) {
		return { cacheDir: join(this.options.cacheDir, id), dataDir: join(this.options.dataDir, id) };
	}

	private definition(id: string): PluginDefinition {
		const definition = this.definitions.find((d) => d.id === id);
		if (!definition) throw new Error(`There's no plugin called ${id}.`);
		return definition;
	}
}
