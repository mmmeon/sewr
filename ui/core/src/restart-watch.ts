// Waiting for the router to restart, after a reboot, a restore or a reset:
// a controller and its hook, in a module of its own so it loads with the
// pages that restart the router.

import { Probe, ROUTER_BACKOFF } from './controllers.ts';
import type { BaseHooks } from './hooks.ts';
import { isSessionGone, Store, type Ubus } from './client.ts';
import { t } from './i18n.ts';
import { protect } from './locale.ts';

// a restart watch's probe gets no answer after this
const RESTART_PROBE_MS = 3000;
// a restart that hasn't cut the router off after this probably didn't happen
const STILL_UP_MS = 180_000;

// While started: probe the router (session.access, each with a short
// timeout) until it's gone and back: one request at a time, every 3 s
// while it answers, backing off to 15 s while it doesn't. Back, the
// session is gone with the restart: expired(message). stillUp once the
// router still answers after STILL_UP_MS (the restart may not have
// happened); a new start() starts that over.
export class RestartWatch extends Store<{ stillUp: boolean }> {
	expired: (message?: string) => void;
	message: string;
	#probe: Probe;
	#now: () => number;
	#since = 0;

	constructor(ubus: Ubus, expired: (message?: string) => void, message = protect('state', t('sewr.core.restart-watch.restarted', 'The router restarted. Sign in again.')),
		opts: { now?: () => number; stillUpMs?: number } = {}) {
		super({ stillUp: false });
		this.expired = expired;
		this.message = message;
		this.#now = opts.now ?? (() => performance.now());
		const quick = ubus.with({ timeoutMs: RESTART_PROBE_MS });
		const stillUpMs = opts.stillUpMs ?? STILL_UP_MS;
		this.#probe = new Probe(() => quick.call('session', 'access', { scope: 'ubus', object: 'session', function: 'access' }).then(() => {
			if (this.#now() - this.#since > stillUpMs && !this.state.stillUp) this.setState({ stillUp: true });
			return true;
		}, e => {
			if (isSessionGone(e)) this.expired(this.message);
			return false;
		}), ROUTER_BACKOFF);
	}

	start(): void {
		this.#since = this.#now();
		if (this.state.stillUp) this.setState({ stillUp: false });
		this.#probe.start();
	}

	stop(): void {
		this.#probe.stop();
	}
}

export type RestartPhase = 'idle' | 'sending' | 'restarting';

// Restarting the router with a call (send: a reboot, a restore), asked
// first by the page: sending, then restarting (watched, below) until the
// session that went with it asks for a new login; error: why the call
// failed (describe), back to idle. A session gone before is expired().
export class RestartAction extends Store<{ phase: RestartPhase; error?: string }> {
	#send: () => Promise<void>;
	#describe: (e: unknown) => string;
	expired: (message?: string) => void;

	constructor(send: () => Promise<void>, describe: (e: unknown) => string, expired: (message?: string) => void) {
		super({ phase: 'idle' });
		this.#send = send;
		this.#describe = describe;
		this.expired = expired;
	}

	run = async (): Promise<void> => {
		if (this.state.phase !== 'idle') return;
		this.setState({ phase: 'sending' });
		try {
			await this.#send();
			this.setState({ phase: 'restarting' });
		} catch (e) {
			this.setState({ phase: 'idle' });
			if (isSessionGone(e)) return this.expired();
			this.setState({ phase: 'idle', error: this.#describe(e) });
		}
	};

	// the restart is over (signed in again): it can be asked again
	done(): void {
		this.setState({ phase: 'idle' });
	}

	start(): void {}
	stop(): void {}
}

// A restart (RestartAction) and its watch (RestartWatch): phase, error,
// run(), and stillUp once the router still answers long after. Back from
// the restart, the session is gone: onExpired(message).
export function restartActionHook(base: BaseHooks) {
	const useRestartWatch = restartHook(base);
	const { useController, useStore, useLatest } = base;
	return function useRestart(ubus: Ubus, send: () => Promise<void>, describe: (e: unknown) => string, onExpired: (message?: string) => void, message?: string) {
		const expired = useLatest(onExpired);
		const c = useController(() => new RestartAction(send, describe, m => expired.current(m)), [ubus]);
		const s = useStore(c);
		const stillUp = useRestartWatch(ubus, s.phase === 'restarting', m => {
			c.done();
			expired.current(m);
		}, message);
		return { ...s, run: c.run, stillUp };
	};
}

// While active: the router's restart, watched (RestartWatch); true once
// it still answers long after (the restart may not have happened).
export function restartHook({ useCreate, useEffect, useStore }: BaseHooks) {
	return function useRestartWatch(ubus: Ubus, active: boolean, onExpired: (message?: string) => void, message?: string): boolean {
		const c = useCreate(() => new RestartWatch(ubus, onExpired, message), [ubus]);
		c.expired = onExpired;
		if (message) c.message = message;
		useEffect(() => {
			if (!active) return;
			c.start();
			return () => c.stop();
		}, [active, c]);
		return useStore(c).stillUp;
	};
}
