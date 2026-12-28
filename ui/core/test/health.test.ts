// The health checks around an apply (health.ts): what passes, what fails
// for certain, and what's uncertain or left out (no access, no package,
// too slow, busy, an interface waiting for its link, DNS while the uplink
// comes back), against the router's replies; and what a change switches
// off on purpose, left out before applying.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HEALTH_DNS_NAME, healthOff, sampleHealth, Ubus, type UciChanges } from '../src/index.ts';
import { denied, endpoint, type FakeCall } from './router.ts';

// busybox nslookup's output (25.12), against dnsmasq 2.93
const answer = (name = HEALTH_DNS_NAME) => `Server:\t\t127.0.0.1\nAddress:\t127.0.0.1:53\n\nNon-authoritative answer:\nName:\t${name}\nAddress: 64.226.122.113\n\n`;
const cant = (rcode: string) => `Server:\t\t127.0.0.1\nAddress:\t127.0.0.1:53\n\n** server can't find ${HEALTH_DNS_NAME}: ${rcode}\n\n** server can't find ${HEALTH_DNS_NAME}: ${rcode}\n\n`;
const connRefused = 'nslookup: write to \'127.0.0.1\': Connection refused\n;; connection timed out; no servers could be reached\n\n';
// an A answer, the AAAA query failing: exit 1, and the name resolves
const aOnly = `${answer()}** server can't find ${HEALTH_DNS_NAME}: SERVFAIL\n\n`;

const rcList = {
	dnsmasq: { start: 19, enabled: true, running: true },
	odhcpd: { start: 35, stop: 85, enabled: true, running: false },
	log: { start: 12, stop: 89, enabled: true, running: true },
	cron: { start: 50, enabled: true, running: true }, // not one of the core services
	boot: { start: 10, stop: 90, enabled: true }, // not procd's
};

const wan = { interface: 'wan', up: true, pending: false, available: true, proto: 'dhcp', device: 'eth1', route: [{ target: '0.0.0.0', mask: 0, nexthop: '203.0.113.1' }] };
const lan = { interface: 'lan', up: true, pending: false, available: true, proto: 'static', device: 'br-lan', route: [] };
const wan6 = { interface: 'wan6', up: true, pending: false, available: true, proto: 'dhcpv6', device: 'eth1', route: [{ target: '::', mask: 0, nexthop: 'fe80::1' }] };
const loopback = { interface: 'loopback', up: true, available: true, device: 'lo', route: [] };
const devices = { eth1: { present: true, carrier: true }, 'br-lan': { present: true, carrier: true }, 'phy0-sta0': { present: true, carrier: false } };

// a router answering the checks' calls (reply: a call's reply instead,
// undefined for the usual one); hang: calls that never get an answer
// (until the request's time runs out)
function probe(reply: (c: FakeCall) => object | undefined = () => undefined, hang: (c: FakeCall) => boolean = () => false) {
	const replies: Record<string, object> = {
		'network.interface.dump': { result: [0, { interface: [loopback, lan, wan, wan6] }] },
		'network.device.status': { result: [0, devices] },
		'rc.list': { result: [0, rcList] },
		'sewr-diag.run': { result: [0, { code: 0, stdout: answer(), stderr: '', truncated: false }] },
	};
	const e = endpoint(c => reply(c) ?? replies[`${c.object}.${c.method}`]);
	const fetch = (url: string, init: RequestInit) => {
		const calls = JSON.parse(init.body as string).map((r: any): FakeCall => ({ sid: r.params[0], object: r.params[1], method: r.params[2], params: r.params[3] }));
		if (!calls.some(hang)) return e.fetch(url, init);
		return new Promise<Response>((_, reject) => {
			// a real request's socket keeps Node running until the abort;
			// AbortSignal.timeout's own timer doesn't (Node 22 ends the tests)
			const socket = setTimeout(() => {}, 60_000);
			init.signal?.addEventListener('abort', () => {
				clearTimeout(socket);
				reject(init.signal!.reason);
			});
		});
	};
	const ubus = new Ubus({ url: '/ubus', fetch });
	const watched: boolean[] = [];
	ubus.watch(ok => watched.push(ok));
	return { e, ubus, watched };
}

