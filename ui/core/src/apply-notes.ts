// What applying the staged changes does, said in the pending-changes bar
// before applying: to this page's connection (network, firewall, web
// server), to devices on Wi-Fi and to SSH; and with it the checks of the
// staged settings (preflight.ts). Apart from the settings pages'
// modules, which load only with their pages: the bar is on every page, and
// the web loads this only once something is staged.

import { inPrefix6, ip6Num, isDefaultRoute, isIPv4, isIPv6, isULA, parsePrefix6, prefix6Text } from './ip.ts';
import { hostAddress, interfaceOf, parseInterfaceStates } from './interface-state.ts';
import { call, changesCall, type Json, uciList, type Ubus, type UciChange, type UciChanges, type UciSection, type UciValue } from './client.ts';
import type { Client } from './views/common.ts';
import { PREFLIGHT_CONFIGS } from './changes.ts';
import { parseFw4Check, type Preflight, type PreflightConfigs, preflightNotes } from './preflight.ts';
import { t } from './i18n.ts';
import { protect } from './locale.ts';
import { formatList } from './intl.ts';

const str = (v: unknown) => (typeof v === 'string' ? v : '');

// --- the network

// where this page reaches the router: the interface with its address, and
// that interface's device (as running) and settings (as staged); and what
// the checks before applying look at (preflight.ts)
export interface NetworkSite {
	host: string;
	via?: string;
	device?: string;
	running?: string[];                  // the interfaces netifd has (a removed one too, until applied)
	staged?: Record<string, UciSection>; // the network config with the staged changes, by section
	firewall?: Record<string, UciSection>; // the firewall config likewise (what lets the page in)
	preflight?: Preflight;               // none without the committed configs or the changes
}

// What the notes before applying need, in one request; a part that fails
// is left out: the staged configs the checks look at (network and firewall
// for the notes too), the committed ones (sewr committed) and the changes
// they were read with.
export async function loadNetworkSite(ubus: Ubus, host: string): Promise<NetworkSite> {
	const [dump, changes, committed, ...got] = await ubus.batch<Json>([
		call('network.interface', 'dump'), changesCall(), call('sewr', 'committed', { configs: PREFLIGHT_CONFIGS }),
		...PREFLIGHT_CONFIGS.map(config => call('uci', 'get', { config })),
	]);
	// with firewall changes: fw4's own check of them (seconds on a router)
	const fw4 = changes.ok && changes.data?.changes?.firewall?.length
		? await ubus.call<Json>('sewr-firewall', 'check').then(parseFw4Check, () => undefined) : undefined;
	const states = dump.ok ? parseInterfaceStates(dump.data) : [];
	const via = interfaceOf(states, host);
	const staged: PreflightConfigs = Object.fromEntries(PREFLIGHT_CONFIGS.map((c, i) => [c, got[i].ok ? got[i].data?.values : undefined]));
	return {
		host,
		via,
		device: states.find(s => s.name === via)?.device,
		...(dump.ok ? { running: states.map(s => s.name) } : {}),
		staged: staged.network,
		firewall: staged.firewall,
		// (a config the plugin couldn't read, { error } in its place: none
		// at all, rather than checks of some configs against half the rest)
		...(changes.ok && committed.ok && committed.data?.configs && !Object.values(committed.data.configs as Record<string, Json>).some(x => typeof x?.error === 'string')
			? { preflight: { staged, committed: committed.data.configs, changes: changes.data?.changes ?? {}, ...(fw4 ? { fw4 } : {}) } } : {}),
	};
}

const ROUTE_TYPES = ['route', 'route6', 'rule', 'rule6'];
const RULE_TYPES = ['rule', 'rule6'];
// an interface's options that set where its IPv6 addresses come from
const IPV6_OPTIONS = ['proto', 'ip6assign', 'ip6hint', 'ip6class', 'ip6ifaceid', 'ip6weight', 'ip6addr', 'ip6prefix', 'delegate', 'reqaddress', 'reqprefix'];

export interface ApplyNote {
	text: string;
	warn?: boolean;   // said as a warning: what may cut this page off, or a problem in the staged settings
	address?: string; // the router's new address on the page's interface: open the page there
	id?: string;      // a finding's (preflight.ts), to tell notes apart whose text is the same
}

