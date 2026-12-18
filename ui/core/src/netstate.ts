// The kernel's routes and neighbours, through the sewr-monitor plugin:
// `routes` hands over /proc/net/route (the main IPv4 table) and
// /proc/net/ipv6_route as they are, `policy` ip's rules and IPv4's other
// tables; `neighbours` /proc/net/arp and the
// output of `ip neigh show` (busybox's applet on a stock image, ip-full's
// if installed: the same text), parsed here. Neighbours are named from the
// DHCP leases by MAC (no DNS lookups).

import { call, isBusy, type Json, type LoadStats, Requests, Ubus } from './client.ts';
import { busyText, partError } from './part-error.ts';
import { ip6Str } from './ip.ts';
import { type Lease, leaseCalls, normalizeMac, parseLeases } from './leases.ts';
import { type Section, unavailable } from './load.ts';
import { t } from './i18n.ts';
import { protect } from './locale.ts';

export interface KernelRoute {
	family: 4 | 6;
	target: string;   // address/prefix
	gateway?: string;
	dev: string;
	metric: number;
	reject?: boolean; // unreachable
}

// "0101A8C0" (/proc/net/route, the bytes as they are in memory on a
// little-endian machine, which the kernel prints with %08X) → "192.168.1.1".
// On a big-endian router (ath79 is MIPS big-endian) the same address is
// printed "C0A80101". The plugin says which (from an ELF header); without
// that, the masks tell (contiguous ones from the top byte), else LE.
function hex4(h: string, littleEndian: boolean): string {
	const b = [0, 2, 4, 6].map(i => Number.parseInt(h.slice(i, i + 2), 16));
	return (littleEndian ? b.reverse() : b).join('.');
}

const ones = (n: number) => n.toString(2).replace(/0/g, '').length;
const contiguous = (bytes: number[]) => /^1*0*$/.test(bytes.map(b => b.toString(2).padStart(8, '0')).join(''));

// the byte order of a /proc/net/route text: the masks are contiguous ones
// only one way round (all-zero and all-one masks fit both)
export function routeByteOrder(text: string): 'le' | 'be' | undefined {
	for (const line of text.split('\n').slice(1)) {
		const mask = line.trim().split(/\s+/)[7];
		if (!mask || !/^[0-9A-Fa-f]{8}$/.test(mask)) continue;
		const b = [0, 2, 4, 6].map(i => Number.parseInt(mask.slice(i, i + 2), 16));
		const be = contiguous(b), le = contiguous([...b].reverse());
		if (be !== le) return be ? 'be' : 'le';
	}
	return undefined;
}

const RTF_GATEWAY = 0x2, RTF_REJECT = 0x200;

// /proc/net/route: "Iface Destination Gateway Flags RefCnt Use Metric Mask
// MTU Window IRTT", addresses in hex; order: 'le' or 'be' (else guessed
// from the masks, little-endian if they don't tell)
export function parseRoutes4(text: string, order?: 'le' | 'be'): KernelRoute[] {
	const le = (order ?? routeByteOrder(text) ?? 'le') === 'le';
	return text.split('\n').slice(1).flatMap((line): KernelRoute[] => {
		const f = line.trim().split(/\s+/);
		if (f.length < 8 || !/^[0-9A-Fa-f]{8}$/.test(f[1])) return [];
		const flags = Number.parseInt(f[3], 16);
		const mask = [0, 2, 4, 6].reduce((n, i) => n + ones(Number.parseInt(f[7].slice(i, i + 2), 16)), 0);
		return [{
			family: 4,
			target: `${hex4(f[1], le)}/${mask}`,
			gateway: flags & RTF_GATEWAY ? hex4(f[2], le) : undefined,
			dev: f[0],
			metric: Number(f[6]) || 0,
			...(flags & RTF_REJECT ? { reject: true } : {}),
		}];
	});
}

const RTF6_CACHE = 0x01000000, RTF6_ANYCAST = 0x00100000, RTF6_LOCAL = 0x80000000;

const hex6 = (h: string) => ip6Str(BigInt(`0x${h}`));