const before = { changes: {} };
const dump = (...interfaces: object[]) => (c: FakeCall) => (c.method === 'dump' ? { result: [0, { interface: interfaces }] } : undefined);
const nslookup = (code: number, stdout: string) => (c: FakeCall) => (c.method === 'run' ? { result: [0, { code, stdout, stderr: '' }] } : undefined);

test('the checks that pass: interfaces up with an IPv4 default route, DNS, the core services procd runs', async () => {
	const { e, ubus } = probe();
	const s = await sampleHealth(ubus, before);
	assert.deepEqual(s, {
		checks: {
			// lan has no default route; wan6's is IPv6
			'route:lan': false, 'route:wan': true, 'route:wan6': false,
			dns: true,
			// cron isn't a core service
			'service:dnsmasq': true, 'service:odhcpd': false, 'service:log': true,
		},
	});
	// the reads, rc list and nslookup apart, of downloads.openwrt.org
	assert.deepEqual(e.requests.map(r => r.join()).sort(), ['network.interface.dump,network.device.status', 'rc.list', 'sewr-diag.run']);
	assert.equal(HEALTH_DNS_NAME, 'downloads.openwrt.org');
	assert.deepEqual(e.bodies.flat().find((b: any) => b.params[1] === 'sewr-diag').params[3], { tool: 'nslookup', target: HEALTH_DNS_NAME });
});

test('an interface down counts as failed only with its device there and linked, netifd not bringing it up', async () => {
	const cases: [object, boolean | undefined][] = [
		[{ ...wan, up: false, route: [] }, false],                    // available, eth1 has its link: down for certain
		[{ ...wan, up: true, route: [] }, false],                     // up without its default route
		[{ ...wan, up: false, pending: true, route: [] }, undefined], // coming up
		[{ ...wan, up: false, available: false, route: [] }, undefined], // its device isn't there
		[{ ...wan, up: false, device: 'phy0-sta0', route: [] }, undefined], // a STA waiting for its link
		[{ ...wan, up: false, device: 'pppoe-x', route: [] }, undefined], // a device the router doesn't list
		[{ ...wan, up: false, device: undefined, route: [] }, undefined],
	];
	for (const [i, want] of cases) {
		const { ubus } = probe(dump(i));
		assert.equal((await sampleHealth(ubus, before)).checks['route:wan'], want, JSON.stringify(i));
	}
	// the devices unknown: up:false is uncertain
	const { ubus } = probe(c => (c.method === 'status' ? denied : dump({ ...wan, up: false, route: [] })(c)));
	assert.equal((await sampleHealth(ubus, before)).checks['route:wan'], undefined);
});

test('DNS: an address passes (whatever the other query); only NXDOMAIN fails, and only with every route that passed before up', async () => {
	const dns = async (code: number, out: string, ask: object = { before: ['route:wan', 'dns'] }, i: object = wan) => {
		const { ubus } = probe(c => nslookup(code, out)(c) ?? dump(i)(c));
		return (await sampleHealth(ubus, ask as never)).checks.dns;
	};
	assert.equal(await dns(0, answer()), true);
	assert.equal(await dns(1, aOnly), true);
	assert.equal(await dns(1, cant('NXDOMAIN')), false);
	// dnsmasq restarting, or without an upstream while the uplink comes back
	for (const out of [cant('REFUSED'), cant('SERVFAIL'), connRefused, '', `${cant('NXDOMAIN')}${cant('REFUSED')}`])
		assert.equal(await dns(1, out), undefined, out);
	// a route that passed before isn't back yet: uncertain
	assert.equal(await dns(1, cant('NXDOMAIN'), undefined, { ...wan, up: false, pending: true, route: [] }), undefined);
	// before applying (nothing to wait for) NXDOMAIN fails
	assert.equal(await dns(1, cant('NXDOMAIN'), before, { ...wan, up: false, pending: true, route: [] }), false);
});

