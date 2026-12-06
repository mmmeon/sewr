// Focus for confirmations and other questions that show in the page
// (confirm.tsx, the pending-changes bar, signing out during an apply).

import { useEffect, useRef } from 'preact/hooks';

// Keyboard: focus moves into the confirmation (its Cancel) when it shows,
// Escape cancels, and focus goes back to what asked when it closes (if
// that's still on the page and focus hasn't moved elsewhere meanwhile).
// asking: what's asked about (undefined or false: nothing), so a question
// about something else moves focus into the new one
export function useReturnFocus(asking: unknown, into: { current: HTMLElement | null }) {
	const from = useRef<HTMLElement | null>(null);
	useEffect(() => {
		if (asking !== undefined && asking !== false) {
			const active = document.activeElement;
			if (active instanceof HTMLElement && active !== document.body) from.current = active;
			into.current?.focus();
			return;
		}
		const back = from.current;
		from.current = null;
		// focus was in the confirmation, which is gone: it's on the body now
		const lost = !document.activeElement || document.activeElement === document.body;
		if (back?.isConnected && lost) back.focus();
	}, [asking]);
}

// Escape in a confirmation: cancel it
export const escapeCancels = (cancel: () => void) => (e: KeyboardEvent) => {
	if (e.key !== 'Escape') return;
	e.preventDefault();
	e.stopPropagation();
	cancel();
};

// the page's main content, focused (where focus goes when what had it is
// gone: the skip link, the bar after an apply, a form after Save)
export function focusMain(opts?: FocusOptions) {
	const main = document.querySelector<HTMLElement>('main');
	if (!main) return;
	main.tabIndex = -1;
	main.focus(opts);
}

// where a click was, for ConfirmGuard (none from the keyboard: detail 0)
export const where = (e: MouseEvent) => (e.detail > 0 ? { x: e.clientX, y: e.clientY } : undefined);
