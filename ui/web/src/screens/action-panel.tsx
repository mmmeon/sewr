// A protocol's buttons on an Interfaces row and the panels they open
// (core's ActionPanels: rowActions, buttons that use a reply), and its
// status under the row: what a package's definition says, as text only.
// A panel's fields come before the call; a `show` reply's text can be
// copied, saved as a file and read as a QR code, and goes with the panel.

import {
	actionQuestion, ASKING, panelFieldHelp, type PanelAction, type Panels, type PanelView, qrMatrix, runLabel, SHOW_SECRET_NOTE, type StatusValue, type StatusView,
} from '@sewr/core';
import { Fragment } from 'preact';
import { useId, useMemo, useState } from 'preact/hooks';
import { ConfirmBox, useConfirm } from '../confirm.tsx';
import { useStore } from '../hooks.ts';
import { QrCode } from '../qr-code.tsx';
import { pickedText, saveFile } from '../save-file.ts';
import { aside, protect, sentences, t } from '@sewr/core';

// A row's or a page's buttons, each its panel once pressed, asked first
// where the definition says. part: only the buttons, or only what's under
// them, where a table has them apart.
export function RowButtons<B extends { key: string; action: PanelAction; disabled?: string; said?: boolean }>({ buttons, panels, press, part, confirm: shared }: {
	buttons: B[]; panels: Panels; press: (b: B) => void; part?: 'buttons' | 'below'; confirm?: ReturnType<typeof useConfirm<string>>;
}) {
	useStore(panels);
	const own = useConfirm<string>();
	const confirm = shared ?? own;
	if (!buttons.length) return null;
	const asking = buttons.find(b => b.key === confirm.asking);
	const q = asking && actionQuestion(asking.action);
	const run = (key: string, e?: MouseEvent) => {
		if (panels.view(key)?.action.confirm) confirm.show(key, e ?? new MouseEvent('click'));
		else void panels.run(key);
	};
	return <>
		{buttons.map(b => {
			const v = panels.view(b.key);
			if (v) return part !== 'buttons' && <Panel key={b.key} view={v} onType={(n, x) => panels.type(b.key, n, x)} onRun={e => run(b.key, e)}
				onClose={() => panels.close(b.key)} press={() => panels.view(b.key)?.press} />;
			const said = panels.said(b.key);
			return <Fragment key={b.key}>
				{part !== 'below' && <div class="actions">
					<button type="button" class="secondary" disabled={!!b.disabled} aria-expanded={b.action.confirm ? confirm.asking === b.key : undefined}
						onClick={e => (b.action.confirm && !b.action.fields.length ? confirm.ask(b.key, e) : press(b))}>{b.action.label}</button>
					{b.disabled && !b.said && <span class="muted small">{b.disabled}</span>}
				</div>}
				{part !== 'buttons' && said.length > 0 && <ul class={said.some(s => s.error) ? 'error small' : 'muted small'} data-state={said.some(s => s.error) ? 'bad' : undefined} role="status">
					{said.map((s, k) => <li key={k}>{s.text}</li>)}
				</ul>}
			</Fragment>;
		})}
		{part !== 'buttons' && asking && q && <ConfirmBox label={asking.action.label} hint={confirm.hint} cancelRef={confirm.cancelRef} onCancel={confirm.cancel} danger={false}
			onConfirm={e => {
				if (!confirm.accept(e)) return;
				if (panels.view(asking.key)) void panels.run(asking.key);
				else press(asking);
			}} confirm={q.label} disabled={!!asking.disabled}>
			<p class="pre-line">{q.ask}</p>
		</ConfirmBox>}
	</>;
}