test('DNS left out: refused (busy), not on the router, no access, an answer of no use', async () => {
	for (const run of [{ result: [0, { refused: 'busy', what: 'session' }] }, { result: [8] }, { result: [7] }, { result: [0, { code: 0 }] }, { result: [0, null] }, denied]) {
		const { ubus } = probe(c => (c.method === 'run' ? run : undefined));
		assert.equal((await sampleHealth(ubus, before)).checks.dns, undefined, JSON.stringify(run));
	}
});

test('rc list on its own: slow, its services are left out, the rest stands; nothing tells the shell the router is gone', async () => {
	const { ubus, watched } = probe(undefined, c => c.object === 'rc');
	const s = await sampleHealth(ubus, before, { checkMs: 50, servicesMs: 50 });
	assert.equal(s.unreachable, undefined);
	assert.equal(s.checks['route:wan'], true);
	assert.equal(s.checks.dns, true);
	assert.equal(s.checks['service:dnsmasq'], undefined);
	assert.ok(!watched.includes(false));
});

test('left out: what the ACL doesn\'t grant (network.interface, rc), or the router hasn\'t', async () => {
	for (const reply of [denied, { result: [4] }, { result: [0, { interface: 'x' }] }]) {
		const { ubus } = probe(c => (c.object !== 'sewr-diag' && c.object !== 'network.device' ? reply : undefined));
		assert.deepEqual(await sampleHealth(ubus, before), { checks: { dns: true } }, JSON.stringify(reply));
	}
});

test('the reads get no answer: unreachable, nothing checked; a session that\'s gone: nothing failed', async () => {
	const slow = probe(undefined, c => c.object === 'network.interface');
	assert.deepEqual(await sampleHealth(slow.ubus, before, { checkMs: 50, servicesMs: 50 }), { checks: {}, unreachable: true });
	const down = probe();
	down.e.down = true;
	assert.deepEqual(await sampleHealth(down.ubus, before), { checks: {}, unreachable: true });
	const gone = probe();
	gone.e.expired = true;
	assert.deepEqual(await sampleHealth(gone.ubus, before), { checks: {} });
});

// --- what a change switches off on purpose

const sec = (type: string, name: string, o: Record<string, unknown> = {}) => ({ '.type': type, '.name': name, '.anonymous': /^cfg/.test(name), ...o });
const network = {
	wan: sec('interface', 'wan', { proto: 'dhcp', device: 'eth1' }),
	wwan: sec('interface', 'wwan', { proto: 'dhcp' }),
	wg0: sec('interface', 'wg0', { proto: 'wireguard' }),
	lan: sec('interface', 'lan', { proto: 'static', ipaddr: '192.168.1.1/24', gateway: '192.168.1.254' }),
	cfg0a: sec('route', 'cfg0a', { interface: 'wan', target: '10.0.0.0/8', gateway: '203.0.113.9' }),
	cfg0d: sec('route', 'cfg0d', { interface: 'wan', target: '0.0.0.0/0', gateway: '203.0.113.1' }),
	cfg0e: sec('route', 'cfg0e', { interface: 'wwan', target: '0.0.0.0', netmask: '0.0.0.0', gateway: '192.0.2.1' }),
	cfg0f: sec('route', 'cfg0f', { interface: 'lan', target: '0.0.0.0', gateway: '192.168.1.254' }), // a /32
	cfg0b: sec('wireguard_wg0', 'cfg0b', { public_key: 'k', route_allowed_ips: '1', allowed_ips: ['0.0.0.0/0'] }),
	cfg0g: sec('wireguard_wg0', 'cfg0g', { public_key: 'l', route_allowed_ips: '1', allowed_ips: ['10.9.0.0/24'] }),
};
const wireless = {
	radio0: sec('wifi-device', 'radio0'),
	radio1: sec('wifi-device', 'radio1'),
	sta: sec('wifi-iface', 'sta', { device: 'radio0', mode: 'sta', network: 'wwan' }),
	ap: sec('wifi-iface', 'ap', { device: 'radio1', mode: 'ap', network: 'lan' }),
};
const dropbear = { main: sec('dropbear', 'main', { enable: '1', Port: '22' }), cfg01: sec('dropbear', 'cfg01', { enable: '1', Port: '2222' }) };
const system = { cfg01e48a: sec('system', 'cfg01e48a', { hostname: 'OpenWrt' }), ntp: sec('timeserver', 'ntp', { enabled: '1', enable_server: '0', server: ['0.openwrt.pool.ntp.org'] }) };
const dhcp = {
	cfg01411c: sec('dnsmasq', 'cfg01411c', { domainneeded: '1' }),
	lan: sec('dhcp', 'lan', { interface: 'lan', start: '100' }),
	odhcpd: sec('odhcpd', 'odhcpd', { maindhcp: '0' }),
	cfg02: sec('host', 'cfg02', { name: 'printer' }),
};
const configs = { staged: { network, wireless, dropbear, system, dhcp }, committed: { network, wireless, dropbear, system, dhcp } };
const ALL = ['route:wan', 'route:wwan', 'route:wg0', 'route:lan', 'dns', 'service:sysntpd', 'service:dropbear', 'service:dnsmasq', 'service:odhcpd', 'service:uhttpd', 'service:log'];
const off = (changes: UciChanges, c: Parameters<typeof healthOff>[1] = configs) => ALL.filter(healthOff(changes, c));
// configs with some sections as staged (undefined: removed)
const staged = (config: string, sections: Record<string, object | undefined>) => {
	const all = { ...(configs.staged as Record<string, Record<string, object>>)[config], ...sections };
	return { ...configs, staged: { ...configs.staged, [config]: Object.fromEntries(Object.entries(all).filter(([, v]) => v)) } } as never;
};

