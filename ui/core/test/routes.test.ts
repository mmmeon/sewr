import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadNetworkSite, networkApplyNote } from '../src/apply-notes.ts';
import { WEB_CLIENT } from '../src/views/common.ts';
import { isDefaultRoute, routeTarget } from '../src/ip.ts';
import { Changes } from '../src/changes.ts';
import { FormState } from '../src/form-state.ts';
import { loadInterfacesContext } from '../src/interfaces.ts';
import {
	loadLiveRoutes, loadRoutesContext, loadRouteTables, parseLiveRoutes, parseRtTables, ROUTE_EDITED, routeLock, routeSettings, routeValidators as v, RULE_EDITED, ruleLock,
} from '../src/routes.ts';
import { allFields } from '../src/form.ts';
import { tableId } from '../src/route-table.ts';
import { ROUTING_ALLOWED } from '../src/uci-forms.ts';
import { Uci } from '../src/client.ts';
import { type Section, uciRouter } from './router.ts';
import { bad, ok } from './validate.ts';

// /etc/config/network with static routes as LuCI writes them (dev
// container): one with a netmask (older configs), a default route over a
// second uplink, one in another table, an IPv6 route, one with a source
const network: Section[] = [
	{ '.anonymous': false, '.type': 'interface', '.name': 'loopback', device: 'lo', proto: 'static', ipaddr: ['127.0.0.1/8'] },
	{ '.anonymous': false, '.type': 'interface', '.name': 'lan', device: 'br-lan', proto: 'static', ipaddr: ['192.168.1.1/24'] },
	{ '.anonymous': false, '.type': 'interface', '.name': 'wan', device: 'eth1', proto: 'dhcp' },
	{ '.anonymous': false, '.type': 'interface', '.name': 'lab', device: 'eth2', proto: 'static', ipaddr: '10.20.0.1', netmask: '255.255.0.0' },
	{ '.anonymous': true, '.type': 'route', '.name': 'cfg0bc0d2', interface: 'lan', target: '10.99.0.0/16', gateway: '192.168.1.2' },
	{ '.anonymous': true, '.type': 'route', '.name': 'cfg0cc0d2', interface: 'lab', target: '172.16.0.0', netmask: '255.240.0.0', gateway: '10.20.0.254', metric: '5' },
	{ '.anonymous': true, '.type': 'route', '.name': 'cfg0dc0d2', interface: 'lab', target: '0.0.0.0/0', gateway: '10.20.0.254', metric: '100', disabled: '1' },
	{ '.anonymous': true, '.type': 'route', '.name': 'cfg0ec0d2', interface: 'wan', target: '198.51.100.0/24', table: 'vpn' },
	{ '.anonymous': true, '.type': 'route', '.name': 'cfg0fc0d2', interface: 'lan', target: '10.50.0.0/16', gateway: '192.168.1.3', source: '192.168.1.1' },
	{ '.anonymous': true, '.type': 'route6', '.name': 'cfg10c0d2', interface: 'lan', target: 'fd99::/64', gateway: 'fd00:db8:c::2' },
	// IP rules as LuCI writes them: traffic from lab looks up vpn, a mark
	// jumps on, one LuCI's list hasn't an option of
	{ '.anonymous': true, '.type': 'rule', '.name': 'cfg11c0d2', in: 'lab', src: '10.20.0.0/16', lookup: 'vpn', priority: '100' },
	{ '.anonymous': true, '.type': 'rule', '.name': 'cfg12c0d2', mark: '0x1/0xf', goto: '200', priority: '150', invert: '1' },
	{ '.anonymous': true, '.type': 'rule', '.name': 'cfg13c0d2', action: 'blackhole', dest: '198.51.100.0/24', l3mdev: '1' },
	{ '.anonymous': true, '.type': 'rule6', '.name': 'cfg14c0d2', src: 'fd99::/64', lookup: '100' },
];
// sewr-monitor tables: the dev container's /etc/iproute2/rt_tables (as
// read there) with a table of its own added
const rtTables = '#\n# reserved values\n#\n128\tprelocal\n255\tlocal\n254\tmain\n253\tdefault\n0\tunspec\n#\n# local\n#\n#1\tinr.ruhep\n100\tvpn\n';
// network.interface dump with routes (dev container: netifd with the
// static routes above up, and a DHCP default route on wan)
const dump = {
	interface: [
		{
			interface: 'lan', up: true, l3_device: 'br-lan', device: 'br-lan', proto: 'static', 'ipv4-address': [{ address: '192.168.1.1', mask: 24 }],
			route: [{ target: 'fd99::', mask: 64, nexthop: 'fd00:db8:c::2', source: '::/0' }, { target: '10.99.0.0', mask: 16, nexthop: '192.168.1.2', source: '0.0.0.0/0' }],
		},
		{ interface: 'wan', up: true, l3_device: 'eth1', proto: 'dhcp', route: [{ target: '0.0.0.0', mask: 0, nexthop: '203.0.113.1', metric: 0, valid: 3600, source: '203.0.113.7/32' }] },
		{ interface: 'loopback', up: true, l3_device: 'lo', proto: 'static', route: [] },
		{ interface: 'lab', up: false, proto: 'static' },
	],
};

const ROUTES = 0, ROUTES6 = 1, RULES = 2, RULES6 = 3;

