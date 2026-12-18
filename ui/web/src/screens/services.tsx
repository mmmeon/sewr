// Startup: the init scripts, whether each starts at boot and runs now,
// their start and stop order (by name or as they start), and starting,
// stopping, restarting, reloading, enabling and disabling one at once
// (rpcd's rc object). Asked first where it matters; strongly where it
// can cut this page off or keep the router from coming up. The order
// changed where the script's lines can change (asked first for what the
// router needs to come up), the package's set back, and the package's new
// script (NAME.apk-new) put in place. Then
// /etc/rc.local, edited and saved (private-sewr-secret-rclocal's grant). What it says
// and the actions are core's (views/services.ts), as in the terminal.

import {
	actionLabel, changeOrderLabel, loadServices, ORDER_KEPT_NOTE, ORDER_WORDS, type OrderDraft, orderDraftView, orderLoadErrorText,
	orderView, type ScriptOrder, StartupOrder, type Service, type ServiceAction, serviceActionQuestion, ServiceActions, serviceActions, serviceError, servicesAccess,
	pageTitle, RC_LOCAL_INTRO, RC_LOCAL_TITLE, RC_LOCAL_UNREADABLE, RC_LOCAL_WORDS, RcLocalEditor, rcLocalLoadErrorText, rcLocalTooLongText, rcLocalView,
	refreshErrorText, SERVICE_SORTS, type ServiceSort, SERVICES_LIST, servicesLoadErrorText, serviceStateView, SORT_LABEL, sortServices, STARTUP_NOTE,
	STARTUP_ORDER_NOTE, type Ubus,
} from '@sewr/core';
import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { ConfirmBox, useConfirm } from '../confirm.tsx';
import type { ScreenProps } from '../pages.ts';
import { Dot, Loading, PagePending } from '../parts.tsx';
import { useController, useLoad, useStore } from '../hooks.ts';
import { useAccess } from '../screen-hooks.ts';
import { ExtrasInline, ExtrasNotes, useExtras } from '../extras.tsx';
import { t } from '@sewr/core';

const CHECKS = Object.values(servicesAccess);
const key = (name: string, action: ServiceAction) => `${name}:${action}`;

