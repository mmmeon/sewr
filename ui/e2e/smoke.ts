// End-to-end smoke test of the web UI against a running router or dev
// container, in a real browser driven by the agent-browser CLI:
//
//   pnpm e2e [--i-know]
//
//   SEWR_URL        the router, default http://127.0.0.1:8188
//   SEWR_USER       login, default root (it needs write access to the
//                     system config and to apply)
//   SEWR_PASSWORD   its password, default empty (the dev container's);
//                     handed to the browser on stdin, never on a command line
//   ROUTER_SH         optional, runs a shell command on the router (e.g.
//                     'podman exec -i sewr-dev sh -c'): the round-trip is
//                     then also checked with `uci get` there
//   AGENT_BROWSER_HEADED=1  show the browser
//
// Before anything else it signs in and reads `system board`: without
// --i-know it goes on only against the dev container (localhost, and the
// board_name gate.ts describes). It prints the router's name and model.
//
// Then it signs in in the browser; opens every page the navigation lists
// and checks each one renders (its heading, no part still laid out for
// its reply nor this session's copy from earlier, both aria-busy, no error
// card, no console error, no uncaught exception); reloads one and checks
// index.html's frame (the menu as kept, the page marked) was taken over
// by the app as it was (as the sign-in page's was at the start);
// changes the host name on
// System, saves, applies (the page confirms it), checks it with uci, puts
// it back the same way and checks again; signs out and checks the session
// is gone.
//
// Each apply of the system config reloads the system service, the LEDs and
// logging, and through ucitrack dnsmasq (and collectd, if luci_statistics
// is installed): on a router in use, DNS and DHCP pause for a moment, twice.
//
// It clicks only Sign in, Save, Apply, OK and Sign out: each click checks
// the button's text and clicks it in one step in the page, and refuses any
// other button, so it never reaches firmware, backup, restore, reset,
// reboot, kill or package actions. It changes only the host name. At the
// end, passed, failed or interrupted, it closes its browser session and
// then, if the router's host name isn't the one it started with, waits for
// any apply still pending to end and puts the name back through the
// plugin (apply, then confirm). Ctrl-C (or SIGTERM) stops the test and
// does that clean-up; a second one quits at once, without it.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type SettleResult, Ubus, UbusError, Uci } from '../core/src/client.ts';
import { conntrackRows, dmesgRows } from '../core/src/built-in-defs.ts';
import { pluginCallError, sourceErrorText, unavailableText } from '../core/src/views/plugin-page.ts';
import { Unavailable } from '../core/src/plugin-page.ts';
import { devGate, retrying } from './gate.ts';

const args = process.argv.slice(2);
const base = (process.env.SEWR_URL ?? 'http://127.0.0.1:8188').replace(/\/+$/, '');
const user = process.env.SEWR_USER ?? 'root';
const password = process.env.SEWR_PASSWORD ?? '';

const session = `sewr-e2e-${process.pid}`;
const failures: string[] = [];
const log = (s: string) => console.log(s);
const fail = (s: string) => {
	failures.push(s);
	console.log(`  FAIL ${s}`);
};
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

// --- stopping: the first signal stops the test where it is (the clean-up
// still runs), a second quits at once

class Interrupted extends Error {}
let interrupted = 0;
const stopIfInterrupted = () => {
	if (interrupted) throw new Interrupted('interrupted');
};

// --- the browser

let opened = false;
// agent-browser runs in a session of its own (setsid): a Ctrl-C at the
// terminal reaches only this script, which stops between steps, instead
// of killing the command under way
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

function closeBrowser() {
	if (!opened) return;
	opened = false;
	try {
		execFileSync('setsid', ['--wait', 'agent-browser', '--session', session, 'close'], { timeout: 30_000, stdio: 'ignore' });
	} catch {
		console.error(`e2e: couldn't close the browser session ${session}: agent-browser --session ${session} close`);
	}
}
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
	process.on(sig, () => {
		if (++interrupted > 1) {
			console.error('e2e: quitting without cleaning up: check the host name');
			closeBrowser();
			process.exit(130);
		}
		console.error(`e2e: ${sig}: stopping, then cleaning up (${sig} again to quit at once)`);
	});
}

