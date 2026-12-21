// The Firmware page's upgrade by owut, with sewr-app-owut installed: what
// its last check found, the newer release offered (asked strongly first;
// one owut's checks would block shows why instead), and owut's upgrade as
// the session's job: its output as it comes, Stop asked first, until owut
// hands the image to sysupgrade and the page waits for the router (the
// page's Upgrading). Core's words and controller (views/firmware-owut.ts),
// as in the terminal. Without the shell's job (its code not loaded) the
// page follows the job with a watch of its own.

import {
	firmwareError, isOwutJob, JOB_WORDS, jobMeta, jobOutcome, jobOutputLabel, jobTitle, jobTone, jobWaiting, type JobWatch, loadOwutStatus, logText, NO_OUTPUT, OWUT_INTRO, owutLoadErrorText,
	OWUT_WORDS, jobStoppable, owutNotesUrl, owutOffer, owutOfferText, owutQuestion, owutUpgradeWanted, type OwutUpgrade, PACKAGE_WORDS, pageJobWatch, protect, stopJob, stopJobQuestion, type Ubus,
	OWUT_OPTION_WORDS, owutRemoveHint, OWUT_ROOTFS_NOTE, owutConfiguredText, owutDraftOptions, owutRootfsHelp, owutRootfsSizeOffered, type OwutStatus, type OwutAsked,
} from '@sewr/core';
import { useEffect, useId, useMemo, useRef, useState } from 'preact/hooks';
import { ConfirmBox, useConfirm } from '../confirm.tsx';
import { JobOutputView } from '../job-output.tsx';
import { hashParts, type ScreenProps } from '../pages.ts';
import { useLoad, useStore } from '../hooks.ts';
import { t } from '@sewr/core';

// the session's watch, or (none given) the page's own, made only then (pageJobWatch), for its ubus
export function useOwutWatch(ubus: Ubus, onExpired: () => void, given: JobWatch | undefined): JobWatch {
	// the latest onExpired, not the first render's
	const expired = useRef(onExpired);
	expired.current = onExpired;
	const own = useMemo(() => (given ? undefined : pageJobWatch(ubus, () => expired.current())), [!!given, ubus]);
	useEffect(() => {
		if (!own) return;
		own.start();
		return () => own.stop();
	}, [own]);
	return (given ?? own)!;
}

const wanted = () => owutUpgradeWanted(Object.fromEntries(hashParts().query));

