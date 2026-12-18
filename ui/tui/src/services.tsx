// Startup: the init scripts, each a row (running or not, starting at boot
// or not, its start and stop order), by name or as they start (t);
// opened, its actions (start, stop, restart, reload, enable, disable),
// done at once, asked first where core says so (strongly where it can
// cut sewr off or keep the router from coming up); Change order where
// the script's lines can change (the numbers below the row, asked first
// for what the router needs to come up), the package's order set back,
// and the package's new script (NAME.apk-new) put in place. Then /etc/rc.local,
// its lines edited as a list and saved (private-sewr-secret-rclocal's grant). Core's
// words and controllers (views/services.ts), as on the web.

import {
	actionLabel, loadServices, ORDER_KEPT_NOTE, ORDER_WORDS, orderDraftView, orderLoadErrorText, orderTitleText, orderView, type Service,
	StartupOrder, RC_LOCAL_INTRO, RC_LOCAL_TITLE, RC_LOCAL_UNREADABLE, RC_LOCAL_WORDS, RcLocalEditor, rcLocalLineError, rcLocalLoadErrorText,
	rcLocalTooLongText, rcLocalView, refreshErrorText, serviceActionQuestion, ServiceActions, serviceActions, serviceError, servicesAccess, SERVICE_SORTS,
	type ServiceSort, SERVICES_LIST, servicesLoadErrorText, serviceStateView, sortServices, STARTUP_NOTE, STARTUP_ORDER_NOTE, type Ubus,
} from '@sewr/core';
import { useEffect, useRef, useState } from 'react';
import { partsEntries, useExtras } from './extras.tsx';
import { useAccess, useController, usePageLoad, useStore } from './hooks.ts';
import { type Entry, fileLines, fileText, ItemsView, ROW_MARK } from './items.tsx';
import { noteLines } from './cursor.tsx';
import { askAbout, keyHint, useKeys, usePageInput } from './keys.ts';
import { LoadFailed, Status, toneColor, type ViewProps } from './parts.tsx';
import { G, SEP } from './glyphs.ts';
import { LOADING, t } from '@sewr/core';

const CHECKS = Object.values(servicesAccess);

