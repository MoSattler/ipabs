import { existsSync } from "node:fs";
import { join } from "node:path";

/** Apps started from Finder or a desktop launcher don't get the shell's PATH, so look in the usual places too. */
const SEARCH_DIRS = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/snap/bin"];

export function findProgram(name: string): string | null {
	const onPath = Bun.which(name);
	if (onPath) return onPath;
	for (const dir of SEARCH_DIRS) {
		const path = join(dir, name);
		if (existsSync(path)) return path;
	}
	return null;
}

/** Runs a program and returns its output. Throws with its error output when it fails. */
export async function run(cmd: string[], options: { cwd?: string } = {}): Promise<string> {
	const proc = Bun.spawn(cmd, { cwd: options.cwd, stdout: "pipe", stderr: "pipe" });
	const [stdout, stderr, code] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	if (code !== 0) {
		const last = stderr.trim().split("\n").slice(-3).join(" ");
		throw new Error(`${cmd[0].split("/").pop()} failed: ${last || `exit code ${code}`}`);
	}
	return stdout;
}
