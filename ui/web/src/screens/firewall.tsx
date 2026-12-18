// Firewall: the general settings and zones (with the forwardings between
// them), port forwards, traffic rules and NAT rules, as tabs of one form:
// one Save, and the checks see every tab (a zone can't go while a rule on
// another tab names it). The tabs, and a zone's forwardings, are core's
// (views/firewall.ts), as the terminal has them. A custom rule's file is
// edited below its row (core's IncludeEditor: read, checked by fw4 on the
// router, staged into the row only as asked).

import {
	type CheckView, FIREWALL, FIREWALL_LEFT_TO_LUCI, FIREWALL_TABS, type FirewallContext, firewallFileAccess, firewallSettings, type FirewallTab, firewallTabOf, firewallTabSections,
	errorsElsewhere, INCLUDE_CLOSE_QUESTION, INCLUDE_RISK, INCLUDE_WORDS, IncludeEditor, includeFollowHook, includeIntro, type RowView, tabBlocked, tabInfos, zoneForwardings, zoneForwardsText,
} from '@sewr/core';
import type { FormState } from '@sewr/core';
import { useEffect, useId, useRef } from 'preact/hooks';
import type { ScreenProps } from '../pages.ts';
import { useTabs } from '../tabs.tsx';
import { SettingsFormView, useSettingsForm } from '../settings.tsx';
import { ConfirmBox, useConfirm } from '../confirm.tsx';
import { base, useController, useStore } from '../hooks.ts';
import { useAccess, useFormReports } from '../screen-hooks.ts';
import { focusMain } from '../focus.ts';
import { Loading } from '../parts.tsx';
import { t } from '@sewr/core';

const FILE_CHECKS = Object.values(firewallFileAccess);
const useIncludeFollow = includeFollowHook(base);

export default function FirewallScreen(props: ScreenProps) {
	// the form and the file editor: the shell hears one "editing"
	const reports = useFormReports(props);
	const settings = useSettingsForm(firewallSettings, { ...props, ...reports.part('form') });
	const { form, view } = settings;
	const { tab: shown, bar, panel } = useTabs('/firewall', tabInfos(FIREWALL_TABS, firewallTabOf, id => tabBlocked(view, firewallTabSections, id)), t('sewr.web.screens.firewall.firewall_settings', 'Firewall settings'), true);
	const tab = shown as FirewallTab;
	const editable = props.writable && view.loaded && !settings.settling && !view.saving;
	const elsewhere = errorsElsewhere(view, FIREWALL_TABS, firewallTabSections, tab);
	const { may } = useAccess(props.ubus, FILE_CHECKS, props.onExpired);

	const editor = useController(() => new IncludeEditor(props.ubus), [props.ubus], { expired: props.onExpired });
	const es = useStore(editor);
	const editing = editor.editing();
	useEffect(() => reports.part('include').onEditing(editing), [editing]);
	// the row's path as edited: read again once it settles (or after a Save)
	useIncludeFollow(editor, form, view);
	const fileEditor = (r?: RowView) => <IncludeFileEditor e={editor} form={form} row={r} editable={editable && may(firewallFileAccess.writeInclude)} canCheck={editable && may(firewallFileAccess.checkInclude)} />;

	const parts = (i: number, r: RowView) => {
		if (i === FIREWALL.includes) {
			if (!may(firewallFileAccess.include)) return undefined;
			return {
				below: editor.state.key === r.key
					? fileEditor(r)
					: !r.removed && <div class="actions">
						<button type="button" class="secondary" data-include-edit={r.key} disabled={!view.loaded || !!view.stale || editing || !!es.busy}
							onClick={() => void editor.open(form, r.key)}>{INCLUDE_WORDS.edit}</button>
					</div>,
				open: editor.state.key === r.key || undefined,
			};
		}
		if (i !== FIREWALL.zones) return undefined;
		const to = zoneForwardsText(form, r);
		return {
			after: to && <span class="muted"> · {to}</span>,
			extra: <Forwardings form={form} row={r} editable={editable} />,
		};
	};

	return (
		<main class="page">
			{bar}
			{elsewhere && <p class="error" data-state="bad" role="alert">{elsewhere}</p>}
			<div {...panel(tab)}>
				<SettingsFormView settings={settings} writable={props.writable} elsewhere={props.editingElsewhere} deciding={!props.lockKnown}
					parts={parts} only={[...FIREWALL_TABS.find(tv => tv.id === tab)!.sections]} />
				{/* (its row gone with the text edited: kept here, said) */}
				{tab === 'custom' && es.key && view.loaded && !editor.row(form) && fileEditor()}
				{FIREWALL_LEFT_TO_LUCI() && <p class="muted small">{FIREWALL_LEFT_TO_LUCI()}</p>}
			</div>
		</main>
	);
}