test('switched off on purpose: NTP, an SSH server, a web server instance', () => {
	assert.deepEqual(off({ system: [['set', 'ntp', 'enabled', '0']] }, staged('system', { ntp: { ...system.ntp, enabled: '0' } })), ['service:sysntpd']);
	// no server left, not serving time either: ntpd doesn't run
	assert.deepEqual(off({ system: [['remove', 'ntp', 'server']] }, staged('system', { ntp: { ...system.ntp, server: undefined } })), ['service:sysntpd']);
	assert.deepEqual(off({ system: [['remove', 'ntp', 'server']] }, staged('system', { ntp: { ...system.ntp, server: undefined, enable_server: '1' } })), []);
	// one SSH server of two off: dropbear runs on; both off or gone: it stops
	assert.deepEqual(off({ dropbear: [['set', 'cfg01', 'enable', '0']] }, staged('dropbear', { cfg01: { ...dropbear.cfg01, enable: '0' } })), []);
	assert.deepEqual(off({ dropbear: [['set', 'cfg01', 'enable', '0'], ['remove', 'main']] }, staged('dropbear', { cfg01: { ...dropbear.cfg01, enable: '0' }, main: undefined })), ['service:dropbear']);
	// configs not read: what the change says
	assert.deepEqual(off({ dropbear: [['set', 'cfg01', 'enable', '0']] }, {}), ['service:dropbear']);
	assert.deepEqual(off({ uhttpd: [['set', 'main', 'enabled', '0']] }, {}), ['service:uhttpd']);
	// each server reads its own switch only: dropbear enable, uhttpd enabled, dnsmasq disabled
	assert.deepEqual(off({ uhttpd: [['set', 'main', 'disabled', '1']] }, {}), []);
	assert.deepEqual(off({ dropbear: [['set', 'main', 'enabled', '0'], ['set', 'cfg01', 'disabled', '1']] }, {}), []);
	assert.deepEqual(off({ dropbear: [['set', 'main', 'disabled', '1']] }, staged('dropbear', { main: { ...dropbear.main, disabled: '1' }, cfg01: undefined })), []);
	// on again, or anything else in the config: a typo there is what the checks are for
	assert.deepEqual(off({ system: [['set', 'ntp', 'enabled', '1'], ['set', 'cfg01e48a', 'hostname', 'x']] }), []);
	assert.deepEqual(off({ dropbear: [['set', 'main', 'Port', '0']] }), []);
	// DHCP's own settings, a host removed: checked
	assert.deepEqual(off({ dhcp: [['set', 'odhcpd', 'disabled', '1'], ['set', 'lan', 'start', 'abc'], ['remove', 'cfg02']] }, staged('dhcp', { cfg02: undefined })), []);
	// every dnsmasq instance off: dnsmasq stops; one of two: it runs on
	assert.deepEqual(off({ dhcp: [['set', 'cfg01411c', 'disabled', '1']] }, staged('dhcp', { cfg01411c: { ...dhcp.cfg01411c, disabled: '1' } })), ['service:dnsmasq']);
	assert.deepEqual(off({ dhcp: [['set', 'cfg01411c', 'disabled', '1']] },
		staged('dhcp', { cfg01411c: { ...dhcp.cfg01411c, disabled: '1' }, cfg09: sec('dnsmasq', 'cfg09', {}) })), []);
	// dnsmasq reads disabled only: enabled 0 leaves it running
	assert.deepEqual(off({ dhcp: [['set', 'cfg01411c', 'enabled', '0']] }, staged('dhcp', { cfg01411c: { ...dhcp.cfg01411c, enabled: '0' } })), []);
});

