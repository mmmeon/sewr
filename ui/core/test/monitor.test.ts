import assert from 'node:assert/strict';
import { test } from 'node:test';
import { interfaceAddresses, parseConntrack, parseConntrackLine, serviceOf } from '../src/conntrack.ts';
import { parseDmesg } from '../src/kmsg.ts';
import {
	niceBytes, niceMax, parseCpu, parseLoadavg, parseMeminfo, parseNetDev, parseStats, RollingWindow, sampleRates, Slots, type StatsSample, StatsLoader,
} from '../src/monitor.ts';
import { loadRouting, nameNeighbours, parseArp, parseIpNeigh, parseIpRules, parseNeighbours, parsePolicy, parseRoutes4, parseRoutes6, parseTableRoutes, routeByteOrder } from '../src/netstate.ts';
import { parseProcesses } from '../src/processes.ts';
import * as p from './proc.ts';
import { router } from './router.ts';

const stats = { fetchedAt: 0, requestMs: 0, requests: 1 };

test('/proc/net/dev: rx and tx bytes and packets per device', () => {
	const d = parseNetDev(p.netdevRouter);
	assert.deepEqual([...d.keys()], ['lo', 'eth0', 'eth0.1', 'eth0.2', 'br-lan', 'phy0-ap0', 'phy1-ap0']);
	assert.deepEqual([d.get('eth0.2')!.rx, d.get('eth0.2')!.tx], [9012736455, 1527364554]);
	assert.deepEqual(parseNetDev(p.netdevP13).get('wlan0'), { rx: 378, tx: 892, rxPackets: 6, txPackets: 12 });
	assert.equal(parseNetDev('garbage\n x: 1 2 3\n').size, 0);
});

test('/proc/meminfo, loadavg, the cpu line', () => {
	assert.deepEqual(parseMeminfo(p.meminfoRouter), { total: 119808 * 1024, available: 61204 * 1024 });
	assert.deepEqual(parseMeminfo(p.meminfoOld), { total: 119808 * 1024, available: (42412 + 3904 + 22788) * 1024 });
	assert.deepEqual(parseLoadavg(p.loadavgRouter), [1.62, 1.21, 1.09]);
	assert.deepEqual(parseLoadavg(''), [0, 0, 0]);
	const cpu = parseCpu(p.statCpuP13)!;
	assert.equal(cpu.total, 1251450 + 3894 + 533370 + 59873844 + 55501 + 155246 + 60652);
	assert.equal(cpu.busy, cpu.total - 59873844 - 55501);
	assert.equal(parseCpu('cpu0 1 2 3 4'), undefined);
});

const sample = (uptime: number, devices: Record<string, [number, number]>, cpu?: [number, number]): StatsSample => ({
	uptime, load: [0, 0, 0], memory: { total: 0, available: 0 }, devices: new Map(Object.entries(devices).map(([k, [rx, tx]]) => [k, { rx, tx }])),
	...(cpu ? { cpu: { busy: cpu[0], total: cpu[1] } } : {}), ...stats,
});

test('rates over the router\'s time; counters that went back and restarts give none', () => {
	const a = sample(100, { 'br-lan': [1000, 2000], wan: [5000, 5000] }, [10, 100]);
	const b = sample(103, { 'br-lan': [4000, 2600], wan: [10, 10], new: [1, 1] }, [40, 200]);
	const r = sampleRates(a, b);
	assert.deepEqual(r.devices.get('br-lan'), { rx: 1000, tx: 200 });
	assert.equal(r.devices.has('wan'), false);
	assert.equal(r.devices.has('new'), false);
	assert.equal(r.cpu, 30);
	assert.equal(sampleRates(b, a).devices.size, 0); // uptime went back: a restart
	assert.equal(sampleRates(undefined, a).devices.size, 0);
});

