// The DHCP page's tabs, the same in both clients: sections of one form
// (one Save; the checks see every tab), as the Firewall's. The leases
// have a tab of their own, the active ones above the static ones, and a
// search result, a "make static" link or an interface's server opens the
// tab it's in.

import { DHCP, dhcpSettings } from '../dhcp.ts';
import { perLocaleList, t } from '../i18n.ts';
import { focusSection } from '../form.ts';
import type { FocusSpec } from '../search.ts';

export const DHCP_TABS = perLocaleList(() => ([
	{ id: 'servers', label: t('sewr.core.views.dhcp.tab_servers', 'Servers'), sections: [DHCP.servers] },
	{ id: 'leases', label: t('sewr.core.views.dhcp.tab_leases', 'Leases'), sections: [DHCP.hosts] },
	{ id: 'dnsmasq', label: 'dnsmasq', sections: [DHCP.instances, DHCP.relays] },
	{ id: 'tags', label: t('sewr.core.views.dhcp.tab_tags_and_boot', 'Tags and boot'), sections: [DHCP.tags, DHCP.matches, DHCP.vendorclasses, DHCP.userclasses, DHCP.boots] },
	{ id: 'odhcpd', label: 'odhcpd', sections: [DHCP.odhcpd, DHCP.boot6] },
] as const));

export type DhcpTab = typeof DHCP_TABS[number]['id'];

export const dhcpTabSections = (tab: DhcpTab): number[] => [...DHCP_TABS.find(tv => tv.id === tab)!.sections];

// the tab a section is on
export const dhcpTabOfSection = (section: number): DhcpTab | undefined => DHCP_TABS.find(tv => (tv.sections as readonly number[]).includes(section))?.id;

// the tab of a search result's place (none: not this page's form)
export const dhcpTabOf = (f: FocusSpec): DhcpTab | undefined => dhcpTabOfSection(focusSection(dhcpSettings, f));
