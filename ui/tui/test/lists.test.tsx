// What packages add to the built-in pages in the terminal, with the fixture
// package (core/test/fixtures/lists.json): a list's column with its own, a
// row's button in a row opened with Enter, asked first, a value from the
// router drawn as text; a page's button with a panel; a button above a page.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
	accessKey, ANONYMOUS_SID, checkExtensions, type Contribution, extGuardsNeeds, extListNeeds, type ExtShared, pageChecks, PAGES, pluginPageChecks, type PluginPage, rebootNeeds, type Session, type SlotList, syncNeeds,
} from '@sewr/core';
import { router, uciRouter } from '../../core/test/router.ts';
import { Live } from '../src/hooks.ts';
import { Keys, type Question } from '../src/keys.ts';
import { PageButtons } from '../src/page-buttons.tsx';
import { views } from '../src/pages.ts';
import { PluginPageView } from '../src/plugin-page.tsx';
import { Shell } from '../src/shell.tsx';
import { KEY, terminal } from './terminal.ts';
import { viewProps } from './view.ts';

const TEXT = readFileSync(new URL('../../core/test/fixtures/lists.json', import.meta.url), 'utf8');

function shared(may: (k: string) => boolean = () => true, text = TEXT, name = 'lists.json'): ExtShared {
	const ext = checkExtensions([{ name, key: '1', text }]);
	const contributions = ext.definitions[0].contributions;
	const access = new Map(contributions.flatMap((c: Contribution) => c.checks).map(c => [accessKey(c), may(accessKey(c))]));
	const list: SlotList = { ext, guards: new Map([['ubus:lists-sewr', true], ['ubus:rows-sewr', true]]) as SlotList['guards'], access, key: 'k', visible: new Set(['/p/lists', '/p/lists/details']) };
	return { list, files: new Map(), access: new Map(), newer: 'a newer sewr terminal may know it' };
}
const keysOf = (ask: (q: Question) => void) => ({ gate: { modal: false, captured: false }, capture: () => {}, ask: (q: Question) => (ask(q), () => {}) });
const stations = { 'iwinfo.devices': { result: [0, { devices: ['wlan0'] }] }, 'iwinfo.info': { result: [0, { ssid: 'x', mode: 'Master', hwmodes: ['n'] }] }, 'iwinfo.assoclist': { result: [0, { results: [{ mac: 'AA:BB:CC:DD:EE:01', signal: -60, rx: { rate: 1000 }, tx: { rate: 1000 } }] }] } };
const fixture = (more: object = {}) => ({
	'lists-sewr.get_vendors': { result: [0, { vendors: [{ mac: 'aa:bb:cc:dd:ee:01', vendor: 'Acme\u001b[31m' }] }] },
	'lists-sewr.get_services': { result: [0, { services: [{ name: 'rpcd', owner: 'sewr' }] }] },
	'lists-sewr.kick': { result: [0, { text: 'kicked\n', name: 'kick.txt' }] }, ...more,
});
const tick = (ms = 30) => new Promise(r => setTimeout(r, ms));

test('wireless clients: a column, what isn\'t plain text as such, a button in a row opened with Enter, its reply shown', async () => {
	const r = router({ ...stations, ...fixture() });
	const View = views['/wireless'];
	const t = terminal(<Keys.Provider value={keysOf(() => {})}><View {...viewProps(r.ubus, { width: 110, height: 30, ext: shared() })} /></Keys.Provider>, { columns: 112, rows: 34 });
	await t.until('Vendor');
	await t.until('(not plain text)');
	assert.equal(t.raw().includes('\u001b[31mevil'), false);
	await t.until(/enter open/);
	await tick();
	await t.press(KEY.enter);
	await t.until('Kick');
	await t.press(KEY.down);
	await t.press(KEY.enter);
	await t.until('kicked');
	assert.ok(r.calls.includes('lists-sewr.kick'));
	t.unmount();
});

test('a read-only login: the column, no button, and the list as it was', async () => {
	const r = router({ ...stations, ...fixture() });
	const View = views['/wireless'];
	const t = terminal(<Keys.Provider value={keysOf(() => {})}><View {...viewProps(r.ubus, { width: 110, height: 30, ext: shared(k => !k.includes('kick')) })} /></Keys.Provider>, { columns: 112, rows: 34 });
	await t.until('Vendor');
	await t.press(KEY.enter);
	await tick();
	assert.equal(t.frame().includes('Kick'), false);
	t.unmount();
});