test('rates: a 32-bit counter that wrapped counts on from 2^32', () => {
	const a = sample(100, { eth0: [2 ** 32 - 1000, 4000] });
	const c = sample(102, { eth0: [1000, 6000] });
	assert.deepEqual(sampleRates(a, c).devices.get('eth0'), { rx: 1000, tx: 1000 });
	const d = sample(102, { eth0: [5, 2 ** 32 + 5] });
	assert.equal(sampleRates(sample(100, { eth0: [2 ** 32 + 10, 0] }), d).devices.has('eth0'), false); // above 2^32 it can't be a 32-bit wrap
});

test('rates: a device recreated (counters from 0) isn\'t a wrap, even from above 2^31', () => {
	const at = (uptime: number, rx: number, rxPackets: number): StatsSample => ({
		...sample(uptime, {}), devices: new Map([['pppoe-wan', { rx, tx: 0, rxPackets, txPackets: 0 }]]),
	});
	// the packets went back too: started again, no rate
	assert.equal(sampleRates(at(100, 3_000_000_000, 2_500_000), at(102, 5000, 40)).devices.has('pppoe-wan'), false);
	// the packets went on: the bytes wrapped
	assert.deepEqual(sampleRates(at(100, 2 ** 32 - 1000, 2_500_000), at(102, 1000, 2_500_010)).devices.get('pppoe-wan'), { rx: 1000, tx: 0 });
});

test('StatsLoader: one call per poll, parsed', async () => {
	const r = router({
		'sewr-monitor.stats': { result: [0, { uptime: '51685.41 600469.02\n', loadavg: p.loadavgRouter, meminfo: p.meminfoRouter, cpu: p.statCpuP13, netdev: p.netdevRouter }] },
	});
	const loader = new StatsLoader(r.ubus);
	const s = await loader.load();
	await loader.load();
	assert.deepEqual(r.requests, [['sewr-monitor.stats'], ['sewr-monitor.stats']]);
	assert.equal(s.uptime, 51685.41);
	assert.equal(s.devices.size, 7);
	assert.equal(s.memory.total, 119808 * 1024);
	assert.equal(parseStats({}, stats).devices.size, 0);
});

test('a rolling window keeps the span, starts over when time goes back', () => {
	const w = new RollingWindow(10);
	for (let t = 0; t <= 20; t += 2) w.add(t, { a: t, ...(t >= 16 ? { b: -t } : {}) });
	assert.deepEqual(w.series('a').map(([t]) => t), [10, 12, 14, 16, 18, 20]);
	assert.deepEqual(w.series('b'), [[16, -16], [18, -18], [20, -20]]);
	assert.equal(w.latest('a'), 20);
	w.add(20, { a: 99 }); // the same time again: ignored
	assert.equal(w.latest('a'), 20);
	w.add(22, { b: 1 });
	assert.deepEqual(w.series('a').at(-1), [20, 20]);
	assert.equal(w.length, 6);
	// a key with no value left in the span goes
	for (let t = 24; t <= 40; t += 2) w.add(t, { b: t });
	assert.deepEqual(w.keys(), ['b']);
	w.add(5, { c: 1 });
	assert.deepEqual([w.length, w.keys()], [1, ['c']]);
	w.add(6, new Map([['c', 2]]));
	assert.deepEqual(w.series('c'), [[5, 1], [6, 2]]);
});

test('colour slots follow the key, not its rank', () => {
	const s = new Slots(3);
	assert.deepEqual([...s.assign(['a', 'b'])], [['a', 1], ['b', 2]]);
	assert.deepEqual([...s.assign(['b', 'c', 'd', 'e'])], [['b', 2], ['c', 1], ['d', 3]]);
	assert.deepEqual([...s.assign(['e', 'd', 'b'])], [['b', 2], ['d', 3], ['e', 1]]);
});

test('axis tops are round numbers', () => {
	assert.deepEqual([0.3, 1, 1.2, 3, 7, 42, 0].map(niceMax), [0.5, 1, 2, 5, 10, 50, 1]);
	assert.deepEqual([100, 1500, 3 * 1024 * 1024, 0, 1024 * 1024].map(niceBytes), [1024, 2048, 5 * 1024 * 1024, 1024, 1024 * 1024]);
});

