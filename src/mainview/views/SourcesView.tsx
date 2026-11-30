import { api } from "../api";
import { Icon } from "../components/Icon";
import { PluginCard } from "../components/PluginCard";
import { lastPart, plural } from "../format";
import { useApp } from "../state/store";

function Folders({ kind, title, folders, note }: { kind: "music" | "audiobook"; title: string; folders: string[]; note: string }) {
	const scanning = useApp((s) => s.scanning);
	return (
		<section className="card" aria-labelledby={`${kind}-folders`} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
			<div style={{ display: "flex", alignItems: "center", gap: 10 }}>
				<span
					aria-hidden="true"
					style={{
						width: 32,
						height: 32,
						borderRadius: 8,
						background: kind === "music" ? "var(--music-soft)" : "var(--book-soft)",
						color: kind === "music" ? "var(--music)" : "var(--book-ink)",
						display: "flex",
						alignItems: "center",
						justifyContent: "center",
					}}
				>
					<Icon name="folder" size={17} stroke={1.9} />
				</span>
				<h2 id={`${kind}-folders`}>{title}</h2>
			</div>
			<p className="small muted" style={{ margin: 0 }}>
				{note}
			</p>
			{folders.length === 0 ? (
				<p className="muted" style={{ margin: 0 }}>
					No folder yet.
				</p>
			) : (
				<ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 6 }}>
					{folders.map((folder) => (
						<li key={folder} className="row" style={{ justifyContent: "space-between", flexWrap: "nowrap" }}>
							<span style={{ minWidth: 0 }}>
								<span style={{ fontWeight: 600 }}>{lastPart(folder)}</span>
								<span className="mono muted" style={{ display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
									{folder}
								</span>
							</span>
							<button type="button" className="btn small danger" onClick={() => api.removeFolder({ kind, path: folder })}>
								Remove
							</button>
						</li>
					))}
				</ul>
			)}
			<div className="row" style={{ marginTop: "auto" }}>
				<button type="button" className="btn small" onClick={() => api.addFolder({ kind })}>
					<Icon name="plus" size={16} stroke={2.2} /> Add a folder
				</button>
				<button type="button" className="btn small" disabled={scanning} onClick={() => api.rescan({})}>
					{scanning ? "Scanning…" : "Rescan"}
				</button>
			</div>
		</section>
	);
}

export function SourcesView() {
	const musicFolders = useApp((s) => s.musicFolders);
	const audiobookFolders = useApp((s) => s.audiobookFolders);
	const shows = useApp((s) => s.shows);
	const plugins = useApp((s) => s.plugins);
	const tools = useApp((s) => s.tools);

	return (
		<div className="page">
			<header className="page-head">
				<div>
					<h1>Sources &amp; plugins</h1>
					<p>Where your music, audiobooks and podcasts come from. Files in folders stay where they are.</p>
				</div>
			</header>

			{(!tools.ffmpeg || !tools.helper) && (
				<div className="callout">
					<Icon name="alert" />
					<span>
						{!tools.helper && "The iPod helper is missing: run `hutch run native`, then start the app again. "}
						{!tools.ffmpeg && "ffmpeg wasn't found, so nothing can be converted: install it (brew install ffmpeg, or your distro's package)."}
					</span>
				</div>
			)}

			<div className="grid">
				<Folders kind="music" title="Music folders" folders={musicFolders} note="Every audio file in them, grouped into albums by their tags." />
				<Folders
					kind="audiobook"
					title="Audiobook folders"
					folders={audiobookFolders}
					note="An audio file here is a book. So is a folder of files, which is merged into one .m4b with a chapter per file."
				/>
				<section className="card" aria-labelledby="feeds-title" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
					<div style={{ display: "flex", alignItems: "center", gap: 10 }}>
						<span
							aria-hidden="true"
							style={{ width: 32, height: 32, borderRadius: 8, background: "var(--podcast-soft)", color: "var(--accent)", display: "flex", alignItems: "center", justifyContent: "center" }}
						>
							<Icon name="feed" size={17} stroke={1.9} />
						</span>
						<h2 id="feeds-title">Podcast feeds</h2>
					</div>
					<p className="small muted" style={{ margin: 0 }}>
						{plural(shows.length, "show", "shows")} followed. Search uses the Apple Podcasts directory; feeds are read directly.
					</p>
					<div className="row" style={{ marginTop: "auto" }}>
						<button type="button" className="btn small" onClick={() => api.importOpml({})}>
							Import OPML
						</button>
						<button type="button" className="btn small" onClick={() => api.refreshShows({})}>
							Check for new episodes
						</button>
					</div>
				</section>
			</div>

			<section aria-labelledby="plugins-title" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
				<div>
					<h2 id="plugins-title" style={{ fontFamily: "var(--display)", fontSize: 20 }}>
						Plugins
					</h2>
					<p className="small muted" style={{ margin: "2px 0 0" }}>
						A plugin connects a server, lists what it has and downloads what you pick. It keeps a session or an API key in the system keychain, never your password.
					</p>
				</div>
				{plugins.length === 0 ? (
					<p className="muted" style={{ margin: 0 }}>
						No plugins are installed yet.
					</p>
				) : (
					<div className="grid">
						{plugins.map((plugin) => (
							<PluginCard key={plugin.id} plugin={plugin} />
						))}
					</div>
				)}
			</section>
		</div>
	);
}
