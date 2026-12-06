// The Kernel log as sewr's own definition (docs/extensions.md, step 8 item
// 9; core/src/built-in-defs.ts KERNEL_LOG): what the code page it replaced
// was tested for (its loader's call and why not, the filter, the least
// severity, the tones, the times, a control character as �), now through
// the definition as the shells show it (PluginPageData, as both clients
// draw it), sewr-monitor's dmesg reply read by dmesgRows.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { accessKey } from '../src/client.ts';
import { BUILT_IN_DEFINITIONS, builtInChecks, builtInPolled, checkBuiltIns, dmesgRows } from '../src/built-in-defs.ts';
import { kernelLogNeeds } from '../src/page-access.ts';
import { PAGES } from '../src/pages.ts';
import { allBlocks, type Block, pluginPageChecks, type Row } from '../src/plugin-page.ts';
import { cellText, PluginPageData, rowSeverity, sourceErrorText } from '../src/views/plugin-page.ts';
import * as proc from './proc.ts';
import { denied, endpoint, notFound } from './router.ts';
import { unkeyed } from './ext-helpers.ts';

type Table = Extract<Block, { type: 'table' }>;
const built = () => checkBuiltIns().find(b => b.info.path === '/kernel-log')!;
const flush = async () => {
	for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r));
};

// the page's clock (s), so the times are known: the reply's less each age
// (local noon, so a line a few minutes old is on the reply's day)
const AT = new Date(2027, 0, 15, 12, 0, 0).getTime();
// a time as the Time column draws it: of day, the reply's day
const shownTime = (ms: number) => new Date(ms).toLocaleTimeString();
// sewr-monitor dmesg's reply: busybox dmesg -r (proc.ts's: six lines, one
// with a continuation line) and the uptime read with it
const REPLY = { text: proc.dmesg, uptime: '400.00 300.00\n' };

function pageData(reply: () => object = () => ({ result: [0, REPLY] }), access?: Map<string, boolean>) {
	const { page } = built();
	const r = endpoint(c => (c.object === 'sewr-monitor' && c.method === 'dmesg' ? reply() : undefined));
	let expired = 0;
	const d = new PluginPageData(r.ubus, page, access ?? new Map(pluginPageChecks(page).map(c => [accessKey(c), true])), undefined, { now: () => AT / 1000 });
	d.on = { ...d.on, expired: () => void expired++ };
	const [t] = allBlocks(page.blocks).filter((b): b is Table => b.type === 'table');
	return { page, d, r, t, expired: () => expired };
}
const mains = (t: Table, rows: Row[], n: number) => rows.map(x => cellText(t.columns[n], x).main);
const shownRows = (d: PluginPageData, t: Table) => d.tableOf(t, d.rows('lines')!).rows;

test('Kernel log: sewr\'s own definition, the rule 4 fixture at the built-in page\'s place, title and access', () => {
	assert.deepEqual(BUILT_IN_DEFINITIONS.map(b => b.path), ['/log', '/kernel-log', '/processes', '/connections']);
	const b = built();
	const info = PAGES.find(p => p.path === '/kernel-log')!;
	assert.equal(b.info, info);
	assert.equal(b.page.id, 'sewr-kernel-log');
	assert.equal(b.page.title, 'Kernel log');
	assert.equal(b.page.group, 'Status');
	assert.equal(b.page.path, '/kernel-log');
	assert.equal(info.needs, kernelLogNeeds, 'the code page\'s access: sewr-monitor dmesg');
	// the fixture, but for sewr-monitor's call in place of a package's, the
	// id and title (a package's page can't take a built-in's), and the
	// filter's fields and placeholder (as the System log's: not the time)
	const fixture = JSON.parse(readFileSync(new URL('./fixtures/rule4-kernel-log.json', import.meta.url), 'utf8'));
	fixture.id = 'sewr-kernel-log';
	fixture.sources.lines = { object: 'sewr-monitor', method: 'dmesg', parse: { as: 'json', path: [] }, poll: 10 };
	fixture.contribute[0].title = 'Kernel log';
	fixture.contribute[0].blocks[1].filter.fields = ['msg', 'priority'];
	fixture.contribute[0].blocks[1].filter.placeholder = 'message or level';
	const def = BUILT_IN_DEFINITIONS[1];
	assert.deepEqual(unkeyed(def.definition), fixture);
	// dmesgRows reads the reply, every 10 s as the code page polled
	assert.equal(def.rows?.lines, dmesgRows);
	const s = b.page.sources.get('lines')!;
	assert.equal(s.rows, dmesgRows);
	assert.equal(s.poll, 10);
	assert.deepEqual(builtInChecks([b]).map(c => `${c.scope} ${c.object} ${c.function}`), ['ubus sewr-monitor dmesg']);
	// the code page's note
	assert.deepEqual(b.page.blocks[0], { type: 'text', text: 'Newest 64 KiB of dmesg. Times are estimated from each line\'s age.' });
});

test('Kernel log: polled every 10 s, or at the client\'s interval when that is longer (the terminal\'s -i)', () => {
	const { page } = built();
	assert.equal(builtInPolled(page, 1000), page);
	assert.equal(builtInPolled(page, 60_000).sources.get('lines')!.poll, 60);
	assert.equal(builtInPolled(page, 60_000).sources.get('lines')!.rows, dmesgRows);
});