test('IPv4 routes in either byte order', () => {
	assert.equal(routeByteOrder(p.routeP13), 'le');
	assert.equal(routeByteOrder(p.routeRouterBE), 'be');
	assert.deepEqual(parseRoutes4(p.routeP13), [
		{ family: 4, target: '0.0.0.0/0', gateway: '192.0.2.1', dev: 'wlan0', metric: 600 },
		{ family: 4, target: '192.0.2.0/24', gateway: undefined, dev: 'wlan0', metric: 600 },
		{ family: 4, target: '192.0.2.1/32', gateway: undefined, dev: 'wlan0', metric: 600 },
	]);
	const be = parseRoutes4(p.routeRouterBE, 'be');
	assert.deepEqual(be.map(r => [r.target, r.gateway, r.dev, r.reject]), [
		['0.0.0.0/0', '203.0.113.1', 'eth0.2', undefined],
		['192.168.1.0/24', undefined, 'br-lan', undefined],
		['203.0.113.0/24', undefined, 'eth0.2', undefined],
		['10.0.0.0/8', undefined, 'wg0', true],
	]);
	// the plugin's word wins over the masks
	assert.equal(parseRoutes4(p.routeRouterBE, 'le')[1].target, '0.1.168.192/24');
	assert.deepEqual(parseRoutes4(p.routeRouterBE), be);
});

test('IPv6 routes: the router\'s own, multicast, cached and the unreachable default left out', () => {
	const { routes, hidden } = parseRoutes6(p.ipv6Route);
	assert.deepEqual(routes.map(r => [r.target, r.gateway, r.dev, r.metric, r.reject]), [
		['fe80::/64', undefined, 'wlan0', 256, undefined],
		['::/0', 'fe80::1', 'wlan0', 1024, undefined],
		['2001:db8:0:1::/64', undefined, 'br-lan', 1024, undefined],
		['fd00::/48', undefined, 'lo', 0, true], // netifd's unreachable route for the ULA prefix stays
	]);
	assert.equal(hidden, 4);
});

test('neighbours: ip neigh (busybox and iproute2 words), /proc/net/arp', () => {
	const n = parseIpNeigh(p.ipNeigh);
	assert.deepEqual(n.map(x => [x.ip, x.family, x.dev, x.mac, x.state, x.router]), [
		['192.0.2.1', 4, 'wlan0', '02:00:00:00:00:10', 'stale', undefined],
		['192.168.1.50', 4, 'br-lan', 'aa:bb:cc:00:00:01', 'reachable', undefined],
		['192.168.1.77', 4, 'br-lan', undefined, 'failed', undefined],
		['fe80::1', 6, 'eth0.2', '00:11:22:33:44:55', 'stale', true],
		['fd00::50', 6, 'br-lan', 'aa:bb:cc:00:00:01', 'delay', undefined],
		['2001:db8:1::9', 6, 'br-lan', 'aa:bb:cc:00:00:09', 'probe', undefined],
		['fe80::99', 6, 'br-lan', undefined, 'incomplete', undefined],
	]);
	assert.deepEqual(parseArp(p.arpRouter).map(x => [x.ip, x.mac, x.state, x.dev]), [
		['192.168.1.50', 'aa:bb:cc:00:00:01', 'reachable', 'br-lan'],
		['192.168.1.77', undefined, 'incomplete', 'br-lan'],
		['203.0.113.1', '00:11:22:33:44:55', 'reachable', 'eth0.2'],
	]);
	assert.equal(parseArp(p.arpP13).length, 1);
	// without ip: /proc/net/arp, and why
	const fallback = parseNeighbours({ arp: { text: p.arpRouter, truncated: false }, ip: { error: 'no_command' } });
	assert.equal(fallback.source, 'arp');
	assert.match(fallback.note!, /IPv4 only.*no ip command/);
	const failed = parseNeighbours({ arp: { text: p.arpRouter, truncated: false }, ip: { error: 'failed', detail: 'ip: RTNETLINK answers: Permission denied' } });
	assert.match(failed.note!, /ip neigh failed: ip: RTNETLINK answers: Permission denied/);
	// busy (too many asking at once): not an empty table, nor ip failing
	const busy = parseNeighbours({ refused: 'busy', what: 'limit' });
	assert.equal(busy.list.length, 0);
	assert.match(busy.note!, /busy/);
	assert.doesNotMatch(busy.note!, /failed/);
	assert.equal(parseNeighbours({ arp: { text: p.arpRouter }, ip: { text: p.ipNeigh, truncated: true } }).truncated, true);
	// named by MAC (also the IPv6 addresses) and by IPv4 address
	const named = nameNeighbours(n, [{ mac: 'aa:bb:cc:00:00:01', ip: '192.168.1.50', hostname: 'laptop' }, { mac: 'ff:ff:ff:00:00:00', ip: '192.168.1.77', hostname: 'printer' }]);
	assert.deepEqual(named.filter(x => x.hostname).map(x => [x.ip, x.hostname]), [['192.168.1.50', 'laptop'], ['192.168.1.77', 'printer'], ['fd00::50', 'laptop']]);
});

