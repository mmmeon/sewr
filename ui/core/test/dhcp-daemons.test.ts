// DHCP, second stage: static leases' tags, instance and broadcast; an
// interface's DHCPv4 service and IPv6-only preferred (odhcpd as the main
// DHCPv4 server); dnsmasq's instances and their options, relays, tags,
// matches, classes and boot entries; odhcpd's settings and PXE over IPv6.
// Values as dnsmasq 2.93 (`dnsmasq --test` on 25.12.5) and its init script,
// and odhcpd's config reader, take them.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DHCP, dhcpSettings, setUpServer } from '../src/dhcp.ts';
import { daemonValidators as v } from '../src/dhcp-daemons.ts';
import { clash, instanceOf, leasesShare, listensOn, servedTwiceOrNot, wildcardBlocked } from '../src/dhcp-instances.ts';
import { parseSubnet } from '../src/ip.ts';
import { type FormValues, NAME } from '../src/form.ts';
import { FormState } from '../src/form-state.ts';
import { Uci } from '../src/client.ts';
import { type Section, uciRouter } from './router.ts';
import { bad, ok } from './validate.ts';

const dnsmasq = { '.anonymous': true, '.type': 'dnsmasq', '.name': 'cfg01411c', domain: 'lan', authoritative: '1', nonwildcard: '1', leasefile: '/tmp/dhcp.leases' };
const lan = { '.anonymous': false, '.type': 'dhcp', '.name': 'lan', interface: 'lan', start: '100', limit: '150', leasetime: '12h', dhcpv4: 'server', ra: 'server', dhcpv6: 'server' };
const guest = { '.anonymous': false, '.type': 'dhcp', '.name': 'guest', interface: 'guest', start: '100', limit: '50' };
const wan = { '.anonymous': false, '.type': 'dhcp', '.name': 'wan', interface: 'wan', ignore: '1' };
const odhcpd = { '.anonymous': false, '.type': 'odhcpd', '.name': 'odhcpd', maindhcp: '0', leasefile: '/tmp/odhcpd.leases', leasetrigger: '/usr/sbin/odhcpd-update', loglevel: '4', hostsdir: '/tmp/hosts' };
const network = [
	{ '.anonymous': false, '.type': 'interface', '.name': 'loopback', proto: 'static', ipaddr: '127.0.0.1', netmask: '255.0.0.0' },
	{ '.anonymous': false, '.type': 'interface', '.name': 'lan', proto: 'static', ipaddr: ['192.168.1.1/24'] },
	{ '.anonymous': false, '.type': 'interface', '.name': 'guest', proto: 'static', ipaddr: '10.0.5.1', netmask: '255.255.255.0' },
	{ '.anonymous': false, '.type': 'interface', '.name': 'wan', proto: 'dhcp' },
];

// odhcpd4: what `dhcp ipv4leases` answers (true: leases; false: no such
// method, odhcpd-ipv6only; undefined: no odhcpd)
async function page(dhcp: Section[] = [dnsmasq, lan, guest, wan, odhcpd], odhcpd4?: boolean) {
	const r = uciRouter(Date.now, { dhcp, network });
	r.override = c => (c.object === 'dhcp' && c.method === 'ipv4leases' && odhcpd4 !== undefined ? { result: odhcpd4 ? [0, { device: {} }] : [3] } : undefined);
	const form = new FormState(new Uci(r.ubus), dhcpSettings);
	await form.load();
	const rows = (s: keyof typeof DHCP) => form.state.sections[DHCP[s]].rows;
	return { r, form, rows };
}

