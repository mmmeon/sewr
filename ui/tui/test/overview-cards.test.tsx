// Packages' cards on the terminal's Overview (the status.card slot): core's
// fixture and speedtest-monitor's own definition against core's fake
// router: where they go, what shows while a source loads or fails, nothing
// for an account without access, what a source says never reaching the
// terminal as it came, and the rows the page has.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { accessKey, extGuardsNeeds, extListNeeds, type ExtShared, pluginPageChecks } from '@sewr/core';
import { router } from '../../core/test/router.ts';
import { menuPage } from '../../core/test/ext-helpers.ts';
import { Keys } from '../src/keys.ts';
import { views } from '../src/pages.ts';
import { PluginPageView } from '../src/plugin-page.tsx';
import { KEY, styled, terminal } from './terminal.ts';
import { viewProps } from './view.ts';

const CARD = readFileSync(new URL('../../core/test/fixtures/card.json', import.meta.url), 'utf8');
const SPEEDTEST = readFileSync(new URL('../../../packages/sewr-def-speedtest-monitor/root/usr/share/sewr/ext.d/speedtest-monitor.json', import.meta.url), 'utf8');
const LATEST = [
	'# ts method trigger server status family device dl_bps ul_bps ping_ms jitter_ms ping_dl_ms ping_ul_ms bytes bg_bytes cpu_pct sqm duration streams retrans run_s ip isp name',
	'1791200000\tlibrespeed\tscheduled\thttps://speed.example/backend\tok\t4\twan\t94500000\t38200000\t11.20\t0.85\t35.10\t48.00\t165000000\t120000\t42\toff\t10\t1\t\t27\t203.0.113.7\tExample ISP\tExample, Town (Host)',
	'1791230000\tiperf3\tmanual\tiperf.example.net:5202\tok\t6\twan\t310000000\t120000000\t8.40\t\t20.00\t25.50\t512000000\t0\t91\toff\t10\t1\t17\t25\t\t\t',
	'',
].join('\n');

const ext = (): ExtShared => ({ list: null, files: new Map(), access: new Map([...extListNeeds, ...extGuardsNeeds].map(c => [accessKey(c), true])), newer: 'a newer sewr terminal is needed for it' });

// a router listing these definitions: found by the page's own check
function withCards(text: Record<string, string>, over: Record<string, unknown> = {}, access: (p: { object: string }) => boolean = () => true) {
	return router({
		'sewr-ext.list': { result: [0, { files: Object.entries(text).map(([name, t]) => ({ name, key: '1', text: t })), version: 'dev' }] },
		'sewr-ext.guards': (p: { guards: unknown[] }) => ({ result: [0, { answers: p.guards.map(() => true) }] }),
		'session.access': (p: { object: string }) => ({ result: [0, { access: access(p) }] }),
		...over,
	});
}

function page(r: ReturnType<typeof router>, size = { columns: 110, rows: 60 }) {
	const View = views['/'];
	return terminal(<View {...viewProps(r.ubus, { width: size.columns - 2, height: size.rows - 8, ext: ext() })} />, size);
}

test('a chart\'s note under it, as on a page', async () => {
	const d = JSON.parse(CARD);
	d.contribute[1].blocks[1].note = 'Counted once a run.';
	const now = Math.floor(Date.now() / 1000);
	const r = withCards({ 'card.json': JSON.stringify(d) }, { 'tool.status': { result: [0, { state: 'ok' }] }, 'file.exec': { result: [0, { code: 0, stdout: `${now - 100}\tone\t1\n` }] } });
	const t = page(r, { columns: 110, rows: 70 });
	try {
		await t.until('Counted once a run.');
	} finally {
		t.unmount();
	}
});

