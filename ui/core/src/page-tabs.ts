import type { FormView } from './form-state.ts';
import type { FocusSpec } from './search.ts';
import { perLocaleList, t } from './i18n.ts';
import { protect } from './locale.ts';
// The built-in pages' tabs, as LuCI splits a page: the same in both
// clients (each leaves out those the session has nothing in). An id is
// the address's ?tab= (the web's) and the terminal's query.

// the web server's form's sections (admin.ts' webSettings), over three tabs
export const WEB = { server: 0, certs: 1, serves: 2, limits: 3 } as const;
export const ADMIN_TABS = perLocaleList(() => ([
	{ id: 'password', label: t('sewr.core.page-tabs.passwords', 'Passwords') },
	{ id: 'logins', label: t('sewr.core.page-tabs.logins', 'Logins') },
	{ id: 'ssh', label: 'SSH', configs: ['dropbear'] },
	{ id: 'web', label: t('sewr.core.page-tabs.web', 'Web'), configs: ['uhttpd'], sections: [WEB.server, WEB.certs] },
	{ id: 'content', label: t('sewr.core.page-tabs.web_content', 'Web content'), configs: ['uhttpd'], sections: [WEB.serves] },
	{ id: 'limits', label: t('sewr.core.page-tabs.web_limits', 'Web limits'), configs: ['uhttpd'], sections: [WEB.limits] },
] as const));
export type AdminTab = typeof ADMIN_TABS[number]['id'];
// the web server's sections a tab shows (none: not one of its tabs)
export const adminTabSections = (id: AdminTab): number[] => {
	const tv = ADMIN_TABS.find(x => x.id === id);
	return tv && 'sections' in tv ? [...tv.sections] : [];
};

export const PACKAGES_TABS = perLocaleList(() => ([
	{ id: 'upgrades', label: t('sewr.core.page-tabs.upgrades', 'Upgrades') },
	{ id: 'install', label: t('sewr.core.page-tabs.install', 'Install') },
	{ id: 'installed', label: t('sewr.core.page-tabs.installed', 'Installed') },
	{ id: 'feeds', label: t('sewr.core.page-tabs.feeds', 'Feeds') },
] as const));
export type PackagesTab = typeof PACKAGES_TABS[number]['id'];
// the upgrades' tab says how many
export const packagesTabLabel = (tv: typeof PACKAGES_TABS[number], upgrades: number) => (tv.id === 'upgrades' && upgrades ? `${tv.label} (${upgrades})` : tv.label);
export const NO_UPGRADES = () => t('sewr.core.page-tabs.no_upgrades', 'No upgrades available.');

export const SEWR_SETTINGS_TABS = perLocaleList(() => ([
	{ id: 'appearance', label: t('sewr.core.page-tabs.appearance', 'Appearance') },
	{ id: 'menu', label: t('sewr.core.page-tabs.menu', 'Menu') },
	{ id: 'notices', label: t('sewr.core.common.notices', 'Notices') },
	{ id: 'router', label: t('sewr.core.page-tabs.router', 'Router') },
	{ id: 'text', label: t('sewr.core.aside-settings.title', 'Extra text') },
	{ id: 'search', label: t('sewr.core.page-tabs.search', 'Search') },
] as const));
export type SewrSettingsTab = typeof SEWR_SETTINGS_TABS[number]['id'];

// a plugin page's tab's id in the address, for a tab without a translation
// key (plugin-page.ts tabIds): its place, from 1 (never its label, which a
// language changes)
export const pluginTabId = (i: number) => String(i + 1);

// A form's tabs (sections of one form: the Firewall's, DHCP's): whether
// these sections have something that keeps Save from going ahead, once
// it's said (Save says to look; the tab says where)
export const sectionsBlocked = (view: FormView, sections: number[]): boolean =>
	view.loaded && sections.flatMap(i => view.sections[i].rows).some(r => r.blocking && (Object.keys(r.errors).length > 0 || !!r.removeError));

// after a Save that didn't go ahead: the other tabs to look at (none: undefined)
export const errorsOnTabsText = (tabs: string[]): string | undefined => (tabs.length
	? protect('error', t('sewr.core.page-tabs.errors_to_fix_on', '{count, plural, one {Errors to fix on the {tabs} tab.} other {Errors to fix on the {tabs} tabs.}}', { count: tabs.length, tabs: tabs.join(', ') }))
	: undefined);

// a form's tab with something that keeps Save from going ahead
export const tabBlocked = <T extends string>(view: FormView, sectionsOf: (tab: T) => number[], tab: T): boolean => sectionsBlocked(view, sectionsOf(tab));

// after a Save that didn't go ahead: the other tabs to look at
export function errorsElsewhere<T extends string>(view: FormView, tabs: readonly { id: T; label: string }[], sectionsOf: (tab: T) => number[], tab: T): string | undefined {
	if (!view.saveError) return undefined;
	return errorsOnTabsText(tabs.filter(tv => tv.id !== tab && tabBlocked(view, sectionsOf, tv.id)).map(tv => tv.label));
}

// a page's tabs as the clients show them: the label, whether it has
// something to fix (warn) and which search results' places are in it
// (owns), from the tab list and the tab of a place
export const tabInfos = <T extends string>(tabs: readonly { id: T; label: string }[], tabOf: (f: FocusSpec) => T | undefined, warn?: (tab: T) => boolean) =>
	tabs.map(tv => ({ id: tv.id, label: tv.label, warn: warn?.(tv.id), owns: (f: FocusSpec) => tabOf(f) === tv.id }));