test('validators: tags, matches, relays, boot files, log facilities, paths, PXE over IPv6 as dnsmasq and odhcpd take them', () => {
	ok(v.setTag, 'pxe', 'a.b-c_d', 'efi-x64', 'a:b');
	// (set:!x dnsmasq takes, and it matches nothing; known is dnsmasq's own)
	bad(v.setTag, '!pxe', 'a b', 'a,b', '', 'known', 'known-othernet', '!known');
	ok(v.matchTag, 'known', '!known', 'known-othernet', 'lan', '!guest');
	bad(v.matchTag, 'a b', 'a,b', '!!x', 'x!', '');
	// a match as dhcp-match reads it: parse_dhcp_opt, or vi-encap
	ok(v.matchOption, '60,foo', 'option:client-arch,6', '77', '61,8c:80:90:01:02:03', '61,*', 'vi-encap:3561,1', 'vi-encap:3561');
	bad(v.matchOption, 'option:nosuch,6', 'foo', 'option6:16', '300,1');
	// a tag's options: no spaces (the start script splits them there)
	ok(v.tagOption, '3,192.168.10.1', 'option:root-path,192.168.1.2:/data/netboot/root', 'tag:!bar,6,1.1.1.1');
	bad(v.tagOption, '66,foo bar', 'option6:23,[fd00::53]', '6,foo');
	// relays: IPv4 (dnsmasq without DHCPv6 refuses IPv6 ones), a port that is one
	ok(v.relayFrom, '192.168.1.1');
	bad(v.relayFrom, 'fd00::1', 'lan', '');
	ok(v.relayTo, '192.168.10.1', '192.168.10.1#535');
	bad(v.relayTo, '192.168.10.1#x', '192.168.10.1#70000', 'fd00::2', '192.168.10.1#53#1', 'nas');
	ok(v.dhcpBoot, 'pxelinux.0', 'pxelinux.0,nas,192.168.1.2', 'pxelinux.0,nas,nas.lan');
	bad(v.dhcpBoot, 'a b', 'pxelinux.0,nas,192.168.1.2,extra', ',nas', 'pxelinux.0,nas,not a host');
	ok(v.logFacility, 'LOCAL0', 'local0', 'DAEMON', '-', '/tmp/dnsmasq.log');
	bad(v.logFacility, 'nosuch', '/tmp/', 'tmp/x.log', '');
	ok(v.path, '/tmp/dhcp.leases', '/srv/tftp', '/tmp/hosts');
	bad(v.path, 'tmp/x', '/tmp/a b', '/tmp/../etc/shadow', '');
	ok(v.bootUrl, 'tftp://[fd00::1]/pxe.efi', 'http://boot.lan/x.efi');
	bad(v.bootUrl, 'pxe.efi', 'tftp:/x', 'tftp://a b');
	ok(v.arch, '0', '7', '65535');
	bad(v.arch, '-1', '65536', '07', 'x64', '');
});

test('instances: where each listens, what two share, which serve an interface', () => {
	const all = instanceOf('a', {});
	const lanOnly = instanceOf('b', { interface: ['lan'] });
	const guestOnly = instanceOf('c', { interface: ['guest'], notinterface: ['loopback'] });
	const byAddress = instanceOf('d', { listen_address: ['10.0.5.1'] });
	assert.deepEqual([listensOn(all, 'lan'), listensOn(lanOnly, 'guest'), listensOn(lanOnly, 'loopback'), listensOn(guestOnly, 'loopback'), listensOn(byAddress, 'guest')],
		[true, false, true, false, undefined]);
	// both everywhere; one everywhere and one on lan; both adding the loopback
	assert.deepEqual(clash(all, instanceOf('x', {})), {});
	assert.deepEqual(clash(all, lanOnly), { on: 'lan' });
	assert.deepEqual(clash(lanOnly, instanceOf('x', { interface: ['guest'] })), { on: 'loopback' });
	assert.equal(clash(lanOnly, guestOnly), undefined);
	assert.equal(clash(lanOnly, byAddress), undefined);
	assert.deepEqual(clash(all, byAddress), { on: '10.0.5.1' });
	// an interface's DHCP: by each instance that listens there and that it's
	// for (its instance, or every one); one by address only is unsure
	const servers: FormValues[] = [{ interface: 'lan' }, { interface: 'guest' }, { interface: 'wan', ignore: '1' }];
	assert.deepEqual(servedTwiceOrNot([lanOnly, instanceOf('e', { interface: ['lan'] })], servers), { twice: [['lan', ['b', 'e']]], none: ['guest'] });
	assert.deepEqual(servedTwiceOrNot([lanOnly, instanceOf('e', { interface: ['lan'] })], [{ interface: 'lan', instance: 'e' }]), { twice: [], none: [] });
	assert.deepEqual(servedTwiceOrNot([lanOnly, byAddress], servers), { twice: [], none: [] });
	assert.deepEqual(servedTwiceOrNot([lanOnly], [{ interface: 'lan', instance: 'gone' }]), { twice: [], none: ['lan'] });
	// odhcpd as the main DHCPv4 server: dnsmasq serves none
	assert.deepEqual(servedTwiceOrNot([lanOnly], servers, true), { twice: [], none: [] });
});