// a JS expression's value in the page
const js = (expr: string): any => ab(['eval', `(() => { ${expr} })()`]).result;

async function waitFor<T>(what: string, expr: string, timeoutMs = 20_000): Promise<T> {
	const end = Date.now() + timeoutMs;
	for (;;) {
		stopIfInterrupted();
		const v = js(expr);
		if (v) return v as T;
		if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
		await sleep(300);
	}
}

// The only buttons this test clicks: anything else (Reboot, Restore,
// Flash, Kill, Install…) is refused here, whatever the page shows. The
// button is found by its text and clicked in the same step in the page, so
// nothing can take its place in between.
const CLICKABLE = new Set(['Sign in', 'Save', 'Apply', 'OK', 'Sign out']);
function clickButton(label: string, scope = 'body') {
	if (!CLICKABLE.has(label)) throw new Error(`refusing to click "${label}"`);
	stopIfInterrupted();
	const found = js(`
		const b = [...document.querySelectorAll(${JSON.stringify(`${scope} button`)})]
			.filter(b => b.textContent.trim() === ${JSON.stringify(label)} && !b.disabled && b.getClientRects().length);
		if (b.length !== 1) return b.length;
		b[0].click();
		return 'clicked';`);
	if (found !== 'clicked') throw new Error(`expected one enabled "${label}" button in ${scope}, found ${found}`);
}

// the input a label names (label for=…), as `i`
const FIELD = (label: string) => `
	const l = [...document.querySelectorAll('label')].find(l => l.firstChild?.textContent?.trim() === ${JSON.stringify(label)});
	const i = l ? document.getElementById(l.htmlFor) : null;`;
const fieldValue = (label: string): string | null => js(`${FIELD(label)} return i ? i.value : null;`);
// fills by real typing (so the page sees input events), on stdin
function fill(selector: string, value: string) {
	ab(['batch', '--bail'], JSON.stringify([['fill', selector, value]]));
}
function fillField(label: string, value: string) {
	stopIfInterrupted();
	const found = js(`${FIELD(label)}
		if (!i) return false;
		document.querySelectorAll('[data-e2e]').forEach(e => e.removeAttribute('data-e2e'));
		i.setAttribute('data-e2e', 'field');
		return true;`);
	if (!found) throw new Error(`no field "${label}"`);
	fill('[data-e2e="field"]', value);
}
// the form shows what's saved: nothing to save, the field as given
const SAVED = (label: string, value: string) => `${FIELD(label)}
	const save = document.querySelector('form.settings button[type=submit]');
	return i?.value === ${JSON.stringify(value)} && save?.disabled === true;`;

// what's wrong on the page as shown: error cards and alerts
const PAGE_ERRORS = `
	return [...document.querySelectorAll('p.error[role=alert], section.card[role=alert], .changes p.error')]
		.map(e => e.textContent.trim()).filter(Boolean);`;

function consoleErrors(): string[] {
	const c = ab(['console']).messages ?? [];
	const e = ab(['errors']).errors ?? [];
	return [
		...c.filter((m: any) => m.type === 'error').map((m: any) => `console: ${m.text}`),
		...e.map((x: any) => `exception: ${x.message ?? x.text ?? JSON.stringify(x)}`),
	];
}
const clearConsole = () => {
	ab(['console', '--clear']);
	ab(['errors', '--clear']);
};

// --- the router, directly (to check and, if need be, put back)

