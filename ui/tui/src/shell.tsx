// The terminal's frame: the router's name (after DEMO, in the demo), the
// pages by group (core's catalog: what the session may open is asked for
// every page at once, again after a new login and once the router answers
// again; pages it may not open are left out, and the page list says which
// and why; then the pages other packages added, as the router lists them,
// in a group of their own), the page, the pending-changes bar and the
// keys.
//
// Settings pages share the session's staged changes (core's Changes, the
// user confirming an apply), what they were saved against (StagedSnapshots,
// in memory) and the edit lock (core's EditLock without a backend: the
// terminal is its session's only client, so it edits).
//
// A session that ends doesn't end the shell: the page stays as it was,
// polls stop, and the password is asked for again; changes that were
// staged are staged once more where the router's settings are as they
// were (core's restage). While the router doesn't answer, it's probed,
// backing off (core's Reachability), and polls stop.
//
// What needs the user's attention (core's Notices: the router lost, what
// a new sign-in staged again, the extensions' load and notes, a go-to not
// here) is a row above the keys line, ! listing them in the page's place.

import {
	accountDismissals, AccountPrefsStore, memoryDismissals, allowed, AccessController, type ApplyState, Changes, type ChangesOptions, countChanges, EditLock, type FollowUp, hiddenPagesText, isSessionGone, loadBoard, loadNetworkSite,
	builtInAnswers, builtInPolled, loadExtListOnly, mayRead, mayWrite, memoryStore, type NavGroup, navigation, leaveWarning, type NetworkSite, ownApply, pageChecks, type PageInfo, PAGES, preflightKey,
	EXT_DENIED, EXT_MISSING, extLoadNotice, NOTICE_IDS, protect, reachNotices, EXT_RETRY_MS, HeldList, isExtLoadFailure, moreText, type ExtFiles, type ExtShared, driftNeeds, extGuardsNeeds, healthMore, type ExtList, extListNeeds, extListStep, nextExtList, partsText, pluginPageNeeds, Reachability,
	type NoticeAction, type NoticeDismissals, Notices, type Notice, RESTAGE_FAILED, restage, restagedText, sampleHealth, type SearchAccess, searchFormChecks, seedAccountPrefs, sewrVersionNote, withPackagePages,
	ExternalRollbacks, jobGrant, jobPage, SessionJob, sessionIdleMs, UserActivity, inFlight, noticesNeeds, RouterNotices, routerNoticesGrants, ROUTER_BACKOFF, secondsLeft, type Session, sessionEnd, sessionEndedText, SignIn, StagedRisk,
	StagedSnapshots, Store, syncNeeds, TERMINAL_CLIENT, Ubus, Uci, type UciChanges, UNCONFIRMED_ROLLS_BACK,
	menuGroups, onLocale, wording, clearCache,
} from '@sewr/core';
import { Box, useInput, useWindowSize } from 'ink';
import { frame } from './frame.ts';
import { Text, useGlyphs } from './ink-text.tsx';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useChangesBar } from './changes.tsx';
import { blocks, columnsOf, CursorList, type Line, wrapText } from './cursor.tsx';
import { Live, type UnderWay, UnderWays, useConfirmState, useController, useLatest, useLoad, useStore } from './hooks.ts';
import { currentKeymap, gotoKeysOf } from './keymap.ts';
import { afterKey, chord, hintParts, type KeyGate, keyHint, Keys, type Question, setGotoHandler, SHELL_KEYS, type ShellKeys, tidyKeys } from './keys.ts';
import { Login, loginLayout } from './login.tsx';
import { type PageTabs, TabsLine, type ViewProps } from './parts.tsx';
import { BUILT_IN_CHECKS, builtInPage as builtInPageOf, pages, views } from './pages.ts';
import { PageButtons } from './page-buttons.tsx';
import { legacyDismissals } from './dismissals.ts';
import { memoryAsides } from './asides.ts';
import { NoticeList, NoticeRow, noticeRowShown } from './notices.tsx';
import { useOutside } from './outside.ts';
import { JobOutputLines } from './job-output.tsx';
import { PluginPageView } from './plugin-page.tsx';
import { SearchMenu } from './search.tsx';
import { borderOf, G, SEP } from './glyphs.ts';
import { accountAsides, aside, type AsideKind, asideShown, sentences, t } from '@sewr/core';
import { HeldView } from './held.tsx';

interface Props {
	ubus: Ubus;
	origin: string;
	session: Session;
	intervalMs: number;
	onQuit: (now?: boolean) => void; // signs out and ends sewr (now: without waiting for the router)
	extRetryMs?: number; // how long before a failed load of the definitions is asked again
	// the health checks' timing after applying (core's health.ts)
	healthTiming?: Pick<ChangesOptions, 'healthGapMs' | 'healthSampleMs' | 'healthWindowMs'>;
	demo?: boolean; // the demo's router (core/src/demo): the header says so first
	dismissals?: NoticeDismissals; // where dismissed notices are kept when the router keeps none (memory: they last as long as sewr runs)
	asides?: { get(): AsideKind[] | undefined; set(v: AsideKind[]): void }; // the kinds of aside shown when the router keeps none (memoryAsides)
}

const checks = [...pageChecks(pages), ...BUILT_IN_CHECKS, ...searchFormChecks, ...syncNeeds, ...extListNeeds, ...extGuardsNeeds, ...driftNeeds, ...healthMore, ...noticesNeeds];
// the definitions' text, for the process (core's startup.ts)
const extFiles: ExtFiles = new Map();
// what's said of what this client doesn't know in a definition
const EXT_NEWER = () => t('sewr.tui.shell.ext_newer', 'a newer sewr terminal is needed for it');
// the lowest sewr this terminal works with, and the sewr it was built
// with (sewr-floor.ts, made constants by the build)
declare const __SEWR_FLOOR__: string;
declare const __SEWR_VERSION__: string;
// the page's rows the bar's list leaves at least
const PAGE_ROWS = 8;
// no job (a session without Packages): a store that stays empty
const noJob = new Store<{ job?: undefined; text: string }>({ text: '' });
// the notices' ids (core's Notices): the sources the shell has
const N = NOTICE_IDS;
const RESTAGING = () => protect('state', t('sewr.tui.shell.restaging', 'Signed in. Staging your unapplied changes again{ellipsis}', { ellipsis: G.ellipsis }));
const probeCall = { scope: 'ubus', object: 'session', function: 'access' };
// how long quitting waits for what's under way on the page to stop (an upload's part removed)
const STOP_MS = 3000;

// whether polls may run: the router answers and the session is signed in
class LiveGate extends Store<{ reachable: boolean }> {
	constructor() {
		super({ reachable: true });
	}

