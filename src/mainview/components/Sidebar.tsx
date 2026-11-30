import { formatBytes, formatDay } from "../format";
import { go, type Page, useApp, useUi } from "../state/store";
import { Icon, type IconName } from "./Icon";

function Item({ page, icon, label, count }: { page: Page; icon: IconName; label: string; count?: string }) {
	const current = useUi((ui) => ui.page);
	return (
		<button type="button" className="side-item" aria-current={current === page ? "page" : undefined} onClick={() => go(page)}>
			<Icon name={icon} />
			<span>{label}</span>
			{count !== undefined && <span className="count">{count}</span>}
		</button>
	);
}

export function Sidebar() {
	const device = useApp((s) => s.device);
	const albums = useApp((s) => s.albums.length);
	const books = useApp((s) => s.books.length);
	const shows = useApp((s) => s.shows.length);
	const sync = useApp((s) => s.sync);
	const lastSync = useApp((s) => s.lastSync);
	const current = useUi((ui) => ui.page);
	const deviceCurrent = current === "device" || current === "review";

	return (
		<nav className="side" aria-label="Main">
			<div className="brand">
				<Icon name="logo" size={22} />
				ipabs
			</div>

			<div className="side-group">
				<p className="side-label">Device</p>
				<button
					type="button"
					className="side-item side-device"
					aria-current={deviceCurrent ? "page" : undefined}
					onClick={() => go("device")}
				>
					<Icon name="ipod" size={20} />
					<span style={{ minWidth: 0 }}>
						<span style={{ fontWeight: 600 }}>{device ? device.name : "No iPod"}</span>
						<span className="sub">
							{!device ? "Connect one in disk mode" : device.error ? "Can't be read" : `${formatBytes(device.freeBytes)} free`}
						</span>
					</span>
					<span className={`dot${device && !device.error ? "" : " off"}`} aria-hidden="true" />
				</button>
			</div>

			<div className="side-group">
				<p className="side-label">Library</p>
				<Item page="music" icon="music" label="Music" count={albums ? `${albums} albums` : undefined} />
				<Item page="audiobooks" icon="book" label="Audiobooks" count={books ? String(books) : undefined} />
				<Item page="podcasts" icon="podcast" label="Podcasts" count={shows ? `${shows} shows` : undefined} />
			</div>

			<div className="side-group">
				<p className="side-label">Sources</p>
				<Item page="sources" icon="sliders" label="Folders & feeds" />
			</div>

			<div className="side-foot">
				<strong>Activity</strong>
				<span>
					{sync && sync.phase !== "done" && sync.phase !== "failed"
						? `Syncing · ${sync.current ?? "working"}`
						: `Idle · last sync ${formatDay(lastSync ?? 0)}`}
				</span>
			</div>
		</nav>
	);
}
