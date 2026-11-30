import type { Kind, PlanAdd, SyncProgress } from "../../shared/model";
import { api } from "../api";
import { Icon } from "../components/Icon";
import { formatBytes, plural } from "../format";
import { go, useApp } from "../state/store";

const KIND_STYLE: Record<Kind, { icon: "music" | "book" | "podcast"; soft: string; ink: string }> = {
	music: { icon: "music", soft: "var(--music-soft)", ink: "var(--music)" },
	audiobook: { icon: "book", soft: "var(--book-soft)", ink: "var(--book-ink)" },
	podcast: { icon: "podcast", soft: "var(--podcast-soft)", ink: "var(--accent)" },
};

function KindIcon({ kind }: { kind: Kind }) {
	const style = KIND_STYLE[kind];
	return (
		<span
			aria-hidden="true"
			style={{ width: 30, height: 30, flex: "none", borderRadius: 8, background: style.soft, color: style.ink, display: "flex", alignItems: "center", justifyContent: "center" }}
		>
			<Icon name={style.icon} size={16} stroke={1.9} />
		</span>
	);
}

const TRANSFORM_PILL: Partial<Record<PlanAdd["transform"], string>> = { convert: "Convert", merge: "Merge" };

const PHASE_LABEL: Record<SyncProgress["phase"], string> = {
	downloading: "Downloading",
	converting: "Getting files ready",
	copying: "Copying to the iPod",
	writing: "Writing to the iPod",
	done: "Sync finished",
	failed: "Sync failed",
};

function Progress() {
	const sync = useApp((s) => s.sync)!;
	const running = sync.phase !== "done" && sync.phase !== "failed";
	const pct = sync.total ? Math.round((sync.done / sync.total) * 100) : 0;
	return (
		<section className={sync.phase === "failed" ? "callout" : "card"} aria-live="polite" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
			<h2 style={{ fontSize: 16 }}>{PHASE_LABEL[sync.phase]}</h2>
			{running && (
				<>
					<div className="progress" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Sync progress">
						<span style={{ width: `${pct}%` }} />
					</div>
					<p className="small muted" style={{ margin: 0 }}>
						{sync.phase === "writing"
							? "Keep the iPod connected until this finishes."
							: `${sync.current ? `${sync.current} · ` : ""}${sync.done} of ${sync.total}`}
					</p>
				</>
			)}
			{sync.message && <p style={{ margin: 0 }}>{sync.message}</p>}
			{sync.summary.length > 0 && (
				<ul style={{ margin: 0, paddingLeft: 18 }}>
					{sync.summary.map((line) => (
						<li key={line}>{line}</li>
					))}
				</ul>
			)}
			{sync.phase === "done" && (
				<div className="row" style={{ justifyContent: "space-between" }}>
					<span>Eject the iPod before you unplug it.</span>
					<button type="button" className="btn small" onClick={() => api.ejectDevice({})}>
						<Icon name="eject" stroke={2} /> Eject
					</button>
				</div>
			)}
		</section>
	);
}

