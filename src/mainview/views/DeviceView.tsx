import type { Device, SyncPlan } from "../../shared/model";
import { api } from "../api";
import { Icon } from "../components/Icon";
import { formatBytes, formatDay, plural } from "../format";
import { go, useApp } from "../state/store";

function NoDevice() {
	const others = useApp((s) => s.otherDevices);
	return (
		<div className="card empty">
			<Icon name="ipod" size={40} stroke={1.4} />
			<h2>Connect an iPod</h2>
			<p>
				Plug in a classic iPod with disk use turned on. In Finder, select the iPod and tick
				<br />
				“Enable disk use”. It shows up here a moment after it mounts.
			</p>
			{others.length > 0 && <p className="small">Also connected: {others.map((other) => other.name).join(", ")}</p>}
		</div>
	);
}

function Storage({ device }: { device: Device }) {
	const used = device.totalBytes - device.freeBytes;
	const parts = [
		{ key: "music", label: "Music", colour: "var(--music)", bytes: device.usage.music, count: plural(device.counts.music, "track", "tracks") },
		{ key: "audiobook", label: "Audiobooks", colour: "var(--book)", bytes: device.usage.audiobook, count: plural(device.counts.audiobook, "book", "books") },
		{ key: "podcast", label: "Podcasts", colour: "var(--podcast)", bytes: device.usage.podcast, count: plural(device.counts.podcast, "episode", "episodes") },
		{ key: "other", label: "Other", colour: "var(--system)", bytes: device.usage.other, count: "" },
	];
	const pct = (bytes: number) => `${device.totalBytes ? (bytes / device.totalBytes) * 100 : 0}%`;
	return (
		<section className="card" aria-labelledby="storage-title">
			<div className="card-head" style={{ marginBottom: 0 }}>
				<h2 id="storage-title">Storage</h2>
				<p className="muted" style={{ margin: 0 }}>
					<strong style={{ color: "var(--ink)", fontFamily: "var(--display)" }}>{formatBytes(used)}</strong> used of{" "}
					{formatBytes(device.totalBytes)}
				</p>
			</div>
			<div
				className="bar"
				role="img"
				aria-label={`${parts.map((p) => `${p.label} ${formatBytes(p.bytes)}`).join(", ")}. ${formatBytes(device.freeBytes)} free.`}
			>
				{parts.map((p) => (
					<span key={p.key} style={{ width: pct(p.bytes), background: p.colour }} />
				))}
			</div>
			<ul className="legend">
				{parts.map((p) => (
					<li key={p.key}>
						<span className="swatch" style={{ background: p.colour }} aria-hidden="true" />
						<span>
							<strong>{p.label}</strong> {formatBytes(p.bytes)}
							{p.count && ` · ${p.count}`}
						</span>
					</li>
				))}
				<li>
					<span className="swatch" style={{ background: "#ecEAe5", border: "1px solid var(--line-2)" }} aria-hidden="true" />
					<span>
						<strong>Free</strong> {formatBytes(device.freeBytes)}
					</span>
				</li>
			</ul>
		</section>
	);
}

function KindCard({
	kind,
	title,
	count,
	unit,
	plan,
	page,
}: {
	kind: "music" | "audiobook" | "podcast";
	title: string;
	count: number;
	unit: string;
	plan: SyncPlan | null;
	page: "music" | "audiobooks" | "podcasts";
}) {
	const adds = plan?.adds.filter((a) => a.kind === kind) ?? [];
	const removes = plan?.removes.filter((r) => r.kind === kind) ?? [];
	const icon = kind === "music" ? "music" : kind === "audiobook" ? "book" : "podcast";
	const soft = kind === "music" ? "var(--music-soft)" : kind === "audiobook" ? "var(--book-soft)" : "var(--podcast-soft)";
	const ink = kind === "music" ? "var(--music)" : kind === "audiobook" ? "var(--book-ink)" : "var(--accent)";
	return (
		<section className="card" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
			<div style={{ display: "flex", alignItems: "center", gap: 10 }}>
				<span
					aria-hidden="true"
					style={{ width: 34, height: 34, borderRadius: 9, background: soft, color: ink, display: "flex", alignItems: "center", justifyContent: "center" }}
				>
					<Icon name={icon} />
				</span>
				<h2 style={{ fontSize: 16 }}>{title}</h2>
			</div>
			<p className="big-number">
				{count.toLocaleString("en-GB")} <span>{unit} on the iPod</span>
			</p>
			<div>
				<p className="label">Next sync</p>
				{adds.length === 0 && removes.length === 0 ? (
					<p className="muted" style={{ margin: 0 }}>
						Up to date
					</p>
				) : (
					<ul style={{ margin: 0, paddingLeft: 18, display: "flex", flexDirection: "column", gap: 4 }}>
						{adds.length > 0 && <li>Add {plural(adds.length, kind === "music" ? "album" : kind === "audiobook" ? "book" : "episode", kind === "music" ? "albums" : kind === "audiobook" ? "books" : "episodes")}</li>}
						{removes.length > 0 && <li>Remove {plural(removes.length, kind === "podcast" ? "episode" : "track", kind === "podcast" ? "episodes" : "tracks")}</li>}
					</ul>
				)}
			</div>
			<div style={{ marginTop: "auto" }}>
				<button type="button" className="btn small" onClick={() => go(page)}>
					Choose {title.toLowerCase()}
				</button>
			</div>
		</section>
	);
}

