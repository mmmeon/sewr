// --notices: toast (notices.tsx loads this once a theme asks for it): the
// notices in a corner of the window (a manual popover, over the page and
// out of its layout), each notice as it's raised shown above them for
// TOAST_MS (longer while the pointer or focus is on them): a button that
// opens their details.

import { type Notice, noticeText, t } from '@sewr/core';
import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';

// as base.css colours them (running and info: as text)
const stateOf = (n: Notice) => (n.tone === 'bad' || n.tone === 'warn' || n.tone === 'ok' ? n.tone : undefined);

export const TOAST_MS = 6000;

// the corner the notices take (--notices: toast): a manual popover, shown while it's there
export function Corner({ all, onOpen, children }: { all: Notice[]; onOpen: () => void; children: ComponentChildren }) {
	const ref = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		const el = ref.current;
		try {
			el?.showPopover();
		} catch {
			// no popovers: it stays where it is in the page
		}
		return () => {
			try {
				el?.hidePopover();
			} catch {
				// already hidden
			}
		};
	}, []);
	return <div ref={ref} class="notice-corner" popover="manual"><Toasts all={all} onOpen={onOpen} />{children}</div>;
}

// a notice as it was raised: raised again as something else, it's new again
const raisedAs = (n: Notice) => `${n.id}\n${n.tone}\n${n.title}`;

// the notices raised since the corner appeared (not info), newest first,
// each for TOAST_MS; the time stands still while the pointer or focus is
// on them, and starts again when it leaves
function Toasts({ all, onOpen }: { all: Notice[]; onOpen: () => void }) {
	const seen = useRef(new Set<string>());
	const [shown, setShown] = useState<{ id: string; until: number }[]>([]);
	const [held, setHeld] = useState(false);
	useEffect(() => {
		const now = performance.now();
		const live = new Set(all.map(raisedAs));
		for (const k of seen.current) if (!live.has(k)) seen.current.delete(k);
		const raised = all.filter(n => n.tone !== 'info' && !seen.current.has(raisedAs(n)));
		raised.forEach(n => seen.current.add(raisedAs(n)));
		setShown(s => [
			...raised.map(n => ({ id: n.id, until: now + TOAST_MS })),
			...s.filter(tv => !raised.some(n => n.id === tv.id) && all.some(n => n.id === tv.id)),
		]);
	}, [all]);
	useEffect(() => {
		if (held || !shown.length) return;
		const next = Math.min(...shown.map(tv => tv.until));
		const timer = setTimeout(() => setShown(s => s.filter(tv => tv.until > performance.now())), Math.max(0, next - performance.now()));
		return () => clearTimeout(timer);
	}, [shown, held]);
	const hold = () => setHeld(true);
	const release = () => {
		setHeld(false);
		setShown(s => s.map(tv => ({ ...tv, until: performance.now() + TOAST_MS })));
	};
	const list = shown.map(tv => all.find(n => n.id === tv.id)).filter((n): n is Notice => !!n);
	if (!list.length) return null;
	return (
		<ul class="toasts" aria-label={t('sewr.web.notice-toasts.new_notices', 'New notices')} onPointerEnter={hold} onPointerLeave={release} onFocusIn={hold} onFocusOut={release}>
			{list.map(n => <li key={n.id}>
				<button type="button" class="toast" data-state={stateOf(n)} onClick={onOpen}>{noticeText(n)}</button>
			</li>)}
		</ul>
	);
}
