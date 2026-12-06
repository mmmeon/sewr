// sewr --demo's fake router (core/src/demo): the recordings replayed with
// their times shifted to now, rpcd's uci with the plugin's apply, confirm
// and rollback as a router has them (an apply commits; a rollback puts the
// old files back), and calls with real-world effects refused, never
// pretended.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Uci, UbusError } from '../src/client.ts';
import { uciRouter } from '../src/demo/fake.ts';
import { DEMO_NOT_DONE, DEMO_REFUSED, demoRouter, RECORDED_AGO_MS } from '../src/demo/index.ts';
import { adminError } from '../src/admin.ts';
import { callError, NOT_IN_DEMO } from '../src/errors.ts';
import { unavailable } from '../src/load.ts';
import { rebootError } from '../src/system.ts';
import { pluginCallError } from '../src/views/plugin-page.ts';
import { actionError } from '../src/interfaces.ts';
import { readdirSync } from 'node:fs';
import { loadFormStaged } from '../src/form.ts';
import { systemSettings } from '../src/system.ts';

test('uciRouter, commits: an apply commits the staged changes; confirmed they stay, rolled back the old files are back and the changes staged again', async () => {
	let t = 1_000_000;
	const r = uciRouter(() => t, undefined, { commits: true });
	const uci = new Uci(r.ubus);
	await uci.set('system', 'ntp', { enable_server: '1' });
	const { token } = await r.ubus.call<{ token: string }>('sewr', 'apply', {});
	assert.deepEqual(r.changes('system'), []);
	assert.equal(r.file('system').find(s => s['.name'] === 'ntp')!.enable_server, '1', 'committed by the apply');
	const committed = await r.ubus.call<any>('sewr', 'committed', { configs: ['system'] });
	assert.equal(committed.configs.system.ntp.enable_server, '1');
	await r.ubus.call('sewr', 'rollback', { token });
	assert.equal(r.file('system').find(s => s['.name'] === 'ntp')!.enable_server, '0', 'the old file back');
	assert.deepEqual(r.changes('system'), [['set', 'ntp', 'enable_server', '1']], 'staged again');

	const again = await r.ubus.call<{ token: string }>('sewr', 'apply', {});
	t += 5000;
	assert.deepEqual(await r.ubus.call('sewr', 'confirm', { token: again.token }), { confirmed: true });
	assert.equal(r.file('system').find(s => s['.name'] === 'ntp')!.enable_server, '1');
	assert.deepEqual(r.changes('system'), []);

	// the timeout runs out: rolled back as rpcd does
	await uci.set('system', 'ntp', { enabled: '0' });
	await r.ubus.call('sewr', 'apply', { timeout: 30 });
	assert.equal(r.file('system').find(s => s['.name'] === 'ntp')!.enabled, '0');
	t += 31_000;
	assert.deepEqual(await r.ubus.call('sewr', 'pending', {}), { pending: false, last: { result: 'timed-out', own: true, age: 31 } });
	assert.equal(r.file('system').find(s => s['.name'] === 'ntp')!.enabled, '1');
	assert.deepEqual(r.changes('system'), [['set', 'ntp', 'enabled', '0']]);
});

test('uciRouter without commits: an apply leaves the files as they were (the tests commit by hand)', async () => {
	const r = uciRouter(() => 0);
	await new Uci(r.ubus).set('system', 'ntp', { enable_server: '1' });
	await r.ubus.call('sewr', 'apply', {});
	assert.equal(r.file('system').find(s => s['.name'] === 'ntp')!.enable_server, '0');
});

// --- the demo's router, from the recordings

const recording = JSON.parse(readFileSync(new URL('../src/demo/recorded.json', import.meta.url), 'utf8'));
const HOUR = 3600_000;
// a clock a day and a bit after the recording, moved by hand
const clock = (start = recording.recordedAt + 26 * HOUR + 1234) => {
	const c = { t: start, now: () => c.t };
	return c;
};