export function ReviewView() {
	const plan = useApp((s) => s.plan);
	const device = useApp((s) => s.device);
	const sync = useApp((s) => s.sync);
	const running = !!sync && sync.phase !== "done" && sync.phase !== "failed";

	if (!device || !plan) {
		return (
			<div className="page">
				<div className="card empty">
					<Icon name="ipod" size={40} stroke={1.4} />
					<h2>No iPod to sync</h2>
					<p>Connect an iPod in disk mode to see what a sync would do.</p>
				</div>
			</div>
		);
	}

	const changes = plan.adds.length + plan.removes.length + plan.updates.length + plan.playlists.length;
	const blocked =
		device.writeBlocker ?? (plan.shortBy > 0 ? `What's picked doesn't fit on the iPod. Unpick at least ${formatBytes(plan.shortBy)} first.` : null);

	return (
		<div className="page">
			<header className="page-head" style={{ alignItems: "flex-end" }}>
				<div>
					<button type="button" className="btn link" style={{ minHeight: 32, paddingLeft: 0 }} onClick={() => go("device")}>
						<Icon name="back" size={14} stroke={2.2} /> {device.name}
					</button>
					<h1>Review sync</h1>
					<p>
						{changes ? plural(changes, "change", "changes") : "Nothing to change"} · {formatBytes(plan.addBytes)} to copy · {formatBytes(plan.removeBytes)} to free.
						Nothing happens until you press Sync.
					</p>
				</div>
				<button type="button" className="btn primary" disabled={!!blocked || running || changes === 0} onClick={() => api.runSync({})}>
					<Icon name="sync" stroke={2} /> {running ? "Syncing…" : "Sync now"}
				</button>
			</header>

			{sync && <Progress />}
			{blocked && (
				<div className="callout">
					<Icon name="alert" />
					<span>{blocked}</span>
				</div>
			)}

			<div className="split">
				<section className="card wide" aria-labelledby="add-title" style={{ padding: "16px 16px 10px" }}>
					<div className="card-head" style={{ padding: "0 4px", marginBottom: 8 }}>
						<h2 id="add-title">Copy to the iPod · {plan.adds.length}</h2>
						<span className="small muted">{formatBytes(plan.addBytes)}</span>
					</div>
					{plan.adds.length === 0 && <p className="muted small" style={{ padding: "0 4px" }}>Everything picked is already there.</p>}
					<ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
						{plan.adds.map((add) => (
							<li key={add.key} style={{ display: "flex", alignItems: "center", gap: 12, minHeight: 56, padding: "6px 4px", borderTop: "1px solid var(--line-soft)" }}>
								<KindIcon kind={add.kind} />
								<span style={{ flex: "1 1 auto", minWidth: 0, display: "flex", flexDirection: "column" }}>
									<span style={{ fontWeight: 600 }}>{add.title}</span>
									<span className="tiny muted" title={add.reason ?? undefined}>
										{add.detail}
									</span>
								</span>
								{TRANSFORM_PILL[add.transform] && <span className="pill convert">{TRANSFORM_PILL[add.transform]}</span>}
								<span className="small muted" style={{ flex: "none" }}>
									{formatBytes(add.sizeBytes)}
								</span>
							</li>
						))}
					</ul>
				</section>

				<div className="narrow" style={{ display: "flex", flexDirection: "column", gap: 18 }}>
					<section className="card" aria-labelledby="remove-title" style={{ padding: "16px 16px 10px" }}>
						<h2 id="remove-title" style={{ padding: "0 4px 8px" }}>
							Remove from the iPod · {plan.removes.length}
						</h2>
						{plan.removes.length === 0 ? (
							<p className="muted small" style={{ padding: "0 4px", margin: 0 }}>
								Nothing. Only what this app added, and you've since unpicked, is ever removed.
							</p>
						) : (
							<ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
								{plan.removes.map((remove) => (
									<li key={remove.dbid} style={{ display: "flex", alignItems: "center", gap: 12, minHeight: 52, padding: "6px 4px", borderTop: "1px solid var(--line-soft)" }}>
										<KindIcon kind={remove.kind} />
										<span style={{ flex: "1 1 auto", minWidth: 0, display: "flex", flexDirection: "column" }}>
											<span style={{ fontWeight: 600 }}>{remove.title}</span>
											<span className="tiny muted">{remove.detail}</span>
										</span>
										<span className="small muted">{formatBytes(remove.sizeBytes)}</span>
									</li>
								))}
							</ul>
						)}
					</section>

					{plan.playlists.length > 0 && (
						<section className="card" aria-labelledby="playlists-title" style={{ padding: "16px 16px 10px" }}>
							<h2 id="playlists-title" style={{ padding: "0 4px 8px" }}>
								Playlists · {plan.playlists.length}
							</h2>
							<ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
								{plan.playlists.map((playlist) => (
									<li key={playlist.name} style={{ padding: "8px 4px", borderTop: "1px solid var(--line-soft)" }}>
										<span style={{ fontWeight: 600 }}>{playlist.name}</span>
										<span className="tiny muted" style={{ display: "block" }}>
											{playlist.detail}
										</span>
									</li>
								))}
							</ul>
						</section>
					)}

					{plan.updates.length > 0 && (
						<section className="card" aria-labelledby="update-title" style={{ padding: "16px 16px 10px" }}>
							<h2 id="update-title" style={{ padding: "0 4px 8px" }}>
								Update on the iPod · {plan.updates.length}
							</h2>
							<ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
								{plan.updates.map((update) => (
									<li key={update.dbid} style={{ padding: "8px 4px", borderTop: "1px solid var(--line-soft)" }}>
										<span style={{ fontWeight: 600 }}>{update.title}</span>
										<span className="tiny muted" style={{ display: "block" }}>
											{update.detail}
										</span>
									</li>
								))}
							</ul>
						</section>
					)}

					{plan.skipped.length > 0 && (
						<section className="card" aria-labelledby="skip-title" style={{ padding: "14px 20px" }}>
							<h2 id="skip-title" className="muted" style={{ fontSize: 14, marginBottom: 6 }}>
								Left out
							</h2>
							<ul className="small muted" style={{ margin: 0, paddingLeft: 18, display: "flex", flexDirection: "column", gap: 2 }}>
								{plan.skipped.map((line) => (
									<li key={line}>{line}</li>
								))}
							</ul>
						</section>
					)}
				</div>
			</div>

			<div className="sync-bar">
				<p style={{ margin: 0 }}>
					{formatBytes(plan.addBytes)} to copy · {plan.adds.filter((a) => a.transform === "convert").length} to convert ·{" "}
					{plan.adds.filter((a) => a.transform === "merge").length} to merge · {plan.removes.length} to remove
				</p>
				<button type="button" className="btn" disabled={!!blocked || running || changes === 0} onClick={() => api.runSync({})}>
					{running ? "Syncing…" : "Sync now"}
				</button>
			</div>
		</div>
	);
}