async function signedIn() {
	const ubus = new Ubus({ url: `${base}/ubus` });
	await ubus.login(user, password);
	return ubus;
}
// What a page of sewr's own says if the router's sewr-monitor reply isn't
// rows (the Kernel log's dmesg, Connections' conntrack), built as the core
// builds it (its rows adapter throws): an error, the page's one alert
// (sourceErrorText of pluginCallError of it), or something the router
// hasn't got (Unavailable: no nf_conntrack), one muted line
// (unavailableText); undefined if the reply is rows. Asked with the
// smoke's own session.
async function monitorError(method: string, rows: (reply: unknown) => unknown): Promise<{ text: string; muted: boolean } | undefined> {
	const ubus = await signedIn();
	try {
		const reply = await ubus.call('sewr-monitor', method);
		try {
			rows(reply);
			return undefined;
		} catch (e) {
			return e instanceof Unavailable ? { text: unavailableText(e.message), muted: true } : { text: sourceErrorText(pluginCallError(e)), muted: false };
		}
	} finally {
		await ubus.logout().catch(() => {});
	}
}
// in a fresh session: nothing staged, the file as it is
const readHostname = async (uci: Uci) => String((await uci.section('system', '@system[0]'))?.hostname ?? '');
async function hostname(): Promise<string> {
	const ubus = await signedIn();
	try {
		return await readHostname(new Uci(ubus));
	} finally {
		await ubus.logout().catch(() => {});
	}
}
function routerUciGet(): string | undefined {
	const sh = process.env.ROUTER_SH;
	if (!sh) return undefined;
	const [cmd, ...pre] = sh.split(' ').filter(Boolean);
	return execFileSync(cmd, [...pre, 'uci get system.@system[0].hostname'], { encoding: 'utf8', timeout: 20_000 }).trim();
}
async function checkHostname(expected: string, when: string) {
	const got = await hostname();
	if (got !== expected) fail(`${when}: uci (over ubus) has hostname ${JSON.stringify(got)}, not ${JSON.stringify(expected)}`);
	else log(`  ok   ${when}: uci get system.@system[0].hostname = ${got}`);
	const sh = routerUciGet();
	if (sh !== undefined && sh !== expected) fail(`${when}: \`uci get\` on the router says ${JSON.stringify(sh)}`);
	else if (sh !== undefined) log(`  ok   ${when}: \`uci get\` on the router agrees`);
}

// Applies what this session staged and confirms it once the holdoff is
// over, as the page does; stops at once if the apply ends otherwise.
async function applyAndConfirm(uci: Uci): Promise<void> {
	const a = await uci.apply(60);
	if (a.status !== 'applied') throw new Error(`apply: ${a.status}`);
	for (let i = 0; i < 30; i++) {
		const c: SettleResult = await uci.confirm(a.token);
		if (c.status === 'confirmed') return;
		if (c.status !== 'wait') throw new Error(`confirm: ${c.status === 'ended' ? `the apply ended (${c.how})` : c.status}`);
		await sleep(c.wait * 1000);
	}
	throw new Error('never confirmed: rpcd rolls it back');
}

// Puts the host name back if it isn't the one the test started with. An
// apply still pending (the page's, cut off) ends first: confirmed, or
// rolled back by rpcd after its timeout (the page's is 90 s).
async function restoreHostname(original: string) {
	// the router may be busy reloading (or briefly away): a few tries
	const ubus = await retrying(signedIn, [2000, 4000, 8000]);
	const uci = new Uci(ubus);
	try {
		for (let i = 0; i < 120 && (await uci.pending()).pending; i++) {
			if (i === 0) log('  an apply is still pending: waiting for it to end');
			await sleep(1000);
		}
		const now = await readHostname(uci);
		if (now === original) return;
		log(`  putting the host name back: ${JSON.stringify(now)} → ${JSON.stringify(original)}`);
		await uci.set('system', '@system[0]', { hostname: original });
		await applyAndConfirm(uci);
		const after = await readHostname(uci);
		if (after !== original) throw new Error(`still ${JSON.stringify(after)}`);
		log('  ok   host name put back');
	} finally {
		await ubus.logout().catch(() => {});
	}
}

// --- the test

// exactly one change staged, not 11 or "1 unapplied changes"
const ONE_CHANGE = String.raw`/(^|\D)1 unapplied change(?!s)/.test(document.querySelector('section.changes')?.textContent ?? '')`;

