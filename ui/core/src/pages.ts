// The built-in pages, for both clients: each one's place (path), title,
// group, what the session's ACL must allow to open it (read) and to change
// what it shows (write), and the rpcd ACL group that grants that. The web
// adds each page's screen (web/src/pages.ts), the terminal its view
// (tui/src/pages.ts); a page a client doesn't have yet is left out of its
// navigation. Plugin pages (plugin-page.ts) come after these, in the
// group their definition names (Plugins unless it names another), placed
// among its pages by their order.

import { type AccessCheck, allowed } from './client.ts';
import { uciNeeds } from './access.ts';
import { inEnglish, perLocaleList, t } from './i18n.ts';
import { protect } from './locale.ts';
import { formatList } from './intl.ts';
import {
	backupNeeds, connectionsNeeds, cronNeeds, diagNeeds, firmwareNeeds, graphsNeeds, healthNeeds, historyNeeds, kernelLogNeeds, packagesNeeds, processesNeeds,
	routingNeeds, scanNeeds, servicesNeeds,
} from './page-access.ts';

// Services: only plugin pages (daemons other packages add) go there
export const PAGE_GROUPS = ['Status', 'Network', 'System', 'Services', 'Plugins'] as const;
export type PageGroup = typeof PAGE_GROUPS[number];

// a group's name as shown (the group itself is an id)
export function groupTitle(g: PageGroup): string {
	switch (g) {
		case 'Status': return t('sewr.core.pages.group.status', 'Status');
		case 'Network': return t('sewr.core.pages.group.network', 'Network');
		case 'System': return t('sewr.core.pages.group.system', 'System');
		case 'Services': return t('sewr.core.pages.group.services', 'Services');
		default: return t('sewr.core.pages.group.plugins', 'Plugins');
	}
}

interface PageNeeds {
	read: AccessCheck[];
	anyRead?: AccessCheck[]; // besides read, at least one of these (a page two groups show parts of)
	write?: AccessCheck[];
}

export interface PageInfo {
	path: string;  // the web's #path; a ?query after it is the screen's
	title: string;
	english?: string; // its title's English, where it's worded otherwise (the title a package's page can't take)
	group: PageGroup;
	needs?: PageNeeds;
	acl?: string;  // the rpcd ACL group that grants it (sewr-settings by default; groups: 'a or b')
	intro?: string; // what the search finds it by besides its title
	order?: number; // its place among the group's pages (0–99; the built-in ones count as PAGE_ORDER)
}

export const PAGE_ORDER = 50;

