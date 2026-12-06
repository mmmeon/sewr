// The terminal the TUI e2e scripts (tui.ts, tui-forms.ts) run the built
// sewr in: a tmux pane on a tmux server of its own (its own socket, no
// config read), typed into with send-keys and read back as text.
//
// The pane runs `stty -g` before and after sewr, writes how sewr exited,
// and stays open after it ends, to be read: exited() is sewr's status,
// modes() the terminal's modes before and after.

import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

export const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

export interface PaneOptions {
	bin: string;      // tui/dist/sewr.mjs
	base?: string;    // the router (none: sewr --demo, in args)
	user: string;
	tmp: string;      // a directory of its own, for the modes and the status
	slow?: number;    // ms after each key (to watch)
	stop?: () => void; // called while waiting: throws to stop (interrupted)
	args?: string[];  // sewr's options besides (--ascii)
}

export class Pane {
	readonly socket = `sewr-tui-${process.pid}`;
	private readonly before: string;
	private readonly after: string;
	private readonly status: string;

	private readonly o: PaneOptions;

	constructor(o: PaneOptions) {
		this.o = o;
		this.before = join(o.tmp, 'before');
		this.after = join(o.tmp, 'after');
		this.status = join(o.tmp, 'status');
	}

	tmux(a: string[], input?: string) {
		return execFileSync('tmux', ['-L', this.socket, '-f', '/dev/null', ...a],
			{ encoding: 'utf8', input, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
	}

	kill() {
		try {
			this.tmux(['kill-server']);
		} catch {}
	}

	// sewr in a new pane of cols × rows (-i 3600: one load per page, no polling)
	start(cols: number, rows: number) {
		this.kill();
		rmSync(this.o.tmp, { recursive: true, force: true });
		mkdirSync(this.o.tmp, { recursive: true });
		const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
		const cmd = `stty -g > ${q(this.before)}; node ${q(this.o.bin)} -i 3600 ${(this.o.args ?? []).map(q).join(' ')} -u ${q(this.o.user)}${this.o.base ? ` ${q(this.o.base)}` : ''}; echo $? > ${q(this.status)}; stty -g > ${q(this.after)}; exec sleep 3600`;
		this.tmux(['new-session', '-d', '-s', 'tui', '-x', String(cols), '-y', String(rows), 'sh', '-c', cmd]);
		this.tmux(['set', '-g', 'status', 'off']);
	}

	resize(cols: number, rows: number) {
		this.tmux(['resize-window', '-t', 'tui', '-x', String(cols), '-y', String(rows)]);
	}

	capture(escapes = false) {
		return this.tmux(['capture-pane', '-p', '-t', 'tui', ...(escapes ? ['-e'] : [])]);
	}

	// keys by tmux's names (Enter, Down, C-u) or single characters, one at a time
	async keys(...k: string[]) {
		for (const key of k) {
			this.tmux(['send-keys', '-t', 'tui', key]);
			if (this.o.slow) await sleep(this.o.slow);
		}
	}

	// text as typed (one write: Ink takes it as one input)
	async type(text: string) {
		this.tmux(['send-keys', '-t', 'tui', '-l', text]);
		if (this.o.slow) await sleep(this.o.slow);
	}

	// a secret, pasted (never on a command line)
	paste(text: string) {
		this.tmux(['load-buffer', '-b', 'pw', '-'], text);
		this.tmux(['paste-buffer', '-d', '-p', '-b', 'pw', '-t', 'tui']);
	}

	// until f gives something (polled), or fails with the screen
	async until<T>(what: string, f: () => T | undefined, ms = 15_000): Promise<T> {
		const end = Date.now() + ms;
		for (;;) {
			this.o.stop?.();
			const v = f();
			if (v !== undefined) return v;
			if (Date.now() > end) throw new Error(`timed out waiting for ${what}; the screen:\n${this.capture()}`);
			await sleep(150);
		}
	}

	// until the screen matches re: the screen
	waitFor(what: string, re: RegExp, ms?: number) {
		return this.until(what, () => {
			const s = this.capture();
			return re.test(s) ? s : undefined;
		}, ms);
	}

	// the screen once it has stayed the same for a moment, with no "Loading"
	async still(what: string, ms?: number) {
		let last = '', same = 0;
		return this.until(`${what} to settle`, () => {
			const s = this.capture();
			same = s === last ? same + 1 : 0;
			last = s;
			return same >= 3 && !/Loading/.test(s) ? s : undefined;
		}, ms);
	}

	// the page shown: its group (bold) and the tab in reverse video
	current(): { group: string; page: string } | undefined {
		const rows = this.capture(true).split('\n');
		for (let i = 1; i < rows.length; i++) {
			const tab = /\x1b\[0?;?7m\s*\d*\s*([^\x1b]+?)\s*\x1b/.exec(rows[i]);
			if (!tab) continue;
			const group = /\x1b\[(?:0;)?1m(?:\x1b\[[0-9;]*m)*([^\x1b]+?)\s*\x1b/.exec(rows[i - 1]);
			// not drawn yet: the rows are there, their words not
			if (!group?.[1].trim() || !tab[1].trim()) return undefined;
			return { group: group[1].trim(), page: tab[1].trim() };
		}
		return undefined;
	}

	// sewr's exit status, once it has exited
	exited(ms?: number) {
		return this.until('sewr to exit', () => {
			try {
				return readFileSync(this.status, 'utf8').trim() || undefined;
			} catch {
				return undefined;
			}
		}, ms);
	}

	// the terminal's modes before sewr and after it (once written)
	async modes(): Promise<{ before: string; after: string }> {
		const after = await this.until('the modes after', () => {
			try {
				return readFileSync(this.after, 'utf8').trim() || undefined;
			} catch {
				return undefined;
			}
		});
		return { before: readFileSync(this.before, 'utf8').trim(), after };
	}
}
