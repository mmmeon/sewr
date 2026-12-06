// What packages add to the built-in screens, in a real browser, against the
// dev container, with packages/sewr/tests/lists.sh's fixture left in place:
//
//   ROUTER_SH='podman exec -i sewr-dev sh -c' KEEP=1 packages/sewr/tests/lists.sh http://127.0.0.1:8188
//   SEWR_URL=http://127.0.0.1:8188 ROUTER_SH='podman exec -i sewr-dev sh -c' node e2e/lists.ts
//
// Columns and buttons on each list, a question, a panel, a row that goes
// while it's open, a button above Firmware, a page opened, a page's buttons
// with a reply, a protocol's row and child buttons, what section.fields
// adds to a network, and what a read-only login (lreader) sees. It changes
// the fixture's leases and files in /tmp, which it puts back, and stages
// nothing it doesn't revert. localhost only.

import { execFileSync } from 'node:child_process';
import { isLocal, routerShell, shellGate } from './gate.ts';

const base = (process.env.SEWR_URL ?? 'http://127.0.0.1:8188').replace(/\/+$/, '');
if (!isLocal(base)) throw new Error(`${base} isn't localhost`);
let session = `sewr-e2e-lists-${process.pid}`;
const routerSh = routerShell();
const wrongShell = shellGate(routerSh);
if (wrongShell) throw new Error(wrongShell);
const router = (cmd: string) => execFileSync(routerSh[0], [...routerSh.slice(1), cmd], { encoding: 'utf8' });