async function applyFromBar(when: string) {
	// (Apply is enabled once what applying does is known: its code loads when the bar shows)
	await waitFor('the pending-changes bar with one change', `return ${ONE_CHANGE}
		&& [...document.querySelectorAll('section.changes button')].some(b => b.textContent.trim() === 'Apply' && !b.disabled)`);
	clickButton('Apply', 'section.changes');
	const phase = await waitFor<string>('the apply to end', `
		const p = document.querySelector('section.changes')?.dataset.phase;
		return ['applied', 'rolled-back', 'failed'].includes(p) && p;`, 60_000);
	if (phase !== 'applied') throw new Error(`${when}: the apply ended ${phase}: ${js(`return document.querySelector('section.changes')?.textContent`)}`);
	log(`  ok   ${when}: applied and confirmed`);
	clickButton('OK', 'section.changes');
	await waitFor('the bar to go', `return !document.querySelector('section.changes')`);
}

// index.html's frame (core's shell-boot.ts) as the app took it over: run
// in each page before its own scripts (agent-browser's --init-script), it
// notes the frame's elements once the frame is drawn (#app aria-busy) and
// which of them are gone once the app has rendered (#app not busy)
const TAKEOVER = `window.__boot = {};
new MutationObserver(() => {
	const app = document.getElementById('app'), b = window.__boot;
	if (!app) return;
	if (!b.before && app.getAttribute('aria-busy') === 'true') {
		b.before = [...app.querySelectorAll('*')];
		b.links = app.querySelectorAll('nav a').length;
		b.current = app.querySelector('nav a[aria-current=page]')?.textContent ?? null;
	} else if (b.before && !b.gone && !app.hasAttribute('aria-busy')) {
		b.gone = b.before.filter(e => !e.isConnected).map(e => e.outerHTML.slice(0, 80));
		b.of = b.before.length;
		b.before = [];
	}
}).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-busy'] });`;
async function takenOver(what: string, frame: (b: { links: number; current: string | null }) => string | undefined) {
	const b = await waitFor<{ gone: string[]; of: number; links: number; current: string | null }>(`the app to take ${what}'s frame over`,
		'const b = window.__boot; return b && b.gone && { gone: b.gone, of: b.of, links: b.links, current: b.current };');
	const wrong = frame(b);
	if (!b.of) fail(`${what}: index.html drew no frame`);
	else if (b.gone.length) fail(`${what}: the app replaced ${b.gone.length} of the frame's ${b.of} elements: ${b.gone.slice(0, 3).join(' | ')}`);
	else if (wrong) fail(`${what}: ${wrong}`);
	else log(`  ok   ${what}: the frame (${b.of} elements) taken over as it was`);
}

