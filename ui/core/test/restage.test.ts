import assert from 'node:assert/strict';
import { test } from 'node:test';
import { restage } from '../src/restage.ts';
import { memoryStore, StagedSnapshots } from '../src/snapshot.ts';
import { Uci } from '../src/client.ts';
import { ntpSection, type Section, systemSection, uciRouter } from './router.ts';

const led = { '.anonymous': true, '.type': 'led', '.name': 'cfg02e1e8', name: 'WAN', sysfs: 'green:wan', trigger: 'none' };

// staged in a session that then ended: its snapshot kept, rpcd's changes gone
async function lostSession(stage: (uci: Uci) => Promise<void>, configs?: Record<string, Section[]>) {
	const r = uciRouter(Date.now, configs ?? { system: [systemSection, ntpSection, led], dhcp: [] });
	r.realNames = true; // adds named by place and type, as libuci does
	const uci = new Uci(r.ubus);
	const snapshots = new StagedSnapshots(memoryStore());
	await snapshots.around(uci, 'system', () => stage(uci));
	const lost = await uci.changes();
	const before = await uci.sections('system');
	r.staged = [];
	return { r, uci, snapshots, lost, before };
}

test('restage: sets, list edits, adds and removed sections come back as they were', async () => {
	const { r, uci, snapshots, lost, before } = await lostSession(async uci => {
		await uci.set('system', 'cfg01e48a', { hostname: 'router', log_size: '' });
		await uci.set('system', 'ntp', { server: ['0.openwrt.pool.ntp.org', 'time.example'] });
		const name = await uci.add('system', 'led', { name: 'LAN', sysfs: 'green:lan' });
		await uci.set('system', name, { trigger: 'netdev', dev: 'br-lan' });
		await uci.delete('system', 'cfg02e1e8');
	});
	assert.ok(lost.system.some(([op]) => op === 'list-add'));
	assert.deepEqual(await uci.changes(), {});
	assert.deepEqual(await restage(uci, lost, snapshots), { restored: ['system'], lost: [] });
	assert.deepEqual(await uci.sections('system'), before);
	assert.ok(snapshots.has('system'));
	assert.ok(r.calls.includes('uci.add'));
});

test('restage: a config committed elsewhere meanwhile isn\'t guessed onto: reverted, said lost', async () => {
	const { r, uci, snapshots, lost } = await lostSession(async uci => {
		await uci.set('system', 'cfg02e1e8', { name: 'Internet' });
	});
	// another session removes the LED entry and adds another one: the name
	// now means the new entry
	r.commit('system', list => [...list.filter(x => x['.type'] !== 'led'), { '.anonymous': true, '.type': 'led', '.name': 'x', name: 'Power' }]);
	assert.deepEqual(await restage(uci, lost, snapshots), { restored: [], lost: ['system'] });
	assert.deepEqual(await uci.changes(), {});
	assert.ok(!snapshots.has('system'));
});

test('restage: without a snapshot to check against, nothing is staged again', async () => {
	const { uci, lost } = await lostSession(async uci => {
		await uci.set('system', 'cfg01e48a', { hostname: 'router' });
	});
	assert.deepEqual(await restage(uci, lost, new StagedSnapshots(memoryStore())), { restored: [], lost: ['system'] });
	assert.deepEqual(await uci.changes(), {});
});

test('restage: moves aren\'t staged again; a config with changes staged already is left alone', async () => {
	const { uci, snapshots } = await lostSession(async uci => {
		await uci.set('system', 'cfg01e48a', { hostname: 'router' });
	});
	const lost = { system: [['order', 'cfg02e1e8', '1'] as [string, string, string]] };
	assert.deepEqual(await restage(uci, lost, snapshots), { restored: [], lost: ['system'] });
	assert.deepEqual(await uci.changes(), {});

	await uci.set('system', 'cfg01e48a', { hostname: 'other' });
	assert.deepEqual(await restage(uci, { system: [['set', 'cfg01e48a', 'hostname', 'router']] }, snapshots), { restored: [], lost: ['system'] });
	assert.deepEqual(await uci.changes(), { system: [['set', 'cfg01e48a', 'hostname', 'other']] });
});

test('restage: an add that gets another name now loses its config\'s changes', async () => {
	const { r, uci, snapshots, lost } = await lostSession(async uci => {
		await uci.add('system', 'led', { name: 'LAN' });
	});
	r.realNames = false; // names that don't follow the place
	assert.deepEqual(await restage(uci, lost, snapshots), { restored: [], lost: ['system'] });
	assert.deepEqual(await uci.changes(), {});
});
