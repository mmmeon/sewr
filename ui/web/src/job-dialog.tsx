// A package job's output in a dialog over the page (the notice's Output,
// and Packages' line's): its title, how it ended, then apk's (or owut's)
// output as it comes (job-output.tsx, the view Packages had). Loaded when first opened.
// Escape, Close or a click on the backdrop closes it; focus goes back to
// what opened it (the dialog's own).

import { jobMeta, jobOutcome, jobOutputLabel, jobTitle, jobTone, jobWaiting, type JobWatch, logText, NO_OUTPUT, t } from '@sewr/core';
import { useEffect, useId, useRef } from 'preact/hooks';
import { useStore } from './hooks.ts';
import { JobOutputView } from './job-output.tsx';

export interface JobDialogProps {
	watch: JobWatch;
	onClose: () => void;
}

export default function JobDialog({ watch, onClose }: JobDialogProps) {
	const id = useId();
	const dialog = useRef<HTMLDialogElement>(null);
	const { job, text } = useStore(watch);
	useEffect(() => {
		const d = dialog.current;
		if (d && !d.open) d.showModal();
		return () => d?.close();
	}, []);
	const tone = job && !job.running ? jobTone(job) : undefined;
	return (
		<dialog ref={dialog} class="dialog job-dialog" aria-labelledby={`${id}-t`} onCancel={e => {
			e.preventDefault();
			onClose();
		}} onClick={e => {
			if (e.target === dialog.current) onClose();
		}}>
			<div class="dialog-body">
				<p id={`${id}-t`}>
					{job?.running && <><span class="spinner" aria-hidden="true" />{' '}</>}
					<strong>{job ? jobTitle(job) : t('sewr.web.job-dialog.no_package_action_yet', 'No package action yet')}</strong>
					{job && <span class="muted">{jobMeta(job)}</span>}
				</p>
				{job && tone && <p class={tone === 'ok' ? 'muted' : tone === 'warn' ? 'notice' : 'error'} data-state={tone}>{jobOutcome(job)}</p>}
				{job && <JobOutputView job={job.id} text={logText(text)} label={jobOutputLabel(job)} none={job.running ? jobWaiting(job) : NO_OUTPUT()} />}
				<div class="actions">
					<button type="button" autoFocus onClick={onClose}>{t('sewr.core.common.close', 'Close')}</button>
				</div>
			</div>
		</dialog>
	);
}
