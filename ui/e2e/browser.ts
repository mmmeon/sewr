// What the browser e2e checks against the dev container share (outside.ts,
// unconfirmed.ts): their log and checks, Ctrl-C handling, a shell on the
// router (ROUTER_SH), the agent-browser session (opened, driven, closed),
// waiting for the page, clicking only the buttons a check names, the
// screenshots (SEWR_SHOTS) and the accessibility scan (web/dev/axe-check.js,
// when the container has /www/axe/axe.min.js), and the summary line.

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Ctrl-C (or a TERM) seen: the step under way finishes, then the check stops
export class Interrupted extends Error {}

export interface BrowserCheckOptions {
	name: string;           // the check's, as its messages start (e2e:outside)
	sh: string;             // ROUTER_SH
	shots?: string;         // SEWR_SHOTS
	onTimeoutMs: number;    // a router command's
	clickable: string[];    // the only buttons clickButton presses
	leftOver: string;       // what to check on the router after quitting without cleaning up
}

export function browserCheck(o: BrowserCheckOptions) {
	const session = `sewr-${o.name.replace(':', '-')}-${process.pid}`;
	const failures: string[] = [];
	const log = (s: string) => console.log(s);
	const ok = (s: string) => log(`  ok   ${s}`);
	const fail = (s: string) => {
		failures.push(s);
		log(`  FAIL ${s}`);
	};
	const check = (cond: unknown, s: string) => (cond ? ok(s) : fail(s));
	const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
	// a second Ctrl-C quits at once
	let interrupted = 0;
	const stopIfInterrupted = () => {
		if (interrupted) throw new Interrupted('interrupted');
	};
	// a pause in the steps: stops there if interrupted
	const nap = async (ms: number) => {
		await sleep(ms);
		stopIfInterrupted();
	};

	function on(cmd: string): string {
		const [c, ...pre] = o.sh.split(' ').filter(Boolean);
		return execFileSync(c, [...pre, cmd], { encoding: 'utf8', timeout: o.onTimeoutMs }).trim();
	}

	let opened = false;
	function ab(a: string[], input?: string): any {
		let out: string;
		try {
			out = execFileSync('setsid', ['--wait', 'agent-browser', '--session', session, '--json', ...a],
				{ encoding: 'utf8', timeout: 60_000, input, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
		} catch (e: any) {
			out = String(e.stdout ?? '');
			if (!out) throw new Error(`agent-browser ${a[0]}: ${String(e.stderr || e.message).trim()}`);
		}
		const r = JSON.parse(out);
		const failed = Array.isArray(r) ? r.find((x: any) => !x.success) : !r.success && r;
		if (failed) throw new Error(`agent-browser ${a[0]}: ${failed.error}`);
		return Array.isArray(r) ? r.map((x: any) => x.data) : r.data;
	}
	// the browser session, closed at the end (closeBrowser)
	function open(url: string) {
		opened = true;
		ab(['open', url]);
	}
	function closeBrowser() {
		if (!opened) return;
		opened = false;
		try {
			execFileSync('setsid', ['--wait', 'agent-browser', '--session', session, 'close'], { timeout: 30_000, stdio: 'ignore' });
		} catch {
			console.error(`${o.name}: couldn't close the browser session ${session}: agent-browser --session ${session} close`);
		}
	}
	for (const sig of ['SIGINT', 'SIGTERM'] as const) {
		process.on(sig, () => {
			if (++interrupted > 1) {
				console.error(`${o.name}: quitting without cleaning up: ${o.leftOver}`);
				closeBrowser();
				process.exit(130);
			}
			console.error(`${o.name}: ${sig}: stopping, then cleaning up (${sig} again to quit at once)`);
		});
	}
	const js = (expr: string): any => ab(['eval', `(() => { ${expr} })()`]).result;
	// (a key now and then: the page polls only while the user is there)
	const nudge = () => js('dispatchEvent(new KeyboardEvent("keydown")); return 1;');
	const bar = (): string => js(`return document.querySelector('section.changes')?.textContent ?? '(no bar)'`);
	const said = (): string => js(`return [...document.querySelectorAll('p.sr-only[role=status]')].map(p => p.textContent).filter(Boolean).join(' | ')`);

	async function waitFor<T>(what: string, expr: string, timeoutMs = 20_000, poll = 400): Promise<T> {
		const end = Date.now() + timeoutMs;
		for (;;) {
			stopIfInterrupted();
			const v = js(expr);
			if (v) return v as T;
			if (Date.now() > end) throw new Error(`timed out waiting for ${what}: ${bar()}`);
			nudge();
			await sleep(poll);
		}
	}

	const clickable = new Set(o.clickable);
	function clickButton(label: string, scope = 'body') {
		if (!clickable.has(label)) throw new Error(`refusing to click "${label}"`);
		const found = js(`
			const b = [...document.querySelectorAll(${JSON.stringify(`${scope} button`)})]
				.filter(b => b.textContent.trim() === ${JSON.stringify(label)} && !b.disabled && b.getClientRects().length);
			if (b.length !== 1) return b.length;
			b[0].click();
			return 'clicked';`);
		if (found !== 'clicked') throw new Error(`expected one enabled "${label}" button in ${scope}, found ${found}`);
	}
	const fill = (selector: string, value: string) => ab(['batch', '--bail'], JSON.stringify([['fill', selector, value]]));
	let shot = 0;
	function screenshot(name: string) {
		if (!o.shots) return;
		const path = join(o.shots, `${String(++shot).padStart(2, '0')}-${name}.png`);
		ab(['screenshot', path]);
		ok(`screenshot ${path}`);
	}
	// scans not run (no axe file in the container): said in the summary
	let axeSkipped = 0;
	function axe(when: string) {
		if (on(`[ -f /www/axe/axe.min.js ] && echo yes || echo no`) !== 'yes') {
			axeSkipped++;
			return log(`  axe: not run (${when}): no /www/axe/axe.min.js`);
		}
		const code = readFileSync(new URL('../web/dev/axe-check.js', import.meta.url), 'utf8');
		const r = ab(['eval', code]).result;
		const v = (typeof r === 'string' ? JSON.parse(r) : r) as { id: string; impact: string; nodes: number }[] | unknown;
		if (Array.isArray(v)) check(!v.length, `axe (${when}): ${v.length ? JSON.stringify(v) : 'no violations'}`);
		else log(`  axe (${when}): ${JSON.stringify(v)}`);
	}

	// the summary line, then the exit (130 interrupted, 1 a failure)
	function finish(): never {
		const skipped = axeSkipped ? ` (the accessibility scan not run: no /www/axe/axe.min.js in the container)` : '';
		log(interrupted ? `\ninterrupted${failures.length ? `, ${failures.length} failed` : ''}`
			: failures.length ? `\n${failures.length} failed${skipped}` : `\nall passed${skipped}`);
		process.exit(interrupted ? 130 : failures.length ? 1 : 0);
	}

	return {
		failures, log, ok, fail, check, sleep, nap, stopIfInterrupted, interrupted: () => interrupted > 0,
		on, ab, open, closeBrowser, opened: () => opened, js, nudge, bar, said, waitFor, clickButton, fill, screenshot, axe, finish,
	};
}
