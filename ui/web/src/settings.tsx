// A settings screen from a form definition, rendering core's FormState:
// Save stages the edits; applying is the pending-changes bar's job.

import {
	type FormDef, type FormNote, isRepeated, type SaveQuestion, nestedSections, NOT_CONFIGURED, topSections, type NotePart, READ_ONLY_ACCOUNT, type RepeatedSection, RISK, type RowView, SAVE_STAGES, type SettingsForm, settingsFormHook, settingsLoadErrorText,
} from '@sewr/core';
import type { ComponentChildren } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { ConfirmBox, useConfirm } from './confirm.tsx';
import { FormSectionCard, RepeatedSectionCard, type RowParts } from './form.tsx';
import type { ScreenProps } from './pages.ts';
import { Pending } from './parts.tsx';
import { focusMain } from './focus.ts';
import { base } from './hooks.ts';
import { t } from '@sewr/core';

// The form of a screen (core's settingsFormHook: it loads again whenever
// the staged changes went away or came back, keeping the user's edits;
// while it has edits, the bar's Apply waits).
export const useSettingsForm: <C>(def: FormDef<C>, props: ScreenProps) => SettingsForm<C> = settingsFormHook(base);

// elsewhere: another tab edits; deciding: whether this one may isn't known yet;
// parts: what the screen adds to a repeated section's rows; only: the
// sections to show (all by default; the others are still saved)
export function SettingsFormView<C>({ settings: { form, view: f, settling, focus, goTo }, writable, elsewhere, deciding, parts, only }: {
	settings: SettingsForm<C>; writable: boolean; elsewhere?: boolean; deciding?: boolean;
	parts?: (section: number, row: RowView, index: number) => RowParts | undefined;
	only?: number[];
}) {
	const formRef = useRef<HTMLFormElement>(null);
	// a Save core asks about first (form.question()): asked on Save's
	// click, which Enter in a field is too (the form's default button: the
	// question shows, or stays); only the question's yes saves, with its
	// token (a submit some other way has none: core refuses and says so);
	// an edit takes the question back
	const confirm = useConfirm<'save'>();
	const asked = useRef<SaveQuestion>(undefined);
	const question = f.loaded ? form.question() : undefined;
	useEffect(() => {
		if (confirm.asking && question?.token !== asked.current?.token) confirm.cancel();
	}, [f.sections]);
	// Save disables the form while it saves, and Save itself once nothing
	// is left to save, which drops focus to the page (the browser blurs a
	// disabled element a moment later). Once the page shows the save done:
	// back where it was (the field Enter was pressed in), or on the form's
	// first field (after a click on Save), or on the page's content.
	// the Save followed: where focus was, and whether it has shown as under way
	const restore = useRef<{ back: HTMLElement | null; saving: boolean }>(undefined);
	useEffect(() => {
		const r = restore.current;
		if (!r) return;
		if (f.saving) return void (r.saving = true);
		if (!r.saving) return; // not shown as saving yet
		restore.current = undefined;
		const back = r.back;
		const off = (el: Element | null): boolean => !el || el === document.body || !el.isConnected
			|| (el as HTMLButtonElement).disabled === true || !!el.closest('fieldset:disabled');
		if (!off(document.activeElement)) return;
		const first = formRef.current?.querySelector<HTMLElement>('input:not([type=hidden]), select, textarea') ?? null;
		if (back && !off(back)) back.focus();
		else if (first && !off(first)) first.focus();
		else focusMain();
	});
	if (!f.loaded) return f.loadError
		? <p class="error" data-state="bad" role="alert">{settingsLoadErrorText(f.loadError)} <button class="link" onClick={() => form.load()}>{t('sewr.core.common.retry', 'Retry')}</button></p>
		// laid out before the config's reply: the sections' cards, headed
		: <form class="settings" noValidate onSubmit={e => e.preventDefault()}>
			{topSections(form.def, only).map(i => <Pending key={i} title={form.def.sections[i].title} />)}
		</form>;

	const save = (e: SubmitEvent) => {
		e.preventDefault();
		restore.current = { back: document.activeElement instanceof HTMLElement ? document.activeElement : null, saving: false };
		void form.save();
	};
	const askSave = (e: MouseEvent) => {
		if (!question) return;
		e.preventDefault();
		asked.current = question;
		confirm.show('save', e);
	};
	// no edits while an apply or a Save is under way
	const busy = settling || f.saving;
	const add = (i: number, values?: Record<string, string>) => {
		const row = form.add(i, values);
		if (row >= 0) goTo(form.state.sections[i].rows[row].key);
	};
	// a repeated section's rows (all, or a row's own: rows with their
	// places in the section), with what the screen and the sections in a
	// row add to each
	const repeated = (i: number, rows: { row: RowView; index: number }[], more: { nested?: boolean; addNote?: string; addValues?: Record<string, string>; as?: RepeatedSection<any> } = {}) => {
		const s = more.as ?? form.def.sections[i];
		if (!isRepeated(s)) return null;
		const at = (r: number) => rows[r].index;
		return (
			<RepeatedSectionCard key={i} section={s} config={form.def.config} rows={rows.map(x => x.row)} disabled={busy} writable={writable} focus={focus}
				nested={more.nested} addNote={more.addNote ?? s.add?.note?.(form.context)}
				missing={f.sections[i].missing ? form.def.config : undefined}
				parts={(r, j) => {
					const own = parts?.(i, r, at(j));
					const inner = nestedSections(form.def, f, i, r);
					if (!inner.sections.length) return own;
					return {
						...own, open: own?.open || inner.open,
						below: <>{own?.below}{inner.sections.map(n => repeated(n.section, n.rows, { nested: true, addNote: n.addNote, addValues: n.add as Record<string, string>, as: n.shown }))}</>,
					};
				}}
				onChange={(r, o, v) => form.change(i, o, v, at(r))} onBlur={(r, o) => form.blur(i, o, at(r))}
				onGenerate={(r, o) => void form.generate(i, o, at(r))}
				onAdd={() => add(i, more.addValues)} onRemove={r => form.remove(i, at(r))}
				onRestore={r => form.restore(i, at(r))}
				onMove={(r, by) => form.move(i, at(r), by)} />
		);
	};

	return (
		<form ref={formRef} class="settings" onSubmit={save} noValidate aria-busy={f.stale || undefined}>
			{!writable && <p class={deciding ? 'muted' : 'notice'} data-state={deciding ? undefined : 'warn'}>{elsewhere ? t('sewr.web.settings.settings_are_being_edited_in', 'Settings are being edited in another tab: this one shows them read-only.')
				: deciding ? t('sewr.web.settings.checking_whether_this_tab_can', 'Checking whether this tab can edit settings…')
				: READ_ONLY_ACCOUNT()}</p>}
			{f.stale && f.loadError && <p class="error" data-state="bad" role="alert">{settingsLoadErrorText(f.loadError)} <button type="button" class="link" onClick={() => form.load()}>{t('sewr.core.common.retry', 'Retry')}</button></p>}
			{f.notice && <p class="notice" data-state="warn" role="status">{f.notice}</p>}
			{f.risk && <p class="notice" data-state="warn" role="alert">{RISK[f.risk]}</p>}
			{topSections(form.def, only).map(i => {
				const s = form.def.sections[i];
				const rows = f.sections[i].rows;
				if (isRepeated(s)) return repeated(i, rows.map((row, index) => ({ row, index })));
				return rows[0]
					? <FormSectionCard key={i} section={s} config={form.def.config} row={rows[0]} disabled={!writable || busy}
						onChange={(o, v) => form.change(i, o, v)} onBlur={o => form.blur(i, o)} onGenerate={o => void form.generate(i, o)} />
					: <section key={i} class="card" data-section={`${form.def.config}.${s.section}`}><h2>{s.title}</h2><p class="muted" data-state="empty">{NOT_CONFIGURED()}</p></section>;
			})}
			{f.saveError && <p class="error" data-state="bad" role="alert">{f.saveError}</p>}
			{writable && confirm.asking === 'save' && asked.current && <ConfirmBox label={asked.current.label} strong={asked.current.strong} hint={confirm.hint} cancelRef={confirm.cancelRef}
				onCancel={confirm.cancel} confirm={asked.current.label} disabled={f.saving || settling} onConfirm={e => {
					const q = asked.current;
					if (q && confirm.accept(e)) {
						restore.current = { back: formRef.current?.querySelector<HTMLElement>('button[type=submit]') ?? null, saving: false };
						void form.save(q.token);
					}
				}}>
				<p><strong>{asked.current.ask}</strong> {asked.current.detail}</p>
			</ConfirmBox>}
			{writable && <>
				<div class="actions">
					<button type="button" class="secondary" disabled={!f.dirty || f.saving} onClick={() => (confirm.cancel(), form.reset())}>{t('sewr.web.settings.reset', 'Reset')}</button>
					<button type="submit" disabled={!f.dirty || f.saving || settling} aria-expanded={question ? confirm.asking === 'save' : undefined}
						onClick={askSave}>{f.saving ? t('sewr.core.common.saving', 'Saving…') : t('sewr.core.common.save', 'Save')}</button>
				</div>
				{SAVE_STAGES() && <p class="muted small">{SAVE_STAGES()}</p>}
			</>}
		</form>
	);
}

// a screen that is just the form; children go below it
export function SettingsScreen<C>({ def, children, ...props }: ScreenProps & { def: FormDef<C>; children?: ComponentChildren }) {
	const settings = useSettingsForm(def, props);
	return (
		<main class="page">
			<SettingsFormView settings={settings} writable={props.writable} elsewhere={props.editingElsewhere} deciding={!props.lockKnown} />
			{children}
		</main>
	);
}

// a page's note, its links to other pages as links
export const Note = ({ parts }: { parts: NotePart[] }) => (
	<>{parts.map((p, i) => (typeof p === 'string' ? p : <a key={i} href={`#${p.link}`}>{p.text}</a>))}</>
);

// a page's notes above its form
export const FormNotes = ({ notes }: { notes: FormNote[] }) => (
	<>{notes.map(n => <p key={n.text} class={n.notice ? 'notice' : 'muted'} data-state={n.notice ? 'warn' : undefined} role="status">{n.text}</p>)}</>
);
