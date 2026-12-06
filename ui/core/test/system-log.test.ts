// The System log as sewr's own definition (docs/extensions.md, step 8 item
// 9; core/src/built-in-defs.ts SYSTEM_LOG): what the code page it replaced
// was tested for (its loader's call, the filter, the least severity, the
// tones, a control character as �, the times), now through the definition
// as the shells show it (PluginPageData, as both clients draw it).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { accessKey } from '../src/client.ts';
import { BUILT_IN_DEFINITIONS, builtInAnswers, builtInChecks, checkBuiltIns } from '../src/built-in-defs.ts';
import { PAGES } from '../src/pages.ts';
import { allBlocks, type Block, pluginPageChecks, type Row } from '../src/plugin-page.ts';
import { cellText, PluginPageData, rowSeverity } from '../src/views/plugin-page.ts';
import { denied, endpoint } from './router.ts';
import { unkeyed } from './ext-helpers.ts';

type Table = Extract<Block, { type: 'table' }>;
const built = () => checkBuiltIns().find(b => b.info.path === '/log')!;
const flush = async () => {
	for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r));
};

// logd's reply, oldest first (a real one: id, time in ms, priority, source, msg)
const LOG = [
	{ id: 0, time: 1791246000000, priority: 6, source: 0, msg: 'kernel: [ 0.000] Booting' },
	{ id: 1, time: 1791246282236, priority: 28, source: 1, msg: 'sewr-test: hello warn' },
	{ id: 2, time: 1791246290000, priority: 27, source: 1, msg: 'dnsmasq[1]: failed' },
	{ id: 3, time: 1791246291000, priority: 22 * 8 + 7, source: 1, msg: 'app: local' },
	{ id: 4, time: 1791246292000, priority: 75, source: 1, msg: 'crond[7]: \x1b[31mfailed‮\nretrying' },
];

function pageData(reply: () => object = () => ({ result: [0, { log: LOG }] }), access?: Map<string, boolean>) {
	const { page } = built();
	const r = endpoint(c => (c.object === 'log' && c.method === 'read' ? reply() : undefined));
	let expired = 0;
	const d = new PluginPageData(r.ubus, page, access ?? new Map(pluginPageChecks(page).map(c => [accessKey(c), true])));
	d.on = { ...d.on, expired: () => void expired++ };
	const [t] = allBlocks(page.blocks).filter((b): b is Table => b.type === 'table');
	return { page, d, r, t, expired: () => expired };
}
const mains = (t: Table, rows: Row[], n: number) => rows.map(x => cellText(t.columns[n], x).main);

test('System log: sewr\'s own definition, the rule 4 fixture at the built-in page\'s place, title and access', () => {
	assert.equal(BUILT_IN_DEFINITIONS[0].path, '/log');
	const b = built();
	const info = PAGES.find(p => p.path === '/log')!;
	assert.equal(b.info, info);
	assert.equal(b.page.id, 'sewr-syslog');
	assert.equal(b.page.title, 'System log');
	assert.equal(b.page.group, 'Status');
	assert.equal(b.page.path, '/log');
	assert.equal(info.needs, undefined, 'the code page\'s access: no needs, as before');
	// the fixture, but for the id and title (a package's page can't take a
	// built-in's), and the filter's placeholder (what it filters, not its label again)
	const fixture = JSON.parse(readFileSync(new URL('./fixtures/rule4-syslog.json', import.meta.url), 'utf8'));
	fixture.id = 'sewr-syslog';
	fixture.contribute[0].title = 'System log';
	fixture.contribute[0].blocks[0].filter.placeholder = 'message or level';
	assert.deepEqual(unkeyed(BUILT_IN_DEFINITIONS[0].definition), fixture);
	// logd's log read, no adapter, every 5 s as the code page polled
	const s = b.page.sources.get('log')!;
	assert.equal(s.rows, undefined);
	assert.equal(s.poll, 5);
	assert.deepEqual(builtInChecks([b]).map(c => `${c.scope} ${c.object} ${c.function}`), ['ubus log read']);
});

test('System log: its answers out of the session\'s, keyed by them alone', () => {
	const { page } = built();
	const k = accessKey({ scope: 'ubus', object: 'log', function: 'read' });
	const a = builtInAnswers(page, new Map([[k, true], ['ubus:other:x', true]]));
	assert.deepEqual([...a.answers], [[k, true]]);
	assert.equal(builtInAnswers(page, new Map([[k, true], ['ubus:other:x', false]])).key, a.key, 'another page\'s answer changes nothing');
	assert.notEqual(builtInAnswers(page, new Map([[k, false]])).key, a.key);
	assert.notEqual(builtInAnswers(page, undefined).key, a.key);
	assert.deepEqual([...builtInAnswers(page, undefined).answers], []);
});

