// Outside tools' pending rollbacks (core's external.ts; docs/external-tools.md,
// A, "Showing it") in the pending-changes bar: each as the router said it,
// its countdown drawn each second, no Confirm or Undo (sewr can't), and
// what the bar says instead of Apply while one blocks. Loaded with the
// shell's session code (session-job.tsx), not the first page load: the
// bar only places what this hands it.

import { type ComponentChild } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { type ExternalLine, externalBlocked, externalLines, ExternalRollbacks, externalTick, type ExternalRollbacksOptions, type Ubus, type UserActivity } from '@sewr/core';
import { useStore } from './hooks.ts';

// what the bar shows of them: live, a status region, in the bar's
// live fragment from the start (empty), so what it says first is read;
// node, the lines (none: nothing to show); blocked, said instead of Apply
export interface Outside {
	live: ComponentChild;
	node?: ComponentChild;
	blocked?: string;
}

const secondsSince = (at: number, now: number) => Math.max(0, Math.floor((now - at) / 1000));

// the store's lines as of now, drawn again each second while one counts down
function useLines(store: ExternalRollbacks): ExternalLine[] {
	const s = useStore(store);
	const [now, setNow] = useState(Date.now);
	// a new reply counts from when it came
	useEffect(() => setNow(Date.now()), [s]);
	const at = Math.max(now, s.at);
	const elapsed = secondsSince(s.at, at);
	const ticks = externalTick(s.x, elapsed);
	useEffect(() => {
		if (!ticks) return;
		const t = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(t);
	}, [ticks]);
	return externalLines(s.x, elapsed, at);
}

function OutsideLines({ store }: { store: ExternalRollbacks }) {
	const lines = useLines(store);
	if (!lines.length) return null;
	return <ul class="changes-notes">
		{lines.map(l => {
			const marked = l.tone === 'bad' || l.tone === 'warn';
			return <li key={l.key} class={marked ? 'notice' : 'muted'} data-state={marked ? l.tone : undefined}>{l.text}</li>;
		})}
	</ul>;
}

// What's said: only a line that's new or whose words changed (its
// countdown's step), not all of them again; and what blocks Apply when
// that changes. The text stays until something else is said.
function OutsideLive({ store }: { store: ExternalRollbacks }) {
	const lines = useLines(store);
	const blocked = externalBlocked(store.state.x) ?? '';
	const said = useRef<{ lines: Map<string, string>; blocked: string; text: string }>({ lines: new Map(), blocked: '', text: '' });
	const was = said.current;
	const changed = lines.filter(l => was.lines.get(l.key) !== l.spoken).map(l => l.spoken);
	if (blocked && blocked !== was.blocked) changed.push(blocked);
	said.current = { lines: new Map(lines.map(l => [l.key, l.spoken])), blocked, text: changed.length ? changed.join(' ') : was.text };
	return <p class="sr-only" role="status">{said.current.text}</p>;
}

// Started with the session's other notices (startRouterNotices): sewr
// pending asked for them (core's ExternalRollbacks, polling as it says;
// its start, the first ask, is the caller's). show is told at once (the
// live region), then again only when whether anything shows, or what
// blocks Apply, changes.
export function startOutside(o: { ubus: Ubus; activity: UserActivity; show: (x: Outside | undefined) => void } & Pick<ExternalRollbacksOptions, 'expired' | 'changes'>) {
	const store = new ExternalRollbacks(o.ubus, o.activity, { expired: o.expired, changes: o.changes });
	const live = <OutsideLive store={store} />, node = <OutsideLines store={store} />;
	let said = '';
	let timer: ReturnType<typeof setTimeout> | undefined;
	const update = () => {
		clearTimeout(timer);
		const s = store.state, elapsed = secondsSince(s.at, Date.now());
		const shown = externalLines(s.x, elapsed).length > 0, blocked = externalBlocked(s.x);
		const key = JSON.stringify([shown, blocked]);
		if (key !== said) {
			said = key;
			o.show({ live, ...(shown ? { node } : {}), ...(blocked ? { blocked } : {}) });
		}
		// (an end goes by itself: looked at again each second while it may)
		if (externalTick(s.x, elapsed)) timer = setTimeout(update, 1000);
	};
	const off = store.subscribe(update);
	update();
	return {
		store,
		stop: () => {
			off();
			clearTimeout(timer);
			store.stop();
			o.show(undefined);
		},
	};
}
