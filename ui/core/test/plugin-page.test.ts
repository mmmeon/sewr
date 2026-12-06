import assert from 'node:assert/strict';
import { actionState, execOutcome } from '../src/reply.ts';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { type AccessCheck, accessKey, Store, type Ubus, Uci } from '../src/client.ts';
import { NAME, sectionValues, shownFields, validateField, validators } from '../src/form.ts';
import { formatBps } from '../src/format.ts';
import { allowedForms, type Chart, chartForm, chartLayout, measureForms } from '../src/chart-stats.ts';
import { loadFollowUp } from '../src/startup.ts';
import {
	allBlocks, blockShown, callChecks, chartSeries, concreteCall, formatValue, formFieldDef, pageAccess, pageShown,
	parseSource, parseTsv, pluginFormDef, pluginPageChecks, type PluginPage, tableRows,
} from '../src/plugin-page.ts';
import { FormState } from '../src/form-state.ts';
import { actionsView, cellText, pluginChart, PluginPageData, pluginTile, SAID_ABOVE, valuesRow } from '../src/views/plugin-page.ts';
import { loadExtList, nextExtList, pluginPageNeeds } from '../src/views/ext-list.ts';
import { EXT_FILE_MAX } from '../src/ext.ts';
import { extGuardsNeeds, extListNeeds } from '../src/access.ts';
import { leftOut as leftOutAs, menuPage, outcome, refused as refusedAs, v2 } from './ext-helpers.ts';
import { denied, endpoint, notFound, router, uciRouter } from './router.ts';

// the extensions' list as the shell's follow-up gets it (only it allowed)
const listExtensions = async (u: Ubus) => (await loadFollowUp(u, new Map([[accessKey(extListNeeds[0]), true]]), new Map())).ext;
// the sign-in's answers: the list and the guards allowed
const STARTUP = new Map([...extListNeeds, ...extGuardsNeeds].map(c => [accessKey(c), true]));
const EXT = { reserved: [], newer: 'a newer sewr-web may know it' };

const SPEEDTEST = readFileSync(new URL('../../../packages/sewr-def-speedtest-monitor/root/usr/share/sewr/ext.d/speedtest-monitor.json', import.meta.url), 'utf8');

// a test's definition, written as one page (title and blocks beside the
// sources: ext-helpers.ts's v2), or a file's text as it is
function def2(def: unknown): unknown {
	if (typeof def !== 'string') return (def as Record<string, unknown>).contribute ? def : v2(def as Record<string, unknown>);
	try {
		const j = JSON.parse(def);
		return j?.sewr === 2 || j === null || typeof j !== 'object' || Array.isArray(j) ? def : v2(j);
	} catch {
		return def;
	}
}
const page = (file: string, def: unknown): PluginPage => menuPage(file, def2(def));
const refused = (file: string, def: unknown, why: RegExp) => refusedAs(file, def2(def), why);
const leftOut = (file: string, def: unknown, why: RegExp) => leftOutAs(file, def2(def), why);
const shown = (file: string, def: unknown) => {
	const d = def2(def);
	return 'page' in outcome(file, typeof d === 'string' ? d : JSON.stringify(d));
};
// base() with its page's contribution changed
const withPage = (extra: object) => ({ ...v2(base()), contribute: [{ ...(v2(base()).contribute as object[])[0], ...extra }] });

// a small valid definition to break in each test
const base = () => ({
	sewr: 1, id: 'demo', title: 'Demo',
	sources: { info: { object: 'system', method: 'info', parse: { as: 'json' } } },
	blocks: [{ type: 'values', source: 'info', items: [{ label: 'Uptime', field: 'uptime', format: 'seconds' }] }],
});

// --- the speedtest monitor's history, as `speedtest-monitor history` prints it

const HISTORY = [
	'# ts method trigger server status family device dl_bps ul_bps ping_ms jitter_ms ping_dl_ms ping_ul_ms bytes bg_bytes cpu_pct sqm duration streams retrans run_s ip isp name',
	'1791200000\tlibrespeed\tscheduled\thttps://speed.example/backend\tok\t4\twan\t94500000\t38200000\t11.20\t0.85\t35.10\t48.00\t165000000\t120000\t42\toff\t10\t1\t\t27\t203.0.113.7\tExample ISP\tExample, Town (Host)',
	'1791221600\tlibrespeed\tscheduled\t\tno_server\t\twan\t\t\t\t\t\t\t0\t\t3\toff\t10\t1\t\t4\t\t\t',
	'1791230000\tiperf3\tmanual\tiperf.example.net:5202\tok\t6\twan\t310000000\t120000000\t8.40\t\t20.00\t25.50\t512000000\t0\t91\toff\t10\t1\t17\t25\t\t\t',
	'1791243200\tlibrespeed\tmanual\thttps://speed.example/backend\tok\t4\twan\t91000000\t36000000\t12.00\t1.10\t33.00\t50.00\t160000000\t\t40\toff\t10\t1\t\t26\t203.0.113.7\tExample ISP\tExample, Town (Host)',
	'',
].join('\n');

test('results: the history as rows by its header, failed runs and empty fields kept', () => {
	const rows = parseSource({ as: 'tsv', from: 'stdout', columns: [] }, { code: 0, stdout: HISTORY, stderr: '' });
	assert.equal(rows.length, 4);
	assert.equal(rows[0].ts, '1791200000');
	assert.equal(rows[0].name, 'Example, Town (Host)');
	assert.equal(rows[1].status, 'no_server');
	assert.equal(rows[1].dl_bps, '');
	assert.equal(rows[2].retrans, '17');
	assert.equal(Object.getPrototypeOf(rows[0]), null, 'rows have no prototype');
});

test('results: latest per method, newest first, limits', () => {
	const rows = parseTsv(HISTORY);
	assert.deepEqual(tableRows(rows, { latestBy: 'method' }).map(r => [r.method, r.ts]), [['librespeed', '1791243200'], ['iperf3', '1791230000']]);
	assert.deepEqual(tableRows(rows, { newestFirst: true }, 2).map(r => r.ts), ['1791243200', '1791230000']);
	assert.deepEqual(tableRows(rows, { where: { status: ['ok'] } }).length, 3);
});

test('results: chart lines per method, failed runs left out', () => {
	const p = page('speedtest-monitor.json', SPEEDTEST);
	const chart = allBlocks(p.blocks).find(b => b.type === 'chart')!;
	assert.equal(chart.type, 'chart');
	if (chart.type !== 'chart') return;
	const lines = chartSeries(chart, parseTsv(HISTORY));
	assert.deepEqual(lines.map(l => [l.label, l.points.length]), [
		['Download (LibreSpeed)', 2], ['Upload (LibreSpeed)', 2], ['Download (iperf3)', 1], ['Upload (iperf3)', 1],
	]);
	assert.deepEqual(lines[0].points[0], [1791200000, 94500000]);
});

test('results: a status file that is there, empty or missing; a header can\'t name a prototype key', () => {
	const status = { as: 'tsv' as const, from: 'data', columns: ['phase', 'method', 'started'] };
	assert.deepEqual({ ...parseSource(status, { data: 'download\tlibrespeed\t1791243200\n' })[0] }, { phase: 'download', method: 'librespeed', started: '1791243200' });
	assert.deepEqual(parseSource(status, { data: '' }), []);
	assert.deepEqual(parseSource(status, undefined), []);
	const rows = parseTsv('# __proto__ constructor a\nx\ty\tz\n');
	// the names it can't take are skipped where they are: a is still the third column
	assert.deepEqual({ ...rows[0] }, { a: 'z' });
	assert.deepEqual({ ...parseTsv('# a b-c d\n1\t2\t3\n')[0] }, { a: '1', d: '3' });
	assert.equal(({} as any).polluted, undefined);
});

test('results: json replies as rows, odd values left out', () => {
	assert.deepEqual(parseSource({ as: 'json', path: ['interface'] }, { interface: [{ interface: 'wan', up: true, x: { y: 1 } }, 'lan'] }).map(r => ({ ...r })),
		[{ interface: 'wan', up: '1' }, { value: 'lan' }]);
	assert.deepEqual(parseSource({ as: 'json', path: [] }, { path: '/usr/bin/iperf3', type: 'file', size: 100 }).map(r => r.type), ['file']);
	assert.deepEqual(parseSource({ as: 'json', path: ['nope'] }, {}), []);
});

test('results: a long history is cut to its newest rows and cells', () => {
	const many = '# a b\n' + Array.from({ length: 12000 }, (_, i) => `${i}\t${'x'.repeat(i === 11999 ? 5000 : 1)}`).join('\n');
	const rows = parseTsv(many);
	assert.equal(rows.length, 10000);
	assert.equal(rows.at(-1)!.a, '11999');
	assert.equal(rows.at(-1)!.b.length, 1024);
});

test('values as the page says them', () => {
	assert.equal(formatValue('94500000', 'bps'), '94.5 Mbit/s');
	assert.equal(formatBps(1_200_000_000), '1.20 Gbit/s');
	assert.equal(formatValue('11.2', 'ms'), '11.2 ms');
	assert.equal(formatValue('120.4', 'ms'), '120 ms');
	assert.equal(formatValue('0', 'ms'), '0 ms');
	assert.equal(formatValue('8.4', 'ms'), '8.4 ms');
	assert.equal(formatValue('', 'bps'), '–');
	assert.equal(formatValue('ok', 'text', { ok: 'OK' }), 'OK');
	assert.equal(formatValue('toString', 'text', Object.assign(Object.create(null), { ok: 'OK' })), 'toString');
	assert.equal(formatValue('1536', 'bytes'), '1.50 KiB');
	assert.equal(formatValue('42', 'percent'), '42%');
	assert.equal(formatValue('n/a', 'bps'), 'n/a');
});

// --- the definition

