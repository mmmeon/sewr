// The History page's logic: the router's records parsed, shown (secrets
// as ••••), and undone: planned against what's committed and staged now,
// refused with the conflicts said unless every change can be put back
// exactly, staged, and read back.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	type CommittedConfig, historyChangeLines, type HistoryChange, type HistoryRecord, MASK_ALL, parseHistory, planUndo, stageUndo, undoBlocked, undoStagedProblems,
} from '../src/history.ts';
import { HistoryPage, historyRow } from '../src/views/history.ts';
import { Changes } from '../src/changes.ts';
import { StagedSnapshots, memoryStore } from '../src/snapshot.ts';
import { Uci, type UciSection } from '../src/client.ts';
import { ntpSection, systemSection, uciRouter } from './router.ts';

const ID = `00000001-${'a'.repeat(32)}`;
const record = (changes: HistoryChange[], more: object = {}): HistoryRecord => ({ id: ID, time: 1_700_000_000, login: 'root', client: 'web', changes, ...more });

// a config as sewr committed gives it: by name, with places
function config(...sections: Record<string, unknown>[]): Record<string, UciSection> {
	return Object.fromEntries(sections.map((s, i) => [s['.name'], { ...s, '.index': i } as UciSection]));
}
const host = (name: string, opts: Record<string, string>) => ({ '.anonymous': true, '.type': 'host', '.name': name, ...opts });

const hostname: HistoryChange = {
	config: 'system', op: 'changed', section: 'cfg01e48a', type: 'system', anonymous: true,
	options: { hostname: ['OpenWrt', 'router'] },
	after: { hostname: 'router', timezone: 'GMT0', zonename: 'UTC', ttylogin: '0', log_size: '128', urandom_seed: '0' },
};
const routerSystem = { ...systemSection, hostname: 'router' };

// --- the reply

test('history: the reply parsed, newest first as sent; an unreadable record and one too big kept as such', () => {
	const h = parseHistory({
		records: [
			{ id: ID, time: 5, login: 'root', client: 'terminal', changes: [{ config: 'system', op: 'changed', section: 'cfg01e48a', type: 'system', anonymous: true, options: { hostname: ['a', 'b'] }, after: { hostname: 'b' } }] },
			{ id: `00000002-${'b'.repeat(32)}`, error: 'unreadable' },
			{ id: `00000003-${'c'.repeat(32)}`, time: 4, login: null, client: null, changes: [], too_big: true, configs: ['network', 'firewall'] },
		],
		keep: { records: 20, bytes: 65536 },
	});
	assert.deepEqual(h.keep, { records: 20, bytes: 65536 });
	assert.deepEqual(h.records[0], { id: ID, time: 5, login: 'root', client: 'terminal', changes: [{ config: 'system', op: 'changed', section: 'cfg01e48a', type: 'system', anonymous: true, options: { hostname: ['a', 'b'] }, after: { hostname: 'b' } }] });
	assert.deepEqual(h.records[1], { id: `00000002-${'b'.repeat(32)}`, unreadable: true });
	assert.deepEqual(h.records[2], { id: `00000003-${'c'.repeat(32)}`, time: 4, changes: [], tooBig: ['network', 'firewall'] });
});

test('history: a change with a value that isn\'t one (not a string, a list of strings or null) can\'t be known: it\'s unknown, never undone', () => {
	const h = parseHistory({ records: [{ id: ID, time: 1, changes: [{ config: 'system', op: 'changed', section: 'x', type: 'system', options: { a: [1, 'b'] } }] }] });
	const r = h.records[0] as Extract<HistoryRecord, { changes: unknown }>;
	assert.equal(r.changes[0].op, 'unknown');
	assert.deepEqual(planUndo(r, { system: config(systemSection) }, {}).conflicts, ['system: a change this version of sewr doesn\'t know, so it can\'t undo it.']);
});

// --- the text

test('history: each change as lines, a secret\'s values (old and new) as ••••, a list in brackets, none for no value', () => {
	assert.deepEqual(historyChangeLines(hostname), ['system.cfg01e48a.hostname: \'OpenWrt\' → \'router\'']);
	assert.deepEqual(historyChangeLines({ config: 'wireless', op: 'changed', section: 'default_radio0', type: 'wifi-iface', options: { key: ['old secret', 'new secret'], ssid: ['a', 'b'] } }),
		['wireless.default_radio0.key: •••• → ••••', 'wireless.default_radio0.ssid: \'a\' → \'b\'']);
	assert.deepEqual(historyChangeLines({ config: 'network', op: 'changed', section: 'wg0', type: 'interface', options: { private_key: [null, 'k'], addresses: [['10.0.0.1/24'], ['10.0.0.1/24', '10.0.0.2/24']] } }),
		['network.wg0.private_key: none → ••••', 'network.wg0.addresses: [\'10.0.0.1/24\'] → [\'10.0.0.1/24\', \'10.0.0.2/24\']']);
	assert.deepEqual(historyChangeLines({ config: 'dhcp', op: 'added', section: 'cfg06fe63', type: 'host', anonymous: true, options: { name: [null, 'h2'], mac: [null, '00:00:5e:00:53:02'] } }),
		['dhcp.cfg06fe63: new host section', '  name = \'h2\'', '  mac = \'00:00:5e:00:53:02\'']);
	assert.deepEqual(historyChangeLines({ config: 'dhcp', op: 'removed', section: 'cfg05fe63', type: 'host', anonymous: true, options: { name: ['h1', null] } }),
		['dhcp.cfg05fe63: host section removed', '  name was \'h1\'']);
	assert.deepEqual(historyChangeLines({ config: 'firewall', op: 'order', options: {} }), ['firewall: sections moved']);
	assert.deepEqual(historyChangeLines({ config: 'dhcp', op: 'retyped', section: 'x', type: 'host', wasType: 'domain', options: {} }), ['dhcp.x: type domain → host']);
	assert.deepEqual(historyChangeLines({ ...hostname, section: null }), ['system (a system section whose name isn\'t known).hostname: \'OpenWrt\' → \'router\'']);
});