test('loadRouting: the routes alone, or with neighbours and leases in the same request', async () => {
	const r = router({
		'sewr-monitor.routes': { result: [0, { ipv4: { text: p.routeRouterBE, truncated: false }, ipv6: { text: p.ipv6Route, truncated: true }, endian: 'be' }] },
		'sewr-monitor.neighbours': { result: [0, { arp: { text: p.arpRouter }, ip: { text: p.ipNeigh } }] },
		'file.read': { result: [0, { data: '0 aa:bb:cc:00:00:01 192.168.1.50 laptop *\n' }] },
	});
	const a = await loadRouting(r.ubus, false);
	assert.deepEqual(r.requests[0], ['sewr-monitor.routes', 'sewr-monitor.policy']);
	assert.equal(a.policy.status, 'unavailable'); // an older sewr: no policy method
	assert.equal(a.neighbours, undefined);
	assert.equal(a.routes.status === 'ok' && a.routes.data.truncated, true);
	assert.equal(a.routes.status === 'ok' && a.routes.data.ipv4[0].gateway, '203.0.113.1');
	const b = await loadRouting(r.ubus, true);
	assert.deepEqual(r.requests[1], ['sewr-monitor.routes', 'sewr-monitor.policy', 'sewr-monitor.neighbours', 'file.read', 'dhcp.ipv4leases']);
	assert.equal(b.neighbours?.status === 'ok' && b.neighbours.data.list.find(x => x.ip === 'fd00::50')?.hostname, 'laptop');
	// a plugin the router doesn't have
	const old = await loadRouting(router().ubus, true);
	assert.equal(old.routes.status, 'unavailable');
	assert.equal(old.neighbours?.status, 'unavailable');
});

// `sewr-monitor policy` as the dev container answers it (busybox's ip: only
// the kernel's own rules, no table but main and local), and lines as
// ip-full prints a router's policy routing (pbr, a VPN's table)
const policyDev = {
	rules: { text: '0:\tfrom all lookup local \n32766:\tfrom all lookup main \n32767:\tfrom all lookup default \n', truncated: false },
	routes: {
		text: 'default via 192.0.2.1 dev wlan0  metric 600 \n192.0.2.0/24 dev wlan0 scope link  metric 600 \nlocal 192.0.2.124 dev wlan0 table local scope host  src 192.0.2.124 \n'
			+ 'broadcast 192.0.2.255 dev wlan0 table local scope link  src 192.0.2.124 \nlocal 127.0.0.0/8 dev lo table local scope host  src 127.0.0.1 \n',
		truncated: false,
	},
};
const rulesFull = '0:\tfrom all lookup local\n100:\tfrom 10.20.0.0/16 iif br-lab lookup vpn\n150:\tnot from all fwmark 0x1/0xf goto 200\n'
	+ '160:\tfrom all iif br-gone lookup 200 [unresolved]\n32766:\tfrom all lookup main\n32767:\tfrom all lookup default\n';