export default function ServicesScreen(props: ScreenProps) {
	const { ubus, onExpired, client, changes } = props;
	const { apply } = useStore(changes);
	const access = useAccess(ubus, CHECKS, onExpired);
	const { data: list, error: loadError, reload: load, stale } = useLoad(() => loadServices(ubus), serviceError, onExpired, true, [ubus], { session: ubus, key: 'services' });
	const actions = useController(() => new ServiceActions(ubus), [ubus], { expired: onExpired, done: load });
	const { busy, result } = useStore(actions);
	const confirm = useConfirm<string>();
	const order = useController(() => new StartupOrder(ubus, client), [ubus, client], { expired: onExpired, done: load });
	const os = useStore(order);
	const orderConfirm = useConfirm<string>();
	const [sort, setSort] = useState<ServiceSort>('name');
	const sortId = useId();

	const canAct = access.may(servicesAccess.init);
	const canOrder = access.may(servicesAccess.order);
	const canSetOrder = access.may(servicesAccess.setOrder);
	const canUseNew = access.may(servicesAccess.useNewScript);
	useEffect(() => {
		if (canOrder) void order.load();
	}, [order, canOrder]);
	const anyBusy = !!busy || !!os.busy;
	useEffect(() => {
		if (!os.draft && orderConfirm.asking?.endsWith(':order')) orderConfirm.cancel();
	}, [os.draft]);
	// the form gone (saved or cancelled) and the list read again: focus
	// back on the Change order that opened it, if it was in the form
	const changeFrom = useRef<HTMLButtonElement | null>(null);
	useEffect(() => {
		const b = changeFrom.current;
		if (os.draft || os.busy || !b) return;
		changeFrom.current = null;
		if (b.isConnected && (!document.activeElement || document.activeElement === document.body)) b.focus();
	}, [os.draft, os.busy]);
	const extras = useExtras(props, SERVICES_LIST, list?.map(s => ({ service: s.name })), { done: () => void load() });

	const click = (s: Service, action: ServiceAction) => (e: MouseEvent) => {
		if (serviceActionQuestion(s.name, action, client, apply)) return confirm.ask(key(s.name, action), e);
		confirm.cancel();
		void actions.run(s.name, action);
	};

	if (loadError && !list) return <main class="page"><p class="error" data-state="bad" role="alert">{servicesLoadErrorText(loadError)} <button class="link" onClick={() => void load()}>{t('sewr.core.common.retry', 'Retry')}</button></p></main>;
	if (!list || !access.known) return <PagePending title={pageTitle('/services')} />;
	return (
		<main class="page" aria-busy={stale || undefined}>
			<section class="card">
				<h2>{pageTitle('/services')}</h2>
				<p class="muted">{STARTUP_NOTE()}</p>
				{loadError && <p class="error" data-state="bad" role="alert">{refreshErrorText(loadError)}</p>}
				{os.loadError && <p class="error" data-state="bad" role="alert">{orderLoadErrorText(os.loadError)}</p>}
				<div class="field">
					<label for={sortId}>{SORT_LABEL()}</label>
					<select id={sortId} value={sort} onChange={e => setSort((e.target as HTMLSelectElement).value as ServiceSort)}>
						{SERVICE_SORTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
					</select>
				</div>
				<ul class="items" aria-label={t('sewr.web.screens.services.init_scripts', 'Init scripts')}>
					{sortServices(list, sort).map(s => {
						const asking = list && confirm.asking?.startsWith(`${s.name}:`) ? confirm.asking.slice(s.name.length + 1) as ServiceAction : undefined;
						const q = asking && serviceActionQuestion(s.name, asking, client, apply);
						const state = serviceStateView(s);
						const o = os.orders?.[s.name];
						const ov = orderView(s, o);
						const said = os.result?.name === s.name ? os.result : undefined;
						const working = os.busy?.name === s.name ? os.busy.work : undefined;
						return (
							<li key={s.name}>
								<div class="item-head">
									<strong class="mono">{s.name}</strong>
									<span class="service-state">
										{state.running && <><Dot tone={state.running.tone} label={state.running.label} />
											<span class="muted small">{state.running.text}</span></>}
										<span class={`small ${state.enabled ? '' : 'muted'}`} data-state={state.enabled ? undefined : 'disabled'}>{state.boot}</span>
										{state.order && <span class="muted small mono">{state.order}</span>}
									</span>
									{(canAct || canSetOrder) && <div class="item-actions">
										{canAct && serviceActions(s).map(a => (
											<button key={a} type="button" class="link" disabled={anyBusy} aria-expanded={serviceActionQuestion(s.name, a, client, apply) ? asking === a : undefined}
												aria-label={`${actionLabel[a]} ${s.name}`} onClick={click(s, a)}>
												{busy?.name === s.name && busy.action === a ? `${actionLabel[a]}…` : actionLabel[a]}
											</button>
										))}
										{canSetOrder && ov.editable && <button type="button" class="link" disabled={anyBusy || !!os.draft} aria-label={changeOrderLabel(s.name)}
											onClick={e => {
												changeFrom.current = e.currentTarget;
												order.edit(s);
											}}>{ORDER_WORDS.change}</button>}
									</div>}
								</div>
								{asking && q && <ConfirmBox label={q.label} strong={q.strong} hint={confirm.hint} cancelRef={confirm.cancelRef}
									onCancel={confirm.cancel} onConfirm={e => confirm.accept(e) && void actions.run(s.name, asking)} confirm={q.label} disabled={anyBusy}>
									<p><strong>{q.ask}</strong> {q.detail}</p>
								</ConfirmBox>}
								{o && os.draft?.name === s.name && <OrderForm s={s} o={o} draft={os.draft} order={order} busy={anyBusy} saving={working === 'order'}
									confirm={orderConfirm} />}
								{ov.package && <p class="muted small">{ov.package.text}{canSetOrder && <> <button type="button" class="link" disabled={anyBusy || !!os.draft}
									onClick={() => void order.setBack(s)}>{working === 'back' ? `${ORDER_WORDS.setBack}…` : ORDER_WORDS.setBack}</button></>}</p>}
								{ov.pending && <NewScript s={s} text={ov.pending} order={order} canUse={canUseNew} busy={anyBusy || !!os.draft} working={working} confirm={orderConfirm} />}
								{said && <p class={said.ok ? 'muted small' : 'error'} data-state={said.ok ? 'ok' : 'bad'} role={said.ok ? 'status' : 'alert'}>{said.text}</p>}
								{result?.name === s.name && <p class={result.ok ? 'muted small' : 'error'} data-state={result.ok ? 'ok' : 'bad'} role={result.ok ? 'status' : 'alert'}>{result.text}</p>}
								<ExtrasInline extras={extras} row={{ service: s.name }} />
							</li>
						);
					})}
				</ul>
				<ExtrasNotes extras={extras} />
				{STARTUP_ORDER_NOTE() && <p class="muted small">{STARTUP_ORDER_NOTE()}</p>}
			</section>
			{access.may(servicesAccess.rcLocal) && <RcLocalCard ubus={ubus} onExpired={onExpired} canWrite={access.may(servicesAccess.setRcLocal)} />}
		</main>
	);
}

// a script's new order: the numbers whose line can change (the first
// focused), what keeps it, Save (asked first where core says so: Enter
// asks too, and only the question's yes saves such a change) and Cancel
function OrderForm({ s, o, draft, order, busy, saving, confirm }: {
	s: Service; o: ScriptOrder; draft: OrderDraft; order: StartupOrder; busy: boolean; saving: boolean; confirm: ReturnType<typeof useConfirm<string>>;
}) {
	const id = useId();
	const first = useRef<HTMLInputElement>(null);
	useEffect(() => first.current?.focus(), []);
	const v = orderDraftView(s, o, draft);
	const q = order.question(s);
	// the question as asked: its yes confirms that change only
	const asked = useRef(q);
	const asking = confirm.asking === `${s.name}:order` ? asked.current : undefined;
	const fields = ([['start', o.startLine, v.start, order.setStart], ['stop', o.stopLine, v.stop, order.setStop]] as const).filter(f => f[1]);
	return (
		<form class="flow card-part" noValidate aria-label={changeOrderLabel(s.name)} onSubmit={e => {
			e.preventDefault();
			void order.save(s);
		}}>
			<div class="order-fields">
				{fields.map(([k, , error, set], i) => (
					<div class="field" key={k}>
						<label for={`${id}-${k}`}>{ORDER_WORDS[k]}</label>
						<input ref={i === 0 ? first : undefined} id={`${id}-${k}`} type="text" inputMode="numeric" class="mono" autocomplete="off" maxLength={2} value={draft[k]} disabled={busy}
							aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-${k}-error ${id}-note` : `${id}-note`} onInput={e => {
								confirm.cancel();
								set((e.target as HTMLInputElement).value);
							}} />
						{error && <p class="field-error" id={`${id}-${k}-error`}>{error}</p>}
					</div>
				))}
			</div>
			{v.fixed && <p class="help muted">{v.fixed}</p>}
			<p class="help muted" id={`${id}-note`}>{ORDER_KEPT_NOTE()}</p>
			{asking && <ConfirmBox label={asking.label} strong={asking.strong} hint={confirm.hint} cancelRef={confirm.cancelRef} onCancel={confirm.cancel}
				confirm={asking.label} disabled={busy || !v.ok} onConfirm={e => confirm.accept(e) && void order.save(s, asking.change)}>
				<p><strong>{asking.ask}</strong> {asking.detail}</p>
			</ConfirmBox>}
			<div class="actions">
				<button type="submit" disabled={busy || !v.ok} aria-expanded={q ? !!asking : undefined} onClick={e => {
					if (!q) return;
					e.preventDefault();
					asked.current = q;
					confirm.ask(`${s.name}:order`, e);
				}}>{saving ? ORDER_WORDS.saving : ORDER_WORDS.save}</button>
				<button type="button" class="secondary" disabled={busy} onClick={() => {
					confirm.cancel();
					order.cancel();
				}}>{ORDER_WORDS.cancel}</button>
			</div>
		</form>
	);
}

// the package's new script: what it means, and putting it in place
// (keeping the order or not; asked first where core says so)
function NewScript({ s, text, order, canUse, busy, working, confirm }: {
	s: Service; text: string; order: StartupOrder; canUse: boolean; busy: boolean; working?: string; confirm: ReturnType<typeof useConfirm<string>>;
}) {
	const q = order.newScriptQuestion(s.name);
	const asking = confirm.asking === `${s.name}:keep` ? true : confirm.asking === `${s.name}:package` ? false : undefined;
	const use = (keep: boolean) => (e: MouseEvent) => {
		if (q) return confirm.ask(`${s.name}:${keep ? 'keep' : 'package'}`, e);
		confirm.cancel();
		void order.useNew(s.name, keep);
	};
	return (
		<div class="flow card-part">
			<p class="small">{text}</p>
			{canUse && <div class="actions">
				<button type="button" class="secondary" disabled={busy} aria-expanded={q ? asking === true : undefined} onClick={use(true)}>{working === 'keep' ? `${ORDER_WORDS.useKeeping}…` : ORDER_WORDS.useKeeping}</button>
				<button type="button" class="secondary" disabled={busy} aria-expanded={q ? asking === false : undefined} onClick={use(false)}>{working === 'package' ? `${ORDER_WORDS.usePackage}…` : ORDER_WORDS.usePackage}</button>
			</div>}
			{q && asking !== undefined && <ConfirmBox label={q.label} strong={q.strong} hint={confirm.hint} cancelRef={confirm.cancelRef} onCancel={confirm.cancel}
				confirm={asking ? ORDER_WORDS.useKeeping : ORDER_WORDS.usePackage} disabled={busy} onConfirm={e => confirm.accept(e) && void order.useNew(s.name, asking, true)}>
				<p><strong>{q.ask}</strong> {q.detail}</p>
			</ConfirmBox>}
		</div>
	);
}

function RcLocalCard({ ubus, onExpired, canWrite }: { ubus: Ubus; onExpired: (m?: string) => void; canWrite: boolean }) {
	const id = useId();
	const e = useController(() => new RcLocalEditor(ubus), [ubus], { expired: onExpired });
	const s = useStore(e);
	useEffect(() => void e.load(), [e]);
	const f = s.file;
	const v = f && rcLocalView(f, s.text);
	const bad = !!v && (v.errors.length > 0 || v.tooLong);
	return (
		<section class="card">
			<h2>{RC_LOCAL_TITLE()}</h2>
			<p class="muted">{RC_LOCAL_INTRO[0]}<strong>{RC_LOCAL_INTRO[1]}</strong>{RC_LOCAL_INTRO[2]}</p>
			{s.loadError ? <p class="error" data-state="bad" role="alert">{rcLocalLoadErrorText(s.loadError)} <button class="link" onClick={() => void e.load()}>{t('sewr.core.common.retry', 'Retry')}</button></p>
				: !f || !v ? <Loading />
				: f.unreadable ? <p class="error" data-state="bad">{RC_LOCAL_UNREADABLE()}</p>
				: <form class="flow" noValidate onSubmit={ev => {
					ev.preventDefault();
					void e.save();
				}}>
					<div class="field">
						<label for={id} class="mono">{RC_LOCAL_WORDS.label}</label>
						<textarea id={id} rows={Math.min(20, Math.max(5, s.text.split('\n').length + 1))} spellcheck={false} autoCapitalize="off" autocomplete="off"
							class="mono" value={s.text} readOnly={!canWrite} disabled={s.busy} aria-invalid={bad || undefined}
							aria-describedby={bad ? `${id}-error` : undefined} onInput={x => e.edit((x.target as HTMLTextAreaElement).value)} />
						{bad && <ul class="field-error" id={`${id}-error`}>
							{v.tooLong && <li>{rcLocalTooLongText(f.max)}</li>}
							{v.errors.slice(0, 5).map(x => <li key={x.line}>{t('sewr.core.common.line_error', 'Line {line}: {error}', { line: x.line, error: x.error })}</li>)}
						</ul>}
						{v.note && <p class="help notice" data-state="warn">{v.note}</p>}
					</div>
					{canWrite && <div class="actions">
						<button type="submit" disabled={s.busy || !v.dirty || bad}>{s.busy ? RC_LOCAL_WORDS.saving : RC_LOCAL_WORDS.save}</button>
						{v.dirty && <button type="button" class="secondary" disabled={s.busy} onClick={e.undo}>{RC_LOCAL_WORDS.undo}</button>}
					</div>}
					{s.result && <p class={s.result.ok ? 'muted' : 'error'} data-state={s.result.ok ? 'ok' : 'bad'} role={s.result.ok ? 'status' : 'alert'}>{s.result.text}</p>}
				</form>}
		</section>
	);
}