export function StartupView(props: ViewProps) {
	const { ubus, onExpired, client, changes, width, height } = props;
	const { apply } = useStore(changes);
	const access = useAccess(ubus, CHECKS, onExpired);
	const { data: list, error, reload, stale } = usePageLoad(() => loadServices(ubus), serviceError, onExpired, [ubus], true, { session: ubus, key: 'services' });
	const actions = useController(() => new ServiceActions(ubus), [ubus], { expired: onExpired, done: reload });
	const { busy, result } = useStore(actions);
	const { ask } = useKeys();
	const extras = useExtras(props, SERVICES_LIST, list?.map(s => ({ service: s.name })), { done: () => void reload() });
	const [sort, setSort] = useState<ServiceSort>('name');
	const order = useController(() => new StartupOrder(ubus, client), [ubus, client], { expired: onExpired, done: reload });
	const os = useStore(order);
	const canOrder = access.may(servicesAccess.order);
	useEffect(() => {
		if (canOrder) void order.load();
	}, [order, canOrder]);
	const [focus, setFocus] = useState<{ key: string }>();
	// the draft gone (saved or cancelled), an order changed: back to the
	// script's row, not onto a button that took the place of one gone
	const drafted = useRef<string>(undefined);
	useEffect(() => {
		if (os.draft) drafted.current = os.draft.name;
		else if (drafted.current) {
			setFocus({ key: drafted.current });
			drafted.current = undefined;
		}
	}, [os.draft]);
	useEffect(() => {
		if (os.result) setFocus({ key: os.result.name });
	}, [os.result]);
	const rcEntries = useRcLocalEntries({ ubus, onExpired, enabled: access.may(servicesAccess.rcLocal), canWrite: access.may(servicesAccess.setRcLocal) });
	usePageInput(input => {
		if (input === 'r' && !os.draft) {
			void reload();
			extras.reload();
			if (canOrder) void order.load();
		} else if (input === 't' && !os.draft) setSort(x => (x === 'name' ? 'start' : 'name'));
	});

	const canAct = access.may(servicesAccess.init);
	const canSetOrder = access.may(servicesAccess.setOrder);
	const canUseNew = access.may(servicesAccess.useNewScript);
	const anyBusy = !!busy || !!os.busy;
	const lineWidth = Math.max(20, width - ROW_MARK);
	const ordered = (s: Service, run: () => void) => () => {
		actions.clear();
		order.clear();
		run();
	};
	// the new order typed below its row: the numbers whose line can change, what keeps it, Save and Cancel
	const draftEntries = (s: Service): Entry[] => {
		const o = os.orders?.[s.name];
		const d = os.draft;
		if (!o || d?.name !== s.name) return [];
		const v = orderDraftView(s, o, d);
		// the draft as it is when the key comes (core asks again: a change
		// asked first is saved only from the question's yes, and only the
		// change it asked about)
		const save = () => {
			const q = order.question(s);
			if (!q) return void order.save(s);
			askAbout(ask, q, () => void order.save(s, q.change));
		};
		const saving = os.busy?.name === s.name && os.busy.work === 'order';
		return [
			{ key: 'o-head', heading: orderTitleText(s.name) },
			...o.startLine ? [{ key: 'o-start', field: { field: { option: 'start', label: ORDER_WORDS.start, type: 'text' as const }, value: d.start, error: v.start, busy: anyBusy, set: (x: unknown) => order.setStart(String(x)), submit: save } }] : [],
			...o.stopLine ? [{ key: 'o-stop', field: { field: { option: 'stop', label: ORDER_WORDS.stop, type: 'text' as const }, value: d.stop, error: v.stop, busy: anyBusy, set: (x: unknown) => order.setStop(String(x)), submit: save } }] : [],
			...v.fixed ? [{ key: 'o-fixed', note: { text: v.fixed, dim: true } }] : [],
			{ key: 'o-note', note: { text: ORDER_KEPT_NOTE(), dim: true } },
			{ key: 'o-save', action: { label: saving ? ORDER_WORDS.saving : ORDER_WORDS.save, disabled: anyBusy || !v.ok, run: save } },
			{ key: 'o-cancel', action: { label: ORDER_WORDS.cancel, disabled: anyBusy, run: order.cancel } },
		];
	};
	const entries: Entry[] = [
		...sortServices(list ?? [], sort).flatMap((s): Entry[] => {
			const state = serviceStateView(s);
			const ov = orderView(s, os.orders?.[s.name]);
			const work = os.busy?.name === s.name ? os.busy.work : undefined;
			const said = result?.name === s.name ? result : os.result?.name === s.name ? os.result : undefined;
			const added = extras.parts({ service: s.name });
			const cells = extras.cells({ service: s.name });
			return [{
				key: s.name,
				row: {
					// one table: each column as wide as its widest (nothing cut short where it fits)
					table: 'services',
					columns: [
						{ text: s.name, width: 'fit', bold: true },
						{ text: state.running ? G.on : '', width: 2, color: toneColor(state.running?.tone) },
						{ text: state.running?.text ?? '', width: 'fit', dim: true },
						{ text: state.boot, width: 'fit', dim: !state.enabled },
						{ text: state.order ?? '', width: 'fit', dim: true },
						...extras.columns.map(c => ({ text: cells[c.key] ?? '', width: 'fit' as const })),
						{ text: busy?.name === s.name ? `${actionLabel[busy.action]}${G.ellipsis}` : work ? `${ORDER_WORDS.saving}` : said && !said.ok ? 'failed' : '', color: said && !said.ok ? 'red' : undefined, dim: !said },
					],
					lines: [
						...said ? noteLines({ text: said.text, color: said.ok ? undefined : 'red', dim: said.ok }, lineWidth) : [],
						...ov.package ? noteLines({ text: ov.package.text, dim: true }, lineWidth) : [],
						...ov.pending ? noteLines({ text: ov.pending, color: 'yellow' }, lineWidth) : [],
						...added.lines ?? [],
					],
					fields: partsEntries(s.name, { fields: added.fields }),
					actions: [...canAct ? serviceActions(s).map(a => ({
						label: busy?.name === s.name && busy.action === a ? `${actionLabel[a]}${G.ellipsis}` : actionLabel[a],
						disabled: anyBusy,
						run: () => {
							actions.clear();
							const q = serviceActionQuestion(s.name, a, client, apply);
							if (!q) return void actions.run(s.name, a);
							askAbout(ask, q, () => void actions.run(s.name, a));
						},
					})) : [],
					...canSetOrder && ov.editable ? [{ label: `${ORDER_WORDS.change}${G.ellipsis}`, disabled: anyBusy || !!os.draft, run: ordered(s, () => {
						order.edit(s);
						setFocus({ key: os.orders?.[s.name]?.startLine ? 'o-start' : 'o-stop' });
					}) }] : [],
					...canSetOrder && ov.package ? [{ label: work === 'back' ? `${ORDER_WORDS.setBack}${G.ellipsis}` : ORDER_WORDS.setBack, disabled: anyBusy || !!os.draft, run: ordered(s, () => void order.setBack(s)) }] : [],
					...canUseNew && ov.pending ? ([[true, 'keep', ORDER_WORDS.useKeeping], [false, 'package', ORDER_WORDS.usePackage]] as const).map(([keep, w, label]) => ({
						label: work === w ? `${label}${G.ellipsis}` : label, disabled: anyBusy || !!os.draft, run: ordered(s, () => {
							const q = order.newScriptQuestion(s.name);
							if (!q) return void order.useNew(s.name, keep);
							askAbout(ask, { ...q, label }, () => void order.useNew(s.name, keep, true));
						}),
					})) : [],
					...added.actions ?? []],
				},
			}, ...draftEntries(s)];
		}),
		{ key: 'order', note: { text: t('sewr.tui.services.order_note', '{sort} ({key}). {note}', { sort: SERVICE_SORTS.find(x => x[0] === sort)![1], key: 't', note: STARTUP_ORDER_NOTE() }), dim: true } },
		...rcEntries,
	];
	return (
		<ItemsView entries={entries} width={width} height={height} keys={os.draft ? '' : [keyHint('r', t('sewr.tui.keys.hint.refresh', 'refresh')), keyHint('t', t('sewr.tui.keys.hint.order', 'order'))].join(SEP)}
			status={!list && (error ? <LoadFailed text={servicesLoadErrorText(error)} /> : <Status data={undefined} />)}
			focus={focus} before={[{ text: STARTUP_NOTE(), dim: true }, stale && !error && { text: LOADING(), dim: true, stale: true }, error && { text: refreshErrorText(error), color: 'red' }, os.loadError && { text: orderLoadErrorText(os.loadError), color: 'red' }, ...extras.said()]} />
	);
}

