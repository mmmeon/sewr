// The plugin packages (sewr-app-vnstat2, sewr-app-nlbwmon): their
// definitions through the clients' loading path, their sources fed replies
// shaped like the tools' output (fixtures/), their forms and their ACLs.
// Also sewr-app-ddns and sewr-app-pbr (below): their definitions, status sources,
// forms on sample configs (named and anonymous sections) and ACLs.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { type AccessCheck, accessKey, Ubus, Uci } from '../src/client.ts';
import { loadFollowUp } from '../src/startup.ts';
import { execOutcome } from '../src/reply.ts';
import { callChecks, chartSeries, concreteCall, formChecks, pageAccess, pageShown, parseSource, pluginFormDef, type PluginPage, pluginPageChecks, tableRows } from '../src/plugin-page.ts';
import { extGuardsNeeds, extListNeeds } from '../src/access.ts';
import { loadExtList } from '../src/views/ext-list.ts';
import { parsePage as parsePluginPage } from './ext-helpers.ts';
import { cellText, PluginPageData, rowButtonsView, rowValuesView, savedRows, valuesRow } from '../src/views/plugin-page.ts';
import { router, uciRouter } from './router.ts';
import { NAME } from '../src/form.ts';
import { FormState } from '../src/form-state.ts';


const repo = (p: string) => readFileSync(new URL(`../../../${p}`, import.meta.url), 'utf8');
const fixture = (p: string) => readFileSync(new URL(`./fixtures/${p}`, import.meta.url), 'utf8');

const VNSTAT = repo('packages/sewr-app-vnstat2/root/usr/share/sewr/ext.d/vnstat2.json');
const NLBW = repo('packages/sewr-app-nlbwmon/root/usr/share/sewr/ext.d/nlbwmon.json');
const ACL = {
	vnstat: JSON.parse(repo('packages/sewr-app-vnstat2/root/usr/share/rpcd/acl.d/vnstat2-sewr.json')),
	nlbw: JSON.parse(repo('packages/sewr-app-nlbwmon/root/usr/share/rpcd/acl.d/nlbwmon-sewr.json')),
};

// file exec replies by command line, as rpcd's file object gives them
const EXEC: Record<string, string> = {
	'/usr/sbin/nlbw -c json -g family -o -rx_bytes': fixture('nlbw-json-family.json'),
	'/usr/sbin/nlbw -c json -g family,mac,ip -o -rx_bytes': fixture('nlbw-json-hosts.json'),
	'/usr/sbin/nlbw -c json -g layer7 -o -rx_bytes': fixture('nlbw-json-protocols.json'),
	'/usr/sbin/nlbw -c commit': '',
};
const execReply = (p: any) => {
	const line = [p.command, ...(p.params ?? [])].join(' ');
	return own(EXEC, line) ? { result: [0, { code: 0, stdout: EXEC[line], stderr: '' }] } : { result: [0, { code: 1, stdout: '', stderr: `unknown: ${line}` }] };
};
const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

// the packages' own plugins (sewr-app-*/root/usr/share/rpcd/ucode/ID-sewr),
// their replies as packages/sewr/tests/defs.sh has them
const NLBW_GROUPS: Record<string, string> = { family: 'nlbw-json-family.json', 'family,mac,ip': 'nlbw-json-hosts.json', 'ip,layer7': 'nlbw-json-flows.json', layer7: 'nlbw-json-protocols.json' };
const VNSTAT_PERIODS: Record<string, [number, string]> = { f: [1, 'vnstat-json-f.json'], h: [48, 'vnstat-json-h.json'], d: [31, 'vnstat-json-d.json'], m: [12, 'vnstat-json-m.json'] };
const pluginCalls: [string, unknown][] = [];
const PLUGINS = {
	'vnstat2-sewr.get_traffic': (p: any) => {
		pluginCalls.push(['get_traffic', p]);
		const f = own(VNSTAT_PERIODS, p.period) ? VNSTAT_PERIODS[p.period] : undefined;
		return f && f[0] === p.count ? { result: [0, JSON.parse(fixture(f[1]))] } : { result: [2] };
	},
	'vnstat2-sewr.get_interface': (p: any) => {
		pluginCalls.push(['get_interface', p]);
		return p.interface === 'eth1'
			? { result: [0, { interface: 'eth1', today_rx: 2000000, today_tx: 300000, month_rx: 40000000000, month_tx: 5000000000 }] }
			: { result: [4] };
	},
	'vnstat2-sewr.remove_interface': (p: any) => ({ result: [0, { code: p.interface === 'br-lan' ? 0 : 1, stderr: p.interface === 'br-lan' ? 'Interface "br-lan" removed.' : 'Error: Interface not found.' }] }),
	'nlbwmon-sewr.get_periods': { result: [0, { periods: [{ period: '2026-10-01' }, { period: '2026-09-01' }, { period: 'not;a date' }] }] },
	'nlbwmon-sewr.get_period': (p: any) => {
		pluginCalls.push(['get_period', p]);
		if (!own(NLBW_GROUPS, p.group) || p.order !== '-rx_bytes' || !(p.period === '' || /^\d{4}-\d{2}-\d{2}$/.test(p.period))) return { result: [2] };
		// a past period: one family's row
		return { result: [0, p.period ? { columns: ['family', 'conns'], data: [[4, 7]] } : JSON.parse(fixture(NLBW_GROUPS[p.group]))] };
	},
};

const until = async (ok: () => boolean, ms = 2000) => {
	const end = Date.now() + ms;
	while (!ok()) {
		if (Date.now() > end) throw new Error('timed out');
		await new Promise(r => setTimeout(r, 2));
	}
};

// the sign-in's answers: the list and the guards allowed
const STARTUP = new Map([...extListNeeds, ...extGuardsNeeds].map(c => [accessKey(c), true]));

// definitions as the shell lists them (sewr-ext list), then checked, their
// backends installed (every guard answered present)
async function listedAs(files: { name: string; text: string }[]): Promise<PluginPage[]> {
	const r = router({
		'sewr-ext.list': () => ({ result: [0, { files: files.map((f, i) => ({ ...f, key: `1:${i}` })), skipped: [], version: 'dev' }] }),
		'sewr-ext.guards': (p: any) => ({ result: [0, { answers: p.guards.map(() => true) }] }),
		'session.access': { result: [0, { access: true }] },
	});
	const ext = (await loadFollowUp(r.ubus as Ubus, STARTUP, new Map())).ext;
	const l = await loadExtList(r.ubus as Ubus, ext, STARTUP, { reserved: [], newer: 'a newer sewr-web may know it' });
	assert.deepEqual(l.notes, []);
	return l.pages;
}
const listed = () => listedAs([{ name: 'nlbwmon.json', text: NLBW }, { name: 'vnstat2.json', text: VNSTAT }]);

// a page loaded as the web client loads it, every call allowed
async function loaded(p: PluginPage) {
	const r = router({ 'file.exec': execReply, ...PLUGINS });
	const d = new PluginPageData(r.ubus, p, new Map(pluginPageChecks(p).map(c => [accessKey(c), true])), undefined, { timers: { set: () => 0, clear: () => {} } });
	d.start();
	await until(() => d.state.loaded);
	return { d, r };
}

// what an ACL group grants: rpcd's file patterns per access, ubus methods
function grants(acl: any, level: 'read' | 'write'): (c: AccessCheck) => boolean {
	const g = Object.values(acl)[0] as any;
	const levels = level === 'read' ? [g.read] : [g.read, g.write];
	return c => levels.some(l => {
		if (c.scope === 'ubus') return (l.ubus?.[c.object] ?? []).includes(c.function);
		if (c.scope === 'file') return (l.file?.[c.object] ?? []).includes(c.function);
		if (c.scope === 'uci') return (l.uci ?? []).includes(c.object);
		return false;
	});
}

test('vnstat2 and nlbwmon: listed through sewr-ext, valid, in Status, within the size limit', async () => {
	const pages = await listed();
	assert.deepEqual(pages.map(p => [p.id, p.group, p.order]), [['nlbwmon', 'Status', 61], ['vnstat2', 'Status', 60]]);
	for (const t of [VNSTAT, NLBW]) assert.ok(Buffer.byteLength(t) < 32 * 1024 / 2);
});

