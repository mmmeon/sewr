// What netifd 25.12 reads of a `device` section besides its kind's own
// options (device.c's dev_attrs, bridge.c's bridge_attrs), as LuCI's device
// dialog (tools/network.js) offers them, for the Interfaces page's
// bridges, devices and port settings (interfaces.ts). An unset option
// leaves what the kernel has: an on/off one is a choice of three (LuCI's
// tristate flag). Left out: 802.1X (auth, auth_vlan: hostapd's), extra
// VLANs of a wireless device (vlan), a DSA conduit, tags and `enabled`,
// and multicast_to_unicast (netifd applies it to a Wi-Fi bridge port only).

import type { Choice, Depends, Field, FormErrors, FormValues } from './form.ts';
import { uciText as text, uciList, type UciValue } from './client.ts';
import { withGroups } from './field-groups.ts';
import { t } from './i18n.ts';
import { PORT_OPTIONS } from './protocols.ts';
import { U32 } from './route-table.ts';
import { aside } from './locale.ts';


// an option netifd sets only where given: the kernel's value otherwise
const tri = <C>(option: string, label: string, help?: string): Field<C> => ({
	option, label, type: 'select', help,
	choices: [['', t('sewr.core.device-options.kernel_default', 'As the kernel has it')], ['1', t('sewr.core.common.on', 'On')], ['0', t('sewr.core.common.off', 'Off')]],
});
const count = <C>(option: string, label: string, placeholder: string, help?: string, more: Partial<Field<C>> = {}): Field<C> =>
	({ option, label, type: 'number', min: 0, max: U32, placeholder, help, ...more });

// IPv6's own: not while IPv6 is off on the device
const ipv6On = { ipv6: (v: UciValue) => text(v) !== '0' };

