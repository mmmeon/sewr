// IPv4 subnets and the like for the settings pages' checks (Interfaces,
// Routes, DHCP) and the checks before applying (preflight.ts), the same
// rules in both: a module of its own, as ip.ts is in the first load

import type { FormErrors, FormValues } from './form.ts';
import { inSubnet, ipNum, ipStr, isIPv4, maskToPrefix, parseSubnet, routeTarget, type Subnet, subnetSize, subnetText } from './ip.ts';
import { uciText as text, uciList, type UciValue } from './client.ts';
import { t } from './i18n.ts';

// A bool as netifd reads one (libubox's uci_blob): 1 or true, 0 or false;
// anything else isn't taken, and the option's default holds. (The pages
// have their flags as 1 or 0 already.)
const netifdBool = (v: UciValue | undefined, dflt: boolean) => {
	const s = text(v);
	return s === '1' || s === 'true' ? true : s === '0' || s === 'false' ? false : dflt;
};

// an interface netifd brings up (at boot): auto a bool, disabled only 1;
// one that's off or manual can share a subnet
export const comesUp = (v: FormValues) => netifdBool(v.auto, true) && text(v.disabled) !== '1';

// the subnets of a static interface's addresses (with the netmask option
// for an address without one)
export function staticSubnets(v: FormValues): Subnet[] {
	if (text(v.proto) !== 'static') return [];
	const mask = text(v.netmask);
	return uciList(v.ipaddr).flatMap(a => parseSubnet(a, mask) ?? []);
}

export const overlaps = (a: Subnet, b: Subnet) => a.network < b.network + subnetSize(b) && b.network < a.network + subnetSize(a);

// The DHCP range dnsmasq would serve (ipcalc.sh): start is an offset in the
// subnet (an address works too, its host part counts); the range has to
// stay off the network and broadcast addresses. ipcalc.sh would quietly
// wrap a start past the end and cut a range short: here they're errors.
// The range as text if it's fine and known.
export function dhcpRange(net: Subnet, start: string, limit: string): { errors: FormErrors; text?: string } {
	if (net.prefix > 30) return { errors: {} };
	const last = subnetSize(net) - 2; // the highest offset a host can have
	let offset: number;
	if (/^\d+$/.test(start)) offset = Number(start);
	else if (isIPv4(start)) {
		if (!inSubnet(net, start)) return { errors: { start: t('sewr.core.static-subnets.not_in', 'Not in {subnet}', { subnet: subnetText(net) }) } };
		offset = ipNum(start) - net.network;
	} else return { errors: {} };
	if (offset < 1 || offset > last) return { errors: { start: t('sewr.core.static-subnets.outside_1_to', 'Outside {subnet}: 1 to {last}', { subnet: subnetText(net), last }) } };
	if (!/^\d+$/.test(limit)) return { errors: {} };
	const end = offset + Number(limit) - 1;
	if (end > last) return {
		errors: { limit: t('sewr.core.static-subnets.the_range_would_end_past', 'The range would end past {last}, the subnet\'s last address: at most {count} from this start', { last: ipStr(net.network + last), count: last - offset + 1 }) },
	};
	return { errors: {}, text: `${ipStr(net.network + offset)} – ${ipStr(net.network + end)}` };
}

// a static lease's MAC addresses, lower case
export const macs = (v: FormValues) => uciList(v.mac).map(m => m.toLowerCase());

// The network config as the Routes page's gateway hint reads it: its
// interfaces (as loaded) and IPv4 routes (as edited).
export interface Links {
	interfaces: Record<string, FormValues>;
	routes: FormValues[];
}

// the protocols an interface is given its device for (its device option,
// Wi-Fi, a hotplug call); the others make their own netdev (WireGuard's
// NAME, PPP's PROTO-NAME, tunnels...)
const GIVEN_DEVICE = ['static', 'dhcp', 'dhcpv6', 'none', ''];

