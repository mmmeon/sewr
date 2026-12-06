// What the controllers of a page's own actions share (a script started, a
// task saved, a package installed, a key added, a diagnostic run): a
// store started and stopped with the page (stopped, it sets nothing more:
// the page is gone), told by the page what to do when the session is
// gone (on: useController hands the latest in), and calls that say so
// (guard). Its own module: only the pages with such actions load it.

import type { BaseHooks } from './hooks.ts';
import { isSessionGone, Store, type Ubus } from './client.ts';
import { t } from './i18n.ts';

// what the pages with actions of their own say alike
export const NO_OUTPUT = () => t('sewr.core.page-actions.no_output', '(no output)');
export const SAVING = () => t('sewr.core.common.saving', 'Saving…');
export const CANCEL = () => t('sewr.core.common.cancel', 'Cancel');
export const showAllText = (n: number) => t('sewr.core.page-actions.show_all', 'Show all {count}', { count: n });
export const refreshErrorText = (error: string) => t('sewr.core.page-actions.can_t_refresh_the_list', 'Can\'t refresh the list: {error}', { error });

// Seconds since start (performance.now()), ticking every tickMs while
// there's a start: how long something the page started has run (a
// diagnostic). Both clients' hook, made from their own (hooks.ts).
export function elapsedHook({ useState, useEffect }: Pick<BaseHooks, 'useState' | 'useEffect'>) {
	return function useElapsed(start: number | undefined, tickMs = 1000): number {
		const [now, setNow] = useState(() => performance.now());
		useEffect(() => {
			if (start === undefined) return;
			setNow(performance.now());
			const tv = setInterval(() => setNow(performance.now()), tickMs);
			return () => clearInterval(tv);
		}, [start]);
		return start === undefined ? 0 : Math.max(0, (now - start) / 1000);
	};
}

export interface PageOn {
	expired: () => void; // a call found the session gone: sign in again
	open?: (path: string) => void; // a button opens a page of sewr's
}

const nobody: PageOn = { expired: () => {} };

export abstract class PageActions<T extends object, O extends PageOn = PageOn> extends Store<T> {
	on: O;
	protected readonly ubus: Ubus;
	#stopped = false;

	constructor(ubus: Ubus, initial: T, on?: O) {
		super(initial);
		this.ubus = ubus;
		this.on = on ?? (nobody as O);
	}

	start(): void {
		this.#stopped = false;
	}

	stop(): void {
		this.#stopped = true;
	}

	protected get stopped(): boolean {
		return this.#stopped;
	}

	// part of the state, unless the page is gone
	protected set(part: Partial<T>): void {
		if (!this.#stopped) this.patch(part);
	}

	// the session is gone: sign in again (once the page is gone, nothing)
	protected expired(): void {
		if (!this.#stopped) this.on.expired();
	}

	// Runs fn: true if it went through. The session gone: gone's part set
	// and on.expired (once the page is gone, nothing); another error: the
	// part onError makes of it set.
	protected async guard(fn: () => Promise<void>, onError: (e: unknown) => Partial<T>, gone: Partial<T> = {}): Promise<boolean> {
		try {
			await fn();
			return true;
		} catch (e) {
			if (isSessionGone(e)) {
				this.set(gone);
				this.expired();
			} else this.set(onError(e));
			return false;
		}
	}
}
