// The Health page's checks of the router's settings as they are now, and
// the Overview's count of what they find: said only where certain. The
// page adds the services and the fixes (health-page.ts); the count is
// these alone, from one request (the configs as committed, the system's
// facts and root's SSH keys), so it stays cheap.
//
// What it looks at, as committed (the sewr plugin's `committed`: rpcd's
// uci get would show the session's staged changes too):
// - the checks before applying (preflight.ts) on the committed configs:
//   subnets that overlap, a DHCP range outside its subnet, leases that
//   clash, port forwards that take the same port, a zone naming a zone
//   that isn't there, a network in two zones, a VLAN ID twice, a port in
//   two bridges (a zone naming a network that isn't there is left out: a
//   factory config's wan6 on a router with one port);
// - wan-input: a zone that masquerades (so it faces the internet) taking
//   every connection to the router (input ACCEPT);
// - wan-open: a firewall rule that opens SSH's or the web server's port to
//   such a zone, where the server is set to listen on every address of a
//   family the rule takes;
// - guest-input: a zone that doesn't masquerade, with rules that let it
//   reach the router's DHCP and DNS, taking every connection to the
//   router (no fix: GUEST_NO_FIX says why);
// - ssh-password: an SSH server letting root sign in with a password while
//   root has a key (its fix: root's password sign-in off there);
// - wifi-country: a radio that's on, with a Wi-Fi network on, and no
//   country code, nor any other radio one (the regulatory domain is the
//   whole router's);
// - flash-low: less than 1 MiB free on the root file system (the overlay).
// - memory-low: less than a tenth of the memory available (the Overview's
//   Memory tile says the same, from the same check: monitor.ts' memoryLow).
//
// Every claim keeps to the forms sewr's own pages write (uci-forms.ts'
// allowlist, and this file's for dropbear, uhttpd and the NTP section):
// a section in another form isn't judged, nor is what depends on it.
// What can't be read is left out. So a problem may be missed, never made
// up. The firewall's are checked against fw4 itself
// (packages/sewr/tests/preflight-fw4.sh, fixtures/health-fw4-cases.ts).
//
// Not on the web's first load: the Overview's count imports it once the
// session may open the page.

import { allowed as mayCall, call, isSessionGone, type Json, type Ubus, uciList, type UciSection, type UciValue } from './client.ts';
import { configFindings, type Finding } from './preflight.ts';
import {
	ALLOWED, allowed as formAllowed, allowedIn, any, flag, type Form, isPort, many, ofType, on, one, oneOf, type PreflightConfigs, raw, word, zoneRef, zoneTitle, ZoneTitle,
} from './uci-forms.ts';
import { type KeyLine, keyLines, plainKeys } from './ssh-keys.ts';
import { formatBand, formatBytes } from './format.ts';
import { NOT_PLAIN, SectionTitle, shownLine } from './format-value.ts';
import { healthAccess } from './page-access.ts';
import { shared } from './shared-load.ts';
import { memoryLow } from './monitor.ts';
import { t } from './i18n.ts';
import { protect } from './locale.ts';
import { formatList } from './intl.ts';

export interface HealthFix {
	config: string;
	section: string;
	set: Record<string, string>;
	what: string; // what staging it does: "Stages …" where offered, "Would stage: …" where not
}

export interface HealthFinding extends Finding {
	page?: string;    // the page where it's set
	fix?: HealthFix;  // what would fix it, where that's certain; health-page.ts' fixWithheld says when it isn't safe now
	noFix?: string;   // why there's no fix for it at all
}

// Why the guest zone's input isn't offered as a fix: fw4 takes traffic
// into a zone by its devices, so clients of an address or subnet on them
// that netifd doesn't show as the zone's, and router addresses netifd
// doesn't manage (an alias added by hand, a VRRP address), can't be told:
// someone reaching the router from the zone may be missed, and an open
// flow outlasts the change (fw4 accepts what's established first), so an
// apply would confirm through it and cut them off after.
export const GUEST_NO_FIX = () => protect('state', t('sewr.core.health-checks.guest_no_fix', 'sewr can\'t be sure that no one, perhaps you, reaches the router from this zone in a way it can\'t see; set input on the Firewall page, where the apply rolls back if it cuts you off.'));

