import { type FormEvent, useState } from "react";
import type { Kind, PluginInfo } from "../../shared/model";
import { api } from "../api";
import { plural } from "../format";
import { Icon } from "./Icon";

const ITEM_WORDS: Record<Kind, [string, string]> = {
	music: ["track", "tracks"],
	audiobook: ["book", "books"],
	podcast: ["show", "shows"],
};

const STATE: Record<PluginInfo["state"], { text: string; pill: string }> = {
	off: { text: "Not connected", pill: "" },
	connecting: { text: "Checking…", pill: "new" },
	connected: { text: "Connected", pill: "ok" },
	error: { text: "Can't reach it", pill: "warn" },
};

function ConnectForm({ plugin, onDone, onCancel }: { plugin: PluginInfo; onDone: () => void; onCancel?: () => void }) {
	const [values, setValues] = useState<Record<string, string>>(() => ({ ...plugin.values }));
	/** Signing in with the form, or through single sign-on in the browser. */
	const [busy, setBusy] = useState<"form" | "browser" | null>(null);
	const [error, setError] = useState<string | null>(null);
	const saved = plugin.state !== "off";
	const ssoHelpId = `${plugin.id}-sso-help`;

	async function connect(how: "form" | "browser") {
		setBusy(how);
		setError(null);
		try {
			if (how === "browser") await api.connectPluginWithBrowser({ id: plugin.id, values });
			else await api.connectPlugin({ id: plugin.id, values });
			onDone();
		} catch (problem) {
			setError((problem as Error).message);
		} finally {
			setBusy(null);
		}
	}

	function submit(event: FormEvent) {
		event.preventDefault();
		void connect("form");
	}

	return (
		<form onSubmit={submit} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
			{plugin.fields.map((field) => {
				const id = `${plugin.id}-${field.key}`;
				return (
					<div key={field.key} className="field">
						<label htmlFor={id}>{field.label}</label>
						<input
							id={id}
							className="input"
							type={field.kind === "secret" ? "password" : "text"}
							inputMode={field.kind === "url" ? "url" : undefined}
							autoComplete="off"
							spellCheck={false}
							required
							placeholder={field.placeholder}
							value={values[field.key] ?? ""}
							onChange={(e) => setValues({ ...values, [field.key]: e.target.value })}
							aria-describedby={field.help ? `${id}-help` : undefined}
						/>
						{field.help && (
							<span id={`${id}-help`} className="tiny muted">
								{field.help}
							</span>
						)}
					</div>
				);
			})}
			{error && (
				<p role="alert" className="small" style={{ margin: 0, color: "var(--danger)" }}>
					{error}
				</p>
			)}
			<div className="row">
				<button type="submit" className="btn small primary" disabled={busy !== null}>
					{busy === "form" ? "Connecting…" : saved ? "Save" : "Connect"}
				</button>
				{plugin.sso &&
					(busy === "browser" ? (
						<button type="button" className="btn small" onClick={() => api.cancelBrowserSignIn({})}>
							Stop waiting
						</button>
					) : (
						<button type="button" className="btn small" disabled={busy !== null} onClick={() => void connect("browser")} aria-describedby={ssoHelpId}>
							Sign in with SSO
						</button>
					))}
				{onCancel && (
					<button type="button" className="btn small" onClick={onCancel} disabled={busy !== null}>
						Cancel
					</button>
				)}
			</div>
			{plugin.sso && (
				<span id={ssoHelpId} className="tiny muted" aria-live="polite">
					{busy === "browser" ? "Finish signing in in your browser. ipabs connects once you're in." : `SSO needs only the server address. ${plugin.sso.help}`}
				</span>
			)}
		</form>
	);
}

/** A plugin on the Sources page: connect it, see what it brings, check it again or disconnect it. */
export function PluginCard({ plugin }: { plugin: PluginInfo }) {
	const [editing, setEditing] = useState(false);
	const connected = plugin.state !== "off";
	const state = STATE[plugin.state];
	const titleId = `plugin-${plugin.id}`;

	return (
		<section className="card" aria-labelledby={titleId} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
			<div className="row" style={{ gap: 10, flexWrap: "nowrap" }}>
				<span
					aria-hidden="true"
					style={{ width: 32, height: 32, borderRadius: 8, background: "var(--accent-soft)", color: "var(--accent)", display: "flex", alignItems: "center", justifyContent: "center", flex: "none" }}
				>
					<Icon name="plug" size={17} stroke={1.9} />
				</span>
				<h2 id={titleId} style={{ flex: 1 }}>
					{plugin.name}
				</h2>
				<span className={`pill ${state.pill}`}>{state.text}</span>
			</div>
			<p className="small muted" style={{ margin: 0 }}>
				{plugin.description}
			</p>

			{connected && !editing ? (
				<>
					<p className="small" style={{ margin: 0 }}>
						{plugin.account}
						<span className="muted"> · {plugin.kinds.map((kind) => plural(plugin.items[kind], ...ITEM_WORDS[kind])).join(" · ")}</span>
					</p>
					{plugin.error && (
						<p role="alert" className="small" style={{ margin: 0, color: "var(--danger)" }}>
							{plugin.error}
						</p>
					)}
					<div className="row" style={{ marginTop: "auto" }}>
						<button type="button" className="btn small" disabled={plugin.state === "connecting"} onClick={() => api.refreshPlugin({ id: plugin.id })}>
							{plugin.state === "connecting" ? "Checking…" : "Check for changes"}
						</button>
						<button type="button" className="btn small" onClick={() => setEditing(true)}>
							Change settings
						</button>
						<button type="button" className="btn small danger" onClick={() => api.disconnectPlugin({ id: plugin.id })}>
							Disconnect
						</button>
					</div>
				</>
			) : (
				<ConnectForm plugin={plugin} onDone={() => setEditing(false)} onCancel={editing ? () => setEditing(false) : undefined} />
			)}
		</section>
	);
}