test('instances: ports, addresses in an excluded network, interfaces with addresses', () => {
	const lanNet = parseSubnet('192.168.1.1/24')!, guestNet = parseSubnet('10.0.5.1/24')!;
	const subnets = { lan: lanNet, guest: guestNet };
	// a DNS port of its own, or none (0): no clash on DNS; the same one clashes
	const all = instanceOf('a', {});
	assert.equal(instanceOf('a', {}).port, 53);
	assert.equal(instanceOf('a', { port: '0' }).port, 0);
	assert.equal(clash(all, instanceOf('b', { port: '0' })), undefined);
	assert.equal(clash(all, instanceOf('b', { port: '5353' })), undefined);
	assert.deepEqual(clash(instanceOf('a', { port: '5353' }), instanceOf('b', { port: '5353' })), {});
	assert.equal(clash(instanceOf('a', { port: '0' }), instanceOf('b', { port: '0' })), undefined);
	// binding every address: blocked by one on the same DNS port, or where both serve DHCP
	const wild = instanceOf('w', { nonwildcard: '0', port: '0' });
	const servers: FormValues[] = [{ interface: 'lan', instance: 'w' }, { interface: 'guest', instance: 'o' }];
	assert.equal(wildcardBlocked(wild, [instanceOf('o', { port: '5353' })], servers), true);
	assert.equal(wildcardBlocked(wild, [instanceOf('o', { port: '5353' })], [servers[0]]), false);
	assert.equal(wildcardBlocked(wild, [instanceOf('o', { port: '5353' })], servers, true), false);
	assert.equal(wildcardBlocked(instanceOf('w', { nonwildcard: '0' }), [instanceOf('o', {})], []), true);
	assert.equal(wildcardBlocked(instanceOf('w', { nonwildcard: '0', port: '0' }), [instanceOf('o', { port: '0' })], []), false);
	// listening everywhere: an address inside an excluded network's subnet isn't a clash
	const notGuest = instanceOf('x', { notinterface: ['guest'] });
	assert.equal(clash(notGuest, instanceOf('y', { listen_address: ['10.0.5.1'] }), subnets), undefined);
	assert.deepEqual(clash(notGuest, instanceOf('y', { listen_address: ['10.0.5.1'] })), { on: '10.0.5.1' });
	assert.deepEqual(clash(notGuest, instanceOf('y', { listen_address: ['10.0.5.1', '192.168.1.1'] }), subnets), { on: '192.168.1.1' });
	// interfaces and addresses both: an address in the network's subnet is listening there
	const both = instanceOf('z', { interface: ['lan'], listen_address: ['10.0.5.1'] });
	assert.equal(listensOn(both, 'guest', guestNet), true);
	assert.equal(listensOn(both, 'guest'), undefined);
	assert.equal(listensOn(both, 'lan'), true);
	assert.equal(listensOn(instanceOf('z', { interface: ['lan'] }), 'guest', guestNet), false);
	assert.equal(listensOn(instanceOf('z', { interface: ['lan'], listen_address: ['10.0.5.1'], notinterface: ['guest'] }), 'guest', guestNet), false);
	assert.deepEqual(servedTwiceOrNot([both, instanceOf('e', { interface: ['guest'] })], [{ interface: 'guest' }], false, subnets), { twice: [['guest', ['z', 'e']]], none: [] });
	// leases: one instance's, and match tags that differ are each their own
	assert.equal(leasesShare({}, { instance: 'a' }), true);
	assert.equal(leasesShare({ instance: 'a' }, { instance: 'b' }), false);
	assert.equal(leasesShare({ match_tag: ['lan'] }, {}), true);
	assert.equal(leasesShare({ match_tag: ['lan', '!known'] }, { match_tag: ['!known', 'lan'] }), true);
	assert.equal(leasesShare({ match_tag: ['lan'] }, { match_tag: ['guest'] }), false);
});

