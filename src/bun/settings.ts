import { readJson, writeJson } from "./json-file";

export type Settings = {
	musicFolders: string[];
	audiobookFolders: string[];
	/** Album ids picked to go on the iPod. */
	wantedAlbums: string[];
	/** Book ids picked to go on the iPod. */
	wantedBooks: string[];
	/** Playlist ids picked: their tracks go on the iPod, and the playlist is kept there. */
	wantedPlaylists: string[];
	lastSync: number | null;
};

const DEFAULTS: Settings = {
	musicFolders: [],
	audiobookFolders: [],
	wantedAlbums: [],
	wantedBooks: [],
	wantedPlaylists: [],
	lastSync: null,
};

export class SettingsFile {
	private settings: Settings;

	constructor(private readonly path: string) {
		this.settings = { ...DEFAULTS, ...readJson<Partial<Settings>>(path, {}) };
	}

	get(): Settings {
		return this.settings;
	}

	update(patch: Partial<Settings>) {
		this.settings = { ...this.settings, ...patch };
		writeJson(this.path, this.settings);
	}
}