test('history: a record\'s heading (when, who, from where) and what it touched', () => {
	const row = historyRow(record([hostname, { config: 'dhcp', op: 'added', section: 'cfg06fe63', type: 'host', anonymous: true, options: { name: [null, 'h'] } }]));
	assert.match(row.heading, / · root with the web page$/);
	assert.equal(row.summary, '2 sections in system, dhcp');
	assert.equal(row.lines.length, 3);
	assert.match(historyRow(record([hostname], { login: undefined, client: 'terminal' })).heading, / · an unknown login with the terminal$/);
	assert.equal(historyRow(record([], { tooBig: ['network'] })).summary, 'network: its changes were too many to keep');
	assert.equal(historyRow({ id: ID, unreadable: true }).unreadable, true);
});

// --- planning an undo

test('undo: a named section\'s options set back (one the apply added removed again), when each is what the apply set', () => {
	const ntp: HistoryChange = { config: 'system', op: 'changed', section: 'ntp', type: 'timeserver', anonymous: false, options: { enable_server: ['0', '1'], interface: [null, 'lan'], server: [['a', 'b'], ['a']] } };
	const now = config(systemSection, { ...ntpSection, enable_server: '1', interface: 'lan', server: ['a'], other: 'changed since, not the apply\'s' });
	const plan = planUndo(record([ntp]), { system: now }, {});
	assert.deepEqual(plan.conflicts, []);
	assert.deepEqual(plan.steps, [{ config: 'system', section: 'ntp', set: { enable_server: '0', server: ['a', 'b'] }, unset: ['interface'] }]);
});

test('undo: refused where an option isn\'t what the apply set any more, saying which (a secret masked)', () => {
	const c: HistoryChange = { config: 'wireless', op: 'changed', section: 'wifinet0', type: 'wifi-iface', anonymous: false, options: { key: ['a', 'b'], ssid: ['x', 'y'] } };
	const plan = planUndo(record([c]), { wireless: config({ '.anonymous': false, '.type': 'wifi-iface', '.name': 'wifinet0', key: 'c', ssid: 'z' }) }, {});
	assert.deepEqual(plan.steps, []);
	assert.deepEqual(plan.conflicts, [
		'wireless.wifinet0.key has changed since the apply.',
		'wireless.wifinet0.ssid is \'z\' now, not \'y\' as the apply left it.',
	]);
	// removed since
	assert.deepEqual(planUndo(record([{ ...c, options: { ssid: ['x', 'y'] } }]), { wireless: config({ '.anonymous': false, '.type': 'wifi-iface', '.name': 'wifinet0' }) }, {}).conflicts,
		['wireless.wifinet0.ssid is none now, not \'y\' as the apply left it.']);
});

test('undo: an anonymous section is found by its name and every option it had; one changed since in any option, or renamed, is refused', () => {
	const ok = planUndo(record([hostname]), { system: config(routerSystem, ntpSection) }, {});
	assert.deepEqual(ok.conflicts, []);
	assert.deepEqual(ok.steps, [{ config: 'system', section: 'cfg01e48a', set: { hostname: 'OpenWrt' }, unset: [] }]);
	// another option of it changed since (not one the apply set)
	assert.deepEqual(planUndo(record([hostname]), { system: config({ ...routerSystem, timezone: 'CET-1' }, ntpSection) }, {}).conflicts,
		['system.cfg01e48a.timezone is \'CET-1\' now, not \'GMT0\' as the apply left it.']);
	// one added since
	assert.deepEqual(planUndo(record([hostname]), { system: config({ ...routerSystem, description: 'x' }, ntpSection) }, {}).conflicts,
		['system.cfg01e48a.description is \'x\' now, not none as the apply left it.']);
	// a section before it removed since: another name now
	const dhcp: HistoryChange = { config: 'dhcp', op: 'changed', section: 'cfg06fe63', type: 'host', anonymous: true, options: { ip: ['192.168.1.5', '192.168.1.6'] }, after: { name: 'b', ip: '192.168.1.6' } };
	assert.deepEqual(planUndo(record([dhcp]), { dhcp: config(host('cfg05fe63', { name: 'b', ip: '192.168.1.6' })) }, {}).conflicts,
		['dhcp.cfg06fe63 isn\'t there any more (or a section before it was added or removed since, which renames it).']);
	// a section by that name, but of another type
	assert.deepEqual(planUndo(record([dhcp]), { dhcp: config(host('cfg05fe63', {}), { '.anonymous': true, '.type': 'domain', '.name': 'cfg06fe63', name: 'b', ip: '192.168.1.6' }) }, {}).conflicts,
		['dhcp.cfg06fe63 is an anonymous domain section now, not the apply\'s anonymous host section.']);
});

