import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Changes } from '../src/changes.ts';
import { ALLOWED } from '../src/uci-forms.ts';
import { DHCP, dhcpSettings, dhcpValidators as v, dnsSettings, duidMac, hostRowFor, hostRowForDuid, hostRowForLease6, lease6Prefill, leasePrefill, makeStatic, makeStatic6, serverRowKey, setUpServer } from '../src/dhcp.ts';
import { dhcpRange } from '../src/static-subnets.ts';
import { editRows, formChanges, loadForm, NAME, validateField } from '../src/form.ts';
import { FormState } from '../src/form-state.ts';
import { type SnapshotData, StagedSnapshots } from '../src/snapshot.ts';
import { inSubnet, parseSubnet, subnetText } from '../src/ip.ts';
import { parseLeaseFile, parseOdhcpdLeases } from '../src/leases.ts';
import { hostidOf, lease6Key, parseLeaseFile6, parseLeases6, parseOdhcpd6Leases } from '../src/leases6.ts';
import { lease6Rows, staticLease6Action } from '../src/views/dhcp-leases.ts';
import { Ubus, Uci } from '../src/client.ts';
import { type Section, uciRouter } from './router.ts';
import { bad, ok } from './validate.ts';

// /etc/config/dhcp as rpcd's `uci get` answers (dev container), with two
// static leases and a local name; and the network's interfaces
const dnsmasq = {
	'.anonymous': true, '.type': 'dnsmasq', '.name': 'cfg01411c',
	domainneeded: '1', boguspriv: '1', rebind_protection: '1', rebind_localhost: '1', local: '/lan/', domain: 'lan',
	localservice: '1', cachesize: '1000', resolvfile: '/tmp/resolv.conf.d/resolv.conf.auto',
};
const lan = {
	'.anonymous': false, '.type': 'dhcp', '.name': 'lan', interface: 'lan', start: '100', limit: '150', leasetime: '12h',
	dhcpv4: 'server', dhcpv6: 'server', ra: 'server', ra_slaac: '1', ra_flags: ['managed-config', 'other-config'],
};
const wan = { '.anonymous': false, '.type': 'dhcp', '.name': 'wan', interface: 'wan', ignore: '1' };
const odhcpd = { '.anonymous': false, '.type': 'odhcpd', '.name': 'odhcpd', maindhcp: '0' };
const printer = { '.anonymous': true, '.type': 'host', '.name': 'cfg05fe63', name: 'printer', mac: 'AA:BB:CC:00:00:10', ip: '192.168.1.10', dns: '1' };
const nas = { '.anonymous': true, '.type': 'host', '.name': 'cfg06fe63', name: 'nas', mac: ['aa:bb:cc:00:00:20', 'aa:bb:cc:00:00:21'], ip: '192.168.1.20' };
const nasName = { '.anonymous': true, '.type': 'domain', '.name': 'cfg07f37d', name: 'files', ip: '192.168.1.20' };
const network = [
	{ '.anonymous': false, '.type': 'interface', '.name': 'loopback', proto: 'static', ipaddr: '127.0.0.1', netmask: '255.0.0.0' },
	{ '.anonymous': false, '.type': 'interface', '.name': 'lan', proto: 'static', ipaddr: ['192.168.1.1/24'] },
	{ '.anonymous': false, '.type': 'interface', '.name': 'guest', proto: 'static', ipaddr: '10.0.5.1', netmask: '255.255.255.0' },
	{ '.anonymous': false, '.type': 'interface', '.name': 'wan', proto: 'dhcp' },
];

const dhcpRouter = (dhcp: Section[] = [dnsmasq, lan, wan, odhcpd, printer, nas, nasName]) => uciRouter(Date.now, { dhcp, network });

test('validators: lease times, lease addresses, MACs with wildcards', () => {
	ok(v.leaseTime, '12h', '2m', '120', '7d', '1w', 'infinite', '45M');
	bad(v.leaseTime, '1m', '60', '0', '12x', '1.5h', 'forever', '');
	ok(v.leaseIP, '192.168.1.20', 'ignore');
	bad(v.leaseIP, '192.168.1.256', 'fd00::1', 'Ignore');
	ok(v.hostMAC, 'aa:bb:cc:dd:ee:ff', '00:11:22:*:*:*', 'AA:BB:CC:DD:EE:FF');
	bad(v.hostMAC, 'aa:bb:cc:dd:ee', 'aa-bb-cc-dd-ee-ff', 'a:b:c:d:e:f');
});

test('validators: DNS servers and domain lists as dnsmasq takes them', () => {
	ok(v.dnsServer, '1.1.1.1', '9.9.9.9#53', 'fd00::53', '2620:fe::fe#853', '/example.com/10.0.0.1', '/a.lan/b.lan/10.0.0.1#5353',
		'/lan/', '/example.com/#', '/#/1.1.1.1', '1.1.1.1@eth0', '//10.0.0.1', '/*.example.com/10.0.0.1');
	bad(v.dnsServer, 'dns.google', '1.1.1.1#0', '1.1.1.1#99999', '/bad domain/1.1.1.1', '1.1.1', '/a//1.1.1.1');
	ok(v.domainList, '/lan/', '/lan/home.arpa/', '/*.example.com/', '//');
	bad(v.domainList, 'lan', '/lan', '/a b/');
	// the local domain and local names are plain names
	ok('hostname', 'lan', 'home.arpa', 'nas.lan');
	bad('hostname', '*.lan', 'lan.', 'a b');
});

test('subnets: parsed from either form, ranges as ipcalc.sh works them out', () => {
	const net = parseSubnet('192.168.1.1/24')!;
	assert.equal(subnetText(net), '192.168.1.0/24');
	assert.equal(subnetText(parseSubnet('10.0.5.1', '255.255.255.0')!), '10.0.5.0/24');
	assert.equal(subnetText(parseSubnet('10.1.2.3', '255.255.0.0')!), '10.1.0.0/16');
	assert.equal(parseSubnet('10.0.0.1', '255.0.255.0'), undefined);
	assert.equal(parseSubnet('10.0.0.1/024'), undefined);
	assert.equal(parseSubnet('fd00::1/64'), undefined);
	assert.ok(inSubnet(net, '192.168.1.254') && !inSubnet(net, '192.168.2.1'));

	assert.deepEqual(dhcpRange(net, '100', '150'), { errors: {}, text: '192.168.1.100 – 192.168.1.249' });
	assert.deepEqual(dhcpRange(net, '100', '155').errors, {}); // .100 to .254
	assert.match(dhcpRange(net, '100', '156').errors.limit, /past 192\.168\.1\.254.*at most 155/);
	assert.match(dhcpRange(net, '0', '10').errors.start, /1 to 254/);
	assert.match(dhcpRange(net, '255', '1').errors.start, /1 to 254/);
	assert.deepEqual(dhcpRange(net, '192.168.1.50', '20'), { errors: {}, text: '192.168.1.50 – 192.168.1.69' });
	assert.match(dhcpRange(net, '10.0.0.50', '20').errors.start, /Not in 192\.168\.1\.0\/24/);
	// the form's field takes both forms too
	const start = dhcpSettings.sections[0].fields.find(f => f.option === 'start')!;
	assert.equal(validateField(start, '192.168.1.100'), undefined);
	assert.equal(validateField(start, '100'), undefined);
	for (const bad of ['x', '0', '0100', '-1', '192.168.1'])
		assert.match(validateField(start, bad) ?? '', /whole number|At least/, bad);
});

test('dhcp form: servers and leases in file order, one request plus the subnets', async () => {
	const r = dhcpRouter();
	const loaded = await loadForm(new Uci(r.ubus), dhcpSettings);
	assert.equal(r.requests.length, 1);
	const [servers, hosts] = loaded;
	assert.deepEqual(servers.rows.map(x => x.name), ['lan', 'wan']);
	assert.deepEqual(servers.rows[0].values, {
		interface: 'lan', dhcpv4: 'server', ipv6_only_preferred: '', instance: '', ignore: '0', start: '100', limit: '150', leasetime: '12h', dynamicdhcp: '1', netmask: '', force: '0', dhcp_option: [], dhcp_option_force: [], ra: 'server', ra_slaac: '1', ra_flags: ['managed-config', 'other-config'],
		ra_default: '0', ra_preference: 'medium', dhcpv6_pd_preferred: '0', ra_offlink: '0', ra_advrouter: '0', ra_pref64: '', ra_maxinterval: '', ra_mininterval: '', ra_reachabletime: '',
		ra_retranstime: '', ra_lifetime: '', ra_mtu: '', ra_hoplimit: '', max_preferred_lifetime: '', max_valid_lifetime: '', dhcpv6: 'server', dhcpv6_na: '1',
		dhcpv6_assignall: '1', dhcpv6_hostidlength: '', dhcpv6_pd: '1', dhcpv6_pd_min_len: '', dns: [], dns_service: '1', dnr: [], domain: [], ra_dns: '1', ntp: [], ndp: 'disabled', ndproxy_routing: '1', ndproxy_slave: '0', master: '0',
	});
	assert.deepEqual(hosts.rows.map(x => x.values.name), ['printer', 'nas']);
	assert.deepEqual(hosts.rows[0].values.mac, ['AA:BB:CC:00:00:10']);

	const form = new FormState(new Uci(r.ubus), dhcpSettings);
	await form.load();
	assert.equal(r.requests.length, 3); // the form, and network and the whole DHCP config for the checks
	const [lanRow, wanRow] = form.state.sections[0].rows;
	assert.deepEqual([lanRow.title, lanRow.summary], ['lan', '192.168.1.100 – 192.168.1.249, 12h leases · IPv6: RA, DHCPv6']);
	// IPv6 is odhcpd's, there with DHCP (dnsmasq's, IPv4) off too
	assert.deepEqual([wanRow.summary, wanRow.fields.map(f => f.option)], ['DHCP off', ['ignore', 'dynamicdhcp', 'ra', 'dhcpv6', 'ndp', 'master']]);
	assert.deepEqual(form.state.sections[1].rows.map(x => [x.title, x.summary]), [
		['printer', '192.168.1.10 · aa:bb:cc:00:00:10'], ['nas', '192.168.1.20 · aa:bb:cc:00:00:20, aa:bb:cc:00:00:21'],
	]);
});

test('repeated sections: add and edit before applying, remove, restore', async () => {
	const r = dhcpRouter();
	const uci = new Uci(r.ubus);
	const changes = new Changes(uci);
	const form = new FormState(uci, dhcpSettings, { changes });
	await form.load();

	// a new lease, from a DHCP lease
	const row = form.add(1, leasePrefill({ mac: 'aa:bb:cc:00:00:30', ip: '192.168.1.30', hostname: 'laptop' }));
	assert.equal(row, 2);
	assert.deepEqual(form.state.sections[1].rows[2].values, { name: 'laptop', mac: ['aa:bb:cc:00:00:30'], duid: [], ip: '192.168.1.30', hostid: '', leasetime: '', dns: '1', tag: [], match_tag: [], instance: '', broadcast: '0' });
	assert.equal(form.state.sections[1].rows[2].name, undefined);
	assert.ok(form.state.dirty && form.state.valid);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('dhcp'), [
		['add', 'cfg000001', 'host'],
		['set', 'cfg000001', 'name', 'laptop'],
		['remove', 'cfg000001', 'mac'], ['list-add', 'cfg000001', 'mac', 'aa:bb:cc:00:00:30'],
		['set', 'cfg000001', 'ip', '192.168.1.30'],
		['set', 'cfg000001', 'dns', '1'],
	]);
	// loaded again: the new section is a row like the others, with its name
	const added = form.state.sections[1].rows[2];
	assert.deepEqual([added.name, added.values.ip, form.state.dirty], ['cfg000001', '192.168.1.30', false]);

	// edited before applying: a set on the name uci add gave it
	form.change(1, 'ip', '192.168.1.31', 2);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('dhcp').at(-1), ['set', 'cfg000001', 'ip', '192.168.1.31']);

	// removed: deleted on Save, not before; restore takes it back
	form.remove(1, 0);
	assert.equal(form.state.sections[1].rows[0].removed, true);
	assert.ok(form.state.dirty);
	form.restore(1, 0);
	assert.equal(form.state.dirty, false);
	form.remove(1, 0);
	form.remove(1, 2); // the one added before
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('dhcp').slice(-2), [['remove', 'cfg05fe63'], ['remove', 'cfg000001']]);
	assert.deepEqual(form.state.sections[1].rows.map(x => x.values.name), ['nas']);
	assert.equal(changes.state.count, r.changes('dhcp').length);
});

