// Firmware: upload an image, see what the router's checks say of it (and
// its hashes), choose to keep the settings (and, for an image that failed
// the checks but can be forced, to force it), and flash it. Through the
// sewr-firmware plugin; flashing can't be undone, so it's asked first,
// with the router's name typed, and forcing is asked on its own before
// that. Then the page waits for the router to come back. With
// sewr-app-owut, the newer release its check found is offered too, by
// owut (firmware-owut.tsx), into the same wait. Core's controllers and
// words (views/firmware.ts, views/firmware-owut.ts), as in the terminal.

import {
	BACKUP_ELSEWHERE, backupAccess, lanWatch, loadUpgradeStatus, startedFromStatus, backupFirstText, CANT_KEEP, configButtonText, configCheckedText, configFileHelp, configNotes, confirmNameText, DONT_POWER_OFF, earlierConfigText, earlierUploadText,
	FIRMWARE_INTRO, FIRMWARE_READ_ONLY, FIRMWARE_WORDS, firmwareAccess, firmwareChoice, firmwareError, type FirmwareInfo, FirmwareUpgrade, type FlashAsked, flashAsked, flashQuestion, FORCE_OFFER, FORCE_ON, forceQuestion,
	hashNote, imageHelp, imageNameHint, firmwareFacts, keepHelp, loadFirmwareBoard, loadFirmwareInfo, mmss, nameTyped, NO_SYSUPGRADE, noPageAccessText, OTHER_ROUTER_NOTE, otherConfigText, otherUploadText,
	PACKAGES_HELP, pastedNote, sha256Hex, type Started, testText, toHex, UNCHANGED_HELP, upgradeBack, upgradeNotes, upgradeSeenText, UpgradeWatch, UPGRADING_TITLE, uploadButtonText, USE_CONFIG_HELP,
	verdictText, waitingText, owutAccess, owutNeeds, OwutUpgrade, packagesAccess,
} from '@sewr/core';
import { Fragment } from 'preact';
import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { DownloadCard, FileList } from '../backup-download.tsx';
import { ConfirmBox, useConfirm } from '../confirm.tsx';
import type { ScreenProps } from '../pages.ts';
import { Loading } from '../parts.tsx';
import { useController, useLoad, useStore } from '../hooks.ts';
import { useAccess } from '../screen-hooks.ts';
import { OwutCard, useOwutWatch } from './firmware-owut.tsx';
import { t, typeNameParts } from '@sewr/core';

const CHECKS = [...Object.values(firmwareAccess), backupAccess.backup, backupAccess.read, ...owutNeeds];

