// Changes to a login's own groups for the menu (menu-groups.ts), for the
// sewr settings page: apart, as the menu is in the web's first load and
// these aren't.

import { GROUP_NAME_MAX, OWN_GROUPS_MAX, type OwnGroup } from './menu-groups.ts';
import type { NavGroup } from './pages.ts';

// a grouping as groups of the user's own, to change from there
export const asOwnGroups = (groups: NavGroup[]): OwnGroup[] =>
	groups.slice(0, OWN_GROUPS_MAX).map(g => ({ name: g.label.slice(0, GROUP_NAME_MAX), pages: g.pages.map(p => p.path), ...(g.icon ? { icon: g.icon } : {}) }));

// a page put in a group, last there (undefined: in none, so where sewr has it)
export const placePage = (groups: OwnGroup[], path: string, to: number | undefined): OwnGroup[] =>
	groups.map((g, i) => {
		const pages = g.pages.filter(p => p !== path);
		return { ...g, pages: i === to ? [...pages, path] : pages };
	});

// a group one place up or down
export function moveGroup(groups: OwnGroup[], i: number, by: 1 | -1): OwnGroup[] {
	const out = [...groups];
	if (out[i] && out[i + by]) [out[i], out[i + by]] = [out[i + by], out[i]];
	return out;
}