// the configs read, as committed
export const HEALTH_CONFIGS = ['network', 'dhcp', 'firewall', 'wireless', 'dropbear', 'uhttpd', 'system'];

// less than this free on the root file system (KiB): an apk install of
// almost any package needs more (the package, its files unpacked and
// apk's database), and so may saving settings (uci writes a whole config
// anew before renaming it) and the history of applies (up to 64 KiB)
export const FLASH_LOW_KIB = 1024;

// --- the forms sewr's pages write, beyond uci-forms.ts'

const port = one(s => /^[0-9]{1,5}$/.test(s) && isPort(s));
// uhttpd's listen addresses: a port, IPv4:port or [IPv6]:port (admin.ts' parseListen)
const listen = many(s => /^(?:(?:\d{1,3}(?:\.\d{1,3}){3}|\[[0-9A-Fa-f:.]+\]):)?\d{1,5}$/.test(s));
const TABLE: Record<string, Record<string, Form>> = {
	...ALLOWED,
	// the Administration page's SSH servers (admin.ts' sshSettings), and
	// 25.12's default ('on' for the password switches)
	dropbear: {
		enable: flag, Port: port, Interface: word, DirectInterface: word, PasswordAuth: oneOf('0', '1', 'on'), RootPasswordAuth: oneOf('0', '1', 'on'),
		RootLogin: flag, GatewayPorts: any, LocalPortForward: any, RemotePortForward: any, mdns: any, MaxAuthTries: any, IdleTimeout: any, SSHKeepAlive: any,
		BannerFile: any, keyfile: any,
	},
	// its web server (webSettings, all its fields), and 25.12's default
	// with LuCI's additions
	uhttpd: Object.fromEntries([
		['listen_http', listen], ['listen_https', listen], ['enabled', flag],
		...['redirect_https', 'home', 'rfc1918_filter', 'max_requests', 'max_connections', 'cert', 'key', 'cgi_prefix', 'lua_prefix', 'ucode_prefix',
			'script_timeout', 'network_timeout', 'http_keepalive', 'tcp_keepalive', 'ubus_prefix', 'ubus_socket', 'ubus_cors', 'no_ubusauth', 'index_page',
			'error_page', 'no_dirlists', 'no_symlinks', 'interpreter', 'alias', 'realm', 'config'].map(o => [o, any]),
	]),
	// the System page's NTP section
	timeserver: { enabled: flag, enable_server: flag, server: many(s => /^[A-Za-z0-9.:-]+$/.test(s)), interface: any },
};
export const healthAllowed = (s: UciSection | undefined): s is UciSection => allowedIn(TABLE, s);
// (for the test that every field the Administration page writes is one)
export const HEALTH_ALLOWED = TABLE;

type Sections = Record<string, UciSection> | undefined;
export const readSections = (c: Sections, type: string) => ofType(c, type).filter(healthAllowed);
// a text's first letter as a sentence starts it, in the UI's language
// what listens on the router, as said in a sentence
const serviceText = (w: 'ssh' | 'web') => (w === 'ssh' ? 'SSH' : t('sewr.core.health-checks.web_interface', 'the web interface'));

const shown = (s: string) => (shownLine(s) ? s : NOT_PLAIN());

// --- what listens

export type Family = 4 | 6;
// what's set to listen on every address of its families (bound to no
// interface or address), by port: an SSH server on (dropbear's -p PORT
// binds IPv4 and IPv6), the web server's HTTP and HTTPS addresses
// (0.0.0.0:PORT IPv4 only, [::]:PORT IPv6 only, PORT at least one of
// them: 'some'). HTTPS only where uhttpd has its TLS library and a
// certificate: set to, not certain to.
export interface Listener {
	port: number;
	what: 'ssh' | 'web'; // serviceText says it
	families: Family[] | 'some';
}