test('repeated sections: a new row that is removed again stages nothing', async () => {
	const form = new FormState(new Uci(dhcpRouter().ubus), dhcpSettings);
	await form.load();
	const row = form.add(1);
	form.change(1, 'name', 'tv', row);
	assert.ok(form.state.dirty);
	form.remove(1, row);
	assert.equal(form.state.sections[1].rows.length, 2);
	assert.equal(form.state.dirty, false);
});

test('repeated sections: moving rows stages the order of the whole config', async () => {
	const r = dhcpRouter();
	const uci = new Uci(r.ubus);
	const form = new FormState(uci, dhcpSettings);
	await form.load();
	const row = form.add(1, { name: 'tv', mac: ['aa:bb:cc:00:00:40'] });
	form.move(1, row, -1);
	form.move(1, 0, 1);
	form.move(1, 0, -1); // the top one can't go further
	assert.deepEqual(form.state.sections[1].rows.map(x => x.values.name), ['tv', 'printer', 'nas']);
	// moved back: no order to stage
	const loaded = await loadForm(uci, dhcpSettings);
	const rows = editRows(loaded);
	rows[1].reverse();
	assert.deepEqual(formChanges(dhcpSettings, loaded, rows)[1].order, ['cfg06fe63', 'cfg05fe63']);
	rows[1].reverse();
	assert.equal(formChanges(dhcpSettings, loaded, rows)[1].order, undefined);

	assert.equal(await form.save(), true);
	const order = r.bodies.flat().find((b: any) => b.params[2] === 'order').params[3];
	// the hosts' places, now in the new order; the local name stays where it was
	assert.deepEqual(order, { config: 'dhcp', sections: ['cfg01411c', 'lan', 'wan', 'odhcpd', 'cfg000001', 'cfg05fe63', 'cfg07f37d', 'cfg06fe63'] });
	assert.deepEqual((await uci.sections('dhcp', 'host')).map(s => s.name), ['tv', 'printer', 'nas']);
	assert.deepEqual((await uci.sections('dhcp')).map(s => s['.name']), order.sections);
});

test('depends: a hidden field is neither validated nor written', async () => {
	const r = dhcpRouter();
	const form = new FormState(new Uci(r.ubus), dhcpSettings);
	await form.load();
	// wan: DHCP off, so the range doesn't count
	form.change(0, 'start', 'x', 1);
	form.blur(0, 'start', 1);
	assert.deepEqual(form.state.sections[0].rows[1].errors, {});
	assert.equal(form.state.dirty, false);
	// turned on: the field shows, with its error
	form.change(0, 'ignore', '0', 1);
	assert.equal(form.state.valid, false);
	assert.match(form.state.sections[0].rows[1].errors.start, /whole number/);
	form.change(0, 'start', '100', 1);
	assert.ok(form.state.valid);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('dhcp'), [['set', 'wan', 'ignore', '0']]); // start, limit: the defaults

	// DNS: allowed loopback answers only matter with rebind protection
	const d = new FormState(new Uci(r.ubus), dnsSettings);
	await d.load();
	d.change(0, 'rebind_protection', '0');
	d.change(0, 'rebind_localhost', '0');
	d.change(0, 'rebind_domain', ['bad domain']);
	assert.ok(d.state.valid);
	assert.equal(await d.save(), true);
	assert.deepEqual(r.changes('dhcp').at(-1), ['set', 'cfg01411c', 'rebind_protection', '0']);
});

test('depends: a field an edit brings on screen has to be valid, even with the router\'s value', async () => {
	// wan with a lease time dnsmasq never used (DHCP was off)
	const r = dhcpRouter([dnsmasq, lan, { ...wan, leasetime: 'forever' }]);
	const form = new FormState(new Uci(r.ubus), dhcpSettings);
	await form.load();
	form.change(0, 'ignore', '0', 1);
	assert.equal(form.state.valid, false);
	assert.equal(await form.save(), false);
	assert.match(form.state.sections[0].rows[1].errors.leasetime, /Not a lease time/);
	assert.deepEqual(r.changes('dhcp'), []);
	form.change(0, 'leasetime', '12h', 1);
	assert.equal(await form.save(), true);
});