test('demo: a recorded read, its times shifted to now once at the start; the uptime and the clock go on with the time', async () => {
	const c = clock();
	const { ubus } = demoRouter(recording, { now: c.now });
	const recorded = (o: string, m: string) => Object.values(recording.pages as Record<string, any[]>).flat().find(x => x.object === o && x.method === m).reply.result[1];
	// recorded a minute before the start, as moved
	const shift = Math.floor((c.t - RECORDED_AGO_MS - recording.recordedAt) / 1000);
	const since = Math.floor((c.t - recording.recordedAt) / 1000) - shift;
	assert.ok(since >= 60 && since <= 61);
	let info = await ubus.call<any>('system', 'info');
	assert.equal(info.localtime, Math.floor(c.t / 1000));
	assert.equal(info.uptime, recorded('system', 'info').uptime + since);
	assert.equal(info.memory.total, recorded('system', 'info').memory.total);
	c.t += 90_000;
	info = await ubus.call<any>('system', 'info');
	assert.equal(info.localtime, Math.floor(c.t / 1000));
	assert.equal(info.uptime, recorded('system', 'info').uptime + since + 90);
	const stats = await ubus.call<any>('sewr-monitor', 'stats');
	assert.match(stats.uptime, new RegExp(`^${(Number(recorded('sewr-monitor', 'stats').uptime.split(' ')[0]) + since + 90).toFixed(2)} `));

	// the leases: 12 h and 1 h left when recorded, a minute less at the start
	const leases = await ubus.call<any>('file', 'read', { path: '/tmp/dhcp.leases' });
	const recordedLeases = recorded('file', 'read').data.split('\n').filter(Boolean).map((l: string) => Number(l.split(' ')[0]));
	assert.deepEqual(leases.data.split('\n').filter(Boolean).map((l: string) => Number(l.split(' ')[0])), recordedLeases.map((n: number) => n + shift));
	assert.match(leases.data, / 02:00:5e:00:10:00 192\.168\.1\.100 laptop /);

	// the log's lines and the history's records by the same shift
	const log = await ubus.call<any>('log', 'read', { lines: 250, stream: false });
	assert.deepEqual(log.log.map((e: any) => e.time), recorded('log', 'read').log.map((e: any) => e.time + shift * 1000));
	const history = await ubus.call<any>('sewr', 'history');
	assert.deepEqual(history.records.map((r: any) => r.time), recorded('sewr', 'history').records.map((r: any) => r.time + shift));
	const fw = await ubus.call<any>('sewr-firmware', 'status');
	assert.equal(fw.now, Math.floor(c.t / 1000));
	const lists = (await ubus.call<any>('sewr-packages', 'upgradable')).lists;
	assert.deepEqual(lists, { ...recorded('sewr-packages', 'upgradable').lists, updated: recorded('sewr-packages', 'upgradable').lists.updated + shift, now: Math.floor(c.t / 1000) });
});

test('demo: a call nothing was recorded for answers as a router without it does, never a made-up success', async () => {
	const { ubus } = demoRouter(recording, { now: clock().now });
	for (const [o, m, p] of [['iwinfo', 'info', { device: 'phy0-ap0' }], ['sewr', 'drift', {}], ['nothing', 'here', {}], ['log', 'read', { lines: 7, stream: false }]] as const) {
		await assert.rejects(ubus.call(o, m, p), (e: unknown) => e instanceof UbusError && e.notFound && e.message === `${o}.${m}: ${NOT_IN_DEMO}`, `${o}.${m}`);
	}
	// what the container lacks, as recorded: no radios, no conntrack, no kernel log
	assert.deepEqual(await ubus.call('iwinfo', 'devices'), { devices: [] });
	assert.deepEqual(await ubus.call('sewr-monitor', 'conntrack'), { missing: true });
});

test('demo: signs in without a password, may do everything, and sends nothing anywhere', async () => {
	const real = globalThis.fetch;
	let sent = 0;
	globalThis.fetch = (() => {
		sent++;
		throw new Error('sent');
	}) as typeof fetch;
	try {
		const { ubus } = demoRouter(recording, { now: clock().now });
		const s = await ubus.login('root', '');
		assert.equal(s.username, 'root');
		assert.equal(ubus.sid, s.sid);
		assert.deepEqual(await ubus.call('session', 'access', { scope: 'ubus', object: 'sewr-system', function: 'set_password' }), { access: true });
		await ubus.call('system', 'board');
		await ubus.logout();
	} finally {
		globalThis.fetch = real;
	}
	assert.equal(sent, 0);
});