test('switched off on purpose: an interface\'s default route, the interface, its gateway (staying static)', () => {
	for (const [option, value] of [['defaultroute', '0'], ['disabled', '1'], ['auto', '0'], ['proto', 'none']])
		assert.deepEqual(off({ network: [['set', 'wan', option, value]] }), ['route:wan'], option);
	assert.deepEqual(off({ network: [['remove', 'lan', 'gateway']] }, staged('network', { lan: { ...network.lan, gateway: undefined } })), ['route:lan']);
	// the gateway goes with a switch to DHCP or PPPoE: checked
	assert.deepEqual(off({ network: [['set', 'lan', 'proto', 'dhcp'], ['remove', 'lan', 'gateway']] }, staged('network', { lan: { ...network.lan, proto: 'dhcp', gateway: undefined } })), []);
	assert.deepEqual(off({ network: [['remove', 'wan']] }), ['route:wan']);
	// the staged config unread: whether it stays static can't be told
	assert.deepEqual(off({ network: [['remove', 'lan', 'gateway']] }, { committed: configs.committed }), ['route:lan']);
	// a new address, a typo in the gateway: checked
	assert.deepEqual(off({ network: [['set', 'wan', 'proto', 'static'], ['set', 'wan', 'gateway', '203.0.113.300']] }), []);
});

test('switched off on purpose: a static default route\'s interface, a full-tunnel WireGuard peer, a STA or its radio', () => {
	// a default route (0.0.0.0/0, or 0.0.0.0 with netmask 0.0.0.0) changed, removed or added
	assert.deepEqual(off({ network: [['set', 'cfg0d', 'gateway', '203.0.113.10']] }), ['route:wan']);
	assert.deepEqual(off({ network: [['set', 'cfg0e', 'gateway', '192.0.2.2']] }), ['route:wwan']);
	assert.deepEqual(off({ network: [['remove', 'cfg0d']] }, staged('network', { cfg0d: undefined })), ['route:wan']);
	assert.deepEqual(off({ network: [['add', 'cfg0c', 'route'], ['set', 'cfg0c', 'interface', 'wwan'], ['set', 'cfg0c', 'target', '0.0.0.0/0']] },
		staged('network', { cfg0c: sec('route', 'cfg0c', { interface: 'wwan', target: '0.0.0.0/0' }) })), ['route:wwan']);
	// another route (a bare 0.0.0.0 is a /32): checked
	assert.deepEqual(off({ network: [['set', 'cfg0a', 'gateway', '203.0.113.10']] }), []);
	assert.deepEqual(off({ network: [['set', 'cfg0f', 'gateway', '192.168.1.253']] }), []);
	// WireGuard: a peer off, not routing its allowed IPs, or a full tunnel's allowed IPs changed
	assert.deepEqual(off({ network: [['set', 'cfg0b', 'disabled', '1']] }), ['route:wg0']);
	assert.deepEqual(off({ network: [['set', 'cfg0b', 'route_allowed_ips', '0']] }), ['route:wg0']);
	assert.deepEqual(off({ network: [['list-del', 'cfg0b', 'allowed_ips', '0.0.0.0/0'], ['list-add', 'cfg0b', 'allowed_ips', '10.0.0.0/8']] }), ['route:wg0']);
	assert.deepEqual(off({ network: [['list-add', 'cfg0g', 'allowed_ips', '10.9.1.0/24']] }), []);
	assert.deepEqual(off({ network: [['set', 'cfg0b', 'description', 'x']] }), []);
	// a STA off, removed, made an access point or moved to another network; its radio off
	assert.deepEqual(off({ wireless: [['set', 'sta', 'disabled', '1']] }), ['route:wwan']);
	assert.deepEqual(off({ wireless: [['set', 'radio0', 'disabled', '1']] }), ['route:wwan']);
	assert.deepEqual(off({ wireless: [['remove', 'sta']] }), ['route:wwan']);
	assert.deepEqual(off({ wireless: [['set', 'sta', 'mode', 'ap']] }, staged('wireless', { sta: { ...wireless.sta, mode: 'ap' } })), ['route:wwan']);
	assert.deepEqual(off({ wireless: [['set', 'sta', 'network', 'lan']] }, staged('wireless', { sta: { ...wireless.sta, network: 'lan' } })), ['route:wwan', 'route:lan']);
	assert.deepEqual(off({ wireless: [['set', 'sta', 'ssid', 'x']] }), []);
	// an access point or its radio: no route of this router's
	assert.deepEqual(off({ wireless: [['set', 'radio1', 'disabled', '1'], ['set', 'ap', 'disabled', '1']] }), []);
});