async function main(original: string) {
	const changed = `sewr-e2e-${process.pid}`;
	log(`browser session ${session}`);
	opened = true;
	const observer = join(mkdtempSync(join(tmpdir(), 'sewr-e2e-')), 'takeover.js');
	writeFileSync(observer, TAKEOVER);
	ab(['--init-script', observer, 'open', `${base}/ui/index.html`]);

	log('sign in');
	await waitFor('the sign-in form', `return !!document.querySelector('main.login input[name=password]')`);
	await takenOver('the sign-in page', () => undefined);
	fill('main.login input[name=username]', user);
	fill('main.login input[name=password]', password);
	clickButton('Sign in', 'main.login');
	await waitFor('the page navigation', `return document.querySelectorAll('nav[aria-label=Pages] a').length > 0`);
	// pages the session's ACL grants, and plugin pages, join once the
	// checks are in: until the list stays the same for 2 s
	for (let last = -1, same = 0, end = Date.now() + 20_000; same < 4 && Date.now() < end; await sleep(500)) {
		stopIfInterrupted();
		const n = js(`return document.querySelectorAll('nav[aria-label=Pages] a').length`);
		same = n === last ? same + 1 : 0;
		last = n;
	}
	const pages: { path: string; title: string }[] = js(`
		return [...document.querySelectorAll('nav[aria-label=Pages] a')].map(a => ({ path: a.getAttribute('href').slice(1), title: a.textContent.trim() }));`);
	log(`  ok   signed in: ${pages.length} pages`);
	if (pages.length < 20) fail(`only ${pages.length} pages in the navigation`);

	// what a page must show beyond some text, where its title alone could
	// pass for it: the System log, Kernel log and Connections (sewr's own
	// definitions) a row or their empty text, so a page whose definition or
	// answers didn't come fails. The Kernel log's and Connections' replies are
	// asked first with this session: if one is an error (the dev container's
	// dmesg isn't allowed: klogctl) the page must say exactly that, and that
	// one alert is allowed (a page says a source's error once); if it's
	// something the router hasn't got (the container has no connection
	// tracking) the page must say exactly that muted, and no alert is
	// allowed; else it must show a row or its empty text, and no error is
	const probe = async (path: string, method: string, rows: (reply: unknown) => unknown) => {
		try {
			const e = await monitorError(method, rows);
			log(`  ${e ? `${method} ${e.muted ? 'the router hasn\'t got it' : 'is an error'}: ${e.text}` : `${method} has rows (or none)`}`);
			return e;
		} catch (e) {
			fail(`${path}: the smoke's own sewr-monitor ${method} call: ${(e as Error).message}`);
		}
	};
	const kernelError = await probe('/kernel-log', 'dmesg', dmesgRows);
	const conntrackError = await probe('/connections', 'conntrack', conntrackRows);
	const alert = (text: string) => `[...m.querySelectorAll('p.error[role=alert]')].some(e => e.textContent.trim() === ${JSON.stringify(text)})`;
	const said = (e: { text: string; muted: boolean }) => (e.muted
		? `([...m.querySelectorAll('p.muted')].filter(e => e.textContent.trim() === ${JSON.stringify(e.text)}).length === 1 && !m.querySelector('p.error[role=alert]'))` : alert(e.text));
	const alerted = (e?: { text: string; muted: boolean }) => (e && !e.muted ? e.text : undefined);
	const expectedError: Record<string, string | undefined> = { '/kernel-log': alerted(kernelError), '/connections': alerted(conntrackError) };
	const lines = `(!!m.querySelector('table tbody tr') || [...m.querySelectorAll('[data-state=empty]')].some(e => e.textContent.trim() === 'No lines.'))`;
	const shows: Record<string, string> = {
		'/log': lines,
		// Processes (sewr's own definition): the container reads /proc, so a
		// row always (rpcd itself at least); no probe
		'/processes': `!!m.querySelector('table tbody tr')`,
		'/kernel-log': kernelError ? said(kernelError) : lines,
		// Connections (sewr's own definition): a connection (the smoke's own
		// to the router at least) or its empty text
		'/connections': conntrackError ? said(conntrackError)
			: `(!!m.querySelector('table tbody tr') || [...m.querySelectorAll('[data-state=empty]')].some(e => e.textContent.trim() === 'No connections.'))`,
	};
	log('every page');
	for (const p of pages) {
		stopIfInterrupted();
		clearConsole();
		js(`location.hash = ${JSON.stringify(p.path)}; return 1;`);
		try {
			await waitFor(`${p.title} to render`, `
				const m = document.querySelector('main.page');
				return document.querySelector('h1.page-title')?.textContent === ${JSON.stringify(p.title)}
					&& m && !m.querySelector('.loading, [aria-busy="true"]') && m.getAttribute('aria-busy') !== 'true' && m.textContent.trim().length > 0${p.path in shows ? ` && ${shows[p.path]}` : ''};`);
		} catch (e) {
			if (e instanceof Interrupted) throw e;
			fail(`${p.path} (${p.title}): ${(e as Error).message}; errors: ${JSON.stringify(js(PAGE_ERRORS))}`);
			continue;
		}
		await sleep(1500); // the first polls and lazy parts come in
		const problems = [...js(PAGE_ERRORS).map((t: string) => `error card: ${t}`), ...consoleErrors()];
		// the Kernel log's or Connections' own error, said as the probe did: that one alert only (said once a page)
		const own = expectedError[p.path];
		if (own) {
			const i = problems.indexOf(`error card: ${own}`);
			if (i >= 0) problems.splice(i, 1);
		}
		if (problems.length) fail(`${p.path} (${p.title}): ${problems.join(' | ')}`);
		else log(`  ok   ${p.path} ${p.title}`);
	}

	log('the frame before the script');
	const deep = pages.find(p => p.path === '/firewall') ?? pages[pages.length - 1];
	js(`location.hash = ${JSON.stringify(deep.path)}; return 1;`);
	await waitFor(`${deep.title} to open`, `return document.querySelector('h1.page-title')?.textContent === ${JSON.stringify(deep.title)}`);
	ab(['reload']);
	await takenOver(`${deep.title} reloaded`, b => (b.links !== pages.length ? `the frame's menu had ${b.links} pages, not ${pages.length}`
		: b.current !== deep.title ? `the frame's menu marked ${JSON.stringify(b.current)}, not ${deep.title}` : undefined));

	log('settings round-trip: the host name');
	js(`location.hash = '/system'; return 1;`);
	// (its own read in: not laid out before it, nor this session's copy from the visit above, both aria-busy)
	await waitFor('the System form', `return document.querySelector('form.settings') && !document.querySelector('main .loading, main [aria-busy="true"]')`);
	const shown = fieldValue('Host name');
	if (shown !== original) fail(`System shows host name ${JSON.stringify(shown)}, uci has ${JSON.stringify(original)}`);
	fillField('Host name', changed);
	clickButton('Save', 'form.settings');
	await applyFromBar('changed');
	await checkHostname(changed, 'changed');
	await waitFor('the form to show the new name', SAVED('Host name', changed));
	fillField('Host name', original);
	clickButton('Save', 'form.settings');
	await applyFromBar('put back');
	await checkHostname(original, 'put back');
	await waitFor('the form to show the name put back', SAVED('Host name', original));

	log('sign out');
	const sid = js(`return JSON.parse(localStorage.getItem('sewr.session') ?? 'null')?.sid ?? null`);
	clickButton('Sign out', 'header');
	await waitFor('the sign-in form', `return !!document.querySelector('main.login')`);
	if (js(`return localStorage.getItem('sewr.session')`) !== null) fail('the session is still in localStorage');
	if (!sid) fail('no session id was stored while signed in');
	else {
		const old = new Ubus({ url: `${base}/ubus`, sid });
		try {
			await old.call('session', 'access', { scope: 'ubus', object: 'uci', function: 'get' });
			fail('the signed-out session still works');
		} catch (e) {
			if (e instanceof UbusError && e.accessDenied) log('  ok   signed out: the session is gone');
			else fail(`checking the old session: ${(e as Error).message}`);
		}
	}
	const left = consoleErrors();
	if (left.length) fail(`after signing out: ${left.join(' | ')}`);
}

