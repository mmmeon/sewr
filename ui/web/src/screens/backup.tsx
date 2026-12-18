// Backup: download a configuration backup (with the installed packages'
// list, if asked), restore one (upload, check, then restore and restart),
// the packages a restored list has and the router doesn't (installed as a
// package job, asked first), the extra files a backup keeps
// (/etc/sysupgrade.conf), raw flash partitions where the router has them,
// and factory reset. Through the sewr-backup plugin; restoring and
// resetting can't be undone, so they're asked first, with the router's
// name typed.

import {
	BACKUP_READ_ONLY, BACKUP_WORDS, backupAccess, backupError, BackupRestore, checkButtonText, checkedText, confirmNameText, KEEP_INTRO, KeepEditor, keepLoadErrorText,
	keepTooLongText, keepView, loadResetInfo, type NameFailed, nameTyped, NOT_ALLOWED, RESET_INTRO, RESET_SIGN_IN, RESET_UNSUPPORTED, ResetAction, resetFollowText, resetInfoErrorText,
	resetQuestion, type ResetInfo, resetStateText, RESETTING_TEXT, RESTORE_FILE_HELP, RESTORE_INTRO, restartingTitle, restoreAsked, restoreFollowText, restoreQuestion, RESTORED_SIGN_IN, restoringText, STILL_UP_TEXT,
	FLASH_INTRO, FLASH_TITLE, FLASH_WORDS, FlashBackup, flashButtonText, flashFileName, flashLoadErrorText, flashNote, flashProgressText, flashRowText, flashSavedText, type FlashSink,
	anotherRuns, forgetAfterInstall, forgetQuestion, fromText, OPTION_WORDS, PackageActions, packagesAccess, PackageReinstall, REINSTALL_KEY, REINSTALL_TITLE, REINSTALL_WORDS, reinstallIntroOf, reinstallLoadErrorText,
	reinstallQuestion, reinstallRows,
	pageTitle,
} from '@sewr/core';
import { useEffect, useId, useState } from 'preact/hooks';
import { DownloadCard, FileList } from '../backup-download.tsx';
import JobDialog from '../job-dialog.tsx';
import { JobCard, useJob } from '../package-job.tsx';
import { saveBlob } from '../save-file.ts';
import { focusMain } from '../focus.ts';
import { ConfirmBox, useConfirm } from '../confirm.tsx';
import { useController, useLoad, useStore } from '../hooks.ts';
import { useAccess, useRestartWatch } from '../screen-hooks.ts';
import type { ScreenProps } from '../pages.ts';
import { Loading, PagePending } from '../parts.tsx';
import { t, typeNameParts } from '@sewr/core';

const CHECKS = [...Object.values(backupAccess), packagesAccess.start, packagesAccess.job, packagesAccess.stop];

