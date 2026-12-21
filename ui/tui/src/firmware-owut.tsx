// The Firmware page's upgrade by owut in the terminal, with sewr-app-owut
// installed: what its last check found, the newer release offered (asked
// strongly; one owut's checks would block shows why instead), and owut's
// upgrade as the session's job: its newest output lines as they come (the
// whole of it from Output), Stop asked first, until owut hands the image to
// sysupgrade and the page waits for the router (the page's Upgrading).
// Core's words and controller (views/firmware-owut.ts), as on the web.

import {
	firmwareError, isOwutJob, JOB_WORDS, jobMeta, jobOutcome, jobTitle, jobTone, jobWaiting, type JobWatch, loadOwutStatus, logText, OWUT_INTRO, owutLoadErrorText, OWUT_WORDS,
	jobStoppable, owutNotesUrl, owutOffer, owutOfferText, owutQuestion, owutUpgradeWanted, type OwutUpgrade, PACKAGE_WORDS, pageJobWatch, protect, stopJob, stopJobQuestion, type Ubus,
	OWUT_OPTION_WORDS, owutRemoveHint, OWUT_ROOTFS_NOTE, owutConfiguredText, owutDraftOptions, owutRootfsHelp, owutRootfsSizeOffered,
} from '@sewr/core';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Text } from './ink-text.tsx';
import { G } from './glyphs.ts';
import { usePageLoad, useStore } from './hooks.ts';
import type { Entry } from './items.tsx';
import { askAbout, type ShellKeys } from './keys.ts';
import { TONE_COLOR } from './notices.tsx';
import { t } from '@sewr/core';

// the newest lines of the output shown on the page while it runs
const TAIL = 8;

// the session's watch, or (none given: the page on its own) the page's own, made only then (pageJobWatch), for its ubus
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

