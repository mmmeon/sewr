import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type HealthFacts, healthFindings, type HealthFinding, loadHealthCount } from '../src/health-checks.ts';
import { fixWithheld, type FixFacts, loadHealthPage, serviceFindings, stageHealthFix } from '../src/health-page.ts';
import { healthRow, HealthPage } from '../src/views/health-page.ts';
import { clearCache } from '../src/page-cache.ts';
import { Changes } from '../src/changes.ts';
import { Uci } from '../src/client.ts';
import { keyLines } from '../src/ssh-keys.ts';
import type { Service } from '../src/services.ts';
import { accessKey, type UciSection } from '../src/client.ts';
import { healthAccess } from '../src/page-access.ts';
import { preflight, type PreflightConfigs } from '../src/preflight.ts';
import type { LogEntry } from '../src/log.ts';
import type { Process } from '../src/processes.ts';
import { configs, DEFAULT, type Sec } from './fixtures/health-default.ts';
import { HEALTH_FW4_CASES } from './fixtures/health-fw4-cases.ts';
import { denied } from './router.ts';
import { healthRouter as router, RUNNING } from './fixtures/health-router.ts';

// root's keys as sewr-system keys lists them: one made by dropbearkey in
// the dev container (FP: the fingerprint dropbear logged for it), and
// another with options
const KEY_B64 = 'AAAAC3NzaC1lZDI1NTE5AAAAINcBHPmNZJBihEym7fY6twr7y4+7kv5Jq6JLOK1agh9M';
const OTHER_B64 = 'AAAAC3NzaC1lZDI1NTE5AAAAIG+2UyppA1c/0TncZrgnoS/xGedHzYuxbisSsrdukCKl';
const FP = 'SHA256:FzEpfVDWu995DzFYg1pBkPmldQ3g+y6Hj+yr30N+VPw';
const keysReply = { keys: [{ line: 1, type: 'ssh-ed25519', key: KEY_B64, comment: 'me' }] };
const [KEY] = keyLines(keysReply);
const [RESTRICTED] = keyLines({ keys: [{ line: 2, type: 'ssh-ed25519', key: OTHER_B64, comment: 'backup', options: 'command="/bin/backup"' }] });
const INFO = { root: { total: 6144, free: 4096, used: 2048, avail: 4096 } };

const facts = (c: PreflightConfigs = configs(), more: Partial<HealthFacts> = {}): HealthFacts => ({ configs: c, info: INFO, ...more });
const find = (f: HealthFacts) => healthFindings(f);
const ids = (f: HealthFacts) => find(f).map(x => x.id);
const only = (f: HealthFacts) => {
	const all = find(f);
	assert.equal(all.length, 1, JSON.stringify(all.map(x => x.id)));
	return all[0];
};

test('health: OpenWrt 25.12\'s default configs, every service running: nothing', () => {
	assert.deepEqual(find(facts()), []);
	assert.deepEqual(serviceFindings([RUNNING, RUNNING], configs()), []);
	// the default with root's key added: SSH's password is said (below), nothing else
	assert.deepEqual(ids(facts(configs(), { keys: [KEY] })), ['ssh-password:main']);
	// nothing read but the configs: nothing either
	assert.deepEqual(find({ configs: configs() }), []);
	assert.deepEqual(find({ configs: {} }), []);
});

test('health: the checks before applying, on the configs as they are', () => {
	// a network in two zones (as the Firewall page hints it), a lease outside every subnet
	const c = configs({ firewall: { cfg02dc81: { network: ['lan', 'wan'] } } }, { dhcp: [['host', 'cfg05fe2c', { name: 'tv', mac: '00:00:5e:00:53:01', ip: '10.0.0.5' }]] });
	const all = find(facts(c));
	assert.deepEqual(all.map(f => [f.id, f.severity, f.page]), [
		['lease-subnet:cfg05fe2c', 'problem', '/dhcp'],
		['zone-twice:wan', 'warning', '/firewall'],
	]);
	assert.equal(all[1].text, 'The network wan is in zone “lan” and zone “wan”: traffic from it may be treated as zone “lan”\'s.');
	// a zone naming a network that isn't there isn't said (a factory
	// config's wan6 on a router with one port, a dumb AP)
	const { wan6: _, ...noWan6 } = configs().network!;
	assert.deepEqual(ids(facts({ ...configs(), network: noWan6 })), []);
	// a zone in a form sewr doesn't write: not judged
	assert.deepEqual(ids(facts(configs({ firewall: { cfg02dc81: { network: ['lan', 'wan'], device: 'eth9' } } }))), []);
});

// --- the zone facing the internet