export default function BackupScreen(props: ScreenProps) {
	const { known, may } = useAccess(props.ubus, CHECKS, props.onExpired);
	// the router's name, for confirming ('' if it gave none), and whether
	// it can be reset
	const info = useLoad(() => loadResetInfo(props.ubus), backupError, props.onExpired, may(backupAccess.resetInfo), [props.ubus]);
	const reset: ResetInfo | undefined = info.data;
	// they couldn't be read: said where they're needed, with a retry (or,
	// this account not allowed to read them, why not)
	const failed: LoadFailed | undefined = !known || may(backupAccess.resetInfo)
		? (!info.data && info.error ? { error: info.error, retry: () => void info.reload() } : undefined)
		: { denied: true };
	// once a restore or reset is under way, nothing else on the page runs
	const [gone, setGone] = useState<'restore' | 'reset'>();

	if (!known) return <PagePending title={pageTitle('/backup')} />;
	return (
		<main class="page">
			{gone ? <Restarting {...props} what={gone} /> : <>
				{may(backupAccess.backup, backupAccess.read) && <DownloadCard {...props} hostname={reset?.hostname ?? ''} packages />}
				{may(backupAccess.upload, backupAccess.check, backupAccess.restore) && <RestoreCard {...props} hostname={reset?.hostname} failed={failed} onRestarting={() => setGone('restore')} />}
				{may(backupAccess.packageList) && <ReinstallCard {...props} mayInstall={may(packagesAccess.start, packagesAccess.job)} mayStop={may(packagesAccess.stop)} mayForget={may(backupAccess.forgetList)} />}
				{may(backupAccess.keep) && <KeepCard {...props} canWrite={may(backupAccess.setKeep)} />}
				{may(backupAccess.flashList) && <FlashCard {...props} hostname={reset?.hostname ?? ''} mayRead={may(backupAccess.flashRead)} />}
				{may(backupAccess.reset) && (reset ? <ResetCard {...props} info={reset} onRestarting={() => setGone('reset')} />
					: failed && <section class="card">
						<h2>{BACKUP_WORDS.reset}</h2>
						{failed.denied ? <p class="error" data-state="bad" role="alert">{t('sewr.web.screens.backup.can_t_confirm_a_reset', 'Can\'t confirm a reset without the router\'s name: {not_allowed}', { not_allowed: NOT_ALLOWED() })}</p>
							: <p class="error" data-state="bad" role="alert">{resetInfoErrorText(failed.error)} <button class="link" onClick={failed.retry}>{t('sewr.core.common.retry', 'Retry')}</button></p>}
					</section>)}
				{!may(backupAccess.reset) && may(backupAccess.resetInfo) && <section class="card">
					<h2>{BACKUP_WORDS.reset}</h2>
					{reset && <p>{resetStateText(reset)}</p>}
					{!may(backupAccess.backup, backupAccess.read) && !may(backupAccess.upload, backupAccess.check, backupAccess.restore)
						&& <p class="muted" data-state="read-only">{BACKUP_READ_ONLY()}</p>}
				</section>}
			</>}
		</main>
	);
}

// what couldn't be loaded, and loading it again; or it isn't allowed
type LoadFailed = NameFailed & { retry?: () => void };

// --- restore

function RestoreCard({ ubus, onExpired, hostname, failed, onRestarting }: ScreenProps & { hostname?: string; failed?: LoadFailed; onRestarting: () => void }) {
	const id = useId();
	const [file, setFile] = useState<File>();
	const c = useController(() => new BackupRestore(ubus), [ubus], { expired: () => onExpired() });
	const st = useStore(c);
	const { phase, checked, error, restarting } = st;
	const [typed, setTyped] = useState('');
	const confirm = useConfirm<'restore'>();
	useEffect(() => {
		if (restarting) onRestarting();
	}, [restarting]);

	const choose = (e: Event) => {
		const input = e.target as HTMLInputElement;
		setFile(input.files?.[0]);
		c.clear();
		confirm.cancel();
	};
	const check = (e: SubmitEvent) => {
		e.preventDefault();
		confirm.cancel();
		void c.check(file && { name: file.name, read: async () => new Uint8Array(await file.arrayBuffer()) });
	};
	const restore = (e: MouseEvent) => {
		if (!checked || !nameTyped(hostname, typed) || !confirm.accept(e)) return;
		void c.restore(typed, hostname, restoreAsked(checked));
	};

	const said = checked && checkedText(checked.name, checked.info);
	const busy = phase !== 'idle';
	const q = checked && restoreQuestion(checked.name, checked.info.files.length, checked.info.kept, checked.info.outside);
	return (
		<section class="card">
			<h2>{BACKUP_WORDS.restore}</h2>
			<p class="muted">{RESTORE_INTRO()}</p>
			<form class="flow" onSubmit={check} noValidate>
				<div class="field">
					<label for={`${id}-file`}>{BACKUP_WORDS.backupFile}</label>
					<input id={`${id}-file`} type="file" accept=".tar.gz,.tgz,application/gzip,application/x-gzip" disabled={busy} onChange={choose} />
					<p class="help muted">{RESTORE_FILE_HELP()}</p>
				</div>
				<div class="actions">
					<button type="submit" class="secondary" disabled={busy || !file}>{checkButtonText(st)}</button>
				</div>
			</form>
			{error && <p class="error" data-state="bad" role="alert">{error}</p>}
			{checked && said && q && <div class="card-part" role="status">
				<p class={said.bad ? 'error' : undefined} data-state={said.bad ? 'bad' : undefined}>{said.text}</p>
				<FileList info={checked.info} />
				{!said.bad && <div class="actions">
					<button type="button" class="danger" disabled={busy} aria-expanded={confirm.asking === 'restore'} onClick={e => confirm.ask('restore', e)}>{BACKUP_WORDS.restoreButton}</button>
				</div>}
				{!said.bad && confirm.asking === 'restore' && <ConfirmBox label={t('sewr.web.screens.backup.restore_the_backup', 'Restore the backup')} strong hint={confirm.hint} cancelRef={confirm.cancelRef}
					onCancel={confirm.cancel} onConfirm={restore} confirm={q.label} disabled={busy || !nameTyped(hostname, typed)}>
					<p><strong>{q.ask}</strong> {q.detail}</p>
					<ConfirmName id={`${id}-name`} hostname={hostname} failed={failed} value={typed} onInput={setTyped} />
				</ConfirmBox>}
			</div>}
		</section>
	);
}