test('cross-field: a lease needs a MAC address or a name, unique MACs and addresses, in a served subnet', async () => {
	const form = new FormState(new Uci(dhcpRouter().ubus), dhcpSettings);
	await form.load();
	const row = form.add(1);
	assert.equal(form.state.valid, false);
	assert.deepEqual(form.state.sections[1].rows[row].errors, {}); // nothing left yet
	assert.equal(await form.save(), false);
	assert.match(form.state.sections[1].rows[row].errors.mac, /MAC address, a DUID or a host name/);

	form.change(1, 'mac', ['AA:BB:CC:00:00:21'], row);
	assert.match(form.state.sections[1].rows[row].errors.mac, /aa:bb:cc:00:00:21 already has a static lease/);
	form.change(1, 'mac', ['aa:bb:cc:00:00:22'], row);
	form.change(1, 'ip', '192.168.1.10', row);
	assert.match(form.state.sections[1].rows[row].errors.ip, /another host's static lease/);
	form.change(1, 'ip', '10.0.5.9', row);
	assert.match(form.state.sections[1].rows[row].errors.ip, /Not in a subnet with a DHCP server \(192\.168\.1\.0\/24\)/);
	form.change(1, 'ip', 'ignore', row);
	assert.ok(form.state.valid);
	form.change(1, 'ip', '192.168.1.22', row);
	assert.ok(form.state.valid);
	assert.equal(await form.save(), true);
});

test('cross-field: leases for another instance, or other match tags, may share a MAC or an address; so may two subnets\' MACs', async () => {
	const second = { '.anonymous': false, '.type': 'dnsmasq', '.name': 'guests', interface: ['guest'], notinterface: ['loopback'] };
	const guestServer = { '.anonymous': false, '.type': 'dhcp', '.name': 'guest', interface: 'guest', start: '100', limit: '50' };
	const form = new FormState(new Uci(dhcpRouter([{ ...dnsmasq, notinterface: ['guest'] }, second, lan, guestServer, wan, odhcpd, { ...nas, instance: 'cfg01411c' }]).ubus), dhcpSettings);
	await form.load();
	const hosts = () => form.state.sections[1].rows;
	const row = form.add(1, { mac: ['aa:bb:cc:00:00:21'], ip: '192.168.1.20' });
	form.blur(1, 'mac', row);
	form.blur(1, 'ip', row);
	assert.match(hosts()[row].errors.mac, /already has a static lease/);
	assert.match(hosts()[row].errors.ip, /another host's static lease/);
	// for the other instance
	form.change(1, 'instance', 'guests', row);
	assert.equal(hosts()[row].errors.mac, undefined);
	assert.equal(hosts()[row].errors.ip, undefined);
	form.change(1, 'instance', '', row);
	assert.match(hosts()[row].errors.mac, /already has a static lease/);
	// with match tags of its own, beside a lease with none it still applies
	form.change(1, 'match_tag', ['lan'], row);
	assert.match(hosts()[row].errors.mac, /already has a static lease/);
	// both with match tags that differ: separate requests
	form.change(1, 'match_tag', ['guest'], 0);
	assert.equal(hosts()[row].errors.mac, undefined);
	assert.equal(hosts()[row].errors.ip, undefined);
	form.change(1, 'match_tag', ['lan'], 0);
	assert.match(hosts()[row].errors.mac, /already has a static lease/);
	// one MAC in two served subnets: each gets the one of its own
	form.change(1, 'match_tag', [], row);
	form.change(1, 'ip', '10.0.5.20', row);
	assert.equal(hosts()[row].errors.mac, undefined);
	assert.equal(hosts()[row].errors.ip, undefined);
});

test('cross-field: a MAC address in an option with spaces counts', async () => {
	const form = new FormState(new Uci(dhcpRouter([lan, { ...nas, mac: 'aa:bb:cc:00:00:20 aa:bb:cc:00:00:21' }]).ubus), dhcpSettings);
	await form.load();
	assert.deepEqual(form.state.sections[1].rows[0].values.mac, ['aa:bb:cc:00:00:20', 'aa:bb:cc:00:00:21']);
	assert.equal(hostRowFor(form.state.sections[1].rows, 'AA:BB:CC:00:00:21'), 0);
	const row = form.add(1, { mac: ['aa:bb:cc:00:00:21'] });
	form.blur(1, 'mac', row);
	assert.match(form.state.sections[1].rows[row].errors.mac, /aa:bb:cc:00:00:21 already has a static lease/);
	assert.equal(form.state.valid, false);
});

test('cross-field: the DHCP range has to fit the subnet; only changed rows are checked', async () => {
	const form = new FormState(new Uci(dhcpRouter().ubus), dhcpSettings);
	await form.load();
	form.change(0, 'limit', '200');
	assert.equal(form.state.valid, false);
	assert.equal(await form.save(), false);
	assert.match(form.state.sections[0].rows[0].errors.limit, /at most 155/);
	form.change(0, 'start', '50');
	assert.ok(form.state.valid);

	// an existing lease outside every served subnet doesn't block other rows
	const f2 = new FormState(new Uci(dhcpRouter([lan, { ...printer, ip: '10.9.9.9' }, nas]).ubus), dhcpSettings);
	await f2.load();
	f2.change(1, 'name', 'nas2', 1);
	assert.ok(f2.state.valid);
	// but it has to be fixed when it's edited
	f2.change(1, 'name', 'printer2', 0);
	assert.equal(f2.state.valid, false);

	// without the subnets (no access to network), no subnet checks
	const f3 = new FormState(new Uci(uciRouter(Date.now, { dhcp: [lan] }).ubus), dhcpSettings);
	await f3.load();
	f3.change(0, 'limit', '500');
	assert.ok(f3.state.valid);
});

test('dns form: the resolver and local names; no forwarders without the WAN\'s servers', async () => {
	const r = dhcpRouter();
	const form = new FormState(new Uci(r.ubus), dnsSettings);
	await form.load();
	assert.equal(r.requests.length, 1);
	const [resolver, names] = form.state.sections;
	assert.deepEqual(resolver.rows[0].values, {
		domain: 'lan', local: '/lan/', server: [], noresolv: '0', rebind_protection: '1', rebind_localhost: '1', rebind_domain: [],
		domainneeded: '1', boguspriv: '1', localservice: '1', cachesize: '1000',
	});
	assert.deepEqual(names.rows.map(x => x.values), [{ name: 'files', ip: '192.168.1.20' }]);

	form.change(0, 'noresolv', '1');
	assert.equal(form.state.valid, false);
	form.change(0, 'server', ['/example.com/10.0.0.1']);
	assert.equal(form.state.valid, false);
	form.change(0, 'server', ['/example.com/10.0.0.1', '9.9.9.9#53']);
	assert.ok(form.state.valid);

	const row = form.add(1);
	assert.equal(form.state.valid, false); // name and address required
	form.change(1, 'name', 'printer.lan', row);
	form.change(1, 'ip', 'fd00::10', row);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('dhcp').filter(c => c[1] === 'cfg000001'), [
		['add', 'cfg000001', 'domain'], ['set', 'cfg000001', 'name', 'printer.lan'], ['set', 'cfg000001', 'ip', 'fd00::10'],
	]);
});

test('make static: a lease as a new static lease, or the one it already has', () => {
	assert.deepEqual(leasePrefill({ mac: 'aa:bb:cc:00:00:01', ip: '192.168.1.50', hostname: 'laptop' }),
		{ mac: ['aa:bb:cc:00:00:01'], ip: '192.168.1.50', name: 'laptop' });
	assert.equal(leasePrefill({ mac: 'aa:bb:cc:00:00:01', ip: '192.168.1.50', hostname: 'bad name' }).name, '');
	assert.equal(leasePrefill({ mac: 'aa:bb:cc:00:00:01', ip: '192.168.1.50' }).name, '');
	const rows = [{ values: { mac: ['AA:BB:CC:00:00:10'] } }, { values: { mac: 'aa:bb:cc:00:00:20' } }, { values: { mac: ['aa:bb:cc:00:00:30'] }, removed: true }];
	assert.equal(hostRowFor(rows, 'aa:bb:cc:00:00:10'), 0);
	assert.equal(hostRowFor(rows, 'aa:bb:cc:00:00:20'), 1);
	assert.equal(hostRowFor(rows, 'aa:bb:cc:00:00:30'), -1);
});

test('leases: DHCPv6 lines skipped, MAC addresses in one form', () => {
	const file = [
		'1791858275 3C:22:FB:11:22:33 192.168.1.142 laptop 01:3c:22:fb:11:22:33',
		'duid 00:01:00:01:2c:4f:7a:1b:52:54:00:12:34:56',
		'1791858275 1234567 fd00::1:2 laptop 00:01:00:01:2c:4f:7a:1b:3c:22:fb:11:22:33',
		'0 52:54:0:aa:b:cc 192.168.1.187 * *',
	].join('\n');
	assert.deepEqual(parseLeaseFile(file, 1791858000).map(l => [l.mac, l.ip, l.expires]), [
		['3c:22:fb:11:22:33', '192.168.1.142', 275], ['52:54:00:aa:0b:cc', '192.168.1.187', undefined],
	]);
	assert.deepEqual(parseOdhcpdLeases({ device: { 'br-lan': { leases: [{ mac: '3C-22-FB-11-22-33', address: '192.168.1.142', valid: 60 }] } } })
		.map(l => l.mac), ['3c:22:fb:11:22:33']);
});

// --- the form and the router disagreeing

// hosts laptop, h2, h3 as libuci names them after a commit
const host = (name: string, ip: string, mac = `aa:bb:cc:00:00:${ip.split('.')[3]}`) =>
	({ '.anonymous': true, '.type': 'host', '.name': '', name, ip, mac: [mac] });

async function threeHosts(list: Section[] = [host('laptop', '192.168.1.10'), host('h2', '192.168.1.11'), host('h3', '192.168.1.12')]) {
	const r = dhcpRouter([dnsmasq, lan, wan, odhcpd, ...list]);
	r.commit('dhcp');
	const uci = new Uci(r.ubus);
	const changes = new Changes(uci);
	const form = new FormState(uci, dhcpSettings, { changes });
	await form.load();
	return { r, uci, changes, form, names: form.state.sections[1].rows.map(x => x.name) };
}
const hosts = (_r: ReturnType<typeof dhcpRouter>, uci: Uci) => uci.sections('dhcp', 'host').then(l => l.map(s => `${s.name} ${s.ip ?? ''}`));

test('stale names: a commit since the form loaded renames the sections; Save refuses, then stages on the right ones', async () => {
	const { r, uci, form, names } = await threeHosts();
	form.remove(1, 0);
	assert.equal(await form.save(), true); // laptop's removal staged
	form.change(1, 'ip', '192.168.1.21', 0); // h2, not saved yet
	r.commit('dhcp'); // applied: h2 and h3 move up a place, and their names with them
	assert.notDeepEqual((await uci.sections('dhcp', 'host')).map(s => s['.name']), names.slice(1));

	assert.equal(await form.save(), false);
	assert.match(form.state.saveError ?? '', /changed on the router since they were loaded/);
	assert.deepEqual(r.changes('dhcp'), []); // nothing staged on h3's new name
	// loaded again with the edit carried over to h2's section; the row keeps
	// its key (open, errors shown), though the section has another name
	assert.equal(form.state.sections[1].rows[0].key, names[1]);
	assert.notEqual(form.state.sections[1].rows[0].name, names[1]);
	assert.equal(new Set(form.state.sections[1].rows.map(x => x.key)).size, 2);
	assert.deepEqual(form.state.sections[1].rows.map(x => [x.values.name, x.values.ip]), [['h2', '192.168.1.21'], ['h3', '192.168.1.12']]);
	assert.equal(await form.save(), true);
	assert.deepEqual(await hosts(r, uci), ['h2 192.168.1.21', 'h3 192.168.1.12']);
});

test('partial save: a lost answer to an add doesn\'t add the host twice', async () => {
	const { r, form } = await threeHosts();
	form.add(1, { name: 'tv', mac: ['aa:bb:cc:00:00:40'] });
	form.add(1, { name: 'pc', mac: ['aa:bb:cc:00:00:41'] });
	// the second add goes through, its answer doesn't arrive
	let adds = 0;
	r.onCall = c => {
		if (c.method === 'add' && ++adds === 1) r.loseReply = 'uci.add';
	};
	assert.equal(await form.save(), false);
	r.onCall = undefined;
	assert.match(form.state.saveError ?? '', /stopped part way/);
	// both are sections now; nothing left to save
	assert.deepEqual(form.state.sections[1].rows.map(x => [x.values.name, x.name !== undefined]), [
		['laptop', true], ['h2', true], ['h3', true], ['tv', true], ['pc', true],
	]);
	assert.equal(form.state.dirty, false);
	assert.equal(r.changes('dhcp').filter(c => c[0] === 'add').length, 2);
});

test('partial save: what went through before a lost answer isn\'t staged again', async () => {
	const { r, uci, form } = await threeHosts();
	form.change(1, 'ip', '192.168.1.22', 2);
	form.remove(1, 1);
	form.add(1, { name: 'tv', mac: ['aa:bb:cc:00:00:40'] });
	r.loseReply = 'uci.delete'; // h3's set and h2's delete land, the add doesn't happen
	assert.equal(await form.save(), false);
	assert.deepEqual(form.state.sections[1].rows.map(x => [x.values.name, x.name !== undefined]), [['laptop', true], ['h3', true], ['tv', false]]);
	assert.equal(await form.save(), true);
	// h2 deleted once, tv added once
	assert.deepEqual(r.changes('dhcp').filter(c => c[0] === 'add' || (c[0] === 'remove' && c.length === 2)).map(c => c[0]), ['remove', 'add']);
	assert.deepEqual(await hosts(r, uci), ['laptop 192.168.1.10', 'h3 192.168.1.22', 'tv ']);

	// a delete that finds its section gone (between the check and the call) is done
	form.remove(1, 0);
	r.override = c => (c.method === 'delete' ? { result: [4] } : undefined);
	assert.equal(await form.save(), true);
	r.override = undefined;
});

test('loads: a later load wins, and a row added while loading stays', async () => {
	const r = dhcpRouter();
	// answers held back until released, to finish loads out of order
	const held: (() => void)[] = [];
	let hold = false;
	const ubus = new Ubus({
		url: '/ubus', fetch: async (url, init) => {
			const res = await r.fetch(url, init as RequestInit);
			if (hold) await new Promise<void>(go => held.push(go));
			return res;
		},
	});
	const uci = new Uci(ubus);
	const form = new FormState(uci, dhcpSettings);
	await form.load();
	hold = true;
	const first = form.load(); // the old printer's IP, answered last
	hold = false;
	await new Uci(r.ubus).set('dhcp', 'cfg05fe63', { ip: '192.168.1.11' });
	const row = form.add(1, leasePrefill({ mac: 'aa:bb:cc:00:00:30', ip: '192.168.1.30', hostname: 'laptop' }));
	assert.equal(await form.load(), true);
	held.forEach(go => go());
	assert.equal(await first, false);
	assert.equal(form.state.sections[1].rows[0].values.ip, '192.168.1.11');
	assert.equal(form.state.sections[1].rows[row].values.name, 'laptop');
});

test('reload after a revert: unrelated edits stay, nothing is said to have changed elsewhere', async () => {
	const r = dhcpRouter();
	const uci = new Uci(r.ubus);
	const changes = new Changes(uci);
	const form = new FormState(uci, dnsSettings, { changes });
	await form.load();
	form.change(0, 'cachesize', '500');
	assert.equal(await form.save(), true);
	form.change(0, 'domain', 'home'); // not saved
	await changes.revert();
	await form.load(); // what the screen does when the staged changes go
	const v = form.state.sections[0].rows[0].values;
	assert.deepEqual([v.domain, v.cachesize], ['home', '1000']);
	assert.equal(form.state.notice, undefined);
	assert.ok(form.state.dirty);
});

test('edits made while a Save is under way stay', async () => {
	const form = new FormState(new Uci(dhcpRouter().ubus), dnsSettings);
	await form.load();
	form.change(0, 'cachesize', '500');
	const saving = form.save();
	form.change(0, 'domain', 'home');
	assert.equal(await saving, true);
	const v = form.state.sections[0].rows[0].values;
	assert.deepEqual([v.cachesize, v.domain, form.state.dirty], ['500', 'home', true]);
});

test('a host added by a Save that the user edited meanwhile is that section afterwards', async () => {
	const { r, form } = await threeHosts();
	form.add(1, { name: 'tv', mac: ['aa:bb:cc:00:00:40'] });
	const saving = form.save();
	form.change(1, 'ip', '192.168.1.40', 3);
	assert.equal(await saving, true);
	const rows = form.state.sections[1].rows;
	assert.deepEqual(rows.map(x => [x.values.name, x.name !== undefined]), [['laptop', true], ['h2', true], ['h3', true], ['tv', true]]);
	assert.equal(rows[3].values.ip, '192.168.1.40');
	assert.equal(await form.save(), true);
	assert.equal(r.changes('dhcp').filter(c => c[0] === 'add').length, 1);
});

// --- reloads: this session's own Saves, reverts and applies keep the edits;
// any other change drops them, and nothing is ever staged on another section

const discarded = /These settings were changed on the router \(by someone else or another tab\)\. Your unsaved edits were discarded/;

test('own Save, revert and apply keep the edits, rows in their places and keys', async () => {
	const { r, uci, form } = await threeHosts();
	form.move(1, 2, -1); // h3 above h2
	form.change(1, 'ip', '192.168.1.20', 0); // laptop
	const keys = form.state.sections[1].rows.map(x => x.key);
	// this session stages a change elsewhere (another tab): staged changes grew
	await uci.set('dhcp', form.state.sections[1].rows[2].name!, { leasetime: '1h' });
	await form.load();
	assert.equal(form.state.notice, undefined);
	assert.deepEqual(form.state.sections[1].rows.map(x => x.key), keys);
	assert.deepEqual(form.state.sections[1].rows.map(x => [x.values.name, x.values.ip, x.values.leasetime]),
		[['laptop', '192.168.1.20', ''], ['h3', '192.168.1.12', ''], ['h2', '192.168.1.11', '1h']]);
	// its revert
	await uci.revert('dhcp');
	await form.load();
	assert.equal(form.state.notice, undefined);
	assert.deepEqual(form.state.sections[1].rows.map(x => [x.values.name, x.values.ip, x.values.leasetime]),
		[['laptop', '192.168.1.20', ''], ['h3', '192.168.1.12', ''], ['h2', '192.168.1.11', '']]);
	// its apply (a commit renames the sections after a removed one)
	await uci.delete('dhcp', form.state.sections[1].rows[0].name!);
	await form.load();
	assert.deepEqual(form.state.sections[1].rows.map(x => x.values.name), ['h3', 'h2']);
	form.change(1, 'ip', '192.168.1.32', 0);
	r.commit('dhcp');
	await form.load();
	assert.equal(form.state.notice, undefined);
	assert.equal(await form.save(), true);
	assert.deepEqual(await hosts(r, uci), ['h3 192.168.1.32', 'h2 192.168.1.11']); // and the move
});

// a foreign change after an edit: the edit is dropped and said, and the
// next Save stages nothing
async function foreign(setup: (f: Awaited<ReturnType<typeof threeHosts>>) => void, change: (list: Section[]) => Section[], list?: Section[]) {
	const t = await threeHosts(list);
	setup(t);
	assert.ok(t.form.state.dirty);
	t.r.commit('dhcp', change);
	assert.equal(await t.form.save(), false); // refused: the sections changed
	assert.match(t.form.state.notice ?? '', discarded);
	assert.equal(t.form.state.dirty, false);
	assert.deepEqual(t.r.changes('dhcp'), []);
	return t;
}

test('foreign: h3 deleted and h4 added (it takes h3\'s name): an edit of h3 is dropped, not put on h4', async () => {
	const t = await foreign(({ form }) => form.change(1, 'leasetime', '1h', 2),
		list => [...list.filter(s => s.name !== 'h3'), host('h4', '192.168.1.14')]);
	assert.match(t.form.state.notice!, /“h3”/);
	assert.deepEqual(t.form.state.sections[1].rows.map(x => [x.values.name, x.values.leasetime, x.removed]), [['laptop', '', false], ['h2', '', false], ['h4', '', false]]);
});

test('foreign: removals aren\'t carried onto a host that took the name', async () => {
	await foreign(({ form }) => form.remove(1, 2), list => [...list.filter(s => s.name !== 'h3'), host('h4', '192.168.1.14')]);
	const t = await foreign(({ form }) => form.remove(1, 1),
		list => list.filter(s => s.name !== 'h2').map(s => (s.name === 'h3' ? { ...s, ip: '192.168.1.32' } : s)));
	assert.deepEqual(t.form.state.sections[1].rows.map(x => x.removed), [false, false]);
});

test('foreign: a removal of a host renamed elsewhere is dropped and said', async () => {
	const t = await foreign(({ form }) => form.remove(1, 2), list => list.map(s => (s.name === 'h3' ? { ...s, name: 'h3-tv' } : s)));
	assert.match(t.form.state.notice!, /“h3”/);
});

test('foreign: of two look-alike local names, the other one isn\'t renamed', async () => {
	const name = (ip: string) => ({ '.anonymous': true, '.type': 'domain', '.name': '', name: 'nas', ip });
	const r = dhcpRouter([dnsmasq, name('192.168.1.5'), name('fd00::5')]);
	r.commit('dhcp');
	const form = new FormState(new Uci(r.ubus), dnsSettings);
	await form.load();
	form.change(1, 'name', 'nas4', 0);
	r.commit('dhcp', list => list.filter(s => s.ip !== '192.168.1.5').map(s => (s.ip === 'fd00::5' ? { ...s, ip: 'fd00::6' } : s)));
	assert.equal(await form.save(), false);
	assert.match(form.state.notice ?? '', discarded);
	assert.deepEqual(form.state.sections[1].rows.map(x => x.values.name), ['nas']);
	assert.deepEqual(r.changes('dhcp'), []);
});

test('foreign: with two dnsmasq instances, an edit of the first isn\'t put on the second', async () => {
	const second = { ...dnsmasq, '.name': '', domain: 'guest' };
	const r = dhcpRouter([{ ...dnsmasq, '.name': '' }, second]);
	r.commit('dhcp');
	const form = new FormState(new Uci(r.ubus), dnsSettings);
	await form.load();
	form.change(0, 'cachesize', '500');
	r.commit('dhcp', list => list.slice(1)); // the first one goes
	await form.load();
	assert.match(form.state.notice ?? '', discarded);
	assert.deepEqual([form.state.sections[0].rows[0].values.domain, form.state.sections[0].rows[0].values.cachesize], ['guest', '1000']);
	assert.equal(form.state.dirty, false);
});

test('foreign: a host another session added isn\'t taken for a new row', async () => {
	const t = await foreign(({ form }) => form.add(1, { name: 'tv', mac: ['aa:bb:cc:00:00:40'] }),
		list => [...list, host('tv', '192.168.1.40', 'aa:bb:cc:00:00:40')]);
	assert.deepEqual(t.form.state.sections[1].rows.map(x => [x.values.name, x.name === undefined]),
		[['laptop', false], ['h2', false], ['h3', false], ['tv', false]]);
});

test('foreign: duplicates aren\'t told apart: a removal of one of two identical hosts isn\'t carried onto the other', async () => {
	const t = await foreign(({ form }) => form.remove(1, 1), list => list.filter((_, i) => i !== list.length - 1),
		[host('a', '192.168.1.10'), host('tv', '192.168.1.30'), host('tv', '192.168.1.30')]);
	assert.deepEqual(t.form.state.sections[1].rows.map(x => [x.values.name, x.removed]), [['a', false], ['tv', false]]);
});

// --- two tabs share a session (and its staged changes)

// a second form on the same session, as another tab has
const tab = async (r: ReturnType<typeof dhcpRouter>) => {
	const f = new FormState(new Uci(r.ubus), dhcpSettings);
	await f.load();
	return f;
};

test('tabs: another tab\'s added host isn\'t taken for this tab\'s new row', async () => {
	const { r, uci, form } = await threeHosts();
	form.add(1, { name: 'printer', mac: ['aa:bb:cc:00:00:50'], ip: '192.168.1.50' });
	const other = await tab(r);
	other.add(1, { name: 'phone', mac: ['aa:bb:cc:00:00:60'] });
	assert.equal(await other.save(), true);
	assert.equal(await form.save(), false); // the hosts changed: refused, nothing staged
	const rows = form.state.sections[1].rows;
	assert.deepEqual(rows.map(x => [x.values.name, x.name === undefined]),
		[['laptop', false], ['h2', false], ['h3', false], ['phone', false], ['printer', true]]);
	assert.equal(await form.save(), true);
	assert.deepEqual(await hosts(r, uci), ['laptop 192.168.1.10', 'h2 192.168.1.11', 'h3 192.168.1.12', 'phone ', 'printer 192.168.1.50']);
});

test('tabs: after another tab\'s revert and add, this tab\'s new row is still new', async () => {
	const { r, uci, form } = await threeHosts();
	form.add(1, { name: 'printer', mac: ['aa:bb:cc:00:00:50'] });
	assert.equal(await form.save(), true);
	form.add(1, { name: 'tv', mac: ['aa:bb:cc:00:00:40'] });
	await uci.revert('dhcp'); // another tab
	await form.load();
	assert.equal(form.state.notice, undefined);
	assert.deepEqual(form.state.sections[1].rows.map(x => [x.values.name, x.name === undefined]),
		[['laptop', false], ['h2', false], ['h3', false], ['tv', true]]);
	const other = await tab(r);
	other.add(1, { name: 'phone', mac: ['aa:bb:cc:00:00:60'] });
	assert.equal(await other.save(), true);
	assert.equal(await form.save(), false);
	assert.equal(await form.save(), true);
	assert.deepEqual((await hosts(r, uci)).map(h => h.split(' ')[0]), ['laptop', 'h2', 'h3', 'phone', 'tv']);
});

test('partial save: a lost add answer with another add staged meanwhile is uncertain: edits dropped', async () => {
	const { r, form } = await threeHosts();
	form.add(1, { name: 'tv', mac: ['aa:bb:cc:00:00:40'] });
	form.change(1, 'ip', '192.168.1.20', 0);
	// the add lands but its answer is lost, and another tab adds at the same time
	r.loseReply = 'uci.add';
	r.onCall = c => {
		if (c.method === 'add') r.staged.push(['dhcp', 'add', 'cfg0000ff', 'host']);
	};
	assert.equal(await form.save(), false);
	r.onCall = undefined;
	assert.match(form.state.notice ?? '', /isn't certain what it staged\. Your unsaved edits were discarded/);
	assert.equal(form.state.dirty, false);
});

test('another tab takes over editing: unsaved edits are dropped, and said', async () => {
	const { form } = await threeHosts();
	form.discard('elsewhere'); // nothing to drop: nothing said
	assert.equal(form.state.notice, undefined);
	form.change(1, 'ip', '192.168.1.20', 0);
	form.add(1, { name: 'tv' });
	form.discard('Settings are now edited in another tab');
	assert.deepEqual([form.state.dirty, form.state.notice, form.state.sections[1].rows.length], [false, 'Settings are now edited in another tab', 3]);
});

test('Save holds Apply off until the form shows what it staged', async () => {
	const { r, changes, form } = await threeHosts();
	form.change(1, 'ip', '192.168.1.20', 0);
	const seen: boolean[] = [];
	let staged = false;
	r.onCall = c => {
		if (c.method === 'set') staged = true;
		if (staged && c.method === 'get') seen.push(changes.state.staging);
	};
	assert.equal(await form.save(), true);
	r.onCall = undefined;
	assert.ok(seen.length > 0 && seen.every(Boolean));
	assert.equal(changes.state.staging, false);
});

// --- staged changes that may apply to other entries now

const memory = () => {
	let v: SnapshotData | undefined;
	return { get: () => v, set: (x: SnapshotData | undefined) => void (v = x) };
};

test('staged changes at risk: a commit elsewhere after Save shows before applying, without a reload', async () => {
	const { r, uci } = await threeHosts();
	const snapshots = new StagedSnapshots(memory());
	const form = new FormState(uci, dhcpSettings, { snapshots });
	await form.load();
	form.change(1, 'ip', '192.168.1.22', 2); // h3
	assert.equal(await form.save(), true);
	assert.deepEqual((await snapshots.check(uci)).changed, []); // as saved
	// a second Save (this tab or another) is what the changes are made against now
	form.change(1, 'ip', '192.168.1.21', 1);
	assert.equal(await form.save(), true);
	assert.deepEqual((await snapshots.check(uci)).changed, []);
	assert.equal(form.state.risk, undefined);

	r.commit('dhcp', list => list.filter(s => s.name !== 'laptop')); // the hosts' names shift
	assert.deepEqual((await snapshots.check(uci)).changed, ['dhcp']); // what the bar asks before applying
	await form.load();
	assert.equal(form.state.risk, 'changed');
	await uci.revert('dhcp');
	await form.load();
	assert.equal(form.state.risk, undefined);
	assert.deepEqual((await snapshots.check(uci)).changed, []); // forgotten: nothing staged
});

test('staged changes at risk: another session\'s add next to this session\'s staged add', async () => {
	const { r, uci } = await threeHosts();
	const snapshots = new StagedSnapshots(memory());
	const form = new FormState(uci, dhcpSettings, { snapshots });
	await form.load();
	form.add(1, { name: 'tv', mac: ['aa:bb:cc:00:00:40'] });
	assert.equal(await form.save(), true);
	r.commit('dhcp', list => [...list, host('pc', '192.168.1.41')]);
	assert.deepEqual((await snapshots.check(uci)).changed, ['dhcp']);
});

// --- review: staged add names come back after a revert; snapshots of a
// config are shared by every form that saves to it

test('Apply check: a later Save to the same config doesn\'t hide a commit elsewhere (DHCP, then DNS)', async () => {
	const { r, uci } = await threeHosts();
	const snapshots = new StagedSnapshots(memory());
	const dhcp = new FormState(uci, dhcpSettings, { snapshots });
	await dhcp.load();
	dhcp.change(1, 'ip', '192.168.1.22', 2);
	assert.equal(await dhcp.save(), true);
	r.commit('dhcp', list => list.filter(s => s.name !== 'laptop')); // h3's staged change retargeted
	const dns = new FormState(uci, dnsSettings, { snapshots });
	await dns.load();
	assert.equal(dns.state.risk, 'changed');
	dns.change(0, 'cachesize', '500');
	assert.equal(await dns.save(), true);
	assert.deepEqual((await snapshots.check(uci)).changed, ['dhcp']);
	// and another Save of the first form doesn't either
	await dhcp.load();
	dhcp.change(1, 'name', 'h2b', 1);
	await dhcp.save();
	assert.deepEqual((await snapshots.check(uci)).changed, ['dhcp']);
	// until nothing is staged
	await uci.revert('dhcp');
	await dhcp.load();
	assert.deepEqual((await snapshots.check(uci)).changed, []);
});

test('a saved new host whose add another tab reverted: its edit isn\'t carried onto the host added next under its name', async () => {
	const { r, uci, form } = await threeHosts();
	r.realNames = true;
	form.add(1, { name: 'tv', mac: ['aa:bb:cc:00:00:40'] });
	assert.equal(await form.save(), true);
	const tv = form.state.sections[1].rows[3].name!;
	form.change(1, 'ip', '192.168.1.40', 3); // not saved
	await uci.revert('dhcp'); // another tab
	const other = await tab(r);
	other.add(1, { name: 'phone', mac: ['aa:bb:cc:00:00:60'] });
	assert.equal(await other.save(), true);
	assert.equal(other.state.sections[1].rows[3].name, tv); // the same name
	await form.load();
	assert.match(form.state.notice ?? '', /Your edit of “tv” couldn't be kept/);
	assert.deepEqual(form.state.sections[1].rows[3].values.ip, '');
	assert.equal(form.state.dirty, false);
	// a removal likewise
	form.remove(1, 3);
	await uci.revert('dhcp');
	await other.load();
	other.add(1, { name: 'pc', mac: ['aa:bb:cc:00:00:70'] });
	assert.equal(await other.save(), true);
	await form.load();
	assert.equal(form.state.dirty, false);
	assert.deepEqual(form.state.sections[1].rows.map(x => [x.values.name, x.removed]).at(-1), ['pc', false]);
});

test('a new row\'s added section is forgotten once loaded: a later add under the same name isn\'t taken for it', async () => {
	const { r, uci, form } = await threeHosts();
	r.realNames = true;
	form.add(1, { name: 'tv', mac: ['aa:bb:cc:00:00:40'] });
	form.move(1, 3, -1); // so Save orders after adding
	// the add goes through, then the order fails, and (another tab) everything is reverted
	r.override = c => (c.method === 'order' ? { result: [9] } : undefined);
	r.onCall = c => {
		if (c.method === 'add') r.staged = [];
	};
	assert.equal(await form.save(), false);
	r.override = r.onCall = undefined;
	assert.equal(form.state.sections[1].rows.find(x => x.values.name === 'tv')?.name, undefined); // still new
	const other = await tab(r);
	other.add(1, { name: 'phone', mac: ['aa:bb:cc:00:00:60'] });
	assert.equal(await other.save(), true);
	await form.load();
	const tv = form.state.sections[1].rows.find(x => x.values.name === 'tv');
	assert.equal(tv?.name, undefined);
	assert.ok(form.state.sections[1].rows.some(x => x.values.name === 'phone'));
	assert.equal(await form.save(), true);
	assert.deepEqual((await hosts(r, uci)).map(h => h.split(' ')[0]).sort(), ['h2', 'h3', 'laptop', 'phone', 'tv']);
});

test('an add that didn\'t happen isn\'t taken for another tab\'s add: edits dropped, said', async () => {
	const { r, form } = await threeHosts();
	form.add(1, { name: 'tv', mac: ['aa:bb:cc:00:00:40'] });
	let once = true;
	r.drop = c => {
		if (c.method !== 'add' || !once) return false;
		once = false;
		r.staged.push(['dhcp', 'add', 'cfg0000ff', 'host'], ['dhcp', 'set', 'cfg0000ff', 'name', 'phone']); // another tab
		return true;
	};
	assert.equal(await form.save(), false);
	r.drop = undefined;
	assert.match(form.state.notice ?? '', /isn't certain what it staged/);
	const rows = form.state.sections[1].rows;
	assert.deepEqual(rows.map(x => [x.values.name, x.name]).at(-1), ['phone', 'cfg0000ff']);
	assert.ok(!rows.some(x => x.values.name === 'tv'));
	assert.equal(form.state.dirty, false);
});

test('a load under way when a Save starts doesn\'t take the Save\'s adds: no phantom new row', async () => {
	const r = dhcpRouter();
	const held: (() => void)[] = [];
	let hold = false, added = false, first = true;
	let loading: Promise<boolean> | undefined;
	const ubus = new Ubus({
		url: '/ubus', fetch: async (url, init) => {
			const body = String(init.body);
			const res = await r.fetch(url, init as RequestInit);
			if (hold) await new Promise<void>(go => held.push(go));
			// the Save reads the config after adding: the load under way
			// finishes first (its answers came before the add)
			if (added && first && /"get",\{"config":"dhcp"\}/.test(body)) {
				first = false;
				held.splice(0).forEach(go => go());
				await loading;
			}
			if (body.includes('"add"')) added = true;
			return res;
		},
	});
	const form = new FormState(new Uci(ubus), dhcpSettings, { snapshots: new StagedSnapshots(memory()) });
	await form.load();
	hold = true;
	loading = form.load();
	await new Promise(go => setTimeout(go, 5));
	hold = false;
	form.add(1, { name: 'tv', mac: ['aa:bb:cc:00:00:40'] });
	assert.equal(await form.save(), true);
	await loading;
	const tvs = form.state.sections[1].rows.filter(x => x.values.name === 'tv');
	assert.deepEqual(tvs.map(x => x.name !== undefined), [true]);
	assert.equal(form.state.dirty, false);
});

// --- IPv6 (odhcpd)

const wan6 = { '.anonymous': false, '.type': 'dhcp', '.name': 'wan6', interface: 'wan6', ignore: '1' };
async function ipv6Form(dhcp: Section[] = [dnsmasq, lan, wan, wan6, odhcpd]) {
	const r = uciRouter(Date.now, { dhcp, network: [...network, { '.anonymous': false, '.type': 'interface', '.name': 'wan6', proto: 'dhcpv6', device: '@wan' }] });
	const form = new FormState(new Uci(r.ubus), dhcpSettings);
	await form.load();
	const row = (iface: string) => form.state.sections[0].rows.findIndex(x => x.values.interface === iface);
	const view = (iface: string) => form.state.sections[0].rows[row(iface)];
	const set = (iface: string, values: Record<string, string | string[]>) => {
		for (const [o, x] of Object.entries(values)) {
			form.change(0, o, x, row(iface));
			form.blur(0, o, row(iface));
		}
	};
	return { r, form, view, set };
}

test('IPv6 per interface: RA, DHCPv6 and NDP modes with their options as LuCI shows them', async () => {
	const { r, form, view, set } = await ipv6Form();
	const shown = (iface: string) => view(iface).fields.map(f => f.option).filter(o => !['ignore', 'start', 'limit', 'leasetime', 'dynamicdhcp', 'netmask', 'force', 'dhcp_option', 'dhcp_option_force'].includes(o));
	assert.deepEqual(shown('lan'), ['ra', 'ra_slaac', 'ra_flags', 'ra_default', 'ra_preference', 'dhcpv6_pd_preferred', 'ra_offlink', 'ra_advrouter', 'ra_pref64', 'ra_maxinterval', 'ra_mininterval', 'ra_reachabletime', 'ra_retranstime', 'ra_lifetime', 'ra_mtu', 'ra_hoplimit', 'max_preferred_lifetime', 'max_valid_lifetime', 'dhcpv6', 'dhcpv6_na', 'dhcpv6_assignall', 'dhcpv6_hostidlength', 'dhcpv6_pd', 'dhcpv6_pd_min_len', 'dns', 'dns_service', 'dnr', 'domain', 'ra_dns', 'ntp', 'ndp', 'master']);
	// RA as a hybrid on the master: no RA options; relayed DHCPv6 announces nothing itself
	set('lan', { ra: 'disabled', dhcpv6: 'relay' });
	assert.deepEqual(shown('lan'), ['ra', 'dhcpv6', 'ndp', 'master']);
	set('lan', { ra: 'hybrid' });
	assert.deepEqual(shown('lan'), ['ra', 'ra_slaac', 'ra_flags', 'ra_default', 'dhcpv6_pd_preferred', 'ra_offlink', 'ra_advrouter', 'ra_pref64', 'ra_maxinterval', 'ra_mininterval', 'ra_reachabletime', 'ra_retranstime', 'ra_lifetime', 'ra_mtu', 'ra_hoplimit', 'max_preferred_lifetime', 'max_valid_lifetime', 'dhcpv6', 'dns', 'dns_service', 'dnr', 'domain', 'ra_dns', 'ndp', 'master']);
	// announced DNS servers: the router's own only without them
	set('lan', { dns: ['fd00::53'] });
	assert.ok(!shown('lan').includes('dns_service'));
	set('lan', { dns: ['not an address'] });
	assert.match(view('lan').errors.dns, /^“not an address”: Not an IP address/);
	set('lan', { dns: ['fd00::53'], ra_mtu: '1000' });
	assert.equal(view('lan').errors.ra_mtu, 'At least 1280');
	set('lan', { ra_mtu: '1492' });
	// relaying from the master, wan6
	set('wan6', { master: '1', ra: 'relay', dhcpv6: 'relay', ndp: 'relay' });
	assert.equal(form.state.valid, true);
	assert.equal(view('lan').summary, '192.168.1.100 – 192.168.1.249, 12h leases · IPv6: RA hybrid, DHCPv6 relay');
	assert.equal(view('wan6').summary, 'DHCP off · IPv6: RA relay, DHCPv6 relay, NDP proxy relay, IPv6 master');
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('dhcp'), [
		['set', 'lan', 'ra', 'hybrid'], ['set', 'lan', 'ra_mtu', '1492'], ['set', 'lan', 'dhcpv6', 'relay'], ['remove', 'lan', 'dns'], ['list-add', 'lan', 'dns', 'fd00::53'],
		['set', 'wan6', 'ra', 'relay'], ['set', 'wan6', 'dhcpv6', 'relay'], ['set', 'wan6', 'ndp', 'relay'], ['set', 'wan6', 'master', '1'],
	]);
});

test('odhcpd\'s RA timers, lifetimes, NAT64, DNR, domains, NTP and NDP proxy options, checked as LuCI and odhcpd take them', async () => {
	const { r, form, view, set } = await ipv6Form();
	const errors = (iface: string, values: Record<string, string | string[]>) => { set(iface, values); return view(iface).errors; };
	assert.equal(errors('lan', { ra_pref64: '64:ff9b::/64' }).ra_pref64, undefined);
	assert.equal(errors('lan', { ra_pref64: '64:ff9b::/80' }).ra_pref64, 'PREF64 takes a /32, /40, /48, /56, /64 or /96');
	assert.equal(errors('lan', { ra_pref64: '10.0.0.0/8' }).ra_pref64, 'Not an IPv6 prefix (e.g. 64:ff9b::/96)');
	assert.equal(errors('lan', { ra_pref64: '64:ff9b::/96', ra_lifetime: '9001' }).ra_lifetime, 'At most 9000');
	assert.equal(errors('lan', { ra_lifetime: '1800', ra_hoplimit: '256' }).ra_hoplimit, 'At most 255');
	assert.equal(errors('lan', { ra_hoplimit: '64', ra_retranstime: '60001' }).ra_retranstime, 'At most 60000');
	assert.equal(errors('lan', { ra_retranstime: '', max_preferred_lifetime: '3x' }).max_preferred_lifetime, 'Not a time (e.g. 45m, 3h or 7d)');
	assert.ok(view('lan').fields.find(f => f.option === 'max_valid_lifetime')!.suggestions!.some(([v]) => v === '7d'));
	assert.match(errors('lan', { max_preferred_lifetime: '3h', dnr: ['dns.example.com'] }).dnr, /Starts with a priority/);
	assert.match(errors('lan', { dnr: ['100 dns.example.com 2001:db8::53,nope'] }).dnr, /Not an address list: 2001:db8::53,nope/);
	assert.match(errors('lan', { dnr: ['100 dns.example.com alpn=dot 10.0.0.1'] }).dnr, /Not an address list/);
	assert.equal(errors('lan', { dnr: ['100 dns.example.com 2001:db8::53,192.168.1.53 alpn=doq port=853', '10 old.example.com _lifetime=0'] }).dnr, undefined);
	assert.match(errors('lan', { domain: ['not a domain'] }).domain, /Not a valid host name/);
	assert.match(errors('lan', { domain: ['lan', 'home.arpa'], ntp: ['-bad-'] }).ntp, /Not a host name or IP address/);
	set('lan', { ntp: ['fd00::123', 'pool.ntp.org'] });
	// hints: RFC 4861's interval bounds, a lifetime under the interval, preferred over valid, P without PD
	set('lan', { ra_maxinterval: '2000' });
	assert.equal(view('lan').hints.ra_maxinterval, 'Between 4 and 1800 seconds: odhcpd keeps it in there');
	set('lan', { ra_maxinterval: '400', ra_mininterval: '350' });
	assert.equal(view('lan').hints.ra_mininterval, 'Between 3 seconds and 3/4 of the max interval (300): odhcpd keeps it in there');
	set('lan', { ra_mininterval: '120', ra_lifetime: '300' });
	assert.equal(view('lan').hints.ra_lifetime, 'Shorter than the max interval (400 s): devices may drop the router between advertisements');
	assert.match(view('lan').hints.max_preferred_lifetime, /^Longer than the valid lifetime/);
	set('lan', { ra_lifetime: '1800', max_valid_lifetime: '1d', dhcpv6_pd_preferred: '1', dhcpv6_pd: '0' });
	assert.equal(view('lan').hints.dhcpv6_pd_preferred, 'Needs the DHCPv6 server with prefix delegation on');
	assert.ok(!view('lan').fields.some(f => f.option === 'dhcpv6_pd_min_len'));
	set('lan', { dhcpv6_pd: '1', dhcpv6_pd_min_len: '65' });
	assert.equal(view('lan').errors.dhcpv6_pd_min_len, 'At most 64');
	set('lan', { dhcpv6_pd_min_len: '60' });
	assert.deepEqual(view('lan').hints, {});
	// NDP proxy: routes learned unless off; slave only off the master
	set('lan', { ndp: 'relay', ndproxy_routing: '0', ndproxy_slave: '1' });
	set('wan6', { master: '1', ndp: 'relay' });
	assert.ok(view('wan6').fields.some(f => f.option === 'ndproxy_routing'));
	assert.ok(!view('wan6').fields.some(f => f.option === 'ndproxy_slave'));
	assert.equal(form.state.valid, true);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('dhcp'), [
		['set', 'lan', 'dhcpv6_pd_preferred', '1'], ['set', 'lan', 'ra_pref64', '64:ff9b::/96'], ['set', 'lan', 'ra_maxinterval', '400'], ['set', 'lan', 'ra_mininterval', '120'],
		['set', 'lan', 'ra_lifetime', '1800'], ['set', 'lan', 'ra_hoplimit', '64'], ['set', 'lan', 'max_preferred_lifetime', '3h'], ['set', 'lan', 'max_valid_lifetime', '1d'],
		['set', 'lan', 'dhcpv6_pd_min_len', '60'],
		['remove', 'lan', 'dnr'], ['list-add', 'lan', 'dnr', '100 dns.example.com 2001:db8::53,192.168.1.53 alpn=doq port=853'], ['list-add', 'lan', 'dnr', '10 old.example.com _lifetime=0'],
		['remove', 'lan', 'domain'], ['list-add', 'lan', 'domain', 'lan'], ['list-add', 'lan', 'domain', 'home.arpa'],
		['remove', 'lan', 'ntp'], ['list-add', 'lan', 'ntp', 'fd00::123'], ['list-add', 'lan', 'ntp', 'pool.ntp.org'],
		['set', 'lan', 'ndp', 'relay'], ['set', 'lan', 'ndproxy_routing', '0'], ['set', 'lan', 'ndproxy_slave', '1'],
		['set', 'wan6', 'ndp', 'relay'], ['set', 'wan6', 'master', '1'],
	]);
});

test('odhcpd\'s DHCPv6 addresses (IA_NA, every prefix, host ID length) and RA\'s DNS, L and R flags', async () => {
	const { r, form, view, set } = await ipv6Form();
	const shown = (o: string) => view('lan').fields.some(f => f.option === o);
	set('lan', { dhcpv6_hostidlength: '11' });
	assert.equal(view('lan').errors.dhcpv6_hostidlength, 'At least 12');
	set('lan', { dhcpv6_hostidlength: '65' });
	assert.equal(view('lan').errors.dhcpv6_hostidlength, 'At most 64');
	set('lan', { dhcpv6_hostidlength: '32', dhcpv6_assignall: '0' });
	// no addresses by DHCPv6: their options go
	set('lan', { dhcpv6_na: '0' });
	assert.ok(!shown('dhcpv6_assignall') && !shown('dhcpv6_hostidlength'));
	set('lan', { ra_slaac: '0' });
	assert.equal(view('lan').hints.dhcpv6_na, 'With SLAAC off too, devices get no IPv6 address here');
	set('lan', { ra_slaac: '1', dhcpv6_na: '1', ra_offlink: '1', ra_advrouter: '1', ra_dns: '0' });
	assert.deepEqual(view('lan').hints, {});
	// M with no addresses by DHCPv6: devices ask for what it won't give
	set('lan', { dhcpv6_na: '0' });
	assert.equal(view('lan').hints.ra_flags, 'M sends devices to ask DHCPv6 for addresses, which it won\'t give here');
	set('lan', { ra_flags: ['other-config'] });
	assert.equal(view('lan').hints.ra_flags, undefined);
	set('lan', { ra_flags: ['managed-config', 'other-config'], dhcpv6_na: '1' });
	assert.equal(view('lan').hints.ra_flags, undefined);
	// RA's DNS off and DHCPv6 off: devices learn of none
	set('lan', { dhcpv6: 'disabled' });
	assert.equal(view('lan').hints.ra_dns, 'With DHCPv6 off too, devices learn of no DNS server here');
	assert.ok(!shown('dhcpv6_na'));
	// DNR in the RAs says where DNS is, whatever ra_dns is
	set('lan', { dnr: ['1 dns.example.net'] });
	assert.equal(view('lan').hints.ra_dns, undefined);
	set('lan', { dnr: [] });
	// switching from relay to server with ra_dns off shows it
	set('lan', { ra: 'relay' });
	assert.equal(view('lan').hints.ra_dns, undefined);
	set('lan', { ra: 'server' });
	assert.equal(view('lan').hints.ra_dns, 'With DHCPv6 off too, devices learn of no DNS server here');
	set('lan', { dhcpv6: 'server' });
	// relayed RAs: none of them
	set('lan', { ra: 'relay' });
	assert.ok(!['ra_offlink', 'ra_advrouter', 'ra_dns'].some(shown));
	set('lan', { ra: 'server' });
	assert.equal(form.state.valid, true);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('dhcp'), [
		['set', 'lan', 'ra_offlink', '1'], ['set', 'lan', 'ra_advrouter', '1'], ['set', 'lan', 'dhcpv6_assignall', '0'], ['set', 'lan', 'dhcpv6_hostidlength', '32'], ['set', 'lan', 'ra_dns', '0'],
	]);
});

test('RA flags: other-config when unset, none when all are off', async () => {
	const { r, form, view, set } = await ipv6Form([dnsmasq, { ...lan, ra_flags: undefined }, wan]);
	assert.deepEqual(view('lan').values.ra_flags, ['other-config']);
	assert.deepEqual(view('lan').fields.find(f => f.option === 'ra_flags')!.choices!.map(([c]) => c), ['managed-config', 'other-config', 'home-agent']);
	set('lan', { ra_flags: [] });
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('dhcp'), [['remove', 'lan', 'ra_flags'], ['list-add', 'lan', 'ra_flags', 'none']]);
	r.commit('dhcp');
	await form.load();
	assert.deepEqual(view('lan').values.ra_flags, []);
	assert.equal(form.state.dirty, false);
	set('lan', { ra_flags: ['managed-config', 'other-config'] });
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('dhcp'), [['remove', 'lan', 'ra_flags'], ['list-add', 'lan', 'ra_flags', 'managed-config'], ['list-add', 'lan', 'ra_flags', 'other-config']]);
});