test('health: a zone that masquerades taking every connection to the router', () => {
	assert.deepEqual(only(facts(configs({ firewall: { cfg03dc81: { input: 'ACCEPT' } } }))), {
		id: 'wan-input:cfg03dc81', severity: 'problem', configs: ['firewall'], page: '/firewall',
		text: 'Zone “wan” masquerades, so it faces the internet, and it takes every connection to the router (input ACCEPT): anyone there can reach SSH and the web interface and every other service the router listens on there.',
	});
	// only what listens there is named
	assert.match(only(facts(configs({ firewall: { cfg03dc81: { input: 'ACCEPT' } }, dropbear: { main: { Interface: 'lan' } } }))).text, /can reach the web interface and every other service the router listens on there\.$/);
	assert.match(only(facts(configs({ firewall: { cfg03dc81: { input: 'ACCEPT' } }, dropbear: { main: { enable: '0' } }, uhttpd: { main: { enabled: '0' } } }))).text,
		/can reach every service the router listens on there\.$/);
	// a zone that doesn't masquerade (lan: ACCEPT on purpose), or one in a form sewr doesn't write
	for (const set of [{ masq: '0' }, { masq: null }, { input: 'accept' }, { family: 'ipv4' }, { masq6: '1' }, { network: null }] as Record<string, string | null>[])
		assert.deepEqual(ids(facts(configs({ firewall: { cfg03dc81: { input: 'ACCEPT', ...set } } }))), [], JSON.stringify(set));
	// where traffic from wan may not go to its chains: wan also in zone lan
	// (fw4 jumps to the first), a zone in a form sewr doesn't write (it may
	// match the same devices), no wan interfaces; or the network config not read
	const accept = { cfg03dc81: { input: 'ACCEPT' } };
	assert.deepEqual(ids(facts(configs({ firewall: { ...accept, cfg02dc81: { network: ['lan', 'wan'] } } }))), ['zone-twice:wan']);
	assert.deepEqual(ids(facts(configs({ firewall: accept }, { firewall: [['zone', 'cfg0edc81', { name: 'iot', network: ['iot'], device: 'eth1' }]] }))), []);
	assert.deepEqual(ids(facts(configs({ firewall: accept, network: { wan: { proto: 'dhcp' } } }, {}))), ['wan-input:cfg03dc81']);
	const { wan: _w, wan6: _w6, ...noWan } = configs({ firewall: accept }).network!;
	assert.deepEqual(ids(facts({ ...configs({ firewall: accept }), network: noWan })), []);
	// an earlier zone with a network on wan's device (fw4 jumps to the first
	// zone with it), or on a device that can't be told; a later one doesn't matter
	const modem: Sec[] = [['interface', 'modem', { device: 'eth1', proto: 'static', ipaddr: '192.168.100.2/24' }]];
	assert.deepEqual(ids(facts(configs({ firewall: { ...accept, cfg02dc81: { network: ['lan', 'modem'] } } }, { network: modem }))), []);
	assert.deepEqual(ids(facts(configs({ firewall: { ...accept, cfg02dc81: { network: ['lan', 'wifi'] } } }, { network: [['interface', 'wifi', { proto: 'static', ipaddr: '192.168.4.1/24' }]] }))), []);
	assert.deepEqual(ids(facts(configs({ firewall: accept }, { network: modem, firewall: [['zone', 'cfg0edc81', { name: 'modem', network: ['modem'], input: 'REJECT' }]] }))), ['wan-input:cfg03dc81']);
	// an earlier zone naming a network that isn't there gives it no device
	assert.deepEqual(ids(facts(configs({ firewall: { ...accept, cfg02dc81: { network: ['lan', 'gone'] } } }))), ['wan-input:cfg03dc81']);
	// wan6 an alias of wan (@wan): its device; wan without a device (a Wi-Fi uplink): can't be told
	assert.deepEqual(ids(facts(configs({ firewall: accept, network: { wan6: { device: '@wan' } } }))), ['wan-input:cfg03dc81']);
	assert.deepEqual(ids(facts(configs({ firewall: accept, network: { wan: { device: null } } }))), []);
	const { network: _n, ...noNetwork } = configs({ firewall: accept });
	assert.deepEqual(ids(facts(noNetwork)), []);
	// forward ACCEPT isn't said: fw4 applies a zone's forward policy only to
	// traffic that leaves through the same zone
	assert.deepEqual(ids(facts(configs({ firewall: { cfg03dc81: { forward: 'ACCEPT' } } }))), []);
});

const rule = (name: string, o: Record<string, string | string[]>): Sec => ['rule', name, { target: 'ACCEPT', ...o }];
const withRules = (rules: Sec[], set: Parameters<typeof configs>[0] = {}, more: Record<string, Sec[]> = {}) =>
	configs(set, { ...more, firewall: [...rules, ...more.firewall ?? []] });

test('health: a rule that opens SSH or the web server to the internet side', () => {
	const ssh = rule('cfg0e92bd', { name: 'Allow-SSH', src: 'wan', proto: 'tcp', dest_port: '22' });
	assert.deepEqual(only(facts(withRules([ssh]))), {
		id: 'wan-open:cfg0e92bd:cfg03dc81', severity: 'problem', configs: ['firewall'], page: '/firewall',
		text: 'Rule “Allow-SSH” opens port 22 to zone “wan”, and zone “wan” masquerades, so it faces the internet: SSH is set to listen there, so anyone there can try to sign in.',
	});
	const text = (o: Record<string, string | string[]>, set: Parameters<typeof configs>[0] = {}) => only(facts(withRules([rule('cfg0e92bd', { src: 'wan', ...o })], set))).text;
	// TCP and UDP (unset), a list, a range, every port, any zone
	assert.match(text({ dest_port: '22 443' }), /^Rule “unnamed” opens ports 22 and 443 to zone “wan”.*: SSH and the web interface are set to listen there/);
	assert.match(text({ proto: 'tcp udp', dest_port: '20-100' }), /opens ports 22 and 80 to zone “wan”/);
	assert.match(text({ proto: 'tcp' }), /opens every port \(ports 22, 80 and 443 too\) to zone “wan”/);
	assert.match(text({ proto: 'all', dest_port: '22' }), /opens every port \(ports 22, 80 and 443 too\)/);
	assert.match(text({ src: '*', dest_port: '80' }), /opens port 80 to zone “wan” and every other zone, .*: the web interface is set to listen there/);
	// SSH on another port; the web server on IPv4 only
	assert.match(text({ dest_port: '2222' }, { dropbear: { main: { Port: '2222' } } }), /opens port 2222 .*SSH is set to listen/);
	assert.match(text({ dest_port: '8080' }, { uhttpd: { main: { listen_http: ['0.0.0.0:8080'] } } }), /opens port 8080 .*the web interface is set to listen/);
	assert.match(text({ dest_port: '8080' }, { uhttpd: { main: { listen_http: ['8080'] } } }), /opens port 8080/);
	// nothing listens everywhere on it: SSH bound to lan, SSH off, the web
	// server on one address, a port nothing uses
	for (const [o, set] of [
		[{ dest_port: '22' }, { dropbear: { main: { Interface: 'lan' } } }], [{ dest_port: '22' }, { dropbear: { main: { DirectInterface: 'lan' } } }],
		[{ dest_port: '22' }, { dropbear: { main: { enable: '0' } } }], [{ dest_port: '80' }, { uhttpd: { main: { listen_http: ['192.168.1.1:80'] } } }],
		[{ dest_port: '80' }, { uhttpd: { main: { enabled: '0' } } }], [{ dest_port: '8443' }, {}],
	] as [Record<string, string>, Parameters<typeof configs>[0]][])
		assert.deepEqual(ids(facts(withRules([rule('cfg0e92bd', { src: 'wan', ...o })], set))), [], JSON.stringify([o, set]));
	// the address families (uhttpd's 0.0.0.0:80 IPv4 only, [::]:80 IPv6
	// only, 80 at least one; dropbear's port both)
	const web = (listen_http: string[], family?: string) => ids(facts(withRules([rule('cfg0e92bd', { src: 'wan', proto: 'tcp', dest_port: '80', ...family ? { family } : {} })],
		{ uhttpd: { main: { listen_http, listen_https: null } } })));
	assert.deepEqual(web(['0.0.0.0:80'], 'ipv6'), []);
	assert.deepEqual(web(['[::]:80'], 'ipv4'), []);
	assert.deepEqual(web(['80'], 'ipv4'), []);
	assert.deepEqual(web(['0.0.0.0:80'], 'ipv4'), ['wan-open:cfg0e92bd:cfg03dc81']);
	assert.deepEqual(web(['[::]:80'], 'ipv6'), ['wan-open:cfg0e92bd:cfg03dc81']);
	assert.deepEqual(web(['80']), ['wan-open:cfg0e92bd:cfg03dc81']);
	assert.deepEqual(ids(facts(withRules([rule('cfg0e92bd', { src: 'wan', proto: 'tcp', dest_port: '22', family: 'ipv6' })]))), ['wan-open:cfg0e92bd:cfg03dc81']);
	// a rule that doesn't open it to everyone there: another protocol, a
	// source, a limit, off, not ACCEPT, forwarded (a dest), from lan
	for (const o of [{ proto: 'udp' }, { src_ip: '198.51.100.0/24' }, { src_port: '1024' }, { dest_ip: '192.0.2.1' }, { limit: '10/min' }, { enabled: '0' },
		{ target: 'REJECT' }, { target: 'DROP' }, { dest: 'lan' }, { src: 'lan' }, { family: 'ipx' }] as Record<string, string>[])
		assert.deepEqual(ids(facts(withRules([rule('cfg0e92bd', { src: 'wan', dest_port: '22', ...o })]))), [], JSON.stringify(o));
	// a rule in a form sewr doesn't write (LuCI's MAC match, a ! before the port)
	for (const o of [{ src_mac: '00:00:5e:00:53:01' }, { dest_port: '!22' }, { enabled: 'yes' }] as Record<string, string>[])
		assert.deepEqual(ids(facts(withRules([rule('cfg0e92bd', { src: 'wan', dest_port: '22', ...o })]))), [], JSON.stringify(o));
});