// /proc/net/ipv6_route: "dest destlen src srclen gateway metric refcnt use
// flags dev", hex. Left out (counted in hidden): the router's own and
// anycast addresses (the local table), cached routes, multicast, and the
// kernel's unreachable default on lo.
export function parseRoutes6(text: string): { routes: KernelRoute[]; hidden: number } {
	let hidden = 0;
	const routes = text.split('\n').flatMap((line): KernelRoute[] => {
		const f = line.trim().split(/\s+/);
		if (f.length < 10 || !/^[0-9a-fA-F]{32}$/.test(f[0])) return [];
		const flags = Number.parseInt(f[8], 16);
		const target = hex6(f[0]);
		const reject = !!(flags & RTF_REJECT);
		if ((flags & (RTF6_CACHE | RTF6_ANYCAST | RTF6_LOCAL)) || /^ff/i.test(f[0]) || (reject && f[9] === 'lo' && f[1] === '00' && f[5] === 'ffffffff')) {
			hidden++;
			return [];
		}
		const metric = Number.parseInt(f[5], 16);
		return [{
			family: 6,
			target: `${target}/${Number.parseInt(f[1], 16)}`,
			gateway: flags & RTF_GATEWAY ? hex6(f[4]) : undefined,
			dev: f[9],
			metric: metric >>> 0,
			...(reject ? { reject: true } : {}),
		}];
	});
	return { routes, hidden };
}

export type NeighbourState = 'reachable' | 'stale' | 'delay' | 'probe' | 'failed' | 'incomplete' | 'permanent' | 'noarp' | 'none' | 'unknown';

export interface Neighbour {
	ip: string;
	family: 4 | 6;
	mac?: string;
	dev: string;
	state: NeighbourState;
	router?: boolean;   // IPv6: it says it's a router
	hostname?: string;  // from the DHCP leases, by MAC (or address)
}

const STATES = new Set(['reachable', 'stale', 'delay', 'probe', 'failed', 'incomplete', 'permanent', 'noarp', 'none']);

// `ip neigh show`, busybox's or iproute2's: "ADDR dev DEV [lladdr MAC]
// [router] [proxy] [used a/b/c probes n] STATE[,STATE]"; a word is a key
// with a value (dev, lladdr, used, probes, ref, nud…) or a flag
export function parseIpNeigh(text: string): Neighbour[] {
	const withValue = new Set(['dev', 'lladdr', 'used', 'probes', 'ref', 'nud', 'vlan', 'protocol', 'proto', 'nh_id']);
	return text.split('\n').flatMap((line): Neighbour[] => {
		const w = line.trim().split(/\s+/);
		if (w.length < 3 || !/^[0-9A-Fa-f:.]+$/.test(w[0])) return [];
		const n: Neighbour = { ip: w[0], family: w[0].includes(':') ? 6 : 4, dev: '', state: 'unknown' };
		for (let i = 1; i < w.length; i++) {
			const word = w[i];
			if (withValue.has(word)) {
				const v = w[++i] ?? '';
				if (word === 'dev') n.dev = v;
				else if (word === 'lladdr') n.mac = normalizeMac(v);
			} else if (word === 'router') {
				n.router = true;
			} else {
				const s = word.toLowerCase().split(',').find(x => STATES.has(x));
				if (s) n.state = s as NeighbourState;
			}
		}
		return n.dev ? [n] : [];
	});
}

// /proc/net/arp: "IP address HW type Flags HW address Mask Device"; flags
// 0x2: complete, 0x4: permanent; 0x0: incomplete (no reply yet)
export function parseArp(text: string): Neighbour[] {
	return text.split('\n').slice(1).flatMap((line): Neighbour[] => {
		const f = line.trim().split(/\s+/);
		if (f.length < 6) return [];
		const flags = Number.parseInt(f[2], 16);
		const mac = normalizeMac(f[3]);
		return [{
			ip: f[0], family: 4, dev: f[5],
			...(mac !== '00:00:00:00:00:00' ? { mac } : {}),
			state: flags & 0x4 ? 'permanent' : flags & 0x2 ? 'reachable' : 'incomplete',
		}];
	});
}

// --- IPv4 policy routing: `sewr-monitor policy` (`ip -4 rule show` and
// `ip -4 route show table all`, busybox's or ip-full's: the same text)