test('instances: a second on a port of its own, or none, shares the interface; two new rows can\'t share a name', async () => {
	const { form, rows } = await page([{ ...dnsmasq, interface: ['lan'] }, lan, guest, wan, odhcpd]);
	const row = form.add(DHCP.instances);
	form.change(DHCP.instances, NAME, 'dhcponly', row);
	form.change(DHCP.instances, 'interface', ['lan'], row);
	form.blur(DHCP.instances, 'interface', row);
	assert.match(rows('instances')[row].errors.interface, /listens on lan too/);
	// the first has its DNS on another port (as the DNS page writes it)
	const other = await page([{ ...dnsmasq, interface: ['lan'], port: '0' }, lan, guest, wan, odhcpd]);
	const r2 = other.form.add(DHCP.instances);
	other.form.change(DHCP.instances, NAME, 'dns', r2);
	other.form.change(DHCP.instances, 'interface', ['lan'], r2);
	other.form.blur(DHCP.instances, 'interface', r2);
	assert.equal(other.rows('instances')[r2].errors.interface, undefined);
	// two new rows of different named sections with one name
	const t1 = other.form.add(DHCP.tags);
	other.form.change(DHCP.tags, NAME, 'dns', t1);
	other.form.blur(DHCP.tags, NAME, t1);
	assert.match(other.rows('tags')[t1].errors[NAME], /an? dnsmasq section named dns already/);
	other.form.change(DHCP.tags, NAME, 'kids', t1);
	assert.equal(other.rows('tags')[t1].errors[NAME], undefined);
	other.form.change(DHCP.instances, NAME, 'kids', r2);
	other.form.blur(DHCP.instances, NAME, r2);
	assert.match(other.rows('instances')[r2].errors[NAME], /a tag section named kids already/);
});

test('odhcpd: hints when the host names directory or trigger is emptied; placeholders say stock', async () => {
	const { form, rows } = await page();
	const odh = rows('odhcpd')[0];
	assert.deepEqual(['leasefile', 'leasetrigger', 'hostsdir', 'piodir'].map(o => odh.fields.find(f => f.option === o)?.placeholder?.startsWith('stock: ')), [true, true, true, true]);
	form.change(DHCP.odhcpd, 'hostsdir', '', 0);
	form.change(DHCP.odhcpd, 'leasetrigger', '', 0);
	assert.match(rows('odhcpd')[0].hints.hostsdir ?? '', /no default: without a directory/);
	assert.match(rows('odhcpd')[0].hints.leasetrigger ?? '', /no default: without a script/);
});