test('a card\'s table with a row state: the row marked (✗, !) and in its colour, the rest lined up', () => styled(async () => {
	const d = JSON.parse(CARD);
	d.contribute[1].blocks[0].state = { field: 'name', problem: ['bad'], warning: ['slow'] };
	const r = withCards({ 'card.json': JSON.stringify(d) }, { 'tool.status': { result: [0, { state: 'ok' }] }, 'file.exec': { result: [0, { code: 0, stdout: '100\tone\t1\n200\tbad\t2\n300\tslow\t3\n' }] } });
	const t = page(r, { columns: 110, rows: 70 });
	try {
		const f = await t.until('slow');
		assert.match(f, / {2}Name +Value/);
		assert.match(f, / {2}one +1/);
		assert.match(f, /✗ bad +2/);
		assert.match(f, /! slow +3/);
		assert.match(t.raw(), /\x1b\[31m✗ bad/);
		assert.match(t.raw(), /\x1b\[33m! slow/);
	} finally {
		t.unmount();
	}
}));

test('a page\'s error and a button\'s stderr never reach the terminal as they came', async () => {
	const def = {
		sewr: 2, id: 'evil',
		sources: { s: { object: 'tool', method: 'status', parse: { as: 'json', from: 'stdout' } } },
		actions: { go: { label: 'Go', call: { object: 'file', method: 'exec', params: { command: '/usr/bin/tool', params: ['go'] } } } },
		contribute: [{ slot: 'menu', title: 'Evil', blocks: [{ type: 'values', source: 's', items: [{ label: 'A', field: 'a' }] }, { type: 'actions', actions: ['go'] }] }],
	};
	const page_ = menuPage('evil.json', def);
	const r = router({
		'tool.status': { error: { code: -32601, message: 'x\u001b]0;owned\u0007' } },
		'file.exec': { result: [0, { code: 1, stderr: 'y\u001b]0;owned\u0007\n' }] },
	});
	const answers = new Map(pluginPageChecks(page_).map(c => [accessKey(c), true]));
	const t = terminal(
		<Keys.Provider value={{ gate: { modal: false, captured: false }, capture: () => {}, ask: () => () => {} }}>
			<PluginPageView {...viewProps(r.ubus, { width: 98, height: 30 })} page={page_} answers={answers} />
		</Keys.Provider>,
		{ columns: 100, rows: 40 },
	);
	try {
		await t.until('(not plain text)');
		assert.ok(!t.raw().includes('owned'));
		await t.press(KEY.down, KEY.enter);
		await t.until(/Failed \(exit status 1\): \(not plain text\)/);
		assert.ok(!t.raw().includes('owned'));
	} finally {
		t.unmount();
	}
});

const exec = (stdout: string) => ({ 'file.exec': { result: [0, { code: 0, stdout }] } });

test('speedtest-monitor\'s card under the built-in ones: the newest of each method; an account without access has none', async () => {
	const r = withCards({ 'speedtest-monitor.json': SPEEDTEST }, exec(LATEST));
	const t = page(r);
	try {
		const f = await t.until('LibreSpeed');
		assert.ok(f.indexOf('DHCP leases') < f.indexOf('Speed test'));
		assert.match(f, /Method +Result +Download +Upload +Idle latency/);
		// the time whole, however this host's locale writes it
		assert.ok(f.includes(`LibreSpeed · ${new Date(1791200000 * 1000).toLocaleString()}`));
		assert.match(f, /iperf3 ·[^\n]*OK +310 Mbit\/s +120 Mbit\/s +8\.4 ms/);
		assert.match(f, /LibreSpeed ·[^\n]*OK +94\.5 Mbit\/s +38\.2 Mbit\/s +11\.2 ms · ± 0\.8 ms/);
		// the Overview's own request first, without the card's call; its source in one after
		const at = r.requests.findIndex(q => q.includes('file.exec'));
		assert.ok(at > 0);
		assert.ok(!r.requests[0].includes('file.exec'));
		assert.equal(r.requests.filter(q => q.includes('file.exec')).length, 1);
	} finally {
		t.unmount();
	}
	const no = withCards({ 'speedtest-monitor.json': SPEEDTEST }, exec(LATEST), p => !p.object.startsWith('/usr/bin/speedtest-monitor') && p.object !== 'file');
	const t2 = page(no);
	try {
		const f = await t2.until('DHCP leases');
		await new Promise(res => setTimeout(res, 60));
		assert.doesNotMatch(t2.frame(), /Speed test/);
		assert.doesNotMatch(f, /isn't shown/);
		assert.equal(no.requests.flat().filter(c => c === 'file.exec').length, 0);
	} finally {
		t2.unmount();
	}
});

test('no results yet: the card\'s words; a card before the built-in ones by its order', async () => {
	const r = withCards({ 'speedtest-monitor.json': SPEEDTEST, 'card.json': CARD }, {
		'file.exec': { result: [0, { code: 0 }] }, 'tool.status': { result: [0, { state: 'running' }] },
	});
	const t = page(r);
	try {
		const f = await t.until('No results yet.');
		// above the built-in cards, the System facts too, as on the web
		assert.ok(f.indexOf('Tool') < f.indexOf('Model'));
		assert.match(f, /State +running\n\nModel/);
		assert.match(f, /Before the built-in cards\./);
		assert.match(f, /State +running/);
		assert.match(f, /Runs\n/);
		assert.match(f, /No runs\./);
	} finally {
		t.unmount();
	}
});

test('loading, then what failed at the block, the rest of the Overview as it was; r asks again', async () => {
	let answer: (() => void) | undefined;
	const r = withCards({ 'card.json': CARD }, { 'tool.status': { result: [4] }, 'file.exec': { result: [0, { code: 0, stdout: '100\tone\t1\n' }] } });
	const hold = { on: true };
	const made = r.ubus.with.bind(r.ubus);
	r.ubus.with = o => {
		const u = made(o), batch = u.batch.bind(u);
		u.batch = (async (calls: Parameters<typeof batch>[0]) => {
			if (hold.on && calls.some(c => c.object === 'tool')) await new Promise<void>(res => (answer = res));
			return batch(calls);
		}) as typeof u.batch;
		return u;
	};
	const t = page(r);
	try {
		let f = await t.until(/Tool[\s\S]*Loading…/);
		assert.match(f, /Interfaces/);
		hold.on = false;
		answer!();
		f = await t.until('Can\'t load this:');
		assert.match(f, /DHCP leases/);
		const n = r.requests.flat().filter(c => c === 'tool.status').length;
		await t.press('r');
		await t.until(() => r.requests.flat().filter(c => c === 'tool.status').length > n);
		assert.ok(r.requests.filter(q => q.includes('sewr-ext.list')).length >= 2, 'a reload checks again');
	} finally {
		t.unmount();
	}
});

test('what a source says that isn\'t plain text never reaches the terminal', async () => {
	const evil = '1791230000\tiperf3\tmanual\tx\t\x1b]0;owned\x07\x1b[2J\t6\twan\t\x9b31m\t120\t8\t\t\t\t\t\t\t\t\t\t\t\t\t\t\n';
	const r = withCards({ 'speedtest-monitor.json': SPEEDTEST }, exec(`${LATEST.split('\n')[0]}\n${evil}`));
	const t = page(r);
	try {
		await t.until('(not plain text)');
		assert.ok(!t.raw().includes('owned'));
		assert.ok(!t.raw().includes('\x07'));
		assert.ok(!t.raw().includes('\x9b'));
		assert.ok(!t.raw().includes('\x1b]0'));
		assert.ok(!t.raw().includes('\x1b[2J'));
	} finally {
		t.unmount();
	}
});

test('on a short terminal the leases keep their rows, the cards are cut short and say so', async () => {
	const r = withCards({ 'card.json': CARD, 'speedtest-monitor.json': SPEEDTEST }, { ...exec(LATEST), 'tool.status': { result: [0, { state: 'ok' }] } });
	const t = page(r, { columns: 100, rows: 34 });
	try {
		const f = await t.until(/… \d+ more/);
		assert.match(f, /DHCP leases/);
		assert.match(f, /laptop/);
		assert.match(f, /requests?, \d+ ms/, 'the footer stays');
	} finally {
		t.unmount();
	}
});

test('a chart in a card, in braille; one left out is a line', async () => {
	const now = Math.floor(Date.now() / 1000);
	const later = JSON.stringify({ sewr: 2, id: 'later', contribute: [{ slot: 'status.card', id: 'c', title: 'L', blocks: [{ type: 'gauge', text: 'x' }] }] });
	const r = withCards({ 'card.json': CARD, 'later.json': later }, { 'tool.status': { result: [0, { state: 'ok' }] }, ...exec(`${now - 100}\tone\t1\n${now - 50}\ttwo\t2\n`) });
	const t = page(r, { columns: 110, rows: 70 });
	try {
		const f = await t.until(/[⠁-⣿]/);
		assert.match(f, /● Value/);
		await t.until(/An addition from \/usr\/share\/sewr\/ext\.d\/later\.json isn't shown/);
	} finally {
		t.unmount();
	}
});
