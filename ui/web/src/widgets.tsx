// The blocks of a package's page that do more than show rows: a job's log,
// a file to download, a QR code, a file edited on the router, a file
// uploaded to it. What they
// say is core's (views/plugin-page.ts); everything is text, and the QR
// code numbers (qr-code.tsx).

import { type Block, downloadView, fileView, jobLogView, type PluginPageData, protect, qrOf, type Row, t, UPLOAD_BLOCK_WORDS, type UploadFile, uploadView } from '@sewr/core';
import { useId, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { ConfirmBox, useConfirm } from './confirm.tsx';
import { JobOutputView } from './job-output.tsx';
import { Loading } from './parts.tsx';
import { QrCode } from './qr-code.tsx';
import { pickedText, saveFile } from './save-file.ts';

function Said({ said }: { said?: { text: string; error?: boolean }[] }) {
	const errors = said?.filter(s => s.error) ?? [];
	const notes = said?.filter(s => !s.error) ?? [];
	// (the status region is always there, as a screen reader needs it to announce what's put in it)
	return <>
		<ul class="muted small" role="status">{notes.map((s, k) => <li key={k}>{s.text}</li>)}</ul>
		{errors.length > 0 && <ul class="error small" data-state="bad" role="alert">{errors.map((s, k) => <li key={k}>{s.text}</li>)}</ul>}
	</>;
}

const Titled = ({ title, children }: { title?: string; children: ComponentChildren }) => <section class="card">{title && <h2>{title}</h2>}{children}</section>;

export function LogBlock({ block: b, d }: { block: Extract<Block, { type: 'log' }>; d: PluginPageData }) {
	const v = jobLogView(d, b), { job } = v;
	return (
		<Titled title={b.title}>
			{v.error && <p class="error" data-state="bad" role="alert">{v.error}</p>}
			{v.loading && <Loading />}
			{v.none && <p class="muted" data-state="empty">{v.none}</p>}
			{job && <>
				<p>
					{job.running && <><span class="spinner" aria-hidden="true" />{' '}</>}
					{job.title && <strong>{job.title} </strong>}
					<span class={job.running || !job.code ? 'muted' : 'error'} data-state={job.running ? undefined : job.code === 0 ? 'ok' : job.code ? 'bad' : undefined}>{v.outcome}</span>
				</p>
				{v.cut && <p class="muted small">{v.cut}</p>}
				<JobOutputView job={job.id} text={v.text} label={b.title ?? t('sewr.core.common.output', 'Output')} none={v.blank} />
			</>}
		</Titled>
	);
}

export function DownloadBlock({ block: b, d }: { block: Extract<Block, { type: 'download' }>; d: PluginPageData }) {
	const confirm = useConfirm<string>();
	const v = downloadView(d, b);
	const q = v.question;
	const run = async () => {
		const f = await d.download(b);
		if (!f) return;
		saveFile(f.name, f.bytes);
		// not kept: what's said of it stays
		d.closeDownload(b, { text: protect('state', t('sewr.web.widgets.saved_as', 'Saved as {name}.', { name: f.name })) + (f.notes.length ? ` ${f.notes.join(' ')}` : '') });
	};
	return (
		<Titled title={b.title}>
			{b.note && <p class="muted pre-line">{b.note}</p>}
			{v.secret && <p class="notice" data-state="warn">{v.secret}</p>}
			<div class="actions">
				<button type="button" class="secondary" disabled={v.disabled} aria-expanded={q ? !!confirm.asking : undefined}
					onClick={e => (q ? confirm.ask('go', e) : void run())}>{v.label}</button>
			</div>
			{confirm.asking && q && <ConfirmBox label={b.label} hint={confirm.hint} cancelRef={confirm.cancelRef} onCancel={confirm.cancel} danger={false} confirm={q.label} disabled={v.disabled}
				onConfirm={e => {
					if (confirm.accept(e)) void run();
				}}>
				<p class="pre-line">{q.ask}</p>
			</ConfirmBox>}
			<Said said={v.said} />
		</Titled>
	);
}

export function QrBlock({ block: b, rows }: { block: Extract<Block, { type: 'qr' }>; rows: Row[] }) {
	const qr = qrOf(b, rows);
	return <>
		{'matrix' in qr ? <QrCode matrix={qr.matrix} label={b.title ?? t('sewr.web.widgets.qr_code', 'QR code')} /> : <p class="muted">{qr.say}</p>}
		{b.note && <p class="muted small pre-line">{b.note}</p>}
	</>;
}

// Its own Save, writing at once: the page's form has no part in it, and it
// says so. What's edited stays in the page's controller, across its tabs.
export function FileBlock({ block: b, d }: { block: Extract<Block, { type: 'file' }>; d: PluginPageData }) {
	const confirm = useConfirm<string>();
	const v = fileView(d, b);
	const q = v.question;
	const pick = async (e: Event) => {
		const got = await pickedText(e);
		if (got) d.fileIn(b.read, got);
	};
	return (
		<Titled title={b.title}>
			{b.note && <p class="muted pre-line">{b.note}</p>}
			{v.error && <p class="error" data-state="bad" role="alert">{v.error}</p>}
			{v.loading && <Loading />}
			{v.shown && <>
				<p class="muted small">{v.saying}</p>
				<div class="field">
					<textarea class="proto-text" rows={Math.min(24, Math.max(8, v.text.split('\n').length + 1))} spellcheck={false} autoCapitalize="off" autocomplete="off" readOnly={!v.writable}
						aria-label={b.title ?? t('sewr.web.widgets.the_file', 'The file')} value={v.text} onInput={e => d.editFile(b.read, (e.target as HTMLTextAreaElement).value)} />
					{v.writable && <input type="file" aria-label={t('sewr.web.widgets.a_file_from_this_device', '{title}: a file from this device', { title: b.title ?? t('sewr.web.widgets.the_file', 'The file') })} onChange={e => void pick(e)} />}
				</div>
				{v.writable && <div class="actions">
					<button type="button" disabled={v.saveDisabled} aria-expanded={q ? !!confirm.asking : undefined}
						onClick={e => (q ? confirm.ask('go', e) : void d.saveFile(b))}>{v.saveLabel}</button>
					{v.drop && <button type="button" class="link" disabled={v.dropDisabled} onClick={() => void d.loadFile(b.read)}>{v.drop}</button>}
				</div>}
				{confirm.asking && q && <ConfirmBox label={q.label} hint={confirm.hint} cancelRef={confirm.cancelRef} onCancel={confirm.cancel} danger={false} confirm={q.label} disabled={v.saveDisabled}
					onConfirm={e => {
						if (confirm.accept(e)) void d.saveFile(b);
					}}>
					<p class="pre-line">{q.ask}</p>
				</ConfirmBox>}
			</>}
			{v.again && <div class="actions"><button type="button" class="secondary" onClick={() => void d.loadAgain(b.read)}>{v.again}</button></div>}
			<Said said={v.said} />
		</Titled>
	);
}

// a file chosen, read a chunk at a time as it's sent
const chosenFile = (f: File): UploadFile => ({
	name: f.name, size: f.size,
	open: async () => ({ data: { size: f.size, read: async (offset, length) => new Uint8Array(await f.slice(offset, offset + length).arrayBuffer()) } }),
});

// A file sent to the package's own object and checked there (core's
// PageUpload), as the Packages page's upload card: what the router has
// from an earlier visit or another session, the file's field, progress
// and cancel, the upload held and what its check said.
export function UploadBlock({ block: b, d }: { block: Extract<Block, { type: 'upload' }>; d: PluginPageData }) {
	const id = useId();
	const [file, setFile] = useState<File>();
	const [inputKey, setInputKey] = useState(0);
	const up = d.upload!;
	const v = uploadView(d.state.upload, b, d.callOut());
	const remove = async (id: string) => {
		await up.remove(id);
		setFile(undefined);
		setInputKey(k => k + 1);
	};
	return (
		<Titled title={b.title}>
			{b.note && <p class="muted pre-line">{b.note}</p>}
			<form noValidate onSubmit={e => {
				e.preventDefault();
				void up.send(file && chosenFile(file));
			}}>
				<div class="field">
					<label for={`${id}-file`}>{UPLOAD_BLOCK_WORDS.file}</label>
					<input key={inputKey} id={`${id}-file`} type="file" accept={v.accept} disabled={v.busy} aria-describedby={`${id}-help`}
						onChange={e => setFile((e.target as HTMLInputElement).files?.[0])} />
					<p class="muted small" id={`${id}-help`}>{v.help}</p>
				</div>
				{v.other && <p class="muted small">{v.other}</p>}
				{v.infoError && <p class="muted small">{v.infoError}</p>}
				<div class="actions">
					<button type="submit" class="secondary" disabled={v.busy || !file}>{v.label}</button>
					{v.cancel && <button type="button" class="secondary" onClick={up.cancel}>{UPLOAD_BLOCK_WORDS.cancel}</button>}
				</div>
				{v.progress && <progress max={v.progress.max} value={v.progress.value} aria-label={t('sewr.core.common.upload', 'Upload')} />}
			</form>
			{v.earlier && <div class="card-part">
				<p>{v.earlier.text}</p>
				<div class="actions">
					<button type="button" class="secondary" disabled={v.busy || !v.earlier.checkable} onClick={() => void up.check(v.earlier!.upload)}>{UPLOAD_BLOCK_WORDS.checkEarlier}</button>
					<button type="button" class="secondary" disabled={v.busy} onClick={() => void remove(v.earlier!.upload.id)}>{UPLOAD_BLOCK_WORDS.remove}</button>
				</div>
			</div>}
			{v.held && <div class="card-part">
				<p>{v.held.text}</p>
				<div class="actions">
					{v.held.again && <button type="button" class="secondary" disabled={v.busy} onClick={() => void up.check()}>{UPLOAD_BLOCK_WORDS.checkAgain}</button>}
					<button type="button" class="secondary" disabled={v.busy} onClick={() => void remove(v.held!.id)}>{UPLOAD_BLOCK_WORDS.remove}</button>
				</div>
			</div>}
			<Said said={v.said} />
		</Titled>
	);
}