export default function FirmwareScreen(props: ScreenProps) {
	const { ubus, onExpired } = props;
	const { known, may } = useAccess(ubus, CHECKS, onExpired);
	const info = useLoad(() => loadFirmwareInfo(ubus), firmwareError, onExpired, may(firmwareAccess.info), [ubus]);
	const board = useLoad(() => loadFirmwareBoard(ubus), firmwareError, onExpired, true, [ubus]);
	const version = board.data?.version ?? '';
	const f = useController(() => new FirmwareUpgrade(ubus), [ubus], { expired: () => onExpired(), changed: () => info.reload() });
	const s = useStore(f);
	// owut's upgrade: the session's job (or the page's own watch), and what it hands the wait
	const watch = useOwutWatch(ubus, onExpired, props.job?.watch);
	const versionNow = useRef(version);
	versionNow.current = version;
	const o = useController(() => new OwutUpgrade(ubus, watch, () => versionNow.current), [ubus, watch], { expired: () => onExpired() });
	const os = useStore(o);
	// an upgrade this page didn't start (loaded again while it runs): what the router says of it
	const elsewhereStarted = !!info.data?.upgrading && !s.started && !os.started;
	const upgradeStatus = useLoad(() => loadUpgradeStatus(ubus), firmwareError, onExpired, elsewhereStarted, [ubus]);

	// without info nothing here loads (the account's grants changed since
	// the shell opened the page): said, not loaded forever
	if (known && !may(firmwareAccess.info)) {
		return <main class="page"><section class="card"><h2>{t('sewr.core.pages.title.firmware', 'Firmware')}</h2><p>{noPageAccessText({ acl: 'sewr-firmware' })}</p></section></main>;
	}
	if (!known || (!info.data && !info.error)) return <main class="page"><Loading /></main>;
	// a reload that failed keeps what was loaded (and what the page holds)
	if (!info.data) {
		return <main class="page"><section class="card"><p class="error" data-state="bad" role="alert">{`${t('sewr.web.screens.firmware.can_t_load_the_firmware', 'Can\'t load the firmware page:')} `}{info.error}{' '}
			<button class="link" onClick={() => void info.reload()}>{t('sewr.core.common.retry', 'Retry')}</button></p></section></main>;
	}
	const i = info.data;
	const mayUpgrade = may(firmwareAccess.upload, firmwareAccess.check, firmwareAccess.upgrade);
	if (s.started || os.started || i.upgrading) {
		// (the router's word first, where it can be had: what was kept, where it comes back)
		if (!s.started && !os.started && !upgradeStatus.data && !upgradeStatus.error) return <main class="page"><Loading /></main>;
		return <main class="page"><Upgrading {...props} started={s.started ?? os.started ?? startedFromStatus(upgradeStatus.data, version)} onFailed={why => (!s.started && os.started ? o.gaveUp(why) : f.upgradeFailed(why))} /></main>;
	}
	const mayOwut = may(owutAccess.status);
	const mayOwutUpgrade = may(owutAccess.upgrade, firmwareAccess.upgrade, packagesAccess.job);
	return (
		<main class="page">
			<section class="card">
				<h2>{t('sewr.core.pages.title.firmware', 'Firmware')}</h2>
				<dl class="facts">
					{firmwareFacts(board.data, i).map(x => <Fragment key={x.label}>
						<dt>{x.label}</dt>
						<dd class={x.mono && 'mono'}>{x.value}{x.note && <span class={x.noteMono ? 'muted mono small' : 'muted small'}> ({x.note})</span>}</dd>
					</Fragment>)}
				</dl>
				{FIRMWARE_INTRO() && <p class="muted">{FIRMWARE_INTRO()}</p>}
				{!i.supported && <p class="error" data-state="bad" role="alert">{NO_SYSUPGRADE()}</p>}
				{info.error && <p class="error" data-state="bad" role="alert">{`${t('sewr.web.screens.firmware.can_t_refresh_the_page', 'Can\'t refresh the page:')} `}{info.error}{' '}
					<button class="link" onClick={() => void info.reload()}>{t('sewr.core.common.retry', 'Retry')}</button></p>}
			</section>
			{s.failure && <section class="card"><p class="error" data-state="bad" role="alert">{t('sewr.core.common.upgrade_didnt_happen', 'The upgrade didn\'t happen: {failure}', { failure: s.failure })}</p></section>}
			{mayOwut && <OwutCard ubus={ubus} onExpired={onExpired} changes={props.changes} watch={watch} o={o} mayUpgrade={mayOwutUpgrade}
				mayStop={mayOwutUpgrade && may(packagesAccess.stop)} output={props.job?.output} />}
			{i.supported && !mayUpgrade && <section class="card"><p class="muted" data-state="read-only">{FIRMWARE_READ_ONLY()}</p></section>}
			{i.supported && mayUpgrade && <ImageCard {...props} f={f} info={i} version={version} mayBackup={may(backupAccess.backup, backupAccess.read)} />}
		</main>
	);
}

// --- the image

// the file's sha256, with WebCrypto where the page is a secure context
async function fileHash(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
	if (globalThis.crypto?.subtle) {
		return toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
	}
	await new Promise(r => setTimeout(r, 0));
	return sha256Hex(bytes);
}

// the file chosen, read whole (the browser has it), hashed while it's sent
const imageFile = (file: File) => ({
	name: file.name, size: file.size,
	open: async () => {
		const bytes = new Uint8Array(await file.arrayBuffer());
		const hashing = fileHash(bytes);
		return { data: bytes, hash: () => hashing };
	},
});