test('System log: log read { lines: 250, stream: false }, newest first, the level as logread prints it, the time in ms', async () => {
	const { d, r, t } = pageData();
	d.start();
	await flush();
	assert.deepEqual(r.requests, [['log.read']]);
	assert.deepEqual(r.bodies[0][0].params[3], { lines: 250, stream: false });
	const v = d.tableOf(t, d.rows('log')!);
	assert.deepEqual(mains(t, v.rows, 1), ['cron.err', 'local6.debug', 'daemon.err', 'daemon.warn', 'kern.info']);
	assert.deepEqual(mains(t, v.rows, 2).slice(1), ['app: local', 'dnsmasq[1]: failed', 'sewr-test: hello warn', 'kernel: [ 0.000] Booting']);
	// lines of a day before the reply's: the date and time (today's: the time of day, below)
	assert.deepEqual(mains(t, v.rows, 0), LOG.map(e => new Date(e.time).toLocaleString()).reverse());
	d.stop();
});

test('System log: a line of the day its reply came, the time of day, as the code page drew it', async () => {
	const now = Date.now();
	const { d, t } = pageData(() => ({ result: [0, { log: [{ id: 9, time: now, priority: 30, source: 1, msg: 'today' }] }] }));
	d.start();
	await flush();
	assert.deepEqual(mains(t, d.tableOf(t, d.rows('log')!).rows, 0), [new Date(now).toLocaleTimeString()]);
	d.stop();
});

test('System log: a control character or bidi override each a �, a line break a space', async () => {
	const { d, t } = pageData();
	d.start();
	await flush();
	assert.equal(cellText(t.columns[2], d.rows('log')![4]).main, 'crond[7]: �[31mfailed� retrying');
	// names' joiners kept, as the code page's
	assert.equal(cellText(t.columns[2], { msg: 'می‌خواهم' }).main, 'می‌خواهم');
	d.stop();
});

test('System log: the filter, case-insensitive and trimmed, in the level (the facility) and the message, not the time', async () => {
	const { d, t } = pageData();
	d.start();
	await flush();
	const shown = () => mains(t, d.tableOf(t, d.rows('log')!).rows, 2);
	d.chooseTable(t, { text: ' DNSMASQ ' });
	assert.deepEqual(shown(), ['dnsmasq[1]: failed']);
	d.chooseTable(t, { text: 'kern.' });
	assert.deepEqual(shown(), ['kernel: [ 0.000] Booting']);
	d.chooseTable(t, { text: 'retrying' });
	assert.deepEqual(shown(), ['crond[7]: �[31mfailed� retrying']);
	assert.equal(d.tableOf(t, d.rows('log')!).summary, '1 of 5 rows');
	d.chooseTable(t, { text: 'daemon.warn' });
	assert.deepEqual(shown(), ['sewr-test: hello warn']);
	// not the Time column's text, as the code page's: a digit or ':' matches only messages and levels that have it
	d.chooseTable(t, { text: '1' });
	assert.deepEqual(shown(), ['crond[7]: �[31mfailed� retrying', 'dnsmasq[1]: failed']);
	d.chooseTable(t, { text: ':' });
	assert.deepEqual(shown(), ['crond[7]: �[31mfailed� retrying', 'app: local', 'dnsmasq[1]: failed', 'sewr-test: hello warn', 'kernel: [ 0.000] Booting']);
	d.chooseTable(t, { text: '20' });
	assert.deepEqual(shown(), []);
	d.chooseTable(t, { text: new Date(LOG[2].time).toLocaleString() });
	assert.deepEqual(shown(), []);
	d.stop();
});

test('System log: the least severity, the code page\'s four, by severity for every facility; errors red, warnings yellow', async () => {
	const { d, t } = pageData();
	d.start();
	await flush();
	assert.deepEqual(t.least!.values.map(([v, l]) => `${v} ${l}`), ['debug All', 'notice Notices and worse', 'warn Warnings and worse', 'err Errors and worse']);
	assert.equal(d.tableChoice(t).least, 'debug');
	const levels = () => mains(t, d.tableOf(t, d.rows('log')!).rows, 1);
	d.chooseTable(t, { least: 'warn' });
	assert.deepEqual(levels(), ['cron.err', 'daemon.err', 'daemon.warn']);
	d.chooseTable(t, { least: 'err' });
	assert.deepEqual(levels(), ['cron.err', 'daemon.err']);
	d.chooseTable(t, { least: 'debug' });
	assert.deepEqual(d.tableOf(t, d.rows('log')!).rows.map(x => rowSeverity(t, x)), ['problem', undefined, 'problem', 'warning', undefined]);
	d.stop();
});

test('System log: none, a failure, the session gone', async () => {
	const none = pageData(() => ({ result: [0, { log: [] }] }));
	none.d.start();
	await flush();
	assert.deepEqual(none.d.rows('log'), []);
	assert.equal(none.t.empty, 'No lines.');
	none.d.stop();
	const failed = pageData(() => ({ result: [5] }));
	failed.d.start();
	await flush();
	assert.match(failed.d.state.data.log.error ?? '', /./);
	failed.d.stop();
	const gone = pageData(() => denied);
	gone.d.start();
	await flush();
	assert.equal(gone.expired(), 1);
	gone.d.stop();
	// without log read's grant the page has nothing to show (its access is the code page's: it's still listed)
	const no = pageData(undefined, new Map());
	assert.deepEqual(no.d.shown(), []);
});