export function adminPorts(c: PreflightConfigs): Listener[] {
	const out: Listener[] = [];
	for (const s of readSections(c.dropbear, 'dropbear'))
		if (raw(s, 'enable') !== '0' && !raw(s, 'Interface') && !raw(s, 'DirectInterface')) out.push({ port: Number(raw(s, 'Port') || '22'), what: 'ssh', families: [4, 6] });
	for (const s of readSections(c.uhttpd, 'uhttpd')) {
		if (raw(s, 'enabled') === '0') continue;
		for (const o of ['listen_http', 'listen_https'])
			for (const l of uciList(s[o] as UciValue)) {
				const m = l.match(/^(?:(0\.0\.0\.0|\[::\]):)?(\d+)$/);
				if (m) out.push({ port: Number(m[2]), what: 'web', families: m[1] === '0.0.0.0' ? [4] : m[1] ? [6] : 'some' });
			}
	}
	return out;
}

// what of the router is said to be reachable: the services listening, then every other
const reachText = (c: PreflightConfigs) => {
	const what = [...new Set(adminPorts(c).map(l => l.what))];
	return what.length ? t('sewr.core.health-checks.and_every_other_service', '{services} and every other service the router listens on there', { services: formatList(what.map(serviceText)) }) : t('sewr.core.health-checks.every_service_the_router_listens', 'every service the router listens on there');
};

// --- the firewall: zones, rules, ports

// a list of ports as fw4 takes them: each [first, last]
const portRanges = (v: string) => v.split(/\s+/).filter(Boolean).map(p => {
	const [a, b = a] = p.split('-').map(Number);
	return [a, b] as [number, number];
});
// a rule's protocols (unset: tcp and udp, fw4's default)
const protos = (r: UciSection) => (raw(r, 'proto') ? uciList(r.proto as UciValue) : ['tcp', 'udp']);
// a rule's families (unset: both)
const families = (r: UciSection): Family[] => (raw(r, 'family') === 'ipv4' ? [4] : raw(r, 'family') === 'ipv6' ? [6] : [4, 6]);
// whether a rule (read here) matches proto traffic to port p: 'all' with
// any port option set matches every port (fw4 sets ports for tcp and udp only)
function ruleTakes(r: UciSection, proto: 'tcp' | 'udp', p: number): boolean {
	const list = protos(r);
	if (list.includes('all')) return true;
	if (!list.includes(proto)) return false;
	const dports = uciList(r.dest_port as UciValue).join(' ');
	return !dports || portRanges(dports).some(([a, b]) => a <= p && p <= b);
}
// a rule that matches nothing but its protocol and port (no source,
// address, limit, ICMP type): what it accepts is all of that
const plain = (r: UciSection) => !['src_ip', 'src_port', 'dest_ip', 'limit', 'icmp_type'].some(o => o in r);
// an input rule: from a zone (or any), to the router (no dest)
const isInput = (r: UciSection) => !('dest' in r) && !!raw(r, 'src');

// The rules fw4 checks before rule r for traffic from zone z to the
// router: every input rule from any zone (the input chain, before the
// zones' chains; before r when r is one), then z's before r (its chain,
// in order). Those on, read here; undefined when one that may be among
// them isn't read here.
function before(c: PreflightConfigs, r: UciSection, z: string): UciSection[] | undefined {
	const all = ofType(c.firewall, 'rule'), at = all.indexOf(r), any = raw(r, 'src') === '*';
	const out: UciSection[] = [];
	for (const [i, s] of all.entries()) {
		if (s === r) continue;
		// (fw4 takes an empty dest as none; one that isn't text may be anything)
		const input = s.dest === undefined || s.dest === '' || typeof s.dest !== 'string';
		const src = s.src;
		const first = !input ? false
			: typeof src !== 'string' ? src !== undefined
			: src === '*' ? !any || i < at
			: src === z && !any && i < at;
		if (!first) continue;
		if (!formAllowed(s)) return undefined;
		if (on(s)) out.push(s);
	}
	return out;
}