// /etc/rc.local as entries: its lines as a list field (blank ones too,
// each as typed), Save and Undo, what's wrong
function useRcLocalEntries({ ubus, onExpired, enabled, canWrite }: { ubus: Ubus; onExpired: (m?: string) => void; enabled: boolean; canWrite: boolean }): Entry[] {
	const e = useController(() => new RcLocalEditor(ubus), [ubus], { expired: onExpired });
	const s = useStore(e);
	useEffect(() => {
		if (enabled) void e.load();
	}, [e, enabled]);
	if (!enabled) return [];
	const entries: Entry[] = [{ key: 'rc-h', heading: RC_LOCAL_TITLE() }, { key: 'rc-intro', note: { text: RC_LOCAL_INTRO.join(''), dim: true } }];
	const f = s.file;
	if (s.loadError) return [...entries, { key: 'rc-error', note: { text: rcLocalLoadErrorText(s.loadError), color: 'red' } }];
	if (!f) return [...entries, { key: 'rc-loading', note: { text: G.ellipsis, dim: true } }];
	if (f.unreadable) return [...entries, { key: 'rc-unreadable', note: { text: RC_LOCAL_UNREADABLE(), color: 'red' } }];
	const v = rcLocalView(f, s.text);
	const had = new Set(f.text.split('\n'));
	entries.push({
		key: 'rc-text', field: {
			field: { option: 'rc_local', label: RC_LOCAL_WORDS.label, type: 'list', raw: true, validate: (l: string) => (had.has(l) ? undefined : rcLocalLineError(l)) },
			value: fileLines(s.text), readOnly: !canWrite, busy: s.busy, set: l => e.edit(fileText(Array.isArray(l) ? l : fileLines(String(l)))),
		},
	});
	if (v.tooLong) entries.push({ key: 'rc-long', note: { text: rcLocalTooLongText(f.max), color: 'red' } });
	v.errors.slice(0, 5).forEach(x => entries.push({ key: `rc-e${x.line}`, note: { text: t('sewr.core.common.line_error', 'Line {line}: {error}', { line: x.line, error: x.error }), color: 'red' } }));
	if (v.note) entries.push({ key: 'rc-note', note: { text: v.note, color: 'yellow' } });
	if (canWrite) {
		entries.push({
			key: 'rc-save', action: {
				label: `${s.busy ? RC_LOCAL_WORDS.saving : RC_LOCAL_WORDS.save} ${RC_LOCAL_WORDS.label}`, disabled: s.busy || !v.dirty || !!v.errors.length || v.tooLong,
				run: () => void e.save(),
			},
		});
		if (v.dirty) entries.push({ key: 'rc-undo', action: { label: RC_LOCAL_WORDS.undo, disabled: s.busy, run: e.undo } });
	}
	if (s.result) entries.push({ key: 'rc-r', note: { text: s.result.text, color: s.result.ok ? undefined : 'red', dim: s.result.ok } });
	return entries;
}
