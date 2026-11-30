import { useMemo, useState } from "react";
import type { Book } from "../../shared/model";
import { api } from "../api";
import { Icon } from "../components/Icon";
import { formatBytes, formatClock, formatLength, plural, tileColour } from "../format";
import { go, useApp } from "../state/store";

type Filter = "all" | "onDevice" | "inProgress" | "notStarted" | "finished";

const progressOf = (book: Book) => (book.positionMs && book.durationMs ? Math.min(100, Math.round((book.positionMs / book.durationMs) * 100)) : 0);

function status(book: Book): { text: string; kind: "progress" | "done" | "none" } {
	if (book.finished) return { text: "Finished", kind: "done" };
	if (book.positionMs) return { text: `${progressOf(book)}% · ${formatLength(book.durationMs - book.positionMs)} left`, kind: "progress" };
	if (book.files > 1 && !book.onDevice) return { text: `${book.files} files, merged into one .m4b at sync`, kind: "none" };
	return { text: `Not started · ${formatLength(book.durationMs)}`, kind: "none" };
}

function Detail({ book }: { book: Book }) {
	return (
		<aside className="card narrow" aria-labelledby="book-title" style={{ display: "flex", flexDirection: "column", gap: 18 }}>
			<div style={{ display: "flex", gap: 14, alignItems: "flex-start" }}>
				<span className="tile" aria-hidden="true" style={{ width: 88, height: 88, fontSize: 14, padding: 10, background: tileColour(book.title) }}>
					{book.title}
				</span>
				<div style={{ minWidth: 0 }}>
					<h2 id="book-title" style={{ fontFamily: "var(--display)", fontSize: 20, lineHeight: 1.2 }}>
						{book.title}
					</h2>
					<p className="muted" style={{ margin: "2px 0 0" }}>
						{book.author}
					</p>
					<p className="small muted" style={{ margin: "6px 0 0" }}>
						{formatLength(book.durationMs)} · {book.files > 1 ? `${book.files} files` : "one file"}
						{book.chapters ? ` · ${plural(book.chapters, "chapter", "chapters")}` : ""} · {formatBytes(book.sizeBytes)}
						{book.source ? ` · from ${book.source}` : ""}
					</p>
				</div>
			</div>

			<label className="check" style={{ justifyContent: "space-between", padding: "0 12px", borderRadius: 10, background: "var(--ground)", minHeight: 44, fontWeight: 600 }}>
				<span>Keep on the iPod</span>
				<input type="checkbox" checked={book.wanted} onChange={(e) => api.setBookWanted({ id: book.id, wanted: e.target.checked })} />
			</label>

			<section>
				<p className="label">Listening position</p>
				{book.onDevice || book.positionMs !== null || book.finished ? (
					<>
						<p className="big-number">
							{book.finished ? "Finished" : formatClock(book.positionMs ?? 0)}{" "}
							<span>
								of {formatClock(book.durationMs)}
								{!book.finished && ` · ${progressOf(book)}%`}
							</span>
						</p>
						<p className="small muted" style={{ marginBottom: 0 }}>
							{book.source
								? `Kept in step with ${book.source}: the iPod's place goes to the server whenever the iPod is plugged in, and a sync brings the server's place to the iPod. When both changed, the one further along wins.`
								: "From the iPod, which remembers where you stopped."}
						</p>
						{!book.onDevice && (
							<p className="small muted" style={{ marginBottom: 0 }}>
								{book.wanted ? "Goes on the iPod at the next sync, starting from this place." : "Not on the iPod."}
							</p>
						)}
					</>
				) : (
					<p className="muted" style={{ margin: 0 }}>
						{book.wanted ? "Goes on the iPod at the next sync." : "Not on the iPod."}
					</p>
				)}
			</section>
		</aside>
	);
}

