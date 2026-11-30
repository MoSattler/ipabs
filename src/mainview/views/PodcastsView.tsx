import { type FormEvent, useState } from "react";
import type { KeepRule, SearchResult } from "../../shared/model";
import { api } from "../api";
import { Icon } from "../components/Icon";
import { formatClock, formatDate, plural, tileColour } from "../format";
import { showToast, useApp } from "../state/store";

const RULES: [KeepRule, string][] = [
	["latest1", "Latest unplayed"],
	["latest3", "Latest 3 unplayed"],
	["latest5", "Latest 5 unplayed"],
	["allUnplayed", "All unplayed"],
	["manual", "Only episodes I pick"],
];

function FindShow() {
	const [term, setTerm] = useState("");
	const [results, setResults] = useState<SearchResult[] | null>(null);
	const [busy, setBusy] = useState(false);

	async function submit(event: FormEvent) {
		event.preventDefault();
		const value = term.trim();
		if (!value) return;
		setBusy(true);
		try {
			if (/^https?:\/\//i.test(value)) {
				await api.followShow({ feedUrl: value });
				setTerm("");
				setResults(null);
			} else {
				setResults(await api.searchPodcasts({ term: value }));
			}
		} catch (error) {
			showToast("That didn't work", (error as Error).message);
		} finally {
			setBusy(false);
		}
	}

	async function follow(result: SearchResult) {
		setBusy(true);
		try {
			await api.followShow({ feedUrl: result.feedUrl });
			setResults(null);
			setTerm("");
		} catch (error) {
			showToast(`Couldn't follow ${result.title}`, (error as Error).message);
		} finally {
			setBusy(false);
		}
	}

	return (
		<section className="card" style={{ padding: "14px 16px", display: "flex", flexDirection: "column", gap: 10 }}>
			<form className="field" onSubmit={submit}>
				<label htmlFor="show-search">Find a show</label>
				<div className="row" style={{ flexWrap: "nowrap" }}>
					<input
						id="show-search"
						className="input"
						type="search"
						placeholder="Search podcasts, or paste a feed address"
						value={term}
						onChange={(e) => setTerm(e.target.value)}
						style={{ background: "#f9f8f6" }}
					/>
					<button type="submit" className="btn" disabled={busy}>
						<Icon name="search" /> {busy ? "Working…" : "Search"}
					</button>
				</div>
			</form>
			{results && (
				<ul className="list" style={{ border: 0, padding: 0 }} aria-label="Search results">
					{results.length === 0 && <li className="muted small">No shows found.</li>}
					{results.map((result) => (
						<li key={result.feedUrl} className="list-row" style={{ minHeight: 52 }}>
							{result.artworkUrl ? (
								<img src={result.artworkUrl} alt="" width={44} height={44} style={{ borderRadius: 8 }} />
							) : (
								<span className="tile" aria-hidden="true" style={{ width: 44, height: 44, background: tileColour(result.title) }}>
									{result.title}
								</span>
							)}
							<span className="grow">
								<span className="title">{result.title}</span>
								<span className="small muted">
									{result.author}
									{result.episodes ? ` · ${plural(result.episodes, "episode", "episodes")}` : ""}
								</span>
							</span>
							<button type="button" className="btn small" disabled={busy} onClick={() => follow(result)}>
								<Icon name="plus" size={16} stroke={2.2} /> Follow
							</button>
						</li>
					))}
				</ul>
			)}
		</section>
	);
}

