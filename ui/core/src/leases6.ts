// DHCPv6 leases, for the DHCP page only (the first load has leases.ts):
// odhcpd's over ubus, dnsmasq's in its lease file; with the DHCPv4 ones,
// as the page lists both.

import { ip6Num, isIPv6 } from './ip.ts';
import { call, type Call, type Json, type Result, type Ubus } from './client.ts';
import { type Section, unavailable } from './load.ts';
import { hexNum, hexOf, type Lease, leaseCalls, lifetime, parseLeases } from './leases.ts';
import { t } from './i18n.ts';

// a DHCPv6 lease: one of a client's identity associations, by its DUID and
// IAID, with the addresses (or delegated prefixes) in it
export interface Lease6 {
	hostname?: string;
	addresses: string[]; // addresses, or prefixes as address/length
	prefix?: boolean;    // delegated prefixes (IA_PD), not addresses
	temporary?: boolean; // temporary addresses (IA_TA, dnsmasq's T): not kept, never made static
	duid: string;        // hex, lower case, no separators
	iaid: string;        // hex
	iface?: string;      // the device it's on (odhcpd's)
	static?: boolean;    // odhcpd serves it by a static lease (its flags)
	expires?: number;    // seconds left; absent = never
	// the end of its address, in hex, as a static lease's hostid gives it
	// (an even number of digits): what keeps the address if it's made static
	hostid?: string;
}

// a lease's identity association, one key for the merge and the rows: the
// device, DUID and IAID, and its kind (temporary, delegated prefixes)
export const lease6Key = (l: Pick<Lease6, 'iface' | 'duid' | 'iaid' | 'temporary' | 'prefix'>) =>
	`${l.iface ? `${l.iface}/` : ''}${l.duid}%${l.temporary ? 'T' : ''}${l.iaid}${l.prefix ? '/pd' : ''}`;

// both kinds, as the DHCP page lists them: leaseCalls and odhcpd's DHCPv6
// leases, in one request
export interface DhcpLeases {
	v4: Section<Lease[]>;
	v6: Section<Lease6[]>;
}
export const dhcpLeaseCalls = (): Call[] => [...leaseCalls(), call('dhcp', 'ipv6leases')];
export function parseDhcpLeases([file, dhcp, dhcp6]: Result[], now = Date.now()): DhcpLeases {
	return { v4: parseLeases([file, dhcp], now), v6: parseLeases6([file, dhcp6], now) };
}
export const loadDhcpLeases = async (ubus: Ubus): Promise<DhcpLeases> => parseDhcpLeases(await ubus.batch(dhcpLeaseCalls()));

// an address's end as a static lease's hostid: its last 64 bits in hex,
// an even number of digits (none for ::)
export function hostidOf(address: string): string | undefined {
	const n = ip6Num(address);
	if (n === undefined) return undefined;
	const low = n & 0xffffffffffffffffn;
	if (!low) return undefined;
	const h = low.toString(16);
	return h.length % 2 ? `0${h}` : h;
}

// dnsmasq's lease file with DHCPv6: "<expiry> <iaid> <ipv6> <hostname|*>
// <duid>", the IAID in decimal (T before it: a temporary address); an
// identity association's addresses on lines of their own
export function parseLeaseFile6(text: string, now: number): Lease6[] {
	const byIA = new Map<string, Lease6>();
	for (const line of text.split('\n')) {
		const [expiry, iaid, ip, hostname, duid] = line.trim().split(/\s+/);
		if (!duid || !/^\d+$/.test(expiry) || !/^T?\d+$/.test(iaid) || !isIPv6(ip)) continue;
		const t = Number(expiry);
		const temporary = iaid.startsWith('T');
		const l: Lease6 = {
			duid: hexOf(duid), iaid: hexNum(Number(iaid.replace('T', ''))), addresses: [ip],
			...(temporary ? { temporary } : {}),
			hostname: hostname && hostname !== '*' ? hostname : undefined,
			expires: t > 0 ? Math.max(0, t - now) : undefined,
			hostid: hostidOf(ip),
		};
		const key = lease6Key(l);
		const had = byIA.get(key);
		if (had) had.addresses.push(ip);
		else byIA.set(key, l);
	}
	return [...byIA.values()];
}