test('a page with no extension: no request more than its own', async () => {
	const r = router({ ...stations });
	const View = views['/wireless'];
	const t = terminal(<Keys.Provider value={keysOf(() => {})}><View {...viewProps(r.ubus, { width: 110, height: 30 })} /></Keys.Provider>, { columns: 112, rows: 34 });
	await t.until(() => r.calls.includes('iwinfo.assoclist'));
	await tick(50);
	assert.equal(r.calls.some(c => c.startsWith('sewr-ext') || c.startsWith('lists-sewr')), false);
	t.unmount();
});

test('Startup: a column in the row, a button that opens a page', async () => {
	const r = uciRouter();
	const opened: string[] = [];
	r.override = c => (fixture() as Record<string, object>)[`${c.object}.${c.method}`] ?? (c.object === 'rc' && c.method === 'list' ? { result: [0, { rpcd: { enabled: true, start: 12 } }] } : undefined);
	const View = views['/services'];
	const t = terminal(<Keys.Provider value={keysOf(() => {})}><View {...viewProps(r.ubus, { width: 100, height: 30, ext: shared(), open: (p: string) => void opened.push(p) })} /></Keys.Provider>, { columns: 102, rows: 34 });
	await t.until('sewr');
	await t.press(KEY.enter);
	await t.until('Its page');
	for (let i = 0; i < 8 && !opened.length; i++) {
		await t.press(KEY.down);
		await tick(10);
		await t.press(KEY.enter);
		await tick(10);
	}
	assert.deepEqual(opened, ['/p/lists/details']);
	t.unmount();
});

test('a button above a page: in the page\'s place, what it says shows', async () => {
	const r = router({ 'lists-sewr.get_busy': { result: [0, { rows: [] }] }, 'lists-sewr.check': { result: [0, { ok: true }] } });
	let has = false;
	const t = terminal(<Keys.Provider value={keysOf(() => {})}><PageButtons {...viewProps(r.ubus, { width: 80, height: 20, ext: shared() })} path="/firmware" show={true} has={h => { has = h; }} onClose={() => {}} /></Keys.Provider>, { columns: 82, rows: 24 });
	await t.until('Check for news');
	await t.until(() => has);
	await tick();
	await t.press(KEY.enter);
	await t.until(() => r.calls.includes('lists-sewr.check'));
	await t.until('Nothing new.');
	t.unmount();
	let nothing = true;
	const u = terminal(<Keys.Provider value={keysOf(() => {})}><PageButtons {...viewProps(r.ubus, { width: 80, height: 20, ext: shared() })} path="/backup" show={false} has={h => { if (h) nothing = false; }} onClose={() => {}} /></Keys.Provider>, { columns: 82, rows: 24 });
	await tick();
	assert.equal(nothing, true);
	u.unmount();
});

const SHELL_DEF = JSON.stringify({ sewr: 2, id: 'pa', guards: { p: { ubus: 'pa-sewr' } },
	actions: { go: { label: 'To its page', open: '' }, act: { label: 'Do it', call: { object: 'pa-sewr', method: 'do_it' } } },
	contribute: [
		{ slot: 'page.action', when: ['p'], page: '/services', action: 'go' },
		{ slot: 'menu', when: ['p'], title: 'Pa page', blocks: [{ type: 'text', text: 'hello from pa' }, { type: 'actions', actions: ['act'] }] },
	] });

async function shellOn(hook: (t: ReturnType<typeof terminal>) => Promise<void>, staged = 0) {
	const r = uciRouter(Date.now, { system: [{ '.anonymous': true, '.type': 'system', '.name': 'c', hostname: 'OpenWrt' }] } as never);
	for (let i = 0; i < staged; i++) r.staged.push(['system', 'set', 'c', `opt${i}`, `v${i}`]);
	for (const c of [...pageChecks(PAGES), ...rebootNeeds, ...syncNeeds, ...extListNeeds, ...extGuardsNeeds, { scope: 'ubus', object: 'pa-sewr', function: 'do_it' }]) r.grants.add(accessKey(c as never));
	r.override = (c: { object: string; method: string; params: any }) => (c.object === 'sewr-ext' && c.method === 'list' ? { result: [0, { files: [{ name: 'pa.json', key: '1', text: SHELL_DEF }], version: 'dev' }] }
		: c.object === 'sewr-ext' && c.method === 'guards' ? { result: [0, { answers: c.params.guards.map(() => true) }] } : undefined);
	const session: Session = { sid: ANONYMOUS_SID, username: 'root', expires: 3600 };
	const t = terminal(<Shell ubus={r.ubus} origin="https://192.0.2.1" session={session} intervalMs={60_000} onQuit={() => {}} />, { columns: 110, rows: 44 });
	try {
		await t.until(/Status\s+Network\s+System/);
		await t.press('g');
		await t.until('Startup');
		for (let i = 0; i < 19; i++) await t.press(KEY.down);
		await t.press(KEY.enter);
		await t.until('this page\'s buttons');
		await hook(t);
	} finally {
		t.unmount();
	}
}