export function PodcastsView() {
	const shows = useApp((s) => s.shows);
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const show = shows.find((s) => s.id === selectedId) ?? shows[0] ?? null;
	const onDevice = shows.reduce((sum, s) => sum + s.episodes.filter((e) => e.onDevice).length, 0);
	const fresh = shows.reduce((sum, s) => sum + s.episodes.filter((e) => e.wanted && !e.onDevice).length, 0);

	return (
		<div className="page">
			<header className="page-head">
				<div>
					<h1>Podcasts</h1>
					<p>
						{plural(shows.length, "show", "shows")} · {plural(onDevice, "episode", "episodes")} on the iPod · {fresh} to add at the next sync
					</p>
				</div>
				<div className="row">
					<button type="button" className="btn" onClick={() => api.refreshShows({})}>
						<Icon name="refresh" /> Check for new episodes
					</button>
					<button type="button" className="btn" onClick={() => api.importOpml({})}>
						Import OPML
					</button>
				</div>
			</header>

			<FindShow />

			{show ? (
				<div className="split">
					<ul className="list" aria-label="Shows you follow" style={{ flex: "1 1 240px", minWidth: 0 }}>
						{shows.map((s) => (
							<li key={s.id}>
								<button
									type="button"
									className={`list-row nowrap selectable${s.id === show.id ? " selected" : ""}`}
									aria-current={s.id === show.id ? "true" : undefined}
									onClick={() => setSelectedId(s.id)}
									style={{ width: "100%", border: 0, textAlign: "left", background: s.id === show.id ? "var(--accent-soft)" : "transparent" }}
								>
									{s.artworkUrl ? (
										<img src={s.artworkUrl} alt="" width={44} height={44} style={{ borderRadius: 8 }} />
									) : (
										<span className="tile" aria-hidden="true" style={{ width: 44, height: 44, background: tileColour(s.title) }}>
											{s.title}
										</span>
									)}
									<span className="grow">
										<span className="title">{s.title}</span>
										<span className="tiny muted">
											{s.source ? `${s.source} · ` : ""}
											{s.episodes.filter((e) => e.onDevice).length} on iPod
											{s.episodes.some((e) => e.wanted && !e.onDevice) ? ` · ${s.episodes.filter((e) => e.wanted && !e.onDevice).length} new` : ""}
										</span>
									</span>
								</button>
							</li>
						))}
					</ul>

					<section className="card wide" aria-labelledby="show-title" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
						<div className="row" style={{ gap: 14 }}>
							{show.artworkUrl ? (
								<img src={show.artworkUrl} alt="" width={64} height={64} style={{ borderRadius: 10 }} />
							) : (
								<span className="tile" aria-hidden="true" style={{ width: 64, height: 64, fontSize: 13, background: tileColour(show.title) }}>
									{show.title}
								</span>
							)}
							<div style={{ flex: "1 1 200px", minWidth: 0 }}>
								<h2 id="show-title" style={{ fontFamily: "var(--display)", fontSize: 22 }}>
									{show.title}
								</h2>
								<p className="muted" style={{ margin: "2px 0 0" }}>
									{show.author}
									{show.error ? ` · ${show.error}` : ""}
								</p>
								{show.source && (
									<p className="small muted" style={{ margin: "2px 0 0" }}>
										From {show.source}, with the episodes it has downloaded. Played episodes and where you are in them are kept in step both ways.
									</p>
								)}
							</div>
							{!show.source && (
								<button type="button" className="btn" onClick={() => api.unfollowShow({ id: show.id })}>
									Unfollow
								</button>
							)}
						</div>

						<div className="row" style={{ gap: "12px 24px", padding: "12px 14px", borderRadius: 10, background: "var(--ground)" }}>
							<div className="row">
								<label htmlFor="keep-rule" style={{ fontWeight: 600 }}>
									Keep on iPod
								</label>
								<select
									id="keep-rule"
									className="select"
									value={show.keep}
									onChange={(e) => api.setShowRule({ id: show.id, keep: e.target.value as KeepRule })}
								>
									{RULES.map(([value, label]) => (
										<option key={value} value={value}>
											{label}
										</option>
									))}
								</select>
							</div>
							<label className="check">
								<input
									type="checkbox"
									checked={show.removePlayed}
									onChange={(e) => api.setShowRule({ id: show.id, removePlayed: e.target.checked })}
								/>
								<span>Remove episodes once they're played</span>
							</label>
						</div>

						<div className="scroll-x">
							<table className="table" style={{ minWidth: 560 }}>
								<thead>
									<tr>
										<th scope="col" style={{ width: 56 }}>
											Pick
										</th>
										<th scope="col">Episode</th>
										<th scope="col">Published</th>
										<th scope="col" className="num">
											Length
										</th>
										<th scope="col" style={{ paddingLeft: 18 }}>
											Status
										</th>
									</tr>
								</thead>
								<tbody>
									{show.episodes.slice(0, 30).map((episode) => (
										<tr key={episode.id}>
											<td>
												<label style={{ display: "inline-flex", width: 40, height: 40, alignItems: "center", justifyContent: "center", cursor: "pointer" }}>
													<input
														type="checkbox"
														checked={episode.picked}
														onChange={(e) => api.setEpisodePicked({ id: episode.id, picked: e.target.checked })}
														style={{ width: 18, height: 18, accentColor: "var(--accent)" }}
													/>
													<span className="sr-only">Pick {episode.title} for the iPod</span>
												</label>
											</td>
											<td style={{ fontWeight: 600 }}>{episode.title}</td>
											<td className="muted">{formatDate(episode.publishedAt)}</td>
											<td className="num">{episode.durationMs ? formatClock(episode.durationMs) : ""}</td>
											<td style={{ paddingLeft: 18 }}>
												{episode.onDevice ? (
													<span className="muted">
														On iPod
														{episode.played ? " · played" : episode.positionMs ? ` · ${formatClock(episode.durationMs - episode.positionMs)} left` : ""}
														{!episode.wanted ? " · removed next sync" : ""}
													</span>
												) : episode.wanted ? (
													<span>
														<span className="pill new">New</span> <span className="muted">added next sync</span>
													</span>
												) : (
													<span className="muted">{episode.played ? "Played" : "Not played"}</span>
												)}
											</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>
						<p className="tiny muted" style={{ margin: 0 }}>
							Ticked episodes go on the iPod as well as the ones the rule picks.
						</p>
					</section>
				</div>
			) : (
				<div className="card empty">
					<Icon name="podcast" size={40} stroke={1.4} />
					<h2>Follow a show</h2>
					<p>Search above, or paste a feed address. The newest episodes go on the iPod's Podcasts menu at the next sync.</p>
				</div>
			)}
		</div>
	);
}