function Panel({ view: v, onType, onRun, onClose, press }: {
	view: PanelView; onType: (name: string, value: string) => void; onRun: (e?: MouseEvent) => void; onClose: () => void; press: () => number | undefined;
}) {
	const id = useId();
	const [copied, setCopied] = useState<string>();
	const qr = useMemo(() => (v.show ? qrMatrix(v.show.text) : undefined), [v.show?.text]);
	const pick = async (name: string, e: Event) => {
		setCopied(undefined);
		const opened = v.press;
		const got = await pickedText(e, v.action.fields.find(x => x.name === name)?.binary);
		// a read that ends after the panel closed isn't the next one's
		if (!got || press() !== opened) return;
		if ('error' in got) setCopied(got.error);
		else onType(name, got.text);
	};
	// Enter in a panel's field runs the panel: the form around it would save
	const enter = (e: KeyboardEvent) => {
		// (Safari ends a composition with keyCode 229)
		if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
		e.preventDefault();
		if (!v.busy) onRun();
	};
	const copy = async () => {
		try {
			await navigator.clipboard.writeText(v.show!.text);
			setCopied(protect('state', t('sewr.web.screens.action-panel.copied', 'Copied.')));
		} catch {
			setCopied(sentences(
				protect('error', t('sewr.web.screens.action-panel.copy_refused', 'The browser didn\'t let the page copy it.')),
				aside('advice', t('sewr.web.screens.action-panel.advice.select_and_copy', 'Select the text and copy it.'))));
		}
	};
	const fields = v.action.fields.length > 0;
	return (
		<div class="action-panel" role="region" aria-label={runLabel(v.action)}>
			{v.action.secret && <p class="notice" data-state="warn">{SHOW_SECRET_NOTE()}</p>}
			{v.fields.map(({ field: f, value, error }) => {
				const fid = `${id}-${f.name}`;
				const help = panelFieldHelp(f);
				return (
					<div key={f.name} class="field">
						<label for={fid}>{f.label}{f.required && <span class="muted" aria-hidden="true"> *</span>}</label>
						{f.type === 'textarea'
							? <textarea id={fid} rows={8} spellcheck={false} value={value} aria-invalid={error ? true : undefined} disabled={v.busy}
								onInput={e => onType(f.name, (e.target as HTMLTextAreaElement).value)} />
							: <input id={fid} type="text" value={value} placeholder={f.placeholder} spellcheck={false} autocomplete="off" disabled={v.busy}
								aria-invalid={error ? true : undefined} onInput={e => onType(f.name, (e.target as HTMLInputElement).value)} onKeyDown={enter} />}
						{f.file && <input type="file" aria-label={t('sewr.core.common.label_a_file', '{label}: a file', { label: f.label })} disabled={v.busy} onChange={e => void pick(f.name, e)} />}
						{help && <p class="help muted">{help}</p>}
						{error && <p class="field-error">{error}</p>}
					</div>
				);
			})}
			<div class="actions">
				{(fields || !v.busy) && <button type="button" class="secondary" disabled={v.busy} onClick={e => onRun(e)}>{v.busy ? ASKING() : runLabel(v.action)}</button>}
				{!fields && v.busy && <span class="muted small">{ASKING()}</span>}
				<button type="button" class="link" onClick={onClose}>{t('sewr.core.common.close', 'Close')}</button>
			</div>
			{v.said.length > 0 && <ul class={v.said.some(s => s.error) ? 'error small' : 'muted small'} data-state={v.said.some(s => s.error) ? 'bad' : undefined} role="status">
				{v.said.map((s, k) => <li key={k}>{s.text}</li>)}
			</ul>}
			{v.show && <>
				<textarea class="proto-text" readOnly spellcheck={false} rows={Math.min(20, v.show.text.split('\n').length)} aria-label={t('sewr.web.screens.action-panel.text', 'Text')} value={v.show.text}
					onFocus={e => (e.target as HTMLTextAreaElement).select()} />
				{qr && 'matrix' in qr && <QrCode matrix={qr.matrix} />}
				{qr && 'say' in qr && <p class="muted small">{qr.say}</p>}
				<div class="actions">
					<button type="button" class="secondary" onClick={() => void copy()}>{t('sewr.web.screens.action-panel.copy', 'Copy')}</button>
					<button type="button" class="secondary" onClick={() => saveFile(v.show!.name, new TextEncoder().encode(v.show!.text))}>{t('sewr.web.screens.action-panel.download', 'Download {name}', { name: v.show.name })}</button>
				</div>
			</>}
			{copied && <p class="muted small" role="status">{copied}</p>}
		</div>
	);
}

// a value, a state's with its mark
const Value = ({ v }: { v: StatusValue }) => (v.state === undefined ? <span class={v.empty ? 'muted' : 'addr'} data-state={v.empty ? 'empty' : undefined}>{v.text}</span>
	: <><span class="dot" data-state={v.state ? 'up' : 'down'} aria-hidden="true" /> {v.text}</>);

// a protocol's state under an interface's row
export function ProtoStatusView({ view }: { view: StatusView }) {
	return <>
		{view.note && <p class="muted small">{view.note}</p>}
		{view.blocks.map((b, k) => (b.type === 'values'
			? <p key={k} class="muted small">
				{b.title && <strong>{b.title}: </strong>}
				{b.items.map((it, j) => <Fragment key={j}>{j > 0 && ' · '}{it.label}: <Value v={it.value} /></Fragment>)}
			</p>
			: <Fragment key={k}>
				{b.title && <p class="small"><strong>{b.title}</strong></p>}
				{b.rows.length === 0 ? <p class="muted small">{b.empty ?? protect('state', t('sewr.core.common.none_listed', 'None.'))}</p>
					: <div class="table-scroll">
						<table class="stack small">
							<thead><tr>{b.columns.map(c => <th key={c} scope="col">{c}</th>)}</tr></thead>
							<tbody>
								{b.rows.map((r, j) => <tr key={j}>{r.map((x, c) => <td key={c} data-label={b.columns[c]}><Value v={x} /></td>)}</tr>)}
							</tbody>
						</table>
					</div>}
			</Fragment>))}
	</>;
}
