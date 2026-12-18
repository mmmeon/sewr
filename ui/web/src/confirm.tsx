// Asking before an action that can't be undone: a confirmation whose
// button takes a deliberate click (core's Confirm and ConfirmGuard: not
// the second click of a double click, not at the same spot as the click
// that showed it), in place where it was asked, or in a modal dialog where
// the theme says (--confirm: dialog). Waiting for a restart after one is
// core's RestartWatch (hooks.ts: useRestartWatch).

import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import { escapeCancels, useReturnFocus, where } from './focus.ts';
import { useConfirmState } from './hooks.ts';
import { useSwitch } from './switches.ts';
import { t } from '@sewr/core';

// asking: the key of what's being asked about (one at a time); core's
// Confirm decides, this passes it the clicks and moves focus
export function useConfirm<K = string>() {
	const [c, { asking, hint }] = useConfirmState<K>();
	const cancelRef = useRef<HTMLButtonElement>(null);
	useReturnFocus(asking, cancelRef);
	return {
		asking,
		hint,
		cancelRef,
		// the button that shows the confirmation (again: hides it)
		ask: (key: K, e: MouseEvent) => c.ask(key, performance.now(), where(e)),
		// shows it, or shows it again from this click (no hiding)
		show: (key: K, e: MouseEvent) => c.show(key, performance.now(), where(e)),
		cancel: c.cancel,
		// the confirming click: true if it counts (and the question closes)
		accept: (e: MouseEvent) => c.accept(performance.now(), e.detail, where(e)),
	};
}

// danger: the confirming button is red (default), else a plain one
export function ConfirmBox({ label, strong, hint, cancelRef, onCancel, onConfirm, confirm, disabled, danger = true, children }: {
	label: string; strong?: boolean; hint: boolean; cancelRef: { current: HTMLButtonElement | null }; onCancel: () => void;
	onConfirm: (e: MouseEvent) => void; confirm: string; disabled?: boolean; danger?: boolean; children: ComponentChildren;
}) {
	const dialog = useSwitch('confirm') === 'dialog';
	const box = (
		<div class="confirm" data-state={strong ? 'bad' : 'warn'} role={dialog ? undefined : 'alertdialog'} aria-label={dialog ? undefined : label}
			onKeyDown={escapeCancels(onCancel)}>
			{children}
			<div class="actions">
				{hint && <span class="muted" role="status">{t('sewr.web.confirm.click_again', 'Click again to confirm')}</span>}
				<button ref={cancelRef} type="button" class="secondary" onClick={onCancel}>{t('sewr.web.confirm.cancel', 'Cancel')}</button>
				<button type="button" class={danger ? 'danger' : undefined} disabled={disabled} onClick={onConfirm}>{confirm}</button>
			</div>
		</div>
	);
	return dialog ? <ConfirmDialog label={label} onCancel={onCancel}>{box}</ConfirmDialog> : box;
}

// --confirm: dialog: the same confirmation in a modal dialog (the page
// behind it inert), open while it's shown; Escape cancels; focus goes
// back to what had it before (the button that asked)
function ConfirmDialog({ label, onCancel, children }: { label: string; onCancel: () => void; children: ComponentChildren }) {
	const ref = useRef<HTMLDialogElement>(null);
	useLayoutEffect(() => {
		const d = ref.current;
		const from = document.activeElement;
		if (d && !d.open) d.showModal();
		return () => {
			d?.close();
			if (from instanceof HTMLElement && from.isConnected) from.focus();
		};
	}, []);
	return (
		<dialog ref={ref} class="dialog confirm-dialog" role="alertdialog" aria-label={label} onCancel={e => {
			e.preventDefault();
			onCancel();
		}}>{children}</dialog>
	);
}