async function loaded(net = network) {
	const r = uciRouter(Date.now, { network: net });
	r.override = c => (c.object === 'network.interface' && c.method === 'dump' ? { result: [0, dump] }
		: c.object === 'sewr-monitor' && c.method === 'tables' ? { result: [0, { text: rtTables, truncated: false }] } : undefined);
	const uci = new Uci(r.ubus);
	const form = new FormState(uci, routeSettings, { changes: new Changes(uci) });
	await form.load();
	return { r, uci, form };
}
const rows = (form: FormState<any>, i = ROUTES) => form.state.sections[i].rows;
const fields = (form: FormState<any>, row: number, i = ROUTES) => rows(form, i)[row].fields.map(f => f.option);
const rowOf = (form: FormState<any>, name: string, i = ROUTES) => rows(form, i).findIndex(r => r.name === name);

test('validators: route targets', () => {
	ok(v.target4, '10.0.0.0/8', '0.0.0.0/0', '192.168.5.7', '10.1.2.3/8');
	bad(v.target4, '10.0.0.0/33', 'fd00::/64', '10.0.0/8', '10.0.0.0/08', 'net', '');
	ok(v.target6, 'fd00:1::/64', '::/0', '2001:db8::1', '::');
	bad(v.target6, '10.0.0.0/8', 'fd00::/129', 'fe80::1%eth0', 'fd00::/64/1');
});

test('targets as one network: prefix or netmask, IPv4 host bits dropped, default routes', () => {
	assert.deepEqual(routeTarget({ target: '172.16.0.0', netmask: '255.240.0.0' }, false), ['172.16.0.0', 12]);
	assert.deepEqual(routeTarget({ target: '10.1.2.3/8' }, false), ['10.0.0.0', 8]);
	assert.deepEqual(routeTarget({ target: '10.1.2.3' }, false), ['10.1.2.3', 32]);
	assert.deepEqual(routeTarget({ target: 'FD99::/64' }, true), ['fd99::', 64]);
	assert.deepEqual(routeTarget({ target: '2001:db8::1' }, true), ['2001:db8::1', 128]);
	assert.equal(routeTarget({ target: '10.0.0.0', netmask: '255.0.255.0' }, false), undefined);
	assert.equal(routeTarget({ target: 'fd00::/64' }, false), undefined);
	assert.ok(isDefaultRoute({ target: '0.0.0.0/0' }, false));
	assert.ok(isDefaultRoute({ target: '0.0.0.0', netmask: '0.0.0.0' }, false));
	assert.ok(isDefaultRoute({ target: '::/0' }, true));
	assert.ok(!isDefaultRoute({ target: '0.0.0.0' }, false)); // a host route to 0.0.0.0
});

test('locks: only an option LuCI\'s list hasn\'t', () => {
	assert.equal(routeLock({ interface: 'lan', target: '10.0.0.0/8', table: 'vpn', type: 'blackhole', source: '192.168.1.1', onlink: '1', mtu: '1400', metric: '1', disabled: '0', proto: 'static' }), undefined);
	const l = routeLock({ interface: 'lan', target: '10.0.0.0/8', table: 'vpn', valid: '60' })!;
	assert.equal(l.reason, 'This route also has the option valid, which sewr doesn\'t edit: change it in LuCI. Here it can be switched on or off.');
	assert.deepEqual(l.editable, ['disabled']);
	assert.equal(ruleLock({ priority: '10', action: 'blackhole', in: 'lan', src: '10.0.0.0/8', out: 'wan', dest: '10.1.0.0/16', lookup: 'vpn', goto: '20', mark: '0x1/0xf',
		tos: '4', uidrange: '1000-1005', suppress_prefixlength: '0', invert: '1', disabled: '0', ipproto: 'tcp', sport: '80', dport: '1-2' }), undefined);
	assert.match(ruleLock({ lookup: 'vpn', l3mdev: '1' })!.reason, /^This rule also has the option l3mdev/);
});

test('context: the interfaces, loopback too, with their static subnets and devices', async () => {
	const r = uciRouter(Date.now, { network });
	const ctx = await loadRoutesContext(new Uci(r.ubus));
	assert.deepEqual(ctx.interfaces, ['loopback', 'lan', 'wan', 'lab']);
	assert.deepEqual(ctx.statics.lab, { proto: 'static', ipaddr: ['10.20.0.1'], netmask: '255.255.0.0', device: 'eth2' });
	// no network config to read: no interfaces, nothing fails
	const none = uciRouter(Date.now, {});
	assert.deepEqual(await loadRoutesContext(new Uci(none.ubus)), { interfaces: [], statics: {} });
});

// What the checks before applying read of the page's sections (uci-forms'
// ROUTING_ALLOWED, apart from ALLOWED: the firewall has a rule of its own):
// every field, the options the page edits, nothing else
test('every field the Routes page offers is one the checks read (uci-forms\' ROUTING_ALLOWED), and only those', () => {
	for (const s of routeSettings.sections) {
		const type = (s as { type: string }).type;
		const edited = type.startsWith('route') ? ROUTE_EDITED : RULE_EDITED;
		assert.deepEqual(Object.keys(ROUTING_ALLOWED[type]).sort(), [...edited].sort(), type);
		for (const f of allFields(s)) assert.ok(f.option in ROUTING_ALLOWED[type], `${s.id}.${f.option}`);
	}
});

test('validators: a route\'s protocol as netifd resolves it', () => {
	ok(v.routeProto, '0', '4', '255', '0xff', 'static', 'babel', 'my_proto');
	bad(v.routeProto, '256', '0x100', '04', '-1', '4x', 'two words', '');
});