	set(reachable: boolean) {
		if (reachable !== this.state.reachable) this.setState({ reachable });
	}
}

// the session ended: why, what was staged then, whether an apply
// waited, and its id (a login that gets the same one back kept its
// changes and its apply)
interface Ended {
	message: string;
	lost: UciChanges;
	applying: boolean;
	sid: string;
}

export function Shell({ ubus, origin, session: first, intervalMs, onQuit, extRetryMs = EXT_RETRY_MS, healthTiming, demo = false, dismissals, asides }: Props) {
	const { columns, rows } = useWindowSize();
	const [session, setSession] = useState(first);
	const [ended, setEnded] = useState<Ended>();
	// what needs the user's attention (core's Notices): its row above the
	// keys line, its list (!) in the page's place
	// the login's preferences on the router (core's AccountPrefsStore): the
	// notices' kinds and dismissals the account's, as the web's; on a router
	// that keeps none, only for as long as sewr runs (nothing on disk)
	const [prefs] = useState(() => new AccountPrefsStore(ubus));
	const [notices] = useState(() => new Notices(accountDismissals(prefs, dismissals ?? memoryDismissals())));
	useEffect(() => prefs.subscribe(() => notices.recheck()), [prefs]);
	// the kinds of aside shown: the account's, as the web's (asides.ts)
	useEffect(() => accountAsides(prefs, asides ?? memoryAsides).stop, [prefs]);
	useEffect(() => () => notices.stop(), [notices]);
	const shownNotices = useStore(notices).notices;
	const [noticesOpen, setNoticesOpen] = useState(false);
	// the bar as last drawn (a notice opens its list)
	const barNow = useRef<{ showList: () => void }>(undefined);
	const [question, setQuestion] = useState<Question>();
	const [menu, setMenu] = useState(false);
	const [searching, setSearching] = useState(false); // the search (/), in the page list's place
	// the page's tabs (ViewProps' tabs), kept as long as they're the same
	const [pageTabs, setPageTabs] = useState<PageTabs>();
	const setTabs = (tv: PageTabs | undefined) => setPageTabs(x => (JSON.stringify(x) === JSON.stringify(tv) ? x : tv));
	const [buttons, setButtons] = useState(false); // a page's packages' buttons, opened
	const [hasButtons, setHasButtons] = useState(false);
	const [captured, setCaptured] = useState(0);
	const [editing, setEditing] = useState(false);
	// what the page has under way (an upload, a file written): asked about and stopped before quitting
	const [underWay] = useState(() => new Map<object, UnderWay>());
	const [path, setPath] = useState('/');
	const [query, setQuery] = useState<Record<string, string>>();
	// asks for access again: a new login, the router back
	const [round, setRound] = useState(0);
	const endedRef = useLatest(ended);
	// signing out: nothing goes on meanwhile (polls, the bar's loops), and
	// the session it ends isn't asked for again
	const [leaving, setLeaving] = useState(false);
	const leavingRef = useRef(false);

	// staged changes live in the session; this client confirms its applies
	// by the user's word, and says beside the question whether what worked
	// before applying still does (core's health.ts); the router's history
	// of applies has them as the terminal's
	const [changes] = useState(() => new Changes(new Uci(ubus), {
		onExpired: (applying, ended) => expire(undefined, applying, ended), confirmBy: 'user', health: ask => sampleHealth(ubus, ask),
		...healthTiming, client: 'terminal',
	}));
	const staged = useStore(changes);
	// what was staged again, while its notice offers the bar's list (the title it has)
	const restagedListed = useRef<string>(undefined);
	useEffect(() => {
		const title = restagedListed.current;
		if (staged.count || !title) return;
		// nothing left to list: said as it was, without Changes (a dismissal stands)
		restagedListed.current = undefined;
		notices.raise({ id: N.restage, tone: 'warn', title, lasts: 'until-dismissed' });
	}, [staged.count]);
	useEffect(() => () => changes.stop(), [changes]);
	const [snapshots] = useState(() => new StagedSnapshots(memoryStore()));
	const storage = useStore(snapshots);
	const stagedRisk = useController(() => new StagedRisk(changes, snapshots), [changes, snapshots]);
	const { risk } = useStore(stagedRisk);
	const lock = useController(() => new EditLock('sewr-edit', {}), []);
	const editLock = useStore(lock);

	// the router didn't answer, until rpcd has answered the session's
	// access since: a session gone then most likely went with a restart
	const offline = useRef(false);
	// a stable function for the pages: the session ended (message: why)
	// (applying: an apply was under way; ended: one had just ended so)
	const [expire] = useState(() => (message?: string, applying = false, ended?: ApplyState) => {
		if (endedRef.current || leavingRef.current) return;
		// the pages' data kept for revisits goes with the session (core's page-cache.ts)
		clearCache();
		// what's staged again once signed in (core's sessionEnd)
		const { waiting, lost } = sessionEnd(changes.state, applying, ended);
		setQuestion(undefined);
		setMenu(false);
		setSearching(false);
		setNoticesOpen(false);
		setEnded({
			message: message ?? sessionEndedText({ lost: countChanges(lost) > 0, restages: true, offline: offline.current, applying: waiting }),
			lost,
			applying: waiting,
			sid: ubus.sid,
		});
	});

	// signed in again: what was staged, staged once more (a login that got
	// the same session back, during an apply, still has it)
	const [restaging, setRestaging] = useState(false);
	// signed in again with another session while the old one's apply
	// waited: that the router rolls it back is said once the first pending
	// shows it still waiting; with none waiting, a reboot or an rpcd restart
	// ended it and kept its changes (the router's notice of it says so)
	const rollsBack = useRef(false);
	const signedIn = async (s: Session) => {
		const was = ended;
		clearCache();
		// the old session's loops (an apply it followed) stop: they'd go on with the new one
		changes.reset();
		// (the last sign-in's notice isn't raised again as the count drops)
		restagedListed.current = undefined;
		// what's said of the last sign-in's changes goes with a new one
		notices.clear(N.restage);
		// an earlier sign-in's flag never outlives it
		rollsBack.current = false;
		// (staged again: Changes opens the bar's list, as L does)
		const said = (title: string | undefined, listed = false) => {
			restagedListed.current = title && listed ? title : undefined;
			if (title) notices.raise({
				id: N.restage, tone: 'warn', title, lasts: 'until-dismissed', ...(listed ? { actions: [{ label: t('sewr.tui.shell.changes', 'Changes'), run: 'list' }] } : {}),
			}, () => {
				setNoticesOpen(false);
				barNow.current?.showList();
			});
		};
		if (was && s.sid !== was.sid && countChanges(was.lost)) {
			setRestaging(true);
			try {
				const done = await restage(new Uci(ubus), was.lost, snapshots);
				said(restagedText(done), done.restored.length > 0);
			} catch {
				said(RESTAGE_FAILED());
			}
			setRestaging(false);
		} else {
			said(undefined);
			// the old session's apply, if the first pending shows it still waiting
			rollsBack.current = !!was?.applying && s.sid !== was.sid;
		}
		setSession(s);
		setEnded(undefined);
		setRound(r => r + 1);
	};

	// the sign-in's, a new one each time the session ends: the frame counts its error's rows
	const signIn = useController(() => new SignIn(ubus), [ubus, ended]);
	const signInError = useStore(signIn).error;

	const board = useLoad(() => loadBoard(ubus), String, expire, !ended, [ubus, round]).data;

	// the router unreachable: probed, backing off, until it answers
	const reach = useController(() => new Reachability(f => ubus.watch(f),
		() => ubus.call('session', 'access', { ...probeCall }).then(() => true, () => false)), [ubus]);
	const { reachable, probing } = useStore(reach);
	const wasDown = useRef(false);
	useEffect(() => {
		if (!reachable) wasDown.current = offline.current = true;
		else if (wasDown.current) {
			// it may have restarted with other ACLs
			wasDown.current = false;
			setRound(r => r + 1);
		}
	}, [reachable]);
	// said while it's probed, with a probe now offered; for 5 s once back (core's)
	const [sayReach] = useState(() => reachNotices(notices, () => reach.probeNow(), G.ellipsis));
	useEffect(() => sayReach(reachable, probing), [reachable, probing]);
	const [live] = useState(() => new LiveGate());
	useEffect(() => live.set(reachable && !ended && !leaving), [reachable, ended, leaving]);

	// what the session may open and change, for every page at once
	const access = useController(() => new AccessController(ubus, checks, { expired: () => expire(), retry: ROUTER_BACKOFF }), [ubus, round]);
	// asked again, the last answers stand until the new ones come (else the
	// page would go, with its unsaved edits, until rpcd answered)
	const fresh = useStore(access).answers;
	const last = useRef<Map<string, boolean>>(undefined);
	if (fresh) last.current = fresh;
	const pageAnswers = fresh ?? last.current;

	// the pages other packages added, once the router listed them (asked
	// with each new set of answers: core's extListStep; a list that
	// failed, or the session's end meanwhile, leaves what was listed; not
	// allowed any more, they go): with their guards and what the session
	// may call of each, which join the answers (a package form's
	// writability). What the page list says of the router's sewr: no
	// sewr-ext (an older sewr), not allowed, or a version this terminal
	// isn't for.
	// (null: none, as nothing's listed or the session may not list them)
	const [plugins, setPlugins] = useState<ExtList | null>();
	// a new list waits while a package's page has unsaved edits (core's HeldList)
	const [heldList] = useState(() => new HeldList<ExtList>());
	const editsPackagePage = useRef(false);
	const pluginsKey = useLatest(plugins?.key);
	// what's said of the router's sewr: versions that differ a warning
	// until dismissed for that pair; no extensions, or not allowed, info
	// (counted, in the list). Raised again as it was, a dismissal stands.
	const extNote = (title: string | undefined, version?: string) => {
		if (!title) return notices.clear(N.extNote);
		const actions = [{ label: t('sewr.core.pages.title.packages', 'Packages'), go: { path: '/packages' } }];
		notices.raise(version !== undefined
			? { id: N.extNote, tone: 'warn', title, lasts: 'until-dismissed', dismissKey: `sewr-version:${version}/${__SEWR_VERSION__}`, actions }
			: { id: N.extNote, tone: 'info', title, actions });
	};
	// a load of them that failed: said, and asked again after a while (or now)
	const [extRetry, setExtRetry] = useState(0);
	const [extTry, setExtTry] = useState(0);
	// another language: the definitions checked again, worded in it
	useEffect(() => onLocale(() => setExtTry(n => n + 1)), []);
	useEffect(() => {
		extLoadNotice(notices, extRetry > 0, () => setExtTry(n => n + 1));
	}, [extRetry > 0]);
	useEffect(() => {
		if (!extRetry) return;
		const tv = setTimeout(() => setExtTry(n => n + 1), extRetryMs);
		return () => clearTimeout(tv);
	}, [extRetry]);
	useEffect(() => {
		if (!fresh) return;
		let on = true;
		const may = allowed(fresh, extListNeeds) === true;
		const listed = may ? loadExtListOnly(ubus, extFiles) : Promise.resolve<Pick<FollowUp, 'ext' | 'extFailed' | 'extDenied'>>({});
		listed.then(async f => {
			if (!on) return;
			if (!f.extFailed) {
				const version = typeof f.ext?.version === 'string' ? f.ext.version : undefined;
				if (!may || f.extDenied) extNote(EXT_DENIED());
				else if (!f.ext) extNote(EXT_MISSING());
				else extNote(sewrVersionNote(version, __SEWR_FLOOR__, __SEWR_VERSION__), version ?? '');
			}
			const step = extListStep(fresh, f);
			if (step === 'none') {
				setExtRetry(0);
				heldList.drop();
				return setPlugins(null);
			}
			// failed: what was listed stands (none, if nothing was)
			if (step === 'keep') {
				setExtRetry(n => n + 1);
				return setPlugins(p => p ?? null);
			}
			// the same as before: the pages (and what's typed in them) stay
			const next = await nextExtList(ubus, f.ext, fresh, { reserved: PAGES.map(p => p.english ?? p.title), newer: EXT_NEWER(), files: extFiles }, pluginsKey.current);
			if (!on) return;
			setExtRetry(0);
			if (next === 'keep') {
				heldList.drop();
				return setPlugins(p => p ?? null);
			}
			if (!heldList.offer(next, editsPackagePage.current)) setPlugins(next);
		}).catch((e: unknown) => {
			if (!on) return;
			if (isSessionGone(e)) return expire();
			if (isExtLoadFailure(e)) setExtRetry(n => n + 1);
			// what was listed stands (none, if nothing was), as on the web:
			// a screen waiting for the list isn't left waiting
			setPlugins(p => p ?? null);
		});
		return () => {
			on = false;
		};
	}, [fresh, extTry]);
	const [answers, pluginPages] = useMemo(() => [
		plugins && pageAnswers ? new Map([...pageAnswers, ...plugins.access]) : pageAnswers,
		(plugins?.pages ?? []).filter(p => plugins!.visible.has(p.path)).map((p): PageInfo => ({
			path: p.path, title: p.title, group: p.group, ...(p.order !== undefined ? { order: p.order } : {}), needs: pluginPageNeeds(p),
		})),
	] as const, [pageAnswers, plugins, wording.version]);
	const allPages = useMemo(() => (pluginPages.length ? [...pages, ...pluginPages] : pages), [pluginPages, wording.version]);
	// the extensions as the pages with slots take them (core's views/ext-recheck.ts)
	const ext = useMemo((): ExtShared => ({ list: plugins, files: extFiles, access: fresh ?? last.current ?? new Map(), newer: EXT_NEWER() }), [plugins, pageAnswers]);

	// the user's there (keys within the session's idle time): polls run
	// only then (core's UserActivity; a terminal says nothing of its focus)
	const activity = useMemo(() => new UserActivity(sessionIdleMs(session.expires)), [session]);
	useInput(() => activity.input());
	// the session's package job, for a session with Packages: one watch,
	// handed to Packages; a new one after a new sign-in (core's SessionJob)
	// output: its output, in the notices' list (from: where Esc goes back to)
	const [jobOutput, setJobOutput] = useState<'list' | 'page'>();
	const grant = jobGrant(pageAnswers);
	const mayJobs = grant !== '', mayStop = grant === 'stop';
	const sessionJob = useMemo(() => (mayJobs && !ended ? new SessionJob(ubus, notices, activity, {
		mayStop, expired: () => expire(), output: () => {
			setJobOutput('list');
			setNoticesOpen(true);
		},
	}) : undefined), [activity, mayJobs, mayStop, !ended]);
	useEffect(() => {
		sessionJob?.start();
		return () => sessionJob?.stop();
	}, [sessionJob]);
	useEffect(() => {
		if (!noticesOpen) setJobOutput(undefined);
	}, [noticesOpen]);
	// the router's notices (core's RouterNotices): sewr notices each minute
	// while the user's there, on sign-in, after an apply and when back;
	// Health's count and the configs changed outside sewr
	const noticeGrants = routerNoticesGrants(pageAnswers);
	// read on each sign-in; what an earlier terminal kept on disk put there the first time
	useEffect(() => {
		if (ended) return;
		prefs.load().then(() => seedAccountPrefs(prefs, dismissals ? { off: [], dismissed: [] } : legacyDismissals(origin)), () => {});
	}, [session.sid, !!ended]);
	// outside tools' pending rollbacks (core's external.ts, outside.ts): on
	// the notice line with their countdown, for a session that may ask
	// sewr pending; sewr notices' part tells of them; the bar says Apply is
	// blocked while one blocks it
	const mayPending = allowed(pageAnswers, syncNeeds) === true;
	const external = useMemo(() => (mayPending && !ended ? new ExternalRollbacks(ubus, activity, { expired: () => expire(), changes }) : undefined),
		[activity, mayPending, !ended]);
	useEffect(() => {
		// (asked at once only without sewr notices, whose part tells of them)
		if (!noticeGrants.notices) external?.start();
		return () => external?.stop();
	}, [external]);
	const blocked = useOutside(external, notices);
	const routerNotices = useMemo(() => (!ended && (noticeGrants.notices || noticeGrants.health || noticeGrants.drift)
		? new RouterNotices(ubus, notices, activity, { grants: noticeGrants, access: pageAnswers, expired: () => expire(), job: sessionJob, prefs, external })
		: undefined), [activity, sessionJob, JSON.stringify(noticeGrants), !ended, external]);
	useEffect(() => {
		routerNotices?.start();
		return () => routerNotices?.stop();
	}, [routerNotices]);
	const applyInFlight = inFlight(staged.apply);
	const wasInFlight = useRef(applyInFlight);
	useEffect(() => {
		if (wasInFlight.current && !applyInFlight) routerNotices?.applied();
		wasInFlight.current = applyInFlight;
	}, [applyInFlight]);
	const jobState = useStore(sessionJob?.watch ?? noJob);
	// (kept once the session ends: Packages, hidden under the sign-in, keeps
	// the stopped one until a new sign-in's)
	const lastJob = useRef<{ watch: SessionJob['watch']; output: () => void }>(undefined);
	const jobNow = useMemo(() => sessionJob && {
		watch: sessionJob.watch, output: () => {
			setJobOutput('page');
			setNoticesOpen(true);
		},
	}, [sessionJob]);
	if (jobNow) lastJob.current = jobNow;
	const jobProps = jobNow ?? (ended ? lastJob.current : undefined);
	useEffect(() => {
		if (fresh) offline.current = false;
	}, [fresh]);
	useEffect(() => {
		// the staged changes, and an apply waiting on the router (this
		// session's, after a new login, or anyone's)
		const ask = rollsBack.current;
		rollsBack.current = false;
		if (!pageAnswers || !allowed(pageAnswers, syncNeeds)) return;
		const off = ask ? changes.subscribe(c => {
			if (!inFlight(c.apply)) return;
			off?.();
			notices.raise({ id: N.restage, tone: 'warn', title: UNCONFIRMED_ROLLS_BACK(), lasts: 'until-dismissed' });
		}) : undefined;
		void changes.sync().finally(() => off?.());
	}, [pageAnswers]);

	// network, DHCP, firewall or Wi-Fi changes staged: what they do to the
	// connection, and the checks before applying (both from the site)
	const [site, setSite] = useState<NetworkSite>();
	const checked = preflightKey(staged.changes);
	const host = new URL(origin).hostname.replace(/^\[|\]$/g, '');
	useEffect(() => {
		if (!checked) return setSite(undefined);
		let on = true;
		loadNetworkSite(ubus, host).then(s => on && setSite(s), () => on && setSite({ host }));
		return () => {
			on = false;
		};
	}, [ubus, checked]);

	// (grouped as the login has the menu: the web's settings page)
	const grouping = useStore(prefs).prefs.menu?.groups;
	const nav = navigation(allPages, answers, shown => menuGroups(shown, grouping));
	const shown = nav.groups.flatMap(g => g.pages);
	const groupLabels = new Map(nav.groups.flatMap(g => g.pages.map(p => [p.path, g.label] as const)));
	const page = shown.find(p => p.path === path) ?? shown[0];
	// what the search looks through (packages' pages with their intro and
	// form), and its one access check, as the navigation's
	const searchPages = useMemo(() => withPackagePages(allPages.map(p => ({ ...p, groupLabel: groupLabels.get(p.path) })), plugins?.pages), [allPages, plugins, wording.version, [...groupLabels].join()]);
	const searchMay = useCallback((x: SearchAccess) => mayRead(answers, x) === true, [answers]);
	const group = nav.groups.find(g => g.pages.includes(page));
	const plugin = plugins?.pages.find(p => p.path === page.path);
	editsPackagePage.current = editing && !!plugin;
	useEffect(() => {
		if (editsPackagePage.current) return;
		const held = heldList.release();
		if (held) setPlugins(held);
	}, [editing, page.path]);
	const View = views[page.path];
	// a built-in page sewr's own definition serves (pages.ts), with the
	// session's answers for its calls: the same map while they're the same
	// polled no more often than -i asks (builtInPolled)
	const builtInPage = plugin ? undefined : builtInPageOf(page.path);
	const builtIn = useMemo(() => builtInPage && builtInPolled(builtInPage, intervalMs), [builtInPage, intervalMs]);
	const builtInKept = builtIn && builtInAnswers(builtIn, answers);
	const builtInAnswered = useMemo(() => builtInKept?.answers, [builtIn, builtInKept?.key]);
	// the job's page opened (Packages; Firmware for owut's upgrade): the
	// job asked for, its ended notice gone (the page says it); and gone as
	// it ends while that page is open
	const onJobPage = useLatest(() => !!sessionJob && page.path === jobPage(sessionJob.watch.state.job).go.path);
	useEffect(() => {
		if (!sessionJob || (page.path !== '/packages' && page.path !== '/firmware')) return;
		if (onJobPage.current()) sessionJob.seen();
		sessionJob.check();
	}, [page.path, sessionJob]);
	useEffect(() => sessionJob?.watch.onEnded(() => onJobPage.current() && sessionJob.seen()), [sessionJob]);

	// leaving a page drops its unsaved edits: asked first (query: what
	// the page is opened for, from another page)
	// (the buttons are the page's: another page has none open)
	useEffect(() => setButtons(false), [path]);
	const go = (p: PageInfo | undefined, query?: Record<string, string>) => {
		if (!p) return;
		// (the same page: what it's opened for, a search result's setting)
		if (p === page) return void (query && setQuery(query));
		const to = () => {
			setPath(p.path);
			setQuery(query);
		};
		// what the page has under way (a download, an upload) stops too: asked as quitting asks
		const going = [...underWay.values()][0];
		if (!editing && !going) return to();
		setQuestion({
			text: going
				? t('sewr.tui.shell.leave_under_way', '{edits, select, yes {Leave {title}? {what}: leaving stops it, and its unsaved edits are lost.} other {Leave {title}? {what}: leaving stops it.}}', { edits: editing ? 'yes' : 'no', title: page.title, what: going.what })
				: t('sewr.core.common.leave_unsaved', 'Leave {title}? Its unsaved edits are lost.', { title: page.title }),
			yes: t('sewr.core.common.leave', 'Leave'), onYes: to,
		});
	};
	const pageOf = (path: string) => allPages.find(p => p.path === path);
	const allowedTo = (path: string, how: 'read' | 'write') => {
		const p = pageOf(path);
		return !!p && (how === 'read' ? mayRead(answers, p) === true : mayWrite(answers, p));
	};
	// asked first when it drops something: an apply waiting for the user,
	// staged changes (once the session ended: those it would stage again),
	// what the page has under way, the page's unsaved edits (also under the
	// sign-in); what's under way is stopped before signing out (while the
	// session can still remove an upload's part), not waited for long
	const quitAsked = useRef<Question>(undefined);
	const quitNow = useRef(false); // Ctrl-C while signing out: not waited for
	const leave = () => {
		if (leavingRef.current) return;
		leavingRef.current = true;
		changes.stop();
		setQuestion(undefined);
		setMenu(false);
		setSearching(false);
		setNoticesOpen(false);
		setLeaving(true);
		const stopped = Promise.all([...underWay.values()].map(u => u.stop().catch(() => undefined)));
		void Promise.race([stopped, new Promise(r => setTimeout(r, STOP_MS))]).then(() => {
			// (Ctrl-C meanwhile quit at once)
			if (!quitNow.current) onQuit();
		});
	};
	const quit = () => {
		const a = staged.apply;
		const left = secondsLeft(a.phase === 'confirming' ? a.deadline : undefined, Date.now());
		const count = ended ? countChanges(ended.lost) : staged.count;
		const applying = !ended && ownApply(a);
		// the apply or the changes, and what's under way, both said
		const going = [...underWay.values()][0];
		const why = [
			applying ? partsText(leaveWarning(a, left, 'quit')) : count ? protect('warning', t('sewr.tui.shell.signing_out_drops_unapplied', '{count, plural, one {Signing out drops # unapplied change.} other {Signing out drops # unapplied changes.}}', { count: count })) : '',
			going ? protect('warning', t('sewr.tui.shell.quitting_stops_it', '{what}: quitting stops it.', { what: going.what })) : '',
		].filter(Boolean).join(' ') || (editing ? protect('warning', t('sewr.tui.shell.has_unsaved_edits', '{title} has unsaved edits.', { title: page.title })) : undefined);
		if (!why) return leave();
		setMenu(false);
		setSearching(false);
		setNoticesOpen(false);
		setQuestion(quitAsked.current = { text: t('sewr.tui.shell.quit_sewr', 'Quit sewr? {why}', { why }), yes: t('sewr.tui.shell.quit', 'Quit'), strong: applying, onYes: leave });
	};
	// Ctrl-C, whoever has the keys: quits as q does; again while that's
	// asked, at once; while signing out, without waiting for the router
	const asked = useLatest(question);
	useInput((input, key) => {
		if (!key.ctrl || input !== 'c') return;
		if (leavingRef.current) {
			quitNow.current = true;
			onQuit(true);
		}
		else if (asked.current && asked.current === quitAsked.current) leave();
		else quit();
	});

	// who has the keys, when one comes (keys.ts)
	const modal = !!(question || ended || menu || searching || buttons || noticesOpen || leaving);
	const [gate] = useState<KeyGate>(() => ({ modal: false, captured: false }));
	gate.modal = modal;
	// a page's go-to (gi: keymap.ts), while the shell has the keys or the
	// page list does (closed, then): to a page shown; one that isn't (not
	// on this router, not allowed) said for a few seconds
	// (a notice's action goes the same way)
	const goTo = (path: string, query?: Record<string, string>) => {
		const p = shown.find(x => x.path === path);
		if (p) {
			setMenu(false);
			setNoticesOpen(false);
			return go(p, query);
		}
		const lists = aside('hint', t('sewr.tui.shell.hint.g_lists_pages', 'g lists them.'));
		notices.raise({ id: N.goto, tone: 'warn', title: sentences(t('sewr.tui.shell.no_page_here', 'No page {path} here.', { path }), lists), lasts: { ms: 3000 } });
	};
	setGotoHandler(path => {
		if (gate.captured || question || ended || searching || buttons || leaving) return;
		goTo(path);
	});
	useEffect(() => () => setGotoHandler(undefined), []);
	// a notice's action: asked first if it says so
	const noticeAction = (n: Notice, a: NoticeAction) => {
		const doIt = () => {
			if (a.disabled) return;
			if (a.run) notices.run(n.id, a.run);
			if (a.go) goTo(a.go.path, a.go.query);
		};
		if (a.ask) setQuestion({ text: a.ask.text, yes: a.label, strong: a.ask.strong, onYes: doIt });
		else doIt();
	};
	// the buttons have the keys while they're open: a question's before them
	const [buttonsGate] = useState<KeyGate>(() => ({ modal: false, captured: false }));
	buttonsGate.modal = !buttons || !!(question || ended || leaving);
	// the page has none while the bar's open list hides it (pageHidden, as
	// last drawn); what a field of it captures is the shell's gate's
	const pageHidden = useRef(false);
	const [pageGate] = useState<KeyGate>(() => ({
		get modal() { return gate.modal || pageHidden.current; },
		set modal(_) {},
		get captured() { return gate.captured; },
		set captured(v) { gate.captured = v; },
	}));
	useInput((input, key) => {
		if (gate.modal || gate.captured || chord(key)) return;
		const n = Number(input);
		const at = shown.indexOf(page);
		const g = group ? nav.groups.indexOf(group) : 0;
		if (input === SHELL_KEYS.quit) quit();
		else if (input === SHELL_KEYS.pages) setMenu(true);
		else if (input === SHELL_KEYS.search) setSearching(true);
		else if (input === SHELL_KEYS.notices) setNoticesOpen(true);
		else if (input === SHELL_KEYS.buttons && hasButtons) setButtons(true);
		else if (n >= 1 && n <= 9) go(group?.pages[n - 1]);
		else if (key.rightArrow) go(shown[(at + 1) % shown.length]);
		else if (key.leftArrow) go(shown[(at + shown.length - 1) % shown.length]);
		else if (key.tab && nav.groups.length) go(nav.groups[(g + (key.shift ? nav.groups.length - 1 : 1)) % nav.groups.length].pages[0]);
	});

	const keys: ShellKeys = {
		gate,
		capture: on => setCaptured(c => c + (on ? 1 : -1)),
		ask: q => {
			setQuestion(q);
			return () => setQuestion(x => (x === q ? undefined : x));
		},
	};
	// The frame is the terminal's height (frame.ts: a row to spare outside
	// fullscreen), the header at the top, the bar and the keys line at the
	// bottom, whatever the page's height: the header, what's said, the question,
	// the bar and the keys line (not while modal: what has the keys shows
	// its own; while the page has them, kept: its rows don't change as it
	// does) take the rows they need (the bar's findings what's left past
	// PAGE_ROWS, or past the sign-in's rows, its error's too; its open list
	// the page's rows as well, not the sign-in's, the page list's or the
	// buttons'), the page
	// (or the sign-in in its place, short of rows: less of it) the rest;
	// what still doesn't fit (a terminal too small) is cut off at the
	// bottom, not drawn past it.
	const width = Math.max(1, columns - 2);
	// the page's tabs, under the pages (not while the sign-in, the page menu or the buttons are in its place)
	const tabsShown = !!pageTabs && !ended && !menu && !buttons && !searching && !noticesOpen;
	const rowShown = noticeRowShown(shownNotices);
	const others = 3 + (tabsShown ? 1 : 0) + (rowShown ? 1 : 0) + (leaving ? 1 : 0) + (modal ? 0 : 1);
	// a question longer than the rows left scrolls in them (at least a few)
	const askRoom = Math.max(6, rows - frame.spare - others);
	const used = others + (question ? Math.min(askRows(question, width), askRoom) : 0);
	const free = Math.max(0, rows - frame.spare - used);
	const pageRows = !ended ? PAGE_ROWS : restaging ? wrapText(RESTAGING(), width).length : loginLayout({ notice: ended.message, error: signInError, width }).rows;
	const bar = useChangesBar({
		changes, state: staged, gate, captured: captured > 0, editing, risk, readOnly: !editLock.editing, unchecked: storage.unavailable, site, blocked,
		origin: new URL(origin), width, maxRows: free, pageRows, pageYields: !ended && !menu && !searching && !buttons && !noticesOpen, check: () => stagedRisk.check(new Uci(ubus)), ask: setQuestion,
	});
	barNow.current = bar;
	// the open list in the page's rows: the page hides (a few rows of it
	// would only be cut)
	const hidden = !!bar.takesPage;
	pageHidden.current = hidden;
	const height = hidden ? 0 : Math.max(0, free - bar.rows);
	const viewProps: ViewProps = {
		ubus, intervalMs, width, height, onExpired: expire, changes, snapshots, writable: mayWrite(answers, page) && editLock.editing,
		onEditing: setEditing, onRisk: stagedRisk.report, host, client: TERMINAL_CLIENT, allowed: allowedTo, open: (to, q) => go(pageOf(to), q), query, ext, tabs: setTabs, job: jobProps, notices, prefs,
	};

	return (
		<Keys.Provider value={keys}>
			<Live.Provider value={live}>
				<UnderWays.Provider value={underWay}>
					<Box flexDirection="column" paddingX={1} height={Math.max(1, rows - frame.spare)} overflowY="hidden">
						<HeaderLine width={width} groups={nav.groups} group={group} hidden={nav.hidden.length} host={board?.hostname ?? G.ellipsis} model={board?.model} user={session.username} demo={demo} />
						<PageLine pages={group?.pages ?? []} current={page} width={width} />
						{tabsShown && <TabsLine tabs={pageTabs} />}
						<Text> </Text>
						{ended && (restaging ? <Text>{RESTAGING()}</Text>
							: <Login ubus={ubus} origin={origin} user={session.username} notice={ended.message} paused={!!question} signIn={signIn} width={width} height={height}
									onLogin={s => void signedIn(s)} onQuit={quit} />)}
						{!plugin && !ended && <Keys.Provider value={{ ...keys, gate: buttonsGate }}>
							<PageButtons key={page.path} show={buttons} has={setHasButtons} onClose={() => setButtons(false)} {...viewProps} path={page.path} />
						</Keys.Provider>}
						{menu && <PageMenu groups={nav.groups} current={page} hidden={nav.hidden} hiddenAcls={nav.hiddenAcls} notes={(plugins?.notes ?? []).map(n => n.text)} width={width} height={height}
							onGo={p => { setMenu(false); go(p); }} onClose={() => setMenu(false)} />}
						{noticesOpen && jobOutput && <JobOutputLines job={jobState.job} text={jobState.text} width={width} height={height} paused={!!question}
							onClose={() => {
								if (jobOutput === 'page') setNoticesOpen(false);
								setJobOutput(undefined);
							}} />}
						{noticesOpen && !jobOutput && <NoticeList notices={shownNotices} width={width} height={height} paused={!!question}
							onAction={noticeAction} onDismiss={n => notices.dismiss(n.id)} onClose={() => setNoticesOpen(false)} />}
						{searching && !menu && <SearchMenu pages={searchPages} may={searchMay} width={width} height={height}
							onGo={e => { setSearching(false); go(pageOf(e.path), e.focus ? { focus: e.focus } : undefined); }} onClose={() => setSearching(false)} />}
						<Box flexDirection="column" display={ended || menu || searching || buttons || noticesOpen || hidden ? 'none' : 'flex'} maxHeight={height} overflowY="hidden">
							{/* (the page at its own height, not shrunk to the box's: Ink's
							    boxes shrink by default, and a one-row line shrunk to none is
							    drawn over by the next; this way what doesn't fit is cut at
							    the bottom) */}
							<Box flexDirection="column" flexShrink={0}>
								<Keys.Provider value={{ ...keys, gate: pageGate }}>
									{/* the last page kept up until this one is ready (held.tsx) */}
									<HeldView at={page.path} hold={!query}>
										{plugin ? <PluginPageView key={page.path} {...viewProps} page={plugin} answers={plugins?.access} />
											: builtIn ? <PluginPageView key={page.path} {...viewProps} page={builtIn} answers={builtInAnswered} />
											: <View key={page.path} {...viewProps} />}
									</HeldView>
								</Keys.Provider>
							</Box>
						</Box>
						{/* the rows the page leaves: the bar and the keys line at the bottom */}
						<Box flexGrow={1} flexShrink={1} />
						{question && <Ask question={question} width={width} maxRows={askRoom} onDone={() => setQuestion(undefined)} />}
						{bar.node}
						{leaving && <Text>{protect('state', t('sewr.tui.shell.signing_out', 'Signing out{ellipsis}', { ellipsis: G.ellipsis }))}</Text>}
						{rowShown && <NoticeRow notices={shownNotices} />}
						{/* (the notices' count kept at the end: the other keys cut before it) */}
						{!modal && !captured && <Box>
							<Box flexShrink={1}><Text dimColor wrap="truncate-end">{tidyKeys(`${keyHint('q', t('sewr.tui.keys.hint.quit', 'quit'))}${SEP}${keyHint(`${G.left}${G.right}`, t('sewr.tui.keys.hint.pages', 'pages'))}${SEP}${keyHint('tab', t('sewr.tui.keys.hint.groups', 'groups'))}${SEP}${asideShown('hint') ? `1-${Math.min(9, group?.pages.length ?? 1)}` : ''}${SEP}${keyHint('g', t('sewr.tui.keys.hint.all_pages', 'all pages'))}${SEP}${keyHint('/', t('sewr.tui.keys.hint.search', 'search'))}${hasButtons ? `${SEP}${keyHint('B', t('sewr.tui.keys.hint.this_page_s_buttons', 'this page\'s buttons'))}` : ''}`)}</Text></Box>
							{shownNotices.length > 0 && <Box flexShrink={0}><Text dimColor>{`${SEP}! ${shownNotices.length}`}</Text></Box>}
						</Box>}
					</Box>
				</UnderWays.Provider>
			</Live.Provider>
		</Keys.Provider>
	);
}