function ConfirmName({ id, hostname, failed, value, onInput }: { id: string; hostname?: string; failed?: LoadFailed; value: string; onInput: (v: string) => void }) {
	const said = confirmNameText(hostname, failed);
	if (said.error) {
		return <p class="error" data-state="bad" role="alert">{said.error}{failed?.retry ? <> <button class="link" onClick={failed.retry}>{t('sewr.core.common.retry', 'Retry')}</button></>
			: hostname === '' ? ` ${t('sewr.web.screens.backup.reload_the_page_to_try', 'Reload the page to try again.')}` : ''}</p>;
	}
	return (
		<div class="field">
			<label for={id}>{typeNameParts(hostname ?? '…')[0]}<strong class="mono">{hostname ?? '…'}</strong>{typeNameParts(hostname ?? '…')[2]}</label>
			<input id={id} type="text" autocomplete="off" autoCapitalize="off" spellcheck={false} value={value}
				onInput={e => onInput((e.target as HTMLInputElement).value)} />
		</div>
	);
}

// --- after a restore or reset

function Restarting({ ubus, onExpired, client, what }: ScreenProps & { what: 'restore' | 'reset' }) {
	const stillUp = useRestartWatch(ubus, true, onExpired, what === 'restore' ? RESTORED_SIGN_IN() : RESET_SIGN_IN());
	return (
		<section class="card">
			<h2>{restartingTitle(what)}</h2>
			<p role="status" aria-live="polite">
				<span class="spinner" aria-hidden="true" /> {what === 'restore' ? restoringText(client) : RESETTING_TEXT()}
			</p>
			<p class="muted">{what === 'restore' ? restoreFollowText(client) : resetFollowText(client)}</p>
			{stillUp && <p class="notice" data-state="warn">{t('sewr.web.common.still_up_reload', '{still_up_text} Reload the page to check.', { still_up_text: STILL_UP_TEXT() })}</p>}
		</section>
	);
}

// --- the packages a restored list has