test('undo: an anonymous section with another of its type just like it is refused: which one the apply left can\'t be told', () => {
	const dhcp: HistoryChange = { config: 'dhcp', op: 'changed', section: 'cfg06fe63', type: 'host', anonymous: true, options: { ip: ['192.168.1.5', '192.168.1.6'] }, after: { name: 'b', ip: '192.168.1.6' } };
	const twins = config(host('cfg05fe63', { name: 'b', ip: '192.168.1.6' }), host('cfg06fe63', { name: 'b', ip: '192.168.1.6' }));
	assert.deepEqual(planUndo(record([dhcp]), { dhcp: twins }, {}).conflicts,
		['dhcp.cfg06fe63: another host section has the same options, so which one the apply left can\'t be told.']);
	const added: HistoryChange = { config: 'dhcp', op: 'added', section: 'cfg06fe63', type: 'host', anonymous: true, options: { name: [null, 'b'], ip: [null, '192.168.1.6'] } };
	assert.equal(planUndo(record([added]), { dhcp: twins }, {}).conflicts.length, 1);
});

test('undo: a section the apply added is removed again, if it\'s still exactly as added', () => {
	const added: HistoryChange = { config: 'dhcp', op: 'added', section: 'cfg06fe63', type: 'host', anonymous: true, options: { name: [null, 'b'], mac: [null, '00:00:5e:00:53:02'] } };
	const plan = planUndo(record([added]), { dhcp: config(host('cfg05fe63', { name: 'a' }), host('cfg06fe63', { name: 'b', mac: '00:00:5e:00:53:02' })) }, {});
	assert.deepEqual(plan, { steps: [{ config: 'dhcp', section: 'cfg06fe63', remove: true }], conflicts: [], configs: ['dhcp'] });
	// an option added to it since: removing it would lose that
	assert.deepEqual(planUndo(record([added]), { dhcp: config(host('cfg05fe63', { name: 'a' }), host('cfg06fe63', { name: 'b', mac: '00:00:5e:00:53:02', ip: '192.168.1.9' })) }, {}).conflicts,
		['dhcp.cfg06fe63.ip is \'192.168.1.9\' now, not none as the apply left it.']);
	// a named one too
	const named: HistoryChange = { config: 'network', op: 'added', section: 'guest', type: 'interface', anonymous: false, options: { proto: [null, 'static'] } };
	assert.deepEqual(planUndo(record([named]), { network: config({ '.anonymous': false, '.type': 'interface', '.name': 'guest', proto: 'static' }) }, {}).steps,
		[{ config: 'network', section: 'guest', remove: true }]);
});

test('undo: all or nothing: a removed, retyped or moved section, a name not known, refuses the whole apply, the rest with it', () => {
	const now = { system: config(routerSystem, ntpSection), dhcp: config(host('cfg05fe63', {})), firewall: config() };
	const cases: [HistoryChange, string][] = [
		[{ config: 'dhcp', op: 'removed', section: 'cfg06fe63', type: 'host', anonymous: true, options: { name: ['b', null] } }, 'dhcp.cfg06fe63: the apply removed this host section, which an undo doesn\'t put back.'],
		[{ config: 'dhcp', op: 'retyped', section: 'cfg05fe63', type: 'host', wasType: 'domain', anonymous: true, options: {} }, 'dhcp.cfg05fe63: the apply changed its type, which an undo doesn\'t put back.'],
		[{ config: 'firewall', op: 'order', options: {} }, 'firewall: the apply moved sections, which an undo doesn\'t put back.'],
		[{ config: 'dhcp', op: 'changed', section: null, type: 'host', anonymous: true, options: { ip: ['a', 'b'] } }, 'dhcp (a host section whose name isn\'t known): the config changed while the apply waited, so the section can\'t be found for certain.'],
		[{ config: 'dhcp', op: 'renamed', section: 'x', type: 'host', options: {} }, 'dhcp: a change this version of sewr doesn\'t know, so it can\'t undo it.'],
	];
	for (const [c, why] of cases) {
		const plan = planUndo(record([hostname, c]), now, {});
		assert.deepEqual(plan.conflicts, [why], c.op);
		assert.deepEqual(plan.steps, [], c.op);
	}
});

test('undo: refused while a config it touches has changes staged, can\'t be read, or has names that repeat (past 255 sections)', () => {
	assert.deepEqual(planUndo(record([hostname]), { system: config(routerSystem, ntpSection) }, { system: [['set', 'ntp', 'enabled', '0']] }).conflicts,
		['system has changes staged: apply or revert them first.']);
	// changes staged elsewhere don't matter
	assert.deepEqual(planUndo(record([hostname]), { system: config(routerSystem, ntpSection) }, { dhcp: [['set', 'lan', 'start', '10']] }).conflicts, []);
	assert.deepEqual(planUndo(record([hostname]), { system: { error: 'unparsable' } }, {}).conflicts, ['system couldn\'t be read (unparsable).']);
	assert.deepEqual(planUndo(record([hostname]), {}, {}).conflicts, ['system couldn\'t be read (or isn\'t there).']);
	const gap: Record<string, UciSection> = { cfg01e48a: { ...routerSystem, '.index': 0 } as UciSection, ntp: { ...ntpSection, '.index': 2 } as UciSection };
	assert.deepEqual(planUndo(record([hostname]), { system: gap as CommittedConfig }, {}).conflicts, ['system\'s section names don\'t account for each of its places, so its sections can\'t be found for certain.']);
});