test('IPv6 modes LuCI refuses: a server on the master or an uplink, two masters', async () => {
	const { form, view, set } = await ipv6Form();
	set('wan6', { ra: 'server' });
	assert.equal(view('wan6').errors.ra, 'wan6 is an uplink (dhcpv6): no server there, hybrid or relay');
	set('wan6', { ra: 'hybrid' });
	// the master switched on where RA and DHCPv6 serve: said at the master; a server picked on the master: there
	set('lan', { master: '1' });
	assert.equal(view('lan').errors.master, 'The designated master doesn\'t serve: set RA and DHCPv6 to hybrid or relay');
	set('lan', { ra: 'hybrid' });
	set('lan', { dhcpv6: 'relay' });
	assert.equal(view('lan').errors.master, undefined);
	set('lan', { dhcpv6: 'server' });
	assert.match(view('lan').errors.master, /^The designated master doesn't serve/);
	set('lan', { master: '0' });
	set('wan6', { master: '1' });
	set('wan', { master: '1' });
	assert.equal(view('wan').errors.master, 'wan6 is the designated master already');
	assert.equal(await form.save(), false);
	set('wan', { master: '0' });
	assert.equal(form.state.valid, true);
	// as loaded, a server on the uplink isn't held against other edits
	const loaded = await ipv6Form([dnsmasq, lan, wan, { ...wan6, ra: 'server' }]);
	loaded.set('wan6', { ndp: 'hybrid' });
	assert.equal(loaded.form.state.valid, true);
	// a master that serves as loaded: a server picked anew on it is said there
	const master = await ipv6Form([dnsmasq, { ...lan, master: '1', ra: 'hybrid' }, wan]);
	master.set('lan', { ra: 'server' });
	assert.equal(master.view('lan').errors.ra, 'The designated master doesn\'t serve: hybrid or relay');
});

test('IPv6 hints: relaying without a master, flags that don\'t match DHCPv6, no address source', async () => {
	const { form, view, set } = await ipv6Form();
	set('lan', { ra: 'relay' });
	assert.equal(view('lan').hints.ra, 'Relaying needs a designated master interface (the uplink, e.g. wan6): there\'s none');
	set('wan6', { master: '1' });
	assert.equal(view('lan').hints.ra, undefined);
	set('lan', { ra: 'server', ra_flags: [] });
	assert.equal(view('lan').hints.ra_flags, 'Without M or O, devices don\'t ask the DHCPv6 server');
	set('lan', { dhcpv6: 'disabled', ra_flags: ['managed-config'] });
	assert.equal(view('lan').hints.ra_flags, 'M sends devices to a DHCPv6 server, and it\'s off here');
	set('lan', { ra_flags: [], ra_slaac: '0' });
	assert.equal(view('lan').hints.ra_slaac, 'With DHCPv6 off too, devices get no IPv6 address here');
	// hybrid off the master serves too
	set('lan', { ra: 'hybrid', ra_slaac: '0' });
	assert.equal(view('lan').hints.ra_slaac, 'With DHCPv6 off too, devices get no IPv6 address here');
	set('lan', { ra: 'disabled', dhcpv6: 'server' });
	assert.match(view('lan').hints.dhcpv6, /^Devices learn of the DHCPv6 server from router advertisements, which are off/);
	// hints don't block
	assert.equal(form.state.valid, true);
});

test('IPv6 modes say what hybrid does on the master, and that DHCP off leaves them', async () => {
	const { view, set } = await ipv6Form();
	const label = (iface: string, o: string) => view(iface).fields.find(f => f.option === o)!.choices!.find(([m]) => m === 'hybrid')![1];
	assert.equal(label('lan', 'ra'), 'Hybrid (relay if the master is up, else server)');
	assert.equal(label('lan', 'ndp'), 'Hybrid (relay if the master is up, else off)');
	set('wan6', { master: '1' });
	for (const o of ['ra', 'dhcpv6', 'ndp']) assert.equal(label('wan6', o), 'Hybrid (relay if an upstream prefix is present, else off)');
	assert.match(view('lan').fields.find(f => f.option === 'ra')!.help!, /by odhcpd also with DHCP \(IPv4\) off/);
	assert.match(view('lan').fields.find(f => f.option === 'ignore')!.help!, /Stops DHCP for IPv4.*their own settings/);
});

test('make static (both clients): the lease\'s static lease, or a new one from it; an interface\'s server', async () => {
	const form = new FormState(new Uci(dhcpRouter().ubus), dhcpSettings);
	await form.load();
	const hosts = () => form.state.sections[DHCP.hosts].rows;
	// has one (any of its MACs, any case): that row
	assert.equal(makeStatic(form, { mac: 'aa:bb:cc:00:00:21', ip: '192.168.1.99' }), hosts()[1].key);
	assert.equal(form.state.dirty, false);
	const key = makeStatic(form, { mac: 'aa:bb:cc:00:00:30', ip: '192.168.1.30', hostname: 'laptop' });
	assert.equal(key, hosts()[2].key);
	assert.deepEqual([hosts()[2].values.name, hosts()[2].values.ip, hosts()[2].name], ['laptop', '192.168.1.30', undefined]);
	assert.equal(serverRowKey(form.state, 'lan'), form.state.sections[DHCP.servers].rows[0].key);
	assert.equal(serverRowKey(form.state, 'guest'), undefined);
});

test('every field the DHCP page offers is one the form checks allow (uci-forms\' ALLOWED)', () => {
	for (const section of dhcpSettings.sections) {
		if (!('type' in section)) continue;
		const allowed = ALLOWED[section.type!];
		assert.ok(allowed, `${section.type} has an entry`);
		for (const f of section.fields) assert.ok(f.option in allowed, `${section.type}.${f.option} is allowed`);
	}
});

// --- DHCPv6 leases, static leases by DUID, the server's own options,
// setting a server up and removing one

test('validators: DUIDs with an IAID, IPv6 tokens, DHCP options as LuCI, odhcpd and dnsmasq take them', () => {
	ok(v.duidIaid, '000100012c4f7a1b3c22fb112233', '00030001aabbccddeeff', '000100012C4F7A1B3C22FB112233%1', '00030001aabbccddeeff%0a1b2c3d');
	bad(v.duidIaid, '0003000aabbccddeeff', '00:03:00:01:aa:bb:cc:dd:ee:ff', '00030001aabbccddeef', '00030001aabbccddeeff%', '00030001aabbccddeeff%123456789',
		'00030001aabbccddeeff%1%2', '00030001aabbccddeeff%xy', 'a'.repeat(262));
	ok(v.hostToken, '01', '01a3', '7fffffffffffffff', 'BEEF', 'ffffffffffffff');
	// (dnsmasq's init script reads 16 digits from 8 on as negative numbers)
	bad(v.hostToken, '1a3', '', '0x1a3', 'ffffffffffffffffff', '::1a3', 'ffffffffffffffff', '8000000000000000');
});

// each as `dnsmasq --test` (2.93, OpenWrt's: no DHCPv6) takes it after the
// init script's "lan," in a conf file
test('validators: DHCP options as dnsmasq reads them, so it starts', () => {
	ok(v.dhcpOption, '6,192.168.1.53', '3', 'option:dns-server,192.168.1.53,192.168.1.54', 'option:router', '42,0.0.0.0', 'tag:lan,6,1.1.1.1',
		'encap:175,190,user', 'vendor:MSFT,2,1i', 'vi-encap:2,1,foo', '252,"http://wpad/wpad.dat"', 'lan,3,192.168.1.1', 'net:lan,6,1.1.1.1', 'set:lan,6,1.1.1.1',
		'tag:!known,6,1.1.1.1', '6, 192.168.1.53', ' 6,192.168.1.53', 'option:DNS-Server,1.1.1.1', 'option:mtu,1400', '12,foo', 'option:domain-search,lan,example.com',
		'option:classless-static-route,10.0.0.0/8,192.168.1.1', '121,10.0.0.0/8,192.168.1.1', '33,10.0.0.1,192.168.1.1', '6,10.0.0.0/8', 'option:tftp-server,192.168.1.2',
		'66,foo bar', '1,255.255.255.0', '60,foo', 'option:T1,1h', '58,abc', 'option:sip-server,1.2.3.4', 'option:sip-server,sip.example.com', 'option:ntp-server,0.0.0.0',
		'option:ip-forward-enable,1');
	// dnsmasq refuses all of these but 0 and 300 (out of range here)
	bad(v.dhcpOption, '', 'option6:23,[fd00::53]', 'option:dns-sever,1.1.1.1', 'option:6,1.1.1.1', '6,foo', '6,192.168.1.53,foo', 'dns-server,1.1.1.1', '0,1.2.3.4',
		'300,1', '255,x', 'option:,1', 'tag:lan', '6 192.168.1.53', '6,', 'option:hostname,foo', 'option:broadcast,1.2.3.4', '28,foo', '6,/x', '6,1.2.3', '6,1.2.3.4.5',
		'6,1.2.3.256', '6,1.1.1.1#53', 'option:x,1', 'option:router,', `6,${Array(64).fill('1.1.1.1').join(',')}`, `66,${'a'.repeat(256)}`);
	assert.match(v.dhcpOption('option6:23,[fd00::53]')!, /no DHCPv6/);
	assert.match(v.dhcpOption('option:dns-sever,1.1.1.1')!, /Not an option dnsmasq knows: dns-sever/);
	assert.match(v.dhcpOption('6,192.168.1.53,foo')!, /Not an IPv4 address: “foo”/);
});

test('leases: a DHCPv4 client\'s DUID and IAID (RFC 4361\'s client id, odhcpd\'s), odhcpd\'s never', () => {
	const file = '1791858275 3c:22:fb:11:22:33 192.168.1.142 laptop ff:0c:1a:2b:3c:00:01:00:01:2c:4f:7a:1b:3c:22:fb:11:22:33\n1791858275 3c:22:fb:11:22:34 192.168.1.143 * 01:3c:22:fb:11:22:34';
	assert.deepEqual(parseLeaseFile(file, 1791858000).map(l => [l.duid, l.iaid]), [['000100012c4f7a1b3c22fb112233', 'c1a2b3c'], [undefined, undefined]]);
	assert.deepEqual(parseOdhcpdLeases({ device: { 'br-lan': { leases: [
		{ mac: '3c22fb112233', address: '192.168.1.142', valid: 4294967295, duid: '000100012C4F7A1B3C22FB112233', iaid: 202005308 },
		{ mac: '3c22fb112234', address: '192.168.1.143', valid: 60 },
	] } } }).map(l => [l.duid, l.iaid, l.expires]), [['000100012c4f7a1b3c22fb112233', 'c0a5b3c', undefined], [undefined, undefined, 60]]);
});

// odhcpd's dhcp ipv6leases, as its ubus.c answers (dhcpv6_blobmsg_ia_addr)
const ODHCPD6 = { device: { 'br-lan': { leases: [
	{
		duid: '000100012c4f7a1b3c22fb112233', iaid: 202005308, hostname: 'laptop', 'accept-reconf': false, assigned: 419, flags: ['bound'],
		'ipv6-addr': [{ address: 'fd00:db8:d::1a3', 'preferred-lifetime': 3600, 'valid-lifetime': 7200 }, { address: '2001:db8:1::1a3', 'preferred-lifetime': 3600, 'valid-lifetime': 7200 }], valid: 43000,
	},
	{
		duid: '00030001020000000001', iaid: 1, hostname: '', 'accept-reconf': false, assigned: 3, flags: ['bound', 'static'],
		'ipv6-prefix': [{ address: 'fd00:db8:d:30::', 'preferred-lifetime': 3600, 'valid-lifetime': 7200, 'prefix-length': 62 }], valid: 4294967295,
	},
] }, 'br-guest': { leases: [] } } };

test('DHCPv6 leases: dnsmasq\'s file (decimal IAIDs, one line an address), odhcpd\'s ubus (addresses or prefixes); one in both is odhcpd\'s', () => {
	const file = [
		'1791858275 3c:22:fb:11:22:33 192.168.1.142 laptop *',
		'duid 00:01:00:01:2e:a0:00:00:02:00:5e:00:00:01',
		'1791858275 202005308 fd00:db8:d::1a3 laptop 00:01:00:01:2c:4f:7a:1b:3c:22:fb:11:22:33',
		'1791858275 202005308 fd00:db8:d::2b4 laptop 00:01:00:01:2c:4f:7a:1b:3c:22:fb:11:22:33',
		'0 T7 fd00:db8:d::99 * 00:03:00:01:02:00:00:00:00:02',
	].join('\n');
	assert.deepEqual(parseLeaseFile6(file, 1791858000), [
		{ duid: '000100012c4f7a1b3c22fb112233', iaid: 'c0a5b3c', addresses: ['fd00:db8:d::1a3', 'fd00:db8:d::2b4'], hostname: 'laptop', expires: 275, hostid: '01a3' },
		{ duid: '00030001020000000002', iaid: '7', addresses: ['fd00:db8:d::99'], temporary: true, hostname: undefined, expires: undefined, hostid: '99' },
	]);
	assert.equal(parseLeaseFile(file, 1791858000).length, 1); // none of them an IPv4 lease
	assert.deepEqual(parseOdhcpd6Leases(ODHCPD6), [
		{ duid: '000100012c4f7a1b3c22fb112233', iaid: 'c0a5b3c', addresses: ['fd00:db8:d::1a3', '2001:db8:1::1a3'], iface: 'br-lan', hostname: 'laptop', expires: 43000, hostid: '01a3' },
		{ duid: '00030001020000000001', iaid: '1', addresses: ['fd00:db8:d:30::/62'], iface: 'br-lan', hostname: undefined, expires: undefined, prefix: true, static: true },
	]);
	assert.equal(hostidOf('fd00::'), undefined);
	assert.equal(hostidOf('2001:db8::1:0:0:1a3'), '010000000001a3');

	const okFile = { ok: true, data: { data: file } } as const;
	const missing = { ok: false, error: { notFound: true } } as any;
	const both = parseLeases6([okFile, { ok: true, data: ODHCPD6 } as any], 1791858000 * 1000);
	assert.equal(both.status, 'ok');
	assert.deepEqual(both.status === 'ok' && both.data.map(l => [l.hostname, l.iaid, l.addresses.length]), [['laptop', 'c0a5b3c', 2], [undefined, '1', 1], [undefined, '7', 1]]);
	const rows = both.status === 'ok' ? lease6Rows(both.data) : [];
	assert.deepEqual(rows.map(r => r.cells.addresses), ['fd00:db8:d::1a3, 2001:db8:1::1a3', 'Delegated: fd00:db8:d:30::/62', 'Temporary: fd00:db8:d::99']);
	assert.deepEqual(parseLeases6([okFile, missing], 0).status, 'ok');
	// no DHCPv6 server: odhcpd not there, no DHCPv6 line in dnsmasq's file (or no file)
	assert.deepEqual(parseLeases6([{ ok: true, data: { data: '1 aa:bb:cc:dd:ee:ff 10.0.0.2 * *' } } as any, missing], 0), { status: 'unavailable', reason: 'no DHCPv6 server' });
	assert.deepEqual(parseLeases6([missing, missing], 0), { status: 'unavailable', reason: 'no DHCPv6 server' });
	// dnsmasq's server DUID and no lease yet: it serves DHCPv6, none asked
	assert.deepEqual(parseLeases6([{ ok: true, data: { data: '1 aa:bb:cc:dd:ee:ff 10.0.0.2 * *\nduid 00:01:00:01:2e:a0:00:00:02:00:5e:00:00:01\n' } } as any, missing], 0), { status: 'ok', data: [] });
});

test('DHCPv6 leases: one key for an identity association, by device, DUID, IAID and kind', () => {
	const l = { duid: '00030001020000000002', iaid: '7', addresses: ['fd00::7'] };
	assert.equal(lease6Key(l), '00030001020000000002%7');
	assert.equal(lease6Key({ ...l, temporary: true }), '00030001020000000002%T7');
	assert.equal(lease6Key({ ...l, prefix: true, iface: 'br-lan' }), 'br-lan/00030001020000000002%7/pd');
	// the same DUID and IAID on two interfaces (odhcpd): both listed
	const both = parseLeases6([{ ok: false, error: { notFound: true } } as any, { ok: true, data: { device: {
		'br-lan': { leases: [{ duid: '00030001020000000002', iaid: 7, 'ipv6-addr': [{ address: 'fd00:1::7' }], valid: 60 }] },
		'br-guest': { leases: [{ duid: '00030001020000000002', iaid: 7, 'ipv6-addr': [{ address: 'fd00:2::7' }], valid: 60 }] },
	} } } as any], 0);
	assert.deepEqual(both.status === 'ok' && lease6Rows(both.data).map(r => r.key), ['br-guest/00030001020000000002%7', 'br-lan/00030001020000000002%7']);
	// dnsmasq's temporary and permanent addresses of one IAID: apart
	const file = '0 7 fd00::7 * 00:03:00:01:02:00:00:00:00:02\n0 T7 fd00::99 * 00:03:00:01:02:00:00:00:00:02';
	assert.deepEqual(parseLeaseFile6(file, 0).map(x => [x.addresses, !!x.temporary]), [[['fd00::7'], false], [['fd00::99'], true]]);
	// a temporary address is never made static; one odhcpd serves by a static
	// lease the page doesn't find is static all the same
	assert.deepEqual(staticLease6Action({ temporary: true }, -1, true), {});
	assert.deepEqual(staticLease6Action({ static: true }, -1, true), { text: 'static' });
	assert.deepEqual(staticLease6Action({ static: true }, 0, true), { button: 'Edit static lease' });
	assert.deepEqual(staticLease6Action({}, -1, true), { button: 'Make static' });
});

test('DHCPv6 make static: a host static by the MAC address in its DUID (as odhcpd matches it) opens with the DUID added', async () => {
	const r = dhcpRouter();
	const form = new FormState(new Uci(r.ubus), dhcpSettings);
	await form.load();
	const hosts = () => form.state.sections[DHCP.hosts].rows;
	assert.equal(duidMac('00030001aabbcc000010'), 'aa:bb:cc:00:00:10');
	assert.equal(duidMac('000100012c4f7a1baabbcc000020'), 'aa:bb:cc:00:00:20');
	assert.equal(duidMac('00020000ab11aabbcc000010'), undefined);
	assert.equal(duidMac('00030001aabbcc00001011'), undefined);
	// printer's MAC (DUID-LL), nas's second one (DUID-LLT)
	assert.equal(hostRowForLease6(hosts(), { duid: '00030001aabbcc000010' }), 0);
	assert.equal(hostRowForLease6(hosts(), { duid: '000100012c4f7a1baabbcc000021' }), 1);
	assert.equal(makeStatic6(form, { duid: '00030001aabbcc000010', hostid: '10', hostname: 'printer' }), hosts()[0].key);
	assert.equal(hosts().length, 2);
	assert.deepEqual(hosts()[0].values.duid, ['00030001aabbcc000010']);
	assert.ok(form.state.valid);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('dhcp'), [['remove', 'cfg05fe63', 'duid'], ['list-add', 'cfg05fe63', 'duid', '00030001aabbcc000010']]);
	// a token the init script can't read isn't taken from the address
	assert.deepEqual(lease6Prefill({ duid: '00020000ab11aabbcc000010', hostid: 'f0000000000001a3' }), { duid: ['00020000ab11aabbcc000010'], name: '' });
});