// The list a restore put back, read now: the packages the router doesn't
// have, ticked or not (core's PackageReinstall), installed as a package
// job (the Software page's, asked first); without the grant to install,
// only listed. Once the job ends the list is read again. Forget this list
// removes it, and the card with it (asked first).
function ReinstallCard({ ubus, onExpired, client, job: given, mayInstall, mayStop, mayForget }: ScreenProps & { mayInstall: boolean; mayStop: boolean; mayForget: boolean }) {
	const id = useId();
	const p = useController(() => new PackageReinstall(ubus), [ubus], { expired: () => onExpired() });
	const s = useStore(p);
	useEffect(() => void p.load(), [p]);
	if (s.absent || (!s.list && !s.loadError) || (s.list && !s.list.exists)) return null;
	return (
		<section class="card">
			<h2>{REINSTALL_TITLE()}</h2>
			{s.loadError && <p class="error" data-state="bad" role="alert">{reinstallLoadErrorText(s.loadError)} <button class="link" onClick={() => void p.load()}>{t('sewr.core.common.retry', 'Retry')}</button></p>}
			{s.list && (mayInstall ? <ReinstallInstall p={p} s={s} id={id} ubus={ubus} onExpired={onExpired} client={client} given={given} mayStop={mayStop} mayForget={mayForget} />
				: <><ReinstallList id={id} s={s} />{mayForget && <ForgetList p={p} s={s} />}</>)}
		</section>
	);
}

type ReinstallState = PackageReinstall['state'];

// the offer's rows: each package and where it came from, a checkbox to tick it with (pick: none, only listed)
function ReinstallList({ id, s, pick, busy }: { id: string; s: ReinstallState; pick?: (name: string, on: boolean) => void; busy?: boolean }) {
	const rows = reinstallRows(s);
	return <>
		<p class="muted">{reinstallIntroOf(s)}</p>
		{rows.length > 0 && <ul class="items" aria-label={REINSTALL_TITLE()}>
			{rows.map(r => <li key={r.name}>
				<div class="item-head">
					{pick ? <label class="package-pick">
						<input type="checkbox" checked={r.picked} disabled={busy} aria-describedby={`${id}-${r.name}`} onChange={e => pick(r.name, (e.target as HTMLInputElement).checked)} />
						<strong class="mono">{r.name}</strong>
					</label> : <strong class="mono">{r.name}</strong>}
					<span id={`${id}-${r.name}`} class="muted small">{fromText(r.from)}</span>
				</div>
			</li>)}
		</ul>}
		{!pick && rows.length > 0 && <p class="muted small" data-state="read-only">{REINSTALL_WORDS.readOnly}</p>}
	</>;
}

// Forget this list, asked first (the list's time is the confirmation);
// once it's gone, so is the card: focus goes to the page
function ForgetList({ p, s, busy }: { p: PackageReinstall; s: ReinstallState; busy?: boolean }) {
	const confirm = useConfirm<'forget'>();
	const q = s.list && forgetQuestion(s.list);
	const forget = async (e: MouseEvent) => {
		if (!q || busy || s.forgetting || !confirm.accept(e)) return;
		await p.forget(q.time);
		if (!p.state.list?.exists) focusMain();
	};
	return <>
		<div class="actions">
			{/* stays focusable while busy (aria-disabled) */}
			<button type="button" class="secondary" aria-disabled={busy || s.forgetting || undefined} aria-expanded={confirm.asking === 'forget'}
				onClick={e => !busy && !s.forgetting && confirm.ask('forget', e)}>{s.forgetting ? REINSTALL_WORDS.forgetting : REINSTALL_WORDS.forget}</button>
		</div>
		{q && confirm.asking === 'forget' && <ConfirmBox label={q.label} danger={false} hint={confirm.hint} cancelRef={confirm.cancelRef} onCancel={confirm.cancel} confirm={q.label}
			disabled={busy || s.forgetting} onConfirm={e => void forget(e)}>
			<p><strong>{q.ask}</strong> {q.detail}</p>
		</ConfirmBox>}
	</>;
}