test('undo: an option that was empty can\'t be set back (rpcd removes an option set to \'\'); an unreadable record, one too big or with no changes can\'t be undone', () => {
	const c: HistoryChange = { config: 'system', op: 'changed', section: 'ntp', type: 'timeserver', anonymous: false, options: { enabled: ['', '1'] } };
	assert.deepEqual(planUndo(record([c]), { system: config(systemSection, { ...ntpSection, enabled: '1' }) }, {}).conflicts, ['system.ntp.enabled was empty before, which can\'t be set back.']);
	assert.deepEqual(planUndo({ id: ID, unreadable: true }, {}, {}).conflicts, ['Its record couldn\'t be read.']);
	assert.deepEqual(planUndo(record([], { tooBig: ['network'] }), {}, {}).conflicts, ['Its changes were too many to keep, only which configs it changed.']);
	assert.deepEqual(planUndo(record([]), {}, {}).conflicts, ['It has no changes to undo.']);
});

test('undo: what\'s staged afterwards is read back against what the apply found', () => {
	const added: HistoryChange = { config: 'dhcp', op: 'added', section: 'cfg06fe63', type: 'host', anonymous: true, options: { name: [null, 'b'] } };
	const r = record([hostname, added]);
	assert.deepEqual(undoStagedProblems(r, 'system', config(systemSection, ntpSection)), []);
	assert.deepEqual(undoStagedProblems(r, 'system', config({ ...systemSection, timezone: 'x' }, ntpSection)), ['system.cfg01e48a.timezone is \'x\'']);
	assert.deepEqual(undoStagedProblems(r, 'system', config(ntpSection)), ['system.cfg01e48a is gone']);
	assert.deepEqual(undoStagedProblems(r, 'dhcp', config(host('cfg05fe63', {}))), []);
	assert.deepEqual(undoStagedProblems(r, 'dhcp', config(host('cfg05fe63', {}), host('cfg06fe63', { name: 'b' }))), ['dhcp.cfg06fe63 is still there']);
});

// --- staging it, on the fake router

test('undo staged: the reverse as ordinary changes, the snapshot taken as a Save takes it', async () => {
	const r = uciRouter(Date.now, { system: [routerSystem, ntpSection] });
	const snapshots = new StagedSnapshots(memoryStore());
	assert.deepEqual(await stageUndo(r.ubus, record([hostname]), snapshots), { staged: ['system'] });
	assert.deepEqual(r.changes('system'), [['set', 'cfg01e48a', 'hostname', 'OpenWrt']]);
	assert.ok(snapshots.has('system'));
	assert.ok(r.calls.includes('sewr.committed'));
});

test('undo staged: refused with conflicts, nothing is staged', async () => {
	const r = uciRouter(Date.now, { system: [{ ...routerSystem, hostname: 'other' }, ntpSection] });
	const out = await stageUndo(r.ubus, record([hostname]));
	assert.deepEqual(out, { conflicts: ['system.cfg01e48a.hostname is \'other\' now, not \'router\' as the apply left it.'] });
	assert.deepEqual(r.changes('system'), []);
	assert.ok(!r.calls.includes('uci.set'));
});

test('undo staged: read back wrong (the router changed meanwhile), what it staged is reverted and said', async () => {
	const r = uciRouter(Date.now, { system: [routerSystem, ntpSection] });
	const snapshots = new StagedSnapshots(memoryStore());
	// the read back, after staging, finds another time zone
	let staged = false;
	r.onCall = x => void (x.method === 'set' && (staged = true));
	r.override = x => (staged && x.method === 'get' && !x.params.section
		? { result: [0, { values: { cfg01e48a: { ...systemSection, timezone: 'CET-1', '.index': 0 }, ntp: { ...ntpSection, '.index': 1 } } }] } : undefined);
	const out = await stageUndo(r.ubus, record([hostname]), snapshots);
	assert.deepEqual(out, { reverted: ['system.cfg01e48a.timezone is \'CET-1\''], left: [] });
	assert.deepEqual(r.changes('system'), []);
	assert.ok(!snapshots.has('system'));
});

// --- the page

test('History page: loads the records; Undo stages the reverse (the bar\'s refresh and staging around it) and says so', async () => {
	const r = uciRouter(Date.now, { system: [routerSystem, ntpSection] });
	r.history = { records: [{ id: ID, time: 1_700_000_000, login: 'root', client: 'web', changes: [{ ...hostname }] }], keep: { records: 20, bytes: 65536 } };
	const changes = new Changes(new Uci(r.ubus));
	const page = new HistoryPage(r.ubus, changes, new StagedSnapshots(memoryStore()));
	await page.load();
	await page.settleSecrets({ ext: { definitions: [] } } as never, new Map());
	assert.equal(page.rows().length, 1);
	assert.deepEqual(page.rows()[0].lines, ['system.cfg01e48a.hostname: \'OpenWrt\' → \'router\'']);
	const staging: boolean[] = [];
	changes.subscribe(() => staging.push(changes.state.staging));
	assert.equal(await page.undo(ID), true);
	assert.deepEqual(page.state.result, { id: ID, ok: true, text: 'Its reverse is staged in system: apply it from the bar.' });
	assert.equal(changes.state.count, 1);
	assert.ok(staging.includes(true));
	assert.equal(changes.state.staging, false);
});