// the gate: nothing is sent before it says the URL may be used, nothing
// changed before it says the router may
let original = '', refused: string | undefined;
{
	const gate = await devGate(base, args.includes('--i-know'), signedIn);
	try {
		refused = gate.refuse;
		if (!refused && gate.ubus) original = await readHostname(new Uci(gate.ubus));
	} finally {
		await gate.ubus?.logout().catch(() => {});
	}
}
if (refused) {
	console.error(`e2e: ${refused}. This test signs in, changes the router's host name, applies it and puts it back;`
		+ ' each apply reloads the system service, LEDs and logging, and through ucitrack dnsmasq (and collectd, if installed).'
		+ ' Run it against a router in use only if that is fine, with --i-know.');
	process.exit(2);
}
if (!original) {
	console.error('e2e: couldn\'t read the host name');
	process.exit(1);
}
log(`e2e against ${base} as ${user}; host name ${original}`);

try {
	await main(original);
} catch (e) {
	// interrupted: also a step that failed because of it
	if (e instanceof Interrupted || interrupted) log(`  stopped (interrupted)${e instanceof Interrupted ? '' : `: ${(e as Error).message}`}`);
	else fail((e as Error).message);
} finally {
	closeBrowser();
	await restoreHostname(original).catch(e => fail(`putting the host name back: ${(e as Error).message}`));
}
log(interrupted ? `\ninterrupted${failures.length ? `, ${failures.length} failed` : ''}` : failures.length ? `\n${failures.length} failed` : '\nall passed');
process.exit(interrupted ? 130 : failures.length ? 1 : 0);