// The devices a connection stands on, as staged: its own, a named device's
// ports and base, and an implicit VLAN's (eth0.2: eth0).
function devicesUnder(device: string | undefined, staged: NetworkSite['staged']): Set<string> {
	const rows = Object.values(staged ?? {}).filter(x => x['.type'] === 'device');
	const seen = new Set<string>();
	const todo = device ? [device] : [];
	while (todo.length) {
		const d = todo.pop()!;
		if (!d || seen.has(d)) continue;
		seen.add(d);
		const x = rows.find(r => str(r.name) === d);
		if (str(x?.type)) todo.push(str(x!.ifname), ...uciList(x!.ports as UciValue | undefined));
		else if (/\.\d+$/.test(d)) todo.push(d.replace(/\.\d+$/, ''));
	}
	return seen;
}

// What applying the staged network changes does to the client's connection,
// for the pending-changes bar; undefined without network changes.
// timeout: seconds before the router undoes an unconfirmed apply. A new
// address for this page's interface cuts it off: the page opened at the new
// address keeps the changes (rpcd hands a login by the same user the
// applying session back while the apply waits; another user's session
// keeps them on request).
export function networkApplyNote(changes: UciChanges, timeout: number, site: NetworkSite | undefined, client: Client): ApplyNote | undefined {
	const { kind } = client;
	const changed = changes.network ?? [];
	if (!changed.length) return undefined;
	const staged = site?.staged;
	// a section's type as staged; a removed one is an interface if netifd
	// runs it, else unknown
	const typeOf = (name: string) => staged?.[name]?.['.type'] ?? (site?.running?.includes(name) ? 'interface' : undefined);
	const sections = [...new Set(changed.map(([, section]) => section))];
	const restarted = sections.filter(x => typeOf(x) === 'interface');
	// static routes: netifd changes them without restarting anything
	const routes = sections.filter(x => ROUTE_TYPES.includes(typeOf(x) ?? ''));
	const others = sections.some(x => typeOf(x) !== 'interface' && !ROUTE_TYPES.includes(typeOf(x) ?? ''));
	const restarts = restarted.length ? t('sewr.core.apply-notes.applying_restarts', 'Applying restarts {restarted}.', { restarted: restarted.join(', ') }) : t('sewr.core.apply-notes.applying_reloads_the_network_settings', 'Applying reloads the network settings.');
	const host = site && hostAddress(site.host);
	const via = site?.via;
	if (!via) {
		// a host name, or an address no interface has (a port forward, a
		// tunnel, a VPN): which interface carries the page can't be told
		// why it may drop: an interface it restarts, one it changes, a route
		const how = restarted.length ? 'restarted' : others || !routes.length ? 'changed' : 'route';
		const why = how !== 'route' && routes.length ? `${how}_route` : how;
		return {
			text: t('sewr.core.apply-notes.which_interface_reaches_the_router', '{restarts} Which interface {client, select, web {this page} other {sewr}} reaches the router through can\'t be told: if {why, select, restarted {{count, plural, one {it\'s that one} other {it\'s one of them}}} restarted_route {{count, plural, one {it\'s that one} other {it\'s one of them}}, or a route they change carries it} changed {it\'s one they change} changed_route {it\'s one they change, or a route they change carries it} other {a route they change carries it}}, the connection may drop, and unless {client, select, web {this page} other {sewr}} can confirm within {timeout} s, the router puts the old settings back.', { restarts, client: kind, why, count: restarted.length, timeout }),
			warn: true,
		};
	}
	// the page's interface: removed, or changed at all; or the bridge it
	// runs on (by name, or a VLAN of it); a section of unknown type (removed,
	// or the config couldn't be read) could be either, or a route
	const removed = changed.some(([op, section, option]) => op === 'remove' && section === via && option === undefined);
	const own = changed.some(([, section]) => section === via);
	const unknown = sections.some(section => !staged?.[section] && typeOf(section) === undefined);
	const under = devicesUnder(site.device, staged);
	const bridge = changed.some(([, section]) => {
		const x = staged?.[section];
		return !!x && ((x['.type'] === 'device' && (under.has(str(x.name)) || uciList(x.ports as UciValue | undefined).some(p => under.has(p))))
			|| (x['.type'] === 'bridge-vlan' && under.has(str(x.device))));
	});
	// a route on the page's interface or a default route (as staged), or one
	// whose interface or target changed (what it was isn't known here)
	const risky = routes.filter(name => {
		const x = staged![name];
		// an IP rule: which packets it sends where isn't worked out here
		if (RULE_TYPES.includes(x['.type'])) return true;
		const v = { target: str(x.target), netmask: str(x.netmask) };
		const added = changed.some(([op, section]) => op === 'add' && section === name);
		return str(x.interface) === via || isDefaultRoute(v, x['.type'] === 'route6')
			|| (!added && changed.some(([, section, option]) => section === name && ['interface', 'target', 'netmask'].includes(String(option))));
	});
	if (removed) return {
		text: t('sewr.core.apply-notes.these_changes_remove_the_interface', 'These changes remove {via}, the interface {client, select, web {this page} other {sewr}} reaches the router through: {client, select, web {this page} other {sewr}} loses the router, which puts the old settings back after {timeout} s. Remove it from {client, select, web {a page opened through another interface} other {sewr connected through another interface}}.', { via, client: kind, timeout }),
		warn: true,
	};
	// reached over IPv6 at an address from a prefix (not one of the
	// interface's fixed ones as staged): a new ULA prefix or IPv6
	// assignment can move it
	const now = staged?.[via];
	if (host && isIPv6(host) && !(now?.proto === 'static' && uciList(now.ip6addr as UciValue | undefined).some(a => ip6Num(a.split('/')[0]) === ip6Num(host)))) {
		const ula = parsePrefix6(str(Object.values(staged ?? {}).find(x => x['.type'] === 'globals')?.ula_prefix));
		const why = [
			isULA(host) && changed.some(([, section, option]) => typeOf(section) === 'globals' && (option === undefined || option === 'ula_prefix'))
				? (ula && inPrefix6(ula, host) ? t('sewr.core.apply-notes.ula_prefix_changes', 'the ULA prefix changes')
					: ula ? t('sewr.core.apply-notes.ula_prefix_changes_to', 'the ULA prefix changes to {prefix}, which hasn\'t it', { prefix: prefix6Text(ula) })
						: t('sewr.core.apply-notes.ula_prefix_goes', 'the ULA prefix changes (or goes), which hasn\'t it')) : '',
			changed.some(([, section, option]) => section === via && IPV6_OPTIONS.includes(String(option))) ? t('sewr.core.apply-notes.s_ipv6_settings_change', '{via}\'s IPv6 settings change', { via }) : '',
		].filter(Boolean);
		if (why.length) {
			const v4 = now?.proto === 'static' ? uciList(now.ipaddr as UciValue | undefined)[0]?.split('/')[0] : undefined;
			return {
				text: t('sewr.core.apply-notes.reaches_the_router_at_an', '{client, select, web {This page} other {sewr}} reaches the router at {host}, an IPv6 address from a prefix, and {why}: the address may change or go, and then {client, select, web {this page} other {sewr}} loses the router and can\'t confirm.', { client: kind, host, why: formatList(why) })
					+ ` ${t('sewr.core.apply-notes.after_applying_within_s', 'After applying, {client, select, web {open {url} and sign in there} other {start sewr with {url} and sign in there}} within {timeout} s: {client, select, web {signed in as the same user, the page confirms the changes; as another, press "Keep these changes"} other {signed in as the same user, keep them with y; as another, with K}}.', { client: kind, url: v4 ? t('sewr.core.apply-notes.the_router_s_ipv4_address', 'the router\'s IPv4 address, {address},', { address: v4 }) : t('sewr.core.apply-notes.the_router_s_new_address', 'the router\'s new address'), timeout })}`
					+ ` ${t('sewr.core.apply-notes.if_that_doesn_t_work', 'If that doesn\'t work, the router puts the old settings back.')}`,
				warn: true,
				...(v4 ? { address: v4 } : {}),
			};
		}
	}
	if (!own && !bridge) {
		if (!risky.length && !unknown) return { text: protect('state', t('sewr.core.apply-notes.reaches_the_router_through_which', '{restarts} {client, select, web {This page} other {sewr}} reaches the router through {via}, which they don\'t change.', { restarts, client: kind, via })) };
		const names = risky.map(name => {
			const x = staged![name];
			if (RULE_TYPES.includes(x['.type'])) return t('sewr.core.apply-notes.an_ip_rule', 'an IP rule');
			return isDefaultRoute({ target: str(x.target), netmask: str(x.netmask) }, x['.type'] === 'route6') ? t('sewr.core.apply-notes.a_default_route', 'a default route') : t('sewr.core.apply-notes.the_route_to', 'the route to {target}', { target: str(x.target) || '?' });
		}).filter((n, i, all) => all.indexOf(n) === i);
		const what = names.length ? unknown ? 'both' : 'routes' : 'unknown';
		return {
			text: t('sewr.core.apply-notes.reaches_the_router_through_and', '{restarts} {client, select, web {This page} other {sewr}} reaches the router through {via}, and these changes {what, select, routes {change {routes}} both {change {routes}, and change something sewr can\'t look at now (a removed route or device, perhaps)} other {change something sewr can\'t look at now (a removed route or device, perhaps)}}: if that changes the way back to this device, {client, select, web {this page} other {sewr}} loses the router, and unless it can confirm within {timeout} s, the router puts the old settings back.', { restarts, client: kind, via, what, routes: formatList(names, 'unit'), timeout }),
			warn: true,
		};
	}
	// the page's IPv4 address gone from its interface
	if (now && host && isIPv4(host) && (now.proto !== 'static' ||!uciList(now.ipaddr as UciValue | undefined).some(a => a.split('/')[0].toLowerCase() === host))) {
		const address = now.proto === 'static' ? uciList(now.ipaddr as UciValue | undefined)[0]?.split('/')[0] : undefined;
		return {
			text: (address ? t('sewr.core.apply-notes.the_router_s_address_on', 'The router\'s address on {via} changes to {address}.', { via, address }) : t('sewr.core.apply-notes.gets_its_address_another_way', '{via} gets its address another way now.', { via }))
				+ ` ${t('sewr.core.apply-notes.reaches_it_at_so_it', '{client, select, web {This page} other {sewr}} reaches it at {host}, so it will lose the router and can\'t confirm.', { client: kind, host })}`
				+ ` ${t('sewr.core.apply-notes.after_applying_within_s', 'After applying, {client, select, web {open {url} and sign in there} other {start sewr with {url} and sign in there}} within {timeout} s: {client, select, web {signed in as the same user, the page confirms the changes; as another, press "Keep these changes"} other {signed in as the same user, keep them with y; as another, with K}}.', { client: kind, url: address ? t('sewr.core.apply-notes.the_new_address', 'the new address, {address},', { address }) : t('sewr.core.apply-notes.the_router_s_new_address', 'the router\'s new address'), timeout })}`
				+ ` ${t('sewr.core.apply-notes.if_that_doesn_t_work', 'If that doesn\'t work, the router puts the old settings back.')}`,
			warn: true,
			...(address ? { address } : {}),
		};
	}
	return {
		text: t('sewr.core.apply-notes.these_changes_restart_the_interface', 'These changes restart {via}, the interface {client, select, web {this page} other {sewr}} reaches the router through: the connection drops for a moment. If {client, select, web {this page} other {sewr}} can\'t reach the router again within {timeout} s to confirm, the router puts the old settings back.', { via, client: kind, timeout }),
		warn: true,
	};
}

