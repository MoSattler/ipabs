export function formatBytes(bytes: number): string {
	if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
	if (bytes >= 1e6) return `${Math.round(bytes / 1e6)} MB`;
	if (bytes >= 1e3) return `${Math.round(bytes / 1e3)} KB`;
	return `${bytes} B`;
}

/** "12 h 20 min", "38 min". */
export function formatLength(ms: number): string {
	const minutes = Math.round(ms / 60000);
	if (minutes < 60) return `${minutes} min`;
	return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** "6:12:40", "38:45". */
export function formatClock(ms: number): string {
	const total = Math.floor(ms / 1000);
	const h = Math.floor(total / 3600);
	const m = Math.floor((total % 3600) / 60);
	const s = total % 60;
	const pad = (n: number) => String(n).padStart(2, "0");
	return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

export function formatDate(ms: number): string {
	if (!ms) return "";
	return new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

export function formatDay(ms: number): string {
	if (!ms) return "never";
	return new Date(ms).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
}

export const plural = (count: number, one: string, many: string) => `${count.toLocaleString("en-GB")} ${count === 1 ? one : many}`;

/** A steady colour per title, for cover tiles without artwork. Dark enough for white text. */
const TILE_COLOURS = ["#2b3a55", "#2e4a57", "#5a2e2e", "#2f4b3e", "#4a3b5e", "#3d3d3d", "#24476b", "#6b4a12", "#5b3a29", "#3e4c7a"];

export function tileColour(text: string): string {
	let hash = 0;
	for (const char of text) hash = (hash * 31 + char.charCodeAt(0)) | 0;
	return TILE_COLOURS[Math.abs(hash) % TILE_COLOURS.length];
}

export function lastPart(path: string): string {
	return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}