test('static leases: tags, match tags, broadcast; the instance shown only with more than one', async () => {
	const { r, form, rows } = await page();
	const h = form.add(DHCP.hosts, { name: 'pxe-box', mac: ['aa:bb:cc:00:00:40'], ip: '192.168.1.40' });
	assert.ok(!rows('hosts')[h].fields.some(f => f.option === 'instance'));
	form.change(DHCP.hosts, 'tag', ['known'], h);
	form.change(DHCP.hosts, 'match_tag', ['a b'], h);
	form.blur(DHCP.hosts, 'tag', h);
	form.blur(DHCP.hosts, 'match_tag', h);
	assert.match(rows('hosts')[h].errors.tag, /dnsmasq sets known itself/);
	assert.match(rows('hosts')[h].errors.match_tag, /Not a tag/);
	form.change(DHCP.hosts, 'tag', ['pxe'], h);
	form.change(DHCP.hosts, 'match_tag', ['lan', '!known'], h);
	form.change(DHCP.hosts, 'broadcast', '1', h);
	assert.ok(form.state.valid);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('dhcp').filter(([, , o]) => ['tag', 'match_tag', 'broadcast', 'instance'].includes(o!)), [
		['remove', 'cfg000001', 'tag'], ['list-add', 'cfg000001', 'tag', 'pxe'],
		['remove', 'cfg000001', 'match_tag'], ['list-add', 'cfg000001', 'match_tag', 'lan'], ['list-add', 'cfg000001', 'match_tag', '!known'],
		['set', 'cfg000001', 'broadcast', '1'],
	]);
	// two instances: a lease's instance, every one or one of them
	const two = await page([dnsmasq, { '.anonymous': false, '.type': 'dnsmasq', '.name': 'guests', interface: ['guest'], notinterface: ['loopback'] }, lan, odhcpd,
		{ '.anonymous': true, '.type': 'host', '.name': 'cfg05fe63', name: 'printer', mac: 'aa:bb:cc:00:00:10', ip: '192.168.1.10' }]);
	const instance = two.rows('hosts')[0].fields.find(f => f.option === 'instance')!;
	assert.deepEqual(instance.choices, [['', 'Every instance'], ['cfg01411c', 'Unnamed instance (cfg01411c)'], ['guests', 'Instance guests']]);
});

test('an interface\'s DHCPv4 service and IPv6-only preferred: odhcpd\'s, shown where it\'s the main DHCPv4 server', async () => {
	const { rows } = await page();
	assert.ok(!rows('servers')[0].fields.some(f => ['dhcpv4', 'ipv6_only_preferred'].includes(f.option)));
	// dnsmasq's DHCP turned off by dhcpv4 (LuCI's): shown, and said off
	const off = await page([dnsmasq, { ...lan, dhcpv4: 'disabled' }, odhcpd]);
	assert.deepEqual([off.rows('servers')[0].fields.find(f => f.option === 'dhcpv4')?.type, off.rows('servers')[0].summary], ['select', 'DHCP off · IPv6: RA, DHCPv6']);

	const main = await page([dnsmasq, lan, guest, wan, { ...odhcpd, maindhcp: '1' }], true);
	const servers = () => main.rows('servers');
	assert.deepEqual(servers()[0].fields.filter(f => ['dhcpv4', 'ipv6_only_preferred'].includes(f.option)).map(f => f.option), ['dhcpv4', 'ipv6_only_preferred']);
	// guest's unset: off for odhcpd, so no range said, no lease time
	assert.equal(servers()[1].summary, 'DHCP off');
	assert.ok(!servers()[1].fields.some(f => f.option === 'ipv6_only_preferred'));
	main.form.change(DHCP.servers, 'ipv6_only_preferred', '120', 0);
	main.form.blur(DHCP.servers, 'ipv6_only_preferred', 0);
	assert.match(servers()[0].errors.ipv6_only_preferred, /300 to 86400/);
	main.form.change(DHCP.servers, 'ipv6_only_preferred', '1800', 0);
	main.form.change(DHCP.servers, 'dhcpv4', 'server', 1);
	assert.equal(servers()[1].summary, '10.0.5.100 – 10.0.5.149, 12h leases');
	assert.ok(main.form.state.valid);
	assert.equal(await main.form.save(), true);
	assert.deepEqual(main.r.changes('dhcp'), [['set', 'lan', 'ipv6_only_preferred', '1800'], ['set', 'guest', 'dhcpv4', 'server']]);
});

