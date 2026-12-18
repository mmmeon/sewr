// core's hooks (hooks.ts there) on React's. A view polls while it's shown
// (mounted) and the shell says the router answers and the session is
// signed in (Live); a view's access check is asked again, backing off,
// until rpcd answers.

import {
	accessHook, type AccessCheck, bindHooks, type CacheSlot, confirmHook, countdownHook, elapsedHook, formReportsHook, loadHook, type Loader, pollHook, type ReachableSource, restartActionHook, restartHook,
	ROUTER_BACKOFF, settingsFormHook, type Ubus,
} from '@sewr/core';
import * as React from 'react';

export const base = bindHooks(React);
export const { useStore, useController, useLatest } = base;
export const useLoad = loadHook(base);
export const useSecondsLeft = countdownHook(base);
export const useConfirmState = confirmHook(base);
export const useRestart = restartActionHook(base);
export const useRestartWatch = restartHook(base);
export const useSettingsForm = settingsFormHook(base);
export const useFormReports = formReportsHook(base);
export const useElapsed = elapsedHook(base);
const poll = pollHook(base);
const access = accessHook(base);

// the shell's: whether polls may run (the router answers, the session is signed in)
export const Live = React.createContext<ReachableSource | undefined>(undefined);

export function usePoll<T>(create: () => Loader<T>, deps: unknown[], onExpired: () => void, intervalMs: number, cache?: CacheSlot) {
	return poll(create, deps, onExpired, intervalMs, { reachable: React.useContext(Live), cache });
}

// Something a page started that quitting would cut short (an upload, a
// file being written): what it is, in words, and how it's stopped (done
// once it has: an upload's part gone from the router). The shell's quit
// asks about it first and, quitting, stops it before signing out.
export interface UnderWay {
	what: string;
	stop: () => Promise<unknown>;
}
// the shell's: what's under way on the page now
export const UnderWays = React.createContext<Map<object, UnderWay> | undefined>(undefined);

// while what is said: under way (stop: the latest one given)
export function useUnderWay(what: string | undefined, stop: () => Promise<unknown>) {
	const all = React.useContext(UnderWays);
	const [id] = React.useState(() => ({}));
	const latest = useLatest(stop);
	// as it's drawn (a q right after isn't left to an effect that runs later)
	React.useLayoutEffect(() => {
		if (!all || !what) return;
		all.set(id, { what, stop: () => latest.current() });
		return () => void all.delete(id);
	}, [all, what]);
}

// (asked again, too, once signed in again after it found the session gone)
export const useAccess = (ubus: Ubus, checks: AccessCheck[], onExpired: () => void) =>
	access(ubus, checks, onExpired, ROUTER_BACKOFF, React.useContext(Live));

// A load the session's end or the router's absence cut short (needed:
// nothing loaded, no error to show): again once the shell lets pages load
// (signed in again, the router back). The page stays mounted meanwhile,
// so nothing else would load it.
export function useReloadWhenLive(needed: () => boolean, reload: () => void) {
	const latest = useLatest({ needed, reload });
	const live = React.useContext(Live);
	React.useEffect(() => live?.subscribe(({ reachable }) => {
		if (reachable && latest.current.needed()) latest.current.reload();
	}), [live]);
}

// A page's load (core's LoadController) on opening (run: once it may),
// and again when it was cut short (useReloadWhenLive; one still running
// then: once more if it ends without data, LoadController.again; data
// from the cache, stale, counts as none).
export function usePageLoad<T>(load: () => Promise<T>, describe: (e: unknown) => string, onExpired: () => void, deps: unknown[], run = true, cache?: CacheSlot) {
	const r = useLoad(load, describe, onExpired, run, deps, cache);
	useReloadWhenLive(() => run && (r.data === undefined || !!r.stale) && !r.error, r.again);
	return r;
}

