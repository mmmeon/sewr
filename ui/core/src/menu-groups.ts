// How a login has the menu: which one a narrow window gets (the web's
// bar: BAR_MENUS), and what the pages are grouped by (both clients'):
// sewr's groups (pages.ts), what the pages are about, or groups of the
// user's own. Kept with the login's preferences (prefs.ts, `menu`), and by
// the web in the browser too (web/src/menu-choice.ts), for the first
// paint; chosen on the sewr settings page.

import { t } from './i18n.ts';
import { groupPages, groupTitle, type NavGroup, PAGE_GROUPS, type PageInfo } from './pages.ts';

// The menu in a bar's narrow window: sections in a bar at the bottom with
// Find beside them (every page in a grid, the search under it); the
// sections with More and Search; Find alone; or the Menu button at the top.
// The first is the default.
export const BAR_MENUS = ['both', 'sections', 'find', 'menu'] as const;
export type BarMenu = typeof BAR_MENUS[number];

// a group of the user's: its name as typed, its pages' paths in order,
// and the icon of the group it was made from
export interface OwnGroup {
	name: string;
	pages: string[];
	icon?: string;
}

export interface MenuChoice {
	bar?: BarMenu;                  // missing: the first
	groups?: 'thing' | OwnGroup[];  // missing: sewr's
}

export const OWN_GROUPS_MAX = 12;
export const GROUP_NAME_MAX = 32;
const PAGES_MAX = 200;
const PATH_MAX = 128;

export const ICONS = ['status', 'network', 'system', 'services', 'plugins', 'wifi', 'devices', 'health', 'router'] as const;

// the choice as kept, what of it is one (the record on the router is the
// clients' to check, and another version may have written it)
export function parseMenuChoice(x: unknown): MenuChoice {
	const o = x && typeof x === 'object' && !Array.isArray(x) ? x as Record<string, unknown> : {};
	const out: MenuChoice = {};
	if ((BAR_MENUS as readonly unknown[]).includes(o.bar)) out.bar = o.bar as BarMenu;
	if (o.groups === 'thing') out.groups = 'thing';
	else if (Array.isArray(o.groups)) {
		const seen = new Set<string>();
		out.groups = o.groups.slice(0, OWN_GROUPS_MAX).flatMap((g): OwnGroup[] => {
			const v = g as Partial<OwnGroup> | null;
			const name = typeof v?.name === 'string' ? v.name.trim().slice(0, GROUP_NAME_MAX) : '';
			if (!name || !Array.isArray(v?.pages)) return [];
			// (a page is in one group: the first that has it)
			const pages = v.pages.filter(p => typeof p === 'string' && p.startsWith('/') && p.length <= PATH_MAX && !seen.has(p) && seen.size < PAGES_MAX && !!seen.add(p));
			return [{ name, pages, ...((ICONS as readonly unknown[]).includes(v.icon) ? { icon: v.icon } : {}) }];
		});
	}
	return out;
}

// The pages by what they're about. One not named here (a package's) goes
// by the group it has (from).
const THINGS: { id: string; from: string[]; pages: string[] }[] = [
	{ id: 'network', from: ['Network', 'Services'], pages: ['/interfaces', '/firewall', '/dns', '/routes', '/routing', '/diagnostics'] },
	{ id: 'wifi', from: [], pages: ['/wireless/settings', '/wireless', '/wireless/scan'] },
	{ id: 'devices', from: [], pages: ['/dhcp', '/connections'] },
	{ id: 'health', from: ['Status'], pages: ['/', '/health', '/graphs', '/log', '/kernel-log', '/processes'] },
	{ id: 'router', from: ['System', 'Plugins'], pages: ['/system', '/admin', '/firmware', '/packages', '/backup', '/history', '/services', '/cron', '/settings'] },
];
function thingTitle(id: string): string {
	switch (id) {
		case 'network': return t('sewr.core.pages.group.network', 'Network');
		case 'wifi': return t('sewr.core.menu-groups.wifi', 'Wi-Fi');
		case 'devices': return t('sewr.core.menu-groups.devices', 'Devices');
		case 'health': return t('sewr.core.pages.title.health', 'Health');
		default: return t('sewr.core.page-tabs.router', 'Router');
	}
}

const sewrGroups = (pages: PageInfo[]): NavGroup[] =>
	PAGE_GROUPS.map(g => ({ group: g, label: groupTitle(g), icon: g.toLowerCase(), pages: groupPages(pages, g) }));

// The menu's groups with the pages in them (those given: the ones the
// session may open), none empty. In the user's own, a page they haven't
// placed (a package installed since) is in sewr's group for it, after theirs.
export function menuGroups(pages: PageInfo[], groups?: MenuChoice['groups']): NavGroup[] {
	const at = (paths: string[]) => paths.flatMap(path => pages.find(p => p.path === path) ?? []);
	let out: NavGroup[];
	if (groups === 'thing') {
		const named = new Set(THINGS.flatMap(g => g.pages));
		const rest = sewrGroups(pages.filter(p => !named.has(p.path)));
		out = THINGS.map(g => ({
			group: `thing-${g.id}`, label: thingTitle(g.id), icon: g.id,
			pages: [...at(g.pages), ...rest.filter(r => g.from.includes(r.group)).flatMap(r => r.pages)],
		}));
	} else if (groups) {
		const placed = new Set(groups.flatMap(g => g.pages));
		out = [
			...groups.map((g, i) => ({ group: `own-${i + 1}`, label: g.name, icon: g.icon ?? 'plugins', pages: at(g.pages) })),
			...sewrGroups(pages.filter(p => !placed.has(p.path))),
		];
	} else out = sewrGroups(pages);
	return out.filter(g => g.pages.length);
}

// The groups with a button of their own in the bar at the bottom: beside
// Find five at most, sewr's own Services and Plugins left to it (few
// pages, and only some routers'); beside More and Search three.
// (Self-contained: index.html's script has its source, shell-boot.ts.)
export function barSections<G extends { group: string }>(groups: G[], bar: string): G[] {
	if (bar === 'sections') return groups.slice(0, 3);
	return bar === 'both' ? groups.filter(g => g.group !== 'Services' && g.group !== 'Plugins').slice(0, 5) : [];
}