const routesFull = 'default via 203.0.113.1 dev eth1 proto static\ndefault via 10.8.0.1 dev wg0 table vpn proto static metric 5\n'
	+ '10.8.0.0/24 dev wg0 table vpn proto kernel scope link src 10.8.0.2\nblackhole 10.66.0.0/16 table 200 proto static\nunreachable 198.51.100.7 table 200\n'
	+ 'local 10.8.0.2 dev wg0 table local proto kernel scope host src 10.8.0.2\n';

test('policy routing: ip\'s rules and the tables besides main and local', () => {
	assert.deepEqual(parseIpRules(policyDev.rules.text), [
		{ priority: 0, rule: 'from all lookup local', table: 'local' },
		{ priority: 32766, rule: 'from all lookup main', table: 'main' },
		{ priority: 32767, rule: 'from all lookup default', table: 'default' },
	]);
	assert.deepEqual(parseIpRules(rulesFull).slice(1, 4), [
		{ priority: 100, rule: 'from 10.20.0.0/16 iif br-lab lookup vpn', table: 'vpn' },
		{ priority: 150, rule: 'not from all fwmark 0x1/0xf goto 200' },
		{ priority: 160, rule: 'from all iif br-gone lookup 200 [unresolved]', table: '200', off: true },
	]);
	assert.deepEqual(parseTableRoutes(policyDev.routes.text), []);
	assert.deepEqual(parseTableRoutes(routesFull), [
		{ table: 'vpn', target: '0.0.0.0/0', gateway: '10.8.0.1', dev: 'wg0', metric: 5 },
		{ table: 'vpn', target: '10.8.0.0/24', dev: 'wg0', src: '10.8.0.2' },
		{ table: '200', type: 'blackhole', target: '10.66.0.0/16' },
		{ table: '200', type: 'unreachable', target: '198.51.100.7/32' },
	]);
	const p = parsePolicy({ rules: { text: rulesFull, truncated: true }, routes: { text: routesFull, truncated: false } });
	assert.deepEqual(p.routes.map(r => r.table), ['200', '200', 'vpn', 'vpn']);
	assert.equal(p.truncated, true);
	assert.deepEqual(p.errors, []);
	// ip failed, or isn't there
	assert.deepEqual(parsePolicy({ rules: { error: 'no_command' }, routes: { error: 'failed', detail: 'exit status 1' } }).errors, ['ip rule: no ip command', 'ip route: exit status 1']);
	assert.deepEqual(parsePolicy({ rules: { error: 'too_long' }, routes: { error: 'plugin_error' } }).errors.length, 2);
	// busy: said, not read as no rules and no tables
	const busy = parsePolicy({ refused: 'busy', what: 'limit' });
	assert.equal(busy.errors.length, 1);
	assert.match(busy.errors[0], /busy/);
});

test('loadRouting: the policy in the same request', async () => {
	const r = router({
		'sewr-monitor.routes': { result: [0, { ipv4: { text: p.routeRouterBE, truncated: false }, ipv6: { text: p.ipv6Route, truncated: false }, endian: 'be' }] },
		'sewr-monitor.policy': { result: [0, policyDev] },
	});
	const a = await loadRouting(r.ubus, false);
	assert.deepEqual(a.policy, { status: 'ok', data: { rules: parseIpRules(policyDev.rules.text), routes: [], errors: [], truncated: false } });
});

test('loadRouting: busy policy and neighbours are unavailable for now, not empty', async () => {
	const busy = { result: [0, { refused: 'busy', what: 'limit' }] };
	const r = router({
		'sewr-monitor.routes': { result: [0, { ipv4: { text: p.routeRouterBE, truncated: false }, ipv6: { text: p.ipv6Route, truncated: false }, endian: 'be' }] },
		'sewr-monitor.policy': busy,
		'sewr-monitor.neighbours': busy,
	});
	const a = await loadRouting(r.ubus, true);
	assert.equal(a.policy.status, 'unavailable');
	assert.match(a.policy.status === 'unavailable' ? a.policy.reason : '', /busy/);
	assert.equal(a.neighbours?.status, 'unavailable');
	assert.match(a.neighbours?.status === 'unavailable' ? a.neighbours.reason : '', /busy/);
});