test('a network or Wi-Fi change to a section whose type isn\'t known: every route left out', () => {
	const routes = ['route:wan', 'route:wwan', 'route:wg0', 'route:lan'];
	assert.deepEqual(off({ network: [['set', 'cfg0z', 'gateway', '1.2.3.4']] }), routes);
	assert.deepEqual(off({ wireless: [['set', 'sta', 'disabled', '1']] }, {}), routes);
	// a section removed, the committed config unread
	assert.deepEqual(off({ network: [['remove', 'cfg0f1234']] }, { staged: { network: {} }, committed: {} }), routes);
	// an interface's own option needs no config: named for it
	assert.deepEqual(off({ network: [['set', 'wan', 'defaultroute', '0']] }, {}), ['route:wan']);
});

test('before applying, the sample leaves out what the changes switch off, reading the configs they touch', async () => {
	const a = probe(c => (c.object === 'uci' ? { result: [0, { values: c.params.config === 'system' ? { ...system, ntp: { ...system.ntp, enabled: '0' } } : {} }] }
		: c.object === 'sewr' ? { result: [0, { configs: { system } }] } : undefined));
	const s = await sampleHealth(a.ubus, { changes: { system: [['set', 'ntp', 'enabled', '0']], dhcp: [['set', 'lan', 'start', '50']] } });
	assert.deepEqual(Object.keys(s.checks).filter(id => id.startsWith('service:')), ['service:dnsmasq', 'service:log', 'service:odhcpd']);
	assert.deepEqual(a.e.requests.find(r => r.includes('uci.get')), ['network.interface.dump', 'network.device.status', 'uci.get', 'uci.get', 'sewr.committed']);
	const h = probe();
	await sampleHealth(h.ubus, { changes: { firewall: [['set', 'cfg01', 'input', 'DROP']] } });
	assert.ok(!h.e.calls.includes('uci.get'), 'nothing to read for the firewall');
	const b = probe(c => (c.object === 'uci' ? { result: [0, { values: c.params.config === 'network' ? network : wireless }] }
		: c.object === 'sewr' ? { result: [0, { configs: { network, wireless } }] } : undefined));
	const t = await sampleHealth(b.ubus, { changes: { network: [['set', 'cfg0d', 'gateway', '203.0.113.10']] } });
	assert.equal(t.checks['route:wan'], undefined);
	assert.equal(t.checks['route:lan'], false);
	assert.deepEqual(b.e.requests.find(r => r.includes('uci.get')), ['network.interface.dump', 'network.device.status', 'uci.get', 'sewr.committed']);
});