// The groups on the left and the router (its name, model and who's
// signed in) at the right of one line; short of room, the model goes
// first, then the router (the groups keep theirs)
function HeaderLine({ width, groups, group, hidden, host, model, user, demo }: {
	width: number; groups: NavGroup[]; group?: NavGroup; hidden: number; host: string; model?: string; user: string; demo?: boolean;
}) {
	// one text for the line as measured and as drawn
	const notAllowed = hidden > 0 ? protect('state', t('sewr.tui.shell.not_allowed', '{dot} {count} not allowed ({key})', { dot: G.dot, count: hidden, key: 'g' })) : '';
	const left = [...groups.map(x => x.label), ...notAllowed ? [notAllowed] : []].join('  ');
	const room = width - columnsOf(left) - 2;
	const lead = demo ? `${t('sewr.tui.shell.demo', 'DEMO')}${SEP}` : '';
	const full = `${lead}${host}${model ? `${SEP}${model}` : ''}${SEP}${user}`;
	const right = model && columnsOf(full) <= room ? full : columnsOf(`${lead}${host}${SEP}${user}`) <= room ? `${lead}${host}${SEP}${user}` : '';
	return (
		<Box>
			<Box flexGrow={1} flexShrink={1}>
				<Text wrap="truncate">
					{groups.map((x, i) => <Text key={x.group}>{i ? '  ' : ''}<Text bold={x === group} color={x === group ? 'blue' : undefined} dimColor={x !== group}>{x.label}</Text></Text>)}
					{notAllowed && <Text dimColor>{groups.length ? '  ' : ''}{notAllowed}</Text>}
				</Text>
			</Box>
			{right && <Box flexShrink={0} marginLeft={2}>
				<Text>{demo && <Text bold color="yellow">{t('sewr.tui.shell.demo', 'DEMO')}{SEP}</Text>}<Text bold>{host}</Text><Text dimColor>{right.slice(lead.length + host.length)}</Text></Text>
			</Box>}
		</Box>
	);
}

