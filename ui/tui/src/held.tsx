// A page opened while another shows: the other stays until the new one is
// ready, then the new one shows in one step, not in stages (its headings,
// "Loading…" under each, then each filled as its reply comes), as the
// web's held-page.tsx does. Ready: no "Loading…" in it (each a Loading,
// which counts itself; one over data kept from an earlier visit doesn't),
// for QUIET_MS (a reply's second round starts in that time); or
// pace.holdMs gone by: then it shows as it is. The new page is drawn all
// the while, out of sight (display none), and has no keys until it shows;
// the last one has none either meanwhile. And "Loading…" itself shows only
// after pace.loadingMs (a blank line until then): one that would show
// for a tenth of a second only flickers.

import { LOADING } from '@sewr/core';
import { Box } from 'ink';
import { Text } from './ink-text.tsx';
import { createContext, type ReactNode, useContext, useEffect, useRef, useState } from 'react';
import { type KeyGate, Keys, useKeys } from './keys.ts';

// (the tests' register.ts sets both 0: a page at once, "Loading…" too)
export const pace = { holdMs: 300, loadingMs: 300 };
const QUIET_MS = 40;

// what a page's Loading lines count themselves with
type Watch = { add: () => () => void };
const LoadingWatch = createContext<Watch | undefined>(undefined);

// "Loading…", after pace.loadingMs; counts: whether it's a page's data on
// its way (not data kept from an earlier visit being read again)
export function Loading({ counts = true }: { counts?: boolean }) {
	const watch = useContext(LoadingWatch);
	const [shown, setShown] = useState(pace.loadingMs <= 0);
	useEffect(() => {
		const off = counts ? watch?.add() : undefined;
		const timer = shown ? undefined : setTimeout(() => setShown(true), pace.loadingMs);
		return () => {
			off?.();
			clearTimeout(timer);
		};
	}, []);
	return <Text dimColor wrap="truncate">{shown ? LOADING() : ' '}</Text>;
}

// a page's Loading lines, as many as are drawn now, told to report
function Watched({ id, report, children }: { id: string; report: (id: string, n: number) => void; children: ReactNode }) {
	const [watch] = useState<Watch>(() => {
		let n = 0;
		return {
			add: () => {
				report(id, ++n);
				return () => report(id, --n);
			},
		};
	});
	return <LoadingWatch.Provider value={watch}>{children}</LoadingWatch.Provider>;
}

// at: the page's address (a new one, a new page); hold: whether to keep
// the last page for it (not for a search result's setting, which is gone
// to once its page shows it)
export function HeldView({ at, hold, children }: { at: string; hold: boolean; children: ReactNode }) {
	const [front, setFront] = useState(at);
	const holding = front !== at && hold && pace.holdMs > 0;
	// the shown page as last drawn, drawn on while the next one loads
	const shown = useRef(children);
	if (!holding) shown.current = children;
	const held = useRef(holding);
	held.current = holding;

	// the pages' keys: the shell's gate's, none while a page is held for
	const keys = useKeys();
	const outer = useRef(keys.gate);
	outer.current = keys.gate;
	const [gate] = useState<KeyGate>(() => ({
		get modal() { return outer.current.modal || held.current; },
		set modal(_) {},
		get captured() { return outer.current.captured; },
		set captured(v) { outer.current.captured = v; },
	}));

	const counts = useRef(new Map<string, number>());
	const changed = useRef<() => void>(undefined);
	const [report] = useState(() => (id: string, n: number) => {
		counts.current.set(id, n);
		changed.current?.();
	});

	// (after the new page's first effects: its Loading lines counted)
	useEffect(() => {
		if (!holding) {
			if (front !== at) setFront(at);
			return;
		}
		let quiet: ReturnType<typeof setTimeout> | undefined;
		const ready = () => !counts.current.get(at);
		const check = () => {
			clearTimeout(quiet);
			if (ready()) quiet = setTimeout(() => ready() && setFront(at), QUIET_MS);
		};
		changed.current = check;
		const deadline = setTimeout(() => setFront(at), pace.holdMs);
		check();
		return () => {
			changed.current = undefined;
			clearTimeout(quiet);
			clearTimeout(deadline);
		};
	}, [at, holding]);

	// each page in the same frame, keyed: the next one's is kept as it's
	// shown, not made again
	const page = (id: string, node: ReactNode, hidden: boolean) => (
		<Box key={id} flexDirection="column" display={hidden ? 'none' : 'flex'}>
			<Keys.Provider value={{ ...keys, gate }}>
				<Watched id={id} report={report}>{node}</Watched>
			</Keys.Provider>
		</Box>
	);
	return (
		<Box flexDirection="column">
			{holding && page(front, shown.current, false)}
			{page(at, children, holding)}
		</Box>
	);
}