test('setting a server up writes dhcpv4 as LuCI does, shown or not', async () => {
	for (const main of [false, true]) {
		const { r, form, rows } = await page([dnsmasq, lan, wan, { ...odhcpd, maindhcp: main ? '1' : '0' }], true);
		const row = setUpServer(form, 'guest');
		assert.equal(rows('servers')[row].fields.some(f => f.option === 'dhcpv4'), main);
		assert.equal(await form.save(), true);
		assert.deepEqual(r.changes('dhcp').filter(([, , o]) => o === 'dhcpv4'), [['set', 'guest', 'dhcpv4', 'server']], `main ${main}`);
	}
});

test('removing a server says what it served, by family', async () => {
	const { form, rows } = await page([dnsmasq, lan, guest, wan, { '.anonymous': false, '.type': 'dhcp', '.name': 'iot', interface: 'iot', ignore: '1', ra: 'server' }, odhcpd]);
	for (const i of [0, 1, 2, 3]) form.remove(DHCP.servers, i);
	const notes = rows('servers').map(r => r.note ?? '');
	assert.match(notes[0], /lose IPv6 at once and IPv4 as their leases run out/);
	assert.match(notes[1], /Devices on it lose IPv4 as their leases run out\./);
	assert.match(notes[2], /It serves nothing now/);
	assert.match(notes[3], /Devices on it lose IPv6 at once\./);
});

test('instances: a second one must listen elsewhere; the last can\'t go', async () => {
	const { r, form, rows } = await page();
	const inst = () => rows('instances');
	assert.deepEqual([inst()[0].title, inst()[0].summary], ['Unnamed instance (cfg01411c)', 'Listens on every interface']);
	form.remove(DHCP.instances, 0);
	assert.match(inst()[0].removeError ?? '', /needs one dnsmasq instance/);
	form.restore(DHCP.instances, 0);

	const row = form.add(DHCP.instances);
	form.change(DHCP.instances, NAME, 'lan', row);
	form.blur(DHCP.instances, NAME, row);
	assert.match(inst()[row].errors[NAME], /a dhcp section named lan already/);
	form.change(DHCP.instances, NAME, 'guests', row);
	form.change(DHCP.instances, 'interface', ['guest'], row);
	form.blur(DHCP.instances, 'interface', row);
	assert.match(inst()[row].errors.interface, /Unnamed instance \(cfg01411c\) listens on guest too/);
	// the first one given lan: both still add the loopback
	form.change(DHCP.instances, 'interface', ['lan'], 0);
	form.blur(DHCP.instances, 'interface', 0);
	assert.match(inst()[0].errors.interface, /Instance guests listens on loopback too/);
	form.change(DHCP.instances, 'notinterface', ['loopback'], row);
	assert.equal(inst()[0].errors.interface, undefined);
	assert.equal(inst()[row].errors.interface, undefined);
	// guest's DHCP by the new one (it listens there; lan's by the first)
	assert.equal(inst()[row].hints.interface, undefined);
	form.change(DHCP.instances, 'nonwildcard', '0', row);
	form.blur(DHCP.instances, 'nonwildcard', row);
	assert.match(inst()[row].errors.nonwildcard, /the second doesn't start/);
	form.change(DHCP.instances, 'nonwildcard', '1', row);
	// one lease file for both
	form.change(DHCP.instances, 'leasefile', '/tmp/dhcp.leases', row);
	assert.match(inst()[row].hints.leasefile ?? '', /Another instance writes this lease file/);
	form.change(DHCP.instances, 'leasefile', '/tmp/guest.leases', row);
	assert.match(inst()[row].hints.leasefile ?? '', /reads \/tmp\/dhcp.leases only/);
	form.change(DHCP.instances, 'enable_tftp', '1', row);
	assert.match(inst()[row].hints.tftp_root ?? '', /Without a root/);
	form.change(DHCP.instances, 'enable_tftp', '0', row);
	assert.ok(form.state.valid);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('dhcp'), [
		['remove', 'cfg01411c', 'interface'], ['list-add', 'cfg01411c', 'interface', 'lan'],
		['set', 'guests', 'dnsmasq'], ['remove', 'guests', 'interface'], ['list-add', 'guests', 'interface', 'guest'],
		['remove', 'guests', 'notinterface'], ['list-add', 'guests', 'notinterface', 'loopback'], ['set', 'guests', 'leasefile', '/tmp/guest.leases'],
	]);
});