test('the shell: B opens a page\'s buttons, Escape goes back and the keys are the page\'s again', () => shellOn(async t => {
	await t.press('B');
	await t.until('To its page');
	await t.press(KEY.escape);
	await t.until(f => !f.includes('To its page') && f.includes('this page\'s buttons'));
	await t.press('g');
	await t.until('Scheduled tasks');
}));

test('the shell: B over the bar\'s open list: the frame whole, the buttons there', () => shellOn(async t => {
	await t.press('L');
	await t.until('hide the list');
	await t.press('B');
	await t.until('To its page');
	await tick(100);
	const lines = t.frame().split('\n');
	assert.match(lines[0], /· root$/, t.frame());
	const buttons = lines.findIndex(l => /To its page/.test(l)), border = lines.findIndex(l => /^\s*─{10}/.test(l));
	assert.ok(buttons > 0 && border > buttons, `the buttons above the bar:\n${t.frame()}`);
	assert.ok(lines.some(l => /esc back/.test(l)) && lines.some(l => /60 unapplied changes/.test(l)), t.frame());
	assert.ok(lines.length < 44, t.frame());
}, 60));

test('the shell: a button that opens a page goes there, and the keys work', () => shellOn(async t => {
	await t.press('B');
	await t.until('To its page');
	await tick();
	await t.press(KEY.enter);
	await t.until('hello from pa');
	await tick();
	await t.press('g');
	await t.until('Scheduled tasks');
}));

test('a question on a row gone is taken back', async () => {
	const taken: string[] = [];
	let rows: unknown[] = [{ mac: 'AA:BB:CC:DD:EE:01', signal: -60, rx: { rate: 1000 }, tx: { rate: 1000 } }];
	const d = JSON.parse(TEXT);
	d.actions.kick.confirm = 'Kick it?';
	const ext = shared(undefined, JSON.stringify(d));
	const r = router({ ...stations, 'iwinfo.assoclist': () => ({ result: [0, { results: rows }] }), ...fixture() });
	const View = views['/wireless'];
	const keys = { gate: { modal: false, captured: false }, capture: () => {}, ask: () => () => { taken.push('back'); } };
	const t = terminal(<Keys.Provider value={keys}><View {...viewProps(r.ubus, { width: 110, height: 30, ext, intervalMs: 40 })} /></Keys.Provider>, { columns: 112, rows: 34 });
	await t.until('enter open');
	await tick();
	await t.press(KEY.enter);
	await t.until('Kick');
	await t.press(KEY.down);
	await t.press(KEY.enter);
	rows = [];
	await t.until(() => taken.length > 0, 3000);
	assert.equal(r.calls.includes('lists-sewr.kick'), false);
	t.unmount();
});

test('what a button said stays after its row and the list went', async () => {
	let rows: unknown[] = [{ mac: 'AA:BB:CC:DD:EE:01', signal: -60, rx: { rate: 1000 }, tx: { rate: 1000 } }];
	const d = JSON.parse(TEXT);
	delete d.actions.kick.reply;
	d.actions.kick.done = 'Kicked it.';
	const r = router({ ...stations, 'iwinfo.assoclist': () => ({ result: [0, { results: rows }] }), ...fixture({ 'lists-sewr.kick': () => { rows = []; return { result: [0, {}] }; } }) });
	const View = views['/wireless'];
	const t = terminal(<Keys.Provider value={keysOf(() => {})}><View {...viewProps(r.ubus, { width: 110, height: 30, ext: shared(undefined, JSON.stringify(d)), intervalMs: 40 })} /></Keys.Provider>, { columns: 112, rows: 34 });
	await t.until('enter open');
	await tick();
	await t.press(KEY.enter);
	await t.until('Kick');
	await t.press(KEY.down);
	await t.press(KEY.enter);
	await t.until('Kicked it.', 3000);
	await t.until('No clients');
	t.unmount();
});