// whether fw4 accepts proto traffic to port p from zone z by rule r: r on,
// read here, plain, ACCEPT, and no rule before it that may drop or reject
// it (read here or not, of any family); nor a port forward from z that
// may take the port first (DNAT comes before the input rules), nor an
// include of the firewall's (it may add rules anywhere)
function accepts(c: PreflightConfigs, r: UciSection, z: string, proto: 'tcp' | 'udp', p: number): boolean {
	if (!formAllowed(r) || !on(r) || !isInput(r) || raw(r, 'target') !== 'ACCEPT' || !plain(r) || !ruleTakes(r, proto, p)) return false;
	const earlier = before(c, r, z);
	if (!earlier || earlier.some(b => raw(b, 'target') !== 'ACCEPT' && ruleTakes(b, proto, p))) return false;
	if (ofType(c.firewall, 'include').length) return false;
	return !ofType(c.firewall, 'redirect').some(f => {
		if (!formAllowed(f)) return true;
		if (!on(f) || raw(f, 'src') !== z) return false;
		const ext = raw(f, 'src_dport') || raw(f, 'dest_port');
		const list = raw(f, 'proto') ? raw(f, 'proto').split(' ') : ['tcp', 'udp'];
		return list.includes(proto) && (!ext || portRanges(ext).some(([a, b]) => a <= p && p <= b));
	});
}

// whether a listener takes what a rule of these families lets through
const listensFor = (l: Listener, fams: Family[]) => (l.families === 'some' ? fams.length === 2 : l.families.some(f => fams.includes(f)));

// the zones read here (a zone named twice: fw4 keeps the first)
const zones = (c: PreflightConfigs) => ofType(c.firewall, 'zone').filter(z => raw(z, 'name') && zoneRef(c, raw(z, 'name')) === z);

const portsText = (ports: number[]) => t('sewr.core.health-checks.ports', '{count, plural, one {port {ports}} other {ports {ports}}}', { count: ports.length, ports: formatList(ports.map(String)) });

// What the firewall checks claim, by zone and rule (fw4 is checked on
// these: e2e/health-fw4.ts): zones that masquerade taking every
// connection (input ACCEPT); rules that open admin ports to one (that
// doesn't), with those ports; zones that don't masquerade taking every
// connection, with the rules for their DHCP (UDP 67) and DNS (UDP and
// TCP 53).
export interface FirewallClaims {
	wanInput: UciSection[];
	open: { rule: UciSection; zone: UciSection; ports: Listener[] }[];
	guest: { zone: UciSection; dhcp: UciSection; udp: UciSection; tcp: UciSection }[];
}

// Only where traffic from a zone's networks certainly goes to its chains:
// every zone read here (one in another form may match the same devices);
// the zone's networks in no other zone; each of them an interface with a
// device (an alias's, @NAME, its interface's); and no zone before it with
// a network on one of those devices, or on one that can't be told (fw4
// jumps to the first zone with the device; a network that isn't there
// gives it none). Without the network config,
// none.
export function firewallClaims(c: PreflightConfigs): FirewallClaims {
	const out: FirewallClaims = { wanInput: [], open: [], guest: [] };
	const all = ofType(c.firewall, 'zone');
	if (!c.network || !all.every(formAllowed)) return out;
	const nets = (z: UciSection) => uciList(z.network as UciValue);
	const deviceOf = (n: string, depth = 0): string | undefined => {
		const s = c.network![n];
		if (s?.['.type'] !== 'interface') return undefined;
		const d = raw(s, 'device');
		return d.startsWith('@') ? (depth < 4 ? deviceOf(d.slice(1), depth + 1) : undefined) : d || undefined;
	};
	const certain = (z: UciSection) => {
		const mine = nets(z).map(n => deviceOf(n));
		if (!mine.length || mine.some(d => d === undefined)) return false;
		if (all.some(o => o !== z && nets(o).some(n => nets(z).includes(n)))) return false;
		// (a network that isn't there gives a zone no device)
		return !all.slice(0, all.indexOf(z)).some(o => nets(o).some(n => {
			if (c.network![n]?.['.type'] !== 'interface') return false;
			const d = deviceOf(n);
			return d === undefined || mine.includes(d);
		}));
	};
	const admin = adminPorts(c);
	for (const z of zones(c).filter(certain)) {
		const name = raw(z, 'name');
		if (raw(z, 'masq') !== '1') {
			const rules = raw(z, 'input') === 'ACCEPT' ? guestRules(c, name) : undefined;
			if (rules) out.guest.push({ zone: z, ...rules });
			continue;
		}
		if (raw(z, 'input') === 'ACCEPT') {
			out.wanInput.push(z);
			continue;
		}
		for (const r of ofType(c.firewall, 'rule').filter(r => [name, '*'].includes(raw(r, 'src')))) {
			const ports = admin.filter(l => listensFor(l, families(r)) && accepts(c, r, name, 'tcp', l.port)).sort((a, b) => a.port - b.port);
			if (ports.length) out.open.push({ rule: r, zone: z, ports });
		}
	}
	return out;
}

