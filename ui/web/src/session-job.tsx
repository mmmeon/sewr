// The session's package job in the web (core's SessionJob), loaded once
// the session's access is known: not in the first page load. What the
// shell keeps of it is startSessionJob's: the user's activity (the window
// focused, input within the session's idle time: core's UserActivity, its
// listeners here), the job for a session with Packages (jobGrant), and
// what the page being opened means to it.

import {
	accountAsides, accountDismissals, AccountPrefsStore, allowed, type Changes, jobPage, syncNeeds, memoryDismissals, parseDismissed, type NoticeDismissals, type Notices, RouterNotices, routerNoticesGrants, seedAccountPrefs, SessionJob, sessionIdleMs,
	APPEARANCE_EVENT, Store, STYLE_DEFAULT_KEY, THEME_DEFAULT_KEY, type Ubus, UserActivity,
} from '@sewr/core';
import type { ComponentType } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import type { JobDialogProps } from './job-dialog.tsx';
import { useStore } from './hooks.ts';
import { type Outside, startOutside } from './outside.tsx';
import { onChunkError, retryable } from './pwa.ts';
import { stored } from './storage.ts';
import { localAsides } from './asides.ts';
import { followAccountMenu } from './menu-choice.ts';

// whether the output is shown
class Shown extends Store<{ open: boolean }> {
	set = (open: boolean) => this.setState({ open });
}

const importDialog = retryable(() => import('./job-dialog.tsx'));

export { jobGrant } from '@sewr/core';

export interface ShellJob {
	props: { watch: SessionJob['watch']; output: () => void };
	output: Shown; // its output shown (JobOutputHost)
	job: SessionJob;
	opened: (path: string) => void; // the page shown now
	stop: () => void;
}

// the user's activity in this window (core's UserActivity): keys, clicks,
// scrolls and touches; the window's focus and visibility
function browserActivity(expires: number): { activity: UserActivity; stop: () => void } {
	const activity = new UserActivity(sessionIdleMs(expires));
	const input = () => activity.input();
	const focus = () => activity.focus(true);
	const blur = () => activity.focus(false);
	const seen = () => activity.focus(document.visibilityState === 'visible');
	const kinds = ['keydown', 'pointerdown', 'wheel', 'touchstart'] as const;
	for (const k of kinds) addEventListener(k, input, { passive: true, capture: true });
	addEventListener('focus', focus);
	addEventListener('blur', blur);
	document.addEventListener('visibilitychange', seen);
	return {
		activity,
		stop: () => {
			for (const k of kinds) removeEventListener(k, input, { capture: true });
			removeEventListener('focus', focus);
			removeEventListener('blur', blur);
			document.removeEventListener('visibilitychange', seen);
		},
	};
}

export function startSessionJob(o: { ubus: Ubus; notices: Notices; expires: number; mayStop: boolean; expired: () => void }): ShellJob {
	const output = new Shown({ open: false });
	const show = () => output.set(true);
	const { activity, stop } = browserActivity(o.expires);
	const job = new SessionJob(o.ubus, o.notices, activity, { mayStop: o.mayStop, expired: o.expired, output: show });
	// the job's page open (Packages; Firmware for owut's upgrade): its ended
	// notice goes as it ends (the page says it)
	let shown = '';
	const onPage = () => shown === jobPage(job.watch.state.job).go.path;
	const off = job.watch.onEnded(() => onPage() && job.seen());
	job.start();
	return {
		props: { watch: job.watch, output: show },
		output,
		job,
		// the job's page opened: the job asked for, its ended notice gone
		opened: path => {
			shown = path;
			if (path !== '/packages' && path !== '/firmware') return;
			if (onPage()) job.seen();
			job.check();
		},
		stop: () => {
			off();
			job.stop();
			stop();
		},
	};
}

export interface ShellRouterNotices {
	applied: () => void; // an apply ended
	stop: () => void;
}