test('a server\'s name isn\'t another DHCP section\'s; static leases only: the range\'s start counts, its end not', async () => {
	const tag = { '.anonymous': false, '.type': 'tag', '.name': 'guest', dhcp_option: ['6,1.1.1.1'] };
	const r = uciRouter(Date.now, { dhcp: [dnsmasq, lan, wan, odhcpd, tag, printer], network });
	const form = new FormState(new Uci(r.ubus), dhcpSettings);
	await form.load();
	const row = setUpServer(form, 'guest');
	form.blur(DHCP.servers, NAME, row);
	assert.match(form.state.sections[DHCP.servers].rows[row].errors[NAME], /a tag section named guest already/);
	form.remove(DHCP.servers, row);
	const lanRow = () => form.state.sections[DHCP.servers].rows[0];
	form.change(DHCP.servers, 'limit', '200', 0);
	form.blur(DHCP.servers, 'limit', 0);
	assert.match(lanRow().errors.limit ?? '', /past/);
	form.change(DHCP.servers, 'dynamicdhcp', '0', 0);
	assert.equal(lanRow().errors.limit, undefined);
	assert.ok(form.state.valid);
	form.change(DHCP.servers, 'start', '300', 0);
	form.blur(DHCP.servers, 'start', 0);
	assert.match(lanRow().errors.start ?? '', /Outside/);
	form.change(DHCP.servers, 'start', '100', 0);
	// two static leases with one name: said, not refused
	const h = form.add(DHCP.hosts, { name: 'Printer', mac: ['aa:bb:cc:00:00:99'] });
	assert.match(form.state.sections[DHCP.hosts].rows[h].hints.name ?? '', /Another static lease has this name/);
});