// The group's pages on one line, the current one's in view: those that
// don't fit cut at either end, a ‹ or › saying there are more (the
// numbers keep their pages').
export function pageWindow(titles: string[], current: number, width: number): { start: number; end: number } {
	const w = titles.map(tv => columnsOf(tv));
	const sum = (a: number, b: number) => w.slice(a, b).reduce((x, y) => x + y, 0);
	if (sum(0, w.length) <= width) return { start: 0, end: w.length };
	// from the first, until the current one fits with the markers
	let start = 0;
	while (start < current && sum(start, current + 1) + (start ? 1 : 0) + 1 > width) start++;
	let end = start;
	while (end < w.length && sum(start, end + 1) + (start ? 1 : 0) + (end + 1 < w.length ? 1 : 0) <= width) end++;
	return { start, end: Math.max(end, Math.min(w.length, start + 1)) };
}

function PageLine({ pages, current, width }: { pages: PageInfo[]; current: PageInfo; width: number }) {
	// (1-9 have keys: the others no number)
	const titles = pages.map((p, i) => ` ${i < 9 ? `${i + 1} ` : ''}${p.title} `);
	const { start, end } = pageWindow(titles, Math.max(0, pages.indexOf(current)), width);
	return (
		<Text wrap="truncate">
			{start > 0 && <Text dimColor>{G.prev}</Text>}
			{pages.slice(start, end).map((p, i) => <Text key={p.path} inverse={p === current} dimColor={p !== current}>{titles[start + i]}</Text>)}
			{end < pages.length && <Text dimColor>{G.next}</Text>}
		</Text>
	);
}

