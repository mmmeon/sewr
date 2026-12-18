// The UIs' hooks, written once: Preact's and React's have the same API, so
// each UI hands its own in and gets the base back (bindHooks), and makes
// each hook it uses from it (pollHook(base), …). Each hook is made on its
// own so a bundle takes only those it uses, where it uses them: the hooks
// of controllers only some pages use are with those controllers
// (accessHook in access-controller.ts, restartHook in restart-watch.ts).
// Nothing here imports a framework. Each hook makes a controller
// (controllers.ts) or takes a store and renders its state; the behaviour
// is in those, not here.

import { Confirm, Countdown, LoadController, type PollState, PollController, type ReachableSource, secondsLeft, type Visibility } from './controllers.ts';
import { type Loader, type Readable } from './client.ts';
import type { CacheSlot } from './page-cache.ts';

// what's used of Preact's or React's hooks (method syntax: their own
// signatures are wider, which method parameters allow)
export interface HooksApi {
	useState<S>(initial: S | (() => S)): [S, (next: S | ((prev: S) => S)) => void];
	useEffect(effect: () => void | (() => void), deps?: readonly unknown[]): void;
	useRef<T>(initial: T): { current: T };
}

// a controller: a store that runs while started
export interface Startable {
	start(): void;
	stop(): void;
}

export type BaseHooks = ReturnType<typeof bindHooks>;

const sameDeps = (a: readonly unknown[], b: readonly unknown[]) => a.length === b.length && a.every((x, i) => Object.is(x, b[i]));

export function bindHooks(h: HooksApi) {
	const { useState, useEffect, useRef } = h;

	// the latest value, for callbacks that outlive a render
	function useLatest<T>(value: T): { current: T } {
		const ref = useRef(value);
		ref.current = value;
		return ref;
	}

	// the store's state, rendering again on each new one
	function useStore<T>(store: Readable<T>): T {
		const [, rerender] = useState(0);
		const shown = store.getState();
		const seen = useLatest(shown);
		useEffect(() => {
			const off = store.subscribe(() => rerender(n => n + 1));
			// changed between the render and now
			if (store.getState() !== seen.current) rerender(n => n + 1);
			return off;
		}, [store]);
		return shown;
	}

	// made once, and again whenever a dep changes (not started)
	function useCreate<C>(create: () => C, deps: readonly unknown[]): C {
		const ref = useRef<{ deps: readonly unknown[]; made: C } | undefined>(undefined);
		if (!ref.current || !sameDeps(ref.current.deps, deps)) ref.current = { deps, made: create() };
		return ref.current.made;
	}

	// a controller made for these deps, started while it's the one in use
	// (a new one for new deps: the old one stops)
	// on: what the controller tells the page (the session gone, …), as of
	// the latest render
	function useController<C extends Startable>(create: () => C, deps: readonly unknown[], on?: C extends { on: infer O } ? O : never): C {
		const c = useCreate(create, deps);
		if (on) (c as unknown as { on: unknown }).on = on;
		useEffect(() => {
			c.start();
			return () => c.stop();
		}, [c]);
		return c;
	}

	return { useState, useEffect, useRef, useLatest, useStore, useCreate, useController };
}

// A page's loader, polled (PollController): now, then every intervalMs
// while visible and the router answers; a new loader (deps changed) starts
// over. refresh() loads now. cache: where its data is kept this session,
// to start from on the next visit (stale until this poll answers).
export function pollHook({ useLatest, useController, useStore }: BaseHooks) {
	return function usePoll<T>(create: () => Loader<T>, deps: readonly unknown[], onExpired: () => void, intervalMs: number,
		env: { visibility?: Visibility; reachable?: ReachableSource; cache?: CacheSlot } = {}): PollState<T> & { refresh: () => void } {
		const expired = useLatest(onExpired);
		const c = useController(() => new PollController(create(), intervalMs, { ...env, expired: () => expired.current() }),
			[...deps, intervalMs, env.visibility, env.reachable]);
		return { ...useStore(c), refresh: () => c.refresh() };
	};
}

// load() now and whenever run or a dep changes (while run is true; pass
// the ubus client among deps), and on reload(); error: what failed, as
// describe() says it. data stays as last loaded while a reload fails.
// cache: as usePoll's (for a load that runs on opening).
export function loadHook({ useController, useEffect, useStore }: BaseHooks) {
	return function useLoad<T>(load: () => Promise<T>, describe: (e: unknown) => string, onExpired: () => void, run: boolean, deps: readonly unknown[], cache?: CacheSlot) {
		const c = useController(() => new LoadController(load, { describe, expired: onExpired }, cache), []);
		c.load = load;
		c.opts = { describe, expired: onExpired };
		useEffect(() => {
			if (run) void c.reload();
		}, [run, ...deps]);
		return { ...useStore(c), setData: c.setData, reload: c.reload, again: c.again };
	};
}

// seconds left until deadline (epoch ms), ticking while there's one
export function countdownHook({ useController, useEffect, useStore }: BaseHooks) {
	return function useSecondsLeft(deadline?: number): number {
		const c = useController(() => new Countdown(), []);
		useEffect(() => c.track(deadline), [deadline]);
		return secondsLeft(deadline, useStore(c).now);
	};
}

// an inline confirmation (Confirm), its state and the controller
export function confirmHook({ useController, useStore }: BaseHooks) {
	return function useConfirmState<K>(hintMs?: number): [Confirm<K>, { asking?: K; hint: boolean }] {
		const c = useController(() => new Confirm<K>({ hintMs }), []);
		return [c, useStore(c)];
	};
}