function ab(a: string[]): any {
	const r = JSON.parse(execFileSync('agent-browser', ['--session', session, '--json', ...a], { encoding: 'utf8', timeout: 60_000 }));
	if (r.success === false) throw new Error(`agent-browser ${a[0]}: ${r.error}`);
	return r.data;
}
const js = (expr: string): any => ab(['eval', `(() => { ${expr} })()`]).result;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const mainText = () => String(js('return document.body.innerText')).replace(/\s+/g, ' ');
async function waitFor(what: string, expr: string, ms = 15_000) {
	for (const end = Date.now() + ms; ;) {
		const v = js(expr);
		if (v) return v;
		if (Date.now() > end) throw new Error(`timed out waiting for ${what}; page: ${mainText().slice(0, 800)}`);
		await sleep(250);
	}
}
const ok = (what: string) => console.log(`ok   ${what}`);
const has = (t: string) => `return document.body.innerText.includes(${JSON.stringify(t)})`;
const see = async (t: string, ms?: number) => {
	await waitFor(`“${t}”`, has(t), ms);
	ok(`shows “${t}”`);
};
const button = (label: string) => `[...document.querySelectorAll('button')].find(x => x.textContent.trim() === ${JSON.stringify(label)} && !x.disabled)`;
const click = async (label: string) => {
	await waitFor(`a button “${label}”`, `return !!${button(label)}`);
	js(`${button(label)}.click(); return true`);
};
// (a question's button wants a deliberate click, away from the first)
const confirm = async (label: string) => {
	await waitFor(`the question's “${label}”`, `return !!document.querySelector('.confirm-inline')`);
	await sleep(700);
	js(`const b = [...document.querySelectorAll('.confirm-inline button')].find(x => x.textContent.trim() === ${JSON.stringify(label)}); b.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 900, clientY: 700, detail: 1 })); return true`);
};
const type = (selector: string, value: string) => js(`const t = document.querySelector(${JSON.stringify(selector)}); t.value = ${JSON.stringify(value)}; t.dispatchEvent(new Event('input', { bubbles: true })); return true`);
const go = async (path: string, t: string) => {
	js(`location.hash = ${JSON.stringify(`#${path}`)}; return true`);
	try {
		await see(t);
	} catch (e) {
		throw new Error(`${(e as Error).message.slice(0, 200)}; hash ${js('return location.hash')}, wanted ${path}`);
	}
};

const openRow = async (t: string) => {
	const find = `[...document.querySelectorAll('.row-toggle')].find(b => b.textContent.includes(${JSON.stringify(t)}))`;
	await waitFor(`a row “${t}”`, `return !!${find}`);
	js(`if (${find}.getAttribute('aria-expanded') !== 'true') ${find}.click(); return true`);
};

async function signIn(user: string) {
	ab(['open', `${base}/ui/`]);
	await waitFor('the sign-in', `return !!document.querySelector('input[type=password]') || !!document.querySelector('nav')`);
	if (js(`return !!document.querySelector('input[type=password]')`)) {
		js(`const u = document.querySelector('form input:not([type=password])'); u.value = ${JSON.stringify(user)}; u.dispatchEvent(new Event('input', { bubbles: true })); return true`);
		js(`document.querySelector('form').requestSubmit(); return true`);
	}
	await waitFor('the shell', `return !!document.querySelector('nav')`);
}

async function main() {
	router('rm -f /tmp/lists-ready /tmp/lists-busy; cp /tmp/dhcp.leases /tmp/dhcp.leases.e2e');
	await signIn('root');
	ok('signed in');

	// --- DHCP: a column, a button with a question, a row that goes
	await go('/dhcp?tab=leases', 'Active DHCPv4 leases');
	await see('Vendor');
	await see('Acme');
	await see('unknown');
	await waitFor('two Wake buttons', `return [...document.querySelectorAll('button')].filter(x => x.textContent.trim() === 'Wake').length === 2`);
	await click('Wake');
	await see('Send a wake-up packet to this device?');
	await confirm('Wake');
	await see('Sent.');
	if (!router('cat /tmp/lists-sewr.log').includes('wake aa:bb:cc:dd:ee:01 192.168.1.10')) throw new Error('the router has no wake');
	ok('the wake reached the plugin with the row\'s values');
	// a question open while its row goes (the poll takes it away)
	js(`[...document.querySelectorAll('button')].filter(x => x.textContent.trim() === 'Wake')[1].click(); return true`);
	await see('Send a wake-up packet to this device?');
	router(`sed -i '/ee:02/d' /tmp/dhcp.leases`);
	await waitFor('the row gone, its question with it', `return !document.body.innerText.includes('phone') && !document.querySelector('.confirm-inline')`, 20_000);
	if (router('cat /tmp/lists-sewr.log').includes('ee:02')) throw new Error('a wake went to the row that left');
	ok('a row gone takes its question with it, nothing sent');

	// --- clients: a button with a reply
	await go('/wireless', 'Wireless clients');
	await see('Acme');
	await click('Kick');
	await waitFor('its text', `return document.querySelector('.proto-text')?.value === 'kicked aa:bb:cc:dd:ee:01\\n'`);
	ok('a button\'s reply shown');
	await click('Close');
	await waitFor('the panel closed', `return !document.querySelector('.action-panel')`);
	ok('the panel closes and its text goes');

	// --- Startup: a column (not plain text as such), a button that opens a page
	await go('/services', 'rpcd');
	await see('Owner: sewr');
	await see('Owner: (not plain text)');
	await click('Its page');
	await see('The details page.');
	ok('a button opened a page, inside sewr');

	// --- routes and connections: columns (a failure said under the list)
	await go('/routes', 'Routes now');
	await see('Table name');
	await see('vpn');
	await see('main');
	// (the dev container has no connection tracking, its plugin answers
	// { missing: true } or an error: one connection stands in, so the table
	// and its package column draw)
	js(`const f = window.fetch; window.fetch = async (u, o) => {
		const r = await f(u, o);
		if (!String(o?.body).includes('conntrack')) return r;
		const b = await r.json();
		for (const x of Array.isArray(b) ? b : [b]) if (x.result?.[1]?.error || x.result?.[1]?.missing) x.result[1] = { text: 'ipv4 2 tcp 6 100 ESTABLISHED src=192.168.1.10 dst=1.1.1.1 sport=1 dport=2 src=1.1.1.1 dst=192.168.1.10 sport=2 dport=1\\n', count: 1, limit: 100, max: 65536 };
		return new Response(JSON.stringify(b), { headers: r.headers });
	}; return true`);
	await go('/connections', 'Connections');
	await see('192.168.1.10');
	await see('Broken');
	// the package column's own failure, as a slot column says it (under the table)
	await see('Broken: Can\'t load this');

	// --- above a built-in page
	await go('/firmware', 'Check for news');
	await click('Check for news');
	await see('Nothing new.');
	await waitFor('busy while the plugin says so', `return [...document.querySelectorAll('.page-extras button')].some(b => b.textContent.trim() === 'Check for news' && b.disabled) && document.body.innerText.includes('Busy')`, 9000);
	await waitFor('free again', `return [...document.querySelectorAll('.page-extras button')].some(b => b.textContent.trim() === 'Check for news' && !b.disabled)`, 12_000);
	if (!router('cat /tmp/lists-sewr.log').includes('check')) throw new Error('no check on the router');
	ok('a button above Firmware');

	// --- a page's buttons
	await go('/p/lists', 'A page\'s buttons.');
	await click('Report…');
	await waitFor('its panel', `return !!document.querySelector('.action-panel input')`);
	await click('Report');
	await see('Required');
	type('.action-panel input', 'wifi');
	await click('Report');
	await see('A note.');
	await waitFor('the text', `return document.querySelector('.proto-text')?.value === 'report on wifi\\n'`);
	ok('a panel, then a reply shown');
	await click('Close');
	await click('Suggest');
	await see('Set: Note.');
	await waitFor('the form has it', `return [...document.querySelectorAll('main input')].some(x => x.value === 'suggested')`);
	ok('a reply filled the form as an edit');
	if (router('uci -q changes lists || true').trim()) throw new Error('a fill staged something');
	ok('nothing staged');
	await openRow('two');
	await waitFor('the row open', `return [...document.querySelectorAll('main input')].some(x => x.value === 'two')`);
	js(`const i = [...document.querySelectorAll('main input')].find(x => x.value === 'two'); i.value = 'one'; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('blur')); return true`);
	await see('Already in another row of this list');
	await click('Reset');
	await sleep(500);

	// --- Interfaces: a column, a panel, a protocol's row and child buttons
	await go('/interfaces', 'Interfaces');
	await openRow('tun0');
	await see('Load: <b>9');
	await waitFor('a computed field', `return [...document.querySelectorAll('main input')].some(x => x.value === 'pub-k0')`);
	ok('a computed field in a protocol');
	await see('Modem');
	await waitFor('a modem choice', `return [...document.querySelectorAll('option')].some(o => o.textContent === 'First modem')`);
	ok('choices from a source');
	await click('Reconnect');
	await see('Reconnect this tunnel?');
	await confirm('Reconnect');
	await see('Reconnecting.');
	if (!router('cat /tmp/lists-sewr.log').includes('reconnect tun0')) throw new Error('no reconnect');
	ok('a row\'s own button, with the row\'s name');
	await see('Peers');
	await openRow('One');
	await click('Fill it');
	await see('Set: Weight.');
	await waitFor('the field has it', `return [...document.querySelectorAll('main input')].some(x => x.value === 'w-p1')`);
	ok('a child row\'s fill');
	await see('Not ready yet.');
	await click('Reset');
	await sleep(500);
	router('touch /tmp/lists-ready');
	await go('/routes', 'Routes now');
	await go('/interfaces', 'tun0');
	await openRow('tun0');
	await click('Probe…');
	await waitFor('its panel, its defaults', `return [...document.querySelectorAll('.action-panel input')].some(x => x.value === 'tun0')`);
	ok('a list\'s panel with the row\'s value, once what it needs is there');
	type('.action-panel input', '7');
	await click('Probe');
	await see('It has no carrier.');
	if (!router('cat /tmp/lists-sewr.log').includes('probe tun0 7')) throw new Error('no probe');
	await click('Close');

	// --- Wireless: what section.fields adds
	await go('/wireless/settings', 'Networks');
	await openRow('fixture');
	await see('Tag');
	await click('Generate');
	await waitFor('Generate filled', `return [...document.querySelectorAll('main input')].some(x => x.value === 'generated')`);
	await waitFor('an uplink choice', `return [...document.querySelectorAll('option')].some(o => o.textContent === 'Second modem')`);
	await waitFor('a computed field', `return [...document.querySelectorAll('main input')].some(x => x.value === 'pub-generated')`, 8000);
	ok('Generate, a computed field and choices from a source in section.fields');
	js(`const i = [...document.querySelectorAll('main input')].find(x => x.value === 'generated'); i.value = 'taken'; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('blur')); return true`);
	await see('Already in another row of this list');
	await click('Reset');
	await sleep(500);

	// --- a narrow screen
	ab(['set', 'viewport', '390', '800']);
	await go('/dhcp?tab=leases', 'Active DHCPv4 leases');
	await see('Acme');
	await waitFor('no sideways scroll', `return document.documentElement.scrollWidth <= document.documentElement.clientWidth`);
	ok('no sideways scroll at 390 px');
	ab(['set', 'viewport', '1280', '800']);
	ab(['close']);

	// --- a login that only reads: columns, no buttons
	session = `${session}-r`;
	await signIn('lreader');
	await go('/dhcp?tab=leases', 'Active DHCPv4 leases');
	await see('Acme');
	if (js(has('Wake'))) throw new Error('a read-only login has Wake');
	ok('a read-only login: the column, not the button');
	await go('/services', 'rpcd');
	await see('Owner: sewr');
	ab(['close']);
}

const putBack = () => router('mv /tmp/dhcp.leases.e2e /tmp/dhcp.leases; rm -f /tmp/lists-ready /tmp/lists-busy; uci revert network; uci revert lists; uci revert wireless; true');

main().then(() => {
	putBack();
	console.log('all good');
}, e => {
	putBack();
	console.log(`FAIL ${(e as Error).message}`);
	try {
		ab(['screenshot', '/tmp/lists-failed.png']);
		ab(['close']);
	} catch { /* gone */ }
	process.exit(1);
});