function Health({ device }: { device: Device }) {
	return (
		<section className="card" aria-labelledby="health-title">
			<h2 id="health-title" style={{ marginBottom: 12 }}>
				Device
			</h2>
			<ul className="health" style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 10 }}>
				<li>
					<span style={{ color: "var(--ok)" }}>
						<Icon name="check" stroke={2.2} />
					</span>
					<span>
						{device.modelName ? `iPod ${device.modelName}` : "Unknown model"}
						{device.generation ? ` · ${device.generation}` : ""}
						{device.modelNumber ? ` · ${device.modelNumber}` : ""}
					</span>
				</li>
				<li>
					<span style={{ color: "var(--ok)" }}>
						<Icon name="check" stroke={2.2} />
					</span>
					<span>Disk mode is on, and the iPod's music database reads fine</span>
				</li>
				{device.writeBlocker ? (
					<li className="callout">
						<Icon name="alert" />
						<span>{device.writeBlocker}</span>
					</li>
				) : device.macFormatted ? (
					<li className="callout info">
						<Icon name="alert" />
						<span>
							<strong>Mac-formatted.</strong> Linux can read this iPod but not change it unless its journaling is turned off.
						</span>
					</li>
				) : null}
			</ul>
		</section>
	);
}

export function DeviceView() {
	const device = useApp((s) => s.device);
	const plan = useApp((s) => s.plan);
	const lastSync = useApp((s) => s.lastSync);
	if (!device) {
		return (
			<div className="page">
				<NoDevice />
			</div>
		);
	}
	if (device.error) {
		return (
			<div className="page">
				<div className="page-head">
					<div>
						<h1>{device.name}</h1>
						<p>{device.mountpoint}</p>
					</div>
					<button type="button" className="btn" onClick={() => api.refreshDevice({})}>
						<Icon name="refresh" /> Try again
					</button>
				</div>
				<div className="callout">
					<Icon name="alert" />
					<span>{device.error}</span>
				</div>
			</div>
		);
	}

	const changes = plan ? plan.adds.length + plan.removes.length + plan.updates.length + plan.playlists.length : 0;
	return (
		<div className="page">
			<header className="page-head">
				<div style={{ display: "flex", alignItems: "center", gap: 16 }}>
					<div
						style={{ width: 56, height: 56, borderRadius: 14, background: "var(--surface)", border: "1px solid var(--line)", display: "flex", alignItems: "center", justifyContent: "center" }}
					>
						<Icon name="ipod" size={30} stroke={1.5} />
					</div>
					<div>
						<h1>{device.name}</h1>
						<p>
							{device.modelName ? `iPod ${device.modelName}` : "iPod"} · {formatBytes(device.totalBytes)}
							{device.macFormatted ? " · Mac-formatted" : ""} · Last synced {formatDay(lastSync ?? 0)}
						</p>
					</div>
				</div>
				<div className="row">
					<button type="button" className="btn" onClick={() => api.ejectDevice({})}>
						<Icon name="eject" stroke={2} /> Eject
					</button>
					<button type="button" className="btn primary" onClick={() => go("review")} disabled={!plan}>
						<Icon name="sync" stroke={2} /> Review sync{changes ? ` · ${plural(changes, "change", "changes")}` : ""}
					</button>
				</div>
			</header>

			<Storage device={device} />

			<div className="grid">
				<KindCard kind="music" title="Music" count={device.counts.music} unit="tracks" plan={plan} page="music" />
				<KindCard kind="audiobook" title="Audiobooks" count={device.counts.audiobook} unit="books" plan={plan} page="audiobooks" />
				<KindCard kind="podcast" title="Podcasts" count={device.counts.podcast} unit="episodes" plan={plan} page="podcasts" />
			</div>

			<Health device={device} />
		</div>
	);
}
