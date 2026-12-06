// End-to-end check of the notice of an apply a restart left unconfirmed
// (docs/external-tools.md, C, "The notice"), and of what the pending-changes
// bar and the Reboot question say of a restart, against the dev container,
// in a real browser driven by the agent-browser CLI, as outside.ts:
//
//   ROUTER_SH='podman exec -i sewr-dev sh -c' pnpm e2e:unconfirmed
//
//   SEWR_URL      the router, default http://127.0.0.1:8188
//   SEWR_SHOTS    a directory for screenshots (none: none taken)
//   ROUTER_SH     needed: writes the note and reloads rpcd on the router
//
// Dev container only (localhost and its board name: gate.ts). It puts the
// router's /etc/sewr/unconfirmed and /etc/sewr/history aside, signs in as
// root (the alert region says the root password's notice, the most urgent
// of sign-in's), writes a note of an apply from another boot (as
// packages/sewr/tests/unconfirmed.sh does) and reloads rpcd, which makes
// it the notice; checks the notice's words once the page's next sewr
// notices brings it, that the status region said it once and not again
// over a minute's sewr notices (at least one asked), dismisses it (kept
// in root's preferences); applies a host name from another session (the limited
// login) and leaves it waiting, loads the page again, opens the Reboot
// question (Cancel, never Restart now) and reads it, undoes the other
// session's apply, and applies a host name itself, reading the
// bar's words before pressing Undo now. It clicks only Sign in, Dismiss,
// Restart the router…, Cancel, Save, Apply, Undo now, OK, Revert and Sign
// out, and at the end, or on Ctrl-C, undoes the applies, puts the host
// name, root's dismissed notices and the two directories back, reloads
// rpcd and closes its browser session.

import { type Json, Ubus } from '../core/src/client.ts';
import { browserCheck, Interrupted } from './browser.ts';
import { devGate, shellGate } from './gate.ts';

const base = (process.env.SEWR_URL ?? 'http://127.0.0.1:8188').replace(/\/+$/, '');
const sh = process.env.ROUTER_SH;
if (!sh) {
	console.error('e2e:unconfirmed: ROUTER_SH is needed (a shell command on the router)');
	process.exit(2);
}
const D = '/etc/sewr/unconfirmed';
const HIST = '/etc/sewr/history';
const ASIDE = '/tmp/sewr-e2e-unconfirmed-aside';
const OTHER_BOOT = '00000000-1111-2222-3333-444444444444';
const TOKEN = `e2e0${Date.now().toString(16).padStart(28, '0')}`.slice(0, 32).replace(/[^0-9a-f]/g, '0');
const HOST = `sewr-e2e-unconfirmed-${process.pid}`;

const b = browserCheck({
	name: 'e2e:unconfirmed', sh, shots: process.env.SEWR_SHOTS, onTimeoutMs: 60_000,
	clickable: ['Sign in', 'Dismiss', 'Restart the router…', 'Cancel', 'Save', 'Apply', 'Undo now', 'OK', 'Revert', 'Sign out'],
	leftOver: `on the router, move ${ASIDE}/unconfirmed and ${ASIDE}/history back to ${D} and ${HIST}, check the host name and root's dismissed notices`,
});
const { log, ok, fail, check, sleep, nap, on, js, nudge, said, waitFor, clickButton, fill, screenshot, axe } = b;

async function signedIn(login: string): Promise<Ubus> {
	const u = new Ubus({ url: `${base}/ubus` });
	await u.login(login, '');
	return u;
}
async function rpcdReload() {
	on(`/etc/init.d/rpcd reload; sleep 1; i=0; until ubus list sewr >/dev/null 2>&1 || [ $i -ge 10 ]; do sleep 1; i=$((i + 1)); done`);
}

// what's to put back
let origHost: string | undefined;
let asideMade = false;
let sewrDir = true; // /etc/sewr was there before (else removed at the end, as it wasn't)
let prefsBefore: { had: boolean; value?: Json } | undefined;
let other: { ubus: Ubus; token?: string } | undefined;

async function otherApply(): Promise<void> {
	const u = await signedIn('limited');
	other = { ubus: u };
	const sys = await u.call<Json>('uci', 'get', { config: 'system', type: 'system' });
	const name = Object.keys(sys.values)[0];
	await u.call('uci', 'set', { config: 'system', section: name, values: { hostname: `${HOST}-other` } });
	const r = await u.call<Json>('sewr', 'apply', { timeout: 180 });
	other.token = r.token;
	check(typeof r.token === 'string' && 'boot_id' in r, `another session's apply waits (its reply has boot_id: ${JSON.stringify(r.boot_id)})`);
}
async function otherUndo(): Promise<void> {
	if (!other) return;
	const o = other;
	other = undefined;
	if (o.token) await o.ubus.call('sewr', 'rollback', { token: o.token }).catch(() => {});
	await o.ubus.call('uci', 'revert', { config: 'system' }).catch(() => {});
	await o.ubus.logout().catch(() => {});
}

