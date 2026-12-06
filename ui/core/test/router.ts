// Fakes for the tests: a /ubus endpoint and rpcd's uci object (both in
// core/src/demo/fake.ts, which the demo uses too), a router that answers
// from recorded replies (a real router, trimmed).
import { endpoint, notFound } from '../src/demo/fake.ts';

export { denied, endpoint, type FakeCall, notFound, ntpSection, type Section, systemSection, uciRouter } from '../src/demo/fake.ts';

export const board = {
	kernel: '6.12.0', hostname: 'router', system: 'Qualcomm Atheros QCA956X ver 1 rev 0',
	model: 'TP-Link Archer A7 v5',
	release: { description: 'OpenWrt 25.12.5 r33051-f5dae5ece4', target: 'ath79/generic' },
};
export const info = {
	localtime: 1791239158, uptime: 724636, load: [137625, 92406, 77987],
	memory: { total: 122683392, free: 47185920, shared: 0, buffered: 0, available: 60000000, cached: 20000000 },
	root: { total: 6144, free: 4096, used: 2048, avail: 4096 },
};
export const dump = {
	interface: [
		{ interface: 'loopback', up: true, proto: 'static', l3_device: 'lo' },
		{
			interface: 'wan', up: true, uptime: 100, proto: 'dhcp', l3_device: 'eth0.2',
			'ipv4-address': [{ address: '203.0.113.7', mask: 24 }],
		},
		{
			interface: 'lan', up: true, uptime: 200, proto: 'static', l3_device: 'br-lan',
			'ipv4-address': [{ address: '192.0.2.1', mask: 24 }],
			'ipv6-prefix-assignment': [{ address: 'fd00::', mask: 60, 'local-address': { address: 'fd00::1', mask: 60 } }],
		},
		{ interface: 'wg0', up: false, proto: 'wireguard', device: 'wg0' },
	],
};
export const devices = { 'br-lan': { statistics: { rx_bytes: 1000, tx_bytes: 2000 } } };
export const iwinfoDevices = { devices: ['phy1-ap0', 'phy0-ap0'] };
export const iwinfoInfo: Record<string, unknown> = {
	'phy0-ap0': { phy: 'phy0', ssid: 'home', mode: 'Master', channel: 36, frequency: 5180, bitrate: 866700, txpower: 20 },
	'phy1-ap0': { phy: 'phy1', ssid: 'home', mode: 'Master', channel: 6, frequency: 2437, bitrate: 144400, txpower: 18 },
};

// answers like a router; a reply is an object or a function of the params
export function router(overrides: Record<string, unknown> = {}) {
	const replies: Record<string, unknown> = {
		'system.board': { result: [0, board] },
		'system.info': { result: [0, info] },
		'network.interface.dump': { result: [0, dump] },
		'network.device.status': (p: any) => p.name
			? (p.name in devices ? { result: [0, (devices as any)[p.name]] } : { result: [4] })
			: { result: [0, devices] },
		'iwinfo.devices': { result: [0, iwinfoDevices] },
		'file.read': { result: [0, { data: '1791240000 AA:BB:CC:00:00:01 192.0.2.50 laptop 01:aa\n0 aa:bb:cc:00:00:02 192.0.2.51 * *\n' }] },
		'dhcp.ipv4leases': notFound,
		'iwinfo.info': (p: any) => ({ result: [0, iwinfoInfo[p.device]] }),
		'iwinfo.assoclist': { result: [0, { results: [{ mac: 'x' }, { mac: 'y' }] }] },
		...overrides,
	};
	return endpoint(({ object, method, params }) => {
		const reply = replies[`${object}.${method}`];
		return typeof reply === 'function' ? reply(params) : reply as object | undefined;
	});
}


// A router that answers from recorded replies (core/src/demo/recorded.json): each
// call takes the next reply recorded for the same object, method and
// params, each reply once. A call with no reply left answers "Object not
// found" and is listed in `unrecorded`; unused() lists the replies no call
// took (by key, how many), so a test can check the calls match the
// recording exactly.
export interface RecordedCall {
	object: string;
	method: string;
	params: unknown;
	reply: object;
}

export function replay(recorded: RecordedCall[]) {
	const key = (object: string, method: string, params: unknown) => `${object}.${method} ${JSON.stringify(params ?? {})}`;
	const queues = new Map<string, object[]>();
	for (const c of recorded) {
		const k = key(c.object, c.method, c.params);
		queues.set(k, [...queues.get(k) ?? [], c.reply]);
	}
	const unrecorded: string[] = [];
	const s = endpoint(({ object, method, params }) => {
		const k = key(object, method, params);
		const reply = queues.get(k)?.shift();
		if (!reply) unrecorded.push(k);
		return reply;
	});
	const unused = () => Object.fromEntries([...queues].filter(([, q]) => q.length).map(([k, q]) => [k, q.length]));
	return Object.assign(s, { unrecorded, unused });
}