test('a page\'s button with a panel: asked before the call', async () => {
	const ext = shared();
	const page = ext.list!.ext.definitions[0].contributions.find(c => c.slot === 'menu')!.value as PluginPage;
	const r = uciRouter(Date.now, { lists: [{ '.name': 'main', '.type': 'main', '.anonymous': false, name: 'x' }] } as never);
	r.override = c => (c.method === 'report' ? { result: [0, { text: 'the report\n', name: 'report.txt' }] } : undefined);
	const answers = new Map(pluginPageChecks(page).map(c => [accessKey(c), true]));
	const t = terminal(<Keys.Provider value={keysOf(() => {})}><PluginPageView {...viewProps(r.ubus, { width: 90, height: 40, ext })} page={page} answers={answers} /></Keys.Provider>, { columns: 92, rows: 44 });
	await t.until('Report');
	await tick();
	await t.press(KEY.enter);
	await t.until('Topic');
	assert.equal(r.calls.includes('lists-sewr.report'), false);
	t.unmount();
});

test('what a button said of a row gone goes after 30 s, on a list that doesn\'t change', async ctx => {
	ctx.mock.timers.enable({ apis: ['setInterval'] });
	let rows: unknown[] = [{ mac: 'AA:BB:CC:DD:EE:01', signal: -60, rx: { rate: 1000 }, tx: { rate: 1000 } }];
	const d = JSON.parse(TEXT);
	delete d.actions.kick.reply;
	d.actions.kick.done = 'Kicked it.';
	const r = router({ ...stations, 'iwinfo.assoclist': () => ({ result: [0, { results: rows }] }), ...fixture({ 'lists-sewr.kick': () => { rows = []; return { result: [0, {}] }; } }) });
	const View = views['/wireless'];
	const t = terminal(<Keys.Provider value={keysOf(() => {})}><View {...viewProps(r.ubus, { width: 110, height: 30, ext: shared(undefined, JSON.stringify(d)), intervalMs: 40 })} /></Keys.Provider>, { columns: 112, rows: 34 });
	await t.until('enter open');
	await tick();
	await t.press(KEY.enter);
	await t.until('Kick');
	await t.press(KEY.down);
	await t.press(KEY.enter);
	await t.until('No clients');
	await t.until('Kicked it.');
	ctx.mock.timers.tick(25_000);
	await tick();
	assert.ok(t.frame().includes('Kicked it.'), 'still there at 25 s');
	ctx.mock.timers.tick(10_000);
	await t.until(f => !f.includes('Kicked it.'));
	t.unmount();
});

const NETWORK = [
	{ '.name': 'lan', '.type': 'interface', '.anonymous': false, proto: 'static' },
	{ '.name': 'tun0', '.type': 'interface', '.anonymous': false, proto: 'listp', listkey: 'k0' },
];
const ROWS = readFileSync(new URL('../../core/test/fixtures/rows.json', import.meta.url), 'utf8');
function network(answers: Record<string, unknown>) {
	const r = uciRouter(Date.now, { network: NETWORK, firewall: [], wireless: [], dhcp: [] } as never);
	r.override = c => {
		const a = answers[`${c.object}.${c.method}`];
		return typeof a === 'function' ? a(c.params) : a as object | undefined;
	};
	return r;
}
const counts = (r: { calls: string[] }, c: string) => r.calls.filter(x => x === c).length;
const interfacesOf = (r: ReturnType<typeof network>, ext: ExtShared, ask: (q: Question) => void, taken?: () => void) => {
	const View = views['/interfaces'];
	const keys = { gate: { modal: false, captured: false }, capture: () => {}, ask: (q: Question) => (ask(q), taken ?? (() => {})) };
	return terminal(<Keys.Provider value={keys}><View {...viewProps(r.ubus, { width: 110, height: 40, ext })} /></Keys.Provider>, { columns: 112, rows: 44 });
};

