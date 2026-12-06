// IP addresses and IPv4 subnets, for validators and checks, the
// interfaces' subnets as /etc/config/network has them, and a route's
// target network.

import type { FormValues } from './form.ts';
import { uciText as text, uciList, type Uci, type UciSection, type UciValue } from './client.ts';

const ipv4Re = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

export function isIPv4(s: string): boolean {
	return ipv4Re.test(s);
}

export function isIPv6(s: string): boolean {
	if (s.includes('%')) return false; // no zone ids in configuration
	// an embedded IPv4 address counts as two groups
	let groups = s;
	let extra = 0;
	const v4 = s.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
	if (v4) {
		if (!isIPv4(v4[2])) return false;
		groups = v4[1] + '0';
		extra = 1;
	}
	const halves = groups.split('::');
	if (halves.length > 2) return false;
	const parts = (h: string) => (h === '' ? [] : h.split(':'));
	const head = parts(halves[0]);
	const tail = halves.length === 2 ? parts(halves[1]) : [];
	if (![...head, ...tail].every(g => /^[0-9a-fA-F]{1,4}$/.test(g))) return false;
	const n = head.length + tail.length + extra;
	return halves.length === 2 ? n <= 7 : n === 8;
}

// a prefix length up to bits, without leading zeros (/08 is a typo)
export function prefixLength(s: string, bits: number): number | undefined {
	return /^(0|[1-9]\d{0,2})$/.test(s) && Number(s) <= bits ? Number(s) : undefined;
}

// 'address/prefix' with an address isAddr accepts
export function cidr(s: string, isAddr: (a: string) => boolean, bits: number): boolean {
	const [addr, len, more] = s.split('/');
	return more === undefined && len !== undefined && isAddr(addr) && prefixLength(len, bits) !== undefined;
}

export const ipNum = (s: string) => s.split('.').reduce((n, b) => n * 256 + Number(b), 0);
export const ipStr = (n: number) => [24, 16, 8, 0].map(b => Math.floor(n / 2 ** b) % 256).join('.');

// a netmask's prefix length; undefined if its ones aren't contiguous
export function maskToPrefix(mask: string): number | undefined {
	if (!isIPv4(mask)) return undefined;
	const bits = ipNum(mask).toString(2).padStart(32, '0');
	return /^1*0*$/.test(bits) ? bits.indexOf('0') < 0 ? 32 : bits.indexOf('0') : undefined;
}

export interface Subnet {
	network: number; // as a 32-bit number
	prefix: number;
}

export const subnetSize = (s: Subnet) => 2 ** (32 - s.prefix);
export const subnetText = (s: Subnet) => `${ipStr(s.network)}/${s.prefix}`;

export function inSubnet(s: Subnet, ip: string): boolean {
	const off = ipNum(ip) - s.network;
	return isIPv4(ip) && off >= 0 && off < subnetSize(s);
}

// an interface address as netifd takes it: 'a.b.c.d/24',
// 'a.b.c.d/255.255.255.0', or an address alone with the netmask option
// (a prefix length or a mask), without one a /32 (netifd's default);
// undefined for a netmask whose ones aren't contiguous
export function parseSubnet(ipaddr: string, netmask?: string): Subnet | undefined {
	const [ip, mask, more] = ipaddr.split('/');
	if (!isIPv4(ip) || more !== undefined) return undefined;
	const m = mask ?? (netmask || '32');
	const prefix = !m ? undefined : isIPv4(m) ? maskToPrefix(m) : prefixLength(m, 32);
	if (prefix === undefined) return undefined;
	const n = ipNum(ip);
	return { network: n - (n % 2 ** (32 - prefix)), prefix };
}


export interface NetInterface {
	name: string;
	proto: string;
	subnet?: Subnet; // the first IPv4 address of a static interface
}

// the logical interfaces of /etc/config/network, as configured (from its
// interface sections, in file order)
export const interfacesOf = (sections: UciSection[]): NetInterface[] => sections.map(s => {
	const proto = typeof s.proto === 'string' ? s.proto : '';
	const first = uciList(s.ipaddr as UciValue | undefined)[0];
	const subnet = proto === 'static' && first ? parseSubnet(first, typeof s.netmask === 'string' ? s.netmask : undefined) : undefined;
	return { name: s['.name'], proto, subnet };
});
export const loadInterfaces = async (uci: Uci): Promise<NetInterface[]> => interfacesOf(await uci.sections('network', 'interface'));