test('demo: settings are the recorded committed configs, staged, applied and confirmed in memory; the host name follows the system config', async () => {
	const c = clock();
	const { ubus } = demoRouter(recording, { now: c.now });
	await ubus.login('root', '');
	const uci = new Uci(ubus);
	assert.equal((await ubus.call<any>('system', 'board')).hostname, 'OpenWrt', 'the system config\'s, not the container\'s');
	const sys = await ubus.call<any>('uci', 'get', { config: 'system', section: '@system[0]' });
	assert.equal(sys.values.hostname, 'OpenWrt');
	assert.deepEqual(Object.keys((await ubus.call<any>('uci', 'get', { config: 'dhcp', type: 'host' })).values), ['printer']);
	await uci.set('system', sys.values['.name'], { hostname: 'demo-box' });
	assert.deepEqual(await uci.changes(), { system: [['set', sys.values['.name'], 'hostname', 'demo-box']] });
	assert.equal((await ubus.call<any>('system', 'board')).hostname, 'OpenWrt', 'staged: not yet');
	const a = await ubus.call<any>('sewr', 'apply', { client: 'terminal' });
	assert.equal(a.holdoff, 4);
	assert.equal((await ubus.call<any>('system', 'board')).hostname, 'demo-box');
	assert.equal((await ubus.call<any>('sewr-backup', 'reset_info')).hostname, 'demo-box');
	c.t += 5000;
	assert.deepEqual(await ubus.call('sewr', 'confirm', { token: a.token }), { confirmed: true });
	assert.deepEqual(await uci.changes(), {});
	const committed = await ubus.call<any>('sewr', 'committed', { configs: ['system', 'wireless'] });
	assert.equal(committed.configs.system[sys.values['.name']].hostname, 'demo-box');
	assert.equal(committed.configs.wireless, undefined, 'no wireless config, as recorded');
	assert.deepEqual(await ubus.call('sewr', 'pending'), { pending: false, last: { result: 'confirmed', own: true, age: 5 } });
});

test('demo: what changes the world outside the settings is refused with the demo\'s words, every one of them', async () => {
	const { ubus } = demoRouter(recording, { now: clock().now });
	await ubus.login('root', '');
	for (const k of DEMO_REFUSED) {
		const [, o, m] = /^(.+)\.([^.]+)$/.exec(k)!;
		await assert.rejects(ubus.call(o, m, {}), (e: unknown) => e instanceof UbusError && e.message === `${k}: ${DEMO_NOT_DONE}` && !e.notFound && !e.forbidden && !e.unreachable, k);
	}
	for (const k of ['system.reboot', 'sewr-firmware.upgrade', 'sewr-firmware.upload', 'sewr-backup.factory_reset', 'sewr-backup.restore', 'sewr-packages.start', 'rc.init', 'sewr-diag.run'])
		assert.ok(DEMO_REFUSED.has(k), k);
	// every write sewr's ACL grants is carried out by the fake (uci's
	// staging, the apply) or refused
	const writes = aclCalls([acls.sewr], 'write');
	assert.deepEqual([...writes].filter(w => !DONE.includes(w)).sort(), [...DEMO_REFUSED].filter(k => writes.has(k)).sort());
	assert.ok(DONE.every(w => writes.has(w) && !DEMO_REFUSED.has(w)));
	// and the packages' own (ddns-sewr reload_service, wireguard-sewr's keys…):
	// what they grant only as write access, but the fake's, file exec (its
	// own rule) and a call the recordings have
	const plugins = Object.entries(acls).filter(([name]) => name !== 'sewr').map(([, a]) => a);
	const reads = aclCalls(Object.values(acls), 'read');
	const pluginWrites = [...aclCalls(plugins, 'write')].filter(w => !reads.has(w) && !DONE.includes(w) && w !== 'file.exec' && !recordedCalls.has(w));
	assert.ok(pluginWrites.includes('ddns-sewr.reload_service') && pluginWrites.includes('wireguard-sewr.generate_pair'));
	assert.deepEqual([...DEMO_REFUSED].sort(), [...new Set([...writes].filter(w => !DONE.includes(w)).concat(pluginWrites))].sort(), 'DEMO_REFUSED: exactly those');
});

// the ACL files of sewr and of every package (packages/*/…/acl.d)
const packagesDir = new URL('../../../packages/', import.meta.url);
const acls: Record<string, any> = Object.fromEntries(readdirSync(packagesDir).flatMap(p => {
	const dir = new URL(`${p}/root/usr/share/rpcd/acl.d/`, packagesDir);
	try {
		return readdirSync(dir).map(f => [f.replace(/\.json$/, ''), JSON.parse(readFileSync(new URL(f, dir), 'utf8'))]);
	} catch {
		return [];
	}
}));
// object.method of every call the groups grant as how
const aclCalls = (files: any[], how: 'read' | 'write') => {
	const out = new Set<string>();
	for (const a of files) for (const g of Object.values<any>(a)) for (const [o, ms] of Object.entries<string[]>(g[how]?.ubus ?? {})) for (const m of ms) out.add(`${o}.${m}`);
	return out;
};
const DONE = ['uci.set', 'uci.add', 'uci.delete', 'uci.order', 'uci.revert', 'sewr.apply', 'sewr.confirm', 'sewr.rollback'];
const recordedCalls = new Set(Object.values(recording.pages as Record<string, any[]>).flat().map(c => `${c.object}.${c.method}`));

