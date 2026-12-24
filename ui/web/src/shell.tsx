import {
	allowed, BAR_MENUS, menuGroups, protect, wording, HeldList, onLocale, type ApplyState, type BarPart, type Board, Changes, countChanges, EditLock, type FollowUp, isSessionGone, loadFollowUp, loadStartup,
	type LockManagerLike, type NetworkSite, preflightKey, pageSlug, leaveWarning, mayRead, mayWrite, ownApply, pageChecks, BUILT_IN_ACCESS, extLoadNotice, NOTICE_IDS as N, Notices, reachNotices, EXT_RETRY_MS, type ExtFiles, extGuardsNeeds, driftNeeds, healthMore, noticesNeeds, inFlight, isExtLoadFailure,
	type ExtShared, keptMenu, type KeptMenu, MENU_KEY, type MenuGroup, extListNeeds, type SearchAccess, searchFormChecks, type HealthMemory, extListStep, listExtrasHook, pageSlots, pruneSnapshots, Reachability, type Session, sessionEnd, sessionEndedText, WEB_CLIENT, type SnapshotData, snapshotKey, StagedRisk, StagedSnapshots, syncNeeds, Uci, Ubus, ubusAccess, errorText, pagePreloader, preloadsOn,
} from '@sewr/core';
import type { ComponentType } from 'preact';
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { applyNotesCode, BarText, ChangesBar, sampleHealth } from './changes.tsx';
import { escapeCancels, focusMain, useReturnFocus } from './focus.ts';
import { HeldPage } from './held-page.tsx';
import { PagePending } from './parts.tsx';
import { hashParts, type Page, pages, type ScreenProps } from './pages.ts';
import type { ExtPages } from './extensions.ts';
import type { Outside } from './outside.tsx';
type SearchModule = typeof import('./search.tsx');
import { onChunkError, reloadOnce, retryable, useNewVersion } from './pwa.ts';
import { useMenuChoice } from './menu-choice.ts';
import { useNavMode } from './nav-mode.ts';
import { openFind, TabBar } from './tab-bar.tsx';
import { localKeys, stored } from './storage.ts';
import { useSwitch } from './switches.ts';
import { NoticesSection } from './notices.tsx';
import type { AbsentProps } from './page-absent.tsx';
import { base, documentVisibility, Reachable, useController, useSecondsLeft, useStore } from './hooks.ts';
import { t } from '@sewr/core';

interface Props {
	ubus: Ubus;
	session: Session;
	onLogout: () => void;
	onExpired: (message?: string) => void;
}

// where the menu's marker starts once signed in: the Sign in button's
// place (login.tsx), so a theme's marker slides from there to the page's
// link (the reference theme's does, as luci-theme-minimal's)
export const markerFrom: { r?: DOMRect } = {};

const useListExtras = listExtrasHook(base);

const hashPath = () => hashParts().path;

// The page's path (the hash's). Another page asked for while the screen
// has unsaved edits (blocked) isn't opened: the address goes back to the
// page's, and asked (the hash asked for) says which until it's let go
// (go: open it) or given up (stay).
function useHashPath(blocked: boolean) {
	const [path, setPath] = useState(hashPath);
	const [asked, setAsked] = useState<string>();
	const latest = useRef({ path, blocked });
	latest.current = { path, blocked };
	useEffect(() => {
		const changed = (e: HashChangeEvent) => {
			const hash = location.hash;
			if (hashParts(hash).path !== latest.current.path && latest.current.blocked) {
				history.replaceState(null, '', new URL(e.oldURL).hash || '#/');
				return setAsked(hash);
			}
			setPath(hashPath());
		};
		addEventListener('hashchange', changed);
		// (a hash set between the first render and now)
		setPath(hashPath());
		return () => removeEventListener('hashchange', changed);
	}, []);
	// the edits saved or reset meanwhile: nothing to ask
	useEffect(() => {
		if (!blocked) setAsked(undefined);
	}, [blocked]);
	const go = () => {
		if (asked === undefined) return;
		history.replaceState(null, '', asked);
		setAsked(undefined);
		setPath(hashPath());
	};
	return { path, asked, go, stay: () => setAsked(undefined) };
}

// what the session may use: every page's checks, the staged changes', the extensions' list's and guards'
// and sewr's own definitions' calls (core's BUILT_IN_ACCESS, a static list
// a test keeps equal to builtInChecks: their chunk, with the checker, loads
// only when such a page opens, and never holds up the startup)
const startupChecks = [...pageChecks(pages), ...BUILT_IN_ACCESS, ...searchFormChecks, ...syncNeeds, ...extListNeeds, ...extGuardsNeeds, ...driftNeeds, ...healthMore, ...noticesNeeds];
// the definitions' text, for the run (startup.ts)
const extFiles: ExtFiles = new Map();
// the browser coming back online
const online = (fn: () => void) => {
	addEventListener('online', fn);
	return () => removeEventListener('online', fn);
};
const probeCall = ubusAccess('session', 'access');
const importAbsent = retryable(() => import('./page-absent.tsx'));
const importSessionJob = retryable(() => import('./session-job.tsx'));
// what's said of what this client doesn't know in a definition
const EXT_NEWER = () => t('sewr.web.shell.ext_newer', 'a newer sewr-web may know it');
// no pages from other packages (none listed, or the list couldn't be had)
const noPlugins = () => ({ pages: [], visible: new Set<string>(), notes: [] });
// what passed the health checks before this session's apply, by its
// token, while it waits: the session's other tabs leave that apply to the
// user; the tab that applied it (its own storage says so, also reloaded)
// checks it, reloaded confirming by itself only on a sample with
// everything passing. Gone once the apply ends, and at sign-out.
// the menu as listed, for index.html's frame (core's shell-boot.ts)
const menuStore = stored<KeptMenu>(MENU_KEY);
const healthKept = stored<{ token: string; before: string[] }>('sewr.health');
const healthMine = stored<string>('sewr.health.mine', () => sessionStorage);
const healthMemory: HealthMemory = {
	get: token => {
		const kept = healthKept.get();
		return kept?.token === token ? kept.before : undefined;
	},
	set: (token, before) => {
		healthKept.set({ token, before });
		healthMine.set(token);
	},
	delete: token => {
		if (healthKept.get()?.token === token) healthKept.set(undefined);
		if (healthMine.get() === token) healthMine.set(undefined);
	},
	mine: token => healthMine.get() === token,
};