test('vnstat2: totals, hours, days and months per interface from its plugin (vnstat --json)', async () => {
	const p = (await listed()).find(x => x.id === 'vnstat2')!;
	const { d, r } = await loaded(p);
	// the page's sources, then the values per row of the totals' rows
	assert.equal(r.requests.length, 2, 'two requests');
	assert.deepEqual(r.requests[1], ['vnstat2-sewr.get_interface', 'vnstat2-sewr.get_interface']);
	assert.deepEqual([...d.rows('totals')!].map(x => ({ ...x })), [
		{ rx: '51234567890', tx: '412345678901', name: 'br-lan', alias: 'LAN' },
		{ rx: '423456789012', tx: '49876543210', name: 'eth1', alias: '' },
	]);
	const totals = p.blocks[0] as any;
	assert.deepEqual(cellText(totals.columns[0], d.rows('totals')![0]), { main: 'br-lan', sub: 'LAN' });
	assert.match(cellText(totals.columns[2], d.rows('totals')![0]).main ?? "", /GiB/);

	const hourly = p.blocks.find(b => b.type === 'chart')!;
	if (hourly.type !== 'chart') return;
	const lines = chartSeries(hourly, d.rows('hours')!);
	assert.deepEqual(lines.map(l => [l.label, l.points.length]), [['Received (br-lan)', 4], ['Sent (br-lan)', 4], ['Received (eth1)', 4], ['Sent (eth1)', 4]]);
	assert.deepEqual(lines[0].points[0], [Date.UTC(2026, 9, 28, 10) / 1000, 100000000]);

	const days = p.blocks.find(b => b.type === 'table' && b.title === 'Days')!;
	const shown = tableRows(d.rows('days')!, days as any, 14);
	assert.equal(shown.length, 6);
	assert.deepEqual([shown[0].name, shown[0].timestamp, shown[0].rx], ['eth1', String(Date.UTC(2026, 9, 28) / 1000), '6000000000']);
	assert.equal(d.rows('months')!.length, 4);
	d.stop();
});

test('vnstat2: the settings: which interfaces vnStat monitors', async () => {
	const p = (await listed()).find(x => x.id === 'vnstat2')!;
	const def = pluginFormDef(p.form!, () => undefined, () => true);
	assert.equal(p.form!.config, 'vnstat');
	assert.deepEqual(def.sections.map(s => [('section' in s ? s.section : ''), s.fields.map(f => [f.option, f.type])]), [['@vnstat[0]', [['interface', 'list']]]]);
});

test('nlbwmon: per family, host and protocol from nlbw -c json, named by its columns', async () => {
	const p = (await listed()).find(x => x.id === 'nlbwmon')!;
	const { d } = await loaded(p);
	const hosts = d.rows('hosts')!;
	assert.equal(hosts.length, 3);
	assert.deepEqual({ ...hosts[1] }, {
		family: '6', port: '0', mac: 'a4:83:e7:12:34:56', ip: '2001:db8::20', conns: '900', rx_bytes: '3000000000', rx_pkts: '2400000', tx_bytes: '300000000', tx_pkts: '600000',
	});
	const hostTable = p.blocks.find(b => b.type === 'table' && b.title === 'Hosts') as any;
	assert.deepEqual(cellText(hostTable.columns[0], hosts[0]), { main: '192.168.1.20', sub: 'a4:83:e7:12:34:56' });
	assert.equal(cellText(hostTable.columns[1], hosts[1]).main, 'IPv6');
	assert.deepEqual(d.rows('protocols')!.map(x => x.layer7 ?? ''), ['HTTPS', '']);
	assert.deepEqual(d.rows('families')!.map(x => x.family), ['4', '6']);

	// the button: one fixed call, then the tables load again
	await d.run('commit');
	assert.deepEqual(d.state.result, { action: 'commit', ok: true, message: 'Database saved.' });
	d.stop();
});

test('nlbwmon: the settings as LuCI has them, the period as its raw value', async () => {
	const p = (await listed()).find(x => x.id === 'nlbwmon')!;
	const def = pluginFormDef(p.form!, () => undefined, () => true);
	assert.deepEqual(def.sections.flatMap(s => s.fields.map(f => f.option)), [
		'database_interval', 'local_network', 'database_limit', 'database_prealloc', 'database_compress', 'database_generations', 'commit_interval', 'refresh_interval', 'database_directory',
	]);
});