test('demo: no call the recordings have is refused: a recorded read is answered as recorded', async () => {
	assert.deepEqual([...recordedCalls].filter(k => DEMO_REFUSED.has(k)), []);
	const { ubus } = demoRouter(recording, { now: clock().now });
	await ubus.login('root', '');
	for (const c of Object.values(recording.pages as Record<string, any[]>).flat()) {
		if (/^(uci|sewr)\.(get|changes|pending|committed|history)$/.test(`${c.object}.${c.method}`) || c.reply.error || c.reply.result?.[0] !== 0) continue;
		await ubus.call(c.object, c.method, c.params);
	}
});

test('demo: a command run through file exec that wasn\'t recorded is refused, never run; a recorded one is answered', async () => {
	const { ubus } = demoRouter(recording, { now: clock().now });
	await ubus.login('root', '');
	await assert.rejects(ubus.call('file', 'exec', { command: '/usr/bin/speedtest-monitor', params: ['start', 'librespeed'] }),
		(e: unknown) => e instanceof UbusError && e.message === `file.exec: ${DEMO_NOT_DONE}` && !e.notFound);
	const recorded = Object.values(recording.pages as Record<string, any[]>).flat().find(c => c.object === 'file' && c.method === 'exec');
	assert.deepEqual(await ubus.call('file', 'exec', recorded.params), recorded.reply.result[1]);
});

test('demo: the pages\' words for a call it refuses or has no recording of say so, not that the router is older or lacks it', async () => {
	const { ubus } = demoRouter(recording, { now: clock().now });
	await ubus.login('root', '');
	const missing = await ubus.call('sewr-logins', 'list').catch((e: unknown) => e) as UbusError;
	assert.ok(missing instanceof UbusError && missing.notFound, 'still "not found" to the code');
	const refused = await ubus.call('system', 'reboot').catch((e: unknown) => e) as UbusError;
	for (const [what, f] of [['callError', callError], ['adminError', adminError], ['rebootError', rebootError], ['pluginCallError', pluginCallError], ['actionError', actionError],
		['unavailable', (e: UbusError) => unavailable(e).reason], ['callError with its own words', (e: unknown) => callError(e, 'the router\'s sewr has no rc.local call (an older version)')]] as const) {
		assert.equal(f(missing), NOT_IN_DEMO, what);
		assert.equal(f(refused), DEMO_NOT_DONE, what);
	}
	assert.equal(DEMO_NOT_DONE, 'not done, this is the demo: there\'s no router');
	// a config nothing was recorded of: not in the demo; one recorded missing (no Wi-Fi): as recorded
	await assert.rejects(ubus.call('uci', 'get', { config: 'speedtest-monitor' }), (e: unknown) => e instanceof UbusError && callError(e) === NOT_IN_DEMO);
	await assert.rejects(ubus.call('uci', 'get', { config: 'wireless' }), (e: unknown) => e instanceof UbusError && e.hasStatus(4));
});

test('demo: the definitions\' list and guards are answered from what was recorded, however they\'re asked', async () => {
	const { ubus } = demoRouter(recording, { now: clock().now });
	const all = await ubus.call<any>('sewr-ext', 'list', { have: [] });
	assert.ok(all.files.length > 3 && all.files.every((f: any) => typeof f.text === 'string'));
	const [first, ...rest] = all.files;
	// the caller has one of them: its key back, not its text; one by an old key: its text
	const some = await ubus.call<any>('sewr-ext', 'list', { have: [{ name: first.name, key: first.key }, { name: rest[0].name, key: '1:2' }] });
	assert.deepEqual(some.files[0], { name: first.name, key: first.key });
	assert.deepEqual(some.files.slice(1), rest);
	assert.equal(some.version, all.version);
	// guards one by one, in any order; one never asked, or one the container
	// couldn't tell (null): false, so what it guards is left out quietly
	const r = await ubus.call<any>('sewr-ext', 'guards', { guards: [{ kind: 'file', value: '/usr/bin/wg' }, { kind: 'file', value: '/usr/bin/speedtest-monitor' }, { kind: 'ubus', value: 'nothing' }, { kind: 'module', value: 'bonding' }] });
	assert.deepEqual(r, { answers: [false, true, false, false] });
});

test('demo: a form of a config nothing was recorded of loads as not in the demo, not as missing on the router nor failing', async () => {
	const { ubus } = demoRouter(recording, { now: clock().now });
	await ubus.login('root', '');
	const f = await loadFormStaged(new Uci(ubus), { ...systemSettings, config: 'speedtest-monitor' });
	assert.ok(f.sections.length > 0 && f.sections.every(s => s.rows.length === 0 && s.missing === 'demo'));
	// one recorded missing (no Wi-Fi) stays missing on the router
	const w = await loadFormStaged(new Uci(ubus), { ...systemSettings, config: 'wireless' });
	assert.ok(w.sections.every(s => s.missing === true));
});
