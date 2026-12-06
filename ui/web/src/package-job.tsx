// A package job on a page (the Packages page's, and the Backup page's
// install of the packages a restored list has): the last job, the
// session's (the shell's JobWatch) or the page's own, and its line (its
// title, how it ended, Output, Stop asked first). Core's words
// (views/packages.ts).

import {
	jobErrorText, jobMeta, jobOutcome, jobTitle, jobTone, JOB_WORDS, JobWatch, type PackageActions, type PackageJob, PACKAGE_WORDS, jobStoppable, stopJobQuestion, type Ubus,
} from '@sewr/core';
import { useEffect, useRef, useState } from 'preact/hooks';
import { ConfirmBox, useConfirm } from './confirm.tsx';
import { useStore } from './hooks.ts';
import { t } from '@sewr/core';

const POLL_MS = 1000;

// The last job (core's JobWatch): the session's (the shell's), or the
// page's own without one (loaded now, then polled once a second while it
// runs). onEnded once a job seen running (or started: expect) has ended.
export function useJob(ubus: Ubus, onExpired: () => void, given: JobWatch | undefined, onEnded: () => void) {
	// the page's own only without the shell's (its code not loaded), made
	// then and stopped once the shell's comes; meanwhile one never started
	const make = () => new JobWatch(ubus, { expired: onExpired, ended: () => {} }, POLL_MS);
	const [idle] = useState(make);
	const [own, setOwn] = useState<JobWatch>();
	useEffect(() => {
		if (given) return;
		const w = make();
		w.start();
		setOwn(w);
		return () => {
			w.stop();
			setOwn(undefined);
		};
	}, [!!given]);
	const watch = given ?? own ?? idle;
	const ended = useRef(onEnded);
	ended.current = onEnded;
	useEffect(() => watch.onEnded(() => ended.current()), [watch]);
	return { ...useStore(watch), watch };
}

// (bare: a part of another card, not one itself)
export function JobCard({ job, text, error, canStop, actions, output, bare }: {
	job?: PackageJob; text: string; error?: string; canStop: boolean; actions: PackageActions; output: () => void; bare?: boolean;
}) {
	const confirm = useConfirm<string>(); // asking: the id of the job asked about
	const { stopping, stopError } = useStore(actions);
	useEffect(() => {
		if (!jobStoppable(job, text) || job?.id !== confirm.asking) confirm.cancel();
	}, [job?.id, job?.running, jobStoppable(job, text)]);
	const stop = (e: MouseEvent) => {
		const id = confirm.asking;
		if (id && confirm.accept(e)) void actions.stopJob(id);
	};
	return (
		<section class={bare ? 'card-part' : 'card'} id="package-job" aria-label={t('sewr.web.screens.packages.package_action', 'Package action')}>
			{error && <p class="error" data-state="bad" role="alert">{jobErrorText(error)}</p>}
			{job && <>
				<div class="item-head">
					<p>
						{job.running && <><span class="spinner" aria-hidden="true" />{' '}</>}
						<strong data-state={job.running ? undefined : jobTone(job)}>{jobTitle(job)}</strong>
						<span class="muted">{jobMeta(job)}</span>
					</p>
					<div class="item-actions">
						<button type="button" class="link" aria-haspopup="dialog" onClick={output}>{JOB_WORDS.output}</button>
					</div>
					{jobStoppable(job, text) && canStop && <div class="item-actions">
						<button type="button" class="link" data-stop disabled={stopping} aria-expanded={confirm.asking === job.id} onClick={e => confirm.ask(job.id, e)}>
							{stopping ? PACKAGE_WORDS.stopping : PACKAGE_WORDS.stop}
						</button>
					</div>}
				</div>
				{jobStoppable(job, text) && confirm.asking === job.id && <ConfirmBox label={t('sewr.web.screens.packages.stop_the_action', 'Stop the action')} strong hint={confirm.hint} cancelRef={confirm.cancelRef}
					onCancel={confirm.cancel} onConfirm={stop} confirm={stopJobQuestion(job).label} disabled={stopping}>
					<p><strong>{stopJobQuestion(job).ask}</strong> {stopJobQuestion(job).detail}</p>
				</ConfirmBox>}
				{stopError && <p class="error" data-state="bad" role="alert">{stopError}</p>}
				{!job.running && <p class={job.code === 0 ? 'muted' : jobTone(job) === 'warn' ? 'notice' : 'error'} data-state={jobTone(job)}
					role={jobTone(job) === 'bad' ? 'alert' : 'status'}>{jobOutcome(job)}</p>}
			</>}
		</section>
	);
}

