// The names Interfaces' protocol slot (interfaces.proto, proto-slot.ts)
// shares with the page (interfaces.ts), in a module of their own so the
// checker doesn't load the page's code: the options every interface has
// whatever its protocol, and sewr's own protocols (rule 8 of
// docs/extensions.md), whose keys no package can take.

// the slot's options: a protocol's field for one is left out (but a
// device of its own, with `device: own`)
export const PROTO_SLOT_OPTIONS = [
	'proto', 'device', 'ip6prefix', 'peerdns', 'dns', 'defaultroute', 'metric', 'dns_metric', 'dns_search', 'ip4table', 'ip6table', 'sourcefilter', 'ip6assign',
	'ip6hint', 'ip6class', 'ip6ifaceid', 'ip6weight', 'delegate', 'force_link', 'auto', 'disabled',
];

// sewr's own (rule 8: netifd's and the default packages')
export const BUILT_IN_PROTOS = ['static', 'dhcp', 'dhcpv6', 'pppoe', 'none'];

// What every device takes, a bridge's port's, an Ethernet port's link's and
// a bridge's own (device-options.ts has their fields; the checks' table,
// uci-forms.ts, their names)
export const DEVICE_OPTIONS = [
	'txqueuelen', 'ipv6', 'mtu6', 'dadtransmits', 'ip6segmentrouting', 'promisc', 'multicast', 'rpfilter', 'acceptlocal', 'sendredirects', 'arp_accept', 'drop_gratuitous_arp',
	'drop_unsolicited_na', 'drop_v4_unicast_in_l2_multicast', 'drop_v6_unicast_in_l2_multicast', 'igmpversion', 'mldversion', 'neighreachabletime', 'neighgcstaletime', 'neighlocktime',
];
export const PORT_OPTIONS = ['learning', 'unicast_flood', 'isolate', 'multicast_router', 'multicast_fast_leave'];
export const LINK_OPTIONS = ['speed', 'duplex', 'autoneg', 'pause', 'asym_pause', 'rxpause', 'txpause', 'eee', 'gro'];
export const BRIDGE_OPTIONS = ['bridge_empty', 'stp', 'priority', 'hello_time', 'forward_delay', 'max_age', 'ageing_time', 'igmp_snooping', 'hash_max', 'multicast_querier',
	'robustness', 'query_interval', 'query_response_interval', 'last_member_interval'];

// the devices.type slot's (device-slot.ts): what every device has, which a
// type's field for one leaves out, and the types sewr has itself: bridges,
// with their own section, and VLANs, in the kernel of a default image
export const DEVICE_SLOT_OPTIONS = ['name', 'type', 'ifname', 'ports', 'macaddr', 'mtu', ...DEVICE_OPTIONS, ...PORT_OPTIONS];
export const BUILT_IN_DEVICES = ['bridge', '8021q', '8021ad'];

// a protocol with a child list: its rows' type is PROTO_INTERFACE
export const CHILD_PROTO = /^[a-z0-9]{1,16}$/;