test('conntrack lines: both directions, NAT, flags, odd protocols', () => {
	const list = parseConntrack(p.conntrack);
	assert.equal(list.length, 8);
	assert.deepEqual(list[0], {
		family: 4, proto: 'tcp', state: 'ESTABLISHED', timeout: 7439, src: '192.168.1.50', dst: '198.51.100.10', sport: 50422, dport: 443,
		out: { packets: 12, bytes: 1830 }, in: { packets: 10, bytes: 58210 }, natSrc: '203.0.113.7', unreplied: false, assured: true,
	});
	assert.equal(list[2].natSrc, undefined); // to the router itself
	assert.equal(list[3].unreplied, true);
	assert.equal(list[4].proto, 'icmp');
	assert.equal(list[4].sport, undefined);
	assert.deepEqual([list[5].family, list[5].src, list[5].dst, list[5].in?.bytes, list[5].natSrc], [6, 'fd00::50', '2001:db8::80', 9000, undefined]); // as the neighbour table writes them
	assert.deepEqual([list[6].proto, list[6].state, list[6].src, list[6].out?.bytes], ['gre', undefined, '192.168.1.51', 200]);
	// no acct: no byte counts; a port forward: the reply comes from the LAN host
	assert.deepEqual([list[7].state, list[7].out, list[7].natSrc, list[7].natDst], ['SYN_SENT', undefined, undefined, '192.168.1.50']);
	assert.equal(parseConntrackLine('ipv4 2 tcp'), undefined);
	assert.equal(parseConntrackLine(''), undefined);
	assert.equal(parseConntrackLine('ipv4     2 tcp      6 7439 ESTABLISHED'), undefined);
});

test('conntrack: the service by port, and the uplink an address is of', () => {
	assert.deepEqual([serviceOf({ proto: 'tcp', dport: 443 }), serviceOf({ proto: 'udp', dport: 51820 }), serviceOf({ proto: 'tcp', dport: 9 }), serviceOf({ proto: 'icmp' })],
		['https', 'wireguard', 'tcp 9', 'icmp']);
	const m = interfaceAddresses({ interface: [
		{ interface: 'loopback', 'ipv4-address': [{ address: '127.0.0.1' }] },
		{ interface: 'wan', 'ipv4-address': [{ address: '203.0.113.7', mask: 24 }], 'ipv6-address': [{ address: '2001:db8::7' }] },
		{ interface: 'vpn', 'ipv4-address': [{ address: '203.0.113.7' }] },
	] });
	// (an address on two: the last, as the code page had it)
	assert.deepEqual([...m], [['203.0.113.7', 'vpn'], ['2001:db8::7', 'wan']]);
	assert.deepEqual([...interfaceAddresses(undefined)], []);
});

// the dev container's reply (trimmed to four processes), a kernel thread as
// a router lists it (the container sees none), and a process started after
// 2^31 ticks (248 days at 100 Hz): its start time stays a string
const processesReply = {
	self: 310, cpu: 'cpu  1264018 3903 538004 60376157 56097 157534 61213 0 0 0',
	users: [[0, 'root'], [1, 'daemon'], [55, 'ftp'], [101, 'network'], [65534, 'nobody'], [123, 'ntp'], [453, 'dnsmasq'], [81, 'ubus']].map(([uid, name]) => ({ uid, name })), truncated: false,
	processes: [
		{ pid: 1, uid: 0, comm: 'entrypoint.sh', state: 'S', ppid: 0, flags: 4194560, utime: 0, stime: 1, start: '5131305', rss: 272 * 4096, cmd: '/bin/sh /entrypoint.sh' },
		{ pid: 256, uid: 0, comm: 'logd', state: 'S', ppid: 6, flags: 4194560, utime: 1, stime: 5, start: '5131327', rss: 173 * 4096, cmd: '/sbin/logd -S 128' },
		{ pid: 310, uid: 0, comm: 'rpcd', state: 'R', ppid: 6, flags: 4194304, utime: 5, stime: 2, start: '5131329', rss: 956 * 4096, cmd: '/sbin/rpcd -s /var/run/ubus/ubus.sock -t 30' },
		{ pid: 388, uid: 81, comm: 'uhttpd', state: 'S', ppid: 6, flags: 4194560, utime: 0, stime: 0, start: '5131338', rss: 425 * 4096, cmd: '/usr/sbin/uhttpd -f -h /www' },
		{ pid: 7, uid: 0, comm: 'kworker/0:1-events', state: 'I', ppid: 2, flags: 69238880, utime: 0, stime: 31, start: '12', rss: 0, cmd: '' },
		{ pid: 900, uid: 999, comm: 'we (ird) name)', state: 'S', ppid: 1, flags: 4194560, utime: 3, stime: 4, start: '9000', rss: 10 * 4096, cmd: 'odd' },
		{ pid: 901, uid: 0, comm: 'long up', state: 'S', ppid: 1, flags: 4194560, utime: 0, stime: 0, start: '3000000000', rss: 4096, cmd: 'sleep 60' },
	],
};

