// Active connections: the kernel's connection tracking table
// (/proc/net/nf_conntrack) through the sewr-monitor plugin's `conntrack`,
// which hands over at most its first 256 KiB in whole lines (CONNTRACK_MAX,
// about 1400 connections) and the kernel's count and limit. Parsed here,
// for the Connections page (sewr's own definition: built-in-defs.ts
// conntrackRows), with the service a connection reaches and the
// interfaces' addresses its uplink is named by.

import { ip6Num, ip6Str } from './ip.ts';
import type { Json } from './client.ts';

export interface Connection {
	family: 4 | 6;
	proto: string;     // tcp, udp, icmp, icmpv6, gre, …
	state?: string;    // tcp's (ESTABLISHED, TIME_WAIT, …)
	timeout: number;   // s left
	src: string;       // as the connection was opened (the original direction)
	dst: string;
	sport?: number;
	dport?: number;
	// what the original direction (src → dst) and the reply carried, where
	// the kernel counts it (nf_conntrack_acct, on in OpenWrt)
	out?: { packets: number; bytes: number };
	in?: { packets: number; bytes: number };
	natSrc?: string;   // the reply's destination, if not src (masquerading)
	natDst?: string;   // the reply's source, if not dst (a port forward: the LAN host)
	unreplied: boolean;
	assured: boolean;
}

// an address as the other pages write it: the kernel prints IPv6 ones with
// every group in four digits (fd00:0000:…:0050), the neighbour table as
// usual (fd00::50)
function address(a: string): string {
	if (!a.includes(':')) return a;
	const n = ip6Num(a);
	return n === undefined ? a : ip6Str(n);
}

// One line: "ipv4 2 tcp 6 7440 ESTABLISHED src=… dst=… sport=… dport=…
// packets=… bytes=… src=… dst=… sport=… dport=… packets=… bytes=…
// [ASSURED] mark=0 zone=0 use=2". The second src= starts the reply tuple.
export function parseConntrackLine(line: string): Connection | undefined {
	const w = line.trim().split(/\s+/);
	if (w.length < 6 || (w[0] !== 'ipv4' && w[0] !== 'ipv6')) return undefined;
	const c: Connection = {
		family: w[0] === 'ipv4' ? 4 : 6, proto: w[2], timeout: Number(w[4]) || 0,
		src: '', dst: '', unreplied: false, assured: false,
	};
	const orig: Record<string, string> = {}, reply: Record<string, string> = {};
	let tuple = orig;
	for (const word of w.slice(5)) {
		const eq = word.indexOf('=');
		if (eq < 0) {
			if (word === '[UNREPLIED]') c.unreplied = true;
			else if (word === '[ASSURED]') c.assured = true;
			else if (/^[A-Z][A-Z0-9_]*$/.test(word) && !orig.src) c.state = word;
			continue;
		}
		const k = word.slice(0, eq), v = word.slice(eq + 1);
		if (k === 'src' && orig.src !== undefined) tuple = reply;
		if (!(k in tuple)) tuple[k] = k === 'src' || k === 'dst' ? address(v) : v;
	}
	if (!orig.src || !orig.dst) return undefined;
	c.src = orig.src;
	c.dst = orig.dst;
	if (orig.sport) c.sport = Number(orig.sport);
	if (orig.dport) c.dport = Number(orig.dport);
	if (orig.bytes !== undefined) c.out = { packets: Number(orig.packets) || 0, bytes: Number(orig.bytes) || 0 };
	if (reply.bytes !== undefined) c.in = { packets: Number(reply.packets) || 0, bytes: Number(reply.bytes) || 0 };
	if (reply.dst && reply.dst !== orig.src) c.natSrc = reply.dst;
	if (reply.src && reply.src !== orig.dst) c.natDst = reply.src;
	return c;
}

export const parseConntrack = (text: string): Connection[] =>
	text.split('\n').flatMap(l => {
		const c = parseConntrackLine(l);
		return c ? [c] : [];
	});

// The service a connection reaches, by its protocol and port: the usual
// name for the common ones, else protocol and port (or the protocol alone)
const SERVICES: Record<string, Record<number, string>> = {
	tcp: { 20: 'ftp', 21: 'ftp', 22: 'ssh', 25: 'smtp', 53: 'dns', 80: 'http', 110: 'pop3', 143: 'imap', 443: 'https', 465: 'smtp', 587: 'smtp', 853: 'dns over tls', 993: 'imap', 995: 'pop3', 1883: 'mqtt', 3389: 'rdp', 5222: 'xmpp', 8080: 'http', 8443: 'https', 8883: 'mqtt' },
	udp: { 53: 'dns', 67: 'dhcp', 123: 'ntp', 443: 'quic', 500: 'ipsec', 853: 'dns over quic', 1194: 'openvpn', 3478: 'stun', 4500: 'ipsec', 5353: 'mdns', 51820: 'wireguard' },
};
export const serviceOf = (c: Pick<Connection, 'proto' | 'dport'>) =>
	(c.dport === undefined ? c.proto : SERVICES[c.proto]?.[c.dport] ?? `${c.proto} ${c.dport}`);

// address → the interface it's an address of (network.interface dump):
// what a masqueraded connection went out through
export function interfaceAddresses(dump: Json): Map<string, string> {
	const m = new Map<string, string>();
	for (const i of dump?.interface ?? []) {
		if (typeof i?.interface !== 'string' || i.interface === 'loopback') continue;
		for (const a of [...i['ipv4-address'] ?? [], ...i['ipv6-address'] ?? []]) if (typeof a?.address === 'string') m.set(a.address, i.interface);
	}
	return m;
}