test('definition: the speedtest monitor\'s page is valid and within the size limit', () => {
	assert.ok(SPEEDTEST.length < EXT_FILE_MAX);
	const p = page('speedtest-monitor.json', SPEEDTEST);
	assert.equal(p.path, '/p/speedtest-monitor');
	assert.deepEqual([...p.sources.keys()], ['status', 'history', 'librespeed', 'iperf3', 'servers', 'interfaces']);
	assert.deepEqual([...p.actions.keys()], ['run_librespeed', 'run_iperf3', 'fetch_servers']);
	assert.equal(p.form?.config, 'speedtest-monitor');
	assert.deepEqual(concreteCall(p.sources.get('history')!, { range: '86400' }),
		{ object: 'file', method: 'exec', params: { command: '/usr/bin/speedtest-monitor', params: ['history', '86400', 'capped'] } });
});

test('definition: refused for bad JSON, size, names and faults; what the client doesn\'t know leaves the page out', () => {
	refused('demo.json', '{"sewr": 2, "id": "demo",', /not JSON/);
	refused('demo.json', '[]', /not an object/);
	refused('demo.json', { ...v2(base()), sewr: 1 }, /format 2/);
	refused('demo.json', { ...v2(base()), sewr: 3 }, /format 2/);
	refused('other.json', base(), /isn't the file's name/);
	refused('../demo.json', base(), /file name/);
	refused('a/demo.json', base(), /file name/);
	refused('Demo.json', { ...base(), id: 'Demo' }, /file name/);
	refused('demo.json.json', base(), /file name/);
	refused('demo.js', base(), /file name/);
	refused('demo.json', { ...base(), id: '../etc' }, /id: not a valid name/);
	// the top level is closed: a key there is a new format
	refused('demo.json', { ...base(), script: 'alert(1)' }, /unknown key “script”/);
	refused('demo.json', { ...v2(base()), contribute: [] }, /fewer than 1/);
	refused('demo.json', { ...base(), blocks: [] }, /fewer than 1/);
	refused('demo.json', { ...base(), blocks: [{ type: 'values', source: 'nope', items: [{ label: 'x', field: 'y' }] }] }, /no source/);
	refused('demo.json', { ...base(), blocks: [{ type: 'form' }] }, /no form/);
	refused('demo.json', { ...base(), title: 'Demo‮evil' }, /control characters/);
	refused('demo.json', { ...base(), title: 'a\nb' }, /control characters/);
	refused('demo.json', { ...base(), title: 'x'.repeat(100) }, /longer than/);
	refused('demo.json', { ...base(), blocks: Array.from({ length: 30 }, () => ({ type: 'text', text: 'x' })) }, /more than 24/);
	refused('demo.json', { ...base(), blocks: [{ type: 3 }] }, /not one of/);
	// unknown to this client, which a newer one may know: the page is left out, said with why
	leftOut('demo.json', { ...base(), blocks: [{ type: 'html', html: '<img onerror=alert(1)>' }] }, /unknown widget “html”/);
	leftOut('demo.json', { ...base(), blocks: [{ type: 'values', source: 'info', items: [{ label: 'x', field: 'y', onclick: 'z' }] }] }, /unknown key “onclick”/);
	leftOut('demo.json', { ...base(), blocks: [{ type: 'values', source: 'info', items: [{ label: 'x', field: 'y', format: 'html' }] }] }, /unknown format “html”/);
	leftOut('demo.json', { ...base(), blocks: [{ type: 'values', source: 'info', row: 'middle', items: [{ label: 'x', field: 'y' }] }] }, /unknown row “middle”/);
	leftOut('demo.json', { ...base(), group: 'Toys' }, /unknown group “Toys”/);
	leftOut('demo.json', withPage({ badge: 'x' }), /unknown key “badge”/);
	leftOut('demo.json', { ...v2(base()), contribute: [{ slot: 'interfaces.wifi', title: 'x' }] }, /unknown slot “interfaces.wifi”/);
	refused('demo.json', { ...v2(base()), contribute: [{ slot: 'Menu!' }] }, /slot: not a valid name/);
	// a fault next to something unknown still refuses
	refused('demo.json', { ...base(), blocks: [{ type: 'html' }, { type: 'values', source: 'nope', items: [{ label: 'x', field: 'y' }] }] }, /no source/);
});

test('definition: prototype names are refused, not used', () => {
	refused('demo.json', `{"sewr":1,"id":"demo","title":"D","sources":{"__proto__":{"object":"system","method":"info","parse":{"as":"json"}}},"blocks":[{"type":"text","text":"x"}]}`, /not a valid name/);
	refused('demo.json', { ...base(), sources: { constructor: base().sources.info } }, /not a valid name/);
	refused('demo.json', { ...base(), blocks: [{ type: 'values', source: 'toString', items: [{ label: 'x', field: 'y' }] }] }, /not a valid name|no source/);
	refused('demo.json', { ...base(), blocks: [{ type: 'table', source: 'info', columns: [{ label: 'x', field: '__proto__' }] }] }, /not a valid name/);
});

