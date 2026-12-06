// Whether a script that talks to a router (smoke.ts, record.ts) may go
// ahead without --i-know: only against the dev container, told first by
// the URL (localhost: anything else is refused before a single request)
// and then by the router itself. The dev container (dev.sh at the top of
// the repository) writes `sewr-dev-container` to /tmp/sysinfo/board_name
// on every start: what `system board` answers as board_name, and what no
// router has. Whenever it signs in it prints the router's name
// and model, so a run says what it ran against.
import { execFileSync } from 'node:child_process';
import type { Ubus } from '../core/src/client.ts';

export const DEV_BOARD = 'sewr-dev-container';

export interface Board {
	hostname?: string;
	model?: string;
	board_name?: string;
	system?: string;
	release?: { description?: string };
}

export const isLocal = (url: string) => ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname);

// refuse: why it must not go ahead (without --i-know, iKnow). ubus: the
// session signIn made, if it signed in (the caller signs out).
export async function devGate(url: string, iKnow: boolean, signIn: () => Promise<Ubus>, say: (line: string) => void = console.log):
	Promise<{ refuse?: string; ubus?: Ubus; board?: Board }> {
	if (!isLocal(url) && !iKnow) return { refuse: `${url} isn't localhost` };
	const ubus = await signIn();
	const board = await ubus.call<Board>('system', 'board');
	say(`router: ${board.hostname ?? '?'} · ${board.model ?? board.system ?? '?'} (board ${board.board_name ?? '?'}; ${board.release?.description ?? '?'})`);
	if (!iKnow && board.board_name !== DEV_BOARD)
		return { refuse: `this isn't the dev container (its board_name isn't ${DEV_BOARD}; see e2e/gate.ts)`, ubus, board };
	return { ubus, board };
}

// fn, and again after each of the waits (ms) while it fails
export async function retrying<T>(fn: () => Promise<T>, waits: number[], sleep = (ms: number) => new Promise(r => setTimeout(r, ms))): Promise<T> {
	for (let i = 0; ; i++) {
		try {
			return await fn();
		} catch (e) {
			if (i >= waits.length) throw e;
			await sleep(waits[i]);
		}
	}
}

// The shell command on the router (ROUTER_SH) for the scripts that need
// one: the dev container's by default, but only when SEWR_URL is left at
// its default too, so another URL never pairs with the default container.
export function routerShell(): string[] {
	const sh = process.env.ROUTER_SH;
	if (sh) return sh.split(' ');
	if (process.env.SEWR_URL) {
		console.error('SEWR_URL is set but ROUTER_SH isn\'t: set ROUTER_SH to a shell command on that router too, e.g. podman exec -i NAME sh -c');
		process.exit(2);
	}
	return ['podman', 'exec', '-i', 'sewr-dev', 'sh', '-c'];
}

// Whether the shell ROUTER_SH reaches is the dev container (its
// board_name file) and, given the router's host name as the URL's router
// answered it, the same router: what a script that writes through the
// shell must not go ahead without (unless --i-know). Undefined: it is.
export function shellGate(sh: string[], hostname?: string): string | undefined {
	const run = (cmd: string) => {
		try {
			return execFileSync(sh[0], [...sh.slice(1), cmd], { encoding: 'utf8', timeout: 20_000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
		} catch (e: any) {
			return `(failed: ${String(e.stderr || e.message).trim()})`;
		}
	};
	const board = run('cat /tmp/sysinfo/board_name');
	if (board !== DEV_BOARD) return `ROUTER_SH (${sh.join(' ')}) isn't the dev container: its board_name is ${JSON.stringify(board)}, not ${DEV_BOARD}`;
	if (hostname !== undefined) {
		const name = run('cat /proc/sys/kernel/hostname');
		if (name !== hostname) return `ROUTER_SH (${sh.join(' ')}) reaches ${JSON.stringify(name)}, not the router at the URL (${JSON.stringify(hostname)})`;
	}
	return undefined;
}