test('static leases by DUID: an IPv6 token, no MAC needed; a DUID once; make static from a DHCPv6 lease', async () => {
	const r = dhcpRouter();
	const form = new FormState(new Uci(r.ubus), dhcpSettings);
	await form.load();
	const hosts = () => form.state.sections[DHCP.hosts].rows;
	assert.deepEqual(lease6Prefill({ duid: '000100012c4f7a1b3c22fb112233', hostid: '01a3', hostname: 'laptop' }), { duid: ['000100012c4f7a1b3c22fb112233'], hostid: '01a3', name: 'laptop' });
	const key = makeStatic6(form, { duid: '000100012c4f7a1b3c22fb112233', hostid: '01a3', hostname: 'laptop' });
	assert.equal(key, hosts()[2].key);
	assert.deepEqual(hosts()[2].errors, {});
	assert.ok(form.state.valid);
	assert.equal(hosts()[2].title, 'laptop');
	// its static lease from then on, also with an IAID
	assert.equal(makeStatic6(form, { duid: '000100012C4F7A1B3C22FB112233' }), key);
	assert.equal(hostRowForDuid([{ values: { duid: ['000100012c4f7a1b3c22fb112233%c0a5b3c'] } }], '000100012c4f7a1b3c22fb112233'), 0);
	assert.equal(hostRowForDuid([{ values: { duid: ['000100012c4f7a1b3c22fb112233'] }, removed: true }], '000100012c4f7a1b3c22fb112233'), -1);
	// the same DUID on another
	const row = form.add(DHCP.hosts, { duid: ['000100012C4F7A1B3C22FB112233'] });
	form.change(DHCP.hosts, 'name', 'other', row);
	form.blur(DHCP.hosts, 'duid', row);
	assert.match(hosts()[row].errors.duid, /000100012c4f7a1b3c22fb112233 already has a static lease/);
	form.remove(DHCP.hosts, row);
	form.change(DHCP.hosts, 'hostid', '1a3', 2);
	form.blur(DHCP.hosts, 'hostid', 2);
	assert.match(hosts()[2].errors.hostid, /Not an IPv6 token/);
	form.change(DHCP.hosts, 'hostid', '01a3', 2);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('dhcp'), [
		['add', 'cfg000001', 'host'], ['set', 'cfg000001', 'name', 'laptop'], ['remove', 'cfg000001', 'duid'], ['list-add', 'cfg000001', 'duid', '000100012c4f7a1b3c22fb112233'],
		['set', 'cfg000001', 'hostid', '01a3'], ['set', 'cfg000001', 'dns', '1'],
	]);
});