async function main() {
	origHost = on('uci get system.@system[0].hostname');
	log('the router: its own notes aside');
	sewrDir = on('[ -d /etc/sewr ] && echo yes || echo no') === 'yes';
	on(`[ ! -e ${ASIDE} ] || { echo '${ASIDE} is there: a run that was stopped? move it back to ${D} and ${HIST} first' >&2; exit 1; }
		[ -d /etc/sewr ] || mkdir -m 700 /etc/sewr
		mkdir -p ${ASIDE}; [ ! -e ${D} ] && [ ! -L ${D} ] || mv ${D} ${ASIDE}/unconfirmed
		[ ! -e ${HIST} ] && [ ! -L ${HIST} ] || mv ${HIST} ${ASIDE}/history`);
	asideMade = true;
	const root = await signedIn('root');
	const p = await root.call<Json>('sewr', 'prefs');
	const prefs = p?.prefs ?? p;
	prefsBefore = prefs && typeof prefs === 'object' && 'dismissed' in prefs ? { had: true, value: prefs.dismissed } : { had: false };
	await root.logout().catch(() => {});

	log('sign in (no notice yet): the most urgent of sign-in\'s notices said');
	b.open(`${base}/ui/index.html`);
	await waitFor('the sign-in form', `return !!document.querySelector('main.login input[name=password]')`);
	// what the live regions say from now on: each time one comes to say a
	// title (the notices' regions and the bar's), by title
	js(`window.__said = {}; const last = new Map();
		new MutationObserver(() => { for (const p of document.querySelectorAll('p.sr-only')) {
			const t = p.textContent; if (t && t !== last.get(p)) { const k = p.getAttribute('role') + ': ' + t; window.__said[k] = (window.__said[k] ?? 0) + 1; }
			last.set(p, t);
		} }).observe(document.body, { subtree: true, childList: true, characterData: true }); return 1;`);
	const saidCount = (re: RegExp, role?: string): number => js(`return Object.entries(window.__said).filter(([k]) => ${re}.test(k) && (${JSON.stringify(role ?? '')} === '' || k.startsWith(${JSON.stringify(role ?? '')} + ': '))).reduce((n, [, v]) => n + v, 0)`);
	fill('main.login input[name=username]', 'root');
	fill('main.login input[name=password]', '');
	clickButton('Sign in', 'main.login');
	await waitFor('the navigation', `return document.querySelectorAll('nav[aria-label=Pages] a').length > 0`);
	// (the container's root has no password: that notice, bad, is the alert)
	await waitFor('the root password\'s alert', `return Object.keys(window.__said).some(k => /^alert: Root has no password/.test(k))`, 30_000);
	ok('the alert region said "Root has no password…"');

	log('a note of an apply from another boot, rpcd reloaded (the page\'s session stays)');
	const sys = on('sha256sum /etc/config/system').split(' ')[0];
	const zero = '0'.repeat(64);
	const now = Number(on('date +%s'));
	// applied before this boot began, as an apply of another boot is with a
	// true clock (the router gives no age for one inside this boot)
	const up = Number(on('cut -d. -f1 /proc/uptime'));
	const note = { format: 1, token: TOKEN, boot_id: OTHER_BOOT, applied: now - up - 100, clock_set: true, snapshot_ino: 1,
		deltas: { system: zero }, configs: { network: zero, system: sys }, login: 'root', client: 'web' };
	on(`mkdir -p -m 700 ${D}; printf '%s' '${JSON.stringify(note)}' > ${D}/pending.json; chmod 600 ${D}/pending.json`);
	await rpcdReload();
	check(on(`[ ! -e ${D}/pending.json ] && [ -f ${D}/notice.json ] && echo yes || echo no`) === 'yes', 'the note became the notice');
	const r1 = await signedIn('root');
	const n = await r1.call<Json>('sewr', 'notices');
	check(n.unconfirmed_apply?.token === TOKEN && n.unconfirmed_apply.cause === 'reboot' && typeof n.boot_id === 'string' && Number.isInteger(n.unconfirmed_apply.applied_age),
		`sewr notices has it, with its age: ${JSON.stringify(n.unconfirmed_apply)}`);
	await r1.logout().catch(() => {});

	log('the notice, from the page\'s next sewr notices');
	// (the notices' list open: the root password's notice, bad, comes first in the container)
	await waitFor('the notices', `const d = document.querySelector('section.notices details'); if (d) d.open = true; return !!d;`, 30_000);
	// (its title in the summary or a list item, its detail with it)
	const item = await waitFor<string>('the notice', `const d = document.querySelector('section.notices details'); if (d) d.open = true; const t = d?.textContent ?? ''; return /The router restarted/.test(t) && t`, 90_000, 1000);
	const TITLE = /The router restarted while an apply made with sewr \(network, system, (?:[^,()]+ )?\d\d?:\d\d( [AP]M)?\) was waiting for its confirm\. Its changes were kept\./;
	check(TITLE.test(item), `the notice: ${TITLE.exec(item)?.[0] ?? item}`);
	check(item.includes('Check them, and change them back if they\'re wrong. network has changed since. It was made by root with the web page. If it was confirmed or undone in the last seconds before the restart (in sewr, LuCI or another tool, or by its own countdown running out), ignore this.'),
		'its detail: Check them, and change them back if they\'re wrong. network has changed since. It was made by root with the web page. If it was confirmed or undone in the last seconds before the restart (in sewr, LuCI or another tool, or by its own countdown running out), ignore this.');
	check(!/system has changed/.test(item), 'system, as applied, not said to have changed');
	check(js(`return [...document.querySelectorAll('section.notices [data-state=warn]')].some(x => /^The router restarted/.test(x.textContent)) ? 1 : 0`) === 1,
		'marked warn (data-state), its words saying what it is');
	await waitFor('the notice said', `return Object.keys(window.__said).some(k => /^status: The router restarted/.test(k))`, 5000);
	log(`  said: ${said()}`);
	screenshot('unconfirmed-notice');
	axe('the notice open');
	// a minute's reply (and the next): raised again unchanged, never said again
	js(`window.__notices = 0; const f = window.fetch;
		window.fetch = (u, o) => { if (/\\/ubus/.test(String(u)) && typeof o?.body === 'string' && o.body.includes('"notices"')) window.__notices++; return f(u, o); };
		return 1;`);
	for (let i = 0; i < 14; i++) {
		nudge();
		await nap(5000);
	}
	const asked = js('return window.__notices');
	check(asked >= 1, `sewr notices asked again over the 70 s: ${asked} times`);
	const times = saidCount(/^[a-z]+: The router restarted/);
	check(times === 1, `the notice said once, by the status region, and not again (the minute's sewr notices included): ${times} times`);
	check(saidCount(/^alert: Root has no password/) === 1, 'the root password\'s alert said once, at sign-in');
	check(TITLE.test(js(`return document.querySelector('section.notices details')?.textContent ?? ''`)), 'still shown');

	log('dismissed: gone, kept in root\'s preferences');
	const ownItem = js(`const d = document.querySelector('section.notices details');
		const b = [...d.querySelectorAll('button')].filter(b => b.textContent.trim() === 'Dismiss');
		const i = b.findIndex(x => /The router restarted/.test((x.closest('li') ?? x.closest('details > div'))?.textContent ?? ''));
		if (i < 0) return -1; b[i].click(); return i;`);
	check(ownItem >= 0, 'its Dismiss pressed');
	await waitFor('the notice gone', `return !/The router restarted/.test(document.querySelector('section.notices')?.textContent ?? '')`);
	ok('the notice gone');
	const r2 = await signedIn('root');
	const p2 = await r2.call<Json>('sewr', 'prefs');
	const dismissed = (p2?.prefs ?? p2)?.dismissed;
	check(Array.isArray(dismissed) && dismissed.includes(`unconfirmed:${TOKEN}`), `root's dismissed notices have unconfirmed:${TOKEN}`);
	await r2.logout().catch(() => {});

	log('another session\'s apply, left waiting; the page loaded again to see it');
	await otherApply();
	// (the page learns of an apply waiting on the router when it loads)
	js(`location.hash = '/system'; location.reload(); return 1;`);
	await nap(1000);
	await waitFor('the navigation', `return document.querySelectorAll('nav[aria-label=Pages] a').length > 0`, 30_000);

	log('the Reboot question while an apply waits');
	await waitFor('the System page and the other apply', `return [...document.querySelectorAll('main button')].some(b => b.textContent.trim() === 'Restart the router…') && /another session/.test(document.querySelector('section.changes')?.textContent ?? '')`, 30_000);
	clickButton('Restart the router…');
	const question = await waitFor<string>('the question', `return [...document.querySelectorAll('.confirm')].find(c => /Restart the router now\\?/.test(c.textContent))?.textContent`);
	// (another session's: this one has no Undo for it)
	check(question.includes('The waiting apply\'s changes will be kept: wait for it to be confirmed or undone first.'), `the question: ${question}`);
	check(!/nothing undoes it/.test(question), 'not the old wording');
	screenshot('reboot-question');
	clickButton('Cancel');
	await waitFor('the question gone', `return ![...document.querySelectorAll('.confirm')].some(c => /Restart the router now\\?/.test(c.textContent))`);
	await otherUndo();
	await waitFor('the other apply gone', `return document.querySelector('form.settings') && !/another session/.test(document.querySelector('section.changes')?.textContent ?? '')`, 60_000);

	log('the bar while this page\'s apply waits');
	js(`const l = [...document.querySelectorAll('label')].find(l => l.firstChild?.textContent?.trim() === 'Host name');
		document.getElementById(l.htmlFor).setAttribute('data-e2e', 'host'); return 1;`);
	fill('[data-e2e="host"]', HOST);
	clickButton('Save', 'form.settings');
	await waitFor('one change staged', `return /(^|\\D)1 unapplied change(?!s)/.test(document.querySelector('section.changes')?.textContent ?? '')`);
	clickButton('Apply', 'section.changes');
	const words = await waitFor<string>('the bar\'s words', `const t = document.querySelector('section.changes')?.textContent ?? ''; return /If the router restarts before/.test(t) && t`, 20_000, 100);
	check(/the router puts the old settings back in \d+ s unless this page confirms\. If the router restarts before this page confirms, these changes are kept\./.test(words)
		|| /If the router restarts before you confirm, these changes are kept\./.test(words), `the bar: ${words}`);
	screenshot('pending-bar');
	const region = js(`return [...document.querySelectorAll('section.changes p.sr-only, p.sr-only[role=status]')].map(p => p.textContent).join(' | ')`);
	check(!/If the router restarts/.test(region), `not said by the live regions with each step: ${region}`);
	try {
		clickButton('Undo now', 'section.changes');
		await waitFor('undone', `return /The old settings are back/.test(document.querySelector('section.changes')?.textContent ?? '')`, 30_000);
		ok('undone');
		clickButton('OK', 'section.changes');
	} catch (e) {
		log(`  (undo: ${(e as Error).message}; the host name is put back at the end)`);
	}
}