test('vnstat2 and nlbwmon: every call the pages make is in their ACL group, reads by read access; nothing else is granted', async () => {
	for (const p of await listed()) {
		const acl = p.id === 'vnstat2' ? ACL.vnstat : ACL.nlbw;
		const name = Object.keys(acl)[0];
		assert.ok(!name.startsWith('sewr'), `${name}: a sewr* group would reach logins with read 'sewr*'`);
		const read = grants(acl, 'read'), write = grants(acl, 'write');
		const by = (ok: (c: AccessCheck) => boolean, call: Parameters<typeof callChecks>[0]) => callChecks(call).some(set => set.every(ok));
		// sources: read access is enough
		for (const s of p.sources.values()) assert.ok(by(read, concreteCall(s, {})), `${name}: ${JSON.stringify(s.params)} by read access`);
		// the buttons only with write access
		for (const a of p.actions.values()) {
			const call = concreteCall(a.call, {});
			assert.ok(!by(read, call) && by(write, call), `${name}: ${JSON.stringify(a.call.params)} by write access only`);
		}
		// the form: reading by read access, writing by write access
		const f = formChecks(p.form!.config);
		assert.ok(f.read.every(read) && f.write.every(write) && !f.write.every(read), `${name}: the form`);
		// file patterns: exact command lines, no wildcards
		const g = acl[name];
		for (const l of [g.read, g.write]) for (const path of Object.keys(l.file ?? {})) assert.doesNotMatch(path, /[*?[]/);
		// nothing else: each ubus, file and uci grant is one some call of the
		// page needs, but vnstat2's commands that definitions before 0.1.7
		// ran directly (file exec), kept until the next breaking release
		// (docs/known-issues.md); its plugin runs vnstat through file exec
		// with no session, which asks no grant of this group
		const used = pluginPageChecks(p);
		const legacy = p.id === 'vnstat2' ? ['ubus file exec', ...['f 1', 'h 48', 'd 31', 'm 12'].map(a => `file /usr/bin/vnstat --json ${a} exec`)] : [];
		const unused: string[] = [];
		for (const l of [g.read, g.write]) {
			for (const [object, fns] of Object.entries(l.ubus ?? {}) as [string, string[]][]) for (const fn of fns) {
				if (!used.some(c => c.scope === 'ubus' && c.object === object && c.function === fn)) unused.push(`ubus ${object} ${fn}`);
			}
			for (const [path, fns] of Object.entries(l.file ?? {}) as [string, string[]][]) for (const fn of fns) {
				if (!used.some(c => c.scope === 'file' && c.object === path && c.function === fn)) unused.push(`file ${path} ${fn}`);
			}
			for (const config of (l.uci ?? []) as string[]) if (!used.some(c => c.scope === 'uci' && c.object === config)) unused.push(`uci ${config}`);
		}
		assert.deepEqual(unused, legacy, `${name}: granted, not used`);
	}
});

test('json sources: a * steps into each element, carrying its values; columnsAt names array rows', () => {
	const reply = JSON.parse(fixture('vnstat-json-d.json'));
	const rows = parseSource({ as: 'json', path: ['interfaces', '*', 'traffic', 'day'] }, reply);
	assert.equal(rows.length, 6);
	assert.equal(rows[0].name, 'br-lan');
	assert.equal(rows[0].date, undefined, 'objects are left out');
	// a row's own value wins over the one carried
	assert.deepEqual(parseSource({ as: 'json', path: ['a', '*', 'b'] }, { a: [{ id: 'up', b: [{ id: 'own' }, { x: 1 }] }] }).map(r => r.id), ['own', 'up']);
	// * over an object's values
	assert.deepEqual(parseSource({ as: 'json', path: ['*'] }, { eth0: { up: true }, eth1: { up: false } }).map(r => r.up), ['1', '0']);
	// columns from the reply; names it can't take skipped, the rest keep their place
	assert.deepEqual(parseSource({ as: 'json', path: ['data'], columnsAt: ['columns'] }, { columns: ['a', '__proto__', 'c'], data: [[1, 2, 3], 'x'] }).map(r => ({ ...r })),
		[{ a: '1', c: '3' }, { value: 'x' }]);
	assert.deepEqual(parseSource({ as: 'json', path: ['data'], columnsAt: ['nope'] }, { data: [[1]] }).map(r => ({ ...r })), [{}]);
	// checked in a definition
	const def = (parse: object) => parsePluginPage('demo.json', JSON.stringify({
		sewr: 1, id: 'demo', title: 'Demo', sources: { s: { object: 'system', method: 'info', parse } },
		blocks: [{ type: 'values', source: 's', items: [{ label: 'A', field: 'a' }] }],
	}));
	assert.ok(def({ as: 'json', path: ['a', '*'] }).ok);
	assert.ok(def({ as: 'json', path: ['data'], columnsAt: ['columns'] }).ok);
	assert.equal(def({ as: 'json', path: ['*', '*', '*'] }).ok, false);
	assert.equal(def({ as: 'json', path: ['a*'] }).ok, false);
	assert.equal(def({ as: 'tsv', columnsAt: ['x'] }).ok, false);
	assert.equal(def({ as: 'json', columnsAt: [] }).ok, false);
});

test('readonlyExec: a read subcommand or an allowed format option, then only bare words (and nlbw\'s -g/-o after -c json)', () => {
	const exec = (params: string[]) => parsePluginPage('demo.json', JSON.stringify({
		sewr: 1, id: 'demo', title: 'Demo',
		sources: { s: { object: 'file', method: 'exec', params: { command: params[0] === '-c' ? '/usr/sbin/nlbw' : '/usr/bin/x', params }, parse: { as: 'json' }, readonlyExec: true } },
		blocks: [{ type: 'values', source: 's', items: [{ label: 'A', field: 'a' }] }],
	})).ok;
	// the shipped commands
	for (const a of [['--json', 'f', '1'], ['--json', 'h', '48'], ['--json', 'd', '31'], ['--json', 'm', '12'],
		['-c', 'json', '-g', 'family', '-o', '-rx_bytes'], ['-c', 'json', '-g', 'family,mac,ip', '-o', '-rx_bytes'], ['-c', 'json', '-g', 'ip,layer7', '-o', '-rx_bytes'], ['-c', 'json', '-g', 'layer7', '-o', '-rx_bytes'],
		['history', '86400'], ['--xml'], ['-c', 'csv'], ['-c', 'tsv']]) assert.ok(exec(a), a.join(' '));
	// refused
	for (const a of [['-i', 'show', '--remove', '--force'], ['-o', 'json', 'https://x.example/'], ['-O', 'json', 'https://x.example/'], ['--list', '--delete'],
		['--status'], ['--json', 'd', '--remove'], ['--json', '-i', 'eth0'], ['-c', 'commit'], ['-c', 'JSON'], ['--JSON'], ['-cjson'], ['-c'], ['json'],
		['--json', '-g', 'x'], ['-c', 'json', '-g', '--force'], ['-c', 'json', '-o', '--remove'], ['-c', 'json', '-x', 'y'], ['history', '--delete'], ['list', '-f']])
		assert.ok(!exec(a), a.join(' '));
});

test('json: many nested rows are cut to the newest 10000 at each step', () => {
	const reply = { a: Array.from({ length: 200 }, () => ({ b: Array.from({ length: 200 }, (_, i) => ({ i })) })) };
	const rows = parseSource({ as: 'json', path: ['a', '*', 'b'] }, reply);
	assert.ok(rows.length === 10000);
	const deep = { a: Array.from({ length: 150 }, () => Array.from({ length: 150 }, () => [1, 2])) };
	assert.ok(parseSource({ as: 'json', path: ['a', '*', '*'] }, deep).length === 10000);
	const wide = { a: Array.from({ length: 300 }, () => ({ b: Array.from({ length: 300 }, () => 1) })) };
	assert.ok(parseSource({ as: "json", path: ["a", "*", "b"] }, wide).length === 10000);
});

test('json: columnsAt with a * is refused; malformed columns name nothing; tsv takes no columnsAt', () => {
	const def = (parse: object) => parsePluginPage('demo.json', JSON.stringify({
		sewr: 1, id: 'demo', title: 'Demo', sources: { s: { object: 'system', method: 'info', parse } },
		blocks: [{ type: 'values', source: 's', items: [{ label: 'A', field: 'a' }] }],
	}));
	const r = def({ as: 'json', path: ['a', '*'], columnsAt: ['columns'] });
	assert.equal(r.ok, false);
	if (!r.ok) assert.match(r.error, /columnsAt/);
	const t = def({ as: 'tsv', columnsAt: ['columns'] });
	assert.equal(t.ok, false);
	if (!t.ok) assert.match(t.error, /columnsAt/);
	const j = def({ as: 'json', columns: ['a'] });
	if (!j.ok) assert.match(j.error, /columns/);
	const p = { as: 'json' as const, path: ['data'], columnsAt: ['columns'] };
	for (const columns of ['a,b', { 0: 'a' }, null, 5]) assert.deepEqual(parseSource(p, { columns, data: [[1, 2]] }).map(x => ({ ...x })), [{}]);
	assert.deepEqual(parseSource(p, { columns: [1, 'b', { x: 1 }, 'c'], data: [[1, 2, 3, 4]] }).map(x => ({ ...x })), [{ b: '2', c: '4' }]);
});

test('json from stdout: missing or not JSON is an error, not an empty table', async () => {
	const p = parsePluginPage('demo.json', JSON.stringify({
		sewr: 1, id: 'demo', title: 'Demo',
		sources: { s: { object: 'file', method: 'exec', params: { command: '/usr/bin/x', params: ['--json'] }, parse: { as: 'json', from: 'stdout' }, readonlyExec: true } },
		blocks: [{ type: 'values', source: 's', items: [{ label: 'A', field: 'a' }] }],
	}));
	if (!p.ok) assert.fail(p.error);
	assert.throws(() => parseSource({ as: 'json', from: 'stdout', path: [] }, { code: 0, stdout: '{' }), /JSON/);
	assert.throws(() => parseSource({ as: 'json', from: 'stdout', path: [] }, { code: 1 }), /stdout/);
	for (const reply of [{ code: 0, stdout: 'not json' }, { code: 1, stderr: 'nlbwmon not running' }]) {
		const r = router({ 'file.exec': { result: [0, reply] } });
		const d = new PluginPageData(r.ubus, p.page, new Map(pluginPageChecks(p.page).map(c => [accessKey(c), true])), undefined, { timers: { set: () => 0, clear: () => {} } });
		d.start();
		await until(() => d.state.loaded);
		assert.equal(d.rows('s'), undefined);
		assert.ok(typeof d.state.data.s?.error === 'string' && d.state.data.s.error.length > 0);
		d.stop();
	}
});

// --- sewr-app-ddns and sewr-app-pbr


const pkg = (p: string) => readFileSync(new URL(`../../../${p}`, import.meta.url), 'utf8');
const DDNS = pkg('packages/sewr-app-ddns/root/usr/share/sewr/ext.d/ddns.json');
const PBR = pkg('packages/sewr-app-pbr/root/usr/share/sewr/ext.d/pbr.json');
const SVC_ACL = { ddns: JSON.parse(pkg('packages/sewr-app-ddns/root/usr/share/rpcd/acl.d/ddns-sewr.json'))['ddns-sewr'], pbr: JSON.parse(pkg('packages/sewr-app-pbr/root/usr/share/rpcd/acl.d/pbr-sewr.json'))['pbr-sewr'] };

// both pages as sewr-ext lists them, checked as the shell does
async function pages(): Promise<Record<string, PluginPage>> {
	const l = await listedAs([{ name: 'ddns.json', text: DDNS }, { name: 'pbr.json', text: PBR }]);
	return Object.fromEntries(l.map(p => [p.id, p]));
}

// what rpcd would answer for a login with the group's read (and write) grants
function aclAllows(acl: any, write: boolean) {
	const parts = write ? [acl.read, acl.write] : [acl.read];
	return (c: AccessCheck) => parts.some(p => {
		if (c.scope === 'ubus') return (p.ubus?.[c.object] ?? []).includes(c.function);
		if (c.scope === 'file') return (p.file?.[c.object] ?? []).includes(c.function);
		if (c.scope === 'uci') return (p.uci ?? []).includes(c.object) && (c.function === 'read' || write);
		return false;
	});
}
const answers = (p: PluginPage, ok: (c: AccessCheck) => boolean) => new Map(pluginPageChecks(p).map(c => [accessKey(c), ok(c)]));

const noTimers = { timers: { set: () => 0, clear: () => {} } };

// --- fixtures: /etc/config/ddns and /etc/config/pbr as `uci get` answers

const DDNS_CONFIG = [
	{ '.name': 'global', '.type': 'ddns', '.anonymous': false, ddns_dateformat: '%F %R', ddns_loglines: '250', upd_privateip: '0' },
	{
		'.name': 'myddns_ipv4', '.type': 'service', '.anonymous': false, enabled: '1', service_name: 'duckdns.org', use_ipv6: '0',
		lookup_host: 'home.duckdns.org', domain: 'home', username: 'NA', password: 's3cret-token', ip_source: 'network', ip_network: 'wan',
		interface: 'wan', use_syslog: '2', check_interval: '10', check_unit: 'minutes', force_interval: '72', force_unit: 'hours',
	},
	{
		'.name': 'myddns_ipv6', '.type': 'service', '.anonymous': false, enabled: '0', use_ipv6: '1', lookup_host: 'home6.example.net',
		update_url: 'https://dyn.example.net/update?h=[DOMAIN]&ip=[IP]&p=[PASSWORD]', domain: 'home6.example.net', password: 'p6', ip_source: 'web',
		ip_url: 'https://ip6.example.net/', interface: 'wan6',
	},
	{ '.name': 'cfg05ab12', '.type': 'service', '.anonymous': true, lookup_host: 'anon.example.org', service_name: 'cloudflare.com-v4' },
];

const PBR_CONFIG = [
	{
		'.name': 'config', '.type': 'pbr', '.anonymous': false, enabled: '1', verbosity: '2', strict_enforcement: '1', resolver_set: 'dnsmasq.nftset',
		ipv6_enabled: '0', supported_interface: ['wg0'], ignored_interface: ['vpnserver'], rule_create_option: 'add',
	},
	{ '.name': 'cfg0a1b2c', '.type': 'policy', '.anonymous': true, name: 'Ignore Local Requests', interface: 'ignore', dest_addr: '10.0.0.0/8 192.168.0.0/16' },
	{ '.name': 'cfg0b2c3d', '.type': 'policy', '.anonymous': true, name: 'Plex Local Server', enabled: '1', interface: 'wan', src_port: '32400' },
	{ '.name': 'cfg0c3d4e', '.type': 'policy', '.anonymous': true, enabled: '0', interface: 'wg0', src_addr: '192.168.1.50', proto: 'tcp udp' },
];

// --- status replies, shaped from rpcd (rc list, file list) and pbr's procd data

const RC = (name: string, running: boolean) => ({ result: [0, { [name]: { start: 95, stop: 10, enabled: true, running } }] });
const RUNFILES = {
	result: [0, {
		entries: [
			{ name: 'myddns_ipv4.ip', type: 'file', size: 13, mode: 33188, atime: 1791240000, mtime: 1791240000, ctime: 1791240000, inode: 1, uid: 0, gid: 0 },
			{ name: 'myddns_ipv4.update', type: 'file', size: 6, mode: 33188, atime: 1791240000, mtime: 1791240000, ctime: 1791240000, inode: 2, uid: 0, gid: 0 },
			{ name: 'myddns_ipv4.pid', type: 'file', size: 5, mode: 33188, atime: 1791200000, mtime: 1791200000, ctime: 1791200000, inode: 3, uid: 0, gid: 0 },
			{ name: 'tmp', type: 'directory', size: 0, mode: 16877, atime: 1, mtime: 1, ctime: 1, inode: 4, uid: 0, gid: 0 },
		],
	}],
};
const SERVICE = {
	result: [0, {
		pbr: {
			instances: {
				main: {
					running: false, command: ['/bin/true'],
					data: {
						gateways: [
							{ name: 'wan', device_ipv4: 'eth0.2', gateway_ipv4: '203.0.113.1', device_ipv6: '', gateway_ipv6: '', default: true },
							{ name: 'wg0', device_ipv4: 'wg0', gateway_ipv4: '10.64.0.1', device_ipv6: '', gateway_ipv6: '', default: false },
						],
						errors: [],
						warnings: [{ code: 'warningDnsmasqInstanceNoForce', info: 'lan' }],
					},
				},
			},
		},
	}],
};

// --- definitions

test('packages: both pages pass the checker through the plugin listing, in Services', async () => {
	const p = await pages();
	assert.deepEqual(Object.keys(p).sort(), ['ddns', 'pbr']);
	assert.equal(p.ddns.group, 'Services');
	assert.equal(p.pbr.group, 'Services');
	assert.equal(p.ddns.form?.config, 'ddns');
	assert.equal(p.pbr.form?.config, 'pbr');
});

test('packages: every call the pages make is one their group grants, and nothing more', async () => {
	const p = await pages();
	for (const [id, acl] of Object.entries(SVC_ACL)) {
		const checks = pluginPageChecks(p[id]);
		const all = pageAccess(p[id], answers(p[id], aclAllows(acl, true)));
		assert.equal(all.sources.size, p[id].sources.size, `${id}: every source`);
		assert.equal(all.actions.size, p[id].actions.size, `${id}: every button`);
		assert.ok(all.formRead && all.formWrite, `${id}: the form`);
		// every file and ubus grant is used by some check (none left over)
		for (const part of [acl.read, acl.write]) {
			for (const [path, fns] of Object.entries(part.file ?? {}) as [string, string[]][])
				for (const fn of fns) assert.ok(checks.some(c => c.scope === 'file' && c.object === path && c.function === fn), `${id}: ${path} ${fn} unused`);
		}
		// no * in a file grant
		for (const part of [acl.read, acl.write]) assert.ok(Object.keys(part.file ?? {}).every(f => !/[*?]/.test(f)), `${id}: a file pattern`);
	}
});

test('packages: read access shows status and settings, no button and no write', async () => {
	const p = await pages();
	const ddns = pageAccess(p.ddns, answers(p.ddns, aclAllows(SVC_ACL.ddns, false)));
	// (a service's state per row and the providers' names too)
	assert.deepEqual([...ddns.sources].sort(), ['init', 'interfaces', 'providers', 'runfiles', 'service']);
	assert.equal(ddns.actions.size, 0);
	assert.ok(ddns.formRead && !ddns.formWrite);
	assert.ok(pageShown(p.ddns, ddns));
	// pbr: procd's service list (every service's command lines) is write access
	const pbr = pageAccess(p.pbr, answers(p.pbr, aclAllows(SVC_ACL.pbr, false)));
	assert.deepEqual([...pbr.sources].sort(), ['init', 'interfaces', 'resolvers']);
	assert.equal(pbr.actions.size, 0);
	assert.ok(pbr.formRead && !pbr.formWrite);
});

test('packages: buttons run the init scripts with fixed arguments only', async () => {
	const p = await pages();
	const lines = (pg: PluginPage) => [...pg.actions.values()].filter(a => a.call.object === 'file').map(a => callChecks(a.call).map(([, c]) => c.object).join(' | '));
	assert.deepEqual(lines(p.ddns), ['/etc/init.d/ddns | /etc/init.d/ddns start', '/etc/init.d/ddns | /etc/init.d/ddns restart', '/etc/init.d/ddns | /etc/init.d/ddns stop']);
	// one service's reload: its name as data to the package's own object, never a command line
	assert.deepEqual([...p.ddns.actions.values()].filter(a => a.call.object !== 'file').map(a => [a.call.object, a.call.method, a.call.params]),
		[['ddns-sewr', 'reload_service', { service: { row: '.name' } }]]);
	assert.deepEqual(lines(p.pbr), ['/etc/init.d/pbr | /etc/init.d/pbr start', '/etc/init.d/pbr | /etc/init.d/pbr reload', '/etc/init.d/pbr | /etc/init.d/pbr restart', '/etc/init.d/pbr | /etc/init.d/pbr stop']);
	// stopping asks first
	assert.ok(p.ddns.actions.get('stop')!.confirm && p.pbr.actions.get('stop')!.confirm && p.pbr.actions.get('restart')!.confirm);
	assert.deepEqual(execOutcome(p.pbr.actions.get('reload')!, { code: 0 }), { ok: true, message: 'pbr reloaded its policies.' });
	assert.equal(execOutcome(p.pbr.actions.get('reload')!, { code: 1, stderr: 'pbr is not enabled\n' }).ok, false);
});

// --- status

test('ddns: state and status files from rpcd, directories left out', async () => {
	const p = await pages();
	const calls: any[] = [];
	const r = router({ 'rc.list': (q: any) => (calls.push(q), RC('ddns', false)), 'file.list': (q: any) => (calls.push(q), RUNFILES) });
	const d = new PluginPageData(r.ubus, p.ddns, answers(p.ddns, () => true), undefined, noTimers);
	d.start();
	await until(() => d.state.loaded);
	assert.deepEqual(calls, [{ name: 'ddns' }, { path: '/var/run/ddns' }, { path: '/usr/share/ddns/default' }]);
	const state = p.ddns.blocks.find(b => b.type === 'values')!;
	assert.equal(valuesRow(state as any, d.rows('init')!)?.enabled, '1');
	const table = p.ddns.blocks.find(b => b.type === 'table') as any;
	assert.deepEqual(tableRows(d.rows('runfiles')!, table).map(x => [x.name, x.mtime]),
		[['myddns_ipv4.ip', '1791240000'], ['myddns_ipv4.update', '1791240000'], ['myddns_ipv4.pid', '1791200000']]);
	assert.deepEqual(d.rows('interfaces')!.map(x => x.interface).slice(0, 2), ['loopback', 'wan']);
	d.stop();
});

test('ddns: no status directory yet (nothing ran since boot): no rows, not an error', async () => {
	const p = await pages();
	const r = router({ 'rc.list': RC('ddns', false), 'file.list': { result: [4] } });
	const d = new PluginPageData(r.ubus, p.ddns, answers(p.ddns, () => true), undefined, noTimers);
	d.start();
	await until(() => d.state.loaded);
	assert.deepEqual(d.rows('runfiles') ?? [], []);
	d.stop();
});

test('pbr: uplinks, errors and warnings from procd\'s service data, in one request', async () => {
	const p = await pages();
	const r = router({ 'rc.list': RC('pbr', true), 'service.list': SERVICE });
	const d = new PluginPageData(r.ubus, p.pbr, answers(p.pbr, () => true), undefined, noTimers);
	d.start();
	await until(() => d.state.loaded);
	assert.equal(r.requests.length, 1);
	assert.deepEqual(d.rows('gateways')!.map(x => [x.name, x.gateway_ipv4, x.default]), [['wan', '203.0.113.1', '1'], ['wg0', '10.64.0.1', '0']]);
	assert.deepEqual(d.rows('errors'), []);
	assert.deepEqual(d.rows('warnings')!.map(x => x.code), ['warningDnsmasqInstanceNoForce']);
	assert.equal(valuesRow(p.pbr.blocks[0] as any, d.rows('init')!)?.running, '1');
	d.stop();
});

// --- the forms on real configs

const formOf = (p: PluginPage, configs: Record<string, any[]>, rows?: (s: string) => any[] | undefined) => {
	const r = uciRouter(Date.now, configs);
	return { r, form: new FormState(new Uci(r.ubus), pluginFormDef(p.form!, rows ?? (() => undefined), () => false)) };
};

test('ddns form: services titled by name, never cfgXXXXXX; the password masked, never in a summary', async () => {
	const p = await pages();
	const { form } = formOf(p.ddns, { ddns: DDNS_CONFIG });
	assert.ok(await form.load());
	const [services, global] = form.state.sections;
	assert.deepEqual(services.rows.map(x => [x.title, x.summary]), [
		['myddns_ipv4', 'Enabled · for home.duckdns.org · at duckdns.org · A network\'s address'],
		['myddns_ipv6', 'for home6.example.net · at Custom update URL · A web page (behind NAT)'],
		['Unnamed', 'for anon.example.org · at cloudflare.com-v4 · A network\'s address'],
	]);
	assert.ok(services.rows.every(x => !x.summary?.includes('s3cret') && !x.title?.startsWith('cfg')));
	const def = pluginFormDef(p.ddns.form!, () => undefined, () => false).sections[0];
	assert.equal(def.fields.find(f => f.option === 'password')?.secret, true);
	// the global section is left out of the list and shown on its own
	assert.equal(global.rows.length, 1);
	assert.equal(global.rows[0].values.ddns_loglines, '250');
});

test('ddns form: a custom update URL only without a provider; choices follow the interfaces', async () => {
	const p = await pages();
	const iface = [{ interface: 'wan' }, { interface: 'wan6' }, { interface: 'wg0' }];
	const def = pluginFormDef(p.ddns.form!, s => (s === 'interfaces' ? iface : undefined), () => false);
	const fields = def.sections[0].fields;
	const ipNet = fields.find(f => f.option === 'ip_network')!;
	assert.deepEqual((ipNet.choices as () => [string, string][])().map(c => c[0]), ['wan', 'wan6', 'wg0']);
	const { form } = formOf(p.ddns, { ddns: DDNS_CONFIG }, s => (s === 'interfaces' ? iface : undefined));
	assert.ok(await form.load());
	const shown = (i: number) => form.state.sections[0].rows[i].fields.map(f => f.option);
	assert.ok(!shown(0).includes('update_url') && shown(0).includes('ip_network'));
	assert.ok(shown(1).includes('update_url') && shown(1).includes('ip_url') && shown(1).includes('interface'));
});

test('ddns form: a new named service, staged with its name and starting values; one removed', async () => {
	const p = await pages();
	const { r, form } = formOf(p.ddns, { ddns: DDNS_CONFIG });
	assert.ok(await form.load());
	const n = form.add(0);
	assert.equal(form.state.sections[0].rows[n].values.ip_source, 'network');
	form.change(0, NAME, 'office_v4', n);
	form.change(0, 'lookup_host', 'office.example.net', n);
	form.change(0, 'service_name', 'duckdns.org', n);
	form.change(0, 'password', 'tok', n);
	assert.equal(form.state.sections[0].rows[n].title, 'office_v4');
	form.remove(0, 1);
	assert.ok(await form.save(), JSON.stringify([form.state.saveError, form.state.sections[0].rows.map(x => x.errors)]));
	assert.ok(r.named.has('office_v4'));
	const staged = r.staged.filter(([c]) => c === 'ddns');
	assert.ok(staged.some(([, op, sec, opt]) => op === 'set' && sec === 'office_v4' && opt === 'service' ));
	for (const [o, v] of [['enabled', '1'], ['lookup_host', 'office.example.net'], ['password', 'tok']])
		assert.ok(staged.some(([, op, sec, opt, val]) => op === 'set' && sec === 'office_v4' && opt === o && val === v), `${o} staged: ${JSON.stringify(staged)}`);
	assert.ok(staged.some(([, op, sec, opt]) => op === 'remove' && sec === 'myddns_ipv6' && opt === undefined));
	// starting values that are ddns-scripts' own defaults aren't written
	assert.ok(!staged.some(([, , sec, opt]) => sec === 'office_v4' && ['ip_source', 'ip_network', 'use_ipv6'].includes(opt!)));
	// a bad name is refused before anything is staged
	const again = formOf(p.ddns, { ddns: DDNS_CONFIG });
	assert.ok(await again.form.load());
	const m = again.form.add(0);
	again.form.change(0, NAME, 'bad name', m);
	again.form.change(0, 'lookup_host', 'x.example.net', m);
	assert.equal(await again.form.save(), false);
	assert.equal(again.r.staged.length, 0);
});

test('pbr form: policies in the file\'s order, titled by their name option; add, reorder, remove', async () => {
	const p = await pages();
	const iface = [{ interface: 'lan' }, { interface: 'wan' }, { interface: 'wg0' }];
	const { r, form } = formOf(p.pbr, { pbr: PBR_CONFIG }, s => (s === 'interfaces' ? iface : undefined));
	assert.ok(await form.load());
	const rows = () => form.state.sections[0].rows;
	assert.deepEqual(rows().map(x => [x.title, x.summary]), [
		['Ignore Local Requests', 'Enabled · to 10.0.0.0/8 192.168.0.0/16 · via ignore (leave to the main table)'],
		['Plex Local Server', 'Enabled · via wan'],
		['Unnamed policy', 'from 192.168.1.50 · via wg0'],
	]);
	// settings: the named section, not a policy
	assert.equal(form.state.sections[1].rows[0].values.resolver_set, 'dnsmasq.nftset');
	// a new anonymous policy, enabled, moved to the top
	const n = form.add(0);
	assert.equal(rows()[n].values.enabled, '1');
	assert.equal(rows()[n].title, 'Unnamed policy');
	form.change(0, 'name', 'Work laptop via VPN', n);
	form.change(0, 'src_addr', '192.168.1.20', n);
	form.change(0, 'interface', 'wg0', n);
	assert.equal(rows()[n].title, 'Work laptop via VPN');
	for (let i = n; i > 0; i--) form.move(0, i, -1);
	form.remove(0, 3); // the unnamed one, now fourth (kept, marked, until Save)
	assert.deepEqual(rows().filter(x => !x.removed).map(x => x.title), ['Work laptop via VPN', 'Ignore Local Requests', 'Plex Local Server']);
	assert.ok(await form.save());
	const staged = r.staged.filter(([c]) => c === 'pbr');
	const added = staged.find(([, op, , opt]) => op === 'add' && opt === 'policy');
	assert.ok(added, 'an anonymous policy added');
	const id = added![2];
	assert.ok(!r.named.has(id));
	for (const [o, v] of [['name', 'Work laptop via VPN'], ['src_addr', '192.168.1.20'], ['interface', 'wg0']])
		assert.ok(staged.some(([, op, sec, opt, val]) => op === 'set' && sec === id && opt === o && val === v), `${o} staged: ${JSON.stringify(staged)}`);
	assert.ok(staged.some(([, op, sec, opt]) => op === 'remove' && sec === 'cfg0c3d4e' && opt === undefined));
	// enabled is pbr's default (1): not written
	assert.ok(staged.some(([, op]) => op === 'order'));
	// the config as it would be: the new policy first, the rest in order, the settings section kept
	const after = new FormState(new Uci(r.ubus), pluginFormDef(p.pbr.form!, s => (s === 'interfaces' ? iface : undefined), () => false));
	assert.ok(await after.load());
	assert.deepEqual(after.state.sections[0].rows.map(x => x.title), ['Work laptop via VPN', 'Ignore Local Requests', 'Plex Local Server']);
});

test('pbr form: a policy needs a name and an interface', async () => {
	const p = await pages();
	const { r, form } = formOf(p.pbr, { pbr: PBR_CONFIG }, s => (s === 'interfaces' ? [{ interface: 'wan' }] : undefined));
	assert.ok(await form.load());
	form.add(0);
	assert.equal(await form.save(), false);
	assert.equal(r.staged.length, 0);
});

test('definition: a secret field is masked, only for text, and never a row title or summary', () => {
	const def = (field: object, list: object = {}) => JSON.stringify({
		sewr: 1, id: 'demo', title: 'Demo', blocks: [{ type: 'form' }],
		form: { config: 'demo', sections: [{ title: 'S', type: 'service', fields: [{ option: 'name', label: 'N', type: 'text' }, field], ...list }] },
	});
	const ok = parsePluginPage('demo.json', def({ option: 'password', label: 'P', type: 'text', secret: true }));
	assert.ok(ok.ok);
	const no = (d: string, why: RegExp) => {
		const r = parsePluginPage('demo.json', d);
		assert.equal(r.ok, false);
		if (!r.ok) assert.match(r.error, why);
	};
	no(def({ option: 'password', label: 'P', type: 'list', secret: true }), /secret: only for text fields/);
	no(def({ option: 'password', label: 'P', type: 'text', secret: 'yes' }), /secret/);
	no(def({ option: 'password', label: 'P', type: 'text', secret: true }, { summary: ['password'] }), /“password” is a secret field/);
	no(def({ option: 'password', label: 'P', type: 'text', secret: true }, { rowTitle: { option: 'password' } }), /“password” is a secret field/);
});

// --- review fixes

test('json: a * last takes an object keyed by name as rows, as an array; arrays of scalars as text, also through * and columnsAt', () => {
	const gw = { wan: { name: 'wan', gateway_ipv4: '203.0.113.1', default: true }, wg0: { name: 'wg0', gateway_ipv4: '10.64.0.1', default: false } };
	const star = { as: 'json', path: ['g', '*'] } as const;
	assert.deepEqual(parseSource(star as any, { g: gw }).map(r => [r.name, r.default]), [['wan', '1'], ['wg0', '0']]);
	assert.deepEqual(parseSource(star as any, { g: Object.values(gw) }).map(r => r.name), ['wan', 'wg0']);
	// without the *, the object is one row (its scalar values only)
	assert.equal(parseSource({ as: 'json', path: ['g'] }, { g: gw }).length, 1);
	// scalar arrays as text; arrays of objects still left out
	const [row] = parseSource({ as: 'json', path: [] }, { code: 'errorX', info: ['wan', 3, true], deep: [{ a: 1 }] });
	assert.equal(row.info, 'wan 3 1');
	assert.equal(row.deep, undefined);
	// through a *: each element's own array joined
	assert.deepEqual(parseSource({ as: 'json', path: ['e', '*'] }, { e: { x: { code: 'a', info: ['p', 'q'] } } }).map(r => [r.code, r.info]), [['a', 'p q']]);
	// with columnsAt the rows are arrays named by position: a cell that's an array isn't a scalar, left out
	const cols = parseSource({ as: 'json', path: ['data'], columnsAt: ['columns'] }, { columns: ['host', 'tags'], data: [['h1', ['x', 'y']]] });
	assert.deepEqual([cols[0].host, cols[0].tags], ['h1', undefined]);
	// an earlier draft's values key is unknown: * says it
	const def = (parse: object) => JSON.stringify({ sewr: 1, id: 'demo', title: 'Demo', sources: { s: { object: 'system', method: 'info', parse } }, blocks: [{ type: 'values', source: 's', items: [{ label: 'A', field: 'a' }] }] });
	assert.ok(parsePluginPage('demo.json', def({ as: 'json', path: ['g', '*'] })).ok);
	assert.equal(parsePluginPage('demo.json', def({ as: 'json', values: true })).ok, false);
});

test('pbr: uplinks keyed by interface, errors and warnings with array infos', async () => {
	const p = await pages();
	const objectShaped = {
		result: [0, {
			pbr: {
				instances: {
					main: {
						data: {
							gateways: { wan: { name: 'wan', device_ipv4: 'eth0.2', gateway_ipv4: '203.0.113.1', default: true }, wg0: { name: 'wg0', device_ipv4: 'wg0', gateway_ipv4: '10.64.0.1', default: false } },
							errors: [{ code: 'errorPolicyProcessCMD', info: ['tv_direct', 'nft add rule'] }],
							warnings: [{ code: 'warningDnsmasqInstanceNoForce', info: 'lan' }],
						},
					},
				},
			},
		}],
	};
	const r = router({ 'rc.list': RC('pbr', true), 'service.list': objectShaped });
	const d = new PluginPageData(r.ubus, p.pbr, answers(p.pbr, () => true), undefined, noTimers);
	d.start();
	await until(() => d.state.loaded);
	assert.deepEqual(d.rows('gateways')!.map(x => [x.name, x.gateway_ipv4, x.default]), [['wan', '203.0.113.1', '1'], ['wg0', '10.64.0.1', '0']]);
	assert.deepEqual(d.rows('errors')!.map(x => [x.code, x.info]), [['errorPolicyProcessCMD', 'tv_direct nft add rule']]);
	// the array form still gives a row each
	const r2 = router({ 'rc.list': RC('pbr', true), 'service.list': SERVICE });
	const d2 = new PluginPageData(r2.ubus, p.pbr, answers(p.pbr, () => true), undefined, noTimers);
	d2.start();
	await until(() => d2.state.loaded);
	assert.deepEqual(d2.rows('gateways')!.map(x => x.name), ['wan', 'wg0']);
	d.stop();
	d2.stop();
});

test('pbr: no "Running" from rc list (procd\'s one-shot instance); block titles distinct', async () => {
	const p = await pages();
	const items = p.pbr.blocks.flatMap(b => (b.type === 'values' ? b.items.map(i => i.field) : []));
	assert.deepEqual(items, ['enabled']);
	const titles = p.pbr.blocks.flatMap(b => ('title' in b && b.title ? [b.title] : []));
	assert.equal(new Set(titles).size, titles.length, titles.join(', '));
});

test('defaults: none where the daemon\'s fallback may differ, so a choice is always written', async () => {
	const p = await pages();
	const field = (pg: PluginPage, s: number, o: string) => pg.form!.sections[s].fields.find(f => f.option === o)!;
	for (const o of ['ip_network', 'interface']) assert.equal(field(p.ddns, 0, o).default, undefined, `ddns ${o}`);
	assert.equal(field(p.pbr, 1, 'resolver_set').default, undefined);
	const svc = p.ddns.form!.sections[0];
	assert.ok('type' in svc && svc.add?.values && !('interface' in svc.add.values));
});

test('ddns form: the event network shown for every source; a new IPv6 service writes its networks; ip_network changed', async () => {
	const p = await pages();
	const iface = [{ interface: 'wan' }, { interface: 'wan6' }];
	const rows = (s: string) => (s === 'interfaces' ? iface : undefined);
	const { r, form } = formOf(p.ddns, { ddns: DDNS_CONFIG }, rows);
	assert.ok(await form.load());
	const shown = (i: number) => form.state.sections[0].rows[i].fields.map(f => f.option);
	assert.ok(shown(0).includes('interface') && shown(0).includes('ip_network'));
	assert.match(form.state.sections[0].rows[0].fields.find(f => f.option === 'interface')!.help ?? '', /same as the network/);
	// an existing service's network changed
	form.change(0, 'ip_network', 'wan6', 0);
	const n = form.add(0);
	form.change(0, NAME, 'home_v6', n);
	form.change(0, 'lookup_host', 'home6.example.org', n);
	form.change(0, 'use_ipv6', '1', n);
	form.change(0, 'ip_network', 'wan6', n);
	form.change(0, 'interface', 'wan6', n);
	assert.ok(await form.save(), JSON.stringify([form.state.saveError, form.state.sections[0].rows.map(x => x.errors)]));
	const staged = r.staged.filter(([c]) => c === 'ddns');
	assert.ok(staged.some(([, op, sec, opt, val]) => op === 'set' && sec === 'myddns_ipv4' && opt === 'ip_network' && val === 'wan6'));
	for (const [o, v] of [['ip_network', 'wan6'], ['interface', 'wan6'], ['use_ipv6', '1']])
		assert.ok(staged.some(([, op, sec, opt, val]) => op === 'set' && sec === 'home_v6' && opt === o && val === v), `${o} staged: ${JSON.stringify(staged)}`);
	// not required (an existing service without them would block every
	// save): with none picked, none is written and ddns-scripts decides
	const again = formOf(p.ddns, { ddns: DDNS_CONFIG }, rows);
	assert.ok(await again.form.load());
	const m = again.form.add(0);
	again.form.change(0, NAME, 'nonet', m);
	again.form.change(0, 'lookup_host', 'x.example.net', m);
	assert.ok(await again.form.save());
	assert.ok(!again.r.staged.some(([, , sec, opt]) => sec === 'nonet' && (opt === 'ip_network' || opt === 'interface')));
});

test('ddns form: choosing a provider removes the custom update URL', async () => {
	const p = await pages();
	const { r, form } = formOf(p.ddns, { ddns: DDNS_CONFIG });
	assert.ok(await form.load());
	form.change(0, 'service_name', 'duckdns.org', 1);
	assert.ok(await form.save());
	assert.ok(r.staged.some(([c, op, sec, opt]) => c === 'ddns' && op === 'remove' && sec === 'myddns_ipv6' && opt === 'update_url'));
});

const PBR_MIXED = [
	PBR_CONFIG[0],
	{ '.name': 'tv_direct', '.type': 'policy', '.anonymous': false, name: 'TV direct', src_addr: '192.168.1.30', interface: 'wan' },
	{ '.name': 'cfg0b2c3d', '.type': 'policy', '.anonymous': true, name: 'Plex Local Server', interface: 'wan', src_port: '32400' },
	{ '.name': 'laptop_vpn', '.type': 'policy', '.anonymous': false, src_addr: '192.168.1.20', interface: 'wg0' },
	{ '.name': 'cfg0c3d4e', '.type': 'policy', '.anonymous': true, interface: 'wg0', src_addr: '192.168.1.50' },
];

test('pbr form: named and anonymous policies mixed: titles, a reorder across them kept', async () => {
	const p = await pages();
	const rows = (s: string) => (s === 'interfaces' ? [{ interface: 'wan' }, { interface: 'wg0' }] : undefined);
	const { r, form } = formOf(p.pbr, { pbr: PBR_MIXED }, rows);
	assert.ok(await form.load());
	const titles = () => form.state.sections[0].rows.filter(x => !x.removed).map(x => x.title);
	// a named one without a name option: its section name
	assert.deepEqual(titles(), ['TV direct', 'Plex Local Server', 'laptop_vpn', 'Unnamed policy']);
	form.move(0, 3, -1); // the anonymous last above laptop_vpn
	form.move(0, 0, 1);  // tv_direct below Plex
	assert.deepEqual(titles(), ['Plex Local Server', 'TV direct', 'Unnamed policy', 'laptop_vpn']);
	assert.ok(await form.save());
	assert.ok(r.staged.some(([c, op]) => c === 'pbr' && op === 'order'));
	const after = new FormState(new Uci(r.ubus), pluginFormDef(p.pbr.form!, rows, () => false));
	assert.ok(await after.load());
	assert.deepEqual(after.state.sections[0].rows.map(x => x.title), ['Plex Local Server', 'TV direct', 'Unnamed policy', 'laptop_vpn']);
	assert.equal(after.state.sections[1].rows[0].values.resolver_set, 'dnsmasq.nftset');
});

test('definition: -c json|csv|tsv (and -g, -o after it) is a read only for nlbw', () => {
	const def = (command: string, params: string[]) => JSON.stringify({
		sewr: 1, id: 'demo', title: 'Demo',
		sources: { s: { object: 'file', method: 'exec', params: { command, params }, parse: { as: 'json', from: 'stdout' }, readonlyExec: true } },
		blocks: [{ type: 'values', source: 's', items: [{ label: 'A', field: 'a' }] }],
	});
	for (const params of [['-c', 'json'], ['-c', 'csv'], ['-c', 'tsv', '-g', 'family']]) {
		const r = parsePluginPage('demo.json', def('/usr/bin/othertool', params));
		assert.equal(r.ok, false, params.join(' '));
		if (!r.ok) assert.match(r.error, /not a read subcommand/);
	}
	for (const params of [['-c', 'json'], ['-c', 'json', '-g', 'family,mac,ip', '-o', '-rx_bytes'], ['-c', 'csv'], ['-c', 'tsv']])
		assert.ok(parsePluginPage('demo.json', def('/usr/sbin/nlbw', params)).ok, params.join(' '));
	// --json for any command, as vnstat's
	assert.ok(parsePluginPage('demo.json', def('/usr/bin/othertool', ['--json'])).ok);
});

// --- values and buttons per row, choices from a source, checks across fields
// (the packages' plugins' replies as packages/sewr/tests/defs.sh has them)

const SERVICES: Record<string, object> = {
	myddns_ipv4: { service: 'myddns_ipv4', address: '203.0.113.7', running: true, updated: 1791240000 },
	myddns_ipv6: { service: 'myddns_ipv6', address: '', running: false },
};
const DDNS_PLUGIN = (more: Record<string, unknown> = {}) => router({
	'rc.list': RC('ddns', true), 'file.list': (q: any) => (q.path === '/usr/share/ddns/default'
		? { result: [0, { entries: [{ name: 'duckdns.org.json', type: 'file' }, { name: 'cloudflare.com-v4.json', type: 'file' }, { name: 'README', type: 'file' }] }] } : RUNFILES),
	'ddns-sewr.get_service': (q: any) => (SERVICES[q.service] ? { result: [0, SERVICES[q.service]] } : { result: [2] }),
	'ddns-sewr.reload_service': (q: any) => ({ result: [0, { code: q.service === 'myddns_ipv4' ? 0 : 127 }] }),
	...more,
});

test('ddns: each saved service\'s registered address, whether it runs, its last update; Reload with its name, said on its row', async () => {
	const p = await pages();
	const r = DDNS_PLUGIN();
	const d = new PluginPageData(r.ubus, p.ddns, answers(p.ddns, () => true), undefined, noTimers);
	d.start();
	await until(() => d.state.loaded);
	const { form } = formOf(p.ddns, { ddns: DDNS_CONFIG });
	assert.ok(await form.load());
	const saved = savedRows(d, form, 0);
	assert.deepEqual(saved.rows.map(x => x.name), ['myddns_ipv4', 'myddns_ipv6', 'cfg05ab12']);
	await d.formRows(0, saved.rows);
	const s = p.ddns.form!.sections[0] as any;
	const v = (i: number) => rowValuesView(d, s.rowValues, saved.rows[i]).map(x => [x.label, x.main]);
	assert.deepEqual(v(0).slice(0, 2), [['registered', '203.0.113.7'], ['running', 'yes']]);
	assert.notEqual(v(0)[2][1], '–');
	assert.deepEqual(v(1), [['registered', 'nothing yet'], ['running', 'no'], ['updated', 'not since boot']]);
	// a call that fails: – (and why, beside it)
	assert.deepEqual(v(2).map(x => x[1]), ['–', '–', '–']);
	await d.runRow('reload', saved.rows[0], s.rowValues);
	assert.deepEqual(rowButtonsView(d, s.rowActions, saved.rows[0]).said, { text: 'Started again with its applied settings: it checks its address now.', ok: true });
	await d.runRow('reload', saved.rows[1], s.rowValues);
	assert.deepEqual(rowButtonsView(d, s.rowActions, saved.rows[1]).said, { text: 'ddns-scripts\' dynamic_dns_lucihelper.sh isn\'t there.', ok: false });
	assert.equal(rowButtonsView(d, s.rowActions, saved.rows[0]).said, undefined);
	// read access: the values, no Reload
	const ro = new PluginPageData(r.ubus, p.ddns, answers(p.ddns, aclAllows(SVC_ACL.ddns, false)), undefined, noTimers);
	assert.equal(rowValuesView(ro, s.rowValues, saved.rows[0]).length, 3);
	assert.deepEqual(rowButtonsView(ro, s.rowActions, saved.rows[0]).buttons, []);
	d.stop();
});

test('ddns: the providers as choices from /usr/share/ddns/default, typed where the list can\'t be read; the intervals checked across fields', async () => {
	const p = await pages();
	const providers = [{ name: 'duckdns.org.json' }, { name: 'cloudflare.com-v4.json' }, { name: 'README' }];
	let listed: any[] | undefined = providers;
	const { form } = formOf(p.ddns, { ddns: DDNS_CONFIG }, s => (s === 'providers' ? listed : undefined));
	assert.ok(await form.load());
	const field = (i: number) => form.state.sections[0].rows[i].fields.find(f => f.option === 'service_name')!;
	assert.equal(field(0).type, 'select');
	assert.deepEqual(field(0).choices, [['', 'Custom update URL'], ['duckdns.org', 'duckdns.org'], ['cloudflare.com-v4', 'cloudflare.com-v4']]);
	listed = undefined;
	form.recheck();
	assert.equal(field(0).type, 'text');
	// the intervals: 4 minutes is under 5; force 5 minutes under a 10 minute check; 0 a hint
	const row = () => form.state.sections[0].rows[0];
	const set = (o: string, v: string) => {
		form.change(0, o, v, 0);
		form.blur(0, o, 0);
	};
	set('check_interval', '4');
	assert.equal(row().errors.check_interval, 'At least 5 minutes in all: ddns-scripts takes no less.');
	set('check_unit', 'seconds');
	assert.equal(row().errors.check_interval, 'At least 5 minutes in all: ddns-scripts takes no less.');
	set('check_interval', '300');
	assert.equal(row().errors.check_interval, undefined);
	set('check_unit', 'minutes');
	set('check_interval', '10');
	set('force_unit', 'minutes');
	set('force_interval', '5');
	assert.equal(row().errors.force_interval, 'At least the check interval (or 0: update once).');
	assert.equal(row().blocking, true);
	set('force_interval', '0');
	assert.deepEqual([row().errors.force_interval, row().hints.force_interval], [undefined, '0: the service updates the provider once, then stops.']);
	set('force_interval', '10');
	assert.deepEqual([row().errors.force_interval, row().hints.force_interval, row().blocking], [undefined, undefined, false]);
});

test('vnstat2: today and this month per interface from its plugin; Remove history with the interface\'s name, asked first, said on its row', async () => {
	const p = (await listed()).find(x => x.id === 'vnstat2')!;
	const { d } = await loaded(p);
	await until(() => Object.keys(d.state.rowData).length === 2);
	const t = p.blocks[0] as any;
	const row = (name: string) => ({ values: { name } });
	assert.deepEqual(rowValuesView(d, t.rowValues, row('eth1')).map(x => [x.label, x.main, x.sub]), [['Today', '↓ 1.91 MiB', '↑ 293 KiB'], ['This month', '↓ 37.3 GiB', '↑ 4.66 GiB']]);
	// br-lan's plugin call failed (NOT_FOUND): – with why
	const lan = rowValuesView(d, t.rowValues, row('br-lan'));
	assert.deepEqual(lan.map(x => x.main), ['–', '–']);
	assert.ok(lan.every(x => x.failed));
	const b = rowButtonsView(d, t.rowActions, row('br-lan'));
	assert.deepEqual(b.buttons.map(x => [x.label, !!x.question]), [['Remove history', true]]);
	pluginCalls.length = 0;
	await d.runRow('forget', row('br-lan'), t.rowValues);
	assert.deepEqual(rowButtonsView(d, t.rowActions, row('br-lan')).said, { text: 'Its history is removed.', ok: true });
	await d.runRow('forget', row('eth1'), t.rowValues);
	assert.deepEqual(rowButtonsView(d, t.rowActions, row('eth1')).said, { text: 'Failed (exit status 1): Error: Interface not found.', ok: false });
	// the row's values asked again after it, each with its name as data
	assert.ok(pluginCalls.some(([m, q]) => m === 'get_interface' && (q as any).interface === 'eth1'));
	d.stop();
});

test('vnstat2 and nlbwmon: nothing counted yet, or the daemon not running, is no rows and each block\'s empty text, not an error', async () => {
	// the plugins' replies then (packages/sewr/tests/defs.sh)
	const r = router({
		'vnstat2-sewr.get_traffic': { result: [0, { interfaces: [] }] },
		'vnstat2-sewr.get_interface': { result: [4] },
		'nlbwmon-sewr.get_periods': { result: [0, { periods: [], missing: 'daemon' }] },
		'nlbwmon-sewr.get_period': { result: [0, { columns: [], data: [], missing: 'daemon' }] },
	});
	for (const p of await listed()) {
		const d = new PluginPageData(r.ubus, p, new Map(pluginPageChecks(p).map(c => [accessKey(c), true])), undefined, { timers: { set: () => 0, clear: () => {} } });
		d.start();
		await until(() => d.state.loaded);
		for (const id of p.sources.keys()) {
			if (p.id === 'vnstat2' && id === 'interface') continue; // per row: none
			assert.equal(d.state.data[id]?.error, undefined, `${p.id}: ${id}`);
			assert.deepEqual([...d.rows(id) ?? []], [], `${p.id}: ${id}`);
		}
		const first = p.blocks.find(b => b.type === 'table') as any;
		assert.match(first.empty, p.id === 'vnstat2' ? /No traffic recorded yet\. Choose the interfaces/ : /nlbwmon counts it while its service runs/);
		d.stop();
	}
});

test('nlbwmon: the period a choice, the current one first, then the past ones nlbwmon lists; a past one asked with its date', async () => {
	const p = (await listed()).find(x => x.id === 'nlbwmon')!;
	pluginCalls.length = 0;
	const { d } = await loaded(p);
	assert.deepEqual(d.choices('period'), [['', 'Current period'], ['2026-10-01', '2026-10-01'], ['2026-09-01', '2026-09-01'], ['not;a date', 'not;a date']]);
	assert.ok(pluginCalls.every(([, q]) => (q as any).period === ''));
	pluginCalls.length = 0;
	d.setInput('period', '2026-10-01');
	await until(() => d.rows('families')?.length === 1);
	assert.deepEqual(pluginCalls.map(([m, q]) => [m, (q as any).group, (q as any).period]), [
		['get_period', 'family', '2026-10-01'], ['get_period', 'family,mac,ip', '2026-10-01'], ['get_period', 'ip,layer7', '2026-10-01'], ['get_period', 'layer7', '2026-10-01'],
	]);
	assert.deepEqual({ ...d.rows('families')![0] }, { family: '4', conns: '7' });
	// a date the plugin refuses (it checks it as data): a failed load, said, not a call elsewhere
	d.setInput('period', 'not;a date');
	await until(() => !!d.state.data.families?.error);
	d.stop();
});

test('pbr: resolver sets as this router has them (pbr-sewr get_resolvers), typed where that can\'t be asked', async () => {
	const p = await pages();
	let rows: any[] | undefined = [{ value: 'none', label: 'Disabled' }, { value: 'dnsmasq.nftset', label: 'dnsmasq nft set' }];
	const { form } = formOf(p.pbr, { pbr: PBR_CONFIG }, s => (s === 'resolvers' ? rows : undefined));
	assert.ok(await form.load());
	const field = () => form.state.sections.flatMap(s => s.rows).flatMap(r => r.fields).find(f => f.option === 'resolver_set')!;
	assert.deepEqual([field().type, field().choices], ['select', [['none', 'Disabled'], ['dnsmasq.nftset', 'dnsmasq nft set']]]);
	rows = undefined;
	form.recheck();
	assert.equal(field().type, 'text');
	// the call itself: read access, the package's own object
	const s = p.pbr.sources.get('resolvers')!;
	assert.deepEqual([s.object, s.method], ['pbr-sewr', 'get_resolvers']);
	assert.ok(pageAccess(p.pbr, answers(p.pbr, aclAllows(SVC_ACL.pbr, false))).sources.has('resolvers'));
});

// the SDK's FormatDepends stops a build ("Extra dependencies must have version
// constraints") on a dependency without one (docs/versioning.md's `(>=0)`)
test('every sewr package\'s dependencies have version constraints, which the SDK requires', () => {
	const makefiles = readdirSync(new URL('../../../packages/', import.meta.url)).filter(d => /^sewr(-|$)/.test(d));
	assert.ok(makefiles.length >= 9);
	for (const d of makefiles) {
		const m = /^SEWR_DEPENDS:=(.*)$/m.exec(repo(`packages/${d}/Makefile`));
		if (!m) continue;
		for (const dep of m[1].split(',').map(x => x.trim()).filter(Boolean)) assert.match(dep, /^!?[a-z0-9+_.-]+ \((>=|<|<=|=|>)[^)]+\)$/, `${d}: ${dep}`);
	}
});