const pages = (): PageInfo[] => [
	{ path: '/', title: t('sewr.core.pages.title.overview', 'Overview'), group: 'Status' },
	{ path: '/graphs', title: t('sewr.core.pages.title.graphs', 'Graphs'), group: 'Status', needs: graphsNeeds, acl: 'sewr-monitor' },
	{ path: '/wireless', title: t('sewr.core.pages.title.wireless_clients', 'Wireless clients'), group: 'Status' },
	{ path: '/wireless/scan', title: t('sewr.core.pages.title.channel_scan', 'Channel scan'), group: 'Status', needs: scanNeeds, acl: 'sewr-scan' },
	{ path: '/log', title: t('sewr.core.pages.title.system_log', 'System log'), group: 'Status' },
	{ path: '/kernel-log', title: t('sewr.core.pages.title.kernel_log', 'Kernel log'), group: 'Status', needs: kernelLogNeeds, acl: 'sewr-monitor' },
	{ path: '/processes', title: t('sewr.core.pages.title.processes', 'Processes'), group: 'Status', needs: processesNeeds, acl: 'private-sewr-watch-processes' },
	{ path: '/routing', title: t('sewr.core.pages.title.routing', 'Routing'), group: 'Status', needs: routingNeeds, acl: 'sewr-monitor' },
	{ path: '/connections', title: t('sewr.core.pages.title.connections', 'Connections'), group: 'Status', needs: connectionsNeeds, acl: 'private-sewr-watch-hosts' },
	{ path: '/health', title: t('sewr.core.pages.title.health', 'Health'), group: 'Status', needs: healthNeeds },
	{ path: '/interfaces', title: t('sewr.core.common.interfaces', 'Interfaces'), group: 'Network', needs: uciNeeds('network') },
	{ path: '/wireless/settings', title: t('sewr.core.pages.title.wireless', 'Wireless'), group: 'Network', needs: uciNeeds('wireless') },
	{ path: '/routes', title: t('sewr.core.pages.title.routes', 'Routes'), group: 'Network', needs: uciNeeds('network') },
	{ path: '/firewall', title: t('sewr.core.pages.title.firewall', 'Firewall'), group: 'Network', needs: uciNeeds('firewall') },
	{ path: '/dhcp', title: t('sewr.core.pages.title.dhcp', 'DHCP'), group: 'Network', needs: uciNeeds('dhcp') },
	{ path: '/dns', title: t('sewr.core.pages.title.dns', 'DNS'), group: 'Network', needs: uciNeeds('dhcp') },
	{ path: '/diagnostics', title: t('sewr.core.pages.title.diagnostics', 'Diagnostics'), group: 'Network', needs: diagNeeds, acl: 'sewr-diag' },
	{ path: '/system', title: t('sewr.core.pages.title.system', 'System'), group: 'System', needs: uciNeeds('system') },
	{ path: '/admin', title: t('sewr.core.pages.title.administration', 'Administration'), group: 'System', needs: uciNeeds('dropbear') },
	{ path: '/services', title: t('sewr.core.pages.title.startup', 'Startup'), group: 'System', needs: servicesNeeds, acl: 'sewr-services' },
	{ path: '/cron', title: t('sewr.core.pages.title.scheduled_tasks', 'Scheduled tasks'), group: 'System', needs: cronNeeds, acl: 'private-sewr-secret-cron' },
	{ path: '/backup', title: t('sewr.core.pages.title.backup', 'Backup'), group: 'System', needs: backupNeeds, acl: 'sewr-backup or private-sewr-secret-backup' },
	{ path: '/firmware', title: t('sewr.core.pages.title.firmware', 'Firmware'), group: 'System', needs: firmwareNeeds, acl: 'sewr-firmware' },
	{ path: '/packages', title: t('sewr.core.pages.title.packages', 'Packages'), group: 'System', needs: packagesNeeds, acl: 'sewr-packages' },
	{ path: '/history', title: t('sewr.core.pages.title.history', 'History'), group: 'System', needs: historyNeeds, acl: 'private-sewr-secret-history' },
	// this client's own choices, kept where it runs (no ACL: nothing of the router's); last of Plugins
	{ path: '/settings', title: t('sewr.core.pages.title.sewr_settings', 'sewr'), group: 'Plugins', order: 99, intro: t('sewr.core.pages.settings_intro', 'theme look colour scheme dark light appearance preferences notices configs watching changes') },
];

// the built-in pages in the UI's language, each with its English title where that differs
export const PAGES: PageInfo[] = perLocaleList(() => {
	const english = inEnglish(pages);
	return pages().map((p, i) => (english[i].title === p.title ? p : { ...p, english: english[i].title }));
});

export const pageAcl = (p: Pick<PageInfo, 'acl'>) => p.acl ?? 'sewr-settings';

// a page's title, as the catalog has it (the page's heading)
export const pageTitle = (path: string) => PAGES.find(p => p.path === path)?.title ?? path;

// a page's path as a value for a theme to select by (data-page): `/network/wifi`
// is `network-wifi`, the landing page `overview`. Lower case letters and
// digits joined by hyphens, whatever the path (a package's page names its
// own); undefined if nothing is left of it. At most 64 characters.
export function pageSlug(path: string): string | undefined {
	if (path === '/') return 'overview';
	return path.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64).replace(/-+$/, '') || undefined;
}

// Whether the window is narrow for a theme that lays out no sidebar
// (nothing to measure): about where the reference theme's no longer fits.
// (Self-contained: its source goes into index.html's script.)
export function narrowWindow(width: number, rem: number): boolean {
	return width < 53 * rem;
}

