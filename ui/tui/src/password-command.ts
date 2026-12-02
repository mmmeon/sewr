// --password-command: the password is the first line of what a command
// prints (as `pass show` puts it). Run by the shell before the app draws,
// with the terminal's input and errors, so it can ask for its own passphrase.
import { spawnSync } from 'node:child_process';

export function passwordFrom(command: string): string {
	const r = spawnSync(command, { shell: true, stdio: ['inherit', 'pipe', 'inherit'], encoding: 'utf8' });
	if (r.error) throw new Error(`the password command didn't run: ${r.error.message}`);
	if (r.status !== 0) throw new Error(`the password command failed (${r.signal ?? `exit ${r.status}`})`);
	return r.stdout.split(/\r?\n/, 1)[0];
}