// a key that would open the search does what it does where it's typed:
// in a dialog (an open one anywhere: the search's own too), and / in a
// field (Ctrl+K opens it from a field too)
function searchKeyBlocked(target: EventTarget | null, slash: boolean): boolean {
	const tv = target instanceof HTMLElement ? target : null;
	if (tv?.closest('dialog') || document.querySelector('dialog[open]')) return true;
	return slash && !!tv && (tv.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(tv.tagName));
}

export function Shell({ ubus, session, onLogout: logout, onExpired }: Props) {
	// (what a sign-out leaves of an apply's health checks: nothing)
	const onLogout = () => {
		healthKept.set(undefined);
		healthMine.set(undefined);
		logout();
	};
	// what needs the user's attention (notices.tsx shows them): raised and
	// cleared below; dismissals the account's on the router once read
	// (startAccountPrefs), in memory until then (and on a router that keeps
	// none): nothing kept in the browser
	const [notices] = useState(() => new Notices());
	useEffect(() => () => notices.stop(), [notices]);
	const [editing, setEditing] = useState(false); // the screen has unsaved edits
	const [underWay, setUnderWay] = useState<string>(); // what the screen has under way that leaving stops (a download), in a sentence
	const { path, asked, go, stay } = useHashPath(editing || !!underWay);
	// pages other packages added, once the router listed them (undefined
	// until then); notes: definitions refused and pages left out, with why
	const [plugins, setPlugins] = useState<Pick<ExtPages, 'pages' | 'visible' | 'notes'> & Partial<Pick<ExtPages, 'own'>>>();
	const pluginsKey = useRef<string | undefined>(undefined); // the shown ones' (ExtPages' key)
	const words = wording.version; // another language: what's worded made again
	const all = useMemo(() => (plugins ? [...pages, ...plugins.pages] : pages), [plugins, words]);
	const page = all.find(p => p.path === path);
	// the menu as the shell listed it last (core's shell-boot.ts: index.html's
	// frame showed it), until this session's pages are known
	const [kept] = useState(() => keptMenu(menuStore.get(), session.sid));
	// the page, or a package's as kept, before the packages' pages are known
	const shown = page ?? (plugins ? undefined : kept?.flatMap(g => g.pages).find(p => p.path === path));
	const [screens, setScreens] = useState<Record<string, ComponentType<ScreenProps>>>({});
	// a new list waits while a package's page has unsaved edits (core's HeldList)
	const [heldList] = useState(() => new HeldList<ExtPages>());
	const editsPackagePage = useRef(false);
	editsPackagePage.current = editing && path.startsWith('/p/');
	// the extensions' code didn't load: why, and what a /p/ address then says
	const [extFailed, setExtFailed] = useState<string>();
	// a load of the definitions that failed: said, and asked again after a
	// while (extRetry: failures in a row; extTry: asks made)
	const [extRetry, setExtRetry] = useState(0);
	const [extTry, setExtTry] = useState(0);
	// another language: the definitions checked again, worded in it
	useEffect(() => onLocale(() => setExtTry(n => n + 1)), []);
	useEffect(() => {
		if (!extRetry) return;
		// (a try is the startup's whole request: none for a tab no one sees, one on its return)
		let due = false;
		const ask = () => setExtTry(n => n + 1);
		const tv = setTimeout(() => {
			if (documentVisibility.visible()) ask();
			else due = true;
		}, EXT_RETRY_MS);
		const off = documentVisibility.subscribe(() => {
			if (due && documentVisibility.visible()) {
				due = false;
				ask();
			}
		});
		return () => {
			clearTimeout(tv);
			off();
		};
	}, [extRetry]);
	// pages whose code didn't load: a chunk that's gone (reloading, or
	// asking to), the router not answering (unreachable: asking, and tried
	// again once it answers), or another error
	const [failed, setFailed] = useState<Record<string, 'reloading' | 'ask' | 'unreachable' | string>>({});
	const newVersion = useNewVersion();
	const [access, setAccess] = useState<Map<string, boolean>>();
	// asked to sign out during this tab's apply or with unsaved edits
	const [leaving, setLeaving] = useState(false);
	// the search (search.tsx, loaded when first opened): a dialog, or
	// inline in the menu, as the theme's --search says; inline shows a
	// plain field until it's focused, which loads the search
	// a narrow window's menu (tab-bar.tsx), where the layout is a bar or
	// has no sidebar to lose; Find
	// is the menu narrowed by its search, whatever the theme says
	const layout = useRef<HTMLDivElement>(null);
	const nav = useNavMode(layout);
	const menuChoice = useMenuChoice();
	const barMenu = menuChoice.bar ?? BAR_MENUS[0];
	const bar = (nav === 'bar' || nav === 'narrow') && barMenu !== 'menu' ? barMenu : undefined;
	const finds = bar === 'both' || bar === 'find';
	const themeSearch = useSwitch('search');
	const searchMode = finds ? 'menu' : themeSearch;
	const [searchModule, setSearchModule] = useState<SearchModule>();
	const [searching, setSearching] = useState(false);
	const [inlineUsed, setInlineUsed] = useState(false);
	const [inlineTyped, setInlineTyped] = useState('');
	useEffect(() => {
		if (searchMode === 'dialog') setInlineUsed(false);
		else setSearching(false);
	}, [searchMode]);
	const loadSearch = () => {
		if (!searchModule) import('./search.tsx').then(setSearchModule, (e: unknown) => {
			setSearching(false);
			setInlineUsed(false);
			void onChunkError(e).then(how => how === 'other' && console.warn(`sewr: ${(e as Error)?.message ?? String(e)}`));
		});
	};
	const openSearch = () => {
		if (finds) return openFind(true, true);
		// inline, where the field shows (in a bar it's in the shut menu: the dialog then)
		const field = searchMode !== 'dialog' ? document.querySelector<HTMLInputElement>('.site-header .search input') : null;
		if (field && (field.checkVisibility?.() ?? field.offsetParent !== null)) return field.focus();
		setSearching(true);
		loadSearch();
	};
	// / or Ctrl+K (⌘K) opens it: not while a dialog is open (this one, or
	// another), and / not while typing in a field
	useEffect(() => {
		const key = (e: KeyboardEvent) => {
			const chord = (e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'k';
			const slash = e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey;
			if (!(chord || slash) || e.defaultPrevented || searchKeyBlocked(e.target, slash)) return;
			e.preventDefault();
			openSearch();
		};
		addEventListener('keydown', key);
		return () => removeEventListener('keydown', key);
	});
	// a search result's setting (?focus=config.section[.option]): moved to
	// once its page shows it; again when the same result is picked (the
	// hash doesn't change then: focusNow)
	const focusNow = useRef(() => {});
	const openResult = (hash: string) => {
		if (location.hash === hash) focusNow.current();
		else location.hash = hash;
	};
	useEffect(() => {
		let stop = () => {};
		let n = 0;
		const went = () => {
			stop();
			stop = () => {};
			const q = hashParts().query.get('focus');
			const at = ++n;
			if (q) void import('./go-focus.ts').then(m => {
				const f = m.parseFocus(q);
				if (at === n && f) stop = m.goToFocus(f);
			}, () => {});
		};
		focusNow.current = went;
		went();
		addEventListener('hashchange', went);
		return () => {
			stop();
			removeEventListener('hashchange', went);
		};
	}, []);
	const expired = useRef(onExpired);
	expired.current = onExpired;

	// staged changes live in the session: when it ends they're gone too
	// (unless an apply took them along)
	// (confirmed by itself once nothing that worked before applying has
	// stopped since: the bar's health checks, with what passed before kept
	// for the session's other tabs and a reload); the router's history of
	// applies has them as the web's
	const [changes] = useState(() => new Changes(new Uci(ubus), {
		onExpired: (applying, ended) => expire(undefined, applying, ended), health: ask => sampleHealth(ubus, ask), healthMemory, client: 'web',
	}));
	const staged = useStore(changes);
	const applying = ownApply(staged.apply);
	useEffect(() => {
		if (!applying && !editing) setLeaving(false);
	}, [applying, editing]);

	// closing the tab or reloading it (the new version's Reload too) during
	// this tab's apply (nobody confirms it then), with unsaved edits or with
	// something under way the screen said (a download): the browser asks first
	useEffect(() => {
		if (!applying && !editing && !underWay) return;
		const ask = (e: BeforeUnloadEvent) => {
			e.preventDefault();
			e.returnValue = true;
		};
		addEventListener('beforeunload', ask);
		return () => removeEventListener('beforeunload', ask);
	}, [applying, editing, underWay]);
	// what the staged changes were made against, shared by the session's
	// tabs; the warning lasts until they're applied or reverted
	// (other sessions' are pruned only once long unused: another tab may use them)
	const [snapshots] = useState(() => {
		pruneSnapshots(localKeys, snapshotKey(session.sid));
		return new StagedSnapshots(stored<SnapshotData>(snapshotKey(session.sid)));
	});
	const storage = useStore(snapshots);
	// in use: other tabs prune only snapshots unused for a day
	useEffect(() => {
		snapshots.start();
		return () => snapshots.stop();
	}, [snapshots]);
	// one tab of the session edits settings at a time; a tab in the
	// background doesn't take over by itself
	// (the channel only without Web Locks: EditLock uses one or the other,
	// and closes only the one it uses)
	const [lock] = useState(() => {
		const locks = 'locks' in navigator ? navigator.locks as unknown as LockManagerLike : undefined;
		return new EditLock(`sewr-edit:${session.sid}`, {
			locks,
			channel: !locks && typeof BroadcastChannel === 'function' ? new BroadcastChannel(`sewr-edit:${session.sid}`) : undefined,
			visibility: documentVisibility,
		});
	});
	const editLock = useStore(lock);
	useEffect(() => {
		const gone = () => lock.stop();
		// back from the back/forward cache: the lock was let go on pagehide
		const back = (e: PageTransitionEvent) => e.persisted && location.reload();
		lock.start();
		addEventListener('pagehide', gone);
		addEventListener('pageshow', back);
		return () => {
			removeEventListener('pagehide', gone);
			removeEventListener('pageshow', back);
			lock.stop();
		};
	}, [lock]);
	// staged changes may apply to other entries (changed), or that couldn't
	// be checked; before applying: still what the changes were saved
	// against? If not (or if that can't be checked), warn: applying anyway
	// is then a deliberate second step in the bar
	const stagedRisk = useController(() => new StagedRisk(changes, snapshots), [changes, snapshots]);
	const { risk } = useStore(stagedRisk);
	const report = stagedRisk.report;
	const checkApply = () => stagedRisk.check(new Uci(ubus));
	// network, DHCP, firewall or Wi-Fi changes staged: which interface this
	// page reaches the router through, and what those changes do to it, and
	// the checks before applying (the bar says so; all from the site)
	const [site, setSite] = useState<NetworkSite>();
	// (with the bar's notes' code: once it's loaded)
	const checked = preflightKey(staged.changes);
	const notes = useStore(applyNotesCode);
	useEffect(() => {
		if (!checked) return setSite(undefined);
		// (failed: the bar tries again, when the router answers again)
		if (!notes) return void (notes === undefined && applyNotesCode.want());
		let live = true;
		const host = location.hostname;
		notes.loadNetworkSite(ubus, host).then(s => live && setSite(s), () => live && setSite({ host }));
		return () => {
			live = false;
		};
	}, [ubus, checked, notes]);
	// signed out (or expired): no loop of it may go on; a pending apply is
	// left to rpcd's timer
	useEffect(() => () => changes.stop(), [changes]);
	// set while the router doesn't answer, until it has answered a call
	// that needs the session: a session that's gone then most likely went
	// with a restart
	const wasOffline = useRef(false);
	// signed out or expired: an answer that comes late (a load, a probe, a
	// screen's) ends nothing, least of all a session signed into since
	const mounted = useRef(true);
	useEffect(() => () => void (mounted.current = false), []);
	// a stable function for the screens (applying: an apply was under way;
	// ended: one had just ended so; the words: core's, as the terminal says them)
	const [expire] = useState(() => (message?: string, applying = false, ended?: ApplyState) => {
		if (!mounted.current) return;
		const { waiting, lost } = sessionEnd(changes.state, applying, ended);
		expired.current(message ?? sessionEndedText({ offline: wasOffline.current, lost: countChanges(lost) > 0, applying: waiting }));
	});

	const sessionGone = (e: unknown) => {
		if (isSessionGone(e)) expire();
	};
	// one call that needs the session: whether the router answers (and the session's still there)
	const probe = () => ubus.call('session', 'access', { ...probeCall });

	// the router's name and model (the header), with the first access check
	const [board, setBoard] = useState<Board>();

	// Router unreachable (a restart, a dead link): say so and probe until it
	// answers (core's Reachability: one request at a time, 3 s, then longer
	// while it doesn't answer, up to 15 s; the browser coming back online
	// probes at once). A restart ends every session, which the probe finds
	// out. Polls stop meanwhile (Reachable). What's said to screen readers:
	// once when it goes, and once it's back for 5 s, not on every flip.
	const reach = useController(() => new Reachability(f => ubus.watch(f),
		() => probe().then(() => true, e => (sessionGone(e), false)), { online }), [ubus]);
	const { reachable, probing } = useStore(reach);
	// said while it's probed (Try now, not while a probe is out), and for 5 s once it's back (core's)
	const [sayReach] = useState(() => reachNotices(notices, () => reach.probeNow()));
	// (navigator.onLine read as the state changes, not a dependency: the
	// browser going online probes at once, which changes it)
	useEffect(() => sayReach(reachable, probing, !navigator.onLine), [reachable, probing]);

	// What the session may use, for every page at once (with the board the
	// first time), then in one more request what that allows: the
	// extensions' list, the staged changes and an apply waiting on the router
	// (this session's after a reload or from another tab, or anyone's)
	// (core's startup.ts). Again after the router was unreachable (it may
	// have restarted with other ACLs): a run the router went away during is
	// dropped, so an older one's answers can't come after a newer one's.
	const hasBoard = useRef(false);
	useEffect(() => {
		if (!reachable) return;
		let live = true;
		// what's listed stands (none, if nothing was): a screen isn't left waiting
		const failed = (e: unknown) => {
			sessionGone(e);
			if (live) setPlugins(p => p ?? noPlugins());
		};
		loadStartup(ubus, startupChecks, !hasBoard.current).then(async s => {
			if (!live) return;
			wasOffline.current = false;
			if (s.board) {
				hasBoard.current = true;
				setBoard(s.board);
			}
			// the package pages' answers stay until loadPlugins has them again
			// (an open package form stays writable meanwhile)
			setAccess(prev => new Map([...prev ?? [], ...s.access]));
			const since = changes.syncMark();
			const f = await loadFollowUp(ubus, s.access, extFiles).catch(failed);
			if (!f || !live) return;
			// a list that failed (rpcd busy after a restart): what's loaded stays
			void loadPlugins(s.access, f, () => live);
			if (f.sync) void changes.sync(f.sync, since);
		}, failed);
		return () => {
			live = false;
		};
	}, [ubus, reachable, extTry]);

	// the pages other packages add (f: the startup's follow-up, the
	// extensions' list if allowed), with their guards and what of them the
	// session may use, added to the access answers (one more request); the
	// code that checks and shows them loads only if the router lists any
	// (live: false once a newer startup ran)
	const loadPlugins = async (a: Map<string, boolean>, f: FollowUp, live: () => boolean) => {
		const none = noPlugins();
		try {
			const step = extListStep(a, f);
			if (step === 'keep') {
				if (live()) setExtRetry(n => n + 1);
				return setPlugins(p => p ?? none);
			}
			if (step === 'none') {
				if (live()) setExtRetry(0);
				pluginsKey.current = undefined;
				heldList.drop();
				return setPlugins(none);
			}
			const mod = await import('./extensions.ts').catch(async (e: unknown) => {
				// the checker's chunk is gone (the web files changed)
				const how = await onChunkError(e);
				if (how === 'other') throw e;
				if (how === 'unreachable') probe().catch(sessionGone);
				if (live()) setExtFailed(how);
				return undefined;
			});
			if (!live()) return;
			if (!mod) return setPlugins(p => p ?? none);
			setExtFailed(undefined);
			const found = await mod.loadExtensions(ubus, f.ext, a, extFiles, pluginsKey.current, EXT_NEWER());
			// definitions loaded again (the router came back): the same as
			// before, the pages and their screens stay (with what's typed in
			// them, an action's result); others' screens are made anew, with
			// the new definitions and answers
			if (!live()) return;
			setExtRetry(0);
			if (found === 'keep') return heldList.drop();
			if (!heldList.offer(found, editsPackagePage.current)) adoptList(found, a);
		} catch (e) {
			sessionGone(e);
			if (isExtLoadFailure(e)) {
				console.warn(`sewr: extensions not loaded: ${String((e as Error).message).replace(/[^\x20-\x7e]/g, '?')}`);
				if (live()) setExtRetry(n => n + 1);
			}
			if (live()) setPlugins(p => p ?? none);
		}
	};

	const adoptList = (found: ExtPages, startup?: Map<string, boolean>) => {
		setAccess(prev => new Map([...prev ?? startup ?? [], ...found.access]));
		pluginsKey.current = found.key;
		setScreens(s => Object.fromEntries(Object.entries(s).filter(([path]) => !path.startsWith('/p/'))));
		setPlugins(found);
	};
	useEffect(() => {
		if (editsPackagePage.current) return;
		const found = heldList.release();
		if (found) adoptList(found);
	}, [editing, path]);

	useEffect(() => {
		if (!reachable) wasOffline.current = true;
	}, [reachable]);
	// a page whose code couldn't be loaded while the router was away: tried
	// again once it answers (a reload: pwa.ts's reloadOnce, so once in a
	// while at most); other pages that failed so try again when opened
	useEffect(() => {
		if (!reachable || !Object.values(failed).includes('unreachable')) return;
		const next = Object.fromEntries(Object.entries(failed).filter(([, v]) => v !== 'unreachable'));
		if (page && failed[page.path] === 'unreachable') next[page.path] = reloadOnce('the router answers again');
		setFailed(next);
	}, [reachable]);

	// a part of the extensions' code a screen wanted didn't load: as a
	// page's code that doesn't (the banner offers the Reload)
	const extCodeFailed = useCallback((e: unknown) => {
		void onChunkError(e).then(how => {
			if (how === 'other') console.warn(`sewr: ${(e as Error)?.message ?? String(e)}`);
			else if (how === 'unreachable') probe().catch(sessionGone);
			else setExtFailed(how);
		});
	}, []);

	// the extensions as the screens with slots take them (core's
	// views/ext-recheck.ts): none until the list is decided
	const ext = useMemo((): ExtShared => ({
		list: plugins === undefined ? undefined : 'ext' in plugins ? plugins as ExtPages : null,
		files: extFiles, access: access ?? new Map(), newer: EXT_NEWER(), failed: extCodeFailed,
	}), [plugins, access]);

	// what the terminal says in its page list; a page's own is said at its address
	const refused = (plugins?.notes ?? []).filter(n => !n.path);
	const canRead = (p: Page) => (p.plugin ? plugins?.visible.has(p.path) : mayRead(access, p));
	const canWrite = (p: Page) => mayWrite(access, p) && editLock.editing;
	// the menu's layout (the theme's --menu); a flyout's keys: ←/→ between
	// the groups' buttons, ↓ opens one and goes to its first page, Esc
	// (the popover's own) closes it
	const themeMenu = useSwitch('menu');
	const menuMode = finds ? 'list' : themeMenu;
	const flyoutKeys = (e: KeyboardEvent) => {
		const tv = e.target as HTMLElement;
		const buttons = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>(':scope > li > button')];
		const at = buttons.indexOf(tv.closest('li')?.querySelector<HTMLButtonElement>(':scope > button') as HTMLButtonElement);
		if (at < 0) return;
		if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
			const next = buttons[(at + (e.key === 'ArrowRight' ? 1 : buttons.length - 1)) % buttons.length];
			const open = document.querySelector<HTMLElement>('.menu-flyout:popover-open');
			open?.hidePopover();
			next.focus();
			if (open) next.popoverTargetElement && (next.popoverTargetElement as HTMLElement).showPopover();
		} else if (e.key === 'ArrowDown' && tv === buttons[at]) {
			const pop = buttons[at].popoverTargetElement as HTMLElement | null;
			if (!pop?.matches(':popover-open')) pop?.showPopover();
			pop?.querySelector<HTMLElement>('a')?.focus();
		} else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && tv.tagName === 'A') {
			const links = [...tv.closest('ul')!.querySelectorAll<HTMLElement>('a')];
			links[(links.indexOf(tv) + (e.key === 'ArrowDown' ? 1 : links.length - 1)) % links.length]?.focus();
		} else return;
		e.preventDefault();
	};
	// the menu: the pages the session can open, by group; the kept one
	// until the session's and the packages' pages are known (if there's
	// none, the session's as they come), then kept for the next load
	const openable = useMemo(() => all.filter(p => canRead(p) === true), [all, access, plugins, words]);
	const listed = useMemo((): MenuGroup[] => menuGroups(openable, menuChoice.groups)
		.map(g => ({ ...g, pages: g.pages.map(p => ({ path: p.path, title: p.title })) })), [openable, words, menuChoice]);
	const complete = !!access && !!plugins;
	const menuGroupsNow = complete || (access && !kept) ? listed : kept ?? listed;
	useEffect(() => {
		if (complete) menuStore.set({ sid: session.sid, groups: listed });
	}, [complete, listed]);
	// the menu's pages in its order, for the search in the menu (--search: menu)
	const menuOrder = useMemo(() => listed.flatMap(g => g.pages), [listed]);
	// the search's pages, each with the menu's group it's in
	const searchPages = useMemo(() => {
		const label = new Map(listed.flatMap(g => g.pages.map(p => [p.path, g.label] as const)));
		return all.map(p => ({ ...p, groupLabel: label.get(p.path) }));
	}, [all, listed]);
	// the search's one access check (core's buildIndex): a page as the
	// navigation has it (canRead), a form with needs of its own by them
	// (asked for with the pages': searchFormChecks)
	const searchMay = useCallback((x: SearchAccess) => {
		const p = all.find(y => y.path === x.path);
		return (x.kind === 'page' && p?.plugin ? plugins?.visible.has(x.path) : mayRead(access, x)) === true;
	}, [all, plugins, access]);
	const may = (path: string, how: 'read' | 'write') => {
		const p = all.find(x => x.path === path);
		return !!p && (how === 'write' ? canRead(p) === true && canWrite(p) : canRead(p) === true);
	};

	// A page's code, started when its link or search result is hovered or
	// focused (one listener for all of them, the dialog's too): the load
	// is the navigation's own (pages.ts shares it), so opening the page
	// finds it under way or done, and a failed one is the navigation's to
	// report. Pages the session can't open have no link; one it can't is
	// left alone anyway. Not for a touch's emulated hover: the tap's click
	// starts the same load at once.
	const preload = useMemo(pagePreloader, []);
	const preloadFor = (e: Event) => {
		if (!preloadsOn(e as PointerEvent)) return;
		const el = (e.target as Element).closest?.<HTMLElement>('nav a[href^="#/"], [role="option"][data-path]');
		const at = el?.dataset.path ?? el?.getAttribute('href')?.slice(1).split('?')[0];
		const p = at ? all.find(x => x.path === at) : undefined;
		if (at) preload(at, p && canRead(p) === true ? p.load : undefined);
	};

	useEffect(() => {
		if (!page || !canRead(page) || screens[page.path] || failed[page.path]) return;
		let live = true;
		page.load().then(m => setScreens(s => ({ ...s, [page.path]: m.default })), async (e: unknown) => {
			if (!live) return;
			const how = await onChunkError(e);
			// the router didn't answer: one call, so the shell knows it's
			// down, probes, and tries this page again once it answers
			if (how === 'unreachable') probe().catch(sessionGone);
			if (live) setFailed(f => ({ ...f, [page.path]: how === 'other' ? errorText(e) : how }));
		});
		return () => {
			live = false;
		};
	}, [page, access, failed]);

	const title = shown?.title ?? t('sewr.web.shell.not_found', 'Not found');
	useEffect(() => {
		document.title = [title, board?.hostname].filter(Boolean).join(' · ');
	}, [title, board]);
	// the marker over the current page's link, for a theme to draw: one
	// for the menu, placed on the link, so it slides from the last one
	// (a theme's transition, once it's been placed); again when the menu's
	// size changes (opened on a narrow screen, fonts) or its links do. The menu scrolls on
	// its own: the link in view. The links are in the groups' lists, so
	// their place is measured from the menu's top, not read from an
	// offsetParent, which depends on what a theme positions
	const menu = useRef<HTMLUListElement>(null);
	useEffect(() => {
		const ul = menu.current;
		if (!ul) return;
		const at = (y: number, h: number) => (ul.style.cssText = `--marker-y:${y}px;--marker-h:${h}px`);
		// a box's top in the menu's content, where the marker's top is measured from (the padding box's)
		const top = (r: DOMRect) => Math.round(r.top - ul.getBoundingClientRect().top - ul.clientTop + ul.scrollTop);
		// just signed in: from the Sign in button, once (if the menu shows now)
		let from = markerFrom.r;
		markerFrom.r = undefined;
		const place = () => {
			const a = ul.querySelector<HTMLElement>('[aria-current="page"]');
			if (from && a && ul.offsetHeight) {
				at(top(from), from.height);
				from = undefined;
				// placed there at once, then sliding to the link
				return requestAnimationFrame(() => {
					ul.dataset.placed = '';
					requestAnimationFrame(place);
				});
			}
			at(a ? top(a.getBoundingClientRect()) : 0, a?.offsetHeight ?? 0);
			requestAnimationFrame(() => (ul.dataset.placed = ''));
		};
		place();
		ul.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' });
		const resized = new ResizeObserver(place);
		resized.observe(ul);
		return () => resized.disconnect();
	}, [page, plugins, access]);

	// the header's height, for a theme whose bar stays at the top: what
	// sticks under it (the notices) starts there (--header-height; a
	// sidebar's is the window's, of no use)
	useEffect(() => {
		const el = layout.current?.querySelector<HTMLElement>('.site-header'), root = document.documentElement;
		if (!el || typeof ResizeObserver === 'undefined') return;
		const ro = new ResizeObserver(() => root.style.setProperty('--header-height', `${el.offsetHeight}px`));
		ro.observe(el);
		return () => {
			ro.disconnect();
			root.style.removeProperty('--header-height');
		};
	}, []);

	// the session's package job (session-job.ts, loaded once access is
	// known; a session without Packages has none): one watch, handed to
	// Packages, its notice here; Output opens a dialog (the chunk's
	// JobOutputHost). A new sign-in is a new shell. Its code not had: tried
	// again at the next page or focus; meanwhile Packages follows the job
	// itself.
	const [jobCode, setJobCode] = useState<typeof import('./session-job.tsx') | 'failed'>();
	const jobLoaded = jobCode && jobCode !== 'failed' ? jobCode : undefined;
	useEffect(() => {
		if (!access || jobLoaded) return;
		const load = () => void importSessionJob().then(setJobCode, (e: unknown) => {
			setJobCode('failed');
			void onChunkError(e);
		});
		if (jobCode !== 'failed') return load();
		addEventListener('focus', load);
		return () => removeEventListener('focus', load);
	}, [!!access, jobCode, jobCode === 'failed' && path]);
	const grant = jobLoaded?.jobGrant(access) ?? '';
	const shellJob = useMemo(() => (grant ? jobLoaded!.startSessionJob({ ubus, notices, expires: session.expires, mayStop: grant === 'stop', expired: () => expire() })
		: undefined), [grant]);
	useEffect(() => () => shellJob?.stop(), [shellJob]);
	useEffect(() => shellJob?.opened(path), [path, shellJob]);
	// the router's notices (the same chunk: sewr notices each minute while
	// the user's here, Health's count, the configs changed outside sewr),
	// asked again once an apply has ended
	// the login's preferences on the router (the same chunk): the notices'
	// dismissals the account's, the appearance's default, the settings page's
	const account = useMemo(() => (jobLoaded ? jobLoaded.startAccountPrefs({ ubus, notices }) : undefined), [!!jobLoaded]);
	useEffect(() => () => account?.stop(), [account]);
	// (and outside tools' pending rollbacks, in the bar: outside.tsx)
	const [outside, setOutside] = useState<Outside>();
	const routerNotices = useMemo(() => (jobLoaded && access ? jobLoaded.startRouterNotices({ ubus, notices, expires: session.expires, access, job: shellJob, prefs: account?.prefs, expired: () => expire(), changes, show: setOutside })
		: undefined), [!!jobLoaded, !!access, shellJob, account]);
	useEffect(() => () => routerNotices?.stop(), [routerNotices]);
	const applyInFlight = inFlight(staged.apply);
	const wasInFlight = useRef(applyInFlight);
	useEffect(() => {
		if (wasInFlight.current && !applyInFlight) routerNotices?.applied();
		wasInFlight.current = applyInFlight;
	}, [applyInFlight]);
	const jobWaits = !jobCode;

	// the shell's other notices: each raised while what it says holds
	const raiseIf = (id: string, on: boolean, title: string, label: string, run: () => void) =>
		on ? notices.raise({ id, tone: 'warn', title, actions: [{ label, run: 'run' }] }, run) : notices.clear(id);
	useEffect(() => extLoadNotice(notices, extRetry > 0, () => setExtTry(n => n + 1)), [extRetry > 0]);
	useEffect(() => raiseIf(N.version, newVersion, protect('warning', t('sewr.web.shell.a_new_version_of_this', 'A new version of this page is on the router.')), t('sewr.core.common.reload', 'Reload'), () => location.reload()), [newVersion]);
	useEffect(() => raiseIf(N.part, !!page && extFailed === 'ask', protect('warning', t('sewr.web.shell.part_of_this_page_couldn', 'Part of this page couldn\'t be loaded: sewr may have been updated on the router.')), t('sewr.core.common.reload', 'Reload'),
		() => location.reload()), [!!page && extFailed === 'ask']);
	const lockShown = editLock.known && !editLock.editing && !!page?.needs?.write && allowed(access, page.needs.write) === true;
	useEffect(() => raiseIf(N.editLock, lockShown, editLock.taken ? protect('warning', t('sewr.web.shell.settings_are_now_being_edited', 'Settings are now being edited in another tab.')) : protect('warning', t('sewr.web.shell.settings_are_being_edited_in', 'Settings are being edited in another tab.')), t('sewr.web.shell.edit_here', 'Edit here'),
		() => lock.takeOver()), [lockShown, editLock.taken]);

	// no such page, or one the session may not open (page-absent.tsx, loaded then)
	const absent = page ? canRead(page) === false : !(path.startsWith('/p/') && (!plugins || extFailed));
	// (its code not had: LoadFailed's Reload, and tried again at the next address)
	const [Absent, setAbsent] = useState<ComponentType<AbsentProps> | 'failed'>();
	useEffect(() => {
		if (absent && (!Absent || Absent === 'failed')) importAbsent().then(m => setAbsent(() => m.default), (e: unknown) => {
			setAbsent('failed');
			void onChunkError(e);
		});
	}, [absent, path]);

	const Screen = page && screens[page.path];
	const readable = page && canRead(page);
	const failure = page && failed[page.path];
	// the skip link: to the page's main content (not a #fragment, which is
	// the page's address here)
	const skip = (e: MouseEvent) => {
		e.preventDefault();
		focusMain();
	};
	const sessionLine = <>
		<span class="session-user">{session.username}</span>
		<button class="link" onClick={() => (applying || editing ? setLeaving(true) : onLogout())}>{t('sewr.web.shell.sign_out', 'Sign out')}</button>
	</>;
	return (
		<Reachable.Provider value={reach}>
			<div class="layout" ref={layout} onPointerOver={preloadFor} onFocusIn={preloadFor} data-page={shown && pageSlug(shown.path)} data-bar={bar}>
			{/* the header: the router's name, the menu's toggle, the pages by
			    group, then the session; a theme lays it out as a sidebar or a
			    bar (nav-mode.ts), as luci-theme-minimal's does; in the bar the
			    Menu toggle opens the pages and the session */}
			<header class="site-header">
				{/* in the header (a landmark): the page's address is its #, so
				    this isn't the usual in-page #id link */}
				<a class="skip" href="#/" onClick={skip}>{t('sewr.web.shell.skip_to_content', 'Skip to content')}</a>
				{/* the page's name, as the nav's marked link shows it: out of
				    sight in base, in the header (a landmark) so no part of
				    the page is outside one; a theme may show it there */}
				<h1 class="page-title">{title}</h1>
				<a class="brand" href="#/">{board?.hostname ?? location.hostname}</a>
				{/* made anew for each page: the menu closes once a page is chosen */}
				<label class="menu-toggle"><input class="sr-only" type="checkbox" key={path} />{t('sewr.web.shell.menu', 'Menu')}</label>
				{/* in a bar the toggle opens it, the session with it */}
				<nav aria-label={t('sewr.core.common.pages', 'Pages')} class="menu" tabIndex={finds ? -1 : undefined}>
					{searchMode === 'dialog'
						? <button type="button" class="link search-open" aria-haspopup="dialog" aria-keyshortcuts="/ Control+K" onClick={openSearch}>{t('sewr.core.common.search_action', 'Search')}</button>
						: inlineUsed && searchModule
						? searchMode === 'menu'
							? <searchModule.SearchMenu pages={searchPages} own={plugins?.own} may={searchMay} onOpen={openResult} onClose={() => {}} initial={inlineTyped} pageOrder={menuOrder} />
							: <searchModule.SearchInline pages={searchPages} own={plugins?.own} may={searchMay} onOpen={openResult} onClose={() => {}} initial={inlineTyped} />
						: <search class="search" data-place={searchMode === 'menu' ? 'menu' : undefined}>
							<label class="sr-only" for="search-field">{t('sewr.web.common.search_placeholder', 'Search pages and settings')}</label>
							<input id="search-field" type="text" role="combobox" aria-expanded={false} aria-autocomplete="list" autocomplete="off" spellcheck={false}
								placeholder={t('sewr.core.common.search_prompt', 'Search')} aria-keyshortcuts="/ Control+K" value={inlineTyped}
								onInput={e => setInlineTyped((e.target as HTMLInputElement).value)} onFocus={() => {
									setInlineUsed(true);
									loadSearch();
								}} />
						</search>}
					<ul ref={menu} onKeyDown={menuMode === 'flyout' ? flyoutKeys : undefined}>
						{/* pages the session can't open aren't offered; as the theme's
						    --menu says: grouped lists, each group a <details> (the
						    current page's open), or a row of group buttons each with
						    its pages in a popover */}
						{menuGroupsNow.map(({ group, label, pages: ps }) => {
							const here = ps.some(p => p.path === path);
							const pages = <ul>{ps.map(p => <li key={p.path}>
								<a href={`#${p.path}`} aria-current={p.path === path ? 'page' : undefined}
									onClick={menuMode === 'flyout' ? e => (e.currentTarget.closest('[popover]') as HTMLElement | null)?.hidePopover() : undefined}>{p.title}</a>
							</li>)}</ul>;
							const id = `menu-${group.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
							return <li class="menu-group" key={group} data-current={here ? '' : undefined}>
								{menuMode === 'groups' ? <details open={here || undefined}><summary class="group-label">{label}</summary>{pages}</details>
									: menuMode === 'flyout' ? <>
										<button type="button" class="group-label" popovertarget={id}>{label}</button>
										<div id={id} popover="auto" class="menu-flyout">{pages}</div>
									</>
									: <><span class="group-label">{label}</span>{pages}</>}
							</li>;
						})}
					</ul>
					<div class="session">
						{sessionLine}
					</div>
					{refused.length > 0 && <details class="ext-notes small">
						<summary>{protect('state', t('sewr.web.shell.packages_additions_arent_shown', '{count, plural, one {A package\'s addition isn\'t shown} other {{count} packages\' additions aren\'t shown}}', { count: refused.length }))}</summary>
						{refused.map(n => <p key={n.text}>{n.text}</p>)}
					</details>}
				</nav>
			</header>
			{shellJob && jobLoaded && <jobLoaded.JobOutputHost job={shellJob} />}
			{searching && searchModule && <searchModule.default pages={searchPages} own={plugins?.own} may={searchMay} onOpen={openResult} onClose={() => setSearching(false)} />}
			<div class="main">
			<LeaveWarning shown={leaving && (applying || editing)} signOut state={staged.apply} title={page?.title ?? ''} onLeave={onLogout} onCancel={() => setLeaving(false)} />
			<LeaveWarning shown={asked !== undefined} state={staged.apply} title={page?.title ?? ''} underWay={underWay} edits={editing} onLeave={go} onCancel={stay} />
			<NoticesSection notices={notices} />
			{/* the last page kept up until this one is ready (held-page.tsx) */}
			<HeldPage at={path}>
			{!page ? (path.startsWith('/p/') && !plugins ? <PagePending title={shown?.title} />
				: path.startsWith('/p/') && extFailed ? <LoadFailed how={extFailed} onRetry={() => location.reload()} />
				: Absent === 'failed' ? <LoadFailed how="ask" onRetry={() => location.reload()} /> : Absent ? <Absent notes={plugins?.notes} path={path} /> : null)
				: readable === false ? Absent === 'failed' ? <LoadFailed how="ask" onRetry={() => location.reload()} /> : Absent && <Absent page={page} />
				: failure ? <LoadFailed how={failure} onRetry={() => setFailed(({ [page.path]: _, ...f }) => f)} />
				: Screen && readable && !(jobWaits && page.path === '/packages') ? <>
					{page.path.startsWith('/p/') ? null : <PageExtras key={page.path} ubus={ubus} ext={ext} path={page.path} onExpired={expire} />}
					<Screen ubus={ubus} onExpired={expire} changes={changes} writable={canWrite(page)} allowed={may} onEditing={setEditing} onUnderWay={setUnderWay} onRisk={report} snapshots={snapshots}
						editingElsewhere={editLock.known && !editLock.editing} lockKnown={editLock.known} client={WEB_CLIENT} ext={ext} notices={notices} prefs={account?.prefs} pages={openable} job={shellJob?.props} />
				</>
				// (its code, or whether it may be opened, on the way: its frame)
				: <PagePending title={page.title} />}
			</HeldPage>
			<ChangesBar changes={changes} state={staged} editing={editing} risk={risk} beforeApply={checkApply}
				readOnly={!editLock.editing} unchecked={storage.unavailable} onCheck={checkApply} site={site} reachable={reachable} outside={outside} />
			</div>
			{bar && <TabBar bar={bar} groups={menuGroupsNow} path={path} session={sessionLine} onSearch={openSearch} onFind={loadSearch} />}
			</div>
		</Reachable.Provider>
	);
}

// What packages put above a built-in page (page.action); nothing, and
// nothing loaded, unless the list has something for it.
function PageExtras({ ubus, ext, path, onExpired }: { ubus: Ubus; ext: ExtShared; path: string; onExpired: () => void }) {
	const reachable = useContext(Reachable);
	const e = useListExtras({ ubus, ext, onExpired, host: location.hostname, visibility: documentVisibility, reachable, open: p => void (location.hash = `#${p}`) },
		pageSlots(path), undefined, () => import('./list-extras.tsx'));
	return e ? <div class="page page-extras"><e.mod.PageButtons x={e.x} /></div> : null;
}

// a page whose code didn't load
function LoadFailed({ how, onRetry }: { how: string; onRetry: () => void }) {
	return (
		<main class="page">
			<section class="card" role="alert">
				{how === 'reloading' ? <p>{t('sewr.web.shell.this_page_s_files_have', 'This page\'s files have changed on the router (sewr was updated). Reloading…')}</p>
					: how === 'ask' || how === 'unreachable' ? <>
						<p>{t('sewr.web.shell.part_of_this_page', 'Part of this page couldn\'t be loaded: its files have changed on the router (sewr was updated), or the router can\'t be reached. Reloading gets the current version.')}</p>
						<div class="actions"><button onClick={() => location.reload()}>{t('sewr.core.common.reload', 'Reload')}</button></div>
					</>
					: <>
						<p class="error" data-state="bad">{t('sewr.web.shell.this_page_couldn_t_be', 'This page couldn\'t be loaded: {how}', { how })}</p>
						<div class="actions"><button onClick={onRetry}>{t('sewr.web.shell.try_again', 'Try again')}</button></div>
					</>}
			</section>
		</main>
	);
}

// Signing out ends the session, so this page can't confirm the apply any
// more, and drops the screen's unsaved edits; leaving the page (another
// page asked for) drops them too, and stops what the screen has under
// way (underWay: what, in a sentence): say so, and let the user go anyway.
// Always rendered (shown: asked), so focus goes back to what asked when it
// closes (Stay, Escape).
function LeaveWarning({ shown, signOut = false, state, title, underWay, edits = true, onLeave, onCancel }: {
	shown: boolean; signOut?: boolean; state: ApplyState; title: string; underWay?: string; edits?: boolean; onLeave: () => void; onCancel: () => void;
}) {
	const apply = shown && signOut && ownApply(state);
	const label = signOut ? t('sewr.web.shell.sign_out', 'Sign out') : t('sewr.web.shell.leave_the_page', 'Leave the page');
	const left = useSecondsLeft(apply && state.phase === 'confirming' ? state.deadline : undefined);
	const stay = useRef<HTMLButtonElement>(null);
	useReturnFocus(shown, stay);
	if (!shown) return null;
	const going = !signOut && underWay;
	const parts: BarPart[] = apply ? leaveWarning(state, left, 'sign-out')
		: going ? [protect('confirm', t('sewr.web.shell.leave_under_way', '{edits, select, yes {Leave {title}? {what} Its unsaved edits are lost too.} other {Leave {title}? {what}}}', { edits: edits ? 'yes' : 'no', title, what: underWay }))]
		: [signOut ? protect('warning', t('sewr.web.shell.has_unsaved_edits_signing_out', '{title} has unsaved edits: signing out drops them.', { title })) : t('sewr.core.common.leave_unsaved', 'Leave {title}? Its unsaved edits are lost.', { title })];
	return (
		<div class="offline warning" role="alertdialog" aria-label={apply ? t('sewr.web.shell.during_an_apply', '{label} during an apply', { label }) : going ? t('sewr.web.shell.with_work_under_way', '{label} with something under way', { label }) : t('sewr.web.shell.with_unsaved_edits', '{label} with unsaved edits', { label })} onKeyDown={escapeCancels(onCancel)}>
			<p><BarText parts={parts} /></p>
			<div class="actions">
				<button ref={stay} class="secondary" onClick={onCancel}>{t('sewr.web.shell.stay', 'Stay')}</button>
				<button onClick={onLeave}>{signOut ? t('sewr.web.shell.sign_out_anyway', 'Sign out anyway') : t('sewr.core.common.leave', 'Leave')}</button>
			</div>
		</div>
	);
}
