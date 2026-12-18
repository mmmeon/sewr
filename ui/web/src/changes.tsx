// The pending-changes bar: staged UCI changes (review, revert, apply) and
// the state of an apply, with the countdown to the router's rollback.

import {
	APPLY_HELD, applyHeld, secondsLeftText, keepOfferedText, type ApplyMessage, type BarPart, BAR_HINT_MS, DismissApplied, type Changes, type ChangesState, failedChunk, finished, spokenMessage,
	around, CHANGE_LIST_UNAVAILABLE, type HealthAsk, type HealthSample, KEEP_CLICK_MS, LazyImport, type NetworkSite, notesUnavailable, protect, RISK, type Ubus, type UciChanges, unappliedText, WEB_CLIENT,
} from '@sewr/core';
import type { ComponentChild } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { escapeCancels, focusMain, useReturnFocus, where } from './focus.ts';
import { useConfirmState, useController, useSecondsLeft, useStore } from './hooks.ts';
import { t } from '@sewr/core';

type Notes = typeof import('./apply-notes.ts');

// What applying does (apply-notes.ts, also where this page reaches the
// router: the shell's site), loaded once wanted (the bar shows)
// while the router answers: undefined while it loads, null if it couldn't
// be loaded (tried again when the bar shows again, or the router answers
// again). A browser keeps a module that failed as failed (import() again
// fails at once, asking nothing), so a try after a failure asks for the
// same file at another address (?retry=n, which the worker passes on;
// only the notes' own chunk: a dependency named as failed stays failed).
let failed: string | undefined;
let tries = 0;
export const applyNotesCode = new LazyImport<Notes>(async () => {
	try {
		return failed ? await import(/* @vite-ignore */ `${failed}?retry=${++tries}`) as Notes : await import('./apply-notes.ts');
	} catch (e) {
		failed ??= failedChunk(e, 'apply-notes');
		throw e;
	}
});
// the list's text, likewise: loaded when the list is first opened, tried
// again (at another address) each time it's opened after a failure
let listFailed: string | undefined;
let listTries = 0;
const changeTextCode = new LazyImport<typeof import('./change-text.ts')>(async () => {
	try {
		return listFailed ? await import(/* @vite-ignore */ `${listFailed}?retry=${++listTries}`) : await import('./change-text.ts');
	} catch (e) {
		listFailed ??= failedChunk(e, 'change-text');
		throw e;
	}
});

// The router's health around an apply (core's health.ts, the shell's
// Changes' health), with the notes' code: loaded by the time anything is
// applied; nothing checked if it couldn't be
export async function sampleHealth(ubus: Ubus, ask: HealthAsk): Promise<HealthSample> {
	await applyNotesCode.want();
	return applyNotesCode.state?.sampleHealth(ubus, ask) ?? { checks: {} };
}

// (again: tried again when it changes, after a failure)
function useNotes(wanted: boolean, reachable: boolean, again: boolean) {
	useEffect(() => {
		if (wanted && reachable) void applyNotesCode.want();
	}, [wanted, reachable, again]);
	return useStore(applyNotesCode);
}

// this page at another address of the router
const addressURL = (address: string) =>
	`${location.protocol}//${address.includes(':') ? `[${address}]` : address}${location.port ? `:${location.port}` : ''}${location.pathname}`;

