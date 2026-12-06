// netifd's interfaces as they are now (network.interface dump), for the
// Interfaces page and for the note before applying: which interface this
// page reaches the router through.

import { isIPv4, isIPv6 } from './ip.ts';
import { call, type Json, type Ubus } from './client.ts';
import { type Section, unavailable } from './load.ts';

export interface InterfaceState {
	name: string;
	up: boolean;
	pending: boolean;   // coming up
	autostart: boolean; // false once stopped, until started again
	proto: string;
	device?: string;    // as configured (an alias's own), or the L3 device
	ipv4: string[];     // address/prefix
	ipv6: string[];
	// IPv6 prefixes it got (delegated by the provider, or static ones), and
	// the parts of prefixes netifd assigned it (ip6assign), prefix/length
	ipv6Prefixes: string[];
	ipv6Assigned: string[];
	uptime?: number;    // seconds
	errors: string[];   // netifd's error codes (NO_DEVICE…)
	defaultRoute: boolean; // it has a default route (the internet uplink)
	route4: boolean;    // an IPv4 one
	available: boolean; // its device is there (netifd's available)
}

export function parseInterfaceStates(dump: Json): InterfaceState[] {
	return (dump?.interface ?? [])
		.filter((i: Json) => i.interface !== 'loopback')
		.map((i: Json): InterfaceState => ({
			name: i.interface,
			up: !!i.up,
			pending: !!i.pending,
			autostart: i.autostart !== false,
			proto: i.proto ?? '',
			device: i.device ?? i.l3_device,
			ipv4: (i['ipv4-address'] ?? []).map((a: Json) => `${a.address}/${a.mask}`),
			ipv6: [
				...(i['ipv6-address'] ?? []),
				...(i['ipv6-prefix-assignment'] ?? []).map((p: Json) => p['local-address']).filter(Boolean),
			].map((a: Json) => `${a.address}/${a.mask}`),
			ipv6Prefixes: (i['ipv6-prefix'] ?? []).map((p: Json) => `${p.address}/${p.mask}`),
			ipv6Assigned: (i['ipv6-prefix-assignment'] ?? []).map((p: Json) => `${p.address}/${p.mask}`),
			uptime: i.up ? i.uptime : undefined,
			errors: (i.errors ?? []).map((e: Json) => String(e.code ?? e)),
			defaultRoute: (i.route ?? []).some((r: Json) => r.mask === 0 && (r.target === '0.0.0.0' || r.target === '::')),
			route4: (i.route ?? []).some((r: Json) => r.mask === 0 && r.target === '0.0.0.0'),
			available: i.available === true,
		}));
}

// netifd's interfaces now; throws when the session is gone
export async function loadInterfaceStates(ubus: Ubus): Promise<Section<InterfaceState[]>> {
	const [r] = await ubus.batch<Json>([call('network.interface', 'dump')]);
	if (!r.ok && r.error.accessDenied) throw r.error;
	return r.ok ? { status: 'ok', data: parseInterfaceStates(r.data) } : unavailable(r.error);
}

// a page's host as an IP address ([fd00::1] → fd00::1), lower case;
// undefined for a host name
export function hostAddress(host: string): string | undefined {
	const h = host.replace(/^\[(.*)\]$/, '$1').toLowerCase();
	return isIPv4(h) || isIPv6(h) ? h : undefined;
}

// The interface with the address the page reaches the router at (the
// page's host, IPv4 or IPv6 by its own family); undefined if none has it
// (a host name, a port forward, a tunnel).
export function interfaceOf(states: InterfaceState[], host: string): string | undefined {
	const h = hostAddress(host);
	if (!h) return undefined;
	const mine = (s: InterfaceState) => (isIPv4(h) ? s.ipv4 : s.ipv6);
	return states.find(s => mine(s).some(a => a.split('/')[0].toLowerCase() === h))?.name;
}

// a device that is a bridge or one of its VLANs (br-lan, br-lan.1)
export const onBridge = (device: string | undefined, bridge: string) => !!device && !!bridge && (device === bridge || device.startsWith(`${bridge}.`));
