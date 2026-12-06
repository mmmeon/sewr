// Outside tools' pending rollbacks (core's external.ts; docs/external-tools.md,
// A, "Showing it") in the terminal: each a notice on the notice line, as
// the router said it, its countdown first and drawn each second (a
// dismissal lasts as long as that tool's run is shown); no key confirms or
// undoes one (sewr can't). What the bar says instead of offering Apply
// while one blocks is the hook's answer.

import { type ExternalRollbacks, type ExternalRollbacksState, externalBlocked, externalTick, type Notices, sayExternal, Store } from '@sewr/core';
import { useEffect, useState } from 'react';
import { useStore } from './hooks.ts';

const none = new Store<ExternalRollbacksState>({ at: 0 });

// The notices of the session's outside rollbacks (store: none without
// sewr pending's grant), raised again each second while one counts down
// and cleared once gone; what blocks Apply (undefined: nothing, as far as
// the last reply said).
export function useOutside(store: ExternalRollbacks | undefined, notices: Notices): string | undefined {
	const s = useStore(store ?? none);
	const [now, setNow] = useState(Date.now);
	// a new reply counts from when it came
	useEffect(() => setNow(Date.now()), [s]);
	const at = Math.max(now, s.at);
	const elapsed = Math.max(0, Math.floor((at - s.at) / 1000));
	const ticks = externalTick(s.x, elapsed);
	useEffect(() => {
		if (!ticks) return;
		const t = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(t);
	}, [ticks]);
	useEffect(() => sayExternal(notices, s.x, elapsed, at), [s, elapsed]);
	// (gone with the session's store)
	useEffect(() => () => sayExternal(notices, undefined, 0), [store, notices]);
	return externalBlocked(s.x);
}
