// Every page's loads against replies recorded from the dev container
// (core/src/demo/recorded.json, made by recorded/record.ts: OpenWrt 25.12.5
// x86-64 in podman, no radios, no conntrack, no kernel log, no LuCI;
// recorded/seed.sh adds made-up leases, a static lease, a crontab line, a
// throwaway SSH key, two log lines, netifd and speedtest-monitor
// stand-ins first; MACs, the LAN, kernel, CPU and sizes made up by
// record.ts). Each load
// makes the calls it was recorded with, each as often, and nothing else.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { PAGES } from '../src/pages.ts';
import type { Row } from '../src/plugin-page.ts';
import { priorityText } from '../src/syslog.ts';
import { preflight } from '../src/preflight.ts';
import { DHCP } from '../src/dhcp.ts';
import { fixWithheld } from '../src/health-page.ts';
import { loads, type Page, runLoad } from './recorded/loads.ts';
import { type RecordedCall, replay } from './router.ts';

// recordedAt: when it was recorded (ms); the loads run at that time, so
// what's absolute in the replies (lease expiry times) never runs out. (The
// recording of 2026-10-13 predates record.ts keeping it: its time is the
// router's clock in its own system info reply, 21:22:32 UTC.)
const recorded: { recordedAt: number; pages: Record<string, RecordedCall[]> } =
	JSON.parse(readFileSync(new URL('../src/demo/recorded.json', import.meta.url), 'utf8'));

// the container's host name: podman's id for it, new with each container
const HOSTNAME = /^[0-9a-f]{12}$/;
// a recorded OK reply's data, by page and call
const recordedReply = (page: string, object: string, method: string): any =>
	(recorded.pages[page].find(c => c.object === object && c.method === method)!.reply as { result: [number, any] }).result[1];

async function load<P extends Page>(path: P): Promise<Awaited<ReturnType<(typeof loads)[P]>>> {
	const calls = recorded.pages[path];
	assert.ok(calls, `nothing recorded for ${path}: run recorded/record.ts`);
	const r = replay(calls);
	const out = await runLoad(path, r.ubus, { host: '127.0.0.1', now: () => recorded.recordedAt }); // as recorded
	assert.deepEqual(r.unrecorded, [], 'calls with no recorded reply left');
	assert.deepEqual(r.unused(), {}, 'recorded replies no call took');
	return out as Awaited<ReturnType<(typeof loads)[P]>>;
}

const ok = <T>(s: { status: string; data?: T }): T => {
	assert.equal(s.status, 'ok');
	return s.data as T;
};

test('replay: each recorded reply answers one call', async () => {
	const board = { object: 'system', method: 'board', params: {}, reply: { result: [0, { hostname: 'a' }] } };
	const r = replay([board, { ...board, reply: { result: [0, { hostname: 'b' }] } }, { ...board, method: 'info' }]);
	assert.deepEqual(await r.ubus.call('system', 'board'), { hostname: 'a' });
	assert.deepEqual(await r.ubus.call('system', 'board'), { hostname: 'b' });
	await assert.rejects(r.ubus.call('system', 'board'), /not found/i); // a third: none left
	assert.deepEqual(r.unrecorded, ['system.board {}']);
	assert.deepEqual(r.unused(), { 'system.info {}': 1 });
});