test('the page: IPv4 and IPv6 routes, titles and summaries, the netmask only without /prefix, unusual ones locked', async () => {
	const { form } = await loaded();
	assert.deepEqual(rows(form).map(r => r.title), ['10.99.0.0/16', '172.16.0.0/12', 'Default route (0.0.0.0/0)', '198.51.100.0/24', '10.50.0.0/16']);
	assert.deepEqual(rows(form).map(r => r.summary), [
		'via 192.168.1.2 · on lan', 'via 10.20.0.254 · on lab · metric 5', 'via 10.20.0.254 · on lab · metric 100 · off', 'via the link · on wan · table vpn',
		'via 192.168.1.3 · on lan · source 192.168.1.1',
	]);
	assert.deepEqual(rows(form, ROUTES6).map(r => [r.title, r.summary]), [['fd99::/64', 'via fd00:db8:c::2 · on lan']]);
	assert.deepEqual(fields(form, 0), ['interface', 'type', 'target', 'gateway', 'metric', 'mtu', 'table', 'source', 'proto', 'onlink', 'disabled']);
	assert.deepEqual(fields(form, 1), ['interface', 'type', 'target', 'netmask', 'gateway', 'metric', 'mtu', 'table', 'source', 'proto', 'onlink', 'disabled']);
	assert.deepEqual(fields(form, 0, ROUTES6), ['interface', 'type', 'target', 'gateway', 'metric', 'mtu', 'table', 'source', 'proto', 'onlink', 'disabled']);
	// the interfaces to choose from: the network config's, loopback too
	assert.deepEqual(rows(form)[0].fields[0].choices!.map(([c]) => c), ['loopback', 'lan', 'wan', 'lab']);
	// another table, a source: edited here now
	assert.equal(rows(form)[3].locked, undefined);
	assert.equal(rows(form)[4].locked, undefined);
	// the route types, unicast as unset; the tables suggested: the kernel's, rt_tables'
	assert.deepEqual(rows(form)[0].fields[1].choices!.map(([c]) => c), ['', 'local', 'broadcast', 'multicast', 'unreachable', 'prohibit', 'blackhole', 'anycast', 'throw']);
	assert.deepEqual(rows(form)[0].fields.find(f => f.option === 'table')!.suggestions, [['main', 'main (254)'], ['local', 'local (255)'], ['default', 'default (253)'], ['prelocal', 'prelocal (128)'], ['vpn', 'vpn (100)']]);
});

test('adding a route: staged as LuCI would, the netmask gone once the target has a prefix', async () => {
	const { r, form } = await loaded();
	const row = form.add(ROUTES);
	assert.deepEqual(fields(form, row), ['interface', 'type', 'target', 'netmask', 'gateway', 'metric', 'mtu', 'table', 'source', 'proto', 'onlink', 'disabled']);
	form.change(ROUTES, 'target', '10.77.0.0/16', row);
	assert.deepEqual(fields(form, row), ['interface', 'type', 'target', 'gateway', 'metric', 'mtu', 'table', 'source', 'proto', 'onlink', 'disabled']);
	form.change(ROUTES, 'gateway', '192.168.1.9', row);
	form.change(ROUTES, 'mtu', '1400', row);
	assert.equal(await form.save(), true);
	const add = r.staged.filter(([c]) => c === 'network');
	assert.deepEqual(add.map(([, op, , opt, val]) => [op, opt, val]), [
		['add', 'route', undefined], ['set', 'interface', 'lan'], ['set', 'target', '10.77.0.0/16'], ['set', 'gateway', '192.168.1.9'], ['set', 'mtu', '1400'],
	]);

	// the old netmask: removed when the target gets a prefix
	const { r: r2, form: f2 } = await loaded();
	const old = rowOf(f2, 'cfg0cc0d2');
	f2.change(ROUTES, 'target', '172.16.0.0/12', old);
	assert.equal(await f2.save(), true);
	assert.deepEqual(r2.staged.map(([, op, sec, opt, val]) => [op, sec, opt, val]),
		[['set', 'cfg0cc0d2', 'target', '172.16.0.0/12'], ['remove', 'cfg0cc0d2', 'netmask', undefined]]);
});