export function OwutCard({ ubus, onExpired, changes, watch, o, mayUpgrade, mayStop, output }: Pick<ScreenProps, 'ubus' | 'onExpired' | 'changes'> & {
	watch: JobWatch; o: OwutUpgrade; mayUpgrade: boolean; mayStop: boolean; output?: () => void;
}) {
	const status = useLoad(() => loadOwutStatus(ubus), firmwareError, onExpired, true, [ubus]);
	const { job, text, error: jobError } = useStore(watch);
	// the watch answered once: a job running elsewhere is known before the notice's question is asked
	const [polled, setPolled] = useState(watch.answered);
	useEffect(() => {
		setPolled(watch.answered);
		return watch.subscribe(() => setPolled(watch.answered));
	}, [watch]);
	const os = useStore(o);
	const { starting, error } = os;
	const askedRef = useRef<OwutAsked>(undefined);
	const confirm = useConfirm<'upgrade' | 'stop'>();
	const [stopping, setStopping] = useState(false);
	const [stopError, setStopError] = useState<string>();
	const [shown, setShown] = useState(false);
	const owut = isOwutJob(job) ? job : undefined;
	const running = !!job?.running;
	// the packages to remove take what they cover off what blocks the release
	const offer = status.data ? owutOffer(status.data, owutDraftOptions(os).remove) : undefined;
	const asked = status.data ? o.asked(status.data) : undefined;
	// what the question asks about changed (an option edited, a new check): taken back
	const askedKey = JSON.stringify(asked?.asked ?? null);
	useEffect(() => {
		if (confirm.asking === 'upgrade') confirm.cancel();
	}, [askedKey]);
	// opened by the new firmware notice's Upgrade: asked once, never started before Yes
	useEffect(() => {
		if (!wanted() || !offer || !polled || running) return;
		history.replaceState(history.state, '', '#/firmware');
		if (offer.kind === 'upgrade' && mayUpgrade) {
			askedRef.current = asked?.asked;
			confirm.show('upgrade', new MouseEvent('click'));
		}
	}, [offer?.kind, polled, running]);
	useEffect(() => {
		if (!jobStoppable(owut, text) && confirm.asking === 'stop') confirm.cancel();
	}, [running, jobStoppable(owut, text)]);
	// a job ended: what the check says may have changed (a new check, or none)
	useEffect(() => {
		if (owut && !owut.running) void status.reload();
	}, [owut?.id, owut?.running]);

	if (status.error && !status.data) return <section class="card"><h2>{OWUT_WORDS.heading}</h2><p class="error" data-state="bad" role="alert">{owutLoadErrorText(status.error)}{' '}
		<button class="link" onClick={() => void status.reload()}>{t('sewr.core.common.retry', 'Retry')}</button></p></section>;
	if (!status.data || !offer) return null;
	const said = owutOfferText(offer, status.data);
	const q = offer.kind === 'upgrade' && asked?.asked ? owutQuestion({ version: offer.version, installed: offer.installed, staged: changes.state.count, options: owutDraftOptions(os), configured: status.data.configured, reinstall: status.data.reinstall, reinstallFeeds: status.data.reinstallFeeds }) : undefined;
	const stopQ = stopJobQuestion(owut);
	const handedOver = !!owut && !jobStoppable(owut, text);
	// what the question asks about, as it was when asked: what Yes confirms
	const ask = (e: MouseEvent) => {
		askedRef.current = asked?.asked;
		confirm.ask('upgrade', e);
	};
	const go = (e: MouseEvent) => {
		const shown = askedRef.current;
		if (!shown || !status.data || !confirm.accept(e)) return;
		void o.upgrade(shown, status.data);
	};
	const options = (offer.kind === 'upgrade' || offer.kind === 'blocked') && mayUpgrade && !owut?.running;
	const stop = async (e: MouseEvent) => {
		if (!confirm.accept(e)) return;
		setStopping(true);
		setStopError(undefined);
		try {
			await stopJob(ubus);
		} catch (err) {
			setStopError(protect('error', t('sewr.core.common.couldnt_stop', 'Couldn\'t stop it: {error}', { error: firmwareError(err) })));
		} finally {
			setStopping(false);
			void watch.poll();
		}
	};
	return (
		<section class="card" id="owut-upgrade" aria-label={OWUT_WORDS.heading}>
			<h2>{OWUT_WORDS.heading}</h2>
			<p class={said.tone === 'warn' ? 'notice' : said.tone === 'ok' ? undefined : 'muted'} data-state={said.tone}>{said.text}{' '}
				{(offer.kind === 'upgrade' || offer.kind === 'blocked') && <a href={owutNotesUrl(offer.version)} target="_blank" rel="noopener noreferrer">{OWUT_WORDS.notes}</a>}</p>
			{offer.kind === 'upgrade' && OWUT_INTRO() && <p class="muted small">{OWUT_INTRO()}</p>}
			{offer.kind === 'blocked' && offer.missing.length > 0 && options && owutRemoveHint(offer.missing.length) && <p class="muted small">{owutRemoveHint(offer.missing.length)}</p>}
			{owut && <div class="card-part">
				<p>
					{owut.running && <><span class="spinner" aria-hidden="true" />{' '}</>}
					<strong data-state={owut.running ? undefined : jobTone(owut)}>{jobTitle(owut)}</strong>
					<span class="muted">{jobMeta(owut)}</span>
				</p>
				{owut.running && mayStop && !handedOver && <div class="actions">
					<button type="button" class="secondary" disabled={stopping} aria-expanded={confirm.asking === 'stop'}
						onClick={e => confirm.ask('stop', e)}>{stopping ? PACKAGE_WORDS.stopping : PACKAGE_WORDS.stop}</button>
				</div>}
				{!handedOver && owut.running && confirm.asking === 'stop' && <ConfirmBox label={t('sewr.web.screens.firmware-owut.stop_the_firmware_upgrade', 'Stop the firmware upgrade')} strong hint={confirm.hint} cancelRef={confirm.cancelRef}
					onCancel={confirm.cancel} onConfirm={e => void stop(e)} confirm={stopQ.label} disabled={stopping}>
					<p><strong>{stopQ.ask}</strong> {stopQ.detail}</p>
				</ConfirmBox>}
				{stopError && <p class="error" data-state="bad" role="alert">{stopError}</p>}
				{!owut.running && <p class={jobTone(owut) === 'ok' ? 'muted' : jobTone(owut) === 'warn' ? 'notice' : 'error'} data-state={jobTone(owut)}
					role={jobTone(owut) === 'bad' ? 'alert' : 'status'}>{jobOutcome(owut)}</p>}
				{owut.running || shown
					? <JobOutputView job={owut.id} text={logText(text)} label={jobOutputLabel(owut)} none={owut.running ? jobWaiting(owut) : NO_OUTPUT()} />
					: <div class="actions"><button type="button" class="link" aria-haspopup={output ? 'dialog' : undefined}
						onClick={() => (output ? output() : setShown(true))}>{JOB_WORDS.output}</button></div>}
			</div>}
			{jobError && <p class="error" data-state="bad" role="alert">{jobError}</p>}
			{options && <OwutOptionsFields o={o} s={status.data} busy={starting} problem={asked?.problem} />}
			{offer.kind === 'upgrade' && mayUpgrade && !owut?.running && <div class="actions">
				{/* stays focusable while it starts (aria-disabled): focus comes back here when the question closes */}
				<button type="button" class="danger" disabled={running || !!asked?.problem} aria-disabled={starting || undefined} aria-expanded={confirm.asking === 'upgrade'}
					onClick={e => !starting && ask(e)}>{starting ? OWUT_WORDS.starting : OWUT_WORDS.upgrade(offer.version)}</button>
				{running && <span class="muted small" role="status">{t('sewr.core.common.wait_for_job', '{job}: wait for it to end (Packages).', { job: jobTitle(job!) })}</span>}
			</div>}
			{/* (said where Upgrade was pressed) */}
			{error && <p class="error" data-state="bad" role="alert">{error}</p>}
			{q && confirm.asking === 'upgrade' && <ConfirmBox label={t('sewr.web.screens.firmware-owut.upgrade_the_firmware_by_owut', 'Upgrade the firmware by owut')} strong hint={confirm.hint} cancelRef={confirm.cancelRef}
				onCancel={confirm.cancel} onConfirm={go} confirm={q.label} disabled={starting || running}>
				<p><strong>{q.ask}</strong> {q.detail}</p>
			</ConfirmBox>}
		</section>
	);
}

