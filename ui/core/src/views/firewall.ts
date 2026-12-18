// The Firewall page beyond its form, the same in both clients: its tabs
// (sections of one form: one Save, the checks see every tab), which of
// them has what keeps Save from going ahead, and a zone's forwardings as
// the zones it may forward to and accept forwards from.

import { FIREWALL, type FirewallContext, firewallSettings, forwardsOf, setForwarding } from '../firewall.ts';
import type { FormState, RowView } from '../form-state.ts';
import { uciText as text } from '../client.ts';
import { perLocaleList, t } from '../i18n.ts';
import { aside, protect } from '../locale.ts';
import { focusSection } from '../form.ts';
import type { FocusSpec } from '../search.ts';

export const FIREWALL_TABS = perLocaleList(() => ([
	{ id: 'zones', label: t('sewr.core.firewall.zones', 'Zones'), sections: [FIREWALL.defaults, FIREWALL.zones] },
	{ id: 'forwards', label: t('sewr.core.firewall.port_forwards', 'Port forwards'), sections: [FIREWALL.forwards] },
	{ id: 'rules', label: t('sewr.core.firewall.traffic_rules', 'Traffic rules'), sections: [FIREWALL.rules] },
	{ id: 'nat', label: 'NAT', sections: [FIREWALL.nats] },
	{ id: 'ipsets', label: t('sewr.core.firewall.ip_sets', 'IP sets'), sections: [FIREWALL.ipsets] },
	{ id: 'custom', label: t('sewr.core.firewall.custom_rules', 'Custom rules'), sections: [FIREWALL.includes] },
] as const));

export type FirewallTab = typeof FIREWALL_TABS[number]['id'];

// the sections a tab holds: its own, and those no tab lists (the
// forwardings are the zones' tab's, the hidden SNAT redirects the NAT tab's)
export const firewallTabSections = (tab: FirewallTab): number[] => [
	...FIREWALL_TABS.find(tv => tv.id === tab)!.sections,
	...(tab === 'zones' ? [FIREWALL.forwardings] : []),
	...(tab === 'nat' ? [FIREWALL.snats] : []),
];

// the tab of a search result's place (none: not this page's form)
export const firewallTabOf = (f: FocusSpec): FirewallTab | undefined => {
	const i = focusSection(firewallSettings, f);
	return FIREWALL_TABS.find(tv => firewallTabSections(tv.id).includes(i))?.id;
};

export const FIREWALL_LEFT_TO_LUCI = () => aside('explain', t('sewr.core.views.firewall.explain.left_to_luci_ipset_rename', 'Left to LuCI: renaming an IP set.'));

// a zone row's name
const zoneOf = (r: RowView) => text(r.values.name);

// after a saved zone's summary: where it forwards to
export function zoneForwardsText(form: FormState<FirewallContext>, r: RowView): string | undefined {
	const to = r.name !== undefined && zoneOf(r) ? forwardsOf(form, zoneOf(r), 'dest') : [];
	return to.length ? t('sewr.core.views.firewall.forwards_to', 'forwards to {to}', { to: to.join(', ') }) : undefined;
}

// a zone's forwardings, one way: the other zones, those it's on for, and
// setting which (each one that changed from the forwardings as they are
// then, turned on or off), or turning one on or off
interface ForwardingGroup {
	dir: 'dest' | 'src';
	label: string;
	help: string;
	zones: string[];
	on: string[];
	set: (on: string[]) => void;
	turn: (zone: string, on: boolean) => void;
}

// A zone's forwardings, as the open zone shows them: the zones it may
// forward to and accept forwards from (none for a new zone: they name
// it, so it's saved first: note), and what's wrong with them (their own
// rows aren't shown)
export function zoneForwardings(form: FormState<FirewallContext>, r: RowView): { note?: string; groups: ForwardingGroup[]; errors: string[] } {
	if (r.name === undefined) return { note: protect('state', t('sewr.core.views.firewall.once_this_zone_is_saved', 'Once this zone is saved, choose here which zones it may forward to.')), groups: [], errors: [] };
	const zone = zoneOf(r);
	const others = form.state.sections[FIREWALL.zones].rows
		.filter(z => !z.removed && z.name !== undefined && zoneOf(z) && zoneOf(z) !== zone)
		.map(zoneOf);
	if (!others.length || !zone) return { groups: [], errors: [] };
	const group = (dir: 'dest' | 'src', label: string, help: string): ForwardingGroup => {
		const turn = (z: string, on: boolean) => (dir === 'dest' ? setForwarding(form, zone, z, on) : setForwarding(form, z, zone, on));
		return {
			dir, label, help, zones: others, on: forwardsOf(form, zone, dir),
			set: on => {
				const now = forwardsOf(form, zone, dir);
				for (const z of others) if (on.includes(z) !== now.includes(z)) turn(z, on.includes(z));
			},
			turn,
		};
	};
	return {
		groups: [
			group('dest', t('sewr.core.views.firewall.may_forward_to', 'May forward to'), aside('explain', t('sewr.core.views.firewall.explain.connections_from_may_go_on', 'Connections from {zone} may go on to these zones (e.g. lan to wan: the internet).', { zone }))),
			group('src', t('sewr.core.views.firewall.accepts_forwards_from', 'Accepts forwards from'), aside('explain', t('sewr.core.views.firewall.explain.connections_from_these_zones_may', 'Connections from these zones may go on to {zone}.', { zone }))),
		],
		errors: form.state.sections[FIREWALL.forwardings].rows
			.filter(f => !f.removed && (f.values.src === zone || f.values.dest === zone))
			.flatMap(f => Object.values(f.errors).map(e => `${f.values.src} → ${f.values.dest}: ${e}`)),
	};
}
