// The Packages page's parts beyond its lists: apk's options for the page's
// actions, a package's details (dependencies, what needs it, files), an
// uploaded .apk (uploaded, checked, installed) and the feeds files. What
// they say and do is core's (views/packages.ts), as in the terminal.

import {
	DETAILS_WORDS, detailLines, detailsErrorText, earlierPackageText, FEED_WORDS, feedLabel, FEEDS_INTRO, FEEDS_TITLE, feedsLoadErrorText, FeedsEditor,
	feedTooLongText, feedView, filesNote, loadPackageUploadInfo, OPTION_WORDS, OPTIONS_NOTE, OPTIONS_TITLE, otherText, type PackageActions,
	type PackageDetails, packageError, PackageUpload, packageUploadButtonText, type PageOptions, sha256Hex, toHex, UPLOAD_INTRO, UPLOAD_TITLE, UPLOAD_WORDS,
	uploadFacts, uploadVerdictText, type Client, packageActionQuestion, type JobWatch, URL_WORDS, packageUrlShown, downloadQuestion, FETCH_KEY, FETCHING_NOTE,
	listedText, afterTranslationsText, AFTER_WORDS, TRANSLATIONS_KEY, URL_MAX, listedByName, uploadWaits,
} from '@sewr/core';
import type { ComponentChildren } from 'preact';
import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { ConfirmBox, useConfirm } from '../confirm.tsx';
import type { ScreenProps } from '../pages.ts';
import { Loading } from '../parts.tsx';
import { useController, useLoad, useStore } from '../hooks.ts';
import { t } from '@sewr/core';

export function OptionsCard({ actions, busy }: { actions: PackageActions; busy: boolean }) {
	const { options } = useStore(actions);
	const flag = (k: keyof PageOptions) => (
		<div class="field field-flag" key={k}>
			<label>
				<input type="checkbox" checked={options[k]} disabled={busy} onChange={e => actions.setOption(k, (e.target as HTMLInputElement).checked)} />
				{OPTION_WORDS[k]}
			</label>
		</div>
	);
	return (
		<section class="card">
			<h2>{OPTIONS_TITLE()}</h2>
			{OPTIONS_NOTE() && <p class="muted">{OPTIONS_NOTE()}</p>}
			{flag('simulate')}{flag('overwrite')}{flag('dependents')}
		</section>
	);
}

// a package's details under its row
export function DetailsBlock({ details }: { details: PackageDetails }) {
	const { info, loading, error } = useStore(details);
	if (loading) return <p class="muted small">{DETAILS_WORDS.loading}</p>;
	if (error) return <p class="error" data-state="bad" role="alert">{detailsErrorText(error)}</p>;
	if (info === null) return <p class="muted small">{DETAILS_WORDS.notFound}</p>;
	if (!info) return null;
	const note = filesNote(info);
	return (
		<div class="package-details">
			<dl class="facts">
				{detailLines(info).flatMap(l => [<dt key={`${l.label}-t`}>{l.label}</dt>, <dd key={l.label} class={l.mono ? 'mono' : undefined}>{l.text}</dd>])}
			</dl>
			{info.files && info.files.length > 0 && <details>
				<summary>{DETAILS_WORDS.files} ({info.filesCount ?? info.files.length})</summary>
				<ul class="file-list mono">{info.files.map(f => <li key={f}>{f}</li>)}</ul>
			</details>}
			{note && <p class="muted small">{note}</p>}
		</div>
	);
}

// the file chosen, read whole, hashed while it's sent
async function fileHash(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
	if (globalThis.crypto?.subtle) return toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
	return sha256Hex(bytes);
}
const packageFile = (file: File) => ({
	name: file.name, size: file.size,
	open: async () => {
		const bytes = new Uint8Array(await file.arrayBuffer());
		const hashing = fileHash(bytes);
		return { data: bytes, hash: () => hashing };
	},
});