test('processes: the plugin\'s fields, owners, kernel threads, rpcd itself, start times past 2^31', () => {
	const { processes } = parseProcesses(processesReply);
	const by = new Map(processes.map(x => [x.pid, x]));
	assert.deepEqual(by.get(310), {
		pid: 310, ppid: 6, user: 'root', state: 'R', name: 'rpcd', cmd: '/sbin/rpcd -s /var/run/ubus/ubus.sock -t 30', rss: 956 * 4096,
		ticks: 7, start: '5131329', kernel: false, self: true,
	});
	assert.equal(by.get(388)!.user, 'ubus');
	assert.equal(by.get(7)!.kernel, true);
	assert.equal(by.get(900)!.name, 'we (ird) name)');
	assert.equal(by.get(900)!.user, '999');
	assert.equal(by.get(900)!.ticks, 7);
	assert.equal(by.get(901)!.start, '3000000000');
	// what isn't a process entry is left out
	assert.equal(parseProcesses({ processes: [{ pid: 'x' }, { pid: 5, start: 5 }, null] }).processes.length, 0);
	// procd's marks (asked for by the Health page alone): a service's main
	// process; whether procd was asked (false: it couldn't be; not said: an
	// older router, or not asked)
	const marked = { ...processesReply, services: true, processes: processesReply.processes.map(p => (p.pid === 388 ? { ...p, service: 'uhttpd', instance: 'instance1' } : p)) };
	const m = parseProcesses(marked);
	assert.equal(m.services, true);
	assert.equal(m.processes.find(x => x.pid === 388)!.service, 'uhttpd');
	assert.ok(m.processes.filter(x => x.pid !== 388).every(x => !('service' in x)));
	assert.equal(parseProcesses({ ...processesReply, services: false }).services, false);
	assert.ok(!('services' in parseProcesses(processesReply)));
});

test('dmesg: severity, time since boot, lines of one message', () => {
	const now = 1_800_000_000_000;
	const e = parseDmesg(p.dmesg, 400, now);
	assert.equal(e.length, 6);
	assert.deepEqual([e[0].severity, e[0].boot, e[0].time, e[0].facility], ['notice', 0, now - 400_000, 'kern']);
	assert.equal(e[2].severity, 'warn');
	assert.equal(e[4].message, 'ath10k_pci 0000:00:00.0: kconfig debug 0 debugfs 1 tracing 0 dfs 1 testmode 0\ncontinued line');
	assert.deepEqual([e[5].severity, e[5].time], ['err', now - 100_000]);
	assert.deepEqual(parseDmesg('<6>no stamp\n', 10, now)[0], { id: 0, time: now, severity: 'info', facility: 'kern', priority: 6, message: 'no stamp' });
	assert.deepEqual(parseDmesg('', 10, now), []);
	// messages from userspace (printk to /dev/kmsg) keep their facility
	assert.deepEqual(parseDmesg('<30>[1.0] procd: - init -\n', 10, now).map(e => [e.facility, e.severity]), [['daemon', 'info']]);
});