// What every device takes (device.c): IPv6 and its MTU, the queue,
// filtering, ARP and neighbour timers, multicast.
export function deviceOptions<C>(): Field<C>[] {
	return withGroups([
		count<C>('txqueuelen', t('sewr.core.device-options.tx_queue_length', 'Transmit queue length'), t('sewr.core.common.placeholder_automatic', 'automatic'), undefined),
		tri<C>('ipv6', 'IPv6', aside('explain', t('sewr.core.device-options.explain.ipv6_help', 'Off: the device has no IPv6 at all, not even a link-local address'))),
		{
			option: 'mtu6', label: t('sewr.core.device-options.ipv6_mtu', 'IPv6 MTU'), type: 'number', min: 1280, max: 9200, placeholder: t('sewr.core.device-options.the_mtu', 'the MTU'), depends: ipv6On,
			help: aside('explain', t('sewr.core.device-options.explain.mtu6_help', 'At most the device\'s MTU; netifd takes 1280 or more')),
		},
		count<C>('dadtransmits', t('sewr.core.device-options.dad_transmits', 'Duplicate address probes'), '1', aside('explain', t('sewr.core.device-options.explain.dad_help', 'How many times a new IPv6 address is checked for before it\'s used')), { depends: ipv6On }),
		tri<C>('ip6segmentrouting', t('sewr.core.device-options.ipv6_segment_routing', 'IPv6 segment routing'), undefined),
		tri<C>('promisc', t('sewr.core.device-options.promiscuous_mode', 'Promiscuous mode'), aside('explain', t('sewr.core.device-options.explain.promisc_help', 'Takes in every frame on the link, not just those for its own MAC address'))),
		tri<C>('multicast', t('sewr.core.device-options.multicast', 'Multicast')),
		{
			option: 'rpfilter', label: t('sewr.core.device-options.reverse_path_filter', 'Reverse path filter'), type: 'select',
			choices: [['', t('sewr.core.device-options.kernel_default', 'As the kernel has it')], ['0', t('sewr.core.common.off', 'Off')], ['loose', t('sewr.core.device-options.rpfilter_loose', 'Loose: the source must be reachable somehow')], ['strict', t('sewr.core.device-options.rpfilter_strict', 'Strict: the source must be reachable through this device')]],
			help: aside('explain', t('sewr.core.device-options.explain.rpfilter_help', 'Drops IPv4 packets whose source address the router wouldn\'t send back the way they came')),
		},
		tri<C>('acceptlocal', t('sewr.core.device-options.accept_local', 'Accept local sources'), aside('explain', t('sewr.core.device-options.explain.acceptlocal_help', 'Takes in packets whose source is one of the router\'s own addresses'))),
		tri<C>('sendredirects', t('sewr.core.device-options.send_redirects', 'Send ICMP redirects')),
		tri<C>('arp_accept', t('sewr.core.device-options.arp_accept', 'Learn from gratuitous ARP'), aside('explain', t('sewr.core.device-options.explain.arp_accept_help', 'On: a gratuitous ARP adds a host to the ARP table. Off: it only updates one there'))),
		tri<C>('drop_gratuitous_arp', t('sewr.core.device-options.drop_gratuitous_arp', 'Drop gratuitous ARP')),
		tri<C>('drop_unsolicited_na', t('sewr.core.device-options.drop_unsolicited_na', 'Drop unsolicited neighbour advertisements')),
		tri<C>('drop_v4_unicast_in_l2_multicast', t('sewr.core.device-options.drop_v4_unicast', 'Drop IPv4 unicast in layer 2 multicast')),
		tri<C>('drop_v6_unicast_in_l2_multicast', t('sewr.core.device-options.drop_v6_unicast', 'Drop IPv6 unicast in layer 2 multicast')),
		{
			option: 'igmpversion', label: t('sewr.core.device-options.igmp_version', 'IGMP version'), type: 'select',
			choices: [['', t('sewr.core.device-options.any_version', 'Any')], ['1', 'IGMPv1'], ['2', 'IGMPv2'], ['3', 'IGMPv3']],
		},
		{
			option: 'mldversion', label: t('sewr.core.device-options.mld_version', 'MLD version'), type: 'select',
			choices: [['', t('sewr.core.device-options.any_version', 'Any')], ['1', 'MLDv1'], ['2', 'MLDv2']],
		},
		count<C>('neighreachabletime', t('sewr.core.device-options.neighbour_reachable_ms', 'Neighbour reachable time (ms)'), '30000', aside('explain', t('sewr.core.device-options.explain.neighreachable_help', 'How long a neighbour counts as reachable after it was last heard from, for ARP and IPv6'))),
		count<C>('neighgcstaletime', t('sewr.core.device-options.neighbour_stale_s', 'Stale neighbour timeout (s)'), '60'),
		count<C>('neighlocktime', t('sewr.core.device-options.arp_lock_time', 'ARP entry lock time (1/100 s)'), '100', aside('explain', t('sewr.core.device-options.explain.locktime_help', 'An ARP entry stays at least this long before another answer replaces it'))),
	], [
		[{ id: 'ipv6', label: t('sewr.core.device-options.group_ipv6', 'IPv6 on the device') }, ['ipv6', 'mtu6', 'dadtransmits', 'ip6segmentrouting']],
		[{ id: 'traffic', label: t('sewr.core.device-options.group_traffic', 'Traffic and filtering') }, ['txqueuelen', 'promisc', 'multicast', 'rpfilter', 'acceptlocal', 'sendredirects', 'igmpversion', 'mldversion']],
		[{ id: 'neigh', label: t('sewr.core.device-options.group_neighbours', 'ARP and neighbours') }, [
			'arp_accept', 'drop_gratuitous_arp', 'drop_unsolicited_na', 'drop_v4_unicast_in_l2_multicast', 'drop_v6_unicast_in_l2_multicast', 'neighreachabletime', 'neighgcstaletime', 'neighlocktime',
		]],
	]);
}

// What a bridge's port takes (netifd sets it while the device is one)
export function portOptions<C>(): Field<C>[] {
	return withGroups([
		tri<C>('learning', t('sewr.core.device-options.mac_learning', 'Learn MAC addresses')),
		tri<C>('unicast_flood', t('sewr.core.device-options.unicast_flood', 'Flood unknown unicast'), aside('explain', t('sewr.core.device-options.explain.unicast_flood_help', 'Sends frames for addresses the bridge hasn\'t learned out of this port too'))),
		tri<C>('isolate', t('sewr.core.device-options.isolate', 'Isolated'), aside('explain', t('sewr.core.device-options.explain.isolate_help', 'An isolated port reaches only ports that aren\'t isolated'))),
		{
			option: 'multicast_router', label: t('sewr.core.device-options.multicast_router', 'Multicast router behind it'), type: 'select',
			choices: [['', t('sewr.core.device-options.kernel_default', 'As the kernel has it')], ['0', t('sewr.core.device-options.mrouter_never', 'Never')], ['1', t('sewr.core.device-options.mrouter_learn', 'Learn from queries')], ['2', t('sewr.core.device-options.mrouter_always', 'Always')]],
			help: aside('explain', t('sewr.core.device-options.explain.multicast_router_help', 'A port with a multicast router gets every multicast group')),
		},
		tri<C>('multicast_fast_leave', t('sewr.core.device-options.multicast_fast_leave', 'Multicast fast leave'), aside('explain', t('sewr.core.device-options.explain.fast_leave_help', 'Stops a group at once when a member leaves, without asking who\'s left'))),
	], [[{ id: 'port', label: t('sewr.core.device-options.group_port', 'As a bridge\'s port') }, ['learning', 'unicast_flood', 'isolate', 'multicast_router', 'multicast_fast_leave']]]);
}