// the rows a question takes: its border, and its text and keys wrapped in
// the width less the border's and padding's
// a question's keys, for the line as measured and as drawn
const askKeys = (q: Question) => ({
	yes: hintParts('y', q.yes), no: hintParts('n', t('sewr.tui.keys.cancel', 'cancel')),
	again: protect('confirm', t('sewr.tui.shell.press_again', 'press {key} again', { key: 'y' })),
});
const askRows = (q: Question, width: number) => {
	const k = askKeys(q);
	return 2 + wrapText(q.text, width - 4).length + wrapText([k.yes.join('y'), k.no.join('n'), k.again].join(SEP), width - 4).length;
};

// A question: y does it, n or Escape doesn't. y counts only once the
// question has been on screen for a moment (core's Confirm: a key held
// down, or typed ahead, doesn't answer it). Longer than maxRows (its
// border and keys too), its text scrolls with ↑/↓, what's above and below
// counted.
export function Ask({ question: q, width, maxRows, onDone }: { question: Question; width: number; maxRows: number; onDone: () => void }) {
	const [confirm, { hint }] = useConfirmState<Question>();
	const { ascii } = useGlyphs();
	const [top, setTop] = useState(0);
	useEffect(() => {
		confirm.show(q);
		setTop(0);
	}, [q]);
	const keys = askKeys(q);
	const lines = wrapText(q.text, width - 4);
	const keyRows = wrapText([keys.yes.join('y'), keys.no.join('n'), keys.again].join(SEP), width - 4).length;
	const fits = 2 + lines.length + keyRows <= maxRows;
	// (a row for what's above and below, when it scrolls)
	const room = fits ? lines.length : Math.max(1, maxRows - 3 - keyRows);
	const last = Math.max(0, lines.length - room);
	const from = Math.min(top, last);
	useInput((input, key) => {
		// a chord isn't an answer (Ctrl-Y isn't y)
		if (chord(key)) return;
		if (!fits && (key.upArrow || key.downArrow || key.pageUp || key.pageDown)) {
			const by = key.pageUp || key.pageDown ? room : 1;
			setTop(Math.max(0, Math.min(last, from + (key.upArrow || key.pageUp ? -by : by))));
			return;
		}
		// answered: the keys go back once this one has been seen by all
		if (input === 'y' || input === 'Y') {
			if (!confirm.accept()) return;
			afterKey(() => {
				onDone();
				q.onYes();
			});
		} else if (input === 'n' || input === 'N' || key.escape) afterKey(onDone);
	});
	const early = hint;
	const below = lines.length - from - room;
	return (
		<Box flexDirection="column" borderStyle={borderOf('round', ascii)} borderColor={q.strong ? 'red' : 'yellow'} paddingX={1} flexShrink={0}>
			{fits ? <Text wrap="wrap">{q.text}</Text> : <>
				{lines.slice(from, from + room).map((l, k) => <Text key={k} wrap="truncate">{(k || from ? l.replace(/^ /, '') : l) || ' '}</Text>)}
				<Text dimColor wrap="truncate">{[from ? t('sewr.tui.cursor.more_above', '{up} {count} more', { up: G.up, count: from }) : '', below > 0 ? t('sewr.tui.cursor.more_below', '{down} {count} more', { down: G.down, count: below }) : ''].filter(Boolean).join(SEP)}</Text>
			</>}
			<Text>{keys.yes[0]}<Text bold color={q.strong ? 'red' : undefined}>y</Text>{keys.yes[1]}{SEP}{keys.no[0]}<Text bold>n</Text>{keys.no[1]}{early && <Text dimColor>{SEP}{keys.again}</Text>}</Text>
		</Box>
	);
}