test('health: an open port isn\'t said where something may come before the rule', () => {
	const ssh = rule('cfg0f92bd', { name: 'Allow-SSH', src: 'wan', proto: 'tcp', dest_port: '22' });
	const said = (rules: Sec[], more: Record<string, Sec[]> = {}) => ids(facts(withRules(rules, {}, more)));
	// a rule before it that rejects or drops the port (from wan, or from any zone anywhere)
	assert.deepEqual(said([rule('cfg0e92bd', { src: 'wan', dest_port: '22', target: 'REJECT', src_ip: '198.51.100.7' }), ssh]), []);
	assert.deepEqual(said([ssh, rule('cfg1092bd', { src: '*', proto: 'tcp', dest_port: '1-1024', target: 'DROP' })]), []);
	// ... after it from wan, or rejecting another port: it's said
	assert.deepEqual(said([ssh, rule('cfg1092bd', { src: 'wan', dest_port: '22', target: 'REJECT' })]), ['wan-open:cfg0f92bd:cfg03dc81']);
	assert.deepEqual(said([rule('cfg0e92bd', { src: 'wan', dest_port: '23', target: 'REJECT' }), ssh]), ['wan-open:cfg0f92bd:cfg03dc81']);
	// a rule before it from wan in a form sewr doesn't write; an include; a
	// port forward from wan that takes 22 (DNAT comes first), or one not read
	assert.deepEqual(said([rule('cfg0e92bd', { src: 'wan', src_mac: '00:00:5e:00:53:01', target: 'REJECT' }), ssh]), []);
	assert.deepEqual(said([ssh, ['include', 'cfg1192bd', { path: '/etc/firewall.user', fw4_compatible: '1' }]]), []);
	assert.deepEqual(said([ssh, ['redirect', 'cfg113b4c', { name: 'To-NAS', src: 'wan', src_dport: '22', dest: 'lan', dest_ip: '192.168.1.20', target: 'DNAT' }]]), []);
	assert.deepEqual(said([ssh, ['redirect', 'cfg113b4c', { src: 'wan', src_dport: '22', dest_ip: '192.168.1.20', target: 'DNAT', limit: '5/sec' }]]), []);
	// ... a port forward of another port, or from lan: it's said
	assert.deepEqual(said([ssh, ['redirect', 'cfg113b4c', { src: 'wan', src_dport: '2222', dest: 'lan', dest_ip: '192.168.1.20', target: 'DNAT' }]]), ['wan-open:cfg0f92bd:cfg03dc81']);
	// zone wan takes everything already: that's what's said
	assert.deepEqual(ids(facts(withRules([ssh], { firewall: { cfg03dc81: { input: 'ACCEPT' } } }))), ['wan-input:cfg03dc81']);
});

test('health: the firewall cases fw4 itself is checked on (fixtures/health-fw4-cases.ts)', () => {
	for (const c of HEALTH_FW4_CASES) {
		const got = find(facts(c.configs)).filter(f => /^(wan|guest)-/.test(f.id)).map(f => f.id);
		assert.deepEqual(got, c.ids, c.name);
	}
});

// --- SSH

test('health: root may sign in over SSH with a password while it has a key', () => {
	const f = only(facts(configs(), { keys: [KEY] }));
	assert.deepEqual(f, {
		id: 'ssh-password:main', severity: 'warning', configs: ['dropbear'], page: '/admin',
		text: 'SSH on port 22 lets root sign in with a password, though root has an SSH key: a password can be guessed, a key can\'t.',
		fix: { config: 'dropbear', section: 'main', set: { RootPasswordAuth: '0' }, what: 'root\'s password sign-in off for SSH on port 22: root signs in with its key there, other users as before.' },
	});
	// as the page writes it too
	assert.deepEqual(ids(facts(configs({ dropbear: { main: { PasswordAuth: '1', RootPasswordAuth: null } } }), { keys: [KEY] })), ['ssh-password:main']);
	// no key root signs in with as it is (one with options is for something else), or not read
	for (const keys of [[], [RESTRICTED], undefined])
		assert.deepEqual(ids(facts(configs(), keys ? { keys } : {})), [], JSON.stringify(keys?.length));
	// dropbear takes the first line with a key's blob: options there make
	// it restricted, a plain line after it doesn't count
	const twice = keyLines({ keys: [{ line: 1, type: 'ssh-ed25519', key: KEY_B64, comment: 'me', options: 'command="echo FORCED"' }, { line: 2, type: 'ssh-ed25519', key: KEY_B64, comment: 'me' }] });
	assert.deepEqual(ids(facts(configs(), { keys: twice })), []);
	assert.deepEqual(ids(facts(configs(), { keys: [...twice].reverse().map((k, i) => ({ ...k, line: i + 1 })) })), ['ssh-password:main'], 'the plain line first');
	// passwords off, for root or all; root not allowed; the server off; a form sewr doesn't write
	for (const set of [{ RootPasswordAuth: '0' }, { PasswordAuth: '0' }, { RootLogin: '0' }, { enable: '0' }, { PasswordAuth: 'yes' }, { ForceCommand: '/bin/true' }] as Record<string, string>[])
		assert.deepEqual(ids(facts(configs({ dropbear: { main: set } }), { keys: [KEY] })), [], JSON.stringify(set));
	// two servers, one keys-only
	const two = configs({}, { dropbear: [['dropbear', 'cfg02c1d5', { enable: '1', Port: '2222', PasswordAuth: '0' }]] });
	assert.deepEqual(ids(facts(two, { keys: [KEY] })), ['ssh-password:main']);
});