// --- IPv6

// an IPv6 address as a 128-bit number; undefined if it isn't one
export function ip6Num(s: string): bigint | undefined {
	if (!isIPv6(s)) return undefined;
	let t = s;
	const v4 = s.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
	if (v4) {
		const n = ipNum(v4[2]);
		t = `${v4[1]}${Math.floor(n / 65536).toString(16)}:${(n % 65536).toString(16)}`;
	}
	const [head, tail] = t.split('::');
	const parts = (h: string | undefined) => (h ? h.split(':') : []);
	const a = parts(head), b = parts(tail);
	const groups = tail === undefined ? a : [...a, ...Array<string>(8 - a.length - b.length).fill('0'), ...b];
	return groups.reduce((n, g) => (n << 16n) | BigInt(parseInt(g, 16)), 0n);
}

// a 128-bit number as an IPv6 address, the longest run of zero groups as ::
export function ip6Str(n: bigint): string {
	const groups = Array.from({ length: 8 }, (_, i) => Number((n >> BigInt(112 - 16 * i)) & 0xffffn));
	let best = -1, len = 0;
	for (let i = 0; i < 8;) {
		let j = i;
		while (j < 8 && groups[j] === 0) j++;
		if (j - i > len && j - i > 1) [best, len] = [i, j - i];
		i = j === i ? i + 1 : j;
	}
	const hex = (g: number[]) => g.map(x => x.toString(16)).join(':');
	return best < 0 ? hex(groups) : `${hex(groups.slice(0, best))}::${hex(groups.slice(best + len))}`;
}

export interface Prefix6 {
	network: bigint; // the address with the host bits cleared
	length: number;
	exact: boolean;  // the address had no host bits set
}

// 'address/length' as an IPv6 prefix
export function parsePrefix6(s: string): Prefix6 | undefined {
	const [addr, len, more] = s.split('/');
	const n = ip6Num(addr);
	const length = len === undefined ? undefined : prefixLength(len, 128);
	if (n === undefined || length === undefined || more !== undefined) return undefined;
	const host = (1n << BigInt(128 - length)) - 1n;
	return { network: n & ~host, length, exact: (n & host) === 0n };
}

export const prefix6Text = (p: Pick<Prefix6, 'network' | 'length'>) => `${ip6Str(p.network)}/${p.length}`;

// whether an IPv6 address is in a prefix
export function inPrefix6(p: Pick<Prefix6, 'network' | 'length'>, addr: string): boolean {
	const n = ip6Num(addr);
	const shift = BigInt(128 - p.length);
	return n !== undefined && n >> shift === p.network >> shift;
}

// a unique local address (fc00::/7; RFC 4193 uses fd00::/8)
export const isULA = (addr: string) => isIPv6(addr) && /^f[cd][0-9a-f]{2}:/i.test(addr);

// RFC 4193: fd, then a random 40-bit global ID, as a /48
export function randomULA(random: (n: number) => ArrayLike<number> = n => crypto.getRandomValues(new Uint8Array(n))): string {
	const id = Array.from(random(5)).reduce((n, b) => (n << 8n) | BigInt(b), 0n);
	return `${ip6Str(((0xfdn << 40n) | id) << 80n)}/48`;
}

// --- routes

// a route's target as one network: [address, prefix]; undefined if it
// isn't valid. IPv4: the netmask option for an address without /prefix,
// host bits dropped (netifd does); IPv6 lower case.
export function routeTarget(v: FormValues, v6: boolean): [string, number] | undefined {
	const [addr, len, more] = text(v.target).split('/');
	if (more !== undefined || !(v6 ? isIPv6(addr) : isIPv4(addr))) return undefined;
	const mask = text(v.netmask);
	const prefix = len !== undefined ? prefixLength(len, v6 ? 128 : 32)
		: !v6 && mask ? maskToPrefix(mask) : v6 ? 128 : 32;
	if (prefix === undefined) return undefined;
	if (v6) return [addr.toLowerCase(), prefix];
	const n = ipNum(addr);
	return [ipStr(n - (n % 2 ** (32 - prefix))), prefix];
}

// a default route: everything (0.0.0.0/0, ::/0)
export const isDefaultRoute = (v: FormValues, v6: boolean) => routeTarget(v, v6)?.[1] === 0;