test('definition: calls a page may not make', () => {
	const src = (s: object) => ({ ...base(), sources: { info: { parse: { as: 'json' }, ...s } } });
	refused('demo.json', src({ object: 'session', method: 'access' }), /may not call session/);
	refused('demo.json', src({ object: 'uci', method: 'get', params: { config: 'rpcd' } }), /may not call uci/);
	refused('demo.json', src({ object: 'sewr-backup', method: 'backup' }), /may not call sewr-backup/);
	refused('demo.json', src({ object: 'sewr', method: 'pending' }), /may not call sewr/);
	refused('demo.json', src({ object: 'rpc-sys', method: 'factory' }), /may not call rpc-sys/);
	// with an effect: only from a button
	refused('demo.json', src({ object: 'system', method: 'reboot' }), /only a button/);
	refused('demo.json', src({ object: 'rc', method: 'init', params: { name: 'x', action: 'stop' } }), /only a button/);
	refused('demo.json', src({ object: 'network.interface', method: 'down', params: { interface: 'wan' } }), /only a button/);
	refused('demo.json', src({ object: 'file', method: 'write', params: { path: '/etc/passwd', data: 'x' } }), /only a button|isn't allowed/);
	refused('demo.json', src({ object: 'file', method: 'remove', params: { path: '/etc/passwd' } }), /only a button|isn't allowed/);
	// paths and arguments
	refused('demo.json', src({ object: 'file', method: 'read', params: { path: '/var/run/x/../../../etc/shadow' } }), /absolute path/);
	refused('demo.json', src({ object: 'file', method: 'read', params: { path: 'etc/shadow' } }), /absolute path/);
	refused('demo.json', src({ object: 'file', method: 'read', params: { path: '/var/run//x' } }), /absolute path/);
	refused('demo.json', src({ object: 'file', method: 'read', params: { path: '/var/run/*' } }), /absolute path/);
	refused('demo.json', src({ object: 'file', method: 'exec', params: { command: '/bin/sh -c', params: ['x'] } }), /absolute path/);
	refused('demo.json', src({ object: 'file', method: 'exec', params: { command: '/bin/x', params: ['a\nb'] } }), /plain argument|not a valid string/);
	leftOut('demo.json', src({ object: 'file', method: 'exec', params: { command: '/bin/x', params: ['history'], env: { LD_PRELOAD: '/tmp/x.so' } }, readonlyExec: true }), /unknown key “env”/);
	refused('demo.json', src({ object: 'system', method: 'info', params: { ubus_rpc_session: 'x' } }), /caller's/);
	refused('demo.json', src({ object: 'system', method: 'info', params: { a: { b: { c: { d: { e: { f: 1 } } } } } } }), /nested too deeply/);
	refused('demo.json', src({ object: 'system', method: 'info', params: { a: 'x'.repeat(600) } }), /not a valid string/);
	refused('demo.json', src({ object: 'system', method: 'info', params: { a: { input: 'nope' } } }), /no input/);
	refused('demo.json', src({ object: 'sys tem', method: 'info' }), /not a valid name/);
	refused('demo.json', { ...base(), sources: Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`s${i}`, base().sources.info])) }, /more than 16/);
	// a button's call is fixed, and file exec only
	refused('demo.json', { ...base(), actions: { a: { label: 'A', call: { object: 'file', method: 'read', params: { path: '/x' } } } } }, /isn't allowed here/);
	refused('demo.json', { ...base(), actions: { a: { label: 'A', call: { object: 'session', method: 'destroy' } } } }, /may not call session/);
	refused('demo.json', { ...base(), actions: { a: { label: 'A', call: { object: 'system', method: 'info' }, exit: { abc: 'x' } } } }, /exit status/);
});

test('definition: forms', () => {
	const withForm = (fields: object[], extra: object = {}) => ({ ...base(), form: { config: 'demo', sections: [{ title: 'S', section: 'main', fields, ...extra }] } });
	leftOut('demo.json', withForm([{ option: 'a', label: 'A', type: 'password' }]), /unknown field type “password”/);
	leftOut('demo.json', withForm([{ option: 'a', label: 'A', type: 'text', validate: 'regex' }]), /unknown validator “regex”/);
	refused('demo.json', withForm([{ option: 'a', label: 'A', type: 'select' }]), /needs choices/);
	refused('demo.json', withForm([{ option: 'a', label: 'A', type: 'text', depends: [{ b: 'x' }] }]), /doesn't have/);
	refused('demo.json', withForm([{ option: 'a.b', label: 'A', type: 'text' }]), /not a valid name/);
	refused('demo.json', withForm([{ option: 'a', label: 'A', type: 'text' }, { option: 'a', label: 'A', type: 'text' }]), /an option twice/);
	refused('demo.json', withForm([{ option: 'a', label: 'A', type: 'number', min: 'x' }]), /whole number/);
	refused('demo.json', { ...withForm([{ option: 'a', label: 'A', type: 'text' }]), form: { config: '../rpcd', sections: [] } }, /not a valid name/);
	// the form goes last when the blocks don't place it
	const p = page('demo.json', JSON.stringify(withForm([{ option: 'a', label: 'A', type: 'text' }])));
	assert.equal(p.blocks.at(-1)!.type, 'form');
});

test('form: the speedtest settings in the form layer, as LuCI has them', () => {
	const p = page('speedtest-monitor.json', SPEEDTEST);
	const servers = [{ id: '51', name: 'Frankfurt (Example)' } as any, { id: 'url', name: 'not a server id' }];
	const def = pluginFormDef(p.form!, s => (s === 'servers' ? servers : undefined), s => s === 'iperf3');
	assert.deepEqual(def.sections.map(s => ('section' in s ? s.section : '')), ['main', 'librespeed', 'iperf3']);
	const [main, libre, iperf] = def.sections;
	// a client that isn't installed: its section is read-only, and says why
	assert.ok(iperf.fields.every(f => f.fixed));
	assert.match(iperf.help ?? '', /Install the iperf3 package/);
	assert.ok(libre.fields.every(f => !f.fixed));
	// server choices: the fixed ones, then the list's (its own "url" once)
	const server = libre.fields.find(f => f.option === 'server')!;
	const choices = (typeof server.choices === 'function' ? server.choices({ values: {}, section: () => [] }) : server.choices)!;
	assert.deepEqual(choices.map(c => c[0]), ['auto', 'url', '51']);
	// depends: list URLs unless own URLs; own URLs only then
	const values = sectionValues(libre.fields, { server: 'auto', list_url: ['https://librespeed.org/backend-servers/servers.php'] });
	const shownFor = (v: object) => shownFields(libre.fields, { ...values, ...v }, values, { section: () => [] }).fields.map(f => f.option);
	assert.ok(shownFor({ server: 'auto' }).includes('list_url'));
	assert.ok(!shownFor({ server: 'auto' }).includes('server_url'));
	assert.ok(shownFor({ server: '51' }).includes('list_url'));
	assert.ok(shownFor({ server: 'url' }).includes('server_url'));
	assert.ok(!shownFor({ server: 'url' }).includes('list_url'));
	// validation as LuCI's datatypes
	const field = (s: typeof main, o: string) => s.fields.find(f => f.option === o)!;
	assert.equal(validateField(field(main, 'interval'), '0'), 'At least 1');
	assert.equal(validateField(field(main, 'interval'), '721'), 'At most 720');
	assert.equal(validateField(field(main, 'history_path'), '/mnt/usb/history'), undefined);
	assert.notEqual(validateField(field(main, 'history_path'), 'history'), undefined);
	assert.notEqual(validateField(field(main, 'history_path'), '/var/lib/'), undefined);
	assert.equal(validateField(field(libre, 'server_url'), ['https://speed.example.net/backend']), undefined);
	assert.notEqual(validateField(field(libre, 'server_url'), ['ftp://x']), undefined);
	assert.notEqual(validateField(field(main, 'hour'), ['24']), undefined);
	assert.equal(validateField(field(main, 'hour'), ['3', '15']), undefined);
	assert.equal(validateField(field(main, 'scheduled'), ['librespeed']), undefined);
	assert.notEqual(validateField(field(iperf, 'port'), '0'), undefined);
	assert.equal(validateField(field(iperf, 'port'), '5201-5209'), undefined);
});

test('form: loaded, its server choices follow the list, a read-only section stages nothing', async () => {
	const p = page('speedtest-monitor.json', SPEEDTEST);
	const r = uciRouter(Date.now, {
		'speedtest-monitor': [
			{ '.name': 'main', '.type': 'main', '.anonymous': false, interval: '6', interface: 'wan', history_days: '30', history_path: '/var/lib/speedtest-monitor/history' },
			{ '.name': 'librespeed', '.type': 'librespeed', '.anonymous': false, server: 'auto', list_url: ['https://librespeed.org/backend-servers/servers.php'], duration: '10' },
			{ '.name': 'iperf3', '.type': 'iperf3', '.anonymous': false, server: 'auto', duration: '10' },
		] as any,
	});
	let servers: any[] = [];
	const form = new FormState(new Uci(r.ubus), pluginFormDef(p.form!, s => (s === 'servers' ? servers : undefined), s => s === 'iperf3'));
	assert.ok(await form.load());
	const serverChoices = () => form.state.sections[1].rows[0].fields.find(f => f.option === 'server')!.choices!.map(c => c[0]);
	assert.deepEqual(serverChoices(), ['auto', 'url']);
	servers = [{ id: '51', name: 'Frankfurt' }];
	form.recheck();
	assert.deepEqual(serverChoices(), ['auto', 'url', '51']);
	// iperf3 isn't installed: shown read-only
	assert.ok(form.state.sections[2].rows[0].fields.every(f => f.readOnly));
	form.change(0, 'interval', '12');
	form.change(1, 'server', '51');
	form.change(2, 'duration', '20');
	assert.ok(form.state.dirty);
	assert.ok(await form.save());
	const staged = r.calls.filter(c => c === 'uci.set').length;
	assert.equal(staged, 2, 'main and librespeed, not the read-only iperf3');
});

test('validators: url and abspath', () => {
	for (const ok of ['https://a.example', 'http://10.0.0.1:8080/x?y=1', 'https://[fd00::1]/backend']) assert.equal(validators.url(ok), undefined, ok);
	for (const bad of ['a.example', 'https://', 'https:// x', 'javascript:alert(1)', 'https://a b', 'file:///etc/passwd']) assert.notEqual(validators.url(bad), undefined, bad);
	for (const ok of ['/var/lib/x', '/a']) assert.equal(validators.abspath(ok), undefined, ok);
	for (const bad of ['x', '/', '/a/', '/a/../etc/shadow', '/a\tb']) assert.notEqual(validators.abspath(bad), undefined, bad);
});

// --- what the session may call

const allow = (checks: AccessCheck[], yes: (c: AccessCheck) => boolean) => new Map(checks.map(c => [accessKey(c), yes(c)]));

test('access: file calls are checked per path, exec for the command or the command line', () => {
	assert.deepEqual(callChecks({ object: 'file', method: 'read', params: { path: '/var/run/x' } }), [[
		{ scope: 'ubus', object: 'file', function: 'read' }, { scope: 'file', object: '/var/run/x', function: 'read' },
	]]);
	assert.deepEqual(callChecks({ object: 'file', method: 'stat', params: { path: '/usr/bin/iperf3' } })[0][1], { scope: 'file', object: '/usr/bin/iperf3', function: 'list' });
	assert.deepEqual(callChecks({ object: 'file', method: 'exec', params: { command: '/usr/bin/x', params: ['history', '86400'] } }).map(s => s[1].object),
		['/usr/bin/x', '/usr/bin/x history 86400']);
	assert.deepEqual(callChecks({ object: 'system', method: 'info' }), [[{ scope: 'ubus', object: 'system', function: 'info' }]]);
});

test('access: a page shows only what the session may call', () => {
	const p = page('speedtest-monitor.json', SPEEDTEST);
	const checks = pluginPageChecks(p);
	// as LuCI's group for read-only use: the history (24 hours and 7 days
	// only here), the status file, the clients; no runs, no settings
	const viewer = allow(checks, c => (c.scope === 'ubus' && ['file.read', 'file.exec', 'file.stat', 'network.interface.dump'].includes(`${c.object}.${c.function}`))
		|| (c.scope === 'file' && (/^\/usr\/bin\/speedtest-monitor history (86400|604800) capped$/.test(c.object) || c.object.startsWith('/var/run/') || c.object.startsWith('/usr/bin/librespeed'))));
	const a = pageAccess(p, viewer);
	assert.deepEqual([...a.sources].sort(), ['history', 'interfaces', 'librespeed', 'servers', 'status']);
	assert.deepEqual([...a.choices.get('range')!], ['86400', '604800']);
	assert.deepEqual([...a.actions], []);
	assert.equal(a.formRead, false);
	assert.ok(pageShown(p, a));
	assert.equal(allBlocks(p.blocks).filter(b => blockShown(p, b, a)).map(b => b.type).join(' '), 'values table input chart chart table');

	// nothing of it: not offered
	const none = pageAccess(p, allow(checks, () => false));
	assert.equal(pageShown(p, none), false);
	assert.equal(pageShown(p, pageAccess(p, undefined)), false);

	// everything: root
	const all = pageAccess(p, allow(checks, () => true));
	assert.equal(all.actions.size, 3);
	assert.ok(all.formRead && all.formWrite);
	assert.ok(allBlocks(p.blocks).every(b => blockShown(p, b, all)));

	// the form read but not written
	const ro = pageAccess(p, allow(checks, c => !(c.scope === 'uci' && c.function === 'write')));
	assert.ok(ro.formRead && !ro.formWrite);
});

test('access: a run that exits non-zero says what that means', () => {
	const p = page('speedtest-monitor.json', SPEEDTEST);
	const run = p.actions.get('run_librespeed')!;
	assert.deepEqual(execOutcome(run, { code: 0, stdout: '' }), { ok: true, message: 'LibreSpeed test started.' });
	assert.deepEqual(execOutcome(run, { code: 1, stderr: 'busy\n' }), { ok: false, message: 'Another test is running: try again when it has finished.' });
	assert.deepEqual(execOutcome(run, { code: 3, stderr: 'oops\nmore' }), { ok: false, message: 'Failed (exit status 3): oops' });
	// an app plugin's refusal (api/README.md, Errors): never done
	assert.deepEqual(execOutcome(run, { refused: 'busy', what: 'command' }), { ok: false, message: 'Busy: try again when it has finished.' });
	assert.deepEqual(execOutcome(run, { refused: 'quota' }), { ok: false, message: 'The router refused it (quota)' });
	// a reply's error is never done, and comes before a refusal (as everywhere a reply is read)
	assert.deepEqual(execOutcome({ done: 'Done.', exit: {} }, { error: 'nope' }), { ok: false, message: 'nope' });
	// an error's detail, when it is one plain line
	assert.deepEqual(execOutcome({ done: 'Done.', exit: {} }, { error: 'failed', detail: 'status 7' }), { ok: false, message: 'failed: status 7' });
	assert.equal(execOutcome({ done: 'Done.', exit: {} }, { error: 'failed', detail: 'two\nlines' }).message, 'failed');
	assert.equal(execOutcome({ done: 'Done.', exit: {} }, { error: 'failed', detail: 'x\u001b]0;owned\u0007' }).message, 'failed');
	assert.equal(execOutcome({ done: 'Done.', exit: {} }, { error: 'failed', detail: 42 }).message, 'failed');
	assert.deepEqual(execOutcome(run, { refused: 'busy', error: 'Another test runs.' }), { ok: false, message: 'Another test runs.' });
});

// --- listing

test('listing: definitions from the plugin, refused ones with why', async () => {
	const r = router({
		'sewr-ext.list': () => ({
			result: [0, {
				files: [
					{ name: 'speedtest-monitor.json', key: '1:2', text: SPEEDTEST },
					{ name: 'broken.json', key: '1:3', text: '{' },
					{ name: 'big.json', error: 'larger than 65536 bytes' },
				],
				skipped: ['UPPER.json'],
				version: '0.2.0-r1',
			}],
		}),
		'sewr-ext.guards': (p: any) => ({ result: [0, { answers: p.guards.map(() => true) }] }),
		'session.access': { result: [0, { access: true }] },
	});
	const l = await loadExtList(r.ubus, await listExtensions(r.ubus), STARTUP, EXT);
	assert.deepEqual(l.pages.map(p => p.id), ['speedtest-monitor']);
	assert.deepEqual(l.notes.map(e => e.file), ['broken.json', 'big.json', 'UPPER.json']);
	assert.match(l.notes[0].text, /not JSON/);
	assert.equal(l.version, '0.2.0-r1');
});

test('listing: no plugin (an older sewr) or not allowed: no list; a gone session throws', async () => {
	assert.equal(await listExtensions(router({ 'sewr-ext.list': notFound }).ubus), undefined);
	assert.equal(await listExtensions(router({ 'sewr-ext.list': () => ({ result: [6] }) }).ubus), undefined);
	await assert.rejects(listExtensions(router({ 'sewr-ext.list': denied }).ubus), (e: any) => e.accessDenied);
	const l = await loadExtList(router().ubus, { files: 'x' }, STARTUP, EXT);
	assert.deepEqual([l.pages, l.notes], [[], []]);
});

// --- review: what a source may call on its own

test('definition: a source runs no command unless marked read-only, and then only a read subcommand', () => {
	const exec = (params: string[], extra: object = {}) => ({
		...base(), sources: { info: { object: 'file', method: 'exec', params: { command: '/usr/bin/speedtest-monitor', params }, parse: { as: 'tsv', from: 'stdout' }, ...extra } },
	});
	refused('demo.json', exec(['history', '86400']), /readonlyExec/);
	refused('demo.json', exec(['start', 'librespeed'], { readonlyExec: true, poll: 3 }), /not a read/);
	refused('demo.json', exec(['run', 'librespeed'], { readonlyExec: true }), /not a read/);
	refused('demo.json', exec([], { readonlyExec: true }), /not a read/);
	refused('demo.json', exec(['history', '86400'], { readonlyExec: 'yes' }), /true or false/);
	refused('demo.json', { ...base(), sources: { info: { object: 'system', method: 'info', parse: { as: 'json' }, readonlyExec: true } } }, /only for file exec/);
	assert.ok(shown('demo.json', exec(['history', '86400'], { readonlyExec: true })));
	// a button's exec needs no mark
	assert.ok(shown('demo.json', { ...base(), actions: { a: { label: 'A', call: { object: 'file', method: 'exec', params: { command: '/usr/bin/x', params: ['start'] } } } } }));
});

test('definition: a source calls only read verbs; anything else is a button', () => {
	const src = (object: string, method: string) => ({ ...base(), sources: { info: { object, method, parse: { as: 'json' } } } });
	for (const [o, m] of [['system', 'watchdog'], ['network.interface.wan', 'renew'], ['service', 'event'], ['hostapd.wlan0', 'switch_chan'], ['log', 'write']])
		refused('demo.json', src(o, m), /only a button/);
	// a name that says nothing of an effect: a newer client may know it as a read
	for (const [o, m] of [['x', 'getaway2'], ['x', 'listen']]) leftOut('demo.json', src(o, m), /only a button/);
	for (const [o, m] of [['system', 'info'], ['system', 'board'], ['network.interface', 'dump'], ['iwinfo', 'assoclist'], ['dhcp', 'ipv4leases'], ['luci', 'getFeatures'], ['x', 'get_status'], ['x', 'status']])
		assert.ok(shown('demo.json', src(o, m)), `${o} ${m}`);
	// an action may call what a source may not
	assert.ok(shown('demo.json', { ...base(), actions: { a: { label: 'A', call: { object: 'system', method: 'watchdog' } } } }));
});

test('definition: then can\'t go round', () => {
	const s = (then: string[]) => ({ object: 'system', method: 'info', parse: { as: 'json' }, then });
	refused('demo.json', { ...base(), sources: { info: s(['info']) } }, /cycle/);
	refused('demo.json', { ...base(), sources: { info: s(['b']), b: s(['c']), c: s(['info']) } }, /cycle/);
	assert.ok(shown('demo.json', { ...base(), sources: { info: s(['b', 'c']), b: s(['c']), c: s([]) } }));
});

test('definition: invisible and direction-changing characters are refused', () => {
	for (const c of ['‎', '‏', '؜', '​', '‌', '‍', '⁠', '﻿'])
		refused('demo.json', { ...base(), title: `De${c}mo` }, /control characters/);
});

test('listing: a title a built-in page has leaves the page out', async () => {
	const def = (id: string, title: string) => ({ name: `${id}.json`, key: '1', text: JSON.stringify(v2({ ...base(), id, title })) });
	const r = router({ 'session.access': { result: [0, { access: true }] } });
	const l = await loadExtList(r.ubus, { files: [def('mine', 'Firmware'), def('other', ' packages '), def('ok', 'Speed test')] }, STARTUP,
		{ ...EXT, reserved: ['Firmware', 'Packages'] });
	assert.deepEqual(l.pages.map(p => p.id), ['ok']);
	assert.deepEqual(l.notes.map(e => [e.file, e.path]), [['mine.json', '/p/mine'], ['other.json', '/p/other']]);
	assert.match(l.notes[0].text, /built-in page/);
});

test('values: a URL\'s password is masked', () => {
	assert.equal(formatValue('https://user:secret@speed.example/backend', 'url'), 'https://user:***@speed.example/backend');
	assert.equal(formatValue('https://a:b@c@host/x', 'url'), 'https://a:***@host/x');
	assert.equal(formatValue('iperf.example.net:5202', 'url'), 'iperf.example.net:5202');
	assert.equal(formatValue('https://speed.example/backend', 'url'), 'https://speed.example/backend');
});

test('the checks for listing extensions and their guards are in access.ts (the main bundle)', () => {
	assert.deepEqual([...extListNeeds, ...extGuardsNeeds], [{ scope: 'ubus', object: 'sewr-ext', function: 'list' }, { scope: 'ubus', object: 'sewr-ext', function: 'guards' }]);
});

test('the speedtest page: history runs only marked read-only; the server column masks passwords', () => {
	const p = page('speedtest-monitor.json', SPEEDTEST);
	assert.equal((p.sources.get('history') as any).readonlyExec, true);
	const servers = allBlocks(p.blocks).flatMap(b => (b.type === 'table' ? b.columns : [])).filter(c => c.label === 'Server');
	assert.ok(servers.length && servers.every(c => c.sub?.format === 'url'));
});

test('a run that never cleared its status: busy for maxSeconds, then offered again with how long', () => {
	const p = page('speedtest-monitor.json', SPEEDTEST);
	const run = p.actions.get('run_librespeed')!;
	const now = 1791243200;
	const rows = (status?: string) => (s: string) => (s === 'librespeed' ? [{ type: 'file' } as any] : s === 'status' ? (status ? parseTsv(status, ['phase', 'method', 'started']) : []) : undefined);
	assert.deepEqual(actionState(run, rows(), now), { missing: false, busy: false });
	assert.deepEqual(actionState(run, rows(`download\tlibrespeed\t${now - 60}`), now), { missing: false, busy: true });
	assert.deepEqual(actionState(run, rows(`download\tlibrespeed\t${now - 3600}`), now), { missing: false, busy: false, staleFor: 3600 });
	assert.deepEqual(actionState(run, s => (s === 'status' ? [] : undefined), now), { missing: true, busy: false });
});

// --- re-review

test('definition: named reads only on the objects that have them; procd\'s service state is a button', () => {
	const src = (object: string, method: string) => ({ ...base(), sources: { info: { object, method, parse: { as: 'json' } } } });
	// starts and stops services
	refused('demo.json', src('service', 'state'), /only a button/);
	// a read on another object: not one this client knows to only read there (a newer one may)
	for (const [o, m] of [['service', 'version'], ['x', 'leases'], ['hostapd.wlan0', 'devices'], ['x', 'assoclist'], ['network', 'ipv4leases']])
		leftOut('demo.json', src(o, m), /only a button/);
	for (const [o, m] of [['iwinfo', 'assoclist'], ['iwinfo', 'devices'], ['iwinfo', 'freqlist'], ['dhcp', 'ipv4leases'], ['dhcp', 'ipv6leases']])
		assert.ok(shown('demo.json', src(o, m)), `${o} ${m}`);
});

test('definition: a read verb with an effect after it is a button', () => {
	const src = (method: string) => ({ ...base(), sources: { info: { object: 'x', method, parse: { as: 'json' } } } });
	for (const m of ['get_and_reset', 'listAndDelete', 'getAndClear', 'read_flush', 'status_write', 'getStart', 'info_kill', 'dumpRemove', 'query_add', 'get_stop', 'getset'])
		refused('demo.json', src(m), /only a button/);
	// any effect word after the verb, not only the few a substring catches
	for (const m of ['get_and_reboot', 'getDown', 'info_apply', 'dump_install', 'listUpgrade', 'status_restart', 'get-kick', 'queryEnable'])
		refused('demo.json', src(m), /only a button/);
	for (const m of ['get_status', 'getFeatures', 'list', 'dump', 'getBoardJSON', 'get_state', 'getLoad', 'status_upstream'])
		assert.ok(shown('demo.json', src(m)), m);
	// state only as the whole name (procd's service state starts and stops services)
	refused('demo.json', { ...base(), sources: { info: { object: 'x', method: 'state', parse: { as: 'json' } } } }, /only a button/);
	// a readonlyExec subcommand the same way
	const exec = (sub: string) => ({ ...base(), sources: { info: { object: 'file', method: 'exec', params: { command: '/usr/bin/tool', params: [sub] }, parse: { as: 'json', from: 'stdout' }, readonlyExec: true } } });
	for (const sub of ['history_install', 'getDown', 'status_apply', 'state']) refused('demo.json', exec(sub), /only a button/);
	assert.ok(shown('demo.json', exec('history')));
});

test('definition: a readonlyExec source runs no wrapper that would run another command', () => {
	const exec = (command: string, params: string[]) => ({
		...base(), sources: { info: { object: 'file', method: 'exec', params: { command, params }, parse: { as: 'tsv', from: 'stdout' }, readonlyExec: true } },
	});
	for (const c of ['/usr/bin/env', '/bin/busybox', '/bin/sh', '/bin/ash', '/usr/bin/xargs', '/usr/bin/timeout', '/usr/bin/nohup', '/bin/bash', '/usr/bin/nice',
		'/sbin/start-stop-daemon', '/usr/bin/flock', '/usr/bin/ucode', '/usr/bin/lua', '/bin/ubus', '/usr/sbin/chroot', '/usr/bin/setsid', '/usr/bin/sudo'])
		refused('demo.json', exec(c, ['list', 'x']), /runs other commands/);
	assert.ok(shown('demo.json', exec('/usr/bin/speedtest-monitor', ['history', '60'])));
});

// --- a page's data, as both clients show it (views/plugin-page.ts)

const until = async (ok: () => boolean, ms = 2000) => {
	const end = Date.now() + ms;
	while (!ok()) {
		if (Date.now() > end) throw new Error('timed out');
		await new Promise(r => setTimeout(r, 2));
	}
};

const demo = (over: object = {}): PluginPage => page('demo.json', {
		sewr: 1, id: 'demo', title: 'Demo',
		inputs: { period: { label: 'Period', choices: [['3600', 'Hour'], ['86400', 'Day']], default: '3600' } },
		sources: {
			info: { object: 'system', method: 'info', parse: { as: 'json' }, poll: 5 },
			board: { object: 'system', method: 'board', parse: { as: 'json' }, params: { span: { input: 'period' } } },
		},
		actions: { go: { label: 'Run now', call: { object: 'file', method: 'exec', params: { command: '/usr/bin/demo', params: ['run'] } }, refresh: ['info'], done: 'Started' } },
		blocks: [
			{ type: 'input', input: 'period' },
			{ type: 'values', source: 'info', items: [{ label: 'Uptime', field: 'uptime', format: 'seconds' }] },
			{ type: 'actions', actions: ['go'] },
			{ type: 'values', source: 'board', items: [{ label: 'Model', field: 'model' }] },
		],
		...over,
	});

const allowAll = (p: PluginPage) => new Map(pluginPageChecks(p).map(c => [accessKey(c), true]));

test('plugin page: loaded in one request, an input reloads what takes it, a button refreshes what it says', async () => {
	const r = router({ 'file.exec': { result: [0, { code: 0 }] } });
	const page = demo();
	// polls that never come (a failing test doesn't leave them running)
	const d = new PluginPageData(r.ubus, page, allowAll(page), undefined, { timers: { set: () => 0, clear: () => {} } });
	d.start();
	await until(() => d.state.loaded);
	assert.deepEqual(r.requests[0], ['system.info', 'system.board']);
	assert.equal(valuesRow(page.blocks[1] as any, d.rows('info')!)?.uptime, '724636');
	assert.deepEqual(cellText((page.blocks[1] as any).items[0], d.rows('info')![0]), { main: '724636s', sub: undefined });
	d.setInput('period', '86400');
	await until(() => r.requests.some(q => q.length === 1 && q[0] === 'system.board'));
	assert.equal(r.bodies.at(-1).params?.[3]?.span ?? r.bodies.at(-1)[0]?.params[3].span, '86400');
	await d.run('go');
	assert.deepEqual(d.state.result, { action: 'go', ok: true, message: 'Started' });
	assert.deepEqual(actionsView(d, page.blocks[2] as any).actions.map(a => a.id), ['go']);
	d.stop();
});

test('plugin page: a failing source said once, by the first block shown that draws it (of a tabs block, the tab chosen); the others draw the rows last loaded, or say see above', async () => {
	let fail = false;
	const r = endpoint(c => (c.object === 'system' && c.method === 'info' ? (fail ? { result: [5] } : { result: [0, { uptime: 5, load: [1, 2, 3] }] }) : undefined));
	const page = menuPage('demo.json', v2({
		sewr: 1, id: 'demo', title: 'Demo',
		sources: { info: { object: 'system', method: 'board', parse: { as: 'json' } }, up: { object: 'system', method: 'info', parse: { as: 'json' } } },
		blocks: [
			{ type: 'tabs', tabs: [
				{ label: 'One', blocks: [{ type: 'values', source: 'up', items: [{ label: 'Uptime', field: 'uptime' }] }] },
				{ label: 'Two', blocks: [{ type: 'table', source: 'up', columns: [{ label: 'Uptime', field: 'uptime' }] }] },
			] },
			{ type: 'values', source: 'up', items: [{ label: 'Uptime', field: 'uptime' }] },
			{ type: 'values', source: 'info', items: [{ label: 'X', field: 'x' }] },
		],
	}));
	const d = new PluginPageData(r.ubus, page, allowAll(page));
	const tabs = page.blocks[0] as Extract<typeof page.blocks[0], { type: 'tabs' }>;
	const [one, two] = tabs.tabs.map(t => t.blocks[0] as any), after = page.blocks[1] as any, info = page.blocks[2] as any;
	await d.load();
	assert.deepEqual([one, two, after].map(b => d.blockSource(b)?.rows?.length), [1, 1, 1]);
	// (the other source's failure is its own block's)
	assert.match(d.blockSource(info)?.error ?? '', /not available/);
	fail = true;
	await d.load();
	const e = d.state.data.up.error!;
	assert.ok(e);
	// the tab chosen's block says it; the rows last loaded stay on each, no error on the others
	assert.equal(d.blockSource(one)?.error, e);
	assert.equal(d.blockSource(one)?.rows?.length, 1);
	assert.deepEqual([d.blockSource(two), d.blockSource(after)].map(x => [x?.error, x?.rows?.length]), [[undefined, 1], [undefined, 1]]);
	// the other tab chosen: its block says it
	d.chooseTab(tabs, 1);
	assert.equal(d.blockSource(two)?.error, e);
	assert.equal(d.blockSource(one)?.error, undefined);
	d.stop();
	// none loaded yet: the others say see above
	const g = new PluginPageData(r.ubus, page, allowAll(page));
	await g.load();
	assert.equal(g.blockSource(one)?.error, g.state.data.up.error);
	assert.deepEqual([g.blockSource(two), g.blockSource(after)], [{ note: SAID_ABOVE() }, { note: SAID_ABOVE() }]);
	g.stop();
});

test('plugin page: polls while visible, stopped while not and with the page; a gone session signs in again', async () => {
	const r = router();
	const page = demo();
	let visible = true;
	const subs = new Set<() => void>();
	let gone = 0;
	// the polls' timers, fired by the test: [what, ms]
	const due = new Map<number, [() => void, number]>();
	let tn = 0;
	const timers = { set: (fn: () => void, ms: number) => (due.set(++tn, [fn, ms]), tn), clear: (t: unknown) => void due.delete(t as number) };
	const fire = () => {
		const now = [...due];
		due.clear();
		now.forEach(([, [fn]]) => fn());
	};
	const d = new PluginPageData(r.ubus, page, allowAll(page), { expired: () => gone++ }, {
		visibility: { visible: () => visible, subscribe: fn => (subs.add(fn), () => subs.delete(fn)) }, timers,
	});
	d.start();
	await until(() => d.state.loaded && due.size === 1);
	assert.deepEqual([...due.values()].map(([, ms]) => ms), [5000], 'info polled every 5 s');
	fire();
	await until(() => r.calls.filter(c => c === 'system.info').length >= 2 && due.size === 1);
	visible = false;
	subs.forEach(f => f());
	assert.equal(due.size, 0, 'no polls while hidden');
	visible = true;
	subs.forEach(f => f());
	await until(() => r.calls.filter(c => c === 'system.info').length >= 3);
	d.stop();
	assert.equal(due.size, 0, 'none once stopped');
	const e = endpoint(() => denied);
	const g = new PluginPageData(e.ubus, page, allowAll(page), { expired: () => gone++ }, { timers });
	g.start();
	await until(() => gone === 1);
	g.stop();
});

test('plugin page: the listing checked, what the session may use of each; a chart as core\'s chart', async () => {
	const page = demo();
	const def = JSON.stringify(v2({
		id: 'demo', title: 'Demo', sources: { info: { object: 'system', method: 'info', parse: { as: 'json' } } },
		blocks: [{ type: 'values', source: 'info', items: [{ label: 'Uptime', field: 'uptime', format: 'seconds' }] }],
	}));
	const r = router({ 'session.access': { result: [0, { access: true }] } });
	const l = await loadExtList(r.ubus, { files: [{ name: 'demo.json', key: '1', text: def }, { name: 'bad.json', key: '2', text: '{' }] }, STARTUP, { ...EXT, reserved: ['Overview'] });
	assert.deepEqual(l.pages.map(p => p.path), ['/p/demo']);
	assert.ok(l.notes.some(n => n.file === 'bad.json' && /not JSON/.test(n.text)));
	assert.equal(typeof l.key, 'string');

	const chart = { type: 'chart' as const, source: 'x', x: 't', series: [{ field: 'v', label: 'Speed' }], format: 'bps' as const };
	const c = pluginChart(chart, [{ t: '100', v: '5000000' }, { t: '200', v: '8000000' }], {}, 300);
	assert.equal(c.series.length, 1);
	assert.equal(c.series[0].slot, 1);
	assert.equal(c.end, 300);
	assert.equal(c.span, 3600);
	assert.ok(c.domain[1] >= 8_000_000);
	assert.match(c.format(8_000_000), /8(\.0+)? Mbit\/s/);
	assert.deepEqual([c.measure, c.shape, c.forms], [undefined, undefined, undefined]);
	void page;
});

test('a chart\'s measure, shape and forms: what fits, the form drawn', () => {
	assert.deepEqual(measureForms(), ['line', 'area', 'bars']);
	assert.deepEqual(measureForms('total', 'pair'), ['bars']);
	assert.deepEqual(measureForms('total', 'parts'), ['bars', 'area']);
	assert.deepEqual(measureForms('event', 'pair'), ['dots']);
	// as now without them: a line, and a line when a theme wants dots
	assert.equal(chartForm({}), 'line');
	assert.equal(chartForm({}, 'area'), 'area');
	assert.equal(chartForm({}, 'dots'), 'line');
	// the chart's own list narrows what fits; one form fixes it
	assert.deepEqual(allowedForms({ forms: ['bars', 'line'] }), ['bars', 'line']);
	assert.equal(chartForm({ forms: ['bars', 'line'] }), 'bars');
	assert.equal(chartForm({ forms: ['bars', 'line'] }, 'area'), 'bars');
	assert.equal(chartForm({ measure: 'total', forms: ['bars'] }, 'line'), 'bars');
	// a list of none that fit: what the measure fits
	assert.deepEqual(allowedForms({ measure: 'event', forms: ['line'] }), ['dots']);

	// the packages' charts say theirs
	const speed = allBlocks(page('speedtest-monitor.json', SPEEDTEST).blocks).filter(b => b.type === 'chart');
	assert.deepEqual(speed.map(b => b.type === 'chart' && [b.measure, b.shape, b.forms]), [['event', 'pair', undefined], ['event', undefined, undefined]]);
	const vnstat = page('vnstat2.json', readFileSync(new URL('../../../packages/sewr-app-vnstat2/root/usr/share/sewr/ext.d/vnstat2.json', import.meta.url), 'utf8'));
	const hours = vnstat.blocks.find(b => b.type === 'chart')!;
	assert.ok(hours.type === 'chart');
	assert.equal(chartForm(pluginChart(hours, [], {}), 'line'), 'bars');
	// a pair's second series is its out side
	const rows = [{ timestamp: '3600', name: 'wan', rx: '400', tx: '100' }, { timestamp: '7200', name: 'wan', rx: '800', tx: '200' }];
	assert.deepEqual(pluginChart(hours, rows, {}, 7200).series.map(x => x.out ?? false), [false, true]);
});

test('a tile: its row\'s value, its trend from another source, its state; refused or left out with why', () => {
	const def = (tile: object) => ({ ...base(), sources: { ...base().sources, hist: { object: 'system', method: 'info', parse: { as: 'json' } } }, blocks: [{ type: 'tile', title: 'Download', source: 'info', ...tile }] });
	const p = page('demo.json', def({
		value: { field: 'dl', format: 'bps' }, measure: 'event',
		state: { field: 'status', ok: ['ok'], problem: ['failed'], map: { failed: 'Failed', slow: 'Slow' } },
		trend: { source: 'hist', x: 'ts', span: 86400 },
	}));
	const b = p.blocks[0];
	assert.ok(b.type === 'tile');
	assert.deepEqual(b.trend, { source: 'hist', x: 'ts', field: 'dl', span: 86400 });
	const hist = [{ ts: '1000', dl: '5000000' }, { ts: '2000', dl: '8000000' }];
	const t = pluginTile(b, [{ dl: '8000000', status: 'ok' }], hist, {}, 3000);
	assert.match(t.value, /^8(\.0+)? Mbit\/s$/);
	assert.equal(t.state, undefined);
	assert.equal(t.chart?.series[0].points.length, 2);
	assert.equal(chartForm(t.chart!, 'line'), 'dots');
	assert.deepEqual(pluginTile(b, [{ dl: '1', status: 'slow' }], [], {}).state, { severity: 'warning', text: 'Slow' });
	assert.deepEqual(pluginTile(b, [{ status: 'failed' }], [], {}), { key: 'Download', title: 'Download', value: '–', state: { severity: 'problem', text: 'Failed' } });
	refused('demo.json', def({ value: { field: 'dl' }, trend: { source: 'nope', x: 'ts' } }), /no source “nope”/);
	refused('demo.json', { ...def({}), blocks: [{ type: 'tile', source: 'info', value: { field: 'dl' } }] }, /title/);
	leftOut('demo.json', def({ value: { field: 'dl' }, shape: 'pair' }), /unknown key “shape”/);
	leftOut('demo.json', def({ value: { field: 'dl' }, measure: 'total', forms: ['line'] }), /doesn't fit/);
});

test('a chart laid out in its form: parts stacked, a pair\'s out side below zero, the axis even; bars where a bucket or an interval is', () => {
	const chart = (over: Partial<Chart>): Chart => ({
		series: [
			{ key: 'a', label: 'A', slot: 1, points: [[100, 2], [200, 4]] },
			{ key: 'b', label: 'B', slot: 2, points: [[100, 1], [200, 3]] },
		],
		end: 200, span: 200, domain: [0, 5], format: v => String(v), gap: 150, ...over,
	});
	const line = chartLayout(chart({ shape: 'parts' }), 'line');
	assert.equal(line.form, 'line');
	assert.deepEqual(line.series[1].points, [[100, 1, 1], [200, 3, 3]]);
	const parts = chartLayout(chart({ shape: 'parts' }), 'area');
	assert.deepEqual(parts.series[1].points, [[100, 2, 3], [200, 4, 7]]);
	assert.deepEqual(parts.domain, [0, 10]);
	const pair = chartLayout(chart({ shape: 'pair', series: chart({}).series.map((x, i) => ({ ...x, out: i === 1 })) }), 'bars');
	assert.deepEqual(pair.series[1].points, [[100, 0, -1], [200, 0, -3]]);
	assert.deepEqual(pair.domain, [-5, 5]);
	assert.equal(pair.axis(-5), '5');
	assert.deepEqual([pair.bar, pair.beside], [[-100, 0], 1]);
	const totals = chartLayout(chart({ measure: 'total' }), 'line');
	assert.deepEqual([totals.form, totals.bar, totals.beside], ['bars', [0, 100], 2]);
});

test('plugin page: no polls while the router doesn\'t answer, all of them once it does; opened while it doesn\'t, nothing until it does; what a failed request left loads again', async () => {
	const r = router();
	const page = demo();
	const due = new Map<number, () => void>();
	let tn = 0;
	const timers = { set: (fn: () => void) => (due.set(++tn, fn), tn), clear: (t: unknown) => void due.delete(t as number) };
	// the shell's word on the router (Reachability, Live)
	const reach = new class extends Store<{ reachable: boolean }> {
		set(reachable: boolean) {
			this.setState({ reachable });
		}
	}({ reachable: true });
	const d = new PluginPageData(r.ubus, page, allowAll(page), undefined, { timers, reachable: reach });
	d.start();
	try {
		await until(() => d.state.loaded && due.size === 1);
		reach.set(false);
		assert.equal(due.size, 0, 'no polls while it doesn\'t answer');
		const n = r.calls.filter(c => c === 'system.info').length;
		reach.set(true);
		await until(() => r.calls.filter(c => c === 'system.info').length === n + 1 && due.size === 1);
	} finally {
		d.stop();
	}

	// opened while the router doesn't answer: nothing asked until it does,
	// then everything once; a source a failed request left with an error loads
	// again when it's back, one whose call the router refused doesn't
	const e = router({ 'system.board': { result: [4] } });
	const offline = new class extends Store<{ reachable: boolean }> {
		set(reachable: boolean) {
			this.setState({ reachable });
		}
	}({ reachable: false });
	const g = new PluginPageData(e.ubus, page, allowAll(page), undefined, { timers: { set: () => 0, clear: () => {} }, reachable: offline });
	g.start();
	try {
		await new Promise(res => setTimeout(res, 20));
		assert.equal(e.requests.length, 0, 'nothing asked while it doesn\'t answer');
		assert.equal(g.state.loaded, false);
		offline.set(true);
		await until(() => g.state.loaded);
		assert.deepEqual(e.requests, [['system.info', 'system.board']], 'everything, once');
		assert.ok(g.rows('info') !== undefined && g.state.data.board?.error !== undefined);
		// the link goes down during a load: info and board fail as a request
		e.down = true;
		await g.load();
		e.down = false;
		const n = e.requests.length;
		offline.set(false);
		offline.set(true);
		await until(() => e.requests.length > n);
		await new Promise(res => setTimeout(res, 20));
		assert.equal(e.requests.length, n + 1, 'one request');
		assert.deepEqual(new Set(e.requests.at(-1)), new Set(['system.info', 'system.board']));
		// board refused by the router itself: not asked again on the next return
		const m = e.requests.length;
		offline.set(false);
		offline.set(true);
		await until(() => e.requests.length > m);
		await new Promise(res => setTimeout(res, 20));
		assert.deepEqual(e.requests.slice(m), [['system.info']], 'the polled one only');
	} finally {
		g.stop();
	}
});

test('plugin list: what a page needs to be written (its form\'s config); the same listing again keeps the pages', async () => {
	assert.deepEqual(pluginPageNeeds(demo()), { read: [] });
	const withForm = page('f.json', {
		id: 'f', title: 'F', form: { config: 'demo', sections: [{ title: 'S', section: 'main', fields: [{ option: 'x', label: 'X', type: 'text' }] }] },
		blocks: [{ type: 'form' }],
	});
	assert.ok(pluginPageNeeds(withForm).write!.length > 0);
	const r = router({ 'session.access': { result: [0, { access: true }] } });
	const reply = { files: [{ name: 'demo.json', key: '1', text: JSON.stringify(v2({ id: 'demo', title: 'Demo', blocks: [{ type: 'text', text: 'hi' }] })) }] };
	const first = await nextExtList(r.ubus, reply, STARTUP, EXT, undefined);
	assert.ok(first !== 'keep' && first.pages.length === 1);
	assert.equal(await nextExtList(r.ubus, reply, STARTUP, EXT, first.key), 'keep');
});

test('plugin list: the same listing again, its texts left out as the client has them, keeps the pages; a changed key or answer doesn\'t', async () => {
	const r = router({ 'session.access': { result: [0, { access: true }] } });
	const text = JSON.stringify(v2(base()));
	const files = new Map();
	const o = { ...EXT, files };
	const first = await nextExtList(r.ubus, { files: [{ name: 'demo.json', key: '1:1', text }], version: 'dev' }, STARTUP, o, undefined);
	assert.ok(first !== 'keep' && first.pages.length === 1);
	// again: the router sends the key only (the client has the text)
	assert.equal(await nextExtList(r.ubus, { files: [{ name: 'demo.json', key: '1:1' }], version: 'dev' }, STARTUP, o, first.key), 'keep');
	// the file changed: its new key (and text) makes a new list
	const changed = await nextExtList(r.ubus, { files: [{ name: 'demo.json', key: '1:2', text }], version: 'dev' }, STARTUP, o, first.key);
	assert.notEqual(changed, 'keep');
	// another access answer too
	const denied = router({ 'session.access': { result: [0, { access: false }] } });
	assert.notEqual(await nextExtList(denied.ubus, { files: [{ name: 'demo.json', key: '1:2' }], version: 'dev' }, STARTUP, o, (changed as any).key), 'keep');
});

// --- lists of sections (every section of a type), as ddns services and pbr policies

const listForm = (section: object, more: object[] = []) => ({
	...base(), form: { config: 'demo', sections: [{ title: 'Rows', type: 'policy', fields: [{ option: 'name', label: 'Name', type: 'text' }], ...section }, ...more] },
});

test('definition: a form section can be every section of a type', () => {
	const p = page('demo.json', JSON.stringify(listForm({
		rowTitle: { option: 'name', fallback: 'New policy' },
		summary: [{ option: 'src', label: 'from' }, 'dest'],
		add: { label: 'Add a policy', values: { enabled: '1', proto: ['tcp', 'udp'] } },
		remove: true, sortable: true, empty: 'No policies.',
		fields: [
			{ option: 'name', label: 'Name', type: 'text' }, { option: 'enabled', label: 'On', type: 'flag' },
			{ option: 'src', label: 'Source', type: 'text' }, { option: 'dest', label: 'Destination', type: 'text' },
			{ option: 'proto', label: 'Protocols', type: 'list', choices: [['tcp', 'TCP'], ['udp', 'UDP']] },
		],
	})));
	const s = p.form!.sections[0];
	assert.ok('type' in s);
	if (!('type' in s)) return;
	assert.equal(s.type, 'policy');
	assert.deepEqual(s.rowTitle, { option: 'name', fallback: 'New policy' });
	assert.deepEqual(s.summary, [{ option: 'src', label: 'from' }, { option: 'dest' }]);
	assert.deepEqual(s.add, { label: 'Add a policy', values: { enabled: '1', proto: ['tcp', 'udp'] } });
	assert.deepEqual([s.remove, s.sortable, s.empty, s.named], [true, true, 'No policies.', undefined]);
	// the least: a type and fields; nothing to add, remove or reorder
	const least = page('demo.json', JSON.stringify(listForm({}))).form!.sections[0];
	assert.ok('type' in least && !least.add && !least.remove && !least.sortable && !least.named);
});

test('definition: lists of sections refused with why', () => {
	refused('demo.json', listForm({ section: 'main' }), /a section or a type, not both/);
	refused('demo.json', listForm({ type: '@policy[0]' }), /type: not a valid name/);
	refused('demo.json', { ...base(), form: { config: 'demo', sections: [{ title: 'S', fields: [{ option: 'a', label: 'A', type: 'text' }] }] } }, /a section or a type/);
	refused('demo.json', listForm({ rowTitle: { option: 'nope' } }), /rowTitle: no field “nope”/);
	refused('demo.json', listForm({ rowTitle: { fallback: '' } }), /rowTitle.fallback: empty/);
	refused('demo.json', listForm({ summary: ['nope'] }), /summary\[0\]: no field “nope”/);
	refused('demo.json', listForm({ summary: ['name', 'name', 'name', 'name', 'name'] }), /summary: more than 4/);
	refused('demo.json', listForm({ add: { values: {} } }), /add: “label” is missing/);
	refused('demo.json', listForm({ add: { label: 'Add', values: { other: 'x' } } }), /add.values: no field “other”/);
	refused('demo.json', listForm({ add: { label: 'Add', values: { name: 1 } } }), /add.values.name: not a value/);
	refused('demo.json', listForm({ named: {} }), /named: “label” is missing/);
	refused('demo.json', listForm({ add: { label: 'Add' }, named: true }), /named: not an object/);
	refused('demo.json', listForm({ remove: 'yes' }), /remove: not true or false/);
	refused('demo.json', listForm({ empty: 'x‮' }), /empty: control characters/);
	// keys of a list only on a list, and a type once, not also as one of its sections
	refused('demo.json', { ...base(), form: { config: 'demo', sections: [{ title: 'S', section: 'main', sortable: true, fields: [{ option: 'a', label: 'A', type: 'text' }] }] } },
		/sortable: only for a type's sections/);
	refused('demo.json', listForm({}, [{ title: 'Again', type: 'policy', fields: [{ option: 'a', label: 'A', type: 'text' }] }]), /a type twice/);
	refused('demo.json', listForm({}, [{ title: 'First', section: '@policy[0]', fields: [{ option: 'a', label: 'A', type: 'text' }] }]), /@policy\[0\] is one of the policy sections/);
});

test('form: a list of sections in the form layer: titles, summaries, add, remove and order from the definition', async () => {
	const p = page('demo.json', JSON.stringify({
		...base(), form: {
			config: 'demo', sections: [
				{
					title: 'Services', type: 'service', rowTitle: { fallback: 'New service' }, summary: ['domain'],
					add: { label: 'Add a service', values: { enabled: '1' } }, named: { label: 'Name', placeholder: 'e.g. myddns_ipv4' }, remove: true,
					fields: [{ option: 'enabled', label: 'On', type: 'flag' }, { option: 'domain', label: 'Domain', type: 'text' }],
				},
				{
					title: 'Policies', type: 'policy', rowTitle: { option: 'name', fallback: 'Unnamed policy' },
					summary: [{ option: 'src_addr', label: 'from' }, { option: 'interface', label: 'via' }],
					add: { label: 'Add a policy' }, remove: true, sortable: true, empty: 'No policies.',
					fields: [
						{ option: 'name', label: 'Name', type: 'text' }, { option: 'src_addr', label: 'Source', type: 'list' },
						{ option: 'interface', label: 'Interface', type: 'select', choices: [['wan', 'WAN'], ['vpn', 'VPN']] },
					],
				},
			],
		},
	}));
	const r = uciRouter(Date.now, {
		demo: [
			{ '.name': 'home', '.type': 'service', '.anonymous': false, enabled: '1', domain: 'home.example.net' },
			{ '.name': 'cfg01', '.type': 'policy', '.anonymous': true, name: 'Work laptop', src_addr: ['10.0.0.5', '10.0.0.6'], interface: 'vpn' },
			{ '.name': 'cfg02', '.type': 'policy', '.anonymous': true, interface: 'wan' },
		] as any,
	});
	const def = pluginFormDef(p.form!, () => undefined, () => false);
	const [services, policies] = def.sections;
	assert.ok('type' in services && 'type' in policies);
	if (!('type' in services) || !('type' in policies)) return;
	assert.equal((services.named as { label: string })?.label, 'Name');
	assert.ok(policies.sortable && !services.sortable && !policies.named);
	const form = new FormState(new Uci(r.ubus), def);
	assert.ok(await form.load());
	const rows = (i: number) => form.state.sections[i].rows;
	// named: the section's name; anonymous: the option, else the fallback (never cfg02)
	assert.deepEqual(rows(0).map(x => [x.title, x.summary]), [['home', 'home.example.net']]);
	assert.deepEqual(rows(1).map(x => [x.title, x.summary]), [['Work laptop', 'from 10.0.0.5 10.0.0.6 · via VPN'], ['Unnamed policy', 'via WAN']]);
	// a new named row: titled by the name typed, starting with add's values
	const n = form.add(0);
	assert.equal(rows(0)[n].title, 'New service');
	assert.equal(rows(0)[n].values.enabled, '1');
	form.change(0, NAME, 'work', n);
	assert.equal(rows(0)[n].title, 'work');
	form.change(0, 'domain', 'work.example.net', n);
	// policies: the second first, the first removed
	form.move(1, 1, -1);
	assert.deepEqual(rows(1).map(x => x.title), ['Unnamed policy', 'Work laptop']);
	form.remove(1, 1);
	assert.ok(await form.save());
	assert.ok(r.named.has('work'));
	assert.ok(r.staged.some(([c, op, sec]) => c === 'demo' && op === 'remove' && sec === 'cfg01'));
	assert.ok(r.staged.some(([c, op, sec, opt, val]) => c === 'demo' && op === 'set' && sec === 'work' && opt === 'domain' && val === 'work.example.net'));
});

test('form: a read-only list of sections (readOnlyUnless) offers no add, remove or reorder', () => {
	const p = page('demo.json', JSON.stringify(listForm({ add: { label: 'Add' }, remove: true, sortable: true, readOnlyUnless: 'info', readOnlyNote: 'Not installed.' })));
	const s = pluginFormDef(p.form!, () => undefined, () => true).sections[0];
	assert.ok('type' in s && !s.add && !s.remove && !s.sortable);
	assert.ok(s.fields.every(f => f.fixed));
	assert.match(s.help ?? '', /Not installed/);
});

test('definition: a list\'s starting values are values its fields take', () => {
	const fields = [
		{ option: 'name', label: 'Name', type: 'text' }, { option: 'on', label: 'On', type: 'flag' },
		{ option: 'n', label: 'N', type: 'number', min: 1, max: 10 }, { option: 'sel', label: 'Sel', type: 'select', choices: [['a', 'A'], ['b', 'B']] },
		{ option: 'protos', label: 'P', type: 'list', choices: [['tcp', 'TCP']] }, { option: 'host', label: 'Host', type: 'text', validate: 'host' },
	];
	const add = (values: object) => listForm({ fields, add: { label: 'Add', values } });
	refused('demo.json', add({ name: ['a', 'b'] }), /add.values.name: a list, for a text field/);
	refused('demo.json', add({ on: 'yes' }), /add.values.on: not 0 or 1/);
	refused('demo.json', add({ n: '11' }), /add.values.n: not a whole number from 1 to 10/);
	refused('demo.json', add({ n: '2.5' }), /add.values.n: not a whole number/);
	refused('demo.json', add({ sel: 'c' }), /add.values.sel: “c” isn't one of its field's choices/);
	refused('demo.json', add({ protos: ['udp'] }), /add.values.protos: “udp” isn't one of/);
	refused('demo.json', add({ host: 'not a host' }), /add.values.host: Not a host name or IP address/);
	const p = page('demo.json', JSON.stringify(add({ name: 'x', on: '1', n: '10', sel: 'b', protos: ['tcp'], host: '10.0.0.1' })));
	assert.ok('type' in p.form!.sections[0] && p.form!.sections[0].add!.values!.n === '10');
});

test('form: row titles by whether the section is anonymous: a named list without add titled by name, never cfgXXXXXX', async () => {
	const p = page('demo.json', JSON.stringify({
		...base(), form: {
			config: 'demo', sections: [
				{ title: 'Services', type: 'service', rowTitle: { option: 'label', fallback: 'Service' }, fields: [{ option: 'label', label: 'Label', type: 'text' }] },
			],
		},
	}));
	const r = uciRouter(Date.now, {
		demo: [
			{ '.name': 'myddns_ipv4', '.type': 'service', '.anonymous': false },
			{ '.name': 'cfg0a1b2c', '.type': 'service', '.anonymous': true },
			{ '.name': 'cfg0d1e2f', '.type': 'service', '.anonymous': true, label: 'Labelled' },
		] as any,
	});
	const form = new FormState(new Uci(r.ubus), pluginFormDef(p.form!, () => undefined, () => false));
	assert.ok(await form.load());
	assert.deepEqual(form.state.sections[0].rows.map(x => x.title), ['myddns_ipv4', 'Service', 'Labelled']);
});

test('form: a list leaves out a section the form has on its own', async () => {
	const p = page('demo.json', JSON.stringify({
		...base(), form: {
			config: 'demo', sections: [
				{ title: 'Global', section: 'global', fields: [{ option: 'x', label: 'X', type: 'text' }] },
				{ title: 'All', type: 'ddns', fields: [{ option: 'x', label: 'X', type: 'text' }] },
			],
		},
	}));
	const r = uciRouter(Date.now, {
		demo: [
			{ '.name': 'global', '.type': 'ddns', '.anonymous': false, x: '1' },
			{ '.name': 'other', '.type': 'ddns', '.anonymous': false, x: '2' },
		] as any,
	});
	const form = new FormState(new Uci(r.ubus), pluginFormDef(p.form!, () => undefined, () => false));
	assert.ok(await form.load());
	assert.deepEqual(form.state.sections[1].rows.map(x => x.title), ['other']);
});

test('form: a read-only named list asks for no names', () => {
	const p = page('demo.json', JSON.stringify(listForm({ add: { label: 'Add' }, named: { label: 'Name' }, readOnlyUnless: 'info' })));
	const s = pluginFormDef(p.form!, () => undefined, () => true).sections[0];
	assert.ok('type' in s && !s.named && !s.add);
});

// --- placement

test('definition: a page goes in a group, Plugins by default, with an order', () => {
	const plain = page('demo.json', JSON.stringify(base()));
	assert.deepEqual([plain.group, plain.order], ['Plugins', undefined]);
	const p = page('demo.json', JSON.stringify({ ...base(), group: 'Services', order: 10 }));
	assert.deepEqual([p.group, p.order], ['Services', 10]);
	for (const g of ['Status', 'Network', 'System', 'Plugins']) assert.equal(page('demo.json', JSON.stringify({ ...base(), group: g })).group, g);
	leftOut('demo.json', { ...base(), group: 'Tools' }, /unknown group “Tools”/);
	refused('demo.json', { ...base(), order: 100 }, /order: not a whole number from 0 to 99/);
	refused('demo.json', { ...base(), order: 1.5 }, /order: not a whole number/);
	// the speedtest monitor's, unchanged, stays where it was
	assert.equal(page('speedtest-monitor.json', SPEEDTEST).group, 'Plugins');
});

test('a value that isn\'t plain text is never drawn as it came: a cell, its second line, a chart\'s split', () => {
	const item = { label: 'A', field: 'a', format: 'text' as const, sub: { field: 'b', format: 'text' as const } };
	assert.deepEqual(cellText(item, { a: 'fine', b: 'also' }), { main: 'fine', sub: 'also' });
	assert.deepEqual(cellText(item, { a: 'x\u001b[2Jy', b: 'a\u009bb' }), { main: '(not plain text)', sub: '(not plain text)' });
	assert.equal(cellText(item, { a: 'two\nlines' }).main, '(not plain text)');
	assert.equal(cellText(item, { a: 'bi\u202edi' }).main, '(not plain text)');
	// part of a name (Persian, emoji sequences): as it is
	assert.equal(cellText(item, { a: 'می\u200cخواهم' }).main, 'می\u200cخواهم');
	const c = chartSeries({ type: 'chart', source: 's', x: 't', series: [{ field: 'v', label: 'V' }], splitBy: 'k', format: 'number' }, [{ t: '1', v: '2', k: 'a\u001bb' }]);
	assert.equal(c[0].label, 'V ((not plain text))');
});

test('a value is held to plain text as it came, not as formatted: a locale\'s marks in a time are the locale\'s', async () => {
	const { setLocale } = await import('../src/locale.ts');
	const { formatDateTime } = await import('../src/intl.ts');
	// ar-EG writes a date with U+200F between its parts
	setLocale('ar-EG');
	try {
		const shown = formatDateTime(new Date(1791230000 * 1000));
		assert.match(shown, /\u200f/);
		assert.equal(cellText({ label: 'T', field: 't', format: 'time' }, { t: '1791230000' }).main, shown);
	} finally {
		setLocale('en');
	}
});

test('an action\'s stderr line is held to plain text', () => {
	const a = { exit: {} } as unknown as Parameters<typeof execOutcome>[0];
	assert.equal(execOutcome(a, { code: 3, stderr: 'no route\n' }).message, 'Failed (exit status 3): no route');
	assert.equal(execOutcome(a, { code: 3, stderr: 'x\u001b]0;owned\u0007\n' }).message, 'Failed (exit status 3): (not plain text)');
});

test('a form\'s choices from a source: a label that isn\'t plain text is held, the value as it came (it\'s what\'s written)', () => {
	const rows: Record<string, string>[] = [{ v: 'lan', l: 'a\x1b]52;c;x\x07' }, { v: 'w\x1bn' }];
	const f = formFieldDef({ option: 'o', label: 'O', type: 'select', choicesFrom: { source: 's', value: 'v', label: 'l' } } as never, () => rows, false);
	assert.deepEqual((f.choices as () => unknown)(), [['lan', '(not plain text)'], ['w\x1bn', '(not plain text)']]);
});

test('a page list\'s row title and summary values are held, each on its own', () => {
	const def = pluginFormDef({ config: 'c', read: [], write: [], sections: [{ id: 's', title: 'S', type: 't', fields: [{ option: 'a', label: 'A', type: 'text' }, { option: 'b', label: 'B', type: 'text' }], rowTitle: { option: 'a', fallback: 'x' }, summary: [{ option: 'a' }, { option: 'b', label: 'B' }] }] } as never, () => undefined, () => false);
	const s = def.sections[0] as unknown as { rowTitle(v: object): string; summary(v: object): string };
	assert.equal(s.rowTitle({ a: 'n\x1b]0;x\x07' }), '(not plain text)');
	assert.equal(s.summary({ a: 'n\x9b', b: 'ok' }), '(not plain text) · B ok');
});