// --- DHCP

// what a DHCP section serves, by family. IPv4 is dnsmasq's: not switched
// off with ignore, nor with dhcpv4 disabled; unless odhcpd is the main
// DHCPv4 server (its maindhcp), then it's odhcpd's, which reads dhcpv4 only
// (unset: disabled) and not ignore. IPv6 is odhcpd's: router advertisements
// or DHCPv6 on (unset: disabled), whatever ignore says.
const serves4 = (s: UciSection | undefined, main: boolean) =>
	s?.['.type'] === 'dhcp' && (main ? !['', 'disabled'].includes(str(s.dhcpv4)) : str(s.ignore) !== '1' && str(s.dhcpv4) !== 'disabled');
const serves6 = (s: UciSection | undefined) =>
	s?.['.type'] === 'dhcp' && ['ra', 'dhcpv6'].some(o => !['', 'disabled'].includes(str(s[o])));
// whether odhcpd is the main DHCPv4 server in a dhcp config
const mainDhcp = (c: Record<string, UciSection> | undefined) => Object.values(c ?? {}).some(s => s['.type'] === 'odhcpd' && Number(str(s.maindhcp)) > 0);

// What removing or switching off the DHCP server of the interface the
// client reaches the router through does (as committed: the server's
// interface; lan when which interface carries the page can't be told):
// devices there lose IPv6 at once and IPv4 as their leases run out, after
// the apply is kept, so the rollback doesn't undo it. Said of each family
// the server served and the change stops; undefined when there is none,
// and for any other DHCP change.
export function dhcpApplyNote(changes: UciChanges, site: NetworkSite | undefined, client: Client): ApplyNote | undefined {
	const committed = site?.preflight?.committed.dhcp;
	const staged = site?.preflight?.staged.dhcp;
	const via = site?.via;
	const target = via ?? 'lan';
	const removed = (changes.dhcp ?? []).filter(([op, , option]) => op === 'remove' && option === undefined).map(([, section]) => section);
	let iface: string | undefined;
	let off = false;
	let lost = 'both';
	if (committed) {
		const main = mainDhcp(committed);
		const mainThen = staged ? mainDhcp(staged) : main;
		for (const [name, s] of Object.entries(committed)) {
			if (s['.type'] !== 'dhcp' || str(s.interface) !== target) continue;
			// (staged unread: only a removal can be told)
			const gone = staged ? !staged[name] : removed.includes(name);
			if (!gone && !staged) continue;
			const after = gone ? undefined : staged?.[name];
			const lose4 = serves4(s, main) && !serves4(after, mainThen);
			const lose6 = serves6(s) && !serves6(after);
			if (!lose4 && !lose6) continue;
			iface = target;
			off = !gone;
			lost = lose4 && lose6 ? 'both' : lose6 ? 'ipv6' : 'ipv4';
			break;
		}
	} else if (removed.includes(target)) {
		// (the committed config unread: a server named for its interface)
		iface = target;
	}
	if (!iface) return undefined;
	const kind = client.kind;
	return {
		text: via
			? off
				? t('sewr.core.apply-notes.turns_off_dhcp_server_via', 'These changes turn off the DHCP server of {iface}, the interface {client, select, web {this page} other {sewr}} reaches the router through. {lost, select, both {Devices on it, this one too, lose IPv6 at once and IPv4 as their leases run out.} ipv6 {Devices on it, this one too, lose IPv6 at once.} other {Devices on it, this one too, lose IPv4 as their leases run out.}} That comes after the apply is kept, so the router doesn\'t put the old settings back. Turn it off from {client, select, web {a page opened through another interface} other {sewr connected through another interface}}, or from a device with a fixed address.', { iface, client: kind, lost })
				: t('sewr.core.apply-notes.removes_dhcp_server_via', 'These changes remove the DHCP server of {iface}, the interface {client, select, web {this page} other {sewr}} reaches the router through. {lost, select, both {Devices on it, this one too, lose IPv6 at once and IPv4 as their leases run out.} ipv6 {Devices on it, this one too, lose IPv6 at once.} other {Devices on it, this one too, lose IPv4 as their leases run out.}} That comes after the apply is kept, so the router doesn\'t put the old settings back. Remove it from {client, select, web {a page opened through another interface} other {sewr connected through another interface}}, or from a device with a fixed address.', { iface, client: kind, lost })
			: off
				? t('sewr.core.apply-notes.turns_off_dhcp_server_lan', 'These changes turn off the DHCP server of {iface}. If {client, select, web {this page} other {sewr}} reaches the router through it, {lost, select, both {devices on it, this one too, lose IPv6 at once and IPv4 as their leases run out} ipv6 {devices on it, this one too, lose IPv6 at once} other {devices on it, this one too, lose IPv4 as their leases run out}}, after the apply is kept: the router doesn\'t put the old settings back.', { iface, client: kind, lost })
				: t('sewr.core.apply-notes.removes_dhcp_server_lan', 'These changes remove the DHCP server of {iface}. If {client, select, web {this page} other {sewr}} reaches the router through it, {lost, select, both {devices on it, this one too, lose IPv6 at once and IPv4 as their leases run out} ipv6 {devices on it, this one too, lose IPv6 at once} other {devices on it, this one too, lose IPv4 as their leases run out}}, after the apply is kept: the router doesn\'t put the old settings back.', { iface, client: kind, lost }),
		warn: true,
	};
}

