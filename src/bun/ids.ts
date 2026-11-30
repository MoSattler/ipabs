/** A short, stable id for a piece of text, such as a file's path. */
export function shortHash(text: string): string {
	return new Bun.CryptoHasher("sha1").update(text).digest("hex").slice(0, 16);
}

/**
 * Text as compared: same Unicode form, case and spacing. macOS file names come
 * in decomposed form (NFD), so without this one file can look like two.
 */
export function normalize(text: string | null | undefined): string {
	return (text ?? "").normalize("NFC").trim().toLowerCase().replace(/\s+/g, " ");
}

/** A file's path in one Unicode form, for use as a key. */
export function pathKey(path: string): string {
	return path.normalize("NFC");
}

/** Sorts names the way people count: "2 Track" before "10 Track". */
export const naturalCompare = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" }).compare;
