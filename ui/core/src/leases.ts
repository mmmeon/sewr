// DHCP leases: dnsmasq's lease file, and odhcpd's over ubus when it
// serves DHCPv4. DHCPv6 leases are leases6.ts' (the DHCP page's alone:
// this module is in the web's first load).

import { isIPv4 } from './ip.ts';
import { call, type Call, type Json, type Result, type Ubus } from './client.ts';
import { type Section, unavailable } from './load.ts';
import { t } from './i18n.ts';

export interface Lease {
	hostname?: string;
	ip: string;
	mac: string;
	expires?: number; // seconds left; absent = never
	// the client's DUID and IAID where it gives them (RFC 4361's client
	// identifier), as hex
	duid?: string;
	iaid?: string;
}

export const LEASE_FILE = '/tmp/dhcp.leases';

// the two calls; pass their replies to parseLeases in this order
export const leaseCalls = (): Call[] => [
	call('file', 'read', { path: LEASE_FILE }),
	call('dhcp', 'ipv4leases'),
];

// the leases now, in one request
export const loadLeases = async (ubus: Ubus): Promise<Section<Lease[]>> => parseLeases(await ubus.batch(leaseCalls()));

// odhcpd's lifetime for never: (uint32_t)-1
const INFINITE = 0xffffffff;
export const lifetime = (valid: unknown) => (typeof valid === 'number' && valid >= 0 && valid < INFINITE ? valid : undefined);

// a DUID as hex in one form: lower case, without separators
export const hexOf = (s: string) => s.replace(/[:-]/g, '').toLowerCase();
export const hexNum = (n: number) => n.toString(16);

// a MAC address as aa:bb:cc:dd:ee:ff, from any case, '-' separators, bytes
// without their leading zero or none at all (odhcpd: aabbccddeeff)
export function normalizeMac(mac: string): string {
	const m = mac.trim().toLowerCase();
	const parts = /^[0-9a-f]{12}$/.test(m) ? m.match(/../g)! : m.split(/[:-]/);
	return parts.length === 6 && parts.every(p => /^[0-9a-f]{1,2}$/.test(p)) ? parts.map(p => p.padStart(2, '0')).join(':') : m;
}

// dnsmasq lease file: "<expiry> <mac> <ip> <hostname|*> <client-id|*>" for
// DHCPv4 (a client id of RFC 4361's form, ff, the IAID's 4 bytes and the
// DUID, gives those); with DHCPv6 also a "duid <duid>" line (the
// server's) and "<expiry> <iaid> <ipv6> <hostname|*> <client-duid>" lines
// (leases6.ts' parseLeaseFile6), which aren't IPv4 leases
export function parseLeaseFile(text: string, now: number): Lease[] {
	return text.split('\n').flatMap((line): Lease[] => {
		const [expiry, mac, ip, hostname, clientId] = line.trim().split(/\s+/);
		if (!ip || !/^\d+$/.test(expiry) || !isIPv4(ip)) return [];
		const t = Number(expiry);
		const id = clientId?.toLowerCase().split(':') ?? [];
		const rfc4361 = id[0] === 'ff' && id.length >= 15 && id.every(b => /^[0-9a-f]{2}$/.test(b));
		return [{
			ip,
			mac: normalizeMac(mac),
			hostname: hostname && hostname !== '*' ? hostname : undefined,
			expires: t > 0 ? Math.max(0, t - now) : undefined,
			...(rfc4361 ? { iaid: hexNum(parseInt(id.slice(1, 5).join(''), 16)), duid: id.slice(5).join('') } : {}),
		}];
	});
}

// odhcpd: { device: { "br-lan": { leases: [{ mac, hostname, address, valid,
// duid, iaid }] } } } (a DUID and IAID if the client gave them)
export function parseOdhcpdLeases(r: Json): Lease[] {
	return Object.values<Json>(r.device ?? {}).flatMap(dev =>
		(dev.leases ?? []).map((l: Json): Lease => ({
			ip: l.address,
			mac: normalizeMac(l.mac ?? ''),
			hostname: l.hostname || undefined,
			expires: lifetime(l.valid),
			...(typeof l.duid === 'string' && l.duid ? { duid: hexOf(l.duid), ...(typeof l.iaid === 'number' ? { iaid: hexNum(l.iaid) } : {}) } : {}),
		})));
}

// now: the time (ms) the lease file's expiry times are counted from
export function parseLeases([file, dhcp]: Result[], now = Date.now()): Section<Lease[]> {
	// named hosts first, by name; then by address
	const sort = (l: Lease[]) => l.sort((a, b) =>
		Number(!a.hostname) - Number(!b.hostname)
		|| (a.hostname ?? '').localeCompare(b.hostname ?? '')
		|| a.ip.localeCompare(b.ip, undefined, { numeric: true }));
	// dnsmasq (the default) writes the file; odhcpd answers on ubus. Both:
	// odhcpd can serve DHCPv4 beside a dnsmasq that only does DNS (its file
	// empty, or left from before); an address in both is odhcpd's, live.
	if (file.ok || dhcp.ok) {
		const byIP = new Map<string, Lease>();
		if (file.ok) for (const l of parseLeaseFile((file.data as Json).data ?? '', Math.floor(now / 1000))) byIP.set(l.ip, l);
		if (dhcp.ok) for (const l of parseOdhcpdLeases(dhcp.data)) byIP.set(l.ip, l);
		return { status: 'ok', data: sort([...byIP.values()]) };
	}
	return file.error.notFound && dhcp.error.notFound
		? { status: 'unavailable', reason: t('sewr.core.leases.no_dhcp_server', 'no DHCP server') }
		: unavailable(file.error.notFound ? dhcp.error : file.error);
}