// An include's file below its row: what it's for and the risk, its text,
// fw4's check of it, and staging it (asked first, for exactly the text and
// the check shown; an edit under the question takes it back). Focus goes
// to the text on open, and back to the row's Edit button on close. No
// row: its row is gone (removed, or a reset dropped it), the text kept.
function IncludeFileEditor({ e, form, row, editable, canCheck }: { e: IncludeEditor; form: FormState<FirewallContext>; row?: RowView; editable: boolean; canCheck: boolean }) {
	const id = useId();
	const s = useStore(e);
	const area = useRef<HTMLTextAreaElement>(null);
	const confirm = useConfirm<'stage' | 'close'>();
	const asked = useRef<ReturnType<IncludeEditor['question']>>(undefined);
	const q = e.question(form);
	useEffect(() => {
		if (confirm.asking === 'stage' && q?.asked !== asked.current?.asked) confirm.cancel();
	}, [q?.asked]);
	const loaded = !!s.file && s.busy !== 'load';
	useEffect(() => {
		if (loaded && row) area.current?.focus();
	}, [loaded]);
	const closed = () => {
		confirm.cancel();
		e.close();
		// (the row's Edit button, back in the editor's place)
		setTimeout(() => {
			const back = row && document.querySelector<HTMLButtonElement>(`[data-include-edit="${CSS.escape(row.key)}"]`);
			if (back && !back.disabled) back.focus();
			else focusMain();
		});
	};
	const error = e.error();
	const note = e.fileNote();
	const differs = e.rowGone(form) ?? e.pathDiffers(form);
	const c = e.checkView(form);
	const busy = !!s.busy;
	const editing = e.editing();
	const closeQ = INCLUDE_CLOSE_QUESTION();
	// (the text as the file's again: no question about closing)
	useEffect(() => {
		if (confirm.asking === 'close' && !editing) confirm.cancel();
	}, [editing]);
	const rows = Math.min(24, Math.max(6, s.text.split('\n').length + 1));
	return (
		<section class="nested include-file" aria-labelledby={`${id}-h`}>
			<h3 id={`${id}-h`}>{INCLUDE_WORDS.title}</h3>
			{row && includeIntro(row) && <p class="muted">{includeIntro(row)}</p>}
			<p class="notice" data-state="warn">{INCLUDE_RISK()}</p>
			{s.loadError ? <p class="error" data-state="bad" role="alert">{s.loadError} <button type="button" class="link" onClick={() => row && void e.open(form, row.key)}>{t('sewr.core.common.retry', 'Retry')}</button></p>
				: !loaded ? <Loading />
				: <>
					{note && <p class={note.bad ? 'notice' : 'muted'} data-state={note.bad ? 'warn' : undefined}>{note.text}</p>}
					<div class="field">
						<label for={id} class="mono">{s.path || INCLUDE_WORDS.newFile}</label>
						<textarea ref={area} id={id} class="mono" rows={rows} spellcheck={false} autoCapitalize="off" autocomplete="off" value={s.text}
							readOnly={!editable} disabled={s.busy === 'stage'} aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-error` : undefined}
							onInput={x => e.edit((x.target as HTMLTextAreaElement).value)} />
						{error && <p class="field-error" id={`${id}-error`}>{error}</p>}
					</div>
					{canCheck || c.state === 'script' ? <CheckResult c={c} busy={s.busy === 'check'} /> : <p class="muted">{INCLUDE_WORDS.noCheck}</p>}
					{differs ? <p class="notice" data-state="warn" role="status">{differs}</p> : editing && <p class="notice" data-state="warn" role="status">{INCLUDE_WORDS.unsaved}</p>}
					{confirm.asking === 'stage' && asked.current && <ConfirmBox label={asked.current.label} strong={asked.current.strong} hint={confirm.hint} cancelRef={confirm.cancelRef}
						onCancel={confirm.cancel} confirm={asked.current.label} disabled={busy} onConfirm={ev => {
							const aq = asked.current;
							if (aq && confirm.accept(ev)) void e.stage(form, aq.asked);
						}}>
						<p><strong>{asked.current.ask}</strong> {asked.current.detail}</p>
					</ConfirmBox>}
				</>}
			<div class="actions">
				{loaded && canCheck && c.state !== 'script' && <button type="button" class="secondary" disabled={busy || !!error}
					onClick={() => (confirm.cancel(), void e.check(form))}>{s.busy === 'check' ? INCLUDE_WORDS.checkingLabel : INCLUDE_WORDS.check}</button>}
				{loaded && editable && <>
					<button type="button" class="secondary" disabled={busy || !e.editing()} onClick={() => (confirm.cancel(), e.undo())}>{INCLUDE_WORDS.undo}</button>
					<button type="button" disabled={busy || !e.editing() || !q} aria-expanded={confirm.asking === 'stage'} onClick={ev => {
						if (!q) return;
						asked.current = q;
						confirm.ask('stage', ev);
					}}>{s.busy === 'stage' ? INCLUDE_WORDS.staging : INCLUDE_WORDS.stageAsk}</button>
				</>}
				<button type="button" class="link" disabled={s.busy === 'stage'} aria-expanded={editing ? confirm.asking === 'close' : undefined}
					onClick={ev => (editing ? confirm.ask('close', ev) : closed())}>{INCLUDE_WORDS.close}</button>
			</div>
			{confirm.asking === 'close' && <ConfirmBox label={closeQ.label} hint={confirm.hint} cancelRef={confirm.cancelRef} onCancel={confirm.cancel} confirm={closeQ.label}
				onConfirm={ev => confirm.accept(ev) && closed()}>
				<p><strong>{closeQ.ask}</strong> {closeQ.detail}</p>
			</ConfirmBox>}
			{s.result && <p class={s.result.ok ? 'muted' : 'error'} data-state={s.result.ok ? 'ok' : 'bad'} role={s.result.ok ? 'status' : 'alert'}>{s.result.text}</p>}
		</section>
	);
}

// fw4's check as it stands: said, nft's errors by the file's line, fw4's warnings
function CheckResult({ c, busy }: { c: CheckView; busy: boolean }) {
	const bad = c.state === 'failed' || c.state === 'error';
	const good = c.state === 'passed';
	return (
		<div role="status" aria-busy={busy || undefined}>
			<p class={bad ? 'error' : good ? '' : 'muted'} data-state={bad ? 'bad' : good ? 'ok' : undefined}>{c.text}</p>
			{c.lines.length > 0 && <ul class="field-error mono">
				{c.lines.map((l, i) => <li key={i}>{l.line ? t('sewr.core.common.line_error', 'Line {line}: {error}', { line: l.line, error: l.text }) : l.text}</li>)}
			</ul>}
			{c.warnings.length > 0 && <ul class="notice small" data-state="warn">
				{c.warnings.map(w => <li key={w}>{w}</li>)}
			</ul>}
		</div>
	);
}

// The zones a zone may forward to and accept forwards from, as checkboxes
// over the forwardings (a new zone gets them once it's saved: they name it)
function Forwardings({ form, row, editable }: { form: FormState<FirewallContext>; row: RowView; editable: boolean }) {
	const f = zoneForwardings(form, row);
	if (f.note) return <p class="muted small">{f.note}</p>;
	if (!f.groups.length) return null;
	return (
		<div class="flow">
			{f.groups.map(g => (
				<fieldset key={g.dir} class="field field-choices" disabled={!editable}>
					<legend>{g.label}</legend>
					<div class="choices">
						{g.zones.map(z => (
							<label key={z}>
								<input type="checkbox" checked={g.on.includes(z)} onChange={e => g.turn(z, (e.target as HTMLInputElement).checked)} />
								{z}
							</label>
						))}
					</div>
					<p class="help muted">{g.help}</p>
				</fieldset>
			))}
			{f.errors.map(e => <p key={e} class="field-error">{e}</p>)}
		</div>
	);
}