// byName: the page's row to install a package by name (the lists have the upload's)
export function UploadCard({ ubus, onExpired, actions, client, busy: jobBusy, mayUntrusted, watch, byName }: Pick<ScreenProps, 'ubus' | 'onExpired'> & {
	actions: PackageActions; client: Client; busy: boolean; mayUntrusted: boolean; watch: JobWatch; byName: (p: { name: string; version: string }) => ComponentChildren;
}) {
	const id = useId();
	const info = useLoad(() => loadPackageUploadInfo(ubus), packageError, onExpired, true, [ubus]);
	const up = useController(() => new PackageUpload(ubus, { expired: onExpired, changed: () => void info.reload() }, watch), [ubus, watch], { expired: onExpired, changed: () => void info.reload() });
	const s = useStore(up);
	const { starting, error: actError } = useStore(actions);
	const [file, setFile] = useState<File>();
	const [inputKey, setInputKey] = useState(0);
	const [url, setUrl] = useState('');
	const [urlTouched, setUrlTouched] = useState(false);
	const confirm = useConfirm<'install' | 'download'>();
	const { job } = useStore(watch);
	const fetchingNow = !!s.fetching || starting === FETCH_KEY;
	// a download started: the field and its button disable, and focus goes
	// to the job's Stop (once it's there), else the card's heading, not the page
	const heading = useRef<HTMLHeadingElement>(null);
	const moved = useRef(false); // focus put there for a download (back on the heading once Stop goes)
	const ran = useRef(false);   // the download started (else, once it's no longer starting, it didn't)
	useEffect(() => {
		const at = document.activeElement;
		const lost = !at || at === document.body || (at as HTMLButtonElement).disabled || at === heading.current;
		if (s.fetching) ran.current = true;
		if (!fetchingNow) {
			// ended: the heading; didn't start: back to the URL to change it
			if (moved.current && lost) (ran.current ? heading.current : document.getElementById(`${id}-url`))?.focus();
			moved.current = false;
			ran.current = false;
			return;
		}
		if (!lost) return;
		const stop = document.querySelector<HTMLButtonElement>('#package-job [data-stop]');
		(stop && !stop.disabled ? stop : heading.current)?.focus();
		moved.current = true;
	}, [fetchingNow, !!s.fetching, job?.id, job?.running]);
	if (info.error && !info.data) return <section class="card"><h2>{UPLOAD_TITLE()}</h2><p class="error" data-state="bad" role="alert">{info.error}</p></section>;
	if (!info.data) return <section class="card"><h2>{UPLOAD_TITLE()}</h2><Loading /></section>;
	const i = info.data;
	const { phase, uploaded, checked, error, untrusted } = s;
	const busy = phase !== 'idle';
	const opts = actions.options('install_file', up.installOptions());
	const q = packageActionQuestion('install_file', checked?.package?.name ?? uploaded?.name ?? '', client, { opts });
	const blocked = up.blocked(mayUntrusted);
	const send = (e: SubmitEvent) => {
		e.preventDefault();
		if (uploadWaits(job)) return;
		confirm.cancel();
		void up.upload(file && packageFile(file), i);
	};
	const discard = async () => {
		await up.discard(i.upload);
		setFile(undefined);
		setInputKey(k => k + 1);
	};
	const install = (e: MouseEvent) => {
		if (q) return confirm.ask('install', e);
		void up.install(actions, mayUntrusted);
	};
	const verdict = checked && uploadVerdictText(checked, uploaded?.name ?? '');
	const urlError = packageUrlShown(url, urlTouched);
	const dq = downloadQuestion(url);
	const downloading = fetchingNow;
	const waits = uploadWaits(job);
	// Enter in the field, or Download: an http URL is asked first (never
	// downloaded from here: only the question's yes, for this URL, does)
	const fetchUrl = (e: SubmitEvent) => {
		e.preventDefault();
		// the field as it is now (a submit can come before the last input's render)
		const typed = ((e.currentTarget as HTMLFormElement).elements.namedItem('url') as HTMLInputElement).value;
		setUrl(typed);
		setUrlTouched(true);
		if (packageUrlShown(typed, true) || busy || jobBusy || downloading) return;
		if (downloadQuestion(typed)) return confirm.show('download', new MouseEvent('click'));
		confirm.cancel();
		void up.download(actions, typed);
	};
	const listed = checked && listedText(checked);
	const named = checked && listedByName(checked);
	const { after } = s;
	return (
		<section class="card">
			<h2 ref={heading} tabIndex={-1}>{UPLOAD_TITLE()}</h2>
			<p class="muted">{UPLOAD_INTRO()}</p>
			<form onSubmit={send} noValidate>
				<div class="field">
					<label for={`${id}-file`}>{UPLOAD_WORDS.file}</label>
					<input key={inputKey} id={`${id}-file`} type="file" accept=".apk" disabled={busy} onChange={e => {
						up.choose();
						confirm.cancel();
						setFile((e.target as HTMLInputElement).files?.[0]);
					}} />
				</div>
				{i.otherUpload && !uploaded && <p class="muted small">{otherText('package', i.otherUploadSize)}</p>}
				<div class="actions">
					<button type="submit" class="secondary" disabled={busy || !file || !!waits} aria-describedby={waits ? `${id}-waits` : undefined}>{packageUploadButtonText(s)}</button>
					{phase === 'uploading' && <button type="button" class="secondary" onClick={up.cancel}>{UPLOAD_WORDS.cancel}</button>}
				</div>
				{phase === 'uploading' && <progress max={s.total} value={s.progress} aria-label={t('sewr.core.common.upload', 'Upload')} />}
				{waits && <p id={`${id}-waits`} class="muted small">{waits}</p>}
			</form>
			<form onSubmit={fetchUrl} noValidate>
				<div class="field">
					<label for={`${id}-url`}>{URL_WORDS.url}</label>
					<input id={`${id}-url`} name="url" type="url" inputMode="url" autoCapitalize="off" autoCorrect="off" spellcheck={false} maxLength={URL_MAX} placeholder={URL_WORDS.placeholder}
						value={url} disabled={downloading} aria-invalid={urlError ? true : undefined} aria-describedby={urlError ? `${id}-url-error` : undefined}
						onInput={e => {
							setUrl((e.target as HTMLInputElement).value);
							if (confirm.asking === 'download') confirm.cancel();
						}} onBlur={() => setUrlTouched(true)} />
					{urlError && <p id={`${id}-url-error`} class="field-error">{urlError}</p>}
				</div>
				<div class="actions">
					<button type="submit" class="secondary" disabled={busy || jobBusy || downloading || !url.trim()} aria-expanded={dq ? confirm.asking === 'download' : undefined}>
						{downloading ? URL_WORDS.downloading : `${URL_WORDS.download}${dq ? '…' : ''}`}
					</button>
				</div>
			</form>
			{dq && confirm.asking === 'download' && <ConfirmBox label={dq.label} hint={confirm.hint} cancelRef={confirm.cancelRef} onCancel={confirm.cancel}
				confirm={dq.label} disabled={busy || jobBusy || downloading} onConfirm={e => confirm.accept(e) && void up.download(actions, url, dq.url)}>
				<p><strong>{dq.ask}</strong> {dq.detail}</p>
			</ConfirmBox>}
			{s.fetching && FETCHING_NOTE() && <p class="muted" role="status">{FETCHING_NOTE()}</p>}
			{actError?.key === FETCH_KEY && <p class="error" data-state="bad" role="alert">{actError.text}</p>}
			{!uploaded && !busy && i.upload && <div class="card-part">
				<p>{earlierPackageText(i.upload)}</p>
				<div class="actions">
					<button type="button" class="secondary" disabled={i.upload.received !== i.upload.size} onClick={() => void up.checkEarlier(i.upload!)}>{UPLOAD_WORDS.checkEarlier}</button>
					<button type="button" class="secondary" onClick={() => void discard()}>{UPLOAD_WORDS.remove}</button>
				</div>
			</div>}
			{error && <p class="error" data-state="bad" role="alert">{error}</p>}
			{uploaded && checked && verdict && <div class="card-part" role="status">
				<p class={verdict.tone === 'ok' ? undefined : verdict.tone === 'bad' ? 'error' : 'notice'} data-state={verdict.tone === 'ok' ? 'ok' : verdict.tone}>{verdict.text}</p>
				<dl class="facts">
					{uploadFacts(checked, uploaded.localHash).flatMap(f => [<dt key={`${f.label}-t`}>{f.label}</dt>, <dd key={f.label} class={f.bad ? 'error' : f.mono ? 'mono hash' : undefined}>{f.text}</dd>])}
				</dl>
				{checked.valid && !checked.trusted && mayUntrusted && <div class="field field-flag">
					<label>
						<input type="checkbox" checked={untrusted} disabled={busy || jobBusy} onChange={e => up.allowUntrusted((e.target as HTMLInputElement).checked)} />
						{UPLOAD_WORDS.untrusted}
					</label>
				</div>}
				{listed && <p class="notice" data-state="warn">{listed}</p>}
				{named && byName(named)}
				{blocked && <p class="muted small">{blocked}</p>}
				<div class="actions">
					<button type="button" disabled={!!blocked || jobBusy} aria-expanded={q ? confirm.asking === 'install' : undefined} onClick={install}>
						{opts.simulate ? UPLOAD_WORDS.simulate : UPLOAD_WORDS.install}
					</button>
					<button type="button" class="secondary" disabled={busy} onClick={() => void discard()}>{UPLOAD_WORDS.remove}</button>
				</div>
				{q && confirm.asking === 'install' && <ConfirmBox label={q.label} strong={q.strong} hint={confirm.hint} cancelRef={confirm.cancelRef} onCancel={confirm.cancel}
					confirm={q.label} disabled={jobBusy} onConfirm={e => confirm.accept(e) && void up.install(actions, mayUntrusted)}>
					<p><strong>{q.ask}</strong> {q.detail}</p>
				</ConfirmBox>}
			</div>}
			{after && !after.job && <div class="card-part" role="status">
				{!after.install && !after.error && <p class="muted">{AFTER_WORDS.loading}</p>}
				{after.error && <p class="error" data-state="bad">{after.error}</p>}
				{after.install && <p>{afterTranslationsText(after.name, after.install)}</p>}
				{(after.install || after.error) && <div class="actions">
					{after.install && <button type="button" disabled={jobBusy} onClick={() => void up.installTranslations(actions)}>{AFTER_WORDS.install(after.install.length, !!actions.options('install').simulate)}</button>}
					<button type="button" class="secondary" onClick={up.skipTranslations}>{AFTER_WORDS.skip}</button>
				</div>}
				{actError?.key === TRANSLATIONS_KEY && <p class="error" data-state="bad" role="alert">{actError.text}</p>}
			</div>}
		</section>
	);
}