test('History page: Undo refused says why, line by line; a failed call says nothing of it is staged', async () => {
	const r = uciRouter(Date.now, { system: [{ ...routerSystem, hostname: 'other' }, ntpSection] });
	r.history = { records: [{ id: ID, time: 1_700_000_000, login: 'root', client: 'web', changes: [{ ...hostname }] }], keep: { records: 20, bytes: 65536 } };
	const page = new HistoryPage(r.ubus);
	await page.load();
	await page.settleSecrets({ ext: { definitions: [] } } as never, new Map());
	assert.equal(await page.undo(ID), false);
	assert.deepEqual(page.state.result, { id: ID, ok: false, text: 'Can\'t undo it exactly, so nothing is staged:', lines: ['system.cfg01e48a.hostname is \'other\' now, not \'router\' as the apply left it.'] });
	r.override = x => (x.method === 'committed' ? { result: [9] } : undefined);
	assert.equal(await page.undo(ID), false);
	assert.match(page.state.result!.text, /^Couldn't stage the undo: .*Nothing of it was staged\.$/);
	assert.equal(page.state.undoing, undefined);
});

test('History page: no Undo while an apply is under way; a load without access says so', async () => {
	const r = uciRouter(Date.now, { system: [routerSystem, ntpSection] });
	r.history = { records: [{ id: ID, time: 1, changes: [{ ...hostname }] }], keep: { records: 20, bytes: 65536 } };
	const changes = new Changes(new Uci(r.ubus), { timeout: 30 });
	const page = new HistoryPage(r.ubus, changes);
	await page.load();
	await new Uci(r.ubus).set('system', 'ntp', { enabled: '0' });
	await changes.refresh();
	const applying = changes.apply();
	assert.equal(page.ready, false);
	assert.equal(await page.undo(ID), false);
	changes.stop();
	await applying.catch(() => {});
	let expired = 0;
	const gone = new HistoryPage(r.ubus, undefined, undefined);
	gone.on = { expired: () => expired++ };
	r.expired = true;
	await gone.load();
	assert.equal(expired, 1);
});

// --- fix round 1: what a failed undo leaves, other tabs' changes, odd names, masking, wording

test('undo staged: the link drops after part of it is staged, so the revert fails too: said so honestly, the snapshot kept risky', async () => {
	const r = uciRouter(Date.now, { system: [routerSystem, ntpSection], dhcp: [host('cfg00fe63', { name: 'b' })] });
	const added: HistoryChange = { config: 'dhcp', op: 'added', section: 'cfg00fe63', type: 'host', anonymous: true, options: { name: [null, 'b'] } };
	const snapshots = new StagedSnapshots(memoryStore());
	// system staged first (as the record has it), then the link goes
	r.onCall = x => void (x.method === 'set' && (r.down = true));
	const out = await stageUndo(r.ubus, record([hostname, added]), snapshots);
	r.down = false;
	assert.ok('failed' in out, JSON.stringify(out));
	// dhcp's call may have gone through before the link went: it may hold part too
	assert.deepEqual((out as { left: string[] }).left, ['system', 'dhcp']);
	assert.deepEqual(r.changes('system'), [['set', 'cfg01e48a', 'hostname', 'OpenWrt']], 'still staged on the router');
	assert.deepEqual((await snapshots.check(new Uci(r.ubus))).changed.sort(), ['dhcp', 'system'], 'marked risky, not forgotten');
});

test('History page: a link drop mid-undo says part of it may be staged and to look at the bar, not that nothing is', async () => {
	const r = uciRouter(Date.now, { system: [routerSystem, ntpSection] });
	r.history = { records: [{ id: ID, time: 1, login: 'root', client: 'web', changes: [{ ...hostname }] }], keep: { records: 20, bytes: 65536 } };
	const page = new HistoryPage(r.ubus, undefined, new StagedSnapshots(memoryStore()));
	await page.load();
	// the read back after staging never answers
	r.onCall = x => void (x.method === 'set' && (r.down = true));
	assert.equal(await page.undo(ID), false);
	r.down = false;
	assert.match(page.state.result!.text, /^Couldn't finish the undo: .*Part of it may still be staged in system: check the changes in the bar before applying\.$/);
	assert.doesNotMatch(page.state.result!.text, /Nothing of it is staged/);
});

test('undo staged: read back wrong while another tab staged in the same config: that config isn\'t reverted (it would take their edit too), it\'s said and kept risky', async () => {
	const r = uciRouter(Date.now, { system: [routerSystem, ntpSection] });
	const snapshots = new StagedSnapshots(memoryStore());
	let n = 0;
	r.onCall = x => {
		// the other tab stages ntp's enabled and a time zone just after the undo's set
		if (x.method === 'set' && !n++) r.staged.push(['system', 'set', 'ntp', 'enabled', '0'], ['system', 'set', 'cfg01e48a', 'timezone', 'CET-1']);
	};
	const out = await stageUndo(r.ubus, record([hostname]), snapshots);
	assert.ok('reverted' in out, JSON.stringify(out));
	assert.deepEqual((out as { left: string[] }).left, ['system']);
	assert.deepEqual(r.changes('system'), [['set', 'cfg01e48a', 'hostname', 'OpenWrt'], ['set', 'ntp', 'enabled', '0'], ['set', 'cfg01e48a', 'timezone', 'CET-1']]);
	assert.deepEqual((await snapshots.check(new Uci(r.ubus))).changed, ['system']);
	const page = new HistoryPage(r.ubus);
	r.history = { records: [{ id: ID, time: 1, changes: [{ ...hostname }] }], keep: { records: 20, bytes: 65536 } };
	await page.load();
});

test('undo staged: a call failing part way (not the link): what it staged is reverted, the snapshot goes, nothing is left', async () => {
	const r = uciRouter(Date.now, { system: [routerSystem, ntpSection], dhcp: [host('cfg00fe63', { name: 'b' })] });
	const added: HistoryChange = { config: 'dhcp', op: 'added', section: 'cfg00fe63', type: 'host', anonymous: true, options: { name: [null, 'b'] } };
	const snapshots = new StagedSnapshots(memoryStore());
	r.override = x => (x.method === 'set' ? { result: [9] } : undefined);
	const out = await stageUndo(r.ubus, record([added, hostname]), snapshots);
	assert.deepEqual(out, { failed: 'uci.set: unknown error', left: [] });
	assert.deepEqual(r.changes('dhcp'), []);
	assert.deepEqual(r.changes('system'), []);
	assert.ok(!snapshots.has('dhcp') && !snapshots.has('system'));
});

test('undo staged: an option the apply added is removed again (\'\' to uci set: a delete, as rpcd takes it)', async () => {
	const c: HistoryChange = { config: 'system', op: 'changed', section: 'ntp', type: 'timeserver', anonymous: false, options: { interface: [null, 'lan'] } };
	const r = uciRouter(Date.now, { system: [systemSection, { ...ntpSection, interface: 'lan' }] });
	assert.deepEqual(await stageUndo(r.ubus, record([c])), { staged: ['system'] });
	assert.deepEqual(r.changes('system'), [['remove', 'ntp', 'interface']]);
});

test('undo: a list in another order isn\'t the apply\'s; an anonymous section that is named now isn\'t either', () => {
	const c: HistoryChange = { config: 'system', op: 'changed', section: 'ntp', type: 'timeserver', anonymous: false, options: { server: [['a'], ['a', 'b']] } };
	assert.deepEqual(planUndo(record([c]), { system: config(systemSection, { ...ntpSection, server: ['b', 'a'] }) }, {}).conflicts,
		['system.ntp.server is [\'b\', \'a\'] now, not [\'a\', \'b\'] as the apply left it.']);
	const named = { ...routerSystem, '.anonymous': false };
	assert.deepEqual(planUndo(record([hostname]), { system: config(named, ntpSection) }, {}).conflicts,
		['system.cfg01e48a is a system section now, not the apply\'s anonymous system section.']);
});

test('history: an option named __proto__ is an option like any other, never the object\'s prototype', () => {
	const h = parseHistory(JSON.parse(`{"records":[{"id":"${ID}","time":1,"changes":[{"config":"system","op":"changed","section":"ntp","type":"timeserver","anonymous":false,"options":{"__proto__":["a","b"]}}]}]}`));
	const r = h.records[0] as Extract<HistoryRecord, { changes: unknown }>;
	assert.deepEqual(Object.keys(r.changes[0].options), ['__proto__']);
	assert.deepEqual(historyChangeLines(r.changes[0]), ['system.ntp.__proto__: \'a\' → \'b\'']);
	const now: Record<string, UciSection> = JSON.parse(`{"cfg01e48a":${JSON.stringify({ ...systemSection, '.index': 0 })},"ntp":{".anonymous":false,".type":"timeserver",".name":"ntp",".index":1,"__proto__":"b"}}`);
	const plan = planUndo(r, { system: now }, {});
	assert.deepEqual(plan.conflicts, []);
	const step = plan.steps[0] as { set: Record<string, string> };
	assert.deepEqual(Object.keys(step.set), ['__proto__']);
	assert.equal(Object.getPrototypeOf(step.set), Object.prototype);
	// changed since: a conflict, not a match with the prototype
	const gone = JSON.parse(`{"ntp":{".anonymous":false,".type":"timeserver",".name":"ntp",".index":0}}`);
	assert.equal(planUndo(r, { system: gone }, {}).conflicts.length, 1);
});

test('history: 802.11r keys (r0kh, r1kh) and a WPS pin code are secrets; a secret changed since says so, without its values', () => {
	for (const o of ['r0kh', 'r1kh', 'pincode'])
		assert.deepEqual(historyChangeLines({ config: 'wireless', op: 'changed', section: 'w', type: 'wifi-iface', options: { [o]: ['x', 'y'] } }), [`wireless.w.${o}: •••• → ••••`], o);
	const c: HistoryChange = { config: 'wireless', op: 'changed', section: 'w', type: 'wifi-iface', anonymous: false, options: { key: ['a', 'b'] } };
	assert.deepEqual(planUndo(record([c]), { wireless: config({ '.anonymous': false, '.type': 'wifi-iface', '.name': 'w', key: 'c' }) }, {}).conflicts,
		['wireless.w.key has changed since the apply.']);
});

test('history: what can never be undone is said up front (no Undo offered); the wording of a record too big, a name not known, a move only', () => {
	const removed: HistoryChange = { config: 'dhcp', op: 'removed', section: 'cfg05fe63', type: 'host', anonymous: true, options: { name: ['h', null] } };
	assert.deepEqual(undoBlocked(record([hostname, removed])), ['dhcp.cfg05fe63: the apply removed this host section, which an undo doesn\'t put back.']);
	assert.deepEqual(undoBlocked(record([hostname])), []);
	assert.deepEqual(undoBlocked(record([], { tooBig: ['network'] })), ['Its changes were too many to keep, only which configs it changed.']);
	assert.equal(historyRow(record([], { tooBig: ['network'] })).summary, 'network: its changes were too many to keep');
	assert.equal(historyRow(record([hostname, removed])).blocked, 'dhcp.cfg05fe63: the apply removed this host section, which an undo doesn\'t put back.');
	assert.equal(historyRow(record([hostname])).blocked, undefined);
	assert.deepEqual(historyChangeLines({ ...hostname, section: null }), ['system (a system section whose name isn\'t known).hostname: \'OpenWrt\' → \'router\'']);
	assert.equal(historyRow(record([{ config: 'firewall', op: 'order', options: {} }])).summary, 'sections moved in firewall');
	assert.equal(historyRow(record([hostname, { config: 'firewall', op: 'order', options: {} }])).summary, '1 section in system; sections moved in firewall');
});

// --- fix round 2: take-back matches the undo's own changes exactly, each once

const ntpChange = (options: HistoryChange['options']): HistoryChange => ({ config: 'system', op: 'changed', section: 'ntp', type: 'timeserver', anonymous: false, options });
// another tab stages extra changes right after the undo's first set; the
// read back then finds the config wrong (or the extra change is the
// undo's option): the config must be left, never reverted with theirs
async function otherTab(base: Record<string, unknown>, c: HistoryChange, extra: [string, string, string?, string?][]) {
	const r = uciRouter(Date.now, { system: [systemSection, { ...ntpSection, ...base }] });
	let n = 0;
	r.onCall = x => {
		if (x.method === 'set' && !n++) r.staged.push(...extra.map(e => ['system', ...e] as [string, string, string, string?, string?]));
	};
	const snapshots = new StagedSnapshots(memoryStore());
	const out = await stageUndo(r.ubus, record([c]), snapshots);
	return { r, out, snapshots };
}

test('take-back: another tab removed the option the undo sets (S1): left, theirs kept', async () => {
	const { r, out } = await otherTab({ enabled: '1' }, ntpChange({ enabled: ['0', '1'] }), [['remove', 'ntp', 'enabled']]);
	assert.deepEqual((out as { left: string[] }).left, ['system'], JSON.stringify(out));
	assert.deepEqual(r.changes('system'), [['set', 'ntp', 'enabled', '0'], ['remove', 'ntp', 'enabled']]);
});

test('take-back: another tab list-added a value the undo\'s list has, once more (S2): left, theirs kept', async () => {
	const { r, out } = await otherTab({ server: ['c'] }, ntpChange({ server: [['a', 'b'], ['c']] }), [['list-add', 'ntp', 'server', 'a']]);
	assert.deepEqual((out as { left: string[] }).left, ['system'], JSON.stringify(out));
	assert.ok(r.changes('system').length > 3);
});

test('take-back: another tab set the undo\'s option to another value: left', async () => {
	const { out } = await otherTab({ enabled: '1' }, ntpChange({ enabled: ['0', '1'] }), [['set', 'ntp', 'enabled', '7']]);
	assert.deepEqual((out as { left: string[] }).left, ['system'], JSON.stringify(out));
});

test('take-back: another tab list-added a value the undo\'s list hasn\'t: left', async () => {
	const { out } = await otherTab({ server: ['c'] }, ntpChange({ server: [['a', 'b'], ['c']] }), [['list-add', 'ntp', 'server', 'z']]);
	assert.deepEqual((out as { left: string[] }).left, ['system'], JSON.stringify(out));
});

test('take-back: exactly the undo\'s own changes (a list as a remove and its adds, an unset, a value set) are reverted', async () => {
	const r = uciRouter(Date.now, { system: [systemSection, { ...ntpSection, server: ['c'], enabled: '1', interface: 'lan' }] });
	const snapshots = new StagedSnapshots(memoryStore());
	// the read back finds something else (forced), so it's taken back
	let staged = false;
	r.onCall = x => void (x.method === 'set' && (staged = true));
	r.override = x => (staged && x.method === 'get' && !x.params.section
		? { result: [0, { values: { cfg01e48a: { ...systemSection, timezone: 'CET-1', '.index': 0 }, ntp: { ...ntpSection, '.index': 1 } } }] } : undefined);
	const out = await stageUndo(r.ubus, record([ntpChange({ server: [['a', 'b'], ['c']], enabled: ['0', '1'], interface: [null, 'lan'] })]), snapshots);
	assert.deepEqual((out as { left: string[] }).left, [], JSON.stringify(out));
	assert.deepEqual(r.changes('system'), []);
});

// the undo's set fails (not the link): only the other tab's change is staged
async function failedSet(base: Record<string, unknown>, c: HistoryChange, theirs: [string, string, string?, string?]) {
	const r = uciRouter(Date.now, { system: [systemSection, { ...ntpSection, ...base }] });
	r.override = x => (x.method === 'set' ? { result: [9] } : undefined);
	r.onCall = x => void (x.method === 'set' && r.staged.push(['system', ...theirs] as [string, string, string, string?, string?]));
	const out = await stageUndo(r.ubus, record([c]), new StagedSnapshots(memoryStore()));
	return { r, out };
}

test('take-back: the undo\'s set failed and another tab set its option to another value: theirs isn\'t taken for the undo\'s', async () => {
	const { r, out } = await failedSet({ enabled: '1' }, ntpChange({ enabled: ['0', '1'] }), ['set', 'ntp', 'enabled', '7']);
	assert.deepEqual((out as { left: string[] }).left, ['system'], JSON.stringify(out));
	assert.deepEqual(r.changes('system'), [['set', 'ntp', 'enabled', '7']]);
});

test('take-back: the undo\'s list set failed and another tab list-added another value: theirs isn\'t taken for the undo\'s', async () => {
	const { r, out } = await failedSet({ server: ['c'] }, ntpChange({ server: [['a', 'b'], ['c']] }), ['list-add', 'ntp', 'server', 'z']);
	assert.deepEqual((out as { left: string[] }).left, ['system'], JSON.stringify(out));
	assert.deepEqual(r.changes('system'), [['list-add', 'ntp', 'server', 'z']]);
});

test('take-back: the undo\'s set staged twice (another tab set the same value again): not the undo\'s alone, left', async () => {
	const r = uciRouter(Date.now, { system: [systemSection, { ...ntpSection, enabled: '1' }] });
	let n = 0;
	r.onCall = x => void (x.method === 'set' && !n++ && r.staged.push(['system', 'set', 'ntp', 'enabled', '0']));
	// the read back finds something else (forced), so it's taken back
	let staged = false;
	const was = r.onCall;
	r.onCall = x => { was(x); if (x.method === 'set') staged = true; };
	r.override = x => (staged && x.method === 'get' && !x.params.section
		? { result: [0, { values: { cfg01e48a: { ...systemSection, timezone: 'CET-1', '.index': 0 }, ntp: { ...ntpSection, '.index': 1 } } }] } : undefined);
	const out = await stageUndo(r.ubus, record([ntpChange({ enabled: ['0', '1'] })]), new StagedSnapshots(memoryStore()));
	assert.deepEqual((out as { left: string[] }).left, ['system'], JSON.stringify(out));
});

// --- the extensions' list unknown: a package's secret fields can't be told apart

test('History page: with the extensions\' list in, values show (masked by rule); with it unknown, only once the router says no package adds anything', async () => {
	const r = uciRouter(Date.now, { system: [routerSystem, ntpSection] });
	r.history = { records: [{ id: ID, time: 1, changes: [{ ...hostname }] }], keep: { records: 20, bytes: 65536 } };
	const shown = ['system.cfg01e48a.hostname: \'OpenWrt\' → \'router\''];
	const hidden = ['system.cfg01e48a.hostname: •••• → ••••'];
	// the shell has the list: no call of its own
	let page = new HistoryPage(r.ubus);
	await page.load();
	await page.settleSecrets({ ext: { definitions: [] } } as never, new Map());
	assert.equal(page.state.secrets, 'known');
	assert.deepEqual(page.rows()[0].lines, shown);
	assert.ok(!r.calls.includes('sewr-ext.list'));
	// unknown (null), and the router's list fails: every value masked
	page = new HistoryPage(r.ubus);
	await page.load();
	assert.equal(page.state.secrets, 'waiting');
	await page.settleSecrets(null, new Map());
	assert.equal(page.state.secrets, 'masked');
	assert.deepEqual(page.rows()[0].lines, hidden);
	// unknown (null), the router says nothing is added: values show
	r.override = x => (x.object === 'sewr-ext' && x.method === 'list' ? { result: [0, { files: [] }] } : undefined);
	page = new HistoryPage(r.ubus);
	await page.load();
	await page.settleSecrets(null, new Map());
	assert.equal(page.state.secrets, 'known');
	assert.deepEqual(page.rows()[0].lines, shown);
	// a package adds something the shell couldn't load: masked
	r.override = x => (x.object === 'sewr-ext' && x.method === 'list' ? { result: [0, { files: [{ name: 'x.json', key: 'k', text: '{}' }] }] } : undefined);
	page = new HistoryPage(r.ubus);
	await page.load();
	await page.settleSecrets(null, new Map());
	assert.equal(page.state.secrets, 'masked');
});

test('History page: values masked, an undo\'s conflicts don\'t show them either', async () => {
	const r = uciRouter(Date.now, { system: [{ ...routerSystem, hostname: 'other' }, ntpSection] });
	r.history = { records: [{ id: ID, time: 1, changes: [{ ...hostname }] }], keep: { records: 20, bytes: 65536 } };
	const page = new HistoryPage(r.ubus);
	await page.load();
	await page.settleSecrets(null, new Map());
	assert.equal(await page.undo(ID), false);
	assert.deepEqual(page.state.result!.lines, ['system.cfg01e48a.hostname has changed since the apply.']);
});

test('read back with every value masked: what\'s wrong is said without its value', async () => {
	assert.deepEqual(undoStagedProblems(record([hostname]), 'system', config({ ...systemSection, timezone: 'CET-1' }, ntpSection), MASK_ALL), ['system.cfg01e48a.timezone isn\'t what it was']);
	// through the page, its values masked: the read back finds another time zone
	const r = uciRouter(Date.now, { system: [routerSystem, ntpSection] });
	r.history = { records: [{ id: ID, time: 1, changes: [{ ...hostname }] }], keep: { records: 20, bytes: 65536 } };
	let staged = false;
	r.onCall = x => void (x.method === 'set' && (staged = true));
	r.override = x => (staged && x.method === 'get' && !x.params.section
		? { result: [0, { values: { cfg01e48a: { ...systemSection, timezone: 'CET-1', '.index': 0 }, ntp: { ...ntpSection, '.index': 1 } } }] } : undefined);
	const page = new HistoryPage(r.ubus);
	await page.load();
	await page.settleSecrets(null, new Map());
	assert.equal(page.state.secrets, 'masked');
	await page.undo(ID);
	assert.deepEqual(page.state.result!.lines, ['system.cfg01e48a.timezone isn\'t what it was']);
});