function ImageCard({ ubus, onExpired, onUnderWay, f, info, version, mayBackup, changes }: ScreenProps & {
	f: FirmwareUpgrade; info: FirmwareInfo; version: string; mayBackup: boolean;
}) {
	const id = useId();
	const s = useStore(f);
	const [file, setFile] = useState<File>();
	// a new key empties the file input
	const [inputKey, setInputKey] = useState(0);
	const [typed, setTyped] = useState('');
	const confirm = useConfirm<'force' | 'upgrade'>();
	const { phase, uploaded, checked, error, expected, keep, force, packages, unchanged, useConfig, config } = s;
	const heading = useRef<HTMLHeadingElement>(null);

	// leaving the page (or closing the tab) while one uploads: asked first (the shell's question)
	const uploading = phase === 'reading' || phase === 'uploading' || config.phase === 'uploading';
	useEffect(() => {
		if (!uploading) return;
		onUnderWay?.(FIRMWARE_WORDS.leave);
		return () => onUnderWay?.(undefined);
	}, [uploading]);
	// what the question asks about changed (an edit, a check that ended): it's taken back, the name typed again
	const askedKey = JSON.stringify(flashAsked(s, info) ?? null);
	useEffect(() => {
		if (confirm.asking !== 'upgrade') return;
		confirm.cancel();
		setTyped('');
	}, [askedKey]);
	// busy ended with focus nowhere (what had it disabled or went): the card's heading
	const busy = phase !== 'idle' || config.phase !== 'idle';
	const wasBusy = useRef(false);
	useEffect(() => {
		if (wasBusy.current && !busy && (!document.activeElement || document.activeElement === document.body)) heading.current?.focus();
		wasBusy.current = busy;
	}, [busy]);

	const choose = (e: Event) => {
		const input = e.target as HTMLInputElement;
		f.choose();
		setTyped('');
		confirm.cancel();
		setFile(input.files?.[0]);
	};
	const send = (e: SubmitEvent) => {
		e.preventDefault();
		if (busy) return;
		setTyped('');
		confirm.cancel();
		void f.upload(file && imageFile(file), info);
	};
	const discard = async () => {
		await f.discard(info.upload);
		setTyped('');
		confirm.cancel();
		setFile(undefined);
		setInputKey(k => k + 1);
	};

	const c = firmwareChoice(s, info);
	const { opts, pasted, failedTests } = c;
	const named = nameTyped(info.hostname, typed);
	const q = flashQuestion(s, info, changes.state.count, version);
	// what the question asks about, as it was when asked: what Yes confirms
	const askedRef = useRef<FlashAsked>(undefined);
	const go = (e: MouseEvent) => {
		const shown = askedRef.current;
		if (!shown || !named || !confirm.accept(e)) return;
		void f.flash(typed, info, version, shown);
	};

	const hint = file && imageNameHint(file.name);
	const verdict = checked && verdictText(uploaded?.name ?? '', checked);
	const hashSaid = uploaded && hashNote(uploaded, c.transferBad);
	const pastedSaid = pastedNote(expected, c);
	const waiting = checked && waitingText(c);
	const first = backupFirstText(c.choice.keep, useConfig && !!c.opts?.config);
	const nameSaid = confirmNameText(info.hostname);
	const fq = forceQuestion(failedTests);
	const flag = (label: string, on: boolean, set: (on: boolean) => void, help: string) => <div class="field-flag">
		<label><input type="checkbox" checked={on} disabled={busy} onChange={e => set((e.target as HTMLInputElement).checked)} /> {label}</label>
		<p class="help muted">{help}</p>
	</div>;
	const errorLine = error && <p class="error" data-state="bad" role="alert">{error}</p>;
	return (
		<section class="card">
			<h2 ref={heading} tabIndex={-1}>{FIRMWARE_WORDS.heading}</h2>
			<form class="flow" onSubmit={send} noValidate>
				<div class="field">
					<label for={`${id}-file`}>{FIRMWARE_WORDS.image}</label>
					<input key={inputKey} id={`${id}-file`} type="file" accept=".bin,.img,.gz,.itb,.ubi,.trx,.chk" disabled={busy} onChange={choose} />
					<p class="help muted">{imageHelp(info.max)}</p>
					{hint && <p class="notice small" data-state="warn">{hint}</p>}
				</div>
				{info.otherUpload && !uploaded && <p class="muted small">{otherUploadText(info.otherUploadSize)}</p>}
				<div class="actions">
					{/* stays focusable while busy (aria-disabled) */}
					<button type="submit" class="secondary" disabled={!file} aria-disabled={busy || undefined}>{uploadButtonText(s)}</button>
					{phase === 'uploading' && <button type="button" class="secondary" onClick={f.cancel}>{FIRMWARE_WORDS.cancel}</button>}
				</div>
				{phase === 'uploading' && <progress max={s.total} value={s.progress} aria-label={t('sewr.core.common.upload', 'Upload')} />}
			</form>
			{!uploaded && !busy && info.upload && <div class="card-part">
				<p>{earlierUploadText(info.upload)}</p>
				<div class="actions">
					<button type="button" class="secondary" disabled={info.upload.received !== info.upload.size}
						onClick={() => void f.checkEarlier(info.upload!)}>{FIRMWARE_WORDS.checkEarlier}</button>
					<button type="button" class="secondary" onClick={() => void discard()}>{FIRMWARE_WORDS.removeEarlier}</button>
				</div>
			</div>}
			{!checked && errorLine}
			{uploaded && !checked && !busy && <div class="actions">
				<button type="button" class="secondary" onClick={() => void f.check()}>{FIRMWARE_WORDS.checkAgain}</button>
				<button type="button" class="secondary" onClick={() => void discard()}>{FIRMWARE_WORDS.remove}</button>
			</div>}
			{uploaded && checked && verdict && hashSaid && <div class="card-part" role="status">
				<p class={verdict.bad ? 'error' : undefined} data-state={verdict.bad ? 'bad' : undefined}>{verdict.text}</p>
				{checked.tests.length > 0 && <ul class="file-list" aria-label={t('sewr.web.screens.firmware.checks', 'Checks')}>
					{checked.tests.map(tv => <li key={tv.name} class={tv.passed ? undefined : 'error'} data-state={tv.passed ? 'ok' : 'bad'}>{testText(tv)}</li>)}
				</ul>}
				{checked.messages && <details open={!checked.valid}>
					<summary>{FIRMWARE_WORDS.failedPrinted}</summary>
					<pre class="diag-output">{checked.messages}</pre>
				</details>}
				<dl class="facts">
					<dt>SHA-256</dt>
					<dd class="mono">{checked.sha256}
						<div class={hashSaid.tone === 'bad' ? 'error' : hashSaid.tone === 'warn' ? 'notice' : 'muted'} data-state={hashSaid.tone === 'bad' ? 'bad' : hashSaid.tone === 'warn' ? 'warn' : undefined}>{hashSaid.text}</div>
					</dd>
					{checked.md5 && <><dt>MD5</dt><dd class="mono">{checked.md5}</dd></>}
				</dl>
				<div class="field">
					<label for={`${id}-hash`}>{FIRMWARE_WORDS.expected}</label>
					<input id={`${id}-hash`} type="text" class="mono" autocomplete="off" spellcheck={false} value={expected} placeholder={FIRMWARE_WORDS.expectedPlaceholder}
						aria-invalid={pastedSaid?.bad ? true : undefined} aria-describedby={pastedSaid ? `${id}-hash-note` : undefined}
						onInput={e => f.setExpected((e.target as HTMLInputElement).value)} />
					{pastedSaid && <p class={pastedSaid.bad ? 'field-error' : 'help muted'} id={`${id}-hash-note`} role={pasted ? 'status' : undefined}>{pastedSaid.text}</p>}
				</div>

				{!opts?.blocked && <fieldset class="fields">
					{opts?.keep
						? <>
							<div class="field-flag">
								<label><input type="checkbox" checked={keep} disabled={busy} onChange={e => f.setKeep((e.target as HTMLInputElement).checked)} /> {FIRMWARE_WORDS.keep}</label>
								{!useConfig && <p class="help muted">{keepHelp(keep)}</p>}
							</div>
							{keep && opts.packages && flag(FIRMWARE_WORDS.packages, packages, f.setPackages, PACKAGES_HELP())}
							{keep && opts.unchanged && flag(FIRMWARE_WORDS.unchanged, unchanged, f.setUnchanged, UNCHANGED_HELP())}
							{opts.config && flag(FIRMWARE_WORDS.useConfig, useConfig, f.setUseConfig, USE_CONFIG_HELP())}
						</>
						: <p class="notice" data-state="warn">{CANT_KEEP()}</p>}
					{opts?.force && (force
						? <p class="notice" data-state="warn">{FORCE_ON()}{' '}
							<button type="button" class="link" onClick={f.forceOff}>{FIRMWARE_WORDS.forceOff}</button></p>
						: <div>
							<p class="muted">{FORCE_OFFER()}</p>
							<button type="button" class="secondary" disabled={busy} aria-expanded={confirm.asking === 'force'} onClick={e => confirm.ask('force', e)}>{FIRMWARE_WORDS.force}</button>
						</div>)}
				</fieldset>}
				{opts?.force && !force && confirm.asking === 'force' && <ConfirmBox label={t('sewr.web.screens.firmware.force_the_upgrade', 'Force the upgrade')} strong hint={confirm.hint} cancelRef={confirm.cancelRef}
					onCancel={confirm.cancel} onConfirm={e => {
						if (confirm.accept(e)) f.allowForce();
					}} confirm={fq.label}>
					<p><strong>{fq.ask}</strong> {fq.detail}</p>
				</ConfirmBox>}
				{!opts?.blocked && opts?.config && useConfig && <ConfigPart f={f} info={info} busy={busy} />}

				{!opts?.blocked && <>
					{mayBackup
						? <DownloadCard bare ubus={ubus} onExpired={onExpired} hostname={info.hostname} title={first.title} intro={<p class="muted">{first.intro}</p>} />
						: <p class="muted">{BACKUP_ELSEWHERE()[0]}<a href="#/backup">{BACKUP_ELSEWHERE()[1]}</a>{BACKUP_ELSEWHERE()[2]}</p>}
					{waiting && <p class="notice" data-state="warn">{waiting}</p>}
					{errorLine}
					<div class="actions">
						{/* stays focusable while it starts (aria-disabled): focus comes back here when the question closes */}
						<button type="button" class="danger" disabled={c.blocked} aria-disabled={busy || undefined} aria-expanded={confirm.asking === 'upgrade'}
							onClick={e => {
								if (busy) return;
								askedRef.current = q?.asked;
								confirm.ask('upgrade', e);
							}}>{phase === 'starting' ? FIRMWARE_WORDS.starting : FIRMWARE_WORDS.upgrade}</button>
						<button type="button" class="secondary" disabled={busy} onClick={() => void discard()}>{FIRMWARE_WORDS.remove}</button>
					</div>
				</>}
				{opts?.blocked && <>
					{errorLine}
					<div class="actions">
						<button type="button" class="secondary" disabled={busy} onClick={() => void discard()}>{FIRMWARE_WORDS.remove}</button>
					</div>
				</>}
				{q && confirm.asking === 'upgrade' && <ConfirmBox label={t('sewr.web.screens.firmware.upgrade_the_firmware', 'Upgrade the firmware')} strong hint={confirm.hint} cancelRef={confirm.cancelRef}
					onCancel={confirm.cancel} onConfirm={go} confirm={q.label} disabled={busy || !named}>
					{q.warn ? <>
						<p><strong>{q.ask}</strong></p>
						{q.warn.map(w => <p key={w} class="notice" data-state="warn"><strong>{w}</strong></p>)}
						<p>{q.detail}</p>
					</> : <p><strong>{q.ask}</strong> {q.detail}</p>}
					{nameSaid.error ? <p class="error" data-state="bad" role="alert">{nameSaid.error}</p> : <div class="field">
						<label for={`${id}-name`}>{typeNameParts(info.hostname)[0]}<strong class="mono">{info.hostname}</strong>{typeNameParts(info.hostname)[2]}</label>
						<input id={`${id}-name`} type="text" autocomplete="off" autoCapitalize="off" spellcheck={false} value={typed}
							onInput={e => setTyped((e.target as HTMLInputElement).value)} />
					</div>}
				</ConfirmBox>}
			</div>}
		</section>
	);
}