test('Kernel log: sewr-monitor dmesg, newest first, the level as logread prints it, the seconds since boot under it', async () => {
	const { d, r, t } = pageData();
	d.start();
	await flush();
	assert.deepEqual(r.requests, [['sewr-monitor.dmesg']]);
	const v = shownRows(d, t);
	assert.deepEqual(mains(t, v, 1), ['kern.err', 'kern.info', 'kern.info', 'kern.warn', 'kern.info', 'kern.notice']);
	assert.deepEqual(v.map(x => cellText(t.columns[1], x).sub), ['boot + 300', 'boot + 12.500001', 'boot + 12.5', 'boot + 1.234567', 'boot + 0', 'boot + 0']);
	assert.equal(mains(t, v, 2)[0], 'br-lan: port 2(phy0-ap0) entered disabled state');
	// a message's continuation line on its line, after a space
	assert.equal(mains(t, v, 2)[1], 'ath10k_pci 0000:00:00.0: kconfig debug 0 debugfs 1 tracing 0 dfs 1 testmode 0 continued line');
	d.stop();
});

test('Kernel log: each line\'s time the reply\'s less its age (the uptime less its boot), as the code page\'s', async () => {
	const { d, t } = pageData();
	d.start();
	await flush();
	// (the code page: parseDmesg's time against the reply's arrival)
	const want = [100, 387.499999, 387.5, 398.765433, 400, 400].map(ago => shownTime(Math.round(AT - ago * 1000)));
	assert.deepEqual(mains(t, shownRows(d, t), 0), want);
	d.stop();
	// a line without a stamp, or no uptime: the reply's time
	const none = pageData(() => ({ result: [0, { text: '<6>no stamp\n', uptime: '' }] }));
	none.d.start();
	await flush();
	assert.deepEqual(mains(none.t, shownRows(none.d, none.t), 0), [shownTime(AT)]);
	none.d.stop();
});

test('Kernel log: a control character or bidi override each a �, a line break a space', async () => {
	const { d, t } = pageData(() => ({ result: [0, { text: '<3>[ 5.000000] usb 1-1: \x1b[31mbad‮\nnext\n', uptime: '10.00 1.00\n' }] }));
	d.start();
	await flush();
	assert.equal(cellText(t.columns[2], d.rows('lines')![0]).main, 'usb 1-1: �[31mbad� next');
	d.stop();
});

test('Kernel log: the filter, case-insensitive and trimmed, in the level and the message, not the time', async () => {
	const { d, t } = pageData();
	d.start();
	await flush();
	const shown = () => mains(t, shownRows(d, t), 2);
	d.chooseTable(t, { text: ' BR-LAN ' });
	assert.deepEqual(shown(), ['br-lan: port 2(phy0-ap0) entered disabled state']);
	d.chooseTable(t, { text: 'kern.warn' });
	assert.deepEqual(shown(), ['spi-nor spi0.0: unrecognized JEDEC id bytes: 00 00 00']);
	d.chooseTable(t, { text: 'continued' });
	assert.equal(shown().length, 1);
	assert.equal(d.tableOf(t, d.rows('lines')!).summary, '1 of 6 rows');
	// not the Time column's text, nor the seconds since boot under the level
	d.chooseTable(t, { text: shownTime(AT - 100_000) });
	assert.deepEqual(shown(), []);
	d.chooseTable(t, { text: '12.500001' });
	assert.deepEqual(shown(), []);
	d.stop();
});

test('Kernel log: the least severity, the code page\'s four', async () => {
	const { d, t } = pageData();
	d.start();
	await flush();
	assert.deepEqual(t.least!.values.map(([v, l]) => `${v} ${l}`), ['debug All', 'notice Notices and worse', 'warn Warnings and worse', 'err Errors and worse']);
	assert.equal(d.tableChoice(t).least, 'debug');
	const levels = () => mains(t, shownRows(d, t), 1);
	d.chooseTable(t, { least: 'notice' });
	assert.deepEqual(levels(), ['kern.err', 'kern.warn', 'kern.notice']);
	d.chooseTable(t, { least: 'warn' });
	assert.deepEqual(levels(), ['kern.err', 'kern.warn']);
	d.chooseTable(t, { least: 'err' });
	assert.deepEqual(levels(), ['kern.err']);
	d.stop();
});

test('Kernel log: the row\'s tone by severity, errors red, warnings yellow', async () => {
	const { d, t } = pageData();
	d.start();
	await flush();
	assert.deepEqual(shownRows(d, t).map(x => rowSeverity(t, x)), ['problem', undefined, undefined, 'warning', undefined, undefined]);
	d.stop();
});

test('Kernel log: none; why not, as the code page said it; the session gone', async () => {
	const none = pageData(() => ({ result: [0, { text: '', uptime: '1.00 1.00\n' }] }));
	none.d.start();
	await flush();
	assert.deepEqual(none.d.rows('lines'), []);
	assert.equal(none.t.empty, 'No lines.');
	none.d.stop();
	const why = async (reply: object, text: RegExp) => {
		const p = pageData(() => reply);
		p.d.start();
		await flush();
		const e = p.d.state.data.lines.error ?? '';
		assert.match(e, text);
		assert.match(sourceErrorText(e), /^Can't load this: /);
		p.d.stop();
	};
	await why({ result: [0, { error: 'failed', detail: 'dmesg: klogctl: Operation not permitted', uptime: '1' }] }, /^the router can't read it \(dmesg: klogctl: Operation not permitted\)$/);
	await why({ result: [0, { error: 'no_command', uptime: '1' }] }, /^the router can't read it \(no dmesg command\)$/);
	await why({ result: [0, { refused: 'busy', what: 'limit' }] }, /busy/);
	// a router whose sewr-monitor has no dmesg
	await why(notFound, /not available on this router/);
	const gone = pageData(() => denied);
	gone.d.start();
	await flush();
	assert.equal(gone.expired(), 1);
	gone.d.stop();
	// without dmesg's grant the page has its note alone (and isn't listed: its needs are the code page's)
	const no = pageData(undefined, new Map());
	assert.deepEqual(no.d.shown().map(x => x.type), ['text']);
});
