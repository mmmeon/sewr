import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ClientsLoader } from '../src/clients.ts';
import { parseLog } from '../src/log.ts';
import { severityRank } from '../src/syslog.ts';
import { denied, notFound, router } from './router.ts';

const station = (mac: string, signal: number) => ({
	mac, signal, noise: -95, inactive: 120, connected_time: 3600,
	rx: { rate: 866700, bytes: 1000 }, tx: { rate: 650000, bytes: 2000 },
});

test('clients: stations of every AP, named from the leases, strongest first', async () => {
	const r = router({
		'iwinfo.assoclist': (p: any) => ({
			result: [0, { results: p.device === 'phy0-ap0' ? [station('AA:BB:CC:00:00:01', -70)] : [station('aa:bb:cc:00:00:09', -50)] }],
		}),
	});
	const loader = new ClientsLoader(r.ubus);
	const c = await loader.load();
	assert.equal(c.requests, 2); // discovering the interfaces
	assert.equal(c.stations.status, 'ok');
	if (c.stations.status !== 'ok') return;
	assert.deepEqual(c.stations.data.map(s => [s.mac, s.ifname, s.band, s.signal, s.hostname, s.ip]), [
		['aa:bb:cc:00:00:09', 'phy1-ap0', '2g', -50, undefined, undefined],
		['aa:bb:cc:00:00:01', 'phy0-ap0', '5g', -70, 'laptop', '192.0.2.50'],
	]);
	assert.deepEqual([c.stations.data[1].rxRate, c.stations.data[1].txBytes, c.stations.data[1].connected], [866700, 2000, 3600]);

	assert.equal((await loader.load()).requests, 1);
});

test('clients: an expired session fails the load', async () => {
	
	await assert.rejects(new ClientsLoader(router({ 'iwinfo.devices': denied, 'file.read': denied }).ubus).load(), (e: any) => e.accessDenied);
});

test('clients: no iwinfo means unavailable', async () => {
	const c = await new ClientsLoader(router({ 'iwinfo.devices': notFound }).ubus).load();
	assert.deepEqual(c.stations, { status: 'unavailable', reason: 'not available on this router' });
});

// as logd answers `log read` (recorded in the dev container)
const log = {
	log: [
		{ msg: 'kernel: [ 0.000] Booting', id: 0, priority: 6, source: 0, time: 1791246000000 },
		{ msg: 'sewr-test: hello warn', id: 1, priority: 28, source: 1, time: 1791246282236 },
		{ msg: 'dnsmasq[1]: failed', id: 2, priority: 27, source: 1, time: 1791246290000 },
		{ msg: 'app: local', id: 3, priority: 22 * 8 + 7, source: 1, time: 1791246291000 },
	],
};

// (the System log page is sewr's own definition: system-log.test.ts; Health reads logd's lines so)
test('log: logd\'s entries with severity and facility, oldest first', () => {
	const l = parseLog(log);
	assert.deepEqual(l.map(e => `${e.facility}.${e.severity}`), ['kern.info', 'daemon.warn', 'daemon.err', 'local6.debug']);
	assert.equal(l[1].message, 'sewr-test: hello warn');
	assert.equal(l[1].time, 1791246282236);
	assert.deepEqual(parseLog({}), []);
});

test('severity order', () => {
	assert.ok(severityRank('err') > severityRank('warn'));
	assert.ok(severityRank('notice') < severityRank('warn'));
});
