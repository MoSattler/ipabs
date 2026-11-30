/** A server address as typed, cleaned up: "music.example.com/" → "https://music.example.com". */
export function serverAddress(url: string): string {
	let address = url.trim().replace(/\/+$/, "");
	if (!/^https?:\/\//i.test(address)) address = `https://${address}`;
	try {
		return new URL(address).toString().replace(/\/+$/, "");
	} catch {
		throw new Error("That server address doesn't look right.");
	}
}