// The router's notices (core's RouterNotices: sewr notices each minute
// while the user's here, Health's count, the configs changed outside
// sewr), for a session that may have any of them; the job's part goes to
// the shell's job, if it has one. And outside tools' pending rollbacks
// (outside.tsx), for a session that may ask sewr pending: shown in the
// pending-changes bar (show), sewr notices' part telling it of them.
export function startRouterNotices(o: {
	ubus: Ubus; notices: Notices; expires: number; access: Map<string, boolean>; job?: ShellJob; prefs?: AccountPrefsStore; expired: () => void;
	changes?: Changes; show?: (x: Outside | undefined) => void;
}): ShellRouterNotices | undefined {
	const grants = routerNoticesGrants(o.access);
	const pending = !!o.show && allowed(o.access, syncNeeds) === true;
	if (!grants.notices && !grants.health && !grants.drift && !pending) return undefined;
	const { activity, stop } = browserActivity(o.expires);
	const outside = pending ? startOutside({ ubus: o.ubus, activity, expired: o.expired, changes: o.changes, show: o.show! }) : undefined;
	const source = grants.notices || grants.health || grants.drift
		? new RouterNotices(o.ubus, o.notices, activity, { grants, access: o.access, expired: o.expired, job: o.job?.job, prefs: o.prefs, external: outside?.store })
		: undefined;
	source?.start();
	// (asked at once only without sewr notices, whose part tells of them)
	if (!grants.notices) outside?.store.start();
	return {
		applied: () => source?.applied(),
		stop: () => {
			source?.stop();
			outside?.stop();
			stop();
		},
	};
}

// The login's preferences on the router (core's AccountPrefsStore), read
// now and with the router's notices: the notices' dismissals the
// account's from then on (the shell's notices read them through it; on a
// router that keeps none, in memory: nothing kept in the browser), what an
// earlier version kept in this browser (sewr.dismissed) put there the
// first time and then removed, and the
// account's colour scheme and look copied for index.html's scripts (a
// browser without its own choice follows them; theme.tsx hears
// sewr-appearance), and the kinds of aside shown (asides.ts). A router
// that keeps none: this browser's, as before.
const themeDefault = stored<string>(THEME_DEFAULT_KEY);
const styleDefault = stored<string>(STYLE_DEFAULT_KEY);
const oldDismissed = stored<unknown>('sewr.dismissed');

export function startAccountPrefs(o: {
	ubus: Ubus; notices: Notices;
}): { prefs: AccountPrefsStore; stop: () => void } {
	const local = memoryDismissals();
	const use = (d: NoticeDismissals) => o.notices.useDismissals(d);
	const prefs = new AccountPrefsStore(o.ubus);
	let seeded = false;
	const changed = () => {
		const s = prefs.state;
		if (s.status === 'loading') return;
		const a = s.status === 'ok' ? s.prefs.appearance : undefined;
		const scheme = a && a.scheme !== 'auto' ? a.scheme : undefined;
		if (themeDefault.get() !== scheme || styleDefault.get() !== a?.look) {
			themeDefault.set(scheme);
			styleDefault.set(a?.look);
			dispatchEvent(new Event(APPEARANCE_EVENT));
		}
		o.notices.recheck();
		if (s.status === 'ok' && !seeded) {
			seeded = true;
			const d = parseDismissed(oldDismissed.get());
			void seedAccountPrefs(prefs, { off: d.off, dismissed: d.routers[location.origin] ?? [] }).then(() => oldDismissed.set(undefined), () => {});
		}
	};
	const off = prefs.subscribe(changed);
	use(accountDismissals(prefs, local));
	// the kinds of aside shown: the account's from now on (asides.ts)
	const asides = accountAsides(prefs, localAsides);
	const menu = followAccountMenu(prefs);
	// (a session gone is the shell's to say)
	prefs.load().catch(() => {});
	return {
		prefs,
		stop: () => {
			off();
			asides.stop();
			menu();
			use(local);
		},
	};
}

// The output's dialog over the page (job-dialog.tsx, loaded when first
// opened; its code not had: closed, and tried again on the next Output)
export function JobOutputHost({ job }: { job: ShellJob }) {
	const { open } = useStore(job.output);
	const [Dialog, setDialog] = useState<ComponentType<JobDialogProps>>();
	useEffect(() => {
		if (open && !Dialog) importDialog().then(m => setDialog(() => m.default), (e: unknown) => {
			job.output.set(false);
			void onChunkError(e);
		});
	}, [open]);
	return open && Dialog ? <Dialog watch={job.props.watch} onClose={() => job.output.set(false)} /> : null;
}
