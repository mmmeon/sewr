// dnsmasq's instances as dnsmasq's init script (25.12) and dnsmasq 2.93
// take them: where each listens, and which serve an interface's DHCP. For
// the DHCP page's checks (dhcp-daemons.ts) and preflight's alike; no
// wording, so preflight's chunk takes nothing else of the page's.

import type { FormValues } from './form.ts';
import { uciList, uciText as text } from './client.ts';
import { inSubnet, isIPv4, type Subnet } from './ip.ts';

// an instance as the checks take it (the page's rows and preflight's
// sections alike)
export interface Instance {
	name: string;
	interfaces: string[]; // dnsmasq's --interface (networks, or devices)
	addresses: string[];  // --listen-address
	except: string[];     // --except-interface
	wildcard: boolean;    // nonwildcard off: binds every address at once
	leasefile: string;
	port: number;         // its DNS port (53 unset; 0: no DNS, DHCP only)
}

export const instanceOf = (name: string, v: FormValues): Instance => ({
	name, interfaces: uciList(v.interface), addresses: uciList(v.listen_address), except: uciList(v.notinterface),
	wildcard: text(v.nonwildcard) === '0', leasefile: text(v.leasefile) || '/tmp/dhcp.leases',
	port: /^\d+$/.test(text(v.port)) ? Number(text(v.port)) : 53,
});

// Whether two instances' DNS clash: the same port, neither without DNS.
// (Their DHCP port, 67, is shared where they bind by address.)
const dnsClash = (a: Instance, b: Instance) => a.port !== 0 && a.port === b.port;

const LOOPBACK = ['loopback', 'lo'];

// whether an instance listens on a network: undefined where only its
// addresses say (not known here, unless the network's subnet is given and
// holds one). With interfaces given, dnsmasq adds the loopback unless it's
// excluded.
export function listensOn(i: Instance, net: string, subnet?: Subnet): boolean | undefined {
	if (i.except.includes(net)) return false;
	if (i.interfaces.includes(net) || (i.interfaces.length && LOOPBACK.includes(net) && !i.except.some(x => LOOPBACK.includes(x)))) return true;
	if (subnet && i.addresses.some(a => isIPv4(a) && inSubnet(subnet, a))) return true;
	return i.interfaces.length && !i.addresses.length ? false : i.addresses.length ? undefined : true;
}

// whether an address is in one of the excluded networks' subnets
const inExcluded = (i: Instance, address: string, subnets?: Record<string, Subnet>) =>
	isIPv4(address) && i.except.some(n => subnets?.[n] && inSubnet(subnets[n], address));

// What two instances both listen on, as a word for a sentence: a network,
// an address or (both listening everywhere) undefined with all; nothing:
// none. dnsmasq binds each address once, so the second doesn't start.
export function clash(a: Instance, b: Instance, subnets?: Record<string, Subnet>): { on?: string } | undefined {
	if (!dnsClash(a, b)) return undefined;
	const everywhere = (i: Instance) => !i.interfaces.length && !i.addresses.length;
	if (everywhere(a) && everywhere(b)) return {};
	const nets = (i: Instance) => (i.interfaces.length ? [...i.interfaces, ...(i.except.some(x => LOOPBACK.includes(x)) ? [] : ['loopback'])] : []);
	for (const [x, y] of [[a, b], [b, a]]) {
		if (!everywhere(x)) continue;
		const net = nets(y).find(n => !x.except.includes(n));
		if (net) return { on: net };
		const addr = y.addresses.find(n => !inExcluded(x, n, subnets));
		if (addr) return { on: addr };
	}
	const net = nets(a).find(n => nets(b).includes(n));
	if (net) return { on: net };
	const addr = a.addresses.find(x => b.addresses.includes(x));
	return addr ? { on: addr } : undefined;
}

// A DHCP server's (an interface's dhcp section) instances: those it
// applies to (its instance option, or all) that listen there; unsure
// ones listen by address only.
export function servingInstances(instances: Instance[], iface: string, instance: string, subnets?: Record<string, Subnet>): { serving: Instance[]; unsure: Instance[] } {
	const mine = instances.filter(i => !instance || i.name === instance);
	return { serving: mine.filter(i => listensOn(i, iface, subnets?.[iface]) === true), unsure: mine.filter(i => listensOn(i, iface, subnets?.[iface]) === undefined) };
}

// a dhcp section dnsmasq serves IPv4 on (odhcpd not the main server)
export const dnsmasqServes = (v: FormValues, maindhcp?: boolean) => !maindhcp && text(v.ignore) !== '1' && text(v.dhcpv4) !== 'disabled' && !!text(v.interface);

// The interfaces' DHCP served by more than one instance, or by none (but
// one by address only): [interface, instances]
export function servedTwiceOrNot(instances: Instance[], servers: FormValues[], maindhcp?: boolean, subnets?: Record<string, Subnet>): { twice: [string, string[]][]; none: string[] } {
	const twice: [string, string[]][] = [], none: string[] = [];
	for (const s of servers.filter(v => dnsmasqServes(v, maindhcp))) {
		const iface = text(s.interface);
		const { serving, unsure } = servingInstances(instances, iface, text(s.instance), subnets);
		if (serving.length > 1) twice.push([iface, serving.map(i => i.name)]);
		else if (!serving.length && !unsure.length) none.push(iface);
	}
	return { twice, none };
}

// Whether an instance with every address (nonwildcard off) stops another
// from starting: where they share a DNS port, or where both could serve
// DHCP (a DHCP server of theirs, as dnsmasq serves it)
export function wildcardBlocked(me: Instance, others: Instance[], servers: FormValues[], maindhcp?: boolean): boolean {
	const serves = (i: Instance) => servers.some(s => dnsmasqServes(s, maindhcp) && (!text(s.instance) || text(s.instance) === i.name));
	return others.some(o => dnsClash(me, o) || (serves(me) && serves(o)));
}

// Two static leases that can apply to one request: those for one instance
// (one for none is every one's) and not for tags that differ (hosts that
// differ by match_tag are a valid dnsmasq pattern: each its own requests)
export function leasesShare(a: FormValues, b: FormValues): boolean {
	const tags = (v: FormValues) => uciList(v.match_tag).slice().sort().join(' ');
	const [ia, ib] = [text(a.instance), text(b.instance)];
	return (!ia || !ib || ia === ib) && (!tags(a) || !tags(b) || tags(a) === tags(b));
}
