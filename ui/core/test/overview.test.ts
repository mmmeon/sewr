import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeMac, parseLeaseFile, parseOdhcpdLeases } from '../src/leases.ts';
import { interfaceRates, type Overview, OverviewLoader } from '../src/overview.ts';
import { denied, notFound, router } from './router.ts';
import { formatBps, formatBytes, formatDuration } from '../src/format.ts';

test('first load discovers wireless interfaces, later loads are one request', async () => {
	const r = router();
	const loader = new OverviewLoader(r.ubus);

	const first = await loader.load();
	assert.equal(r.requests.length, 2);
	assert.deepEqual(r.requests[1], ['iwinfo.info', 'iwinfo.assoclist', 'iwinfo.info', 'iwinfo.assoclist']);
	assert.equal(first.requests, 2);

	const second = await loader.load();
	assert.equal(r.requests.length, 3);
	assert.equal(second.requests, 1);
	assert.deepEqual(second.wireless, first.wireless);
	assert.deepEqual(second.interfaces, first.interfaces);
});

test('the first load hands over everything but wireless before its second request', async () => {
	const r = router();
	const loader = new OverviewLoader(r.ubus);
	const partials: Overview[] = [];

	const full = await loader.load(o => partials.push(o));
	assert.equal(partials.length, 1);
	assert.equal(r.requests.length, 2);
	const [p] = partials;
	assert.deepEqual(p.wireless, { status: 'loading' });
	assert.equal(p.requests, 1);
	assert.equal(p.interfaces.status, 'ok');
	assert.equal(full.wireless.status, 'ok');
	assert.equal(full.fetchedAt, p.fetchedAt);
	assert.deepEqual([...interfaceRates(p, full)], []);

	await loader.load(o => partials.push(o));
	assert.equal(partials.length, 1);
});

test('later loads reuse wireless details for a minute and ask only for used devices', async () => {
	let now = 1_000_000;
	const r = router();
	const loader = new OverviewLoader(r.ubus, { now: () => now });
	const count = (req: string[], call: string) => req.filter(c => c === call).length;

	await loader.load();
	assert.equal(count(r.requests[0], 'network.device.status'), 1);

	now += 30_000;
	await loader.load();
	const second = r.requests[2];
	assert.equal(count(second, 'iwinfo.info'), 0);
	assert.equal(count(second, 'iwinfo.assoclist'), 2);
	// lan, wan and wg0 (the loopback is left out)
	assert.equal(count(second, 'network.device.status'), 3);

	now += 30_000;
	await loader.load();
	assert.equal(count(r.requests[3], 'iwinfo.info'), 2);
});

test('overview parses system, interfaces, wireless and leases', async () => {
	const o = await new OverviewLoader(router().ubus).load();

	assert.equal(o.system.model, 'TP-Link Archer A7 v5');
	assert.deepEqual(o.system.load.map(l => l.toFixed(2)), ['2.10', '1.41', '1.19']);
	assert.deepEqual(o.system.storage, { total: 6144 * 1024, used: 2048 * 1024 });

	assert.equal(o.interfaces.status, 'ok');
	if (o.interfaces.status !== 'ok') return;
	assert.deepEqual(o.interfaces.data.map(i => i.name), ['lan', 'wan', 'wg0']);
	const lan = o.interfaces.data[0];
	assert.deepEqual([lan.ipv4, lan.ipv6, lan.rx, lan.tx], [['192.0.2.1/24'], ['fd00::1/60'], 1000, 2000]);
	assert.equal(o.interfaces.data[2].uptime, undefined);

	assert.equal(o.wireless.status, 'ok');
	if (o.wireless.status !== 'ok') return;
	assert.deepEqual(o.wireless.data.map(w => [w.phy, w.band, w.channel, w.clients]), [['phy0', '5g', 36, 2], ['phy1', '2g', 6, 2]]);

	assert.equal(o.leases.status, 'ok');
	if (o.leases.status !== 'ok') return;
	assert.deepEqual(o.leases.data.map(l => [l.hostname, l.ip, l.mac]), [['laptop', '192.0.2.50', 'aa:bb:cc:00:00:01'], [undefined, '192.0.2.51', 'aa:bb:cc:00:00:02']]);
	assert.equal(o.leases.data[1].expires, undefined);
});

test('missing objects make sections unavailable, not the overview', async () => {
	
	const o = await new OverviewLoader(router({
		'network.interface.dump': notFound,
		'iwinfo.devices': notFound,
		'file.read': { result: [4] },
	}).ubus).load();
	assert.deepEqual(o.interfaces, { status: 'unavailable', reason: 'not available on this router' });
	assert.deepEqual(o.wireless, { status: 'unavailable', reason: 'not available on this router' });
	assert.deepEqual(o.leases, { status: 'unavailable', reason: 'no DHCP server' });
});

test('a denied file read says no permission', async () => {
	const o = await new OverviewLoader(router({ 'file.read': { result: [6] } }).ubus).load();
	assert.deepEqual(o.leases, { status: 'unavailable', reason: 'no permission' });
});