test('recorded: every page has its loads recorded', () => {
	const paths = PAGES.map(p => p.path);
	assert.ok(paths.length > 20);
	// the web has a screen for each (web/src/pages.ts)
	const web = readFileSync(new URL('../../web/src/pages.ts', import.meta.url), 'utf8');
	assert.deepEqual([...web.matchAll(/^\t'([^']+)': /gm)].map(m => m[1]).sort(), [...paths].sort());
	// pages other packages add (#/p/ID) are one entry: the list, guards and each page's sources
	assert.deepEqual(Object.keys(loads).sort(), [...paths, '/p/'].sort());
	assert.deepEqual(Object.keys(recorded.pages).sort(), Object.keys(loads).sort());
});

test('recorded: overview', async () => {
	const { overview: o, upgrades } = await load('/');
	assert.match(o.system.hostname, HOSTNAME);
	assert.equal(o.system.hostname, recordedReply('/backup', 'sewr-backup', 'reset_info').hostname, 'the same router as the backup page\'s');
	assert.equal(o.system.firmware, 'OpenWrt 25.12.5 r33051-f5dae5ece4');
	assert.equal(o.system.target, 'x86/64');
	assert.equal(o.system.uptime, recordedReply('/', 'system', 'info').uptime); // as recorded (the host's, in a container)
	assert.equal(o.system.model, 'Intel(R) Celeron(R) N5105 @ 2.00GHz'); // no model in the container: the CPU (record.ts's made-up one)
	assert.equal(o.system.kernel, '6.12.47'); // made up by record.ts, as the CPU and sizes are
	assert.deepEqual(o.system.memory, { total: 1073741824, available: o.system.memory.available });
	assert.ok(o.system.memory.available > 0 && o.system.memory.available < o.system.memory.total);
	// loopback isn't listed; lan has no device in a container
	assert.deepEqual(ok(o.interfaces).map(i => [i.name, i.up, i.proto, i.device]), [['lan', false, 'static', 'br-lan']]);
	assert.deepEqual(ok(o.wireless), []);
	// the lease file (odhcpd isn't there: not found)
	assert.deepEqual(ok(o.leases).map(l => [l.ip, l.mac, l.hostname]), [
		['192.168.1.100', '02:00:5e:00:10:00', 'laptop'],
		['192.168.1.101', '02:00:5e:00:11:00', undefined],
	]);
	assert.deepEqual({ count: upgrades.count, listed: upgrades.listed, n: upgrades.upgrades.length }, { count: 30, listed: true, n: 30 });
});

test('recorded: graphs', async () => {
	const { first, second, dump } = await load('/graphs');
	assert.equal(first.memory.total, 1073741824);
	assert.equal(first.load.length, 3);
	assert.ok(first.cpu && second.cpu && second.cpu.total >= first.cpu.total);
	assert.deepEqual([...first.devices.keys()].sort(), ['lo', 'wlan0']);
	assert.ok(second.devices.get('lo')!.rx >= first.devices.get('lo')!.rx);
	assert.deepEqual((dump as any).interface.map((i: any) => i.interface), ['lan', 'loopback']);
});

test('recorded: wireless clients and channel scan, without radios', async () => {
	assert.deepEqual(ok((await load('/wireless')).stations), []);
	assert.deepEqual(await load('/wireless/scan'), []);
});

test('recorded: system log (sewr\'s own definition)', async () => {
	const got = (await load('/log')).log;
	assert.ok('rows' in got, JSON.stringify(got));
	const entries = got.rows;
	assert.ok(entries.length > 10);
	const level = (r: Row) => priorityText(r.priority);
	const mine = entries.filter(e => e.msg.startsWith('sewr-recording:'));
	assert.deepEqual(mine.map(e => [level(e), e.msg]), [
		['user.notice', 'sewr-recording: a notice for the log page'],
		['daemon.warn', 'sewr-recording: a warning for the log page'],
	]);
	assert.ok(entries.some(e => level(e) === 'daemon.warn' && e.msg === 'netifd: Wireless module not found'));
	// oldest first, ids in order
	assert.deepEqual(entries.map(e => e.id), entries.map((_, i) => String(i)));
	assert.ok(entries.every((e, i) => i === 0 || Number(e.time) >= Number(entries[i - 1].time)));
});

test('recorded: kernel log the container may not read (sewr\'s own definition): what the code page said', async () => {
	assert.deepEqual((await load('/kernel-log')).lines, { error: 'the router can\'t read it (dmesg: klogctl: Operation not permitted)' });
});

test('recorded: processes (sewr\'s own definition), %CPU from two polls', async () => {
	const { first, second } = await load('/processes');
	assert.ok('rows' in first, JSON.stringify(first));
	const rows = first.rows;
	assert.deepEqual(rows.map(p => p.name).sort(), ['crond', 'entrypoint.sh', 'logd', 'netifd', 'procd', 'rpcd', 'sleep', 'ubusd', 'uhttpd']);
	const rpcd = rows.find(p => p.name === 'rpcd')!;
	assert.deepEqual([rpcd.self, rpcd.user, rpcd.command, rpcd.note], ['1', 'root', '/sbin/rpcd -s /var/run/ubus/ubus.sock -t 30', 'self']);
	assert.ok(rows.every(p => p.kind === 'process' && /^\d+$/.test(p.start) && Number(p.rss) > 0));
	assert.ok(rows.every(p => p.total === '9' && p.threads === '0' && p.truncated === '0'));
	// no kill for pid 1 (the container's entrypoint.sh) or rpcd itself; forced only for what the router runs on
	const kill = (name: string) => [rows.find(p => p.name === name)!.kill_start !== undefined, rows.find(p => p.name === name)!.force_start !== undefined];
	assert.deepEqual(['entrypoint.sh', 'rpcd', 'uhttpd', 'procd', 'ubusd', 'netifd', 'sleep', 'crond', 'logd'].map(kill), [
		[false, false], [false, false], [false, true], [false, true], [false, true], [false, true], [true, false], [true, false], [true, false],
	]);
	assert.ok(rows.every(p => !('cpu' in p)), 'no %CPU from a first poll');
	assert.ok(second.every(p => p.cpu !== undefined && Number(p.cpu) >= 0 && Number(p.cpu) <= 100));
});

test('recorded: routing, with the neighbours', async () => {
	const r = await load('/routing');
	const routes = ok(r.routes);
	assert.deepEqual(routes.ipv4.map(x => [x.target, x.gateway, x.dev, x.metric]), [
		['0.0.0.0/0', '192.0.2.1', 'wlan0', 600],
		['192.0.2.0/24', undefined, 'wlan0', 600],
	]);
	assert.deepEqual(routes.ipv6.map(x => [x.target, x.gateway, x.dev]), [['fe80::/64', undefined, 'wlan0'], ['::/0', 'fe80::1', 'wlan0']]);
	assert.equal(routes.hidden6, 4); // local and multicast ones
	// sewr-monitor policy (busybox's ip; run through packages/sewr/tests/harness.uc in
	// the dev container, added by hand as tables is): the kernel's own rules,
	// no table but main and local
	assert.deepEqual(ok(r.policy).rules.map(x => [x.priority, x.table]), [[0, 'local'], [32766, 'main'], [32767, 'default']]);
	assert.deepEqual(ok(r.policy).routes, []);
	assert.ok(r.neighbours);
	assert.deepEqual(ok(r.neighbours).list, [{ ip: '192.0.2.1', family: 4, dev: 'wlan0', state: 'stale', mac: '02:00:5e:00:14:00' }]);
});

test('recorded: connections (sewr\'s own definition) without conntrack, names from the leases', async () => {
	const r = await load('/connections');
	// the code page's reason, through conntrackRows: something the router hasn't got, not an error
	assert.deepEqual(r.connections, { rows: [], unavailable: 'no connection tracking (nf_conntrack) on this router' });
	// no odhcpd in the container (optional: no rows); dnsmasq's file names the laptop, * none
	assert.deepEqual(r.leases, { rows: [] });
	assert.ok('rows' in r.lease_file);
	assert.deepEqual(r.lease_file.rows.map(x => [x.ip, x.hostname]), [['192.168.1.100', 'laptop'], ['192.168.1.101', undefined]]);
	// the uplinks: the router's addresses, loopback's left out
	assert.ok('rows' in r.interfaces);
	assert.ok(r.interfaces.rows.every(x => x.interface !== 'loopback' && x.address));
});

test('recorded: interfaces', async () => {
	const { form, states, site } = await load('/interfaces');
	const [ifaces, devices, , globals] = form.sections;
	assert.deepEqual(ifaces.rows.map(r => r.name), ['lan']); // not loopback
	assert.deepEqual(ifaces.rows[0].values.ipaddr, ['192.168.1.1/24']);
	assert.equal(ifaces.rows[0].values.ip6assign, '60');
	assert.deepEqual(devices.rows.map(r => Object.fromEntries(['name', 'type', 'ports', 'vlan_filtering'].map(o => [o, r.values[o]]))), [{ name: 'br-lan', type: 'bridge', ports: ['eth0'], vlan_filtering: '' }]);
	assert.deepEqual(form.sections[form.sections.length - 1].rows, []); // no bridge VLANs
	assert.deepEqual(globals.rows[0].values, { ula_prefix: 'fd00:db8:d::/48' }); // seed.sh's
	assert.deepEqual(form.staged, []);
	const c = form.context!;
	assert.ok(!('failed' in c));
	assert.deepEqual(c.zones, { lan: ['lan'], wan: ['wan'], wan6: ['wan'] });
	assert.deepEqual(c.zoneList, [{ name: 'lan', networks: ['lan'] }, { name: 'wan', networks: ['wan', 'wan6'] }]);
	assert.deepEqual(c.protos, ['dhcp', 'dhcpv6', 'ppp', 'pppoe', 'static']);
	assert.deepEqual(c.dhcp, { lan: true, wan: false });
	const lan = ok(states)[0];
	assert.deepEqual([lan.name, lan.up, lan.device, lan.errors], ['lan', false, 'br-lan', ['NO_DEVICE']]);
	assert.equal(site.host, '127.0.0.1');
	assert.deepEqual(site.running, ['lan']);
	// the checks before applying: the committed configs (no wireless config
	// in the container), the same as staged with nothing staged
	assert.deepEqual(Object.keys(site.preflight!.committed).sort(), ['dhcp', 'firewall', 'network']);
	assert.deepEqual(site.preflight!.committed.network, site.preflight!.staged.network);
	assert.deepEqual(preflight(site.preflight!), []);
});

test('recorded: wireless settings on a router without Wi-Fi', async () => {
	const r = await load('/wireless/settings');
	assert.ok('ok' in r, `loads (no /etc/config/wireless: no radios, no networks): ${'error' in r ? r.error : ''}`);
	assert.deepEqual(r.ok.sections, [{ rows: [], missing: true }, { rows: [], missing: true }]);
	assert.deepEqual(r.ok.staged, []);
});

test('recorded: static routes', async () => {
	const { form, live } = await load('/routes');
	assert.deepEqual(form.sections.map(s => s.rows), [[], [], [], []]); // routes, rules
	// (sewr-monitor tables: the plugin's reply run in the dev container through
	// packages/sewr/tests/harness.uc, added by hand until the container's sewr has it)
	assert.deepEqual(form.context, {
		tables: [{ id: 128, name: 'prelocal' }],
		interfaces: ['loopback', 'lan'],
		statics: {
			loopback: { proto: 'static', ipaddr: ['127.0.0.1/8'], netmask: '', device: 'lo' },
			lan: { proto: 'static', ipaddr: ['192.168.1.1/24'], netmask: '', device: 'br-lan' },
		},
	});
	assert.deepEqual(ok(live), []);
});

test('recorded: firewall', async () => {
	const f = await load('/firewall');
	const [defaults, zones, forwardings, redirects, rules, nat, ipsets] = f.sections;
	assert.deepEqual(defaults.rows[0].values, {
		input: 'REJECT', output: 'ACCEPT', forward: 'REJECT', syn_flood: '1', synflood_protect: '', synflood_rate: '', synflood_burst: '', drop_invalid: '0', auto_helper: '1',
		tcp_reject_code: 'tcp-reset', any_reject_code: 'port-unreachable', flow_offloading: '0', flow_offloading_hw: '0', auto_includes: '1',
		tcp_syncookies: '', tcp_ecn: '', tcp_window_scaling: '', accept_redirects: '', accept_source_route: '', custom_chains: '', disable_ipv6: '',
	});
	assert.deepEqual(ipsets.rows, []);
	// fw4's helpers (sewr-monitor helpers: the plugin's reply run in the dev
	// container through packages/sewr/tests/harness.uc, added by hand until the
	// container's sewr has it); no helper module loaded there
	const helpers = (f.context as { helpers?: { name: string; available: boolean }[] }).helpers;
	assert.deepEqual(helpers?.map(h => h.name), ['amanda', 'ftp', 'RAS', 'Q.931', 'irc', 'netbios-ns', 'pptp', 'sane', 'sip', 'snmp', 'tftp', 'rtsp']);
	assert.ok(helpers?.every(h => !h.available));
	assert.deepEqual(zones.rows.map(r => [r.values.name, r.values.network, r.values.input, r.values.forward, r.values.masq]), [
		['lan', ['lan'], 'ACCEPT', 'ACCEPT', '0'],
		['wan', ['wan', 'wan6'], 'REJECT', 'DROP', '1'],
	]);
	assert.deepEqual(forwardings.rows.map(r => [r.values.src, r.values.dest]), [['lan', 'wan']]);
	assert.deepEqual(redirects.rows, []);
	assert.deepEqual(nat.rows, []);
	assert.ok(rules.rows.some(r => r.values.name === 'Allow-Ping' && r.values.proto === 'icmp' && r.values.family === 'ipv4'));
	assert.ok(rules.rows.length >= 8);
	assert.ok(f.context && !('failed' in f.context));
});

test('recorded: DHCP, its static lease and the leases', async () => {
	const { form, leases } = await load('/dhcp');
	const [servers, hosts] = form.sections;
	assert.deepEqual(servers.rows.map(r => [r.name, r.values.ignore, r.values.start, r.values.limit, r.values.leasetime]), [
		['lan', '0', '100', '150', '12h'],
		['wan', '1', '100', '150', '12h'],
	]);
	// odhcpd's options, unset in 25.12's default config: their defaults
	const lan = servers.rows[0].values;
	assert.deepEqual([lan.ra, lan.dhcpv6, lan.ra_flags, lan.ra_maxinterval, lan.ra_pref64, lan.max_valid_lifetime, lan.dnr, lan.domain, lan.ntp, lan.ndproxy_routing, lan.ndproxy_slave],
		['server', 'server', ['managed-config', 'other-config'], '', '', '', [], [], [], '1', '0']);
	assert.deepEqual(hosts.rows.map(r => [r.name, r.values.name, r.values.mac, r.values.ip]), [['printer', 'printer', ['02:00:5e:00:12:00'], '192.168.1.20']]);
	assert.deepEqual(form.context, {
		subnets: { loopback: { network: 0x7f000000, prefix: 8 }, lan: { network: 0xc0a80100, prefix: 24 } },
		protos: { loopback: 'static', lan: 'static' },
		others: { cfg01411c: 'dnsmasq', odhcpd: 'odhcpd', printer: 'host' },
		// odhcpd neither main nor running (whether it has DHCPv4 not known); one instance, unnamed
		maindhcp: false, odhcpd4: undefined, instanceCount: 1, anonymous: ['cfg01411c'], instancesOff: [],
	});
	// dnsmasq's instance and odhcpd's settings as 25.12 has them
	const [instances, odhcpd] = [form.sections[DHCP.instances].rows, form.sections[DHCP.odhcpd].rows];
	assert.deepEqual(instances.map(r => [r.name, r.values.authoritative, r.values.nonwildcard, r.values.interface, r.values.leasefile]), [['cfg01411c', '1', '1', [], '/tmp/dhcp.leases']]);
	assert.deepEqual(odhcpd[0].values, { maindhcp: '0', leasefile: '/tmp/odhcpd.leases', leasetrigger: '/usr/sbin/odhcpd-update', hostsdir: '/tmp/hosts', piodir: '/tmp/odhcpd-piodir', loglevel: '4' });
	// 12 h and 1 h left when it was recorded
	// seed.sh writes them 12 h and 1 h ahead, a moment before the recording
	assert.deepEqual(ok(leases.v4).map(l => [l.ip, l.hostname, Math.round((l.expires ?? 0) / 60)]), [['192.168.1.100', 'laptop', 720], ['192.168.1.101', undefined, 60]]);
	// dnsmasq's DHCPv6 lease from its file (no odhcpd in the container)
	assert.deepEqual(ok(leases.v6).map(l => [l.addresses, l.hostname, l.duid, l.iaid, l.hostid, Math.round((l.expires ?? 0) / 60)]),
		[[['fd00:db8:d::1a3'], 'laptop', '000100012ea0100002005e001000', '1', '01a3', 720]]);
});

test('recorded: DNS', async () => {
	const f = await load('/dns');
	assert.deepEqual(f.sections[0].rows[0].values, {
		domain: 'lan', local: '/lan/', server: [], noresolv: '0', rebind_protection: '1', rebind_localhost: '1', rebind_domain: [],
		domainneeded: '1', boguspriv: '1', localservice: '1', cachesize: '1000',
	});
	assert.deepEqual(f.sections[1].rows, []);
});

test('recorded: system, with the LEDs the plugin lists', async () => {
	const f = await load('/system');
	assert.deepEqual(f.sections[0].rows[0].values, { hostname: 'OpenWrt', zonename: 'UTC', leds_off: '0' });
	assert.deepEqual(f.sections[1].rows[0].values.server, ['0.openwrt.pool.ntp.org', '1.openwrt.pool.ntp.org', '2.openwrt.pool.ntp.org', '3.openwrt.pool.ntp.org']);
	assert.equal(f.sections[2].rows[0].values.log_size, '128');
	assert.deepEqual(f.sections[3].rows, []);
	const c = f.context!;
	assert.ok(!('failed' in c));
	assert.deepEqual(c.leds!.map(l => [l.name, l.active]), [
		['input2::capslock', 'kbd-capslock'], ['input2::numlock', 'kbd-numlock'], ['input4::capslock', 'kbd-capslock'],
	]);
	assert.ok(c.leds![0].triggers.includes('none') && c.leds![0].triggers.includes('kbd-capslock'));
	assert.deepEqual(c.devices, []); // only lo, which isn't offered
});

test('recorded: administration', async () => {
	const { ssh, web, keys, cert } = await load('/admin');
	assert.deepEqual(ssh.sections[0].rows[0].values, {
		enable: '1', Port: '22', Interface: '', DirectInterface: '', PasswordAuth: '1', RootPasswordAuth: '1', RootLogin: '1', GatewayPorts: '0', LocalPortForward: '1',
		RemotePortForward: '1', mdns: '1', MaxAuthTries: '3', IdleTimeout: '0', SSHKeepAlive: '300', BannerFile: '', keyfile: [],
	});
	assert.deepEqual(ssh.context, { interfaces: ['lan'], keys: 1 });
	assert.deepEqual(web.sections[0].rows[0].values, {
		redirect_https: '0', listen_http: ['0.0.0.0:80', '[::]:80'], listen_https: ['0.0.0.0:443', '[::]:443'], cert: '/etc/uhttpd.crt', key: '/etc/uhttpd.key',
	});
	// what it serves, its limits and the API (25.12's defaults; ubus_prefix
	// unset: the container's uci-defaults left it staged then, dev/entrypoint.sh)
	assert.deepEqual(web.sections[2].rows[0].values, {
		home: '/www', index_page: [], error_page: '', no_dirlists: '0', no_symlinks: '0', cgi_prefix: '/cgi-bin', lua_prefix: ['/cgi-bin/luci=/usr/lib/lua/luci/sgi/uhttpd.lua'],
		ucode_prefix: [], interpreter: [], alias: [], rfc1918_filter: '1', realm: '', config: '',
	});
	assert.deepEqual(web.sections[3].rows[0].values, {
		script_timeout: '60', network_timeout: '30', http_keepalive: '20', tcp_keepalive: '1', max_requests: '3', max_connections: '100', ubus_prefix: '', ubus_socket: '',
		ubus_cors: '0', no_ubusauth: '0',
	});
	// the defaults uhttpd makes a certificate with (uci get, from the dev container)
	assert.deepEqual(web.sections[1].rows[0].values, {
		days: '397', key_type: 'ec', ec_curve: 'P-256', bits: '2048', commonname: 'OpenWrt', organization: '', country: 'ZZ', state: 'Somewhere', location: 'Unknown',
	});
	assert.deepEqual(keys, {
		keys: [{
			type: 'ssh-ed25519', key: 'AAAAC3NzaC1lZDI1NTE5AAAAIPDUT0adeZweESPogYbXFmzJTB+qAj51GAKUTc9KJHh3', comment: 'test@sewr-recording',
			fingerprint: 'SHA256:6xJPbYxwObcANWymPlnjeyzTMpjxs7d9LzK/srpMKCI', line: 1,
		}],
		other: 0, server: 'dropbear', servers: ['dropbear'],
	});
	assert.equal(cert.https, true);
	assert.equal(cert.path, '/etc/uhttpd.crt');
	assert.ok(cert.cert);
	assert.match(cert.cert.subject, /^C=ZZ, ST=Somewhere, L=Unknown, O=OpenWrt[0-9a-f*]{1,8}, CN=OpenWrt$/); // px5g's, its O random
	assert.equal(cert.cert.selfSigned, true);
	assert.ok(cert.cert.notAfter!.getTime() > cert.cert.notBefore!.getTime());
});

test('recorded: diagnostics, startup, scheduled tasks', async () => {
	assert.deepEqual(await load('/diagnostics'), { tools: ['ping', 'ping6', 'traceroute', 'traceroute6', 'nslookup'], count: 5, hops: 20 });
	const services = await load('/services');
	assert.deepEqual(services.find(s => s.name === 'uhttpd'), { name: 'uhttpd', start: 50, enabled: true, running: true });
	assert.deepEqual(services.find(s => s.name === 'umount'), { name: 'umount', stop: 90, enabled: false });
	assert.deepEqual(services.find(s => s.name === 'boot'), { name: 'boot', start: 10, stop: 90, enabled: true }); // no instances: no running
	assert.equal(services.length, 21);
	const cron = await load('/cron');
	assert.equal(cron.exists, true);
	assert.equal(cron.text, '# sewr recording\n30 3 * * 0 /bin/true\n');
	assert.deepEqual(cron.lines[1], { kind: 'entry', fields: ['30', '3', '*', '*', '0'], command: '/bin/true', enabled: true, raw: '30 3 * * 0 /bin/true' });
});

// the container as seed.sh leaves it: no WAN interfaces (zone wan names
// them: not said), dnsmasq, odhcpd, dropbear and sysntpd enabled but not
// started (sysntpd can't run in a container), read twice; and seed.sh's
// key with passwords on: its fix waits for the log to show the key used
test('recorded: health (the dev container\'s findings, and what its fixes read)', async () => {
	const h = await load('/health');
	assert.deepEqual(h.findings.map(f => f.id), ['service:dnsmasq', 'service:odhcpd', 'service:dropbear', 'service:sysntpd', 'ssh-password:main']);
	assert.equal(h.facts.keys?.length, 1);
	assert.deepEqual(Object.keys(h.facts.configs).sort(), ['dhcp', 'dropbear', 'firewall', 'network', 'system', 'uhttpd'], 'no wireless config');
	assert.ok(h.fixes.log?.some(e => e.message.includes('sewr-recording')));
	assert.equal(h.fixes.processes?.complete, true);
	// procd asked: its services' main processes marked (rpcd's), none
	// dropbear's (not running)
	assert.equal(h.fixes.processes?.services, true);
	assert.equal(h.fixes.processes?.list.find(p => p.self)?.service, 'rpcd');
	assert.ok(!h.fixes.processes?.list.some(p => p.service === 'dropbear'));
	assert.match(fixWithheld(h.findings.at(-1)!, h.facts, h.fixes)!, /doesn't show root signing in/);
});

test('recorded: history (seed.sh\'s two records, as the plugin lists them)', async () => {
	const h = await load('/history');
	assert.deepEqual(h.keep, { records: 20, bytes: 65536 });
	assert.deepEqual(h.records.map(r => r.id), [`00000002-${'2'.repeat(32)}`, `00000001-${'1'.repeat(32)}`]);
	const [newest, oldest] = h.records;
	assert.ok(!('unreadable' in newest) && !('unreadable' in oldest));
	assert.ok(newest.time > oldest.time);
	assert.equal(newest.client, 'terminal');
	assert.deepEqual(newest.changes, [{ config: 'system', op: 'changed', section: 'ntp', type: 'timeserver', anonymous: false, options: { enable_server: ['1', '0'] } }]);
	assert.deepEqual(oldest.changes[0].options.mac, [null, '00:00:5e:00:53:20']);
});

test('recorded: backup and firmware', async () => {
	const { keep, reset } = await load('/backup');
	assert.equal(keep.exists, true);
	assert.match(keep.text, /^## This file contains files and directories that should\n/);
	assert.match(keep.version, /^\d+-[0-9a-f]{8}$/);
	// no overlay in a container: no factory reset
	assert.deepEqual({ ...reset, hostname: '' }, { supported: false, hostname: '' });
	assert.match(reset.hostname, HOSTNAME);
	const { info, status, board } = await load('/firmware');
	assert.deepEqual({ ...info, memAvailable: 0, now: 0 }, {
		hostname: reset.hostname, supported: true, memAvailable: 0, reserve: 12582912, max: 134217728, chunk: 36864, upgrading: false, otherUpload: false, now: 0,
		packages: true, rom: true, config: { max: 2097152, otherUpload: false },
	});
	assert.ok(Math.abs(info.now! * 1000 - recorded.recordedAt) < 600_000, 'info\'s now: the router\'s clock as recorded');
	assert.deepEqual({ ...status, now: 0 }, { upgrading: false, now: 0 });
	assert.ok(Math.abs(status.now! * 1000 - recorded.recordedAt) < 600_000, 'now: the router\'s clock as recorded');
	assert.equal((board as any).release.target, 'x86/64');
});

test('recorded: packages', async () => {
	const { installed, upgrades } = await load('/packages');
	assert.equal(installed.packages.length, 120);
	assert.equal(installed.upgrades.length, 30);
	assert.deepEqual({ count: upgrades.count, listed: upgrades.listed, n: upgrades.upgrades.length }, { count: 30, listed: true, n: 30 });
	assert.equal(installed.upgradesError, undefined);
	const busybox = installed.packages.find(p => p.name === 'busybox')!;
	assert.deepEqual([busybox.version, busybox.world, busybox.requiredBy], ['1.37.0-r6', true, ['base-files']]);
	const ca = installed.packages.find(p => p.name === 'ca-bundle')!;
	assert.equal(ca.upgrade, '20260816-r2');
	assert.ok(installed.upgrades.every(p => p.upgrade && p.upgrade !== p.version));
	// by name
	assert.deepEqual(installed.packages.map(p => p.name), installed.packages.map(p => p.name).sort());
});

test('recorded: extensions, the speed test page (its guard present) and its sources', async () => {
	const { plugins, pages } = await load('/p/');
	assert.deepEqual(plugins.refused, []);
	assert.deepEqual(plugins.pages.map(p => [p.id, p.path, p.title]), [['speedtest-monitor', '/p/speedtest-monitor', 'Speed test']]);
	const page = plugins.pages[0];
	assert.deepEqual([...page.sources.keys()], ['status', 'history', 'librespeed', 'iperf3', 'servers', 'interfaces']);
	assert.equal(page.inputs.get('range')?.default, '604800');
	const s: Record<string, any> = pages[0].sources;
	// nothing ran: no status file, an empty history, no iperf3, no server list
	assert.deepEqual(s.status, { error: 'file.read: not found' });
	assert.deepEqual(s.history, []);
	assert.deepEqual(s.iperf3, { error: 'file.stat: not found' });
	assert.deepEqual(s.servers, { error: 'file.read: not found' });
	assert.equal(s.librespeed[0].path, '/usr/bin/librespeed-curl');
	assert.deepEqual(s.interfaces.map((i: any) => [i.interface, i.up]), [['lan', '0'], ['loopback', '1']]);
});