export function AudiobooksView() {
	const books = useApp((s) => s.books);
	const folders = useApp((s) => s.audiobookFolders);
	const [filter, setFilter] = useState<Filter>("all");
	const [selectedId, setSelectedId] = useState<string | null>(null);

	const shown = useMemo(
		() =>
			books.filter((book) => {
				if (filter === "onDevice") return book.onDevice;
				if (filter === "inProgress") return !!book.positionMs && !book.finished;
				if (filter === "notStarted") return !book.positionMs && !book.finished;
				if (filter === "finished") return book.finished;
				return true;
			}),
		[books, filter],
	);
	const selected = books.find((book) => book.id === selectedId) ?? shown[0] ?? null;

	if (folders.length === 0 && books.length === 0) {
		return (
			<div className="page">
				<div className="card empty">
					<Icon name="book" size={40} stroke={1.4} />
					<h2>Add your audiobook folder</h2>
					<p>
						A book is one file (.m4b, .mp3), or a folder of files that's merged into one .m4b with chapters. Books on an Audiobookshelf
						server come in once you connect it under Manage sources.
					</p>
					<div className="row" style={{ justifyContent: "center" }}>
						<button type="button" className="btn primary" onClick={() => api.addFolder({ kind: "audiobook" })}>
							<Icon name="plus" stroke={2.2} /> Add an audiobook folder
						</button>
						<button type="button" className="btn" onClick={() => go("sources")}>
							Connect a server
						</button>
					</div>
				</div>
			</div>
		);
	}

	const count = (f: Filter) =>
		books.filter((b) =>
			f === "onDevice" ? b.onDevice : f === "inProgress" ? !!b.positionMs && !b.finished : f === "notStarted" ? !b.positionMs && !b.finished : f === "finished" ? b.finished : true,
		).length;
	const filters: [Filter, string][] = [
		["all", "All"],
		["onDevice", "On iPod"],
		["inProgress", "In progress"],
		["notStarted", "Not started"],
		["finished", "Finished"],
	];

	return (
		<div className="page">
			<header className="page-head">
				<div>
					<h1>Audiobooks</h1>
					<p>
						{plural(books.length, "book", "books")} · {books.filter((b) => b.onDevice).length} on the iPod · {count("inProgress")} in progress
					</p>
				</div>
			</header>

			<div className="filters" role="group" aria-label="Filter audiobooks">
				{filters.map(([value, label]) => (
					<button key={value} type="button" className="filter" aria-pressed={filter === value} onClick={() => setFilter(value)}>
						{label} {count(value)}
					</button>
				))}
			</div>

			<div className="split">
				<ul className="list wide" aria-label="Audiobooks">
					{shown.map((book) => {
						const s = status(book);
						return (
							<li key={book.id}>
								<div className={`list-row selectable${selected?.id === book.id ? " selected" : ""}`} onClick={() => setSelectedId(book.id)}>
									<span className="tile" aria-hidden="true" style={{ background: tileColour(book.title) }}>
										{book.title}
									</span>
									<button
										type="button"
										className="grow"
										onClick={() => setSelectedId(book.id)}
										style={{ border: 0, background: "none", padding: 0, textAlign: "left", cursor: "pointer" }}
									>
										<span className="title">{book.title}</span>
										<span className="small muted">
											{book.author}
											{book.source ? ` · ${book.source}` : ""}
										</span>
									</button>
									<span style={{ flex: "0 1 190px", display: "flex", flexDirection: "column", gap: 5 }}>
										<span
											className={`progress${s.kind === "done" ? " done" : s.kind === "none" ? " none" : ""}`}
											role="progressbar"
											aria-label="Progress"
											aria-valuenow={book.finished ? 100 : progressOf(book)}
											aria-valuemin={0}
											aria-valuemax={100}
										>
											<span style={{ width: `${book.finished ? 100 : progressOf(book)}%` }} />
										</span>
										<span className="tiny muted">{s.text}</span>
									</span>
									<span className={`on-ipod${book.onDevice ? "" : book.wanted ? " pending" : " off"}`}>
										{book.onDevice && <Icon name="check" size={14} stroke={2.4} />}
										{book.onDevice ? "On iPod" : book.wanted ? "Next sync" : "Not on iPod"}
									</span>
								</div>
							</li>
						);
					})}
					{shown.length === 0 && <li className="empty">No books here.</li>}
				</ul>
				{selected && <Detail book={selected} />}
			</div>
		</div>
	);
}