// The settings backup flashed instead of keeping the settings: what it
// does said strongly first, then chosen, uploaded and checked (its files,
// those outside /etc listed as the Backup page's restore lists them), and
// what of it is another router's.
function ConfigPart({ f, info, busy }: { f: FirmwareUpgrade; info: FirmwareInfo; busy: boolean }) {
	const id = useId();
	const { config: c } = useStore(f);
	const [file, setFile] = useState<File>();
	const [inputKey, setInputKey] = useState(0);
	const earlier = info.config?.upload;
	const send = (e: SubmitEvent) => {
		e.preventDefault();
		if (busy) return;
		void f.uploadConfig(file && { name: file.name, read: async () => new Uint8Array(await file.arrayBuffer()) }, info);
	};
	const remove = async () => {
		await f.discardConfig(earlier);
		setFile(undefined);
		setInputKey(k => k + 1);
	};
	const said = c.checked && configCheckedText(c.uploaded?.name ?? '', c.checked);
	const notes = c.checked ? configNotes(c.checked, info.hostname) : [];
	return (
		<div class="card-part" aria-label={FIRMWARE_WORDS.configFile} role="group">
			<p class="notice" data-state="warn"><strong>{OTHER_ROUTER_NOTE()}</strong></p>
			<form class="flow" onSubmit={send} noValidate>
				<div class="field">
					<label for={`${id}-file`}>{FIRMWARE_WORDS.configFile}</label>
					<input key={inputKey} id={`${id}-file`} type="file" accept=".tar.gz,.tgz,application/gzip,application/x-gzip" disabled={busy} onChange={e => {
						f.chooseConfig();
						setFile((e.target as HTMLInputElement).files?.[0]);
					}} />
					<p class="help muted">{configFileHelp(info)}</p>
				</div>
				{info.config?.otherUpload && !c.uploaded && <p class="muted small">{otherConfigText(info.config.otherUploadSize)}</p>}
				<div class="actions">
					<button type="submit" class="secondary" disabled={!file} aria-disabled={busy || undefined}>{configButtonText(c)}</button>
					{c.phase === 'uploading' && <button type="button" class="secondary" onClick={f.cancelConfig}>{FIRMWARE_WORDS.cancel}</button>}
				</div>
				{c.phase === 'uploading' && <progress max={c.total} value={c.progress} aria-label={t('sewr.core.common.upload', 'Upload')} />}
			</form>
			{!c.uploaded && !busy && earlier && <>
				<p>{earlierConfigText(earlier)}</p>
				<div class="actions">
					<button type="button" class="secondary" disabled={earlier.received !== earlier.size} onClick={() => void f.checkEarlierConfig(earlier)}>{FIRMWARE_WORDS.checkEarlier}</button>
					<button type="button" class="secondary" onClick={() => void remove()}>{FIRMWARE_WORDS.removeEarlier}</button>
				</div>
			</>}
			{c.error && <p class="error" data-state="bad" role="alert">{c.error}</p>}
			{c.uploaded && !c.checked && c.phase === 'idle' && <div class="actions">
				<button type="button" class="secondary" disabled={busy} onClick={() => void f.checkConfig()}>{FIRMWARE_WORDS.checkAgain}</button>
				<button type="button" class="secondary" disabled={busy} onClick={() => void remove()}>{FIRMWARE_WORDS.removeConfig}</button>
			</div>}
			{c.checked && said && <div role="status">
				<p class={said.bad ? 'error' : undefined} data-state={said.bad ? 'bad' : undefined}>{said.text}</p>
				{notes.map(n => <p key={n.text} class={n.warn ? 'notice' : 'muted'} data-state={n.warn ? 'warn' : undefined}>{n.text}</p>)}
				<FileList info={c.checked} />
				<div class="actions">
					<button type="button" class="secondary" disabled={busy} onClick={() => void remove()}>{FIRMWARE_WORDS.removeConfig}</button>
				</div>
			</div>}
		</div>
	);
}

