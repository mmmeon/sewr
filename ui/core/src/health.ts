// The router's health around an apply (the client's ChangesOptions'
// health): what the session may read of it, with calls the pages already
// make, sampled before applying and again while confirming (the client's
// window). The web confirms by itself unless a check that passed before
// never passed since and failed with a certain answer twice; the terminal
// shows the result beside its question.
//
// - route:NAME   the interface is up with an IPv4 default route (network.interface dump)
// - dns          the router resolves HEALTH_DNS_NAME (sewr-diag's nslookup)
// - service:NAME one of the core services runs (rc list)
//
// A check fails only when the router says so for certain: an interface up
// without its default route, or down with its device there, linked and
// netifd not bringing it up; DNS answering NXDOMAIN with every route that
// passed before back; a core service procd reports not running. What
// else is uncertain, and left out, never failed: an interface coming up
// or waiting for its link (a Wi-Fi uplink, PPPoE), dnsmasq refusing while
// it restarts or has no upstream yet, a refusal, a timeout, no access, an
// answer of no use. A sample whose reads get no answer says unreachable.
//
// Before applying, what the changes switch off on purpose is left out
// (healthOff): it isn't a failure when it stops.
//
// WireGuard handshakes are left out: a tunnel the apply restarted has none
// until traffic or a keepalive brings one, often longer than confirming
// waits, so a missing one isn't certain to be a failure.

import { call, type HealthAsk, type HealthSample, type Json, refusal, type Result, type Ubus, UbusError, uciList, type UciChanges, type UciSection, uciText, type UciValue } from './client.ts';
import { HEALTH_DNS_NAME } from './changes.ts';
import { type InterfaceState, parseInterfaceStates } from './interface-state.ts';
import { CORE_SERVICES, parseServices } from './services.ts';

// each request's time limit: a check slower than that is left out; rc list
// can take seconds on a router, so it has a request and a limit of its own
export const HEALTH_CHECK_MS = 4000;
export const HEALTH_SERVICES_MS = 8000;


// nslookup's answer for the name: busybox's "Name: x" then "Address: y"
// (older ones "Address 1: y")
const ANSWERED = /^Name:\s*\S+\s*\n\s*Address(?: \d+)?:\s*\S/m;