function firewallFindings(c: PreflightConfigs): HealthFinding[] {
	const claims = firewallClaims(c);
	const masq = (z: UciSection, start = false) => t('sewr.core.health-checks.masquerades_so_it_faces_the', '{zone} masquerades, so it faces the internet', { zone: (start ? ZoneTitle : zoneTitle)(raw(z, 'name')) });
	return [
		...claims.wanInput.map((z): HealthFinding => ({
			id: `wan-input:${z['.name']}`, severity: 'problem', configs: ['firewall'], page: '/firewall',
			text: t('sewr.core.health-checks.and_it_takes_every_connection', '{masquerades}, and it takes every connection to the router (input ACCEPT): anyone there can reach {reachable}.', { masquerades: masq(z, true), reachable: reachText(c) }),
		})),
		...claims.open.map(({ rule: r, zone: z, ports: open }): HealthFinding => {
			const every = protos(r).includes('all') || !uciList(r.dest_port as UciValue).length;
			const what = [...new Set(open.map(l => l.what))];
			const ports = [...new Set(open.map(l => l.port))];
			return {
				id: `wan-open:${r['.name']}:${z['.name']}`, severity: 'problem', configs: ['firewall'], page: '/firewall',
				text: t('sewr.core.health-checks.wan_open', '{rule} opens {ports} to {zone}{every_other, select, yes { and every other zone} other {}}, and {masq}: {count, plural, one {{what} is set to listen there, so anyone there can try to sign in.} other {{what} are set to listen there, so anyone there can try to sign in.}}', {
					rule: SectionTitle('rule', raw(r, 'name')), ports: every ? t('sewr.core.health-checks.every_port_too', 'every port ({ports} too)', { ports: portsText(ports) }) : portsText(ports),
					zone: zoneTitle(raw(z, 'name')), every_other: raw(r, 'src') === '*' ? 'yes' : 'no', masq: masq(z), count: what.length, what: formatList(what.map(serviceText)),
				}),
			};
		}),
		...claims.guest.map(({ zone: z }): HealthFinding => ({
			id: `guest-input:${z['.name']}`, severity: 'warning', configs: ['firewall'], page: '/firewall',
			text: t('sewr.core.health-checks.takes_every_connection_to_the', '{zone} takes every connection to the router (input ACCEPT), though it has rules for DHCP and DNS: its clients can reach {reachable} too.', { zone: ZoneTitle(raw(z, 'name')), reachable: reachText(c) }),
			noFix: GUEST_NO_FIX(),
		})),
	];
}

// --- a guest zone

// The rules that let zone z reach the router's DHCP and DNS (DHCP's UDP
// 67, DNS's UDP and TCP 53), each a plain ACCEPT from z itself of IPv4 or
// both families: undefined unless each is there.
function guestRules(c: PreflightConfigs, z: string): { dhcp: UciSection; udp: UciSection; tcp: UciSection } | undefined {
	const mine = ofType(c.firewall, 'rule').filter(r => formAllowed(r) && on(r) && isInput(r) && raw(r, 'src') === z && raw(r, 'target') === 'ACCEPT'
		&& plain(r) && ['', 'ipv4'].includes(raw(r, 'family')));
	const dhcp = mine.find(r => ruleTakes(r, 'udp', 67));
	const udp = mine.find(r => ruleTakes(r, 'udp', 53)), tcp = mine.find(r => ruleTakes(r, 'tcp', 53));
	return dhcp && udp && tcp ? { dhcp, udp, tcp } : undefined;
}