// --- while the router upgrades

// whether anything answers at url (another origin: an opaque answer is
// enough, a redirect too; no answer in ms, or refused, is none)
const answers = (url: string, ms: number) => fetch(url, { mode: 'no-cors', cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(ms) }).then(() => true, () => false);

function Upgrading({ ubus, onExpired, client, started, onFailed }: ScreenProps & { started: Started; onFailed: (why: string) => void }) {
	// the watch reads it as it is by then (the version before may load later)
	const latest = useRef(started);
	latest.current = started;
	// a settings backup's LAN address, where it isn't this one: watched too
	// (not from a page served over https: it may not ask http)
	const { at, watched } = lanWatch(started, location.hostname, location.protocol === 'https:');
	const w = useController(() => new UpgradeWatch(ubus, () => latest.current, client, undefined, at && watched ? { elsewhere: { url: at, probe: answers } } : {}), [ubus, at, watched], { expired: onExpired, failed: onFailed });
	const s = useStore(w);
	const back = upgradeBack(s.seen);
	return (
		<section class="card">
			<h2>{UPGRADING_TITLE()}</h2>
			<p role="status" aria-live="polite">
				{!back && <>{s.seen !== 'elsewhere' && <><span class="spinner" aria-hidden="true" />{' '}</>}<strong>{DONT_POWER_OFF()}</strong>{' '}</>}
				{upgradeSeenText(s.seen, client, at)}{' '}
				<span class="muted">({mmss(s.elapsed)})</span>
			</p>
			{upgradeNotes(s, started, client, at, watched).map(n => <p key={n.text} class={n.warn ? 'notice' : 'muted'} data-state={n.warn ? 'warn' : undefined} role={n.warn ? 'alert' : undefined}>{n.text}</p>)}
		</section>
	);
}
