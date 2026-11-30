/** Where plugins' passwords and tokens are kept, by plugin and field. */
export interface SecretStore {
	get(plugin: string, field: string): Promise<string | null>;
	set(plugin: string, field: string, value: string): Promise<void>;
	delete(plugin: string, field: string): Promise<void>;
}

/** The system's own store: the Keychain on macOS, the Secret Service (GNOME Keyring, KWallet) on Linux. */
export class Keychain implements SecretStore {
	constructor(private readonly service: string) {}

	private async call<T>(work: () => Promise<T>): Promise<T> {
		try {
			return await work();
		} catch (error) {
			throw new Error(`The system keychain didn't answer: ${(error as Error).message}`);
		}
	}

	get(plugin: string, field: string) {
		return this.call(() => Bun.secrets.get({ service: this.service, name: `${plugin}.${field}` }));
	}

	set(plugin: string, field: string, value: string) {
		return this.call(() => Bun.secrets.set({ service: this.service, name: `${plugin}.${field}`, value }));
	}

	async delete(plugin: string, field: string) {
		await this.call(() => Bun.secrets.delete({ service: this.service, name: `${plugin}.${field}` }));
	}
}