test('a server\'s own options: dynamic DHCP (odhcpd\'s too, so also with DHCP off), netmask, force, DHCP options', async () => {
	const r = dhcpRouter();
	const form = new FormState(new Uci(r.ubus), dhcpSettings);
	await form.load();
	const lan = () => form.state.sections[DHCP.servers].rows[0];
	form.change(DHCP.servers, 'dynamicdhcp', '0', 0);
	form.change(DHCP.servers, 'netmask', '255.255.0.255', 0);
	form.blur(DHCP.servers, 'netmask', 0);
	assert.match(lan().errors.netmask, /netmask/i);
	form.change(DHCP.servers, 'netmask', '255.255.255.128', 0);
	form.change(DHCP.servers, 'force', '1', 0);
	form.change(DHCP.servers, 'dhcp_option', ['dns-server,1.1.1.1'], 0);
	form.blur(DHCP.servers, 'dhcp_option', 0);
	assert.match(lan().errors.dhcp_option, /Not a DHCP option/);
	form.change(DHCP.servers, 'dhcp_option', ['6,192.168.1.53', 'option:domain-search,lan'], 0);
	form.change(DHCP.servers, 'dhcp_option_force', ['option:mtu,1400'], 0);
	assert.ok(form.state.valid);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('dhcp'), [
		['set', 'lan', 'dynamicdhcp', '0'], ['set', 'lan', 'netmask', '255.255.255.128'], ['set', 'lan', 'force', '1'],
		['remove', 'lan', 'dhcp_option'], ['list-add', 'lan', 'dhcp_option', '6,192.168.1.53'], ['list-add', 'lan', 'dhcp_option', 'option:domain-search,lan'],
		['remove', 'lan', 'dhcp_option_force'], ['list-add', 'lan', 'dhcp_option_force', 'option:mtu,1400'],
	]);
	// with DHCP (dnsmasq's) off, only dynamic DHCP of them: odhcpd's too
	const wan = form.state.sections[DHCP.servers].rows[1];
	assert.ok(wan.fields.some(f => f.option === 'dynamicdhcp') && !wan.fields.some(f => ['netmask', 'force', 'dhcp_option'].includes(f.option)));
});

