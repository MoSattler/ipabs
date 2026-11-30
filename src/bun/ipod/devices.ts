import { existsSync, readdirSync, readFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { run } from "../tools";

export type MountedIpod = { mountpoint: string; name: string };

/** Where removable disks are mounted. */
function mountRoots(): string[] {
	if (process.platform === "darwin") return ["/Volumes"];
	const user = userInfo().username;
	return [`/media/${user}`, `/run/media/${user}`, "/media", "/mnt"];
}

/** iPods in disk mode: mounted volumes with an iPod_Control folder. */
export function findIpods(): MountedIpod[] {
	const found: MountedIpod[] = [];
	for (const root of mountRoots()) {
		let names: string[] = [];
		try {
			names = readdirSync(root);
		} catch {
			continue;
		}
		for (const name of names) {
			const mountpoint = join(root, name);
			if (existsSync(join(mountpoint, "iPod_Control")) && !found.some((ipod) => ipod.mountpoint === mountpoint)) {
				found.push({ mountpoint, name });
			}
		}
	}
	return found;
}

/** The filesystem a volume uses, such as "hfs" or "vfat", or null when unknown. */
export async function filesystemType(mountpoint: string): Promise<string | null> {
	try {
		if (process.platform === "linux") {
			for (const line of readFileSync("/proc/mounts", "utf8").split("\n")) {
				const [, point, type] = line.split(" ");
				if (point?.replaceAll("\\040", " ") === mountpoint) return type;
			}
			return null;
		}
		// macOS: "/dev/disk6s2 on /Volumes/iPod (hfs, local, journaled)"
		for (const line of (await run(["/sbin/mount"])).split("\n")) {
			const match = line.match(/ on (.+) \(([^,)]+)/);
			if (match && match[1] === mountpoint) return match[2];
		}
	} catch {
		// Unknown.
	}
	return null;
}

export async function eject(mountpoint: string) {
	if (process.platform === "darwin") {
		await run(["diskutil", "eject", mountpoint]);
		return;
	}
	try {
		await run(["gio", "mount", "-u", mountpoint]);
	} catch {
		await run(["umount", mountpoint]);
	}
}