// every page the session may open, by group, and those it may not
// (in the page's place: its width and height, scrolling as a page does)
// notes: on the router's sewr and other packages' definitions refused or
// left out, with why
function PageMenu({ groups, current, hidden, hiddenAcls, notes, width, height, onGo, onClose }: {
	groups: NavGroup[]; current: PageInfo; hidden: PageInfo[]; hiddenAcls: string[]; notes: string[]; width: number; height: number;
	onGo: (p: PageInfo) => void; onClose: () => void;
}) {
	const all = groups.flatMap(g => g.pages);
	const [at, setAt] = useState(Math.max(0, all.indexOf(current)));
	useInput((input, key) => {
		if (chord(key)) return;
		if (key.escape || input === 'g' || input === 'q') afterKey(onClose);
		else if (key.upArrow) setAt(a => Math.max(0, a - 1));
		else if (key.downArrow) setAt(a => Math.min(all.length - 1, a + 1));
		else if (key.home) setAt(0);
		else if (key.end) setAt(all.length - 1);
		else if (key.return) afterKey(() => onGo(all[at]));
	});
	const text = hiddenPagesText(hidden, hiddenAcls);
	// the pages keep most of the room: at most a third of it for the notes
	const room = Math.max(2, Math.floor(height / 3));
	let used = 0;
	const fit = notes.findIndex(n => (used += wrapText(n, width).length) > room - 1);
	const shownNotes = fit < 0 ? notes : notes.slice(0, fit);
	const lines: Line[] = groups.flatMap(g => [
		{ key: `~${g.group}`, node: <Text bold color="blue">{g.label}</Text> },
		...g.pages.map(p => ({ key: p.path, item: p.path, node: <Text wrap="truncate">  <Text inverse={all[at] === p}>{p.title}</Text>{gotoKeysOf(currentKeymap(), p.path).map(k => <Text key={k} dimColor>  {k}</Text>)}</Text> })),
	]);
	return (
		<CursorList lines={lines} cursor={all[at]?.path} last={at === all.length - 1} width={width} height={height}
			before={blocks([<Text> </Text>], width, 'b')}
			after={blocks([
				text && <Text> </Text>, text && { text, dim: true },
				...shownNotes.map(text => ({ text, color: 'yellow' })),
				...(shownNotes.length < notes.length ? [{ text: moreText(notes.length - shownNotes.length), color: 'yellow' }] : []),
				<Text dimColor wrap="truncate">{tidyKeys(`${keyHint(`${G.up}/${G.down}`, t('sewr.tui.keys.hint.choose', 'choose'))}${SEP}${keyHint('enter', t('sewr.tui.keys.hint.open', 'open'))}${SEP}${keyHint('esc', t('sewr.tui.keys.hint.back', 'back'))}`)}</Text>,
			], width, 'a')} />
	);
}