// whether the name resolved: true with an address (an exit code of 1 too:
// the other query type may have failed); false only for NXDOMAIN alone,
// what dnsmasq answers for a name that doesn't exist; anything else
// (REFUSED and SERVFAIL while dnsmasq restarts or has no upstream yet, no
// server answering) left out
function dnsResolves(r: Result<Json> | undefined): boolean | undefined {
	if (!r?.ok || refusal(r.data)) return undefined;
	const { code, stdout } = r.data ?? {};
	if (typeof code !== 'number' || typeof stdout !== 'string') return undefined;
	if (ANSWERED.test(stdout)) return true;
	const codes = [...stdout.matchAll(/server can't find [^:\n]*: (\S+)/g)].map(m => m[1]);
	return code !== 0 && codes.length > 0 && codes.every(c => c === 'NXDOMAIN') && !/refused|timed out/i.test(stdout) ? false : undefined;
}

// --- what a change switches off on purpose

type Sections = Record<string, UciSection | undefined>;
export interface HealthConfigs {
	staged?: Record<string, Sections | undefined>;
	committed?: Record<string, Sections | undefined>;
}

// the configs the table reads, for what their sections are and become
export const HEALTH_OFF_CONFIGS = ['network', 'wireless', 'system', 'dropbear', 'uhttpd', 'dhcp'];

// an off switch: enabled or enable 0, disabled 1
const isOff = (option: unknown, value: unknown) =>
	((option === 'enabled' || option === 'enable') && value === '0') || (option === 'disabled' && value === '1');
const sectionOff = (x: UciSection) => uciText(x.enabled as UciValue) === '0' || uciText(x.enable as UciValue) === '0' || uciText(x.disabled as UciValue) === '1';
// a server's instances, by config: the service (and the instances' type)
// stops once every one is off or gone
export const INSTANCES: Record<string, string> = { dropbear: 'dropbear', uhttpd: 'uhttpd', dhcp: 'dnsmasq' };
// what turns an instance off, as each init script reads it: dropbear's
// enable 0, uhttpd's enabled 0, dnsmasq's disabled 1
export const INSTANCE_OFF: Record<string, [option: string, value: string]> = { dropbear: ['enable', '0'], uhttpd: ['enabled', '0'], dnsmasq: ['disabled', '1'] };
// an interface's options (its section is named for it) that switch off its default route
const ROUTE_OFF: Record<string, string> = { defaultroute: '0', disabled: '1', auto: '0', proto: 'none' };
// a static route's target that's an IPv4 default route (a bare 0.0.0.0, no netmask, is a /32)
const defaultRoute = (x: UciSection) => {
	const target = uciText(x.target as UciValue);
	return target === '0.0.0.0/0' || (target === '0.0.0.0' && uciText(x.netmask as UciValue) === '0.0.0.0');
};

// The checks the staged changes switch off on purpose, from a fixed table
// (configs: those of HEALTH_OFF_CONFIGS the changes touch, staged and
// committed, for what a section is and becomes):
// - sysntpd: NTP off, or no server left while not serving time;
// - dropbear, uhttpd, dnsmasq (dhcp's dnsmasq sections): every instance
//   off, as its init script reads it (dropbear enable 0, uhttpd enabled
//   0, dnsmasq disabled 1), or removed (configs unread: one switched off
//   or removed);
// - route:X, the interface X (its section named for it): defaultroute 0,
//   disabled 1, auto 0, proto none, X removed, or its gateway removed
//   while it stays static (or the staged config unread);
// - a static route added, changed or removed that is, or was, an IPv4
//   default route (0.0.0.0/0, or 0.0.0.0 with netmask 0.0.0.0): its
//   interface's;
// - a WireGuard peer of X off, not routing its allowed IPs, removed, or
//   its allowed IPs changed while they had 0.0.0.0/0 (a full tunnel);
// - a Wi-Fi uplink (STA) off, removed, made an access point or put on
//   another network, or its radio off: its networks'.
// A network or Wi-Fi change to a section whose type can't be told: every
// route. Nothing else the changes touch: a typo there is what the checks
// are for.
export function healthOff(changes: UciChanges, configs: HealthConfigs = {}): (id: string) => boolean {
	const off = new Set<string>();
	let allRoutes = false;
	// a section as staged and as committed (one removed: committed only)
	const versions = (config: string, name: string) => [configs.staged?.[config]?.[name], configs.committed?.[config]?.[name]].filter((x): x is UciSection => !!x);
	const typeOf = (config: string, name: string): string | undefined => {
		const t = (changes[config] ?? []).find(([op, s]) => op === 'add' && s === name)?.[2] ?? versions(config, name)[0]?.['.type'];
		return typeof t === 'string' ? t : undefined;
	};
	const ops = (config: string) => (changes[config] ?? []).map(([op, section, option, value]) => ({ op, section, option, value, whole: op === 'remove' && option === undefined }));

	// NTP: the timeserver section as staged
	if (ops('system').some(c => typeOf('system', c.section) === 'timeserver' || (c.op === 'set' && isOff(c.option, c.value)))) {
		const ntp = Object.values(configs.staged?.system ?? {}).find(x => x?.['.type'] === 'timeserver');
		if (!configs.staged?.system || !ntp || sectionOff(ntp)
			|| (!uciList(ntp.server as UciValue | undefined).length && uciText(ntp.enable_server as UciValue) !== '1'))
			off.add('service:sysntpd');
	}
	for (const [config, service] of Object.entries(INSTANCES)) {
		// (an instance's, or one of a type that can't be read)
		const [option, value] = INSTANCE_OFF[service];
		const opOff = (o: unknown, v: unknown) => o === option && v === value;
		const offNow = (x: UciSection) => uciText(x[option] as UciValue) === value;
		if (!ops(config).some(c => (c.whole || (c.op === 'set' && opOff(c.option, c.value))) && [service, undefined].includes(typeOf(config, c.section)))) continue;
		const sections = configs.staged?.[config];
		if (!sections || Object.values(sections).filter(x => x?.['.type'] === service).every(x => offNow(x!))) off.add(`service:${service}`);
	}
	for (const { op, section, option, value, whole } of ops('network')) {
		const type = typeOf('network', section);
		const own = (op === 'set' && typeof option === 'string' && ROUTE_OFF[option] === value) || whole
			|| (op === 'remove' && option === 'gateway' && (type === undefined || !configs.staged?.network || uciText(configs.staged.network[section]?.proto as UciValue) === 'static'));
		if (own) off.add(`route:${section}`);
		if (type === undefined) allRoutes ||= !own || whole;
		else if (type === 'route') {
			if (versions('network', section).some(defaultRoute)) for (const v of versions('network', section)) off.add(`route:${uciText(v.interface as UciValue)}`);
		} else if (type.startsWith('wireguard_') && ((op === 'set' && (isOff(option, value) || (option === 'route_allowed_ips' && value === '0'))) || whole
			|| (option === 'allowed_ips' && versions('network', section).some(v => uciList(v.allowed_ips as UciValue | undefined).includes('0.0.0.0/0')))))
			off.add(`route:${type.slice('wireguard_'.length)}`);
	}
	for (const { op, section, option, value, whole } of ops('wireless')) {
		if (!((op === 'set' && option === 'disabled' && value === '1') || whole || option === 'mode' || option === 'network')) continue;
		const type = typeOf('wireless', section);
		if (type === undefined) {
			allRoutes = true;
			continue;
		}
		// the uplinks it switches off: itself, or a radio's
		const ifaces = type === 'wifi-iface' ? versions('wireless', section)
			: type === 'wifi-device' && !(option === 'mode' || option === 'network') ? [configs.staged?.wireless, configs.committed?.wireless].flatMap(c => Object.values(c ?? {}))
				.filter((x): x is UciSection => !!x && x['.type'] === 'wifi-iface' && uciText(x.device as UciValue) === section) : [];
		if (ifaces.some(x => uciText(x.mode as UciValue) === 'sta'))
			for (const x of ifaces) for (const n of uciList(x.network as UciValue | undefined)) off.add(`route:${n}`);
	}
	return id => off.has(id) || (allRoutes && id.startsWith('route:'));
}

// --- a sample


// An interface's route check: up with an IPv4 default route; failed up
// without one, or down with its device there and linked, netifd not
// bringing it up (devices: network.device status); else uncertain.
function routeCheck(i: InterfaceState, devices: Json | undefined): boolean | undefined {
	if (i.up) return i.route4;
	if (i.pending || !i.available || !i.device) return undefined;
	return devices?.[i.device]?.carrier === true ? false : undefined;
}

// Samples the router's health (ask: before applying, with the changes;
// after, with what passed before): the reads, rc list and nslookup each in
// a request of its own, each with its limit. Quiet: a slow check isn't the
// router gone (the confirm's own calls tell that).
export async function sampleHealth(ubus: Ubus, ask: HealthAsk, { checkMs = HEALTH_CHECK_MS, servicesMs = HEALTH_SERVICES_MS } = {}): Promise<HealthSample> {
	const u = ubus.with({ timeoutMs: checkMs, quiet: true });
	const changes = 'changes' in ask ? ask.changes : undefined;
	// (what the sections the changes touch are, and become)
	const configs = changes ? HEALTH_OFF_CONFIGS.filter(c => changes[c]?.length) : [];
	const [reads, rc, dns] = await Promise.all([
		u.batch<Json>([
			call('network.interface', 'dump'), call('network.device', 'status'),
			...(configs.length ? [...configs.map(config => call('uci', 'get', { config })), call('sewr', 'committed', { configs })] : []),
		]).catch((e: unknown) => e),
		ubus.with({ timeoutMs: servicesMs, quiet: true }).batch<Json>([call('rc', 'list')]).then(([r]) => r, () => undefined),
		u.batch<Json>([call('sewr-diag', 'run', { tool: 'nslookup', target: HEALTH_DNS_NAME })]).then(([r]) => r, () => undefined),
	]);
	if (!Array.isArray(reads)) return { checks: {}, unreachable: reads instanceof UbusError && reads.unreachable };
	const [dump, devices, ...got] = reads as Result<Json>[];
	const checks: Record<string, boolean> = {};
	if (dump.ok && Array.isArray(dump.data?.interface)) for (const i of parseInterfaceStates(dump.data)) {
		const ok = routeCheck(i, devices.ok ? devices.data : undefined);
		if (ok !== undefined) checks[`route:${i.name}`] = ok;
	}
	// a failure only once every route that passed before is back: till
	// then dnsmasq may have no upstream
	const resolves = dnsResolves(dns);
	if (resolves || (resolves === false && ('changes' in ask || ask.before.filter(id => id.startsWith('route:')).every(id => checks[id] === true))))
		checks.dns = resolves;
	if (rc?.ok) for (const s of parseServices(rc.data))
		if (CORE_SERVICES.includes(s.name) && s.running !== undefined) checks[`service:${s.name}`] = s.running;
	if (changes) {
		const committed = got[configs.length];
		const sections = (r: Result<Json> | undefined) => (r?.ok && r.data?.values && typeof r.data.values === 'object' ? r.data.values as Sections : undefined);
		const committedOf = (c: string) => {
			const v = committed?.ok ? committed.data?.configs?.[c] : undefined;
			return v && typeof v === 'object' && typeof v.error !== 'string' ? v as Sections : undefined;
		};
		const off = healthOff(changes, {
			staged: Object.fromEntries(configs.map((c, i) => [c, sections(got[i])])),
			committed: Object.fromEntries(configs.map(c => [c, committedOf(c)])),
		});
		for (const id of Object.keys(checks)) if (off(id)) delete checks[id];
	}
	return { checks };
}