export interface PolicyRule {
	priority: number;
	rule: string;     // what ip says after the priority: "from all fwmark 0x1 lookup vpn"
	table?: string;   // the table it looks up
	off?: boolean;    // ip's [detached] or unresolved (an interface that isn't there)
}

// "100:\tfrom 10.20.0.0/16 iif br-lab lookup vpn " a line
export function parseIpRules(text: string): PolicyRule[] {
	return text.split('\n').flatMap((line): PolicyRule[] => {
		const m = line.match(/^(\d+):\s+(.*?)\s*$/);
		if (!m) return [];
		const table = m[2].match(/\blookup (\S+)/)?.[1];
		return [{ priority: +m[1], rule: m[2], ...(table ? { table } : {}), ...(/\[(detached|unresolved)\]/.test(m[2]) ? { off: true } : {}) }];
	});
}

export interface PolicyRoute {
	table: string;
	type?: string;    // not unicast: unreachable, blackhole, prohibit, throw, broadcast…
	target: string;   // address/prefix
	gateway?: string;
	dev?: string;
	metric?: number;
	src?: string;
}

// the route types ip prints before a route's target
const ROUTE_TYPE_WORDS = ['unicast', 'local', 'broadcast', 'multicast', 'unreachable', 'prohibit', 'blackhole', 'anycast', 'throw', 'nat'];

// `ip -4 route show table all`, a route a line ("[TYPE] TARGET [via GW]
// [dev DEV] [table T] [proto P] [scope S] [src A] [metric M] [flags]"):
// the tables but main (no "table" word: the routes method has it) and local
// (the router's own addresses)
export function parseTableRoutes(text: string): PolicyRoute[] {
	return text.split('\n').flatMap((line): PolicyRoute[] => {
		const w = line.trim().split(/\s+/).filter(Boolean);
		if (!w.length) return [];
		const type = ROUTE_TYPE_WORDS.includes(w[0]) ? w.shift()! : undefined;
		const target = w.shift();
		if (!target) return [];
		const kv: Record<string, string> = {};
		for (let i = 0; i < w.length - 1; i++) if (['via', 'dev', 'table', 'metric', 'src'].includes(w[i])) kv[w[i]] = w[++i];
		const table = kv.table;
		if (!table || table === 'local' || table === 'main' || table === '254' || table === '255') return [];
		return [{
			table,
			...(type && type !== 'unicast' ? { type } : {}),
			target: target === 'default' ? '0.0.0.0/0' : target.includes('/') ? target : `${target}/32`,
			...(kv.via ? { gateway: kv.via } : {}),
			...(kv.dev ? { dev: kv.dev } : {}),
			...(/^\d+$/.test(kv.metric ?? '') ? { metric: +kv.metric } : {}),
			...(kv.src ? { src: kv.src } : {}),
		}];
	});
}

export interface Policy {
	rules: PolicyRule[];
	routes: PolicyRoute[];
	errors: string[];   // ip's, per part that failed
	truncated: boolean;
}

export function parsePolicy(r: Json): Policy {
	if (isBusy(r)) return { rules: [], routes: [], errors: [busyText(r.what)], truncated: false };
	const errors: string[] = [];
	const part = <T,>(x: Json, what: string, parse: (t: string) => T[]): T[] => {
		if (typeof x?.text === 'string') return parse(x.text);
		errors.push(`${what}: ${partError(x, 'ip') ?? protect('error', t('sewr.core.netstate.no_answer', 'no answer'))}`);
		return [];
	};
	return {
		rules: part(r?.rules, 'ip rule', parseIpRules),
		routes: part(r?.routes, 'ip route', parseTableRoutes).sort((a, b) => a.table.localeCompare(b.table, undefined, { numeric: true })),
		errors,
		truncated: !!(r?.rules?.truncated || r?.routes?.truncated),
	};
}

export interface Routing extends LoadStats {
	routes: Section<{ ipv4: KernelRoute[]; ipv6: KernelRoute[]; hidden6: number; truncated: boolean }>;
	policy: Section<Policy>; // IPv4's rules and tables besides main (an older sewr: unavailable)
	neighbours?: Section<{ list: Neighbour[]; source: 'ip' | 'arp'; note?: string; truncated: boolean }>; // without the hosts grant: absent
}