// owut's options: packages to add and remove, a root size where the image
// owut builds has a partition table; what the owut section sets already
// said (owut takes it first, so that list isn't typed here); what owut-sewr
// wouldn't take said under them (problem)
function OwutOptionsFields({ o, s, busy, problem }: { o: OwutUpgrade; s: OwutStatus; busy: boolean; problem?: string }) {
	const id = useId();
	const d = useStore(o);
	const configured = owutConfiguredText(s.configured);
	const text = (key: 'add' | 'remove' | 'rootfs', label: string, help: string, set: (v: string) => void, off: boolean, inputMode?: 'numeric') => <div class="field">
		<label for={`${id}-${key}`}>{label}</label>
		<input id={`${id}-${key}`} type="text" class={key === 'rootfs' ? undefined : 'mono'} autocomplete="off" autoCapitalize="off" spellcheck={false} inputMode={inputMode}
			value={d[key]} disabled={busy || off} onInput={e => set((e.target as HTMLInputElement).value)} aria-describedby={`${id}-${key}-help`} />
		<p class="help muted" id={`${id}-${key}-help`}>{help}</p>
	</div>;
	return (
		<fieldset class="fields">
			{configured.map(c => <p key={c} class="muted small">{c}</p>)}
			{text('add', OWUT_OPTION_WORDS.add, OWUT_OPTION_WORDS.addHelp, o.setAdd, !!s.configured.add && !d.add)}
			{text('remove', OWUT_OPTION_WORDS.remove, OWUT_OPTION_WORDS.removeHelp, o.setRemove, !!s.configured.remove && !d.remove)}
			{owutRootfsSizeOffered(s) === 'yes' && <>
				{text('rootfs', OWUT_OPTION_WORDS.rootfs, owutRootfsHelp(s), o.setRootfs, false, 'numeric')}
				<p class="notice small" data-state="warn">{OWUT_ROOTFS_NOTE()}</p>
			</>}
			{problem && <p class="field-error" role="alert">{problem}</p>}
		</fieldset>
	);
}