{
	const gate = await devGate(base, false, () => signedIn('root'));
	await gate.ubus?.logout().catch(() => {});
	if (gate.refuse) {
		console.error(`e2e:unconfirmed: ${gate.refuse}: dev container only`);
		process.exit(2);
	}
	// the shell writes to the router too: it must be that one, the dev container
	const wrongShell = shellGate(sh.split(' ').filter(Boolean), gate.board?.hostname);
	if (wrongShell) {
		console.error(`e2e:unconfirmed: ${wrongShell}`);
		process.exit(2);
	}
}
try {
	await main();
} catch (e) {
	if (e instanceof Interrupted || b.interrupted()) log(`  stopped (interrupted)${e instanceof Interrupted ? '' : `: ${(e as Error).message}`}`);
	else fail((e as Error).message);
} finally {
	await otherUndo().catch(() => {});
	if (b.opened()) {
		try {
			js(`const r = [...document.querySelectorAll('section.changes button')].find(b => b.textContent.trim() === 'Revert'); r?.click(); return 1;`);
			await sleep(1500);
			clickButton('Sign out', 'header');
		} catch {}
		b.closeBrowser();
	}
	try {
		if (prefsBefore) {
			const u = await signedIn('root');
			await u.call('sewr', 'prefs_set', prefsBefore.had ? { set: { dismissed: prefsBefore.value } } : { unset: ['dismissed'] });
			await u.logout().catch(() => {});
		}
	} catch (e) {
		console.error(`e2e:unconfirmed: root's dismissed notices not put back: ${(e as Error).message}`);
	}
	try {
		if (origHost !== undefined) on(`uci -q revert system; if [ "$(uci get system.@system[0].hostname)" != '${origHost}' ]; then uci set system.@system[0].hostname='${origHost}'; uci commit system; reload_config; fi`);
		if (asideMade) {
			on(`rm -rf ${D} ${HIST}; [ ! -e ${ASIDE}/unconfirmed ] || mv ${ASIDE}/unconfirmed ${D}
				[ ! -e ${ASIDE}/history ] || mv ${ASIDE}/history ${HIST}; rmdir ${ASIDE}${sewrDir ? '' : '; rm -rf /etc/sewr'}`);
			await rpcdReload();
		}
	} catch (e) {
		console.error(`e2e:unconfirmed: the router not put back: ${(e as Error).message}`);
	}
}
b.finish();