// names neighbours from leases: by MAC, else by IPv4 address
export function nameNeighbours(list: Neighbour[], leases: Lease[]): Neighbour[] {
	const byMac = new Map(leases.filter(l => l.hostname).map(l => [l.mac, l.hostname!]));
	const byIp = new Map(leases.filter(l => l.hostname).map(l => [l.ip, l.hostname!]));
	return list.map(n => {
		const hostname = (n.mac && byMac.get(n.mac)) || byIp.get(n.ip);
		return hostname ? { ...n, hostname } : n;
	});
}

const sortNeighbours = (l: Neighbour[]) => l.sort((a, b) => a.family - b.family || a.dev.localeCompare(b.dev) || a.ip.localeCompare(b.ip, undefined, { numeric: true }));

// the neighbour reply: ip's list when it ran, /proc/net/arp's (IPv4 only)
// otherwise, saying why
export function parseNeighbours(r: Json): { list: Neighbour[]; source: 'ip' | 'arp'; note?: string; truncated: boolean } {
	if (isBusy(r)) return { list: [], source: 'ip', note: busyText(r.what), truncated: false };
	if (typeof r?.ip?.text === 'string')
		return { list: sortNeighbours(parseIpNeigh(r.ip.text)), source: 'ip', truncated: !!r.ip.truncated };
	return {
		list: sortNeighbours(parseArp(String(r?.arp?.text ?? ''))),
		source: 'arp',
		note: r?.ip?.error === 'no_command' ? protect('warning', t('sewr.core.netstate.ipv4_only_no_ip', 'IPv4 only (from /proc/net/arp): no ip command'))
			: partError(r?.ip, 'ip') ? protect('warning', t('sewr.core.netstate.ipv4_only_ip_failed_error', 'IPv4 only (from /proc/net/arp): ip neigh failed: {error}', { error: partError(r?.ip, 'ip') }))
			: protect('warning', t('sewr.core.netstate.ipv4_only_ip_failed', 'IPv4 only (from /proc/net/arp): ip neigh failed')),
		truncated: !!r?.arp?.truncated,
	};
}

// One request: the routes, IPv4's policy routing, and with hosts (the private-sewr-watch-hosts grant) the
// neighbours and the leases to name them.
// now: the clock the leases' expiry times are counted from
export async function loadRouting(ubus: Ubus, hosts: boolean, opts: { now?: () => number } = {}): Promise<Routing> {
	const req = new Requests(ubus);
	const calls = [call('sewr-monitor', 'routes'), call('sewr-monitor', 'policy'), ...(hosts ? [call('sewr-monitor', 'neighbours'), ...leaseCalls()] : [])];
	const [routes, policy, neigh, file, dhcp] = await req.batch(calls);
	if (!routes.ok && routes.error.accessDenied) throw routes.error;
	const out: Routing = {
		routes: routes.ok ? {
			status: 'ok',
			data: (() => {
				const r = routes.data as Json;
				const v6 = parseRoutes6(String(r?.ipv6?.text ?? ''));
				return {
					ipv4: parseRoutes4(String(r?.ipv4?.text ?? ''), r?.endian === 'be' || r?.endian === 'le' ? r.endian : undefined),
					ipv6: v6.routes,
					hidden6: v6.hidden,
					truncated: !!(r?.ipv4?.truncated || r?.ipv6?.truncated),
				};
			})(),
		} : unavailable(routes.error),
		policy: !policy.ok ? unavailable(policy.error)
			: isBusy(policy.data) ? { status: 'unavailable', reason: busyText((policy.data as Json).what) }
			: { status: 'ok', data: parsePolicy(policy.data) },
		...req.stats(Date.now()),
	};
	if (hosts) {
		if (!neigh.ok) out.neighbours = unavailable(neigh.error);
		else if (isBusy(neigh.data)) out.neighbours = { status: 'unavailable', reason: busyText((neigh.data as Json).what) };
		else {
			const n = parseNeighbours(neigh.data);
			const leases = parseLeases([file, dhcp], (opts.now ?? Date.now)());
			out.neighbours = { status: 'ok', data: { ...n, list: leases.status === 'ok' ? nameNeighbours(n.list, leases.data) : n.list } };
		}
	}
	return out;
}