// The device an interface's addresses and routes are on, as a key: its
// device option, or an alias's (@name) interface's; @ and its name for a
// protocol's own netdev. undefined: not known: no device where it's given
// one (Wi-Fi or a hotplug call may give it any, two of them one), a legacy
// ifname, a type (netifd makes a bridge of it).
function linkOf(name: string, links: Links, alias = false): string | undefined {
	const v = links.interfaces[name];
	if (!v || v.ifname !== undefined || v.type !== undefined) return undefined;
	const device = v.device ?? '';
	if (typeof device !== 'string') return undefined;
	if (device.startsWith('@')) return alias ? undefined : linkOf(device.slice(1), links, true);
	return device || (GIVEN_DEVICE.includes(text(v.proto)) ? undefined : `@${name}`);
}

// whether a device may be a netdev a protocol makes: one named as an
// interface of such a protocol, or ending in - and its name (pppoe-wan)
const protocolMade = (device: string, links: Links) => Object.entries(links.interfaces)
	.some(([n, v]) => !GIVEN_DEVICE.includes(text(v.proto)) && (device === n || device.endsWith(`-${n}`)));

// an interface's static subnets, only if netifd reads every address and the
// netmask as they're read here (undefined: one it reads otherwise, or not)
function subnetsRead(v: FormValues): Subnet[] | undefined {
	const mask = text(v.netmask);
	if (mask && parseSubnet('0.0.0.0', mask) === undefined) return undefined;
	const nets = uciList(v.ipaddr).map(a => parseSubnet(a, mask));
	return nets.every(n => n !== undefined) ? nets as Subnet[] : undefined;
}

// a route's target as netifd reads it: an address with a /length, or with
// a netmask (as a.b.c.d); undefined for any other form (a netmask as a
// length, or one with a target that has its own: netifd's netmask wins)
function targetRead(v: FormValues): Subnet | undefined {
	const mask = text(v.netmask);
	if (mask && (text(v.target).includes('/') || maskToPrefix(mask) === undefined)) return undefined;
	const tv = routeTarget(v, false);
	return tv && parseSubnet(`${tv[0]}/${tv[1]}`);
}

// A route's IPv4 gateway outside every subnet on its interface's device,
// not on-link: the kernel adds no route through it (the Routes page's
// hint). On the device: the static subnets of every interface on it, and
// the targets of routes without a gateway on it (link routes, any table).
// Those subnets then; undefined for a route that's off (netifd adds
// nothing for it), or where what's on the device isn't known for certain:
// an interface without a device of its own, a device a protocol may make
// (its peer and addresses are the protocol's), on the device an interface
// whose addresses aren't known (not static) or that may be there, or an
// address, netmask or route there that isn't read as netifd reads it.
export function gatewayOutside(route: FormValues, links: Links): Subnet[] | undefined {
	const gw = text(route.gateway);
	if (!isIPv4(gw) || gw === '0.0.0.0' || netifdBool(route.onlink, false) || netifdBool(route.disabled, false)) return undefined;
	const link = linkOf(text(route.interface), links);
	if (link === undefined || link.startsWith('@') || protocolMade(link, links)) return undefined;
	const nets: Subnet[] = [];
	for (const [name, v] of Object.entries(links.interfaces)) {
		const l = linkOf(name, links);
		if (l !== undefined && l !== link) continue;
		const proto = text(v.proto), read = proto === 'static' ? subnetsRead(v) : [];
		if (l === undefined || !['static', 'none', 'dhcpv6'].includes(proto) || !read) return undefined;
		nets.push(...read);
	}
	for (const v of links.routes) {
		const via = text(v.gateway);
		if (linkOf(text(v.interface), links) !== link || (via && via !== '0.0.0.0') || netifdBool(v.disabled, false)
			|| !['', 'unicast', 'local'].includes(text(v.type))) continue;
		const tv = targetRead(v);
		if (!tv) return undefined;
		nets.push(tv);
	}
	return nets.length && !nets.some(n => inSubnet(n, gw)) ? nets : undefined;
}