// Whether the sidebar and the page fit side by side (else the header is a
// bar): the grid's columns as the browser resolves them, the sidebar's and
// the page's with its least, "210.4px 640px", against the width they're in.
// Measured with the sidebar laid out, whatever the layout is now, so the
// answer doesn't depend on it: the same width and sidebar, the same answer
// (no flip-flop at the threshold). Anything but pixels fits.
export function navFits(columns: string, width: number): boolean {
	const tracks = columns.trim().split(/\s+/).map(t => /^\d*\.?\d+px$/.test(t) ? parseFloat(t) : NaN);
	// (Chromium gives a track to six significant digits, so 11849.984px is
	// 11850px: the room left for that grows with the width)
	return tracks.some(Number.isNaN) || tracks.reduce((sum, t) => sum + t, 0) <= width + Math.max(0.01, width * 2e-5);
}

// every check the pages need, for one session.access batch
export const pageChecks = (pages: Pick<PageInfo, 'needs'>[]) => pages.flatMap(p => [...p.needs?.read ?? [], ...p.needs?.anyRead ?? [], ...p.needs?.write ?? []]);

// whether the session may open a page (undefined until rpcd answered), and
// change what it shows
export function mayRead(access: Map<string, boolean> | undefined, p: Pick<PageInfo, 'needs'>): boolean | undefined {
	const all = allowed(access, p.needs?.read);
	const any = p.needs?.anyRead;
	if (!any?.length || all !== true) return all;
	if (!access) return undefined;
	return any.some(c => allowed(access, [c]) === true);
}
export const mayWrite = (access: Map<string, boolean> | undefined, p: Pick<PageInfo, 'needs'>) => allowed(access, p.needs?.write) === true;

// a group of the menu: one of sewr's (PAGE_GROUPS), or as the user has
// them grouped (menu-groups.ts)
export interface NavGroup {
	group: string; // its id
	label: string; // its name as shown
	icon?: string; // which of the web's icons it has
	pages: PageInfo[];
}

// a group's pages by their order, the list's order between equals
export const groupPages = <P extends PageInfo>(pages: P[], group: PageGroup): P[] =>
	pages.filter(p => p.group === group).sort((a, b) => (a.order ?? PAGE_ORDER) - (b.order ?? PAGE_ORDER));

const sewrGrouped = (shown: PageInfo[]): NavGroup[] =>
	PAGE_GROUPS.map(group => ({ group, label: groupTitle(group), pages: groupPages(shown, group) })).filter(g => g.pages.length);

// The pages a navigation lists, by group, each group's in the catalog's
// order (and their own: groupPages): those the session may open (none
// until rpcd answered), and the ones it may not, with the ACL groups that
// would grant them (hidden: each named once). grouped: how, if not as
// sewr has them (menu-groups.ts's menuGroups).
export function navigation(pages: PageInfo[], access: Map<string, boolean> | undefined, grouped: (shown: PageInfo[]) => NavGroup[] = sewrGrouped): {
	groups: NavGroup[]; hidden: PageInfo[]; hiddenAcls: string[];
} {
	const shown = pages.filter(p => mayRead(access, p) === true);
	const hidden = access ? pages.filter(p => mayRead(access, p) === false) : [];
	return {
		groups: grouped(shown),
		hidden,
		hiddenAcls: [...new Set(hidden.map(pageAcl))],
	};
}

// what's said for pages the navigation leaves out, with the ACL groups that grant them
export function hiddenPagesText(hidden: PageInfo[], acls: string[]): string | undefined {
	if (!hidden.length) return undefined;
	return protect('state', t('sewr.core.pages.not_shown_no_access', 'Not shown (no access): {pages}. ACL groups: {groups}.', { pages: formatList(hidden.map(p => p.title), 'unit'), groups: formatList(acls, 'unit') }));
}

// why a page the session can't open isn't shown (the web's page, opened by its address)
export const noPageAccessText = (p: Pick<PageInfo, 'acl'>) =>
	t('sewr.core.pages.not_shown_acl_group', 'Not shown (no access). ACL group: {group}.', { group: pageAcl(p) });
