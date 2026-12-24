import {
	type AccountPrefsStore, type Changes, type Client, type ExtShared, type JobWatch, type Lease, type Notices, PAGES, type PageInfo, perLocaleList, type Risk, type StagedSnapshots, type Ubus,
} from '@sewr/core';
import type { ComponentType } from 'preact';
import Overview from './screens/overview.tsx';
import { retryable } from './pwa.ts';

export interface ScreenProps {
	ubus: Ubus;
	onExpired: (message?: string) => void; // the session is gone: sign in again (message: why)
	changes: Changes;   // the session's staged UCI changes (the pending-changes bar)
	writable: boolean;  // the session may change what the page shows (needs.write)
	// whether the session may open another page (read) or change what it
	// shows (write), e.g. to offer a link to it
	allowed: (path: string, how: 'read' | 'write') => boolean;
	// the screen has edits that aren't saved (the bar's Apply waits)
	onEditing: (editing: boolean) => void;
	// the screen has something under way that leaving it stops (a download):
	// what, in a sentence (undefined: nothing); leaving is asked first
	onUnderWay?: (what: string | undefined) => void;
	// staged changes may apply to other entries now (changed), or that
	// couldn't be checked (unchecked): the bar warns before applying
	// (undefined: a clean check, which clears "couldn't check")
	onRisk: (risk: Risk | undefined) => void;
	editingElsewhere: boolean; // another tab of the session edits settings
	lockKnown: boolean;        // whether this tab may edit is decided
	snapshots: StagedSnapshots; // what the session's staged changes were made against
	client: Client;             // how core speaks of this client (WEB_CLIENT)
	ext: ExtShared;             // the extensions, for the screens with slots (Interfaces, Wireless, the Overview)
	notices: Notices;           // the shell's notices (the settings page turns kinds off)
	prefs?: AccountPrefsStore;  // the login's preferences on the router, once their code has loaded
	pages?: PageInfo[];         // the pages the session may open, as the menu has them (the settings page groups them)
	// the session's package job (the shell's: Packages follows it, Output opens its output)
	job?: { watch: JobWatch; output: () => void };
}

// a page of core's catalog (PAGES: title, group, what the ACL must allow)
// with its screen, or a page another package added
export interface Page extends PageInfo {
	plugin?: boolean; // a page another package added (a definition's menu contribution in /usr/share/sewr/ext.d; extensions.ts)
	// the overview is the landing page, so it's in the main bundle; the
	// others load when first opened
	load: () => Promise<{ default: ComponentType<ScreenProps> }>;
}

// sewr's own definitions (built-ins.tsx: with the checker, a chunk of its
// own), loaded once, when such a page first opens (the sign-in asks their
// calls from core's BUILT_IN_ACCESS, without it)
const loadBuiltIns = retryable(() => import('./built-ins.tsx'));

// a built-in page served by its definition: the package pages' screen
const builtIn = (path: string): Page['load'] => async () => {
	const [b, s] = await Promise.all([loadBuiltIns(), import('./screens/plugin-page.tsx')]);
	return { default: b.builtInScreen(path, s.default) };
};

// each page's screen, by path
const screenImports: Record<string, Page['load']> = {
	'/': async () => ({ default: Overview }),
	'/graphs': () => import('./screens/graphs.tsx'),
	'/wireless': () => import('./screens/clients.tsx'),
	'/wireless/scan': () => import('./screens/scan.tsx'),
	'/log': builtIn('/log'),
	'/kernel-log': builtIn('/kernel-log'),
	'/processes': builtIn('/processes'),
	'/routing': () => import('./screens/routing.tsx'),
	'/connections': builtIn('/connections'),
	'/interfaces': () => import('./screens/interfaces.tsx'),
	'/wireless/settings': () => import('./screens/wireless.tsx'),
	'/routes': () => import('./screens/routes.tsx'),
	'/firewall': () => import('./screens/firewall.tsx'),
	'/dhcp': () => import('./screens/dhcp.tsx'),
	'/dns': () => import('./screens/dns.tsx'),
	'/diagnostics': () => import('./screens/diagnostics.tsx'),
	'/system': () => import('./screens/system.tsx'),
	'/admin': () => import('./screens/admin.tsx'),
	'/services': () => import('./screens/services.tsx'),
	'/cron': () => import('./screens/cron.tsx'),
	'/backup': () => import('./screens/backup.tsx'),
	'/firmware': () => import('./screens/firmware.tsx'),
	'/packages': () => import('./screens/packages.tsx'),
	'/history': () => import('./screens/history.tsx'),
	'/health': () => import('./screens/health.tsx'),
	'/settings': () => import('./screens/settings.tsx'),
};

// a screen's import is one per page, shared by what asks for it (a
// preload on hover or focus, then the navigation) and made again under
// another address if it failed (retryable)
const screens: Record<string, Page['load']> = Object.fromEntries(Object.entries(screenImports).map(([p, load]) => [p, p === '/' ? load : retryable(load)]));

export const pages: Page[] = perLocaleList(() => PAGES.map(p => ({ ...p, load: screens[p.path] })));

// the hash as a page's path and the query after it (#/dhcp?mac=…)
export function hashParts(hash = location.hash): { path: string; query: URLSearchParams } {
	const [path, query] = hash.replace(/^#/, '').split('?');
	return { path: path || '/', query: new URLSearchParams(query ?? '') };
}

// the DHCP page's static lease for a lease ("make static"), and back
export const staticLeaseLink = (l: Pick<Lease, 'mac' | 'ip' | 'hostname'>) =>
	`#/dhcp?${new URLSearchParams({ mac: l.mac, ip: l.ip, ...(l.hostname ? { name: l.hostname } : {}) })}`;

export function staticLeaseQuery(q: URLSearchParams): Pick<Lease, 'mac' | 'ip' | 'hostname'> | undefined {
	const mac = q.get('mac');
	return mac ? { mac, ip: q.get('ip') ?? '', hostname: q.get('name') ?? undefined } : undefined;
}