// --- SSH

const passwordOn = (s: UciSection, o: string) => ['', '1', 'on'].includes(raw(s, o));

function sshFindings(c: PreflightConfigs, keys: KeyLine[] | undefined): HealthFinding[] {
	if (!plainKeys(keys).length) return [];
	return readSections(c.dropbear, 'dropbear').filter(s => raw(s, 'enable') !== '0' && raw(s, 'RootLogin') !== '0' && passwordOn(s, 'PasswordAuth') && passwordOn(s, 'RootPasswordAuth'))
		.map(s => {
			const where = t('sewr.core.common.ssh_on_port', 'SSH on port {port}', { port: raw(s, 'Port') || '22' });
			return {
				id: `ssh-password:${s['.name']}`, severity: 'warning' as const, configs: ['dropbear'], page: '/admin',
				text: t('sewr.core.health-checks.lets_root_sign_in_with', '{where} lets root sign in with a password, though root has an SSH key: a password can be guessed, a key can\'t.', { where }),
				fix: { config: 'dropbear', section: s['.name'], set: { RootPasswordAuth: '0' }, what: t('sewr.core.health-checks.root_s_password_sign_in', 'root\'s password sign-in off for {where}: root signs in with its key there, other users as before.', { where }) },
			};
		});
}

// --- Wi-Fi

// (iw reg set, which a radio's country makes, is for every radio: none
// is said where any radio may have one)
function wifiFindings(c: PreflightConfigs): HealthFinding[] {
	if (ofType(c.wireless, 'wifi-device').some(r => !healthAllowed(r) || raw(r, 'country'))) return [];
	const ifaces = readSections(c.wireless, 'wifi-iface').filter(s => raw(s, 'disabled') !== '1');
	return readSections(c.wireless, 'wifi-device').filter(r => raw(r, 'disabled') !== '1').flatMap(r => {
		const up = ifaces.filter(s => raw(s, 'device') === r['.name']);
		if (!up.length) return [];
		const band = raw(r, 'band') ? ` (${formatBand(raw(r, 'band'))})` : '';
		const ssid = raw(up[0], 'ssid');
		return [{
			id: `wifi-country:${r['.name']}`, severity: 'warning' as const, configs: ['wireless'], page: '/wireless/settings',
			text: t('sewr.core.health-checks.radio_has_no_country_code', '{named, select, no {Radio {radio}{band} has no country code: its channels and power are then limited to what\'s allowed everywhere (00), or follow its hardware, not the rules where you are.} other {Radio {radio}{band} has no country code, and Wi-Fi network {ssid} is on it: its channels and power are then limited to what\'s allowed everywhere (00), or follow its hardware, not the rules where you are.}}', { radio: shown(r['.name']), band, named: ssid ? 'yes' : 'no', ssid: ssid ? shown(ssid) : '' }),
		}];
	});
}

// --- flash

function flashFindings(info: Json | undefined): HealthFinding[] {
	const root = info?.root;
	if (!root || typeof root.total !== 'number' || root.total <= 0) return [];
	const free = typeof root.avail === 'number' ? root.avail : typeof root.used === 'number' ? root.total - root.used : undefined;
	if (free === undefined || free >= FLASH_LOW_KIB) return [];
	return [{
		id: 'flash-low', severity: 'warning', configs: [], page: '/packages',
		text: t('sewr.core.health-checks.only_of_the_router_s', 'Only {free} of the router\'s flash is free: installing a package may fail, and so may saving settings or keeping the history of applies.', { free: formatBytes(Math.max(0, free) * 1024) }),
	}];
}

// --- memory