function ReinstallInstall({ p, s, id, ubus, onExpired, client, given, mayStop, mayForget }: {
	p: PackageReinstall; s: ReinstallState; id: string; ubus: ScreenProps['ubus']; onExpired: () => void; client: ScreenProps['client']; given: ScreenProps['job']; mayStop: boolean; mayForget: boolean;
}) {
	const jobs = useJob(ubus, onExpired, given?.watch, () => void p.load());
	const actions = useController(() => new PackageActions(ubus, jobs.watch), [jobs.watch], { expired: onExpired });
	const { starting, error, options } = useStore(actions);
	const [ownOutput, setOwnOutput] = useState(false);
	const output = given?.output ?? (() => setOwnOutput(true));
	const confirm = useConfirm<'install'>();
	const { job } = jobs;
	// busy while a job runs, one starts, the list is forgotten, or it's read again after one
	const busy = !!job?.running || !!starting || s.loading || s.forgetting;
	const q = reinstallQuestion(s, client, actions.options('install'));
	// a tick changed, or the option, under the question: it's taken back
	const pick = (name: string, on: boolean) => {
		confirm.cancel();
		p.pick(name, on);
	};
	const ask = (e: MouseEvent) => {
		if (busy || !q) return;
		actions.clear();
		confirm.ask('install', e);
	};
	const install = (e: MouseEvent) => {
		if (!q || busy || q.refused || !confirm.accept(e)) return;
		void p.install(actions, client, q.names);
	};
	// the job this card started, followed here; another's said, as why Install waits
	const ours = !!job && actions.lastJob?.id === job.id;
	const rows = reinstallRows(s);
	return <>
		<ReinstallList id={id} s={s} pick={pick} busy={busy} />
		{rows.length > 0 && <>
			<div class="field field-flag">
				<label>
					<input type="checkbox" checked={options.simulate} disabled={busy} onChange={e => {
						confirm.cancel();
						actions.setOption('simulate', (e.target as HTMLInputElement).checked);
					}} />
					{OPTION_WORDS.simulate}
				</label>
			</div>
			<div class="actions">
				{/* stays focusable while busy (aria-disabled): focus comes back here when the question closes */}
				<button type="button" aria-disabled={busy || !q || undefined} aria-expanded={confirm.asking === 'install'} onClick={ask}>
					{starting === REINSTALL_KEY ? REINSTALL_WORDS.starting(options.simulate) : REINSTALL_WORDS.install}
				</button>
			</div>
			{q && confirm.asking === 'install' && <ConfirmBox label={q.label} strong={q.strong} danger={false} hint={confirm.hint} cancelRef={confirm.cancelRef}
				onCancel={confirm.cancel} confirm={q.label} disabled={busy || q.refused} onConfirm={install}>
				<p><strong>{q.ask}</strong> {q.detail}</p>
			</ConfirmBox>}
			{job?.running && !ours && <p class="notice" data-state="warn" role="status">{anotherRuns(job)}</p>}
			{error?.key === REINSTALL_KEY && <p class="error" data-state="bad" role="alert">{error.text}</p>}
		</>}
		{mayForget && forgetAfterInstall(job, ours) && <p class="muted" role="status">{REINSTALL_WORDS.afterInstall}</p>}
		{mayForget && <ForgetList p={p} s={s} busy={busy} />}
		{s.error && <p class="error" data-state="bad" role="alert">{s.error}</p>}
		{ours && <JobCard {...jobs} canStop={mayStop} actions={actions} output={output} bare />}
		{ownOutput && <JobDialog watch={jobs.watch} onClose={() => setOwnOutput(false)} />}
	</>;
}

// --- raw flash

// a download's chunks as they come, folded into a Blob every FOLD bytes
// (the browser keeps a Blob's bytes where it likes, not in this page's heap)
const FOLD = 16 * 1048576;
function blobSink(name: string): FlashSink {
	let blobs: Blob[] = [], parts: Uint8Array[] = [], held = 0;
	const fold = () => {
		if (!parts.length) return;
		blobs.push(new Blob(parts as Uint8Array<ArrayBuffer>[]));
		parts = [];
		held = 0;
	};
	return {
		write: c => {
			parts.push(c);
			held += c.length;
			if (held >= FOLD) fold();
		},
		close: () => {
			fold();
			saveBlob(name, new Blob(blobs, { type: 'application/octet-stream' }));
			blobs = [];
			return name;
		},
		discard: () => {
			blobs = [];
			parts = [];
		},
	};
}