test('setting a server up (as LuCI does: named after the interface, DHCP on if static, off if not) and removing one', async () => {
	const iot = { '.anonymous': false, '.type': 'interface', '.name': 'iot', proto: 'dhcp' };
	const r = uciRouter(Date.now, { dhcp: [dnsmasq, lan, wan, odhcpd], network: [...network, iot] });
	const form = new FormState(new Uci(r.ubus), dhcpSettings);
	await form.load();
	const servers = () => form.state.sections[DHCP.servers].rows;
	const row = form.add(DHCP.servers);
	assert.equal(row, 2);
	const name = servers()[row].fields.find(f => f.option === NAME)!;
	// interfaces without a server; loopback never
	assert.deepEqual([name.type, name.choices], ['select', [['guest', 'guest'], ['iot', 'iot']]]);
	assert.equal(form.state.valid, false);
	form.change(DHCP.servers, NAME, 'guest', row);
	assert.deepEqual([servers()[row].title, servers()[row].values.interface, servers()[row].values.ignore, servers()[row].values.dhcpv4], ['guest', 'guest', '0', 'server']);
	assert.equal(servers()[row].summary, '10.0.5.100 – 10.0.5.249, 12h leases');
	// another interface for the same row: its own defaults
	form.change(DHCP.servers, NAME, 'iot', row);
	assert.deepEqual([servers()[row].values.interface, servers()[row].values.ignore, servers()[row].values.dhcpv4], ['iot', '1', '']);
	form.change(DHCP.servers, NAME, 'guest', row);
	// one from the Interfaces page's link (both clients), and the same name twice
	const linked = setUpServer(form, 'guest');
	form.blur(DHCP.servers, NAME, linked);
	assert.match(servers()[linked].errors[NAME], /guest is already taken/);
	form.remove(DHCP.servers, linked);
	form.remove(DHCP.servers, 1); // wan's
	assert.match(servers()[1].note ?? '', /no addresses on this interface/);
	assert.ok(form.state.valid);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('dhcp'), [
		['remove', 'wan'],
		// start, limit and lease time as LuCI writes them on a static interface
		['set', 'guest', 'dhcp'], ['set', 'guest', 'dhcpv4', 'server'], ['set', 'guest', 'interface', 'guest'], ['set', 'guest', 'start', '100'], ['set', 'guest', 'limit', '150'],
		['set', 'guest', 'leasetime', '12h'],
	]);
	// staged: guest is offered no more, wan is again
	const f2 = new FormState(new Uci(r.ubus), dhcpSettings);
	await f2.load();
	const again = f2.add(DHCP.servers);
	assert.deepEqual(f2.state.sections[DHCP.servers].rows[again].fields.find(f => f.option === NAME)!.choices, [['wan', 'wan'], ['iot', 'iot']]);
});

test('DHCP tabs: every section on one tab; a search result\'s place opens its tab; a server\'s rarer fields grouped', async () => {
	const { DHCP_TABS, dhcpTabOf, dhcpTabOfSection } = await import('../src/views/dhcp.ts');
	const all = DHCP_TABS.flatMap(tv => [...tv.sections]).sort((a, b) => a - b);
	assert.deepEqual(all, dhcpSettings.sections.map((_, i) => i));
	assert.equal(dhcpTabOfSection(DHCP.hosts), 'leases');
	assert.equal(dhcpTabOf({ config: 'dhcp', section: '@host' }), 'leases');
	assert.equal(dhcpTabOf({ config: 'dhcp', section: 'odhcpd', option: 'loglevel' }), 'odhcpd');
	assert.equal(dhcpTabOf({ config: 'dhcp', section: '@dhcp', option: 'ra_mtu' }), 'servers');
	assert.equal(dhcpTabOf({ config: 'firewall', section: '@rule' }), undefined);
	const servers = dhcpSettings.sections[DHCP.servers];
	const group = (o: string) => ('fields' in servers ? servers.fields.find(f => f.option === o)?.group?.id : undefined);
	// the switches for each service out of any group, their details in one
	assert.deepEqual(['ignore', 'start', 'ra', 'dhcpv6', 'ndp'].map(group), [undefined, undefined, undefined, undefined, undefined]);
	assert.deepEqual(['dhcp_option', 'ra_mtu', 'dhcpv6_na', 'dns', 'master'].map(group), ['dhcpv4', 'ra', 'dhcpv6', 'announce', 'ndp']);
});