test('odhcpd leases are used without a dnsmasq lease file', async () => {
	const o = await new OverviewLoader(router({
		'file.read': { result: [4] },
		'dhcp.ipv4leases': { result: [0, { device: { 'br-lan': { leases: [{ mac: 'AA:BB', hostname: 'pc', address: '10.0.0.2', valid: 300 }] } } }] },
	}).ubus).load();
	assert.deepEqual(o.leases, { status: 'ok', data: [{ ip: '10.0.0.2', mac: 'aa:bb', hostname: 'pc', expires: 300 }] });
});

test('odhcpd leases are used beside a lease file dnsmasq keeps for DNS only', async () => {
	const odhcpd = { device: { 'br-lan': { leases: [
		{ mac: 'aabbccddeeff', hostname: 'pc', address: '10.0.0.2', valid: 300 },
		{ mac: '0011223344ff', hostname: '', address: '10.0.0.3', valid: -1 },
	] } } };
	const both = (file: string) => new OverviewLoader(router({ 'file.read': { result: [0, { data: file }] }, 'dhcp.ipv4leases': { result: [0, odhcpd] } }).ubus).load();
	const pc = { ip: '10.0.0.2', mac: 'aa:bb:cc:dd:ee:ff', hostname: 'pc', expires: 300 };
	const other = { ip: '10.0.0.3', mac: '00:11:22:33:44:ff', hostname: undefined, expires: undefined };
	assert.deepEqual((await both('')).leases, { status: 'ok', data: [pc, other] });
	// an address both have: odhcpd's, which is live
	const o = await both(`${Math.floor(Date.now() / 1000) + 60} 11:11:11:11:11:11 10.0.0.2 old *\n${Math.floor(Date.now() / 1000) + 60} 22:22:22:22:22:22 10.0.0.9 tv *\n`);
	assert.deepEqual(o.leases.status === 'ok' && o.leases.data.map(l => [l.ip, l.mac]), [['10.0.0.2', 'aa:bb:cc:dd:ee:ff'], ['10.0.0.9', '22:22:22:22:22:22'], ['10.0.0.3', '00:11:22:33:44:ff']]);
});

test('MAC addresses in any common form', () => {
	for (const m of ['AA:BB:CC:DD:EE:FF', 'aa-bb-cc-dd-ee-ff', 'aabbccddeeff', ' AABBCCDDEEFF '])
		assert.equal(normalizeMac(m), 'aa:bb:cc:dd:ee:ff', m);
	assert.equal(normalizeMac('a:b:c:d:e:f'), '0a:0b:0c:0d:0e:0f');
	assert.equal(normalizeMac('aabbccddeef'), 'aabbccddeef');
});

test('an expired session fails the whole load', async () => {
	
	await assert.rejects(new OverviewLoader(router({ 'system.board': denied }).ubus).load(), (e: any) => e.accessDenied);
});

test('interface rates from two loads', async () => {
	const loader = new OverviewLoader(router().ubus);
	const a = await loader.load();
	const b = structuredClone(a);
	b.fetchedAt = a.fetchedAt + 2000;
	if (b.interfaces.status !== 'ok') throw new Error('no interfaces');
	b.interfaces.data[0].rx! += 4000;
	b.interfaces.data[0].tx! -= 1; // counter reset
	assert.deepEqual([...interfaceRates(a, a)], []);
	assert.deepEqual([...interfaceRates(undefined, b)], []);
	assert.deepEqual([...interfaceRates(a, b)], []);
	b.interfaces.data[0].tx! += 1;
	assert.deepEqual([...interfaceRates(a, b)], [['lan', { rx: 2000, tx: 0 }]]);
});

test('lease parsers', () => {
	assert.deepEqual(parseLeaseFile('100 AA:BB 10.0.0.1 host id\n\n', 40), [{ ip: '10.0.0.1', mac: 'aa:bb', hostname: 'host', expires: 60 }]);
	assert.deepEqual(parseOdhcpdLeases({}), []);
});

test('formatting', () => {
	assert.equal(formatBytes(0), '0 B');
	assert.equal(formatBytes(1536), '1.50 KiB');
	assert.equal(formatBytes(38.67), '39 B');
	assert.equal(formatBytes(122683392), '117 MiB');
	// rounding up to the next unit says it in that unit
	assert.equal(formatBytes(1023.6), '1.00 KiB');
	assert.equal(formatBytes(1023.4), '1023 B');
	assert.equal(formatBytes(1048575), '1.00 MiB');
	// and rounding up to the next tier says it with that tier's decimals
	assert.equal(formatBytes(9.996 * 1024), '10.0 KiB');
	assert.equal(formatBytes(9.994 * 1024), '9.99 KiB');
	assert.equal(formatBytes(99.96 * 1024), '100 KiB');
	assert.equal(formatBytes(99.94 * 1024), '99.9 KiB');
	assert.equal(formatBps(99960), '100 kbit/s');
	assert.equal(formatBps(999.6), '1.00 kbit/s');
	assert.equal(formatBps(999999), '1.00 Mbit/s');
	assert.equal(formatBps(999), '999 bit/s');
	assert.equal(formatDuration(42), '42s');
	assert.equal(formatDuration(724636), '8d 9h 17m');
	assert.equal(formatDuration(3600), '1h 0m');
});