test('Interfaces: a row\'s button loads its refresh again, from its own file', async () => {
	const r = network({ 'rows-sewr.get_busy': { result: [0, { rows: [] }] }, 'rows-sewr.get_modems': { result: [0, { modems: [] }] }, 'rows-sewr.reconnect': { result: [0, {}] }, 'rows-sewr.get_public': { result: [0, { public: 'p' }] } });
	const qs: Question[] = [];
	const t = interfacesOf(r, shared(undefined, ROWS, 'rows.json'), q => qs.push(q));
	await t.until('tun0');
	await t.until(() => counts(r, 'rows-sewr.get_busy') > 0);
	await tick();
	await t.press(KEY.down);
	await t.press(KEY.enter);
	await t.until('Reconnect');
	for (let i = 0; i < 12 && !qs.length; i++) {
		await t.press(KEY.down);
		await t.press(KEY.enter);
		await tick(10);
		if (!qs.length && !/Reconnect/.test(t.frame())) break;
	}
	assert.equal(qs.length, 1, t.frame());
	const before = counts(r, 'rows-sewr.get_busy');
	qs[0].onYes();
	await t.until(() => counts(r, 'rows-sewr.reconnect') === 1);
	await t.until(() => counts(r, 'rows-sewr.get_busy') > before);
	t.unmount();
});

test('Interfaces: a question on a row that\'s removed is taken back', async () => {
	const r = network({ 'rows-sewr.get_busy': { result: [0, { rows: [] }] }, 'rows-sewr.get_modems': { result: [0, { modems: [] }] }, 'rows-sewr.get_public': { result: [0, { public: 'p' }] } });
	const qs: Question[] = [];
	let taken = 0;
	const t = interfacesOf(r, shared(undefined, ROWS, 'rows.json'), q => qs.push(q), () => { taken++; });
	await t.until('tun0');
	await t.until(() => counts(r, 'rows-sewr.get_busy') > 0);
	await tick();
	await t.press(KEY.down);
	await t.press(KEY.enter);
	await t.until('Reconnect');
	let moved = 0;
	for (; moved < 12 && !qs.length; moved++) {
		await t.press(KEY.down);
		await t.press(KEY.enter);
		await tick(10);
	}
	assert.equal(qs.length, 1);
	assert.equal(taken, 0);
	await t.press('d');
	await t.until(() => taken === 1);
	t.unmount();
});

for (const [path, call, more] of [
	['/interfaces', 'lists-sewr.get_ifstate', { 'lists-sewr.get_ifstate': { result: [0, { interfaces: [] }] } }],
	['/dhcp', 'lists-sewr.get_vendors', { 'lists-sewr.get_vendors': { result: [0, { vendors: [] }] } }],
	['/routes', 'lists-sewr.get_tables', { 'lists-sewr.get_tables': { result: [0, { tables: [] }] }, 'network.interface.dump': { result: [0, { interface: [] }] } }],
] as const) test(`${path}: r loads what packages added again`, async () => {
	const r = network(more);
	const View = views[path];
	const t = terminal(<Keys.Provider value={keysOf(() => {})}><View {...viewProps(r.ubus, { width: 110, height: 40, ext: shared() })} /></Keys.Provider>, { columns: 112, rows: 44 });
	await t.until(() => counts(r, call) > 0);
	await tick();
	// (DHCP's leases are on the second tab: r reloads them only there)
	if (path === '/dhcp') {
		await t.press('t');
		await tick();
	}
	const before = counts(r, call);
	await t.press('r');
	await t.until(() => counts(r, call) > before);
	t.unmount();
});

test('Wireless: a section\'s sources wait for the router, as the shell says', async () => {
	const fns = new Set<() => void>();
	let reachable = false;
	const live = { getState: () => ({ reachable }), subscribe: (f: () => void) => { fns.add(f); return () => fns.delete(f); } };
	const r = network({ 'rows-sewr.get_modems': { result: [0, { modems: [] }] } });
	const View = views['/wireless/settings'];
	const t = terminal(<Live.Provider value={live as never}><Keys.Provider value={keysOf(() => {})}><View {...viewProps(r.ubus, { width: 110, height: 40, ext: shared(undefined, ROWS, 'rows.json') })} /></Keys.Provider></Live.Provider>, { columns: 112, rows: 44 });
	await tick(120);
	assert.equal(counts(r, 'rows-sewr.get_modems'), 0);
	reachable = true;
	fns.forEach(f => (f as (s: object) => void)(live.getState()));
	await t.until(() => counts(r, 'rows-sewr.get_modems') > 0);
	t.unmount();
});