// The partitions /proc/mtd lists, each downloaded whole as a browser
// download (core's FlashBackup), its button Stop while it downloads; no
// section where there are none (or the router's sewr can't list them).
// Those the router can't read are listed as such. Leaving the page, or
// closing or reloading the tab, while one downloads is asked first.
function FlashCard({ ubus, onExpired, onUnderWay, hostname, mayRead }: ScreenProps & { hostname: string; mayRead: boolean }) {
	const f = useController(() => new FlashBackup(ubus), [ubus], { expired: () => onExpired() });
	const s = useStore(f);
	useEffect(() => void f.load(), [f]);
	const busy = s.running !== undefined;
	// leaving the page (or closing the tab) while one downloads: asked first (the shell's question)
	useEffect(() => {
		if (!busy) return;
		onUnderWay?.(FLASH_WORDS.leave);
		return () => onUnderWay?.(undefined);
	}, [busy]);
	const press = (index: number) => {
		if (s.running === index) return f.cancel();
		if (busy) return;
		void f.run(index, part => blobSink(flashFileName(hostname || location.hostname, part)));
	};
	if (s.absent || (s.partitions && !s.partitions.length) || (!s.partitions && !s.loadError)) return null;
	return (
		<section class="card">
			<h2>{FLASH_TITLE()}</h2>
			<p class="muted">{FLASH_INTRO()}</p>
			{s.loadError && <p class="error" data-state="bad" role="alert">{flashLoadErrorText(s.loadError)} <button class="link" onClick={() => void f.load()}>{t('sewr.core.common.retry', 'Retry')}</button></p>}
			{s.partitions && <ul class="items" aria-label={FLASH_TITLE()}>
				{s.partitions.map(p => {
					const row = flashRowText(p);
					const note = flashNote(p);
					const progress = flashProgressText(s, p.index);
					return <li key={p.index}>
						<div class="item-head">
							<strong class="mono">{row.name}</strong>
							<span class="muted small">{row.detail}</span>
							{mayRead && p.readable && <div class="item-actions">
								{/* stays focusable while another downloads (aria-disabled); Stop while this one does */}
								<button type="button" class="link" aria-disabled={(busy && s.running !== p.index) || undefined} onClick={() => press(p.index)}>{flashButtonText(s, p.index)}</button>
							</div>}
						</div>
						{note && <p class={p.readable ? 'notice small' : 'muted small'} data-state={p.readable ? 'warn' : undefined}>{note}</p>}
						<p class="muted small" role="status">{progress}</p>
						{s.error?.index === p.index && <p class="error" data-state="bad" role="alert">{s.error.text}</p>}
						{s.done?.index === p.index && <p class="muted" role="status">{flashSavedText(s.done.name, s.done.size)}</p>}
					</li>;
				})}
			</ul>}
			{!mayRead && <p class="muted small" data-state="read-only">{FLASH_WORDS.noRead}</p>}
		</section>
	);
}

// --- files kept

