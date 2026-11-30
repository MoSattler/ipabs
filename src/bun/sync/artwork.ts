import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { parseFile, selectCover } from "music-metadata";
import { download } from "../download";
import { shortHash } from "../ids";
import { run } from "../tools";

const COVER_NAMES = ["cover", "folder", "front", "album", "artwork"];
const IMAGE_EXTENSIONS = [".jpg", ".jpeg", ".png"];
/** A thumbnail's side in pixels: twice the largest cover the app shows (88 points), for sharp screens. */
const THUMBNAIL_SIZE = 176;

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
		// Through a temp file: the list may ask for the cover while a sync is downloading it.
		await download(url, out);
		return out;
	} catch {
		return null;
	}
}

/**
 * A small square JPEG of a cover, for the app's lists. It's made with ffmpeg
 * once per cover file and kept in `dir`. Returns its path.
 */
export async function thumbnail(ffmpeg: string, art: string, dir: string): Promise<string> {
	// Named after the cover file and when it changed, so a new cover gets a new thumbnail.
	const out = join(dir, `${shortHash(`${art}|${statSync(art).mtimeMs}`)}.jpg`);
	if (existsSync(out)) return out;
	mkdirSync(dir, { recursive: true });
	// A temp file of its own, so two asks for one cover at once can't mix.
	const temp = join(dir, `${crypto.randomUUID()}.part`);
	const fill = `scale=${THUMBNAIL_SIZE}:${THUMBNAIL_SIZE}:force_original_aspect_ratio=increase,crop=${THUMBNAIL_SIZE}:${THUMBNAIL_SIZE}`;
	try {
		await run([ffmpeg, "-hide_banner", "-loglevel", "error", "-y", "-i", art, "-frames:v", "1", "-vf", fill, "-q:v", "3", "-f", "mjpeg", temp]);
		renameSync(temp, out);
	} finally {
		rmSync(temp, { force: true });
	}
	return out;
}