// --- the firewall

export interface FirewallSite {
	via?: string;                          // the interface this page reaches the router through
	staged?: Record<string, UciSection>;   // the firewall config with the staged changes, by section
}

export interface FirewallNote {
	text: string;
	warn?: boolean; // about this page's connection
}

// a policy as the firewall page says it (accept, reject, drop)
const sorted = (sections: Record<string, UciSection>) => Object.values(sections).sort((a, b) => (a['.index'] ?? 0) - (b['.index'] ?? 0));

// What applying the staged firewall changes does, for the pending-changes
// bar; undefined without firewall changes. It looks at the firewall as it
// will be: the zone of the page's interface (the first that has it) and
// what it lets in. A change that can cut this page off is one to the zones
// (the page's zone, a zone's networks, a zone removed), the defaults (a
// network in no zone gets them) or a rule for traffic to the router; it's
// said when what lets the page in then isn't plainly an accept.
export function firewallApplyNote(changes: UciChanges, timeout: number, site: FirewallSite | undefined, client: Client): FirewallNote | undefined {
	const { kind } = client;
	const list = changes.firewall ?? [];
	if (!list.length) return undefined;
	const reload = t('sewr.core.apply-notes.applying_reloads_the_firewall_connection', 'Applying reloads the firewall: connections it no longer allows drop.');
	const staged = site?.staged;
	if (!staged) return { text: t('sewr.core.apply-notes.if_a_change_blocks_s', '{reload} If a change blocks {client, select, web {this page} other {sewr}}\'s connection, the router puts the old settings back after {timeout} s.', { reload, client: kind, timeout }), warn: true };
	const sections = sorted(staged);
	const typeOf = (name: string) => staged[name]?.['.type'];
	const changed = new Set(list.map(([, section]) => section));
	// removed sections aren't in the staged config: of unknown type
	const unknown = [...changed].some(n => !typeOf(n));
	const zoneChange = [...changed].some(n => typeOf(n) === 'zone' || typeOf(n) === 'defaults');
	const ruleChange = [...changed].some(n => typeOf(n) === 'rule');
	if (!site?.via) {
		// a host name, or an address no interface has (a port forward, a
		// VPN): which zone carries the page can't be told
		return {
			text: protect('warning', t('sewr.core.apply-notes.which_interface_reaches_the', '{reload} Which interface {client, select, web {this page} other {sewr}} reaches the router through can\'t be told: if {client, select, web {this page} other {sewr}} is cut off, the router puts the old settings back after {timeout} s.', { reload, client: kind, timeout })),
			warn: zoneChange || ruleChange || unknown,
		};
	}
	const via = site.via;
	const zone = sections.find(s => s['.type'] === 'zone' && uciList(s.network as UciValue | undefined).includes(via));
	const defaults = sections.find(s => s['.type'] === 'defaults');
	const zoneName = zone ? str(zone.name) : undefined;
	const policy = (str(zone?.input) || str(defaults?.input) || 'DROP').toUpperCase();
	// zones matching by device or subnet aren't looked at
	const others = sections.some(s => s['.type'] === 'zone' && (uciList(s.device as UciValue | undefined).length || uciList(s.subnet as UciValue | undefined).length));
	const where = zone ? t('sewr.core.apply-notes.zone', '{via} (zone {zone})', { via, zone: zoneName })
		: t('sewr.core.apply-notes.which_is_in_no_zone', '{others, select, yes {{via}, which is in no zone by its network then (zones that match devices or subnets aren\'t considered here)} other {{via}, which is in no zone by its network then}}', { via, others: others ? 'yes' : 'no' });
	// a rule for traffic from the page's zone (or any) to the router that blocks
	const blocking = [...changed].some(n => {
		const r = staged[n];
		return r?.['.type'] === 'rule' && str(r.enabled) !== '0' && !str(r.dest)
			&& (str(r.src) === '*' || (!!zoneName && str(r.src) === zoneName)) && ['REJECT', 'DROP'].includes(str(r.target).toUpperCase());
	});
	// a rule for traffic from the page's zone (or any) to the router changed,
	// switched off or moved: it may be what lets the page in
	const inputRule = [...changed].some(n => {
		const r = staged[n];
		return r?.['.type'] === 'rule' && !str(r.dest) && (str(r.src) === '*' || (!!zoneName && str(r.src) === zoneName));
	});
	if ((zoneChange || unknown) && policy !== 'ACCEPT') return {
		text: t('sewr.core.apply-notes.reaches_the_router_through_whose', '{reload} {client, select, web {This page} other {sewr}} reaches the router through {where}, whose incoming connections the firewall then {policy, select, REJECT {rejects} DROP {drops} other {{policy}s}} unless a rule allows them: if {client, select, web {this page} other {sewr}} is cut off, the router puts the old settings back after {timeout} s.', { reload, client: kind, where, policy, timeout }),
		warn: true,
	};
	if (inputRule && policy !== 'ACCEPT') return {
		text: t('sewr.core.apply-notes.reaches_the_router_through', '{reload} {client, select, web {This page} other {sewr}} reaches the router through {where}, whose incoming connections the firewall {policy, select, REJECT {rejects} DROP {drops} other {{policy}s}} unless a rule allows them, and these changes change such a rule: if {client, select, web {this page} other {sewr}} is cut off, the router puts the old settings back after {timeout} s.', { reload, client: kind, where, policy, timeout }),
		warn: true,
	};
	if (blocking) return {
		text: t('sewr.core.apply-notes.a_rule_now_blocks_some', '{reload} A rule now blocks some traffic from {source} to the router, which {client, select, web {this page} other {sewr}} reaches through {via}: if {client, select, web {this page} other {sewr}} is cut off, the router puts the old settings back after {timeout} s.', { reload, source: zoneName ?? via, client: kind, via, timeout }),
		warn: true,
	};
	return { text: protect('state', t('sewr.core.apply-notes.reaches_through_zone_unchanged', '{reload} {client, select, web {This page} other {sewr}} reaches the router through {where}, which {policy, select, ACCEPT {accepts incoming connections} other {these changes leave as it is}}.', { reload, client: kind, where, policy })) };
}

