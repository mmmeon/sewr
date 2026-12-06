// The configs changed outside sewr's Apply, on the Overview (core's
// drift.ts): a card with core's lines and Mark as seen (or Start
// watching, once a watch has stopped), asked first, shown only when
// there's something to say; what came of it in a status line, which
// takes the focus once the button is gone. A chunk of its own: the
// Overview loads it once the access answers say the session may call
// drift. DriftWatch is sewr settings' card: whether sewr watches, and
// Start watching where it never has.

import { DRIFT_ABOUT, DRIFT_SEEN_ASK, DRIFT_START_ASK, driftActionLabel, driftHook, driftSetting, driftView, t, type Ubus } from '@sewr/core';
import { useEffect, useRef } from 'preact/hooks';
import { ConfirmBox, useConfirm } from './confirm.tsx';
import { base } from './hooks.ts';

const useDrift = driftHook(base);

// waiting: an apply is in flight (nothing is offered then)
export function DriftCard({ ubus, onExpired, maySee, waiting }: { ubus: Ubus; onExpired: () => void; maySee: boolean; waiting: boolean }) {
	const { state, seen } = useDrift(ubus, onExpired, true, waiting);
	const v = driftView(state, maySee, waiting, false);
	const confirm = useConfirm<'seen'>();
	const said = useRef<HTMLParagraphElement>(null);
	const failed = useRef<HTMLParagraphElement>(null);
	const acted = useRef(false);
	// once done (or refused), the button may be gone: the focus goes to
	// what's said, or to the error
	useEffect(() => {
		if (!acted.current || state.busy) return;
		acted.current = false;
		(state.error ? failed : said).current?.focus();
	}, [state.busy]);
	// not offered any more (an apply started): the question goes, so it
	// doesn't open again by itself once the apply has ended
	useEffect(() => {
		if (!v?.action && confirm.asking) confirm.cancel();
	}, [v?.action]);
	if (!v) return null;
	const go = (e: MouseEvent) => {
		if (!confirm.accept(e)) return;
		acted.current = true;
		void seen();
	};
	return (
		<section class="card" aria-labelledby="drift-title">
			<h2 id="drift-title">{t('sewr.core.common.config_changes', 'Configuration changes')}</h2>
			{v.lines.map((l, i) => (
				l.tone === 'muted' ? <p key={i} class="muted small">{l.text}</p> : <p key={i} class="notice" data-state="warn">{l.text}</p>
			))}
			<p ref={said} role="status" tabIndex={-1}>{v.note}</p>
			{v.error && <p ref={failed} class="error" role="alert" tabIndex={-1}>{v.error}</p>}
			{v.action && (confirm.asking === 'seen'
				? (
					<ConfirmBox label={driftActionLabel(v.action)} hint={confirm.hint} cancelRef={confirm.cancelRef} onCancel={confirm.cancel} onConfirm={go}
						confirm={driftActionLabel(v.action)} danger={false} disabled={v.busy}>
						<p>{v.action === 'seen' ? DRIFT_SEEN_ASK() : DRIFT_START_ASK()}</p>
					</ConfirmBox>
				)
				: (
					<div class="actions">
						<button type="button" disabled={v.busy} onClick={e => confirm.ask('seen', e)}>{driftActionLabel(v.action)}</button>
					</div>
				))}
		</section>
	);
}

// sewr settings' card: whether sewr watches the configs, and Start
// watching (asked first) where it doesn't
export function DriftWatch({ ubus, onExpired, maySee, waiting }: { ubus: Ubus; onExpired: () => void; maySee: boolean; waiting: boolean }) {
	const { state, seen } = useDrift(ubus, onExpired, true, waiting);
	const v = driftSetting(state, maySee, waiting);
	const confirm = useConfirm<'start'>();
	const said = useRef<HTMLParagraphElement>(null);
	const failed = useRef<HTMLParagraphElement>(null);
	const acted = useRef(false);
	useEffect(() => {
		if (!acted.current || state.busy) return;
		acted.current = false;
		(state.error ? failed : said).current?.focus();
	}, [state.busy]);
	useEffect(() => {
		if (!v.action && confirm.asking) confirm.cancel();
	}, [v.action]);
	// an older sewr without the watch: nothing to say
	if (v.absent) return null;
	const go = (e: MouseEvent) => {
		if (!confirm.accept(e)) return;
		acted.current = true;
		void seen();
	};
	return (
		<section class="card" aria-labelledby="drift-watch-title">
			<h2 id="drift-watch-title">{t('sewr.core.common.config_changes', 'Configuration changes')}</h2>
			<p class="help">{DRIFT_ABOUT()}</p>
			<p>{v.text ?? (v.error ? '' : t('sewr.core.common.checking', 'Checking…'))}</p>
			<p ref={said} role="status" tabIndex={-1}>{v.note}</p>
			{v.error && <p ref={failed} class="error" role="alert" tabIndex={-1}>{v.error}</p>}
			{v.action && (confirm.asking === 'start'
				? (
					<ConfirmBox label={driftActionLabel(v.action)} hint={confirm.hint} cancelRef={confirm.cancelRef} onCancel={confirm.cancel} onConfirm={go}
						confirm={driftActionLabel(v.action)} danger={false} disabled={v.busy}>
						<p>{DRIFT_START_ASK()}</p>
					</ConfirmBox>
				)
				: (
					<div class="actions">
						<button type="button" disabled={v.busy} onClick={e => confirm.ask('start', e)}>{driftActionLabel(v.action)}</button>
					</div>
				))}
		</section>
	);
}