// the log as logd keeps it: dropbear's lines (authpriv), and a process list
let id = 0;
const line = (msg: string, facility = 'authpriv'): LogEntry => ({ id: ++id, time: 0, severity: 'notice', facility, message: msg });
const pubkey = (pid: number, user = 'root', fp = FP) => line(`dropbear[${pid}]: Pubkey auth succeeded for '${user}' with ssh-ed25519 key ${fp} from 192.0.2.10:50022`);
const proc = (pid: number, ppid: number, name = 'dropbear'): Process => ({ pid, ppid, name, user: 'root', state: 'S', cmd: name, rss: 0, ticks: 0, start: '1', kernel: false, self: false });
// procd's SSH server: the plugin marks it as dropbear's main process
const SERVER: Process = { ...proc(1300, 1), service: 'dropbear' };
// a process list as the plugin answers it, procd's marks in it
const listed = (list: Process[]) => ({ list, complete: true, services: true });

test('health: root\'s password off is offered only when the log shows root\'s key working, and nobody relying on a password', () => {
	const f = facts(configs(), { keys: [KEY] });
	const finding = find(f)[0];
	const ok: FixFacts = { staged: {}, log: [pubkey(1340)], processes: listed([SERVER]) };
	assert.equal(fixWithheld(finding, f, ok), undefined);
	// a session open now whose sign-in the log shows (by its key): still offered
	assert.equal(fixWithheld(finding, f, { ...ok, log: [pubkey(1340), pubkey(1350)], processes: listed([SERVER, proc(1350, 1300), proc(1351, 1350, 'ash')]) }), undefined);
	const withheld = (x: Partial<FixFacts>) => fixWithheld(finding, f, { ...ok, ...x });
	assert.equal(withheld({ staged: { dropbear: [['set', 'main', 'Port', '22']] } }), 'dropbear has changes staged: apply or revert them first.');
	assert.equal(withheld({ staged: undefined }), 'sewr can\'t read the staged changes.');
	assert.equal(withheld({ log: undefined }), 'sewr can\'t read the system log, so it can\'t tell whether root\'s key works.');
	assert.equal(withheld({ log: [] }), 'The system log doesn\'t show root signing in with its SSH key since the log began: sign in over SSH with the key once, then Check again.');
	// another key, another user's, a key with options, a line not from authpriv (logger can write one)
	assert.match(withheld({ log: [pubkey(1340, 'root', 'SHA256:else')] })!, /doesn't show root signing in/);
	assert.match(withheld({ log: [pubkey(1340, 'admin')] })!, /doesn't show root signing in/);
	assert.match(fixWithheld(find(facts(configs(), { keys: [KEY, RESTRICTED] }))[0], facts(configs(), { keys: [KEY, RESTRICTED] }), { ...ok, log: [pubkey(1340, 'root', 'SHA256:aCZeGYd4w9eL8SVp/dm6gHi5Q0ToNPgDYzvGYAHz2vU')] })!, /doesn't show root signing in/);
	assert.match(withheld({ log: [line(pubkey(1340).message, 'user')] })!, /doesn't show root signing in/);
	// root signing in with a password, or a blank one, anywhere in the log
	assert.equal(withheld({ log: [line('dropbear[1320]: Password auth succeeded for \'root\' from 192.0.2.11:50000'), pubkey(1340)] }),
		'The system log shows root signing in over SSH with a password: someone still uses it.');
	assert.match(withheld({ log: [pubkey(1340), line('dropbear[1360]: Auth succeeded with blank password for \'root\' from 192.0.2.11:50000')] })!, /with a password/);
	// another user's password: root's off doesn't touch it
	assert.equal(withheld({ log: [line('dropbear[1320]: Password auth succeeded for \'admin\' from 192.0.2.11:50000'), pubkey(1340)] }), undefined);
	// a session open now the log doesn't show signing in (an SSH tunnel with a password, maybe); processes not read
	assert.equal(withheld({ processes: listed([SERVER, proc(1390, 1300)]) }), 'An SSH session is open whose sign-in the system log doesn\'t show: it may use root\'s password.');
	assert.match(withheld({ processes: undefined })!, /can't see the router's processes/);
	assert.match(withheld({ processes: { ...listed([SERVER]), complete: false } })!, /can't see the router's processes/);
	// a session its server left when it restarted (its parent init, as the
	// server's is): not a server procd has, so its sign-in must be in the log
	assert.match(withheld({ processes: listed([SERVER, proc(1250, 1), proc(1251, 1250, 'ash')]) })!, /An SSH session is open/);
	assert.equal(withheld({ log: [pubkey(1340), pubkey(1250)], processes: listed([SERVER, proc(1250, 1)]) }), undefined);
	// the servers are the processes the plugin marks as dropbear's (procd's
	// main pids): one unmarked is a session, whose sign-in the log must show
	assert.match(withheld({ processes: listed([proc(1300, 1)]) })!, /An SSH session is open/);
	assert.match(withheld({ processes: listed([{ ...SERVER, service: 'uhttpd' }]) })!, /An SSH session is open/);
	assert.equal(withheld({ log: [pubkey(1340), pubkey(1300)], processes: listed([proc(1300, 1)]) }), undefined);
	// procd couldn't be asked (services false), or a router whose list has
	// no marks at all (an older sewr): which is a server can't be told, not
	// "no servers"
	const cant = 'sewr can\'t tell which dropbear processes are SSH servers, so it can\'t tell them from SSH sessions open now.';
	assert.equal(withheld({ processes: { ...listed([SERVER]), services: false } }), cant);
	assert.equal(withheld({ processes: { list: [SERVER], complete: true } }), cant);
	assert.equal(withheld({ log: [pubkey(1340), pubkey(1300)], processes: { list: [proc(1300, 1)], complete: true } }), cant);
});

// --- Wi-Fi, flash, services

test('health: a radio with a Wi-Fi network on and no country code', () => {
	const on = { wireless: { default_radio0: { disabled: '0' } } };
	assert.deepEqual(only(facts(configs(on))), {
		id: 'wifi-country:radio0', severity: 'warning', configs: ['wireless'], page: '/wireless/settings',
		text: 'Radio radio0 (5 GHz) has no country code, and Wi-Fi network OpenWrt is on it: its channels and power are then limited to what\'s allowed everywhere (00), or follow its hardware, not the rules where you are.',
	});
	assert.deepEqual(ids(facts(configs({ wireless: { default_radio0: { disabled: null } } }))), ['wifi-country:radio0']);
	// another radio with a country (iw reg set is the router's), or one in a form sewr doesn't write: none said
	assert.deepEqual(ids(facts(configs({ wireless: { ...on.wireless, radio1: { country: 'DE' } } }))), []);
	assert.deepEqual(ids(facts(configs({ wireless: { ...on.wireless, radio1: { no_such_option: '1' } } }))), []);
	// a country (00, the world's, is one), the radio off, its networks off, a form sewr doesn't write
	for (const set of [{ radio0: { country: 'DE' } }, { radio0: { country: '00' } }, { radio0: { disabled: '1' } }, { default_radio0: { disabled: 'yes' } },
		{ radio0: { no_such_option: '1' } }] as Record<string, Record<string, string>>[])
		assert.deepEqual(ids(facts(configs({ wireless: { ...on.wireless, ...set, default_radio0: { ...on.wireless.default_radio0, ...set.default_radio0 } } }))), [], JSON.stringify(set));
});

test('health: less than 1 MiB of flash free', () => {
	assert.deepEqual(only(facts(configs(), { info: { root: { total: 6144, used: 5400, avail: 600, free: 744 } } })), {
		id: 'flash-low', severity: 'warning', configs: [], page: '/packages',
		text: 'Only 600 KiB of the router\'s flash is free: installing a package may fail, and so may saving settings or keeping the history of applies.',
	});
	// no avail (older procd): total less used
	assert.deepEqual(ids(facts(configs(), { info: { root: { total: 6144, used: 5500 } } })), ['flash-low']);
	for (const info of [{ root: { total: 6144, used: 5000, avail: 1024 } }, { root: { total: 0, used: 0, avail: 0 } }, {}, undefined])
		assert.deepEqual(ids(facts(configs(), { info })), [], JSON.stringify(info));
});

test('health: a core service enabled at boot not running, in both reads, that its config says should', () => {
	const stopped = (name: string, list = RUNNING) => list.map(s => (s.name === name ? { ...s, running: false } : s));
	const said = (reads: Service[][], c = configs()) => serviceFindings(reads, c).map(f => f.id);
	assert.deepEqual(serviceFindings([stopped('dnsmasq'), stopped('dnsmasq')], configs()), [{
		id: 'service:dnsmasq', severity: 'problem', configs: [], page: '/services',
		text: 'dnsmasq is set to start at boot but isn\'t running: the DHCP and DNS it serves are down.',
	}]);
	// what's down is the daemon's own (another may do the same work)
	const why = Object.fromEntries(['odhcpd', 'dropbear', 'uhttpd', 'sysntpd', 'log'].map(n => [n, serviceFindings([stopped(n), stopped(n)], configs())[0]?.text]));
	assert.deepEqual(why, {
		odhcpd: 'odhcpd is set to start at boot but isn\'t running: the IPv6 router advertisements and DHCPv6 it serves are down.',
		dropbear: 'dropbear is set to start at boot but isn\'t running: SSH through it is down.',
		uhttpd: 'uhttpd is set to start at boot but isn\'t running: the web interface it serves is down.',
		sysntpd: 'sysntpd is set to start at boot but isn\'t running: it doesn\'t keep the router\'s clock, and certificates and schedules depend on the clock.',
		log: 'log is set to start at boot but isn\'t running: logd\'s system log isn\'t kept.',
	});
	// running again in the second read (restarting); not enabled; not a core service
	assert.deepEqual(said([stopped('dnsmasq'), RUNNING]), []);
	assert.deepEqual(said([RUNNING.map(s => (s.name === 'dnsmasq' ? { ...s, enabled: false, running: false } : s))]), []);
	assert.deepEqual(said([[...RUNNING, { name: 'adblock', enabled: true, running: false }]]), []);
	// its config says it doesn't run: every dnsmasq off, dropbear off or bound
	// to an interface, NTP off or without servers; or in a form not read here
	const off: [string, Parameters<typeof configs>[0]][] = [
		['dnsmasq', { dhcp: { cfg01411c: { disabled: '1' } } }], ['dnsmasq', { dhcp: { cfg01411c: { disabled: 'yes' } } }],
		['dropbear', { dropbear: { main: { enable: '0' } } }], ['dropbear', { dropbear: { main: { Interface: 'lan' } } }], ['dropbear', { dropbear: { main: { PasswordAuth: 'yes' } } }],
		['dropbear', { dropbear: { main: { enable: 'on' } } }],
		['uhttpd', { uhttpd: { main: { enabled: '0' } } }], ['sysntpd', { system: { ntp: { enabled: '0' } } }], ['sysntpd', { system: { ntp: { server: null } } }],
	];
	for (const [name, set] of off) assert.deepEqual(said([stopped(name), stopped(name)], configs(set)), [], JSON.stringify(set));
	// its config not read
	const { dhcp: _, ...noDhcp } = configs();
	assert.deepEqual(said([stopped('dnsmasq'), stopped('dnsmasq')], noDhcp), []);
});

// --- a guest zone

const GUEST: Record<string, Sec[]> = {
	network: [['device', 'cfg070f15', { name: 'br-guest', type: 'bridge', ports: ['eth2'] }], ['interface', 'guest', { device: 'br-guest', proto: 'static', ipaddr: '192.168.3.1', netmask: '255.255.255.0' }]],
	firewall: [
		['zone', 'cfg0edc81', { name: 'guest', network: ['guest'], input: 'ACCEPT', output: 'ACCEPT', forward: 'REJECT' }],
		['forwarding', 'cfg0fad58', { src: 'guest', dest: 'wan' }],
		['rule', 'cfg1092bd', { name: 'Guest-DNS', src: 'guest', dest_port: '53', target: 'ACCEPT' }],
		['rule', 'cfg1192bd', { name: 'Guest-DHCP', src: 'guest', proto: 'udp', dest_port: '67-68', family: 'ipv4', target: 'ACCEPT' }],
	],
	dhcp: [['dhcp', 'guest', { interface: 'guest', start: '100', limit: '150', leasetime: '1h' }]],
};
const guest = (set: Parameters<typeof configs>[0] = {}, more: Sec[] = []) => configs(set, { ...GUEST, firewall: [...GUEST.firewall, ...more] });

test('health: a guest zone with DHCP and DNS rules taking every connection to the router, and why there\'s no fix', () => {
	const f = only(facts(guest()));
	assert.deepEqual(f, {
		id: 'guest-input:cfg0edc81', severity: 'warning', configs: ['firewall'], page: '/firewall',
		text: 'Zone “guest” takes every connection to the router (input ACCEPT), though it has rules for DHCP and DNS: its clients can reach SSH and the web interface and every other service the router listens on there too.',
		noFix: 'sewr can\'t be sure that no one, perhaps you, reaches the router from this zone in a way it can\'t see; set input on the Firewall page, where the apply rolls back if it cuts you off.',
	});
	// no DNS over TCP, no DHCP, input REJECT already, a rule in a form sewr doesn't write
	for (const set of [{ cfg1092bd: { proto: 'udp' } }, { cfg1192bd: { enabled: '0' } }, { cfg0edc81: { input: 'REJECT' } }, { cfg1092bd: { src_mac: '00:00:5e:00:53:02' } },
		{ cfg1192bd: { family: 'ipv6' } }] as Record<string, Record<string, string>>[])
		assert.deepEqual(ids(facts(guest({ firewall: set }))), [], JSON.stringify(set));
	// a zone that masquerades: it faces the internet, and that's what's said
	assert.deepEqual(ids(facts(guest({ firewall: { cfg0edc81: { masq: '1' } } }))), ['wan-input:cfg0edc81']);
	// the page: no Stage fix, the reason to a login that may change the firewall, not to others
	const load = { facts: facts(guest()), findings: [f], fixes: { staged: {} } as FixFacts };
	assert.deepEqual(healthRow(f, load, () => true), { id: f.id, problem: false, mark: '!', text: f.text, page: { path: '/firewall', title: 'Firewall' }, offered: false, withheld: f.noFix });
	assert.equal(healthRow(f, load, () => false).withheld, undefined);
});

// --- staging a fix

const access = (r: ReturnType<typeof router>) => new Map([...r.grants].map(k => [k, true]));

test('health: the Overview\'s count is one request: the configs, the system\'s facts, root\'s keys; no services', async () => {
	const r = router(configs(), { 'sewr-system.keys': keysReply });
	assert.deepEqual((await loadHealthCount(r.ubus, access(r))).map(f => f.id), ['ssh-password:main']);
	assert.deepEqual(r.requests, [['sewr.committed', 'system.info', 'sewr-system.keys']]);
	assert.deepEqual(r.bodies[0][0].params[3], { configs: ['network', 'dhcp', 'firewall', 'wireless', 'dropbear', 'uhttpd', 'system'] });
	// not allowed the keys: not asked
	const r4 = router(configs());
	await loadHealthCount(r4.ubus, new Map([[accessKey(healthAccess.committed), true]]));
	assert.deepEqual(r4.requests, [['sewr.committed', 'system.info']]);
	// the session gone
	const r5 = router(configs());
	r5.override = () => denied;
	await assert.rejects(loadHealthCount(r5.ubus, access(r5)), (e: any) => e.accessDenied);
});

test('health: the page reads the services in a request of their own, and again only when one isn\'t running', async () => {
	const r = router(configs());
	const h = await loadHealthPage(r.ubus, access(r), { recheckMs: 0 });
	assert.deepEqual(r.requests.map(q => q.join(' ')).sort(), ['rc.list sewr.pending system.info', 'sewr.committed system.info sewr-system.keys uci.changes']);
	assert.deepEqual(h.findings, []);
	// dnsmasq stopped: read again, still stopped: said
	const stopped = Object.fromEntries(RUNNING.map(s => [s.name, { enabled: true, running: s.name === 'dnsmasq' ? false : s.running }]));
	const r2 = router(configs(), { 'rc.list': stopped });
	assert.deepEqual((await loadHealthPage(r2.ubus, access(r2), { recheckMs: 0 })).findings.map(f => f.id), ['service:dnsmasq']);
	assert.equal(r2.requests.filter(q => q.includes('rc.list')).length, 2);
	// ... running again by then: not said
	let n = 0;
	const r3 = router(configs(), { 'rc.list': () => (n++ ? Object.fromEntries(RUNNING.map(s => [s.name, { enabled: true, running: s.running }])) : stopped) });
	assert.deepEqual((await loadHealthPage(r3.ubus, access(r3), { recheckMs: 0 })).findings, []);
	// an apply waiting (anyone's), now or by the second read, or the router
	// up less than 2 minutes: services aren't said
	const waiting = router(configs(), { 'rc.list': stopped });
	waiting.otherApply();
	assert.deepEqual((await loadHealthPage(waiting.ubus, access(waiting), { recheckMs: 0 })).findings, []);
	assert.equal(waiting.requests.filter(q => q.includes('rc.list')).length, 1, 'not read again');
	const r6 = router(configs(), { 'rc.list': () => (n++ % 2 ? (r6.otherApply(), stopped) : stopped) });
	n = 0;
	assert.deepEqual((await loadHealthPage(r6.ubus, access(r6), { recheckMs: 0 })).findings, []);
	const booting = router(configs(), { 'rc.list': stopped, 'system.info': { uptime: 60, root: { total: 6144, used: 2048, avail: 4096 } } });
	assert.deepEqual((await loadHealthPage(booting.ubus, access(booting), { recheckMs: 0 })).findings, []);
	// not allowed rc list: not asked
	const r4 = router(configs());
	await loadHealthPage(r4.ubus, new Map([[accessKey(healthAccess.committed), true]]));
	assert.ok(!r4.requests.flat().includes('rc.list'));
});

test('health: the page\'s load reads what the fixes need, only for findings that have one', async () => {
	const k = router(configs(), { 'sewr-system.keys': keysReply });
	const h = await loadHealthPage(k.ubus, access(k));
	assert.deepEqual(k.requests.at(-1), ['log.read', 'sewr-monitor.processes']);
	// the processes with procd's marks: asked for (the Processes page doesn't)
	assert.deepEqual(k.bodies.at(-1).find((b: any) => b.params[1] === 'sewr-monitor').params[3], { services: true });
	assert.deepEqual(h.fixes.log, []);
	assert.deepEqual(h.fixes.processes, { list: [], complete: true, services: true });
	// the guest zone's finding has no fix: nothing more is read for it
	const g = router(guest());
	await loadHealthPage(g.ubus, access(g));
	assert.ok(!g.requests.flat().some(c => /conntrack|interface\.dump|log\.read/.test(c)), JSON.stringify(g.requests));
	// procd's service list isn't asked: the plugin's marks tell the servers
	assert.ok(!k.requests.flat().includes('service.list'));
});

// the log showing root's key, and dropbear's server (1300) and a session
// (1340) running; mark: the server's, flag: what the processes reply says
// of procd (services)
function signedIn(mark: object = {}, flag: object = {}) {
	const r = router(configs(), {
		'sewr-system.keys': keysReply,
		'log.read': { log: [{ id: 1, priority: 85, time: 0, msg: `dropbear[1340]: Pubkey auth succeeded for 'root' with ssh-ed25519 key ${FP} from 192.0.2.10:50022` }] },
		'sewr-monitor.processes': {
			processes: [
				{ pid: 1300, ppid: 1, comm: 'dropbear', cmd: '/usr/sbin/dropbear -F -p 22', start: '1', ...mark },
				{ pid: 1340, ppid: 1300, comm: 'dropbear', cmd: '/usr/sbin/dropbear -F -p 22 -2 9', start: '2' },
			],
			truncated: false, ...flag,
		},
	});
	return r;
}

test('health: SSH\'s fix tells the servers by the processes reply\'s marks; procd not asked, or no marks, withholds it', async () => {
	const fix = async (r: ReturnType<typeof router>) => {
		const h = await loadHealthPage(r.ubus, access(r), { recheckMs: 0 });
		return fixWithheld(h.findings.find(f => f.id === 'ssh-password:main')!, h.facts, h.fixes);
	};
	// marked: the server's; 1340 signed in where the log shows
	const marked = signedIn({ service: 'dropbear', instance: 'instance1' }, { services: true });
	assert.equal(await fix(marked), undefined);
	assert.ok(!marked.requests.flat().includes('service.list'));
	// procd answered, nothing marked: 1300 is a session the log doesn't show
	assert.match((await fix(signedIn({}, { services: true })))!, /An SSH session is open/);
	// procd couldn't be asked: can't tell
	const cant = 'sewr can\'t tell which dropbear processes are SSH servers, so it can\'t tell them from SSH sessions open now.';
	assert.equal(await fix(signedIn({ service: 'dropbear' }, { services: false })), cant);
	// an older router: no services flag, no marks
	assert.equal(await fix(signedIn()), cant);
	// one that refuses the argument (a ucode method takes no other): asked
	// again without it, no marks, so can't tell, not "can't see the processes"
	const older = signedIn();
	const answer = older.override!;
	older.override = c => c.object === 'sewr-monitor' && c.method === 'processes' && (c.params as any)?.services !== undefined ? { result: [2] } : answer(c);
	assert.equal(await fix(older), cant);
	const asked = older.bodies.flat().filter((b: any) => b.params[1] === 'sewr-monitor').map((b: any) => b.params[3] ?? {});
	assert.deepEqual(asked, [{ services: true }, {}]);
});

// what a fix staged: rpcd's changes, and what preflight says of them
// against the committed configs
function stagedView(c: PreflightConfigs, r: ReturnType<typeof router>, config: string) {
	const staged: PreflightConfigs = { ...c };
	const sections = Object.fromEntries(Object.entries(c[config]!).map(([n, s]) => [n, { ...s }])) as Record<string, UciSection>;
	for (const [op, section, option, value] of r.changes(config)) if (op === 'set' && option && value !== undefined) (sections[section] as any)[option] = value;
	staged[config] = sections;
	return staged;
}

test('health: SSH\'s fix stages root\'s password sign-in off on that server, and nothing else; then it\'s gone', async () => {
	const c = configs();
	// (the fingerprint dropbear logged for the key)
	const fp = FP;
	const r = router(c, {
		'sewr-system.keys': keysReply,
		'log.read': { log: [{ id: 1, priority: 85, time: 0, msg: `dropbear[1340]: Pubkey auth succeeded for 'root' with ssh-ed25519 key ${fp} from 192.0.2.10:50022` }] },
		'sewr-monitor.processes': { processes: [{ pid: 1300, ppid: 1, comm: 'dropbear', start: '1', service: 'dropbear' }], truncated: false, services: true },
	});
	const h = await loadHealthPage(r.ubus, access(r), { recheckMs: 0 });
	const f = h.findings.find(x => x.id === 'ssh-password:main')!;
	assert.equal(fixWithheld(f, h.facts, h.fixes), undefined);
	assert.deepEqual(await stageHealthFix(r.ubus, access(r), f.id), { staged: true });
	assert.deepEqual(r.changes('dropbear'), [['set', 'main', 'RootPasswordAuth', '0']]);
	assert.deepEqual(r.changes('firewall'), []);
	const staged = stagedView(c, r, 'dropbear');
	assert.deepEqual(preflight({ staged, committed: c, changes: { dropbear: r.changes('dropbear') } }), []);
	// applied: the finding is gone
	assert.deepEqual(healthFindings({ ...h.facts, configs: staged }).map(x => x.id), []);
	// again, with it staged: refused, nothing more staged
	assert.match((await stageHealthFix(r.ubus, access(r), f.id) as { refused: string }).refused, /dropbear has changes staged/);
	assert.equal(r.changes('dropbear').length, 1);
});

test('health: a fix isn\'t staged when the router changed since, or it isn\'t safe now', async () => {
	// root signed in with a password by now
	const r = router(configs(), {
		'sewr-system.keys': keysReply,
		'log.read': { log: [{ id: 1, priority: 85, time: 0, msg: 'dropbear[1320]: Password auth succeeded for \'root\' from 192.0.2.11:50000' }] },
	});
	assert.match((await stageHealthFix(r.ubus, access(r), 'ssh-password:main') as { refused: string }).refused, /with a password/);
	assert.ok(!r.requests.flat().includes('rc.list'), 'staging doesn\'t read the services');
	assert.deepEqual(r.changes('dropbear'), []);
	// gone: nothing staged
	assert.deepEqual(await stageHealthFix(r.ubus, access(r), 'ssh-password:nothere'), { refused: 'It isn\'t there any more: the page shows the router as it is now.' });
	// a finding without a fix (the guest zone's too)
	const w = router(configs({ firewall: { cfg03dc81: { input: 'ACCEPT' } } }));
	assert.match((await stageHealthFix(w.ubus, access(w), 'wan-input:cfg03dc81') as { refused: string }).refused, /isn't there any more/);
	const g = router(guest());
	assert.match((await stageHealthFix(g.ubus, access(g), 'guest-input:cfg0edc81') as { refused: string }).refused, /isn't there any more/);
	assert.deepEqual(g.changes('firewall'), []);
});

test('health: DEFAULT is 25.12\'s (every section in a form the checks read)', () => {
	// (so the default finding nothing is the checks' doing, not sections skipped)
	const c = configs();
	const zones = Object.values(c.firewall!).filter(s => s['.type'] === 'zone');
	assert.equal(zones.length, 2);
	assert.ok(DEFAULT.dropbear.length === 1 && DEFAULT.uhttpd.length === 2);
	// the default zones, an open SSH rule added: said, so wan and its rules are read
	assert.deepEqual(ids(facts(withRules([rule('cfg0e92bd', { src: 'wan', dest_port: '22' })]))), ['wan-open:cfg0e92bd:cfg03dc81']);
});

// (a finding's fields, for the type checker)
export type { HealthFinding };

// --- the page's rows

test('health: a row: its page only where the session may open it; a fix withheld says what it would stage', () => {
	const c = configs({}, {});
	const load = { facts: facts(c, { keys: [KEY] }), findings: find(facts(c, { keys: [KEY] })), fixes: { staged: {}, log: [] } as FixFacts };
	const row = healthRow(load.findings[0], load, () => true, p => p !== '/admin');
	assert.equal(row.page, undefined);
	assert.equal(row.offered, false);
	assert.match(row.withheld!, /doesn't show root signing in/);
	assert.equal(row.fix, 'root\'s password sign-in off for SSH on port 22: root signs in with its key there, other users as before.');
	assert.deepEqual(healthRow(load.findings[0], load, () => true).page, { path: '/admin', title: 'Administration' });
	// no fix for a login that may not stage: no reason either
	assert.equal(healthRow(load.findings[0], load, () => false).withheld, undefined);
});

test('health: a revisit shows the session\'s last check at once, stale (no fix staged from it) until its own answers', async () => {
	clearCache();
	const r = router(configs(), {
		'sewr-system.keys': keysReply,
		'log.read': { log: [{ id: 1, priority: 85, time: 0, msg: `dropbear[1340]: Pubkey auth succeeded for 'root' with ssh-ed25519 key ${FP} from 192.0.2.10:50022` }] },
		'sewr-monitor.processes': { processes: [{ pid: 1300, ppid: 1, comm: 'dropbear', cmd: '/usr/sbin/dropbear -F -p 22', start: '1', service: 'dropbear' }], truncated: false, services: true },
	});
	r.ubus.sid = '0123456789abcdef0123456789abcdef';
	const first = new HealthPage(r.ubus, access(r), undefined, undefined, { recheckMs: 0 });
	assert.equal(first.state.load, undefined, 'nothing kept yet');
	await first.load();
	const again = new HealthPage(r.ubus, access(r), undefined, undefined, { recheckMs: 0 });
	assert.equal(again.state.load, first.state.load);
	assert.equal(again.state.stale, true);
	assert.equal(again.rows(true)[0].id, 'ssh-password:main');
	assert.equal(again.ready, false);
	assert.equal(await again.stage('ssh-password:main'), false);
	await again.load();
	assert.equal(again.state.stale, false);
	assert.equal(again.ready, true);
	// another session's isn't shown
	r.ubus.sid = 'fedcba9876543210fedcba9876543210';
	assert.equal(new HealthPage(r.ubus, access(r)).state.load, undefined);
	clearCache();
});

test('health: a fix staged is staged in its row until the page reads the router again; a second Stage fix isn\'t sent', async () => {
	const r = router(configs(), {
		'sewr-system.keys': keysReply,
		'log.read': { log: [{ id: 1, priority: 85, time: 0, msg: `dropbear[1340]: Pubkey auth succeeded for 'root' with ssh-ed25519 key ${FP} from 192.0.2.10:50022` }] },
		'sewr-monitor.processes': { processes: [{ pid: 1300, ppid: 1, comm: 'dropbear', cmd: '/usr/sbin/dropbear -F -p 22', start: '1', service: 'dropbear' }], truncated: false, services: true },
	});
	const changes = new Changes(new Uci(r.ubus));
	const page = new HealthPage(r.ubus, access(r), changes, undefined, { recheckMs: 0 });
	await page.load();
	assert.equal(page.rows(true)[0].offered, true);
	assert.equal(await page.stage('ssh-password:main'), true);
	assert.equal(page.state.result?.text, 'Staged: apply it from the bar.');
	assert.deepEqual(page.rows(true)[0], { ...page.rows(true)[0], offered: false, staged: true });
	const sent = r.requests.length;
	assert.equal(await page.stage('ssh-password:main'), false);
	assert.equal(r.requests.length, sent, 'nothing asked');
	assert.equal(page.state.result?.text, 'Staged: apply it from the bar.', 'the success stays');
	changes.stop();
});

// --- what the SSH fix looks at

test('health: dropbear\'s processes are told by their command line, not their kernel name (fexecve: a number before Linux 6.14)', () => {
	const f = facts(configs(), { keys: [KEY] });
	const finding = find(f)[0];
	const p = (pid: number, ppid: number, comm: string, cmd: string, state = 'S'): Process => ({ ...proc(pid, ppid), name: comm, cmd, state });
	const x = (list: Process[]): FixFacts => ({ staged: {}, log: [pubkey(1340)], processes: listed(list) });
	const server = { ...p(1300, 1, '5', '/usr/sbin/dropbear -F -P /var/run/dropbear.main.pid -p 22 -K 300 -T 3'), service: 'dropbear' };
	assert.equal(fixWithheld(finding, f, x([server])), undefined);
	// a session whose kernel name is the fd it was run from
	assert.match(fixWithheld(finding, f, x([server, p(1390, 1, '5', '/usr/sbin/dropbear -F -P /var/run/dropbear.main.pid -p 22 -K 300 -T 3 -2 9')]))!, /An SSH session is open/);
	// a process whose command line can't be read (not a kernel thread, not a zombie): may be one
	assert.match(fixWithheld(finding, f, x([server, p(1391, 1, '7', '')]))!, /An SSH session is open/);
	assert.equal(fixWithheld(finding, f, x([server, p(1392, 1, 'ash', '/bin/ash'), { ...p(1393, 2, 'kworker/0:1', ''), kernel: true }, p(1394, 1, '5', '', 'Z')])), undefined);
});