// --- Wi-Fi

// options whose change can cut a device off its Wi-Fi network
const cutting = new Set(['ssid', 'key', 'encryption', 'mode', 'device', 'disabled', 'band', 'network']);

// What applying the staged wireless changes does to devices on Wi-Fi, for
// the pending-changes bar; undefined without wireless changes.
// timeout: seconds before the router undoes an unconfirmed apply.
export function wirelessApplyNote(changes: UciChanges, timeout: number, client: Client): string | undefined {
	const list: UciChange[] = changes.wireless ?? [];
	if (!list.length) return undefined;
	const cuts = list.some(([op, , option]) => (op === 'remove' && option === undefined) || (typeof option === 'string' && cutting.has(option)));
	return cuts
		? protect('warning', t('sewr.core.apply-notes.these_wi_fi_changes_can', 'These Wi-Fi changes can cut devices off, this one too if it\'s on that network: reconnect with the new settings within {timeout} s so {client, select, web {this page} other {sewr}} can confirm them, or the router puts the old ones back.', { timeout, client: client.kind }))
		: protect('state', t('sewr.core.apply-notes.applying_restarts_wi_fi_devices', 'Applying restarts Wi-Fi: devices on it drop for a few seconds and reconnect.'));
}

// --- SSH and the web server

// What applying staged SSH or web server changes does, for the
// pending-changes bar; undefined without such changes. page: where this
// page is (location; host without a port: https is on 443). timeout:
// seconds before the router undoes an unconfirmed apply.
export function adminApplyNote(changes: UciChanges, timeout: number, page: { protocol: string; host: string; pathname: string }, client: Client): { text: string; warn?: boolean } | undefined {
	const web = changes.uhttpd ?? [];
	const ssh = changes.dropbear ?? [];
	const parts: string[] = [];
	let warn = false;
	if (web.length) {
		// the last staged change wins; removed, uhttpd doesn't redirect
		const redirect = web.findLast(([op, , option]) => (op === 'set' || op === 'remove') && option === 'redirect_https');
		if (redirect?.[0] === 'set' && redirect[3] === '1' && page.protocol === 'http:') {
			warn = true;
			parts.push(protect('warning', t('sewr.core.apply-notes.after_applying_the_router_sends', 'After applying, the router sends http to https: {client, select, web {this page} other {sewr}} can\'t confirm from http any more. {client, select, web {Open {url} and sign in there (the browser may warn about the router\'s own certificate)} other {Start sewr with {url} (-k for the router\'s own certificate) and sign in there}} within {timeout} s to keep it; otherwise the router puts the old setting back.', { client: client.kind, url: `https://${page.host}${page.pathname}`, timeout })));
		} else parts.push(protect('state', t('sewr.core.apply-notes.applying_restarts_the_web_server', 'Applying restarts the web server: {client, select, web {this page} other {sewr}} loses the router for a moment and reconnects.', { client: client.kind })));
		// addresses or certificate: the restart may not come back where this page is
		if (web.some(([, section, option]) => section === 'main' && ['listen_http', 'listen_https', 'cert', 'key'].includes(String(option)))) {
			warn = true;
			parts.push(protect('warning', t('sewr.core.apply-notes.the_web_server_s_addresses', 'The web server\'s addresses or certificate change: if {client, select, web {this page} other {sewr}} can\'t reach the router at {host} afterwards (or the browser refuses a new certificate), it can\'t confirm, and the router puts the old ones back after {timeout} s.', { client: client.kind, host: page.host, timeout })));
		}
	}
	if (ssh.length) {
		const risky = ssh.some(([op, , option]) => op === 'add' || op === 'remove' || ['enable', 'Port', 'Interface', 'DirectInterface', 'PasswordAuth', 'RootPasswordAuth', 'RootLogin', 'keyfile'].includes(String(option)));
		if (risky) warn = true;
		parts.push(risky
			? protect('warning', t('sewr.core.apply-notes.ssh_server_changes_confirms_them', 'SSH server changes: {client, select, web {this page} other {sewr}} confirms them, not SSH, so check that you can still sign in over SSH before relying on it (signed-in SSH sessions stay).', { client: client.kind }))
			: protect('state', t('sewr.core.apply-notes.applying_restarts_the_ssh_server', 'Applying restarts the SSH server; signed-in SSH sessions stay.')));
	}
	return parts.length ? { text: parts.join(' '), warn } : undefined;
}

// --- all of them

// What applying the staged changes does, said before applying: to devices
// on Wi-Fi, to this client's connection (site: where it reaches the
// router; a new address of its interface to open), what the firewall then
// lets in, and what SSH and web server changes do (page: the client's
// address, for the https switch); then what the staged settings get wrong
// that the committed ones didn't (preflight.ts, from the site).
export function applyNotes(changes: UciChanges, timeout: number, site: NetworkSite | undefined,
	page: { protocol: string; host: string; pathname: string }, client: Client): ApplyNote[] {
	const wifi = wirelessApplyNote(changes, timeout, client);
	return [
		...(wifi ? [{ text: wifi }] : []),
		networkApplyNote(changes, timeout, site, client),
		firewallApplyNote(changes, timeout, site && { via: site.via, staged: site.firewall }, client),
		dhcpApplyNote(changes, site, client),
		adminApplyNote(changes, timeout, page, client),
		...preflightNotes(changes, site?.preflight, client),
	].filter((n): n is ApplyNote => !!n);
}