function memoryFindings(info: Json | undefined): HealthFinding[] {
	const m = info?.memory;
	if (!m || typeof m.total !== 'number') return [];
	const available = typeof m.available === 'number' ? m.available : (m.free ?? 0) + (m.buffered ?? 0) + (m.cached ?? 0);
	const text = memoryLow(m.total, available);
	return text ? [{ id: 'memory-low', severity: 'warning', configs: [], page: '/processes', text }] : [];
}

// --- all of them

export interface HealthFacts {
	configs: PreflightConfigs;  // as committed; one missing wasn't read
	info?: Json;                // system info
	keys?: KeyLine[];           // root's authorized keys (sewr-system keys)
}

// the page a check before applying's finding is set on
const pageOf = (f: Finding) => (f.configs.includes('dhcp') ? '/dhcp' : f.configs.includes('firewall') ? '/firewall' : f.configs.includes('wireless') ? '/wireless/settings'
	: /^(route|rule)-/.test(f.id) ? '/routes' : '/interfaces');

export const bySeverity = (a: Finding, b: Finding) => (a.severity === b.severity ? 0 : a.severity === 'problem' ? -1 : 1);

// What's wrong in the settings, problems first; each check's own order within.
export function healthFindings(f: HealthFacts): HealthFinding[] {
	const c = f.configs;
	return [
		...configFindings(Object.fromEntries(['network', 'dhcp', 'firewall', 'wireless'].map(k => [k, c[k]])))
			.filter(x => !x.id.startsWith('zone-network:')).map(x => ({ ...x, page: pageOf(x) })),
		...firewallFindings(c), ...sshFindings(c, f.keys), ...wifiFindings(c), ...flashFindings(f.info), ...memoryFindings(f.info),
	].sort(bySeverity);
}

// --- reading it

// the configs from sewr committed's reply (one that couldn't be read left out)
export function committedConfigs(data: Json): PreflightConfigs {
	const configs: PreflightConfigs = {};
	for (const [name, v] of Object.entries<Json>(data?.configs ?? {}))
		if (v && typeof v === 'object' && typeof v.error !== 'string') configs[name] = v as Record<string, UciSection>;
	return configs;
}

// the calls the checks make, as far as the session may (the configs and
// the system's facts it must), and what they read from the replies
export function healthCalls(access: Map<string, boolean> | undefined) {
	const keys = mayCall(access, [healthAccess.keys]) === true;
	return {
		calls: [call('sewr', 'committed', { configs: HEALTH_CONFIGS }), call('system', 'info'), ...(keys ? [call('sewr-system', 'keys')] : [])],
		// throws when the session is gone, or the committed configs can't be read
		take(replies: { ok: boolean; data?: Json; error?: unknown }[]): HealthFacts {
			for (const r of replies) if (!r.ok && isSessionGone(r.error)) throw r.error;
			const [committed, info, k] = replies;
			if (!committed.ok) throw committed.error;
			return { configs: committedConfigs(committed.data), ...(info.ok ? { info: info.data } : {}), ...(k?.ok ? { keys: keyLines(k.data) } : {}) };
		},
	};
}

// Each count loaded, by the ubus it came from: the shell's notice
// (router-notices.ts) follows the Overview's loads too.
type HealthHeard = (ubus: Ubus, findings: HealthFinding[]) => void;
const heard = new Set<HealthHeard>();
export function onHealthCount(f: HealthHeard): () => void {
	heard.add(f);
	return () => void heard.delete(f);
}

// The Overview's count: the settings' findings, in one request; a caller
// while one is under way (the shell's notice and the Overview at sign-in)
// gets its answer.
export function loadHealthCount(ubus: Ubus, access: Map<string, boolean> | undefined): Promise<HealthFinding[]> {
	const h = healthCalls(access);
	return shared(ubus, `health ${JSON.stringify(h.calls)}`, async () => {
		const findings = healthFindings(h.take(await ubus.batch<Json>(h.calls)));
		for (const f of [...heard]) f(ubus, findings);
		return findings;
	});
}