// What an Ethernet port's link takes (ethtool's settings)
export function linkOptions<C>(): Field<C>[] {
	return withGroups([
		{
			option: 'speed', label: t('sewr.core.device-options.speed', 'Speed (Mbit/s)'), type: 'number', min: 1, max: U32, placeholder: t('sewr.core.common.placeholder_automatic', 'automatic'),
			suggestions: ['10', '100', '1000', '2500', '5000', '10000'].map((s): Choice => [s, s]),
			help: aside('explain', t('sewr.core.device-options.explain.speed_help', 'With autonegotiation, only this speed is offered; without, it\'s set')),
		},
		{
			option: 'duplex', label: t('sewr.core.device-options.duplex', 'Duplex'), type: 'select',
			choices: [['', t('sewr.core.common.automatic', 'Automatic')], ['1', t('sewr.core.device-options.full_duplex', 'Full')], ['0', t('sewr.core.device-options.half_duplex', 'Half')]],
		},
		tri<C>('autoneg', t('sewr.core.device-options.autonegotiation', 'Autonegotiation')),
		tri<C>('pause', t('sewr.core.device-options.pause', 'Offer pause frames')),
		tri<C>('asym_pause', t('sewr.core.device-options.asym_pause', 'Offer asymmetric pause')),
		tri<C>('rxpause', t('sewr.core.device-options.rxpause', 'Receive pause frames')),
		tri<C>('txpause', t('sewr.core.device-options.txpause', 'Send pause frames')),
		tri<C>('eee', t('sewr.core.device-options.eee', 'Energy-efficient Ethernet')),
		tri<C>('gro', t('sewr.core.device-options.gro', 'Generic receive offload')),
	], [[{ id: 'link', label: t('sewr.core.device-options.group_link', 'Link') }, ['speed', 'duplex', 'autoneg', 'pause', 'asym_pause', 'rxpause', 'txpause', 'eee', 'gro']]]);
}

// netifd's defaults for a bridge (bridge.c's bridge_apply_settings)
const QUERY_INTERVAL = 12500, QUERY_RESPONSE_INTERVAL = 1000;

// whether a bridge's multicast querier runs: as set, else with IGMP snooping
const querier = (v: FormValues) => (text(v.multicast_querier) ? text(v.multicast_querier) === '1' : text(v.igmp_snooping) === '1');

