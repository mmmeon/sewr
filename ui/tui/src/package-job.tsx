// A package job on a page (the Packages page's, and the Backup page's
// install of the packages a restored list has): the last job, the
// session's (the shell's JobWatch) or the page's own, and its lines (its
// title, how it ended, Output, Stop asked first and taken back once the
// job ends). Core's words (views/packages.ts), as on the web.

import { jobErrorText, jobMeta, jobOutcome, jobStoppable, jobTitle, jobTone, JOB_WORDS, JobWatch, type PackageActions, PACKAGE_WORDS, stopJobQuestion } from '@sewr/core';
import { useEffect, useRef, useState } from 'react';
import { Text } from './ink-text.tsx';
import { useStore } from './hooks.ts';
import type { Entry } from './items.tsx';
import { askAbout, type Question } from './keys.ts';
import type { ViewProps } from './parts.tsx';
import { G } from './glyphs.ts';
import { TONE_COLOR } from './notices.tsx';

const POLL_MS = 1000;

// the session's job (the shell's); without one (the page on its own: a
// test), the page's own, made only then and stopped if the shell's comes
// (until either: one never started, which asks nothing)
export function useJobWatch(ubus: ViewProps['ubus'], onExpired: () => void, given: ViewProps['job']) {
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
	return given?.watch ?? own ?? idle;
}

// The job's lines (shown: false, none, while the stop question is still
// taken back once the job ends). key: the lines' keys' prefix.
export function useJobLines({ watch, actions, canStop, output, ask, key = 'job', shown = true }: {
	watch: JobWatch; actions: PackageActions; canStop: boolean; output: () => void; ask: (q: Question) => () => void; key?: string; shown?: boolean;
}): Entry[] {
	const { job, text, error } = useStore(watch);
	const { stopping, stopError } = useStore(actions);
	// a question about stopping a job, taken back once that job has ended
	const stopAsked = useRef<{ id: string; dismiss: () => void }>(undefined);
	useEffect(() => {
		const q = stopAsked.current;
		if (q && (job?.id !== q.id || !jobStoppable(job, text))) {
			q.dismiss();
			stopAsked.current = undefined;
		}
	}, [job?.id, job?.running, jobStoppable(job, text)]);
	if (!shown) return [];
	const entries: Entry[] = [];
	if (error) entries.push({ key: `${key}-error`, note: { text: jobErrorText(error), color: 'red' } });
	if (!job) return entries;
	// one line: what it is and how it ended; its output opens from Output
	entries.push({ key, node: () => <Text wrap="truncate"><Text bold color={job.running ? 'cyan' : TONE_COLOR[jobTone(job)]}>{job.running ? `${G.ellipsis} ` : ''}{jobTitle(job)}</Text><Text dimColor>{jobMeta(job)}</Text></Text> });
	if (!job.running) entries.push({ key: `${key}-outcome`, note: { text: jobOutcome(job), color: job.code === 0 ? undefined : TONE_COLOR[jobTone(job)], dim: job.code === 0 } });
	entries.push({ key: `${key}-output`, action: { label: JOB_WORDS.output, run: output } });
	if (jobStoppable(job, text) && canStop) entries.push({
		key: `${key}-stop`, action: {
			label: stopping ? PACKAGE_WORDS.stopping : PACKAGE_WORDS.stop, disabled: stopping,
			run: () => {
				const id = job.id;
				stopAsked.current = { id, dismiss: askAbout(ask, { ...stopJobQuestion(job), strong: true }, () => void actions.stopJob(id)) };
			},
		},
	});
	if (stopError) entries.push({ key: `${key}-stop-error`, note: { text: stopError, color: 'red' } });
	return entries;
}
