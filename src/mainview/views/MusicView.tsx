import { useMemo, useState } from "react";
import { api } from "../api";
import { Icon } from "../components/Icon";
import { formatBytes, formatLength, plural, tileColour } from "../format";
import { go, useApp } from "../state/store";

type Filter = "all" | "picked" | "onDevice" | "notPicked";

export function MusicView() {
	const albums = useApp((s) => s.albums);
	const playlists = useApp((s) => s.playlists);
	const folders = useApp((s) => s.musicFolders);
	const scanning = useApp((s) => s.scanning);
	const [filter, setFilter] = useState<Filter>("all");
	const [query, setQuery] = useState("");

	const shown = useMemo(() => {
		const q = query.trim().toLowerCase();
		return albums.filter((album) => {
			if (q && !`${album.title} ${album.artist}`.toLowerCase().includes(q)) return false;
			if (filter === "picked") return album.wanted;
			if (filter === "notPicked") return !album.wanted;
			if (filter === "onDevice") return album.onDevice > 0;
			return true;
		});
	}, [albums, filter, query]);

	const picked = albums.filter((album) => album.wanted);
	const pickedBytes = picked.reduce((sum, album) => sum + album.sizeBytes, 0);

	if (folders.length === 0 && albums.length === 0) {
		return (
			<div className="page">
				<div className="card empty">
					<Icon name="music" size={40} stroke={1.4} />
					<h2>Add your music folder</h2>
					<p>
						Your files stay where they are. Pick the albums that should go on the iPod. Music on a Navidrome server comes in once you
						connect it under Manage sources.
					</p>
					<div className="row" style={{ justifyContent: "center" }}>
						<button type="button" className="btn primary" onClick={() => api.addFolder({ kind: "music" })}>
							<Icon name="plus" stroke={2.2} /> Add a music folder
						</button>
						<button type="button" className="btn" onClick={() => go("sources")}>
							Connect a server
						</button>
					</div>
				</div>
			</div>
		);
	}

	const filters: [Filter, string][] = [
		["all", `All ${albums.length}`],
		["picked", `Picked ${picked.length}`],
		["onDevice", `On iPod ${albums.filter((a) => a.onDevice > 0).length}`],
		["notPicked", `Not picked ${albums.length - picked.length}`],
	];

	return (
		<div className="page">
			<header className="page-head">
				<div>
					<h1>Music</h1>
					<p>
						{plural(albums.length, "album", "albums")} · {plural(picked.length, "picked", "picked")} for the iPod ({formatBytes(pickedBytes)})
						{scanning ? " · Scanning…" : ""}
					</p>
				</div>
				<div className="field" style={{ minWidth: 240 }}>
					<label htmlFor="album-search">Search albums</label>
					<input id="album-search" className="input" type="search" placeholder="Album or artist" value={query} onChange={(e) => setQuery(e.target.value)} />
				</div>
			</header>

			{playlists.length > 0 && (
				<section aria-labelledby="playlists-heading" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
					<h2 id="playlists-heading" style={{ fontSize: 15 }}>
						Playlists
					</h2>
					<ul className="list" aria-labelledby="playlists-heading">
						{playlists.map((playlist) => {
							const state = !playlist.wanted
								? { text: "Not on iPod", cls: " off" }
								: playlist.onDevice === playlist.tracks
									? { text: "On iPod", cls: "" }
									: { text: "Next sync", cls: " pending" };
							return (
								<li key={playlist.id}>
									<label className="list-row selectable" style={{ cursor: "pointer" }}>
										<input
											type="checkbox"
											checked={playlist.wanted}
											onChange={(e) => api.setPlaylistWanted({ id: playlist.id, wanted: e.target.checked })}
											style={{ width: 18, height: 18, accentColor: "var(--accent)" }}
										/>
										<span className="tile" aria-hidden="true" style={{ background: tileColour(playlist.name) }}>
											{playlist.name}
										</span>
										<span className="grow">
											<span className="title">{playlist.name}</span>
											<span className="small muted">
												{plural(playlist.tracks, "track", "tracks")}
												{playlist.source ? ` · ${playlist.source}` : ""} · its tracks go on the iPod with it
											</span>
										</span>
										<span className={`on-ipod${state.cls}`}>
											{state.cls === "" && <Icon name="check" size={14} stroke={2.4} />}
											{state.text}
										</span>
									</label>
								</li>
							);
						})}
					</ul>
					<h2 style={{ fontSize: 15, marginTop: 8 }}>Albums</h2>
				</section>
			)}

			<div className="row" style={{ justifyContent: "space-between" }}>
				<div className="filters" role="group" aria-label="Filter albums">
					{filters.map(([value, label]) => (
						<button key={value} type="button" className="filter" aria-pressed={filter === value} onClick={() => setFilter(value)}>
							{label}
						</button>
					))}
				</div>
				<div className="row">
					<button type="button" className="btn small" onClick={() => api.setAlbumsWanted({ ids: shown.map((a) => a.id), wanted: true })}>
						Pick all shown
					</button>
					<button type="button" className="btn small" onClick={() => api.setAlbumsWanted({ ids: shown.map((a) => a.id), wanted: false })}>
						Unpick all shown
					</button>
					<button type="button" className="btn small" onClick={() => go("review")}>
						Review sync
					</button>
				</div>
			</div>

			<ul className="list" aria-label="Albums">
				{shown.map((album) => {
					const state =
						album.onDevice === album.tracks
							? { text: "On iPod", cls: "" }
							: album.onDevice > 0
								? { text: `${album.onDevice} of ${album.tracks} on iPod`, cls: " pending" }
								: album.wanted
									? { text: "Next sync", cls: " pending" }
									: { text: "Not on iPod", cls: " off" };
					return (
						<li key={album.id}>
							<label className="list-row selectable" style={{ cursor: "pointer" }}>
								<input
									type="checkbox"
									checked={album.wanted}
									onChange={(e) => api.setAlbumsWanted({ ids: [album.id], wanted: e.target.checked })}
									style={{ width: 18, height: 18, accentColor: "var(--accent)" }}
								/>
								<span className="tile" aria-hidden="true" style={{ background: tileColour(album.title) }}>
									{album.title}
								</span>
								<span className="grow">
									<span className="title">{album.title}</span>
									<span className="small muted">
										{album.artist}
										{album.year ? ` · ${album.year}` : ""}
										{album.source ? ` · ${album.source}` : ""}
									</span>
								</span>
								<span className="small muted" style={{ flex: "0 1 220px" }}>
									{plural(album.tracks, "track", "tracks")} · {formatLength(album.durationMs)} · {album.formats.join(", ").toUpperCase()} ·{" "}
									{formatBytes(album.sizeBytes)}
								</span>
								<span className={`on-ipod${state.cls}`}>
									{state.cls === "" && <Icon name="check" size={14} stroke={2.4} />}
									{state.text}
								</span>
							</label>
						</li>
					);
				})}
				{shown.length === 0 && <li className="empty">No albums match.</li>}
			</ul>
		</div>
	);
}