test('instances: an interface served by two, or by none, said at the server and the instance', async () => {
	const second = { '.anonymous': false, '.type': 'dnsmasq', '.name': 'guests', interface: ['guest', 'lan'], notinterface: ['loopback'] };
	const { form, rows } = await page([{ ...dnsmasq, interface: ['lan'] }, second, lan, guest, wan, odhcpd]);
	form.change(DHCP.servers, 'limit', '100', 0);
	assert.match(rows('servers')[0].hints.instance ?? '', /More than one dnsmasq instance serves DHCP here \(cfg01411c and guests\)/);
	form.change(DHCP.servers, 'instance', 'guests', 0);
	assert.equal(rows('servers')[0].hints.instance, undefined);
	form.change(DHCP.servers, 'instance', 'cfg01411c', 1);
	assert.match(rows('servers')[1].hints.instance ?? '', /No dnsmasq instance listens on this interface/);
	form.change(DHCP.instances, 'interface', ['guest'], 1);
	assert.match(rows('instances')[1].hints.interface ?? '', /No instance listens on lan and guest, which have DHCP on/);
});

test('relays, tags, matches, classes and boot entries: what dnsmasq and its start script take', async () => {
	const { r, form, rows } = await page();
	const relay = form.add(DHCP.relays);
	form.change(DHCP.relays, 'local_addr', '10.9.9.9', relay);
	form.change(DHCP.relays, 'server_addr', '192.168.10.1#535', relay);
	assert.match(rows('relays')[relay].hints.local_addr ?? '', /Not in any of the router's subnets/);
	form.change(DHCP.relays, 'local_addr', '192.168.1.1', relay);
	assert.equal(rows('relays')[relay].title, '192.168.1.1 → 192.168.10.1#535');

	const tag = form.add(DHCP.tags);
	form.change(DHCP.tags, NAME, 'known', tag);
	form.blur(DHCP.tags, NAME, tag);
	assert.match(rows('tags')[tag].errors[NAME], /dnsmasq sets known itself/);
	form.change(DHCP.tags, NAME, 'pxe', tag);
	form.change(DHCP.tags, 'dhcp_option', ['option:tftp-server,192.168.1.2'], tag);

	const match = form.add(DHCP.matches);
	form.change(DHCP.matches, 'match', 'option:client-arch,7', match);
	form.change(DHCP.matches, 'networkid', 'efi64', match);
	assert.deepEqual(rows('matches')[match].fields.find(f => f.option === 'networkid')!.suggestions, [['pxe', 'pxe']]);
	const vc = form.add(DHCP.vendorclasses);
	form.change(DHCP.vendorclasses, 'vendorclass', 'PXEClient', vc);
	form.change(DHCP.vendorclasses, 'networkid', 'pxe', vc);

	const boot = form.add(DHCP.boots);
	form.change(DHCP.boots, 'filename', 'pxelinux.0', boot);
	form.change(DHCP.boots, 'serveraddress', '192.168.1.2', boot);
	form.blur(DHCP.boots, 'servername', boot);
	assert.match(rows('boots')[boot].errors.servername, /leaves this entry out/);
	form.change(DHCP.boots, 'servername', 'nas', boot);
	form.change(DHCP.boots, 'networkid', 'pxe', boot);
	assert.ok(form.state.valid, JSON.stringify(form.state.sections.map(s => s.rows.map(x => x.errors))));
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('dhcp'), [
		['add', 'cfg000001', 'relay'], ['set', 'cfg000001', 'local_addr', '192.168.1.1'], ['set', 'cfg000001', 'server_addr', '192.168.10.1#535'],
		['set', 'pxe', 'tag'], ['remove', 'pxe', 'dhcp_option'], ['list-add', 'pxe', 'dhcp_option', 'option:tftp-server,192.168.1.2'],
		['add', 'cfg000002', 'match'], ['set', 'cfg000002', 'match', 'option:client-arch,7'], ['set', 'cfg000002', 'networkid', 'efi64'],
		['add', 'cfg000003', 'vendorclass'], ['set', 'cfg000003', 'vendorclass', 'PXEClient'], ['set', 'cfg000003', 'networkid', 'pxe'],
		['add', 'cfg000004', 'boot'], ['set', 'cfg000004', 'filename', 'pxelinux.0'], ['set', 'cfg000004', 'servername', 'nas'], ['set', 'cfg000004', 'serveraddress', '192.168.1.2'],
		['set', 'cfg000004', 'networkid', 'pxe'],
	]);
});

