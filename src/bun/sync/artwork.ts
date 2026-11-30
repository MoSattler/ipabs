import { copyFileSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { parseFile, selectCover } from "music-metadata";

const COVER_NAMES = ["cover", "folder", "front", "album", "artwork"];
const IMAGE_EXTENSIONS = [".jpg", ".jpeg", ".png"];

/**
 * Finds cover art for a set of files and saves it as `<name>.jpg|png` in the
 * art folder: the first file's embedded picture, else a cover image beside it.
 * Returns null when there's none.
 */
export async function findArtwork(files: string[], folder: string, artDir: string, name: string): Promise<string | null> {
	mkdirSync(artDir, { recursive: true });
	for (const ext of IMAGE_EXTENSIONS) {
		const cached = join(artDir, `${name}${ext}`);
		if (existsSync(cached)) return cached;
	}

	try {
		const meta = await parseFile(files[0], { skipCovers: false });
		const picture = selectCover(meta.common.picture);
		if (picture) {
			const out = join(artDir, `${name}${picture.format.includes("png") ? ".png" : ".jpg"}`);
			writeFileSync(out, picture.data);
			return out;
		}
	} catch {
		// Unreadable tags: fall back to an image in the folder.
	}

	try {
		const images = readdirSync(folder).filter((file) => IMAGE_EXTENSIONS.includes(extname(file).toLowerCase()));
		for (const wanted of COVER_NAMES) {
			const match = images.find((file) => file.toLowerCase().replace(/\.[^.]+$/, "") === wanted);
			if (match) {
				const out = join(artDir, `${name}${extname(match).toLowerCase() === ".png" ? ".png" : ".jpg"}`);
				copyFileSync(join(folder, match), out);
				return out;
			}
		}
	} catch {
		// No folder to look in.
	}
	return null;
}

/** Downloads a show's cover once. */
export async function showArtwork(url: string | null, artDir: string, name: string): Promise<string | null> {
	if (!url) return null;
	const out = join(artDir, `${name}.jpg`);
	if (existsSync(out)) return out;
	try {
		mkdirSync(artDir, { recursive: true });
		const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
		if (!response.ok) return null;
		// Read into memory first: Bun.write(path, response) can hang on a streamed body.
		await Bun.write(out, await response.arrayBuffer());
		return out;
	} catch {
		return null;
	}
}