// editing: the page has edits that aren't saved; Apply waits for them to be
// saved (or reset), so it never looks as if they were applied too
// risk: settings changed on the router since changes were staged for
// anonymous sections, so they may apply to other entries: Apply says so
// beforeApply: false to hold the apply (e.g. to show the risk first);
// readOnly: another tab edits settings, so no actions here; unchecked: the
// check before applying can't keep its snapshots (browser storage);
// onCheck: run the check again (after "couldn't check"); site: where this
// page reaches the router, for what network changes do to it, and what
// the checks before applying read; reachable: whether the router answers;
// outside: outside tools' pending rollbacks (outside.tsx): their live
// region, their lines, and what Apply is described by (it does nothing)
// while one blocks it
export function ChangesBar({ changes, state, editing, risk, beforeApply, readOnly, unchecked, onCheck, site, reachable = true, outside }: {
	changes: Changes; state: ChangesState; editing?: boolean; risk?: 'changed' | 'unchecked'; beforeApply?: () => Promise<boolean>;
	readOnly?: boolean; unchecked?: boolean; onCheck?: () => Promise<unknown>; site?: NetworkSite; reachable?: boolean;
	outside?: { live: ComponentChild; node?: ComponentChild; blocked?: string };
}) {
	const [review, setReview] = useState(false);
	const listCode = useStore(changeTextCode);
	useEffect(() => {
		if (review) void changeTextCode.want();
	}, [review]);
	const [busy, setBusy] = useState(false);
	// Asked to apply despite the warning: the confirmation shows above the
	// bar (nothing in the bar moves, so it can't be where "Apply anyway…"
	// was), focus on its Cancel, and only a deliberate click on "Yes" counts
	// (ConfirmGuard: not too soon, not a double click, not where the click
	// that showed it was), once; "click again" shows for a moment.
	const [sureAsk, { asking, hint }] = useConfirmState<true>(BAR_HINT_MS);
	const sure = asking === true;
	const cancel = useRef<HTMLButtonElement>(null);
	const a = state.apply;
	// What applying does, and what's said about an apply (the notes' code):
	// wanted while something is staged or an apply shows (nothing staged,
	// nothing applying: no notes wanted), tried again as an apply begins
	// or ends after it failed. A bar with nothing else in it waits for it
	// (hidden, below).
	const notesCode = useNotes(state.count > 0 || a.phase !== 'idle', reachable, a.phase !== 'idle');
	useEffect(() => sureAsk.cancel(), [risk, state.count]);
	useEffect(() => {
		if (a.phase !== 'idle') sureAsk.cancel();
	}, [a.phase]);
	useReturnFocus(sure, cancel);
	// the last click on Apply (or Apply anyway…): an apply that finds
	// another one waiting brings up the offer to keep that one
	const lastApply = useRef<{ t: number; at?: { x: number; y: number } }>(undefined);
	const clicked = (e: MouseEvent) => lastApply.current = { t: performance.now(), at: where(e) };
	const left = useSecondsLeft(a.phase === 'confirming' ? a.deadline : undefined);
	// edits made or saved while Apply's check ran (the form stays open):
	// not applied, and said so until the next apply, or the bar goes
	const [held, setHeld] = useState(false);
	const editingNow = useRef(editing);
	editingNow.current = editing;
	// what was staged as Apply was asked (staged), once its check (or the
	// confirmation) is done: not if that's no longer what would be applied
	const applyAsked = (staged: UciChanges) => {
		if (applyHeld(staged, changes.state, !!editingNow.current)) setHeld(true);
		else void changes.apply();
	};
	const sureOf = useRef<UciChanges>({});
	const askSure = (e: MouseEvent) => {
		clicked(e);
		setHeld(false);
		sureOf.current = changes.state.changes;
		sureAsk.ask(true, performance.now(), where(e));
	};
	const applyAnyway = (e: MouseEvent) => {
		clicked(e);
		if (!sureAsk.accept(performance.now(), e.detail, where(e))) return;
		setReview(false);
		applyAsked(sureOf.current);
	};

	// Another session's apply this session may keep (only in the tab that
	// edits): offered above the bar, never where Apply was, and guarded
	// like "apply anyway": not too soon, not a double click, not near the
	// Apply click that brought it up. Keeping takes the offer's token, so
	// another apply that took its place isn't kept.
	// (once the bar shows: not while it waits for the notes' code)
	const offer = a.phase === 'confirming' && a.keep === 'offered' && !readOnly && notesCode !== undefined ? a.token : undefined;
	// the question to keep them, the countdown drawn strong (as the bar's own)
	const [offerBefore, offerLeft, offerAfter] = around(seconds => keepOfferedText(WEB_CLIENT, seconds), secondsLeftText(left));
	const [keepAsk, { hint: keepHint }] = useConfirmState<string>(BAR_HINT_MS);
	useEffect(() => {
		if (!offer) return keepAsk.cancel();
		const c = lastApply.current;
		keepAsk.show(offer, performance.now(), c && performance.now() - c.t < KEEP_CLICK_MS ? c.at : undefined);
	}, [offer]);
	const keep = (e: MouseEvent) => {
		if (offer && keepAsk.accept(performance.now(), e.detail, where(e))) void changes.keep(offer);
	};

	// what's said about an apply under way or just ended (core's wording,
	// in the notes' code; the bar waits for it, below): if that couldn't
	// be loaded, that it couldn't, or what made the apply fail
	const unloaded = a.phase !== 'idle' && notesCode === null && (a.phase === 'failed' ? a.message : notesUnavailable(changes.timeout).text);
	const said: ApplyMessage | undefined = unloaded ? { parts: [unloaded], ...(a.phase === 'failed' ? { error: true } : {}), ...(finished(a) ? { done: true } : {}) }
		: notesCode?.applyMessage(a, state.count, left, { client: WEB_CLIENT, offered: !!offer, health: notesCode });

	// This session's apply, asked about (core's health.ts): something that
	// worked before doesn't since ("Keep anyway"), or another tab applied it
	// and checks it ("Keep the changes"). Kept only by a deliberate click,
	// guarded as the offer is; Undo now stays where it was. A tab that
	// doesn't edit settings only says where it's kept or undone.
	const askingOwn = a.phase === 'confirming' && a.own && !!a.asking;
	// (while the router doesn't answer, the line goes: the buttons keep
	// what it said)
	const lastStopped = useRef(false);
	if (!askingOwn) lastStopped.current = false;
	else if (!(a.phase === 'confirming' && a.unreachable)) lastStopped.current = !!said?.health?.warn;
	const stopped = askingOwn && lastStopped.current;
	const [keepOwn, { hint: keepOwnHint }] = useConfirmState<true>(BAR_HINT_MS);
	useEffect(() => (askingOwn && !readOnly ? keepOwn.show(true, performance.now()) : keepOwn.cancel()), [askingOwn, readOnly]);
	const keepAnyway = (e: MouseEvent) => {
		if (!keepOwn.accept(performance.now(), e.detail, where(e))) return;
		// asked again, should keeping not go through
		keepOwn.show(true, performance.now());
		void changes.confirm();
	};

	// a good result needs no click
	useController(() => new DismissApplied(changes), [changes]);

	const hidden = (a.phase === 'idle' || notesCode === undefined) && state.count === 0 && !state.error && !outside?.node;
	// While an outside tool's rollback blocks it, Apply stays (focus too)
	// but does nothing, described by what blocks it, said beside it
	const blocked = outside?.blocked;
	const why = blocked && <span id="outside-blocked" class="notice" data-state="warn">{blocked}</span>;
	const block = blocked ? { 'aria-disabled': true, 'aria-describedby': 'outside-blocked' } : {};
	useEffect(() => setHeld(false), [hidden, a.phase]);
	// the bar's height, so what's scrolled to (a field, Save) isn't under it
	const bar = useRef<HTMLElement>(null);
	useEffect(() => {
		const el = bar.current, root = document.documentElement;
		if (!el || typeof ResizeObserver === 'undefined') return;
		const ro = new ResizeObserver(() => root.style.setProperty('--bar-height', `${el.offsetHeight}px`));
		ro.observe(el);
		return () => {
			ro.disconnect();
			root.style.removeProperty('--bar-height');
		};
	}, [hidden]);
	// focus in the bar when it goes (reverted, applied): to the page's main
	// content rather than lost to the document
	const focused = useRef(false);
	useEffect(() => {
		if (!hidden || !focused.current) return;
		focused.current = false;
		if (document.activeElement && document.activeElement !== document.body) return;
		focusMain({ preventScroll: true });
	}, [hidden]);
	// the live region stays on the page, also while the bar is hidden, so
	// its first message (a Save staged a change) is read too
	// what the checks after applying found, in a region of its own: said
	// when it changes, not with each step of the countdown
	const healthSaid = !hidden ? said?.health?.text ?? '' : '';
	const spoken = hidden || (a.phase !== 'idle' && notesCode === undefined) ? ''
		: spokenMessage(notesCode ? notesCode.applyMessage(a, state.count, left, { client: WEB_CLIENT, offered: !!offer }) : said, state.count);
	const live = <><p class="sr-only" role="status">{spoken}</p>
		<p class="sr-only" role="status">{healthSaid}</p>{outside?.live}</>;
	if (hidden) return <>{live}</>; // a fragment both ways: the same <p>s stay
	// what applying does (to Wi-Fi devices, this page's connection, ...);
	// Apply waits for it (a moment: it loads when the bar shows)
	const notes = notesCode === null ? [notesUnavailable(changes.timeout)] : notesCode ? notesCode.applyNotes(state.changes, changes.timeout, site,
		{ protocol: location.protocol, host: location.hostname.includes(':') ? `[${location.hostname}]` : location.hostname, pathname: location.pathname }, WEB_CLIENT) : [];
	// every finding of the checks before applying, for the review (the bar
	// shows the first few, none while the review is open: it has them all)
	const findings = notesCode ? notesCode.preflightFindings(state.changes, site?.preflight) : [];
	const noNotes = notesCode === undefined;

	const run = (fn: () => Promise<void>) => async () => {
		setBusy(true);
		try {
			await fn();
		} finally {
			setBusy(false);
		}
	};
	const revert = run(async () => {
		await changes.revert();
		setReview(false);
	});
	// the apply's own state says when it's under way: a finished one's call
	// can still be winding down (an undo during the holdoff)
	const apply = async (e: MouseEvent) => {
		clicked(e);
		setReview(false);
		setHeld(false);
		setBusy(true);
		const staged = changes.state.changes;
		const go = !beforeApply || await beforeApply();
		setBusy(false);
		if (go) applyAsked(staged);
	};

	const ok = <div class="actions"><button class="link" onClick={() => changes.dismiss()}>{t('sewr.web.changes.ok', 'OK')}</button></div>;
	let body;
	switch (a.phase) {
		case 'idle': {
			// (only an outside tool's rollback to show)
			if (!state.count) break;
			const lines = notes.filter(n => !review || !n.id);
			body = <>
				<p>
					{unappliedText(state.count)}
					{editing && <span class="muted" role="status"> · {t('sewr.core.common.save_or_reset', 'save or reset this page\'s edits to apply')}</span>}
					{readOnly && <span class="muted"> · {protect('state', t('sewr.web.changes.applied_elsewhere', 'applied or reverted in the tab that edits settings'))}</span>}
				</p>
				{(lines.length > 0 || risk || held || unchecked) && <ul class="changes-notes">
					{lines.map(n => <li key={n.id ?? n.text} class={n.warn ? 'notice' : 'muted'} data-state={n.warn ? 'warn' : undefined}>
						{n.text}
						{n.address && <> <a href={addressURL(n.address)} target="_blank" rel="noopener">{t('sewr.web.changes.open', 'Open {url}', { url: addressURL(n.address) })}</a></>}
					</li>)}
					{risk && <li class="notice" data-state="warn">{RISK[risk]}</li>}
					{held && <li class="notice" data-state="warn" role="status">{APPLY_HELD()}</li>}
					{unchecked && <li class="notice" data-state="warn">{t('sewr.core.views.changes.unchecked_apply', 'What the changes were saved against couldn\'t be kept, so applying can\'t check that nothing changed since.')}</li>}
				</ul>}
				<div class="actions">
					{(risk !== 'changed' || readOnly || review) && <button class="link" aria-expanded={review} onClick={() => setReview(r => !r)}>{review ? t('sewr.core.common.hide', 'Hide') : t('sewr.web.changes.review', 'Review')}</button>}
					{!readOnly && !risk && <>
						<button class="secondary" disabled={busy || state.staging} onClick={revert}>{t('sewr.core.common.revert', 'Revert')}</button>
						<button {...block} disabled={!blocked && (busy || state.staging || editing || noNotes)} onClick={blocked ? undefined : apply}>{t('sewr.web.changes.apply', 'Apply')}</button>
						{why}
					</>}
					{/* the warning's way forward is reviewing; applying anyway takes a second, deliberate step */}
					{!readOnly && risk && <>
						<button class="link" {...block} aria-expanded={sure} disabled={!blocked && (busy || state.staging || editing || noNotes)} onClick={blocked ? undefined : askSure}>{t('sewr.core.common.apply_anyway', 'Apply anyway')}…</button>
						{why}
						<button class="secondary" disabled={busy || state.staging} onClick={revert}>{t('sewr.core.common.revert', 'Revert')}</button>
						{risk === 'unchecked' && onCheck
							? <button disabled={busy} onClick={run(async () => void await onCheck())}>{t('sewr.core.common.check_again', 'Check again')}</button>
							: <button disabled={busy} onClick={() => setReview(true)}>{t('sewr.web.changes.review_changes', 'Review changes')}</button>}
					</>}
				</div>
			</>;
			break;
		}
		default:
			body = <>
				<p class={said?.error ? 'error' : undefined} data-state={said?.error ? 'bad' : undefined}>
					<BarText parts={said?.parts ?? []} />
					{askingOwn && readOnly && <span class="muted"> · {t('sewr.web.changes.kept_elsewhere', 'kept or undone in the tab that edits settings')}</span>}
				</p>
				{said?.health && <ul class="changes-notes">
					<li class={said.health.warn ? 'notice' : 'muted'} data-state={said.health.warn ? 'warn' : undefined}>{said.health.text}</li>
				</ul>}
				{a.phase === 'confirming' && a.own && !readOnly && <div class="actions">
					{askingOwn && <>
						{keepOwnHint && <span class="muted" role="status">{t('sewr.web.changes.click_again_to_keep_them', 'Click again to keep them')}</span>}
						<button class={stopped ? 'danger' : undefined} onClick={keepAnyway}>{stopped ? protect('confirm', t('sewr.web.changes.keep_anyway', 'Keep anyway')) : protect('confirm', t('sewr.core.views.changes.keep_the_changes', 'Keep the changes'))}</button>
					</>}
					{/* (the way forward when something stopped working) */}
					<button class={stopped ? undefined : 'secondary'} onClick={() => void changes.rollback()}>{protect('confirm', t('sewr.core.views.changes.undo_now', 'Undo now'))}</button>
				</div>}
				{said?.done && ok}
			</>;
	}

	return (
		<>{live}<section ref={bar} class="changes" data-phase={a.phase} aria-label={t('sewr.web.changes.pending_changes', 'Pending changes')}
			onFocusIn={() => (focused.current = true)} onFocusOut={e => {
				// to somewhere else on the page (not the bar's buttons going away)
				if (e.relatedTarget && !bar.current?.contains(e.relatedTarget as Node)) focused.current = false;
			}}>
			{!readOnly && risk && sure && !blocked && a.phase === 'idle' && <div class="confirm" data-state="bad" role="alertdialog" aria-label={t('sewr.core.common.apply_anyway', 'Apply anyway')} onKeyDown={escapeCancels(sureAsk.cancel)}>
				<p>{t('sewr.core.common.apply_them_anyway', 'Apply them anyway? Some may change other entries than you meant.')}</p>
				<div class="actions">
					{hint && <span class="muted" role="status">{t('sewr.web.confirm.click_again', 'Click again to confirm')}</span>}
					<button ref={cancel} class="secondary" onClick={sureAsk.cancel}>{t('sewr.web.confirm.cancel', 'Cancel')}</button>
					<button class="danger" disabled={busy || state.staging || editing} onClick={applyAnyway}>{t('sewr.web.changes.yes_apply_anyway', 'Yes, apply anyway')}</button>
				</div>
			</div>}
			{offer && <div class="confirm" data-state="warn" role="alertdialog" aria-label={t('sewr.web.changes.keep_changes_from_another_session', 'Keep changes from another session')}>
				<p>{offerBefore}<strong class="countdown">{offerLeft}</strong>{offerAfter}</p>
				<div class="actions">
					{keepHint && <span class="muted" role="status">{t('sewr.web.changes.click_again_to_keep_them', 'Click again to keep them')}</span>}
					<button class="secondary" onClick={keep}>{t('sewr.core.common.keep_changes', 'Keep these changes')}</button>
				</div>
			</div>}
			{state.error && <p class="error" data-state="bad" role="alert">{state.error}</p>}
			{outside?.node}
			<div class="changes-row">{body}</div>
			{review && a.phase === 'idle' && listCode === null && <p class="error" data-state="bad" role="alert">{CHANGE_LIST_UNAVAILABLE()}</p>}
			{review && a.phase === 'idle' && listCode && <ul class="items change-list mono">
				{Object.entries(state.changes).flatMap(([config, list]) =>
					list.map((c, i) => <li key={`${config}${i}`}>{listCode.describeChange(config, c)}</li>))}
			</ul>}
			{review && a.phase === 'idle' && findings.length > 0 && <ul class="items change-list" aria-label={t('sewr.web.changes.what_the_staged_settings_get', 'What the staged settings get wrong')}>
				{findings.map(f => <li key={f.id} class={f.severity === 'problem' ? 'notice' : 'muted'} data-state={f.severity === 'problem' ? 'warn' : undefined}>{f.text}</li>)}
			</ul>}
		</section></>
	);
}

// the bar's words, the countdown strong and asides muted
export function BarText({ parts }: { parts: BarPart[] }) {
	return <>{parts.map((p, i) => (typeof p === 'string' ? p
		: 'seconds' in p ? <strong key={i} class="countdown">{secondsLeftText(p.seconds)}</strong>
		: <span key={i} class="muted">{p.aside}</span>))}</>;
}