test('odhcpd as the main DHCPv4 server: refused without DHCPv4, said what it leaves unserved', async () => {
	const ipv6only = await page(undefined, false);
	ipv6only.form.change(DHCP.odhcpd, 'maindhcp', '1', 0);
	ipv6only.form.blur(DHCP.odhcpd, 'maindhcp', 0);
	assert.match(ipv6only.rows('odhcpd')[0].errors.maindhcp, /odhcpd-ipv6only/);
	assert.equal(ipv6only.form.state.valid, false);

	const unknown = await page();
	unknown.form.change(DHCP.odhcpd, 'maindhcp', '1', 0);
	// guest has DHCP on but no dhcpv4 (lan has it as 25.12 writes it)
	assert.match(unknown.rows('odhcpd')[0].hints.maindhcp ?? '', /guest get no IPv4 address then/);
	assert.ok(unknown.form.state.valid);

	const full = await page([dnsmasq, lan, odhcpd], true);
	full.form.change(DHCP.odhcpd, 'maindhcp', '1', 0);
	full.form.change(DHCP.odhcpd, 'hostsdir', '/var/hosts', 0);
	full.form.change(DHCP.odhcpd, 'loglevel', '6', 0);
	assert.match(full.rows('odhcpd')[0].hints.maindhcp ?? '', /odhcpd serves each interface whose DHCPv4 service is on/);
	assert.match(full.rows('odhcpd')[0].hints.hostsdir ?? '', /dnsmasq reads host names from \/tmp\/hosts/);
	assert.equal(await full.form.save(), true);
	assert.deepEqual(full.r.changes('dhcp'), [['set', 'odhcpd', 'maindhcp', '1'], ['set', 'odhcpd', 'hostsdir', '/var/hosts'], ['set', 'odhcpd', 'loglevel', '6']]);
});

test('PXE over IPv6: a URL, an architecture; a later entry for the same one wins', async () => {
	const { r, form, rows } = await page();
	const a = form.add(DHCP.boot6, { url: 'tftp://[fd00::1]/bios.0', arch: '0' });
	const b = form.add(DHCP.boot6, { url: 'tftp://[fd00::1]/efi64.efi', arch: '7' });
	assert.deepEqual(rows('boot6').map(x => x.summary), ['x86 BIOS', 'x64 UEFI']);
	form.change(DHCP.boot6, 'arch', '7', a);
	assert.match(rows('boot6')[a].hints.arch ?? '', /A later entry has this architecture/);
	form.change(DHCP.boot6, 'arch', '', a);
	assert.equal(rows('boot6')[a].summary, 'Any architecture');
	assert.equal(rows('boot6')[b].hints.arch, undefined);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('dhcp'), [
		['add', 'cfg000001', 'boot6'], ['set', 'cfg000001', 'url', 'tftp://[fd00::1]/bios.0'],
		['add', 'cfg000002', 'boot6'], ['set', 'cfg000002', 'url', 'tftp://[fd00::1]/efi64.efi'], ['set', 'cfg000002', 'arch', '7'],
	]);
});