export function FeedsCard({ ubus, onExpired, canWrite }: Pick<ScreenProps, 'ubus' | 'onExpired'> & { canWrite: boolean }) {
	const id = useId();
	const e = useController(() => new FeedsEditor(ubus), [ubus], { expired: onExpired });
	const s = useStore(e);
	useEffect(() => void e.load(), [e]);
	return (
		<section class="card">
			<h2>{FEEDS_TITLE()}</h2>
			<p class="muted">{FEEDS_INTRO()}</p>
			{s.loadError ? <p class="error" data-state="bad" role="alert">{feedsLoadErrorText(s.loadError)} <button class="link" onClick={() => void e.load()}>{t('sewr.core.common.retry', 'Retry')}</button></p>
				: !s.files ? <Loading />
				: s.files.map(f => {
					const text = e.text(f.id);
					const v = feedView(f, text);
					const result = s.results[f.id];
					const busy = s.busy === f.id;
					return (
						<form key={f.id} class="flow" noValidate onSubmit={ev => {
							ev.preventDefault();
							void e.save(f.id);
						}}>
							<div class="field">
								<label for={`${id}-${f.id}`} class="mono">{feedLabel(f)}</label>
								{f.unreadable ? <p class="error" data-state="bad">{t('sewr.core.common.cant_read_path', 'Can\'t read {path}.', { path: f.path })}</p>
									: <textarea id={`${id}-${f.id}`} rows={Math.min(10, Math.max(3, text.split('\n').length))} spellcheck={false} autoCapitalize="off" autocomplete="off"
										class="mono" value={text} readOnly={!canWrite} disabled={busy} aria-invalid={v.errors.length || v.tooLong ? true : undefined}
										aria-describedby={v.errors.length || v.tooLong ? `${id}-${f.id}-error` : undefined}
										onInput={x => e.edit(f.id, (x.target as HTMLTextAreaElement).value)} />}
								{(v.errors.length > 0 || v.tooLong) && <ul class="field-error" id={`${id}-${f.id}-error`}>
									{v.tooLong && <li>{feedTooLongText()}</li>}
									{v.errors.slice(0, 5).map(x => <li key={x.line}>{t('sewr.core.common.line_error', 'Line {line}: {error}', { line: x.line, error: x.error })}</li>)}
								</ul>}
							</div>
							{canWrite && !f.unreadable && <div class="actions">
								<button type="submit" disabled={!!s.busy || !v.dirty || v.errors.length > 0 || v.tooLong}>{busy ? FEED_WORDS.saving : FEED_WORDS.save}</button>
								{v.dirty && <button type="button" class="secondary" disabled={!!s.busy} onClick={() => e.undo(f.id)}>{FEED_WORDS.undo}</button>}
							</div>}
							{result && <p class={result.ok ? 'muted' : 'error'} data-state={result.ok ? 'ok' : 'bad'} role={result.ok ? 'status' : 'alert'}>{result.text}</p>}
						</form>
					);
				})}
		</section>
	);
}