// A bridge's own (bridge.c): spanning tree, IGMP snooping and its querier,
// bringing it up without ports
export function bridgeOptions<C>(): Field<C>[] {
	const stp = { stp: '1' };
	const asked: Depends = [{ multicast_querier: '1' }, { multicast_querier: (v: UciValue) => !text(v), igmp_snooping: '1' }];
	return withGroups([
		{ option: 'bridge_empty', label: t('sewr.core.device-options.bridge_empty', 'Up without ports'), type: 'flag', default: '0', help: aside('explain', t('sewr.core.device-options.explain.bridge_empty_help', 'Brings the bridge up even while none of its ports is there')) },
		{ option: 'stp', label: t('sewr.core.device-options.stp', 'Spanning tree (STP)'), type: 'flag', default: '0', help: aside('explain', t('sewr.core.device-options.explain.stp_help', 'Finds and blocks loops between bridges and switches')) },
		count<C>('priority', t('sewr.core.device-options.bridge_priority', 'Bridge priority'), '32767', aside('explain', t('sewr.core.device-options.explain.bridge_priority_help', 'The lowest becomes the spanning tree\'s root')), { max: 65535, depends: stp }),
		{ option: 'hello_time', label: t('sewr.core.device-options.hello_time', 'Hello interval (s)'), type: 'number', min: 1, max: 10, placeholder: '1', depends: stp },
		{ option: 'forward_delay', label: t('sewr.core.device-options.forward_delay', 'Forward delay (s)'), type: 'number', min: 2, max: 30, placeholder: '8', depends: stp, help: aside('explain', t('sewr.core.device-options.explain.forward_delay_help', 'How long a port listens and learns before it forwards')) },
		{ option: 'max_age', label: t('sewr.core.device-options.max_age', 'Maximum age (s)'), type: 'number', min: 6, max: 40, placeholder: '10', depends: stp, help: aside('explain', t('sewr.core.device-options.explain.max_age_help', 'How long without hellos before the tree is worked out again')) },
		count<C>('ageing_time', t('sewr.core.device-options.ageing_time', 'MAC address ageing (s)'), '300', aside('explain', t('sewr.core.device-options.explain.ageing_help', 'How long a learned address stays in the bridge\'s table without traffic'))),
		{ option: 'igmp_snooping', label: t('sewr.core.device-options.igmp_snooping', 'IGMP snooping'), type: 'flag', default: '0', help: aside('explain', t('sewr.core.device-options.explain.igmp_snooping_help', 'Sends multicast only to the ports with members, not to all')) },
		count<C>('hash_max', t('sewr.core.device-options.hash_max', 'Snooping table size'), '512', undefined, { min: 1, depends: { igmp_snooping: '1' } }),
		{
			option: 'multicast_querier', label: t('sewr.core.device-options.multicast_querier', 'Multicast querier'), type: 'select',
			choices: [['', t('sewr.core.device-options.querier_auto', 'With IGMP snooping')], ['1', t('sewr.core.common.on', 'On')], ['0', t('sewr.core.common.off', 'Off')]],
			help: aside('explain', t('sewr.core.device-options.explain.querier_help', 'The bridge asks which groups have members, where no other router does')),
		},
		count<C>('robustness', t('sewr.core.device-options.robustness', 'Robustness'), '2', aside('explain', t('sewr.core.device-options.explain.robustness_help', 'Queries survive this many lost packets, less one')), { min: 1, depends: asked }),
		count<C>('query_interval', t('sewr.core.device-options.query_interval', 'Query interval (1/100 s)'), String(QUERY_INTERVAL), undefined, { min: 1, depends: asked }),
		count<C>('query_response_interval', t('sewr.core.device-options.query_response_interval', 'Query response time (1/100 s)'), String(QUERY_RESPONSE_INTERVAL), aside('explain', t('sewr.core.device-options.explain.query_response_help', 'How long members have to answer; less than the query interval')), { min: 1, depends: asked }),
		count<C>('last_member_interval', t('sewr.core.device-options.last_member_interval', 'Last member query time (1/100 s)'), '100', aside('explain', t('sewr.core.device-options.explain.last_member_help', 'How long after a member leaves before the group stops, if no other answers')), { min: 1, depends: asked }),
	], [
		[{ id: 'stp', label: t('sewr.core.device-options.group_stp', 'Spanning tree') }, ['stp', 'priority', 'hello_time', 'forward_delay', 'max_age']],
		[{ id: 'igmp', label: t('sewr.core.device-options.group_igmp', 'IGMP snooping and querier') }, ['igmp_snooping', 'hash_max', 'multicast_querier', 'robustness', 'query_interval', 'query_response_interval', 'last_member_interval']],
	]);
}

// A bridge's querier asks for answers sooner than it asks again (LuCI's
// check, with netifd's defaults for what's unset).
export function checkBridgeOptions(v: FormValues, moved: (o: string) => boolean): FormErrors {
	if (!querier(v) || !['query_interval', 'query_response_interval', 'multicast_querier', 'igmp_snooping'].some(moved)) return {};
	const n = (o: string, d: number) => (/^\d+$/.test(text(v[o])) ? Number(text(v[o])) : d);
	return n('query_response_interval', QUERY_RESPONSE_INTERVAL) >= n('query_interval', QUERY_INTERVAL)
		? { query_response_interval: t('sewr.core.device-options.response_below_interval', 'Less than the query interval ({interval})', { interval: n('query_interval', QUERY_INTERVAL) }) } : {};
}

// the link speeds of netifd's ethtool mode table (built from the kernel's
// ethtool.h): with autonegotiation it advertises only the modes of the speed
const LINK_SPEEDS = ['10', '100', '1000', '2500', '5000', '10000', '20000', '25000', '40000', '50000', '56000', '100000', '200000', '400000', '800000'];

// An IPv6 MTU above the device's MTU: the kernel refuses it; a speed
// netifd's mode table lacks, with autonegotiation (said, not blocking)
export function hintDeviceOptions(v: FormValues): FormErrors {
	const mtu = text(v.mtu), mtu6 = text(v.mtu6), speed = text(v.speed);
	const hints: FormErrors = {};
	if (/^\d+$/.test(mtu) && /^\d+$/.test(mtu6) && Number(mtu6) > Number(mtu))
		hints.mtu6 = t('sewr.core.device-options.mtu6_above_mtu', 'Above the device\'s MTU ({mtu}): the kernel won\'t take it', { mtu });
	if (speed && text(v.autoneg) !== '0' && !LINK_SPEEDS.includes(speed))
		hints.speed = t('sewr.core.device-options.speed_not_a_mode', '{speed} is no speed netifd knows a link mode for: with autonegotiation the port offers nothing, so set autonegotiation off', { speed });
	return hints;
}

// whether a port-settings row sets anything only a bridge's port takes
export const setsPortOptions = (v: FormValues) => PORT_OPTIONS.some(o => uciList(v[o]).length > 0);