function KeepCard({ ubus, onExpired, canWrite }: ScreenProps & { canWrite: boolean }) {
	const id = useId();
	const k = useController(() => new KeepEditor(ubus), [ubus], { expired: () => onExpired() });
	const s = useStore(k);
	useEffect(() => void k.load(), [k]);
	const { list, text, loadError, busy, result } = s;
	const { errors, tooLong, dirty } = keepView(s);
	const submit = (e: SubmitEvent) => {
		e.preventDefault();
		void k.save();
	};

	return (
		<section class="card">
			<h2>{BACKUP_WORDS.keep}</h2>
			{KEEP_INTRO() && <p class="muted">{KEEP_INTRO()}</p>}
			{loadError ? <p class="error" data-state="bad" role="alert">{keepLoadErrorText(loadError)} <button class="link" onClick={() => void k.load()}>{t('sewr.core.common.retry', 'Retry')}</button></p>
				: !list ? <Loading />
				: <form class="flow" onSubmit={submit} noValidate>
					<div class="field">
						<label for={`${id}-keep`}>{BACKUP_WORDS.keepFile}</label>
						<textarea id={`${id}-keep`} rows={8} spellcheck={false} autoCapitalize="off" autocomplete="off" value={text} readOnly={!canWrite} disabled={busy}
							aria-invalid={errors.length || tooLong ? true : undefined} aria-describedby={errors.length || tooLong ? `${id}-keep-error` : undefined}
							onInput={e => k.edit((e.target as HTMLTextAreaElement).value)} />
						{(errors.length > 0 || tooLong) && <ul class="field-error" id={`${id}-keep-error`}>
							{tooLong && <li>{keepTooLongText()}</li>}
							{errors.slice(0, 5).map(x => <li key={x.line}>{t('sewr.core.common.line_error', 'Line {line}: {error}', { line: x.line, error: x.error })}</li>)}
						</ul>}
					</div>
					{canWrite && <div class="actions">
						<button type="submit" disabled={busy || !dirty}>{busy ? BACKUP_WORDS.saving : BACKUP_WORDS.saveKeep}</button>
						{dirty && <button type="button" class="secondary" disabled={busy} onClick={k.undo}>{BACKUP_WORDS.undoKeep}</button>}
					</div>}
				</form>}
			{result && <p class={result.ok ? 'muted' : 'error'} data-state={result.ok ? 'ok' : 'bad'} role={result.ok ? 'status' : 'alert'}>{result.text}</p>}
		</section>
	);
}

// --- factory reset

function ResetCard({ ubus, onExpired, info, onRestarting, changes }: ScreenProps & { info: ResetInfo; onRestarting: () => void }) {
	const id = useId();
	const [typed, setTyped] = useState('');
	const r = useController(() => new ResetAction(ubus), [ubus], { expired: () => onExpired() });
	const { busy, error, restarting } = useStore(r);
	const confirm = useConfirm<'reset'>();
	useEffect(() => {
		if (restarting) onRestarting();
	}, [restarting]);
	const run = (e: MouseEvent) => {
		if (!nameTyped(info.hostname, typed) || !confirm.accept(e)) return;
		void r.run(typed, info.hostname);
	};
	const q = resetQuestion(changes.state.count);
	return (
		<section class="card">
			<h2>{BACKUP_WORDS.reset}</h2>
			{!info.supported ? <p class="muted">{RESET_UNSUPPORTED()}</p> : <>
				<p class="muted">{RESET_INTRO()}</p>
				<div class="actions">
					<button type="button" class="danger" disabled={busy} aria-expanded={confirm.asking === 'reset'} onClick={e => confirm.ask('reset', e)}>
						{busy ? BACKUP_WORDS.resetting : BACKUP_WORDS.resetButton}
					</button>
				</div>
				{confirm.asking === 'reset' && <ConfirmBox label={BACKUP_WORDS.reset} strong hint={confirm.hint} cancelRef={confirm.cancelRef} onCancel={confirm.cancel}
					onConfirm={run} confirm={q.label} disabled={busy || !nameTyped(info.hostname, typed)}>
					<p><strong>{q.ask}</strong> {q.detail}</p>
					<ConfirmName id={`${id}-name`} hostname={info.hostname} value={typed} onInput={setTyped} />
				</ConfirmBox>}
			</>}
			{error && <p class="error" data-state="bad" role="alert">{error}</p>}
		</section>
	);
}