export function useOwutEntries({ ubus, onExpired, watch, o, enabled, mayUpgrade, mayStop, staged, ask, output, query }: {
	ubus: Ubus; onExpired: () => void; watch: JobWatch; o: OwutUpgrade; enabled: boolean; mayUpgrade: boolean; mayStop: boolean; staged: number;
	ask: ShellKeys['ask']; output?: () => void; query?: Record<string, string>;
}): Entry[] {
	const status = usePageLoad(() => loadOwutStatus(ubus), firmwareError, onExpired, [ubus], enabled);
	const { job, text, error: jobError } = useStore(watch);
	// the watch answered once: a job running elsewhere is known before the notice's question is asked
	const [polled, setPolled] = useState(watch.answered);
	useEffect(() => {
		setPolled(watch.answered);
		return watch.subscribe(() => setPolled(watch.answered));
	}, [watch]);
	const os = useStore(o);
	const { starting, error } = os;
	const [stopping, setStopping] = useState(false);
	const [stopError, setStopError] = useState<string>();
	const owut = isOwutJob(job) ? job : undefined;
	// Stop's question, taken back once Stop isn't offered (ended, or handed over)
	const stopAsked = useRef<() => void>(undefined);
	const stoppable = jobStoppable(owut, text);
	useEffect(() => {
		if (!stoppable && stopAsked.current) {
			stopAsked.current();
			stopAsked.current = undefined;
		}
	}, [stoppable]);
	const running = !!job?.running;
	// the packages to remove take what they cover off what blocks the release
	const options = owutDraftOptions(os);
	const offer = status.data ? owutOffer(status.data, options.remove) : undefined;
	const asked = status.data ? o.asked(status.data) : undefined;
	const q = offer?.kind === 'upgrade' && asked?.asked ? owutQuestion({ version: offer.version, installed: offer.installed, staged, options, configured: status.data!.configured, reinstall: status.data!.reinstall, reinstallFeeds: status.data!.reinstallFeeds }) : undefined;
	// what the question asks about changed (an option edited, a new check): taken back
	const takeBack = useRef<() => void>(undefined);
	const askedKey = JSON.stringify(asked?.asked ?? null);
	useEffect(() => {
		takeBack.current?.();
		takeBack.current = undefined;
	}, [askedKey]);
	const upgrade = () => {
		const shown = asked?.asked, s = status.data;
		if (!q || !shown || !s) return;
		takeBack.current = askAbout(ask, q, () => {
			takeBack.current = undefined;
			void o.upgrade(shown, s);
		});
	};
	// opened by the new firmware notice's Upgrade: asked once, never started before Yes
	const [noticeAsked, setNoticeAsked] = useState(false);
	useEffect(() => {
		if (noticeAsked || !owutUpgradeWanted(query) || !offer || !polled || running) return;
		setNoticeAsked(true);
		if (mayUpgrade) upgrade();
	}, [offer?.kind, polled, running]);
	// a job ended: what the check says may have changed
	useEffect(() => {
		if (owut && !owut.running) void status.reload();
	}, [owut?.id, owut?.running]);
	if (!enabled) return [];

	const entries: Entry[] = [{ key: 'owut-head', heading: OWUT_WORDS.heading }];
	if (status.error && !status.data) return [...entries, { key: 'owut-load', note: { text: owutLoadErrorText(status.error), color: 'red' } }];
	// (loading, or no sewr-app-owut: nothing)
	if (!status.data || !offer) return [];
	const said = owutOfferText(offer, status.data);
	entries.push({ key: 'owut-said', note: { text: said.text, color: said.tone === 'warn' ? 'yellow' : said.tone === 'ok' ? 'green' : undefined } });
	if (offer.kind === 'upgrade' || offer.kind === 'blocked') entries.push({ key: 'owut-notes', note: { text: `${OWUT_WORDS.notes}: ${owutNotesUrl(offer.version)}`, dim: true } });
	if (offer.kind === 'upgrade') entries.push({ key: 'owut-intro', note: { text: OWUT_INTRO(), dim: true } });
	const optionsShown = (offer.kind === 'upgrade' || offer.kind === 'blocked') && mayUpgrade && !owut?.running;
	if (offer.kind === 'blocked' && offer.missing.length && optionsShown) entries.push({ key: 'owut-remove-hint', note: { text: owutRemoveHint(offer.missing.length), dim: true } });
	if (owut) {
		entries.push({ key: 'owut-job', node: () => <Text wrap="truncate"><Text bold color={owut.running ? 'cyan' : TONE_COLOR[jobTone(owut)]}>{owut.running ? `${G.ellipsis} ` : ''}{jobTitle(owut)}</Text><Text dimColor>{jobMeta(owut)}</Text></Text> });
		if (!owut.running) entries.push({ key: 'owut-outcome', note: { text: jobOutcome(owut), color: TONE_COLOR[jobTone(owut)], dim: owut.code === 0 } });
		if (owut.running) {
			const lines = logText(text).split('\n').map(l => l.trimEnd()).filter(Boolean).slice(-TAIL);
			if (!lines.length) entries.push({ key: 'owut-wait', note: { text: jobWaiting(owut), dim: true } });
			lines.forEach((l, k) => entries.push({ key: `owut-out-${k}`, node: () => <Text wrap="truncate" dimColor>  {l}</Text> }));
		}
		if (output) entries.push({ key: 'owut-output', action: { label: JOB_WORDS.output, run: output } });
		if (mayStop && jobStoppable(owut, text)) {
			const stop = stopJobQuestion(owut);
			entries.push({
				key: 'owut-stop', action: {
					label: stopping ? PACKAGE_WORDS.stopping : PACKAGE_WORDS.stop, disabled: stopping,
					run: () => void (stopAsked.current = askAbout(ask, { ...stop, strong: true }, () => {
						setStopping(true);
						setStopError(undefined);
						stopJob(ubus).catch((e: unknown) => setStopError(protect('error', t('sewr.core.common.couldnt_stop', 'Couldn\'t stop it: {error}', { error: firmwareError(e) })))).finally(() => {
							setStopping(false);
							void watch.poll();
						});
					})),
				},
			});
		}
		if (stopError) entries.push({ key: 'owut-stop-error', note: { text: stopError, color: 'red' } });
	}
	if (jobError) entries.push({ key: 'owut-job-error', note: { text: jobError, color: 'red' } });
	if (optionsShown) {
		const s = status.data;
		owutConfiguredText(s.configured).forEach((text, k) => entries.push({ key: `owut-configured-${k}`, note: { text, dim: true } }));
		const field = (key: 'add' | 'remove' | 'rootfs', label: string, help: string, set: (v: string) => void, readOnly: boolean): Entry => ({
			key: `owut-${key}`, field: { field: { option: `owut-${key}`, label, type: 'text', help }, value: os[key], busy: starting, readOnly, set: v => set(String(v)) },
		});
		entries.push(
			field('add', OWUT_OPTION_WORDS.add, OWUT_OPTION_WORDS.addHelp, o.setAdd, !!s.configured.add && !os.add),
			field('remove', OWUT_OPTION_WORDS.remove, OWUT_OPTION_WORDS.removeHelp, o.setRemove, !!s.configured.remove && !os.remove),
		);
		if (owutRootfsSizeOffered(s) === 'yes') entries.push(field('rootfs', OWUT_OPTION_WORDS.rootfs, owutRootfsHelp(s), o.setRootfs, false), { key: 'owut-rootfs-note', note: { text: OWUT_ROOTFS_NOTE(), color: 'yellow' } });
		if (asked?.problem) entries.push({ key: 'owut-problem', note: { text: asked.problem, color: 'red' } });
	}
	if (offer.kind === 'upgrade' && mayUpgrade && !owut?.running) {
		entries.push({ key: 'owut-upgrade', action: { label: starting ? OWUT_WORDS.starting : OWUT_WORDS.upgrade(offer.version), disabled: starting || running || !!asked?.problem, run: upgrade } });
		if (error) entries.push({ key: 'owut-error', note: { text: error, color: 'red' } });
		if (running && job) entries.push({ key: 'owut-busy', note: { text: protect('state', t('sewr.core.common.wait_for_job', '{job}: wait for it to end (Packages).', { job: jobTitle(job) })), dim: true } });
	}
	if (error && !(offer.kind === 'upgrade' && mayUpgrade && !owut?.running)) entries.push({ key: 'owut-error', note: { text: error, color: 'red' } });
	return entries;
}