test('checks: a gateway on the link through another interface on the device, or a route without a gateway', async () => {
	const lab2: Section = { '.anonymous': false, '.type': 'interface', '.name': 'lab2', device: 'eth2', proto: 'static', ipaddr: ['10.30.0.1/24'] };
	const { form } = await loaded([...network.slice(0, 4), lab2, ...network.slice(4)]);
	const row = form.add(ROUTES);
	form.change(ROUTES, 'interface', 'lab', row);
	form.change(ROUTES, 'target', '172.20.0.0/16', row);
	form.change(ROUTES, 'gateway', '10.30.0.254', row);
	assert.equal(rows(form)[row].hints.gateway, undefined);
	form.change(ROUTES, 'gateway', '10.40.0.254', row);
	assert.match(rows(form)[row].hints.gateway, /^Not in a subnet on lab's device \(10\.20\.0\.0\/16 or 10\.30\.0\.0\/24\): the kernel adds no route through it unless it's on-link$/);
	// a route without a gateway on the device (lab2's) puts its target on the link
	const link = form.add(ROUTES);
	form.change(ROUTES, 'interface', 'lab2', link);
	form.change(ROUTES, 'target', '10.40.0.0/24', link);
	form.change(ROUTES, 'gateway', '10.40.0.253', row);
	assert.equal(rows(form)[row].hints.gateway, undefined);
	// ... not while it's off
	form.change(ROUTES, 'disabled', '1', link);
	form.change(ROUTES, 'gateway', '10.40.0.254', row);
	assert.match(rows(form)[row].hints.gateway ?? '', /^Not in a subnet on lab's device/);
	// another interface on the device whose addresses aren't known (DHCP): nothing said
	const { form: dhcp } = await loaded([...network.slice(0, 4), { ...lab2, proto: 'dhcp' }, ...network.slice(4)]);
	const r = dhcp.add(ROUTES);
	dhcp.change(ROUTES, 'interface', 'lab', r);
	dhcp.change(ROUTES, 'target', '172.20.0.0/16', r);
	dhcp.change(ROUTES, 'gateway', '10.40.0.254', r);
	assert.equal(rows(dhcp)[r].hints.gateway, undefined);
});

// the gateway hint of a new route on lab (eth2, 10.20.0.0/16), with more
// network sections loaded (interfaces, routes)
async function gatewayHint(more: Section[], gateway: string, iface = 'lab') {
	const { form } = await loaded([...network.slice(0, 4), ...more, ...network.slice(4)]);
	const row = form.add(ROUTES);
	form.change(ROUTES, 'interface', iface, row);
	form.change(ROUTES, 'target', '172.20.0.0/16', row);
	form.change(ROUTES, 'gateway', gateway, row);
	return rows(form)[row].hints.gateway;
}
const iface = (name: string, o: Record<string, string | string[]>): Section => ({ '.anonymous': false, '.type': 'interface', '.name': name, ...o });
const route = (name: string, o: Record<string, string>): Section => ({ '.anonymous': true, '.type': 'route', '.name': name, interface: 'lab', ...o });

test('checks: the gateway hint says nothing where what\'s on the link isn\'t read as netifd reads it', async () => {
	// routes without a gateway as netifd takes them: a netmask, another
	// table, unicast given, gateway 0.0.0.0
	for (const o of [{ target: '10.40.0.0', netmask: '255.255.255.0' }, { target: '10.40.0.0/24', table: '100' }, { target: '10.40.0.0/24', type: 'unicast' },
		{ target: '10.40.0.0/24', gateway: '0.0.0.0' }] as Record<string, string>[]) {
		assert.equal(await gatewayHint([route('cfg20c0d2', o)], '10.40.0.254'), undefined, JSON.stringify(o));
		assert.match(await gatewayHint([route('cfg20c0d2', o)], '10.41.0.254') ?? '', /^Not in a subnet on lab's device \(10\.20\.0\.0\/16 or 10\.40\.0\.0\/24\)/, JSON.stringify(o));
	}
	// a netmask as a prefix, a target with a length and a netmask (netifd's
	// netmask wins), a target netifd doesn't take: not said
	for (const o of [{ target: '10.40.0.0', netmask: '24' }, { target: '10.40.0.0/24', netmask: '255.0.0.0' }, { target: '10.40.0.0/33' }, { target: 'fd00::/64' }] as Record<string, string>[])
		assert.equal(await gatewayHint([route('cfg20c0d2', o)], '10.41.0.254'), undefined, JSON.stringify(o));
	// ... nor an interface on the device with an address or netmask that doesn't read so
	for (const o of [{ ipaddr: ['10.30.0.1/024'] }, { ipaddr: ['10.30.0.1/255.0.255.0'] }, { ipaddr: ['10.30.0.1', 'fd00::1/64'], netmask: '255.255.255.0' }, { ipaddr: '10.30.0.1', netmask: '08' }] as Record<string, string | string[]>[])
		assert.equal(await gatewayHint([iface('lab2', { device: 'eth2', proto: 'static', ...o })], '10.41.0.254'), undefined, JSON.stringify(o));
	// ... nor with an interface that may be on it (a legacy ifname, a type, no device)
	for (const o of [{ ifname: 'eth2' }, { type: 'bridge' }, {}] as Record<string, string>[])
		assert.equal(await gatewayHint([iface('lab2', { proto: 'static', ipaddr: ['10.30.0.1/24'], ...o })], '10.41.0.254'), undefined, JSON.stringify(o));
	// another on another device still says it
	assert.match(await gatewayHint([iface('lab2', { device: 'eth5', proto: 'static', ipaddr: ['10.30.0.1/24'] })], '10.30.0.254') ?? '', /^Not in a subnet on lab's device \(10\.20\.0\.0\/16\)/);
	// a route on a netdev a protocol makes, named by another interface's
	// device (PPPoE's pppoe-NAME, WireGuard's NAME): what's on it isn't known
	assert.equal(await gatewayHint([iface('ppp', { device: 'eth3', proto: 'pppoe', username: 'u', password: 'p' }),
		iface('pub', { device: 'pppoe-ppp', proto: 'static', ipaddr: ['203.0.113.1/29'] })], '198.51.100.1', 'pub'), undefined, 'PPPoE');
	assert.equal(await gatewayHint([iface('wg0', { proto: 'wireguard', private_key: 'x', addresses: ['10.200.0.1/24'] }), iface('wgx', { device: 'wg0', proto: 'none' }),
		route('cfg21c0d2', { interface: 'wgx', target: '10.201.0.0/24' })], '10.200.0.5', 'wgx'), undefined, 'WireGuard');
	// a route on an interface without a device (Wi-Fi's, or a protocol's): its link isn't known
	assert.equal(await gatewayHint([iface('wa', { proto: 'wireguard', addresses: ['172.16.1.1/24'] })], '172.16.9.9', 'wa'), undefined);
});

test('checks: values; hints for the same target twice, host bits and a gateway off the link', async () => {
	const { form } = await loaded();
	const row = form.add(ROUTES);
	form.change(ROUTES, 'target', '10.99.0.0/16', row);
	form.change(ROUTES, 'gateway', 'fd00::1', row);
	form.change(ROUTES, 'mtu', '40', row);
	assert.equal(await form.save(), false);
	const errors = rows(form)[row].errors;
	assert.deepEqual(Object.keys(errors).sort(), ['gateway', 'mtu']);
	assert.match(errors.gateway, /Not an IPv4 address/);
	assert.match(errors.mtu, /At least 64/);
	// the same target and metric as another route on lan: said, not blocking
	// (netifd keeps the later one, as tried in the dev container)
	assert.match(rows(form)[row].hints.target, /Another route on lan has this target and metric \(10\.99\.0\.0\/16\): netifd uses only the later one in the list/);
	form.change(ROUTES, 'gateway', '192.168.1.5', row);
	form.change(ROUTES, 'mtu', '', row);
	assert.equal(rows(form)[row].blocking, false);
	// on another interface: the one that came up last
	form.change(ROUTES, 'interface', 'wan', row);
	assert.match(rows(form)[row].hints.target, /The route on lan has this target and metric .*: only one is used, that of the interface that came up last/);
	// another metric: a route of its own
	form.change(ROUTES, 'metric', '10', row);
	assert.equal(rows(form)[row].hints.target, undefined);
	// the same target, but the other one is off: nothing said
	form.change(ROUTES, 'target', '0.0.0.0/0', row);
	form.change(ROUTES, 'metric', '100', row);
	assert.equal(rows(form)[row].hints.target, undefined);
	// a netmask or host bits make the same network
	form.change(ROUTES, 'interface', 'lab', row);
	form.change(ROUTES, 'target', '172.16.5.0', row);
	form.change(ROUTES, 'netmask', '255.240.0.0', row);
	form.change(ROUTES, 'metric', '5', row);
	assert.match(rows(form)[row].hints.target, /Another route on lab has this target and metric \(172\.16\.0\.0\/12, metric 5\)/);
	form.change(ROUTES, 'metric', '', row);
	form.change(ROUTES, 'netmask', '', row);

	// host bits: said, not blocking
	form.change(ROUTES, 'target', '10.1.2.3/8', row);
	assert.match(rows(form)[row].hints.target, /The route is for the network 10\.0\.0\.0\/8/);
	// a gateway outside lab's 10.20.0.0/16 (address with netmask): said, unless on-link
	form.change(ROUTES, 'interface', 'lab', row);
	form.change(ROUTES, 'gateway', '10.11.0.1', row);
	assert.match(rows(form)[row].hints.gateway, /Not in a subnet on lab's device \(10\.20\.0\.0\/16\): the kernel adds no route through it unless it's on-link/);
	form.change(ROUTES, 'onlink', '1', row);
	assert.equal(rows(form)[row].hints.gateway, undefined);
	// a route that's off: netifd adds nothing for it (static-subnets.ts's gatewayOutside)
	form.change(ROUTES, 'onlink', '0', row);
	form.change(ROUTES, 'disabled', '1', row);
	assert.equal(rows(form)[row].hints.gateway, undefined);
	form.change(ROUTES, 'disabled', '0', row);
	assert.match(rows(form)[row].hints.gateway, /Not in a subnet on lab's device/);
	// a DHCP interface: its subnet isn't known here, nothing said
	form.change(ROUTES, 'onlink', '0', row);
	form.change(ROUTES, 'interface', 'wan', row);
	assert.equal(rows(form)[row].hints.gateway, undefined);
	assert.equal(await form.save(), true);

	// IPv6 targets compared as addresses: FD99:0::/64 is fd99::/64, and
	// so is fd99::1/64 (the kernel clears the host bits)
	const same6 = form.add(ROUTES6);
	for (const t of ['FD99:0::/64', 'fd99::1/64', 'fd99:0:0:0::/64', 'fd99::0.0.0.1/64', 'fd99:0:0:0:0:0:10.0.0.1/64']) {
		form.change(ROUTES6, 'target', t, same6);
		assert.match(rows(form, ROUTES6)[same6].hints.target, /Another route on lan has this target and metric/, t);
	}
	form.change(ROUTES6, 'target', 'fd99:0:0:1::0.0.0.0/64', same6);
	assert.equal(rows(form, ROUTES6)[same6].hints.target, undefined);
	form.change(ROUTES6, 'target', 'fd99:0:0:1::/64', same6);
	assert.equal(rows(form, ROUTES6)[same6].hints.target, undefined);
	form.remove(ROUTES6, same6);

	// an IPv6 route: an IPv4 target or gateway is wrong
	const six = form.add(ROUTES6);
	form.change(ROUTES6, 'target', '10.0.0.0/8', six);
	form.change(ROUTES6, 'gateway', '192.168.1.1', six);
	assert.equal(await form.save(), false);
	assert.deepEqual(Object.keys(rows(form, ROUTES6)[six].errors).sort(), ['gateway', 'target']);
});

test('a route whose interface is gone: said in its summary, and when it changes', async () => {
	const { form } = await loaded([...network.filter(s => s['.name'] !== 'lab')]);
	const row = rowOf(form, 'cfg0cc0d2');
	assert.match(rows(form)[row].summary!, /on lab, which isn't there \(netifd skips it\)/);
	form.change(ROUTES, 'metric', '6', row);
	// a choice it had stays valid while unchanged
	assert.equal(rows(form)[row].blocking, false);
	form.change(ROUTES, 'interface', 'lan', row);
	form.change(ROUTES, 'interface', 'lab', row);
	assert.equal(rows(form)[row].blocking, false);
});

test('live routes: netifd\'s per interface, by family and target', async () => {
	const live = parseLiveRoutes(dump);
	assert.deepEqual(live, [
		{ interface: 'wan', device: 'eth1', v6: false, target: '0.0.0.0/0', gateway: '203.0.113.1', metric: 0 },
		{ interface: 'lan', device: 'br-lan', v6: false, target: '10.99.0.0/16', gateway: '192.168.1.2' },
		{ interface: 'lan', device: 'br-lan', v6: true, target: 'fd99::/64', gateway: 'fd00:db8:c::2' },
	]);
	assert.deepEqual(parseLiveRoutes({ interface: [{ interface: 'x', route: [{ target: '10.0.0.0', mask: 8, nexthop: '0.0.0.0', table: 'vpn', mtu: 1400 }] }] }),
		[{ interface: 'x', device: undefined, v6: false, target: '10.0.0.0/8', table: 'vpn', mtu: 1400 }]);
	assert.deepEqual(parseLiveRoutes(undefined), []);
	const { r } = await loaded();
	assert.deepEqual(await loadLiveRoutes(r.ubus), { status: 'ok', data: live });
	r.override = () => ({ error: { code: -32000, message: 'Object not found' } });
	assert.deepEqual(await loadLiveRoutes(r.ubus), { status: 'unavailable', reason: 'not available on this router' });
	r.expired = true;
	await assert.rejects(loadLiveRoutes(r.ubus), (e: any) => e.accessDenied);
});

test('removing an interface: its routes are named with what else names it', async () => {
	const r = uciRouter(Date.now, { network });
	const ctx = await loadInterfacesContext(new Uci(r.ubus));
	assert.deepEqual(ctx.refs.lab, ['the static route to 172.16.0.0', 'the static route to 0.0.0.0/0', 'the IP rule from 10.20.0.0/16 in lab']);
	assert.deepEqual(ctx.refs.lan, ['the static route to 10.99.0.0/16', 'the static route to 10.50.0.0/16', 'the static route to fd99::/64']);
});

test('before applying: routes on the page\'s interface, default routes, others', async () => {
	const states = { interface: dump.interface };
	const r = uciRouter(Date.now, { network });
	r.override = c => (c.object === 'network.interface' && c.method === 'dump' ? { result: [0, states] } : undefined);
	const site = await loadNetworkSite(r.ubus, '192.168.1.1');
	assert.equal(site.via, 'lan');
	const note = (...changes: any[]) => networkApplyNote({ network: changes }, 90, site, WEB_CLIENT)!;
	// a route on another interface, not a default one: nothing for this page
	assert.deepEqual(note(['set', 'cfg0ec0d2', 'metric', '3']), {
		text: 'Applying reloads the network settings. This page reaches the router through lan, which they don\'t change.',
	});
	// on the page's interface
	const lan = note(['set', 'cfg0bc0d2', 'gateway', '192.168.1.5']);
	assert.equal(lan.warn, true);
	assert.equal(lan.text, 'Applying reloads the network settings. This page reaches the router through lan, and these changes change the route to 10.99.0.0/16:'
		+ ' if that changes the way back to this device, this page loses the router, and unless it can confirm within 90 s, the router puts the old settings back.');
	// a default route anywhere
	assert.match(note(['set', 'cfg0dc0d2', 'disabled', '0']).text, /these changes change a default route: if that changes the way back/);
	// moved away from another interface: what it was isn't known
	assert.match(note(['set', 'cfg0ec0d2', 'interface', 'lab']).text, /change the route to 198\.51\.100\.0\/24/);
	// a new route on another interface: only what it is now counts
	const added = uciRouter(Date.now, { network });
	added.override = r.override;
	added.staged.push(['network', 'add', 'cfg11c0d2', 'route'], ['network', 'set', 'cfg11c0d2', 'interface', 'wan'], ['network', 'set', 'cfg11c0d2', 'target', '10.8.0.0/24']);
	const s2 = await loadNetworkSite(added.ubus, '192.168.1.1');
	assert.match(networkApplyNote({ network: [['add', 'cfg11c0d2', 'route'], ['set', 'cfg11c0d2', 'interface', 'wan'], ['set', 'cfg11c0d2', 'target', '10.8.0.0/24']] }, 90, s2, WEB_CLIENT)!.text,
		/which they don't change/);
	// a removed section: not in the staged config, its kind can't be told
	const removed = uciRouter(Date.now, { network });
	removed.override = r.override;
	removed.staged.push(['network', 'remove', 'cfg0bc0d2']);
	const s3 = await loadNetworkSite(removed.ubus, '192.168.1.1');
	const gone = networkApplyNote({ network: [['remove', 'cfg0bc0d2']] }, 90, s3, WEB_CLIENT)!;
	assert.equal(gone.warn, true);
	assert.match(gone.text, /these changes change something sewr can't look at now \(a removed route or device, perhaps\): if that changes the way back/);
	// together with a change to the page's interface: the restart says it
	assert.match(note(['set', 'cfg0bc0d2', 'gateway', '192.168.1.5'], ['set', 'lan', 'metric', '1']).text, /^These changes restart lan/);
	// which interface carries the page can't be told: a route they change may
	const named = await loadNetworkSite(r.ubus, 'router.lan');
	assert.match(networkApplyNote({ network: [['set', 'cfg0ec0d2', 'metric', '3']] }, 90, named, WEB_CLIENT)!.text,
		/^Applying reloads the network settings\. Which interface this page reaches the router through can't be told: if a route they change carries it, the connection may drop/);
	assert.match(networkApplyNote({ network: [['set', 'cfg0ec0d2', 'metric', '3'], ['set', 'wan', 'metric', '3']] }, 90, named, WEB_CLIENT)!.text,
		/^Applying restarts wan\. .* if it's that one, or a route they change carries it, the connection may drop/);
});

test('validators: tables, marks, user IDs, ports, protocols, addresses', () => {
	ok(v.table, '100', '1', '4294967295', 'vpn', 'main', 'isp_2', 'a.b-c', '0x64', '0xFFFFFFFF');
	bad(v.table, '0', '4294967296', '-1', 'two words', '1vpn', '', '0100', '0x0', '0x100000000', '0xg');
	ok(v.fwmark, '0xff', '255', '0x1/0xf', '0x0/0x1', '0xFFFFFFFF', '4294967295/0x1');
	bad(v.fwmark, '0x', 'ff', '0x1/', '/0x1', '0x1/0x2/0x3', '0x123456789', '4294967296', '-1');
	ok(v.uidrange, '1000', '1000-1005', '0-0');
	bad(v.uidrange, '1005-1000', '1000-', 'root', '1000:1005');
	ok(v.portrange, '80', '8000-8080', '0-65535');
	bad(v.portrange, '65536', '80-70', '80:90', 'http');
	ok(v.ipproto, '6', '0', '255', 'tcp', 'ipv6-icmp');
	bad(v.ipproto, '256', '-1', 't c p');
	ok(v.addr4, '192.168.1.1', '10.0.0.0/8');
	bad(v.addr4, 'fd00::1', '10.0.0.0/33');
	ok(v.addr6, 'fd00::1', 'fd00::/64');
	bad(v.addr6, '10.0.0.1', 'fd00::/129');
});

test('the routing tables: rt_tables as LuCI reads it, from sewr-monitor tables; none without it', async () => {
	assert.deepEqual(parseRtTables(rtTables), [{ id: 128, name: 'prelocal' }, { id: 100, name: 'vpn' }]);
	assert.deepEqual(parseRtTables(''), []);
	// a comment after a line (netifd reads its first two words); a hexadecimal ID is 0 to netifd
	assert.deepEqual(parseRtTables('100\tvpn # work\n0x10 hex\n300 a b'), [{ id: 100, name: 'vpn' }]);
	assert.deepEqual([tableId('10'), tableId('0x10'), tableId('010'), tableId('0'), tableId('4294967295'), tableId('4294967296'), tableId('vpn'), tableId('')], [10, 16, 8, 0, 4294967295, undefined, undefined, undefined]);
	const { r } = await loaded();
	assert.deepEqual(await loadRouteTables(r.ubus), [{ id: 128, name: 'prelocal' }, { id: 100, name: 'vpn' }]);
	// an older sewr (no such method), or no grant: unknown, nothing said of names
	r.override = () => ({ error: { code: -32000, message: 'Method not found' } });
	assert.equal(await loadRouteTables(r.ubus), undefined);
	// no file: none named
	r.override = () => ({ result: [0, { missing: true }] });
	assert.deepEqual(await loadRouteTables(r.ubus), []);
});

test('routes: types, tables and sources, written as LuCI does; hints for a gateway on a drop and an unknown table', async () => {
	const { r, form } = await loaded();
	const row = form.add(ROUTES);
	form.change(ROUTES, 'target', '10.66.0.0/16', row);
	form.change(ROUTES, 'type', 'blackhole', row);
	form.change(ROUTES, 'table', 'vpn', row);
	assert.deepEqual(rows(form)[row].hints, {});
	assert.equal(rows(form)[row].summary, 'blackhole · on lan · table vpn');
	form.change(ROUTES, 'gateway', '192.168.1.2', row);
	assert.match(rows(form)[row].hints.gateway, /A blackhole route goes nowhere: the kernel takes no gateway for it/);
	form.change(ROUTES, 'gateway', '', row);
	form.change(ROUTES, 'table', 'isp', row);
	assert.match(rows(form)[row].hints.table, /There's no table isp in \/etc\/iproute2\/rt_tables: netifd skips this/);
	form.change(ROUTES, 'table', '0', row);
	assert.equal(await form.save(), false);
	assert.match(rows(form)[row].errors.table, /1 to 4294967295/);
	form.change(ROUTES, 'table', '200', row);
	form.change(ROUTES, 'source', '192.168.1.1', row);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.staged.filter(([c]) => c === 'network').map(([, op, , opt, val]) => [op, opt, val]), [
		['add', 'route', undefined], ['set', 'interface', 'lan'], ['set', 'type', 'blackhole'], ['set', 'target', '10.66.0.0/16'], ['set', 'table', '200'], ['set', 'source', '192.168.1.1'],
	]);
	// a route that says unicast keeps it as a choice; the same route in another table is another route
	const { form: f2 } = await loaded([...network, { '.anonymous': true, '.type': 'route', '.name': 'cfg20c0d2', interface: 'lan', target: '10.99.0.0/16', type: 'unicast', table: 'vpn' }]);
	const u = rowOf(f2, 'cfg20c0d2');
	assert.equal(rows(f2)[u].fields[1].choices![0][0], 'unicast');
	f2.change(ROUTES, 'metric', '0', u);
	assert.equal(rows(f2)[u].hints.target, undefined);
	f2.change(ROUTES, 'table', 'main', u);
	assert.match(rows(f2)[u].hints.target, /Another route on lan has this target and metric/);
});

test('rules: titles, summaries, locks; checks and hints; added, removed and moved as LuCI does', async () => {
	const { r, form } = await loaded();
	assert.deepEqual(rows(form, RULES).map(x => [x.title, x.summary]), [
		['from 10.20.0.0/16 in lab → table vpn', 'priority 100'],
		['not mark 0x1/0xf → jump to 200', 'priority 150'],
		['to 198.51.100.0/24 → blackhole', 'priority auto'],
	]);
	assert.deepEqual(rows(form, RULES6).map(x => [x.title, x.summary]), [['from fd99::/64 → table 100', 'priority auto']]);
	assert.match(rows(form, RULES)[2].locked!, /the option l3mdev/);
	assert.equal(rows(form, RULES)[0].locked, undefined);
	assert.deepEqual(fields(form, 0, RULES), ['priority', 'action', 'in', 'src', 'out', 'dest', 'ipproto', 'sport', 'dport', 'lookup', 'goto', 'mark', 'tos', 'uidrange',
		'suppress_prefixlength', 'invert', 'disabled']);
	const inField = rows(form, RULES)[0].fields.find(f => f.option === 'in')!;
	assert.deepEqual(inField.choices!.map(([c]) => c), ['', 'loopback', 'lan', 'wan', 'lab']);

	const row = form.add(RULES);
	assert.equal(rows(form, RULES)[row].title, 'every packet → nothing');
	assert.equal(await form.save(), false);
	assert.match(rows(form, RULES)[row].errors.lookup, /A rule needs a table to look up, a rule to jump to, or a type other than unicast/);
	form.change(RULES, 'action', 'prohibit', row);
	assert.equal(rows(form, RULES)[row].errors.lookup, undefined);
	form.change(RULES, 'action', '', row);
	form.change(RULES, 'goto', '100', row);
	form.change(RULES, 'priority', '120', row);
	assert.match(rows(form, RULES)[row].errors.goto, /A jump goes to a later rule: a priority above this one's \(120\)/);
	form.change(RULES, 'goto', '300', row);
	assert.match(rows(form, RULES)[row].hints.goto, /No rule here has priority 300/);
	form.change(RULES, 'goto', '', row);
	form.change(RULES, 'priority', '100', row);
	assert.match(rows(form, RULES)[row].hints.priority, /Another rule has priority 100: both are kept/);
	form.change(RULES, 'priority', '50', row);
	form.change(RULES, 'lookup', 'isp', row);
	assert.match(rows(form, RULES)[row].hints.lookup, /no table isp/);
	form.change(RULES, 'lookup', 'vpn', row);
	form.change(RULES, 'action', 'throw', row);
	assert.match(rows(form, RULES)[row].hints.lookup, /A throw rule looks up no table: this one is unused/);
	form.change(RULES, 'action', '', row);
	form.change(RULES, 'in', 'lan', row);
	form.change(RULES, 'mark', '0x1/', row);
	form.change(RULES, 'uidrange', '5-1', row);
	assert.equal(await form.save(), false);
	assert.deepEqual(Object.keys(rows(form, RULES)[row].errors).sort(), ['mark', 'uidrange']);
	form.change(RULES, 'mark', '0x2', row);
	form.change(RULES, 'uidrange', '', row);
	form.change(RULES, 'suppress_prefixlength', '0', row);
	assert.equal(rows(form, RULES)[row].title, 'in lan mark 0x2 → table vpn, ignoring its routes of /0 or shorter');
	// moved first (where rules have no priority, their order is the order netifd adds them in)
	form.move(RULES, row, -1);
	form.move(RULES, row - 1, -1);
	form.move(RULES, row - 2, -1);
	assert.equal(rows(form, RULES)[0].title, 'in lan mark 0x2 → table vpn, ignoring its routes of /0 or shorter');
	assert.equal(await form.save(), true);
	const net = r.staged.filter(([c]) => c === 'network').map(([, op, , opt, val]) => [op, opt, val]);
	assert.deepEqual(net.slice(0, 6), [['add', 'rule', undefined], ['set', 'priority', '50'], ['set', 'in', 'lan'], ['set', 'lookup', 'vpn'], ['set', 'mark', '0x2'], ['set', 'suppress_prefixlength', '0']]);
	assert.ok(net.some(([op]) => op === 'order'), JSON.stringify(net));

	// removed
	const { r: r2, form: f2 } = await loaded();
	f2.remove(RULES6, 0);
	assert.equal(await f2.save(), true);
	assert.deepEqual(r2.staged.map(([, op, sec]) => [op, sec]), [['remove', 'cfg14c0d2']]);
});

test('removing an interface names its IP rules; applying a rule change may cut the page off', async () => {
	const r = uciRouter(Date.now, { network });
	const ctx = await loadInterfacesContext(new Uci(r.ubus));
	assert.ok(ctx.refs.lab.includes('the IP rule from 10.20.0.0/16 in lab'), JSON.stringify(ctx.refs.lab));
	r.override = c => (c.object === 'network.interface' && c.method === 'dump' ? { result: [0, { interface: dump.interface }] } : undefined);
	const site = await loadNetworkSite(r.ubus, '192.168.1.1');
	const note = networkApplyNote({ network: [['set', 'cfg12c0d2', 'priority', '160']] }, 90, site, WEB_CLIENT)!;
	assert.equal(note.warn, true);
	assert.match(note.text, /these changes change an IP rule: if that changes the way back/);
});
