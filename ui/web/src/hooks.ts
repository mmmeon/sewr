// core's hooks (hooks.ts there) on Preact's, with what only a browser
// page has: the document's visibility, and the shell's reachability for
// every screen's polls. Hooks only some screens use are in
// screen-hooks.ts, so they load with those screens.

import { bindHooks, type CacheSlot, confirmHook, countdownHook, type Loader, loadHook, pollHook, type ReachableSource, type Visibility } from '@sewr/core';
import { createContext } from 'preact';
import * as preact from 'preact/hooks';

export const base = bindHooks(preact);
export const { useStore, useController } = base;
export const useLoad = loadHook(base);
export const useSecondsLeft = countdownHook(base);
export const useConfirmState = confirmHook(base);
const poll = pollHook(base);

// the shell's Reachability: polls stop while the router doesn't answer
export const Reachable = createContext<ReachableSource | undefined>(undefined);

export const documentVisibility: Visibility = {
	visible: () => document.visibilityState === 'visible',
	subscribe: fn => {
		document.addEventListener('visibilitychange', fn);
		return () => document.removeEventListener('visibilitychange', fn);
	},
};

// a screen's poll: only while the tab is visible and the router answers
// (cache: core's usePoll's)
export function usePoll<T>(create: () => Loader<T>, deps: unknown[], onExpired: () => void, intervalMs = 5000, cache?: CacheSlot) {
	return poll(create, deps, onExpired, intervalMs, { visibility: documentVisibility, reachable: preact.useContext(Reachable), cache });
}