// the file's "duid <server DUID>" line: dnsmasq serves DHCPv6 (with no
// lease yet, too)
export const servesDhcp6 = (text: string) => /^\s*duid\s+\S/m.test(text);

// odhcpd's DHCPv6: { device: { "br-lan": { leases: [{ duid, iaid, hostname,
// assigned, flags, "ipv6-addr" | "ipv6-prefix": [{ address, "prefix-length"?
// }], valid }] } } }; assigned: an address's host id (IA_NA); flags with
// "static": by a static lease
export function parseOdhcpd6Leases(r: Json): Lease6[] {
	return Object.entries<Json>(r.device ?? {}).flatMap(([iface, dev]) =>
		(dev.leases ?? []).flatMap((l: Json): Lease6[] => {
			if (typeof l.duid !== 'string' || !l.duid) return [];
			const na = Array.isArray(l['ipv6-addr']);
			const addresses = ((na ? l['ipv6-addr'] : l['ipv6-prefix']) ?? []).flatMap((a: Json) => (typeof a?.address === 'string'
				? [typeof a['prefix-length'] === 'number' ? `${a.address}/${a['prefix-length']}` : a.address] : []));
			const assigned = na && Number.isSafeInteger(l.assigned) && l.assigned > 0 ? (l.assigned as number).toString(16) : undefined;
			return [{
				duid: hexOf(l.duid), iaid: hexNum(typeof l.iaid === 'number' ? l.iaid : 0), addresses, iface,
				hostname: l.hostname || undefined,
				expires: lifetime(l.valid),
				...(na ? {} : { prefix: true }),
				...(Array.isArray(l.flags) && l.flags.includes('static') ? { static: true } : {}),
				...(assigned ? { hostid: assigned.length % 2 ? `0${assigned}` : assigned } : na && addresses[0] ? { hostid: hostidOf(addresses[0]) } : {}),
			}];
		}));
}

// The DHCPv6 leases: dnsmasq's in its file, odhcpd's (the default) over
// ubus; one in both is odhcpd's (its device apart). No DHCPv6 server:
// neither serves (odhcpd not there, no server DUID in dnsmasq's file).
export function parseLeases6([file, dhcp6]: Result[], now = Date.now()): Section<Lease6[]> {
	const text: string = file.ok ? (file.data as Json).data ?? '' : '';
	const fromFile = parseLeaseFile6(text, Math.floor(now / 1000));
	if (dhcp6.ok || fromFile.length || servesDhcp6(text)) {
		const odhcpd = dhcp6.ok ? parseOdhcpd6Leases(dhcp6.data) : [];
		const theirs = new Set(odhcpd.map(l => lease6Key({ ...l, iface: undefined })));
		return {
			status: 'ok', data: [...fromFile.filter(l => !theirs.has(lease6Key(l))), ...odhcpd].sort((a, b) => Number(!a.hostname) - Number(!b.hostname)
				|| (a.hostname ?? '').localeCompare(b.hostname ?? '') || a.duid.localeCompare(b.duid) || Number(!!a.prefix) - Number(!!b.prefix)
				|| Number(!!a.temporary) - Number(!!b.temporary) || (a.iface ?? '').localeCompare(b.iface ?? '')),
		};
	}
	if (dhcp6.error.notFound && (file.ok || file.error.notFound)) return { status: 'unavailable', reason: t('sewr.core.leases.no_dhcpv6_server', 'no DHCPv6 server') };
	return unavailable(dhcp6.error.notFound ? (file.ok ? dhcp6.error : file.error) : dhcp6.error);
}
