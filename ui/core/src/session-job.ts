// The package job for the whole session (docs/notifications.md, "The
// package job"): one JobWatch, owned by the shell and handed to Packages,
// so the page and the notice never poll twice. Fast (each second) only
// while a job runs or is expected; otherwise checked now and then (on
// sign-in, Packages opened, the client regaining focus: check()). A job
// running or expected is polled whether the user is there or not (owut's
// upgrade hands over to sysupgrade unwatched otherwise, and the page's wait
// for the restart is missed), for at most JOB_KEEPALIVE_MS past the last
// input; with none (or past that), polls only while the user is there
// (UserActivity), so an idle session can expire: the next input catches up.

import { allowed, isSessionGone, type Ubus } from './client.ts';
import { logText } from './job-log.ts';
import type { NoticeInput, Notices } from './notices.ts';
import { jobOk, jobOutcome, jobTitle, JobWatch, type PackageJob, packageError, stopJob } from './package-job.ts';
import { packagesAccess, packagesNeeds } from './page-access.ts';
import { jobPage, jobStoppable, stopJobQuestion } from './views/package-job.ts';
import type { UserActivity } from './activity.ts';
import { t } from './i18n.ts';
import { protect } from './locale.ts';

// what the session may do of the job: '' nothing (no job notice, no
// polls: Packages' grant missing), 'watch', or 'stop' too
export const jobGrant = (access: Map<string, boolean> | undefined): '' | 'watch' | 'stop' =>
	allowed(access, packagesNeeds.read) !== true ? '' : allowed(access, [packagesAccess.stop]) === true ? 'stop' : 'watch';

// how long a running job keeps an idle session's polls going (and so the session)
export const JOB_KEEPALIVE_MS = 30 * 60_000;

export const JOB_NOTICE = 'job';
const JOB_STOP_FAILED = 'job-stop';
export const JOB_WORDS = { get output() { return t('sewr.core.common.output', 'Output'); }, get packages() { return t('sewr.core.pages.title.packages', 'Packages'); }, get outputLabel() { return t('sewr.core.packages.apk_output', 'apk\'s output'); } };

// how a job ended, as a notice's tone (and the page's status line's)
export const jobTone = (j: PackageJob): 'ok' | 'warn' | 'bad' => (j.code === 0 ? 'ok' : jobOk(j) ? 'warn' : 'bad');

// the newest line of a job's output (a running notice's progress)
export const newestLine = (text: string): string | undefined => logText(text).split('\n').map(l => l.trim()).filter(Boolean).at(-1);

// What the notice says of a job: running (Output, Stop asked first,
// Packages), or ended (seen running or expected here), until dismissed
// (per job) or Packages opened. mayStop: the session may stop it.
export function jobNotice(job: PackageJob, text: string, mayStop: boolean): NoticeInput {
	const output = { label: JOB_WORDS.output, run: 'output' };
	// Packages, or Firmware for owut's upgrade
	const packages = jobPage(job);
	if (job.running) {
		const progress = newestLine(text);
		const stop = stopJobQuestion(job);
		return {
			id: JOB_NOTICE, tone: 'running', title: jobTitle(job), ...(progress ? { progress } : {}),
			actions: [output, ...(mayStop && jobStoppable(job, text) ? [{ label: stop.label, run: 'stop', ask: { text: `${stop.ask} ${stop.detail}`, strong: true } }] : []), packages],
		};
	}
	return { id: JOB_NOTICE, tone: jobTone(job), title: jobTitle(job), detail: jobOutcome(job), lasts: 'until-dismissed', dismissKey: `job:${job.id}`, actions: [output, packages] };
}

export interface SessionJobOptions {
	mayStop: boolean;
	expired: () => void;
	output: () => void; // the job's output opened (the client's view)
	intervalMs?: number;
	keepaliveMs?: number; // JOB_KEEPALIVE_MS by default
}

// The session's job: its watch (Packages is handed it) and its notice.
export class SessionJob {
	readonly watch: JobWatch;
	#ubus: Ubus;
	#notices: Notices;
	#opts: SessionJobOptions;
	#ended?: string; // the job seen ending here: its notice stays
	#offs: (() => void)[] = [];
	#stopped = false;
	#first = false;

	constructor(ubus: Ubus, notices: Notices, activity: UserActivity, opts: SessionJobOptions) {
		this.#ubus = ubus;
		this.#notices = notices;
		this.#opts = opts;
		this.watch = new JobWatch(ubus, { expired: () => opts.expired(), ended: () => {} }, opts.intervalMs ?? 1000, watching => !activity.active() && (!watching || activity.idleFor() > (opts.keepaliveMs ?? JOB_KEEPALIVE_MS)));
		this.#offs.push(
			this.watch.subscribe(() => this.#say()),
			this.watch.onEnded(() => {
				this.#ended = this.watch.state.job?.id;
				this.#say();
			}),
			// back: a job running when polls stopped caught up, and one started meanwhile seen
			activity.onBack(() => this.check()),
		);
	}

	// the job's state now (sign-in); then check()
	start(): void {
		if (this.#stopped) return;
		this.#first = true;
		void this.watch.start().finally(() => void (this.#first = false));
	}

	// asked once more (Packages opened, focus back); a running job goes on polling.
	// Not while the first poll is under way: it's as new, and another would be a second round after it
	check(): void {
		if (!this.#stopped && !this.#first) void this.watch.poll();
	}

	// Packages opened: an ended job's notice goes (the page says it)
	seen(): void {
		if (this.#ended === undefined) return;
		this.#ended = undefined;
		this.#notices.clear(JOB_NOTICE);
	}

	// for good (the session ended, signed out)
	stop(): void {
		this.#stopped = true;
		this.watch.stop();
		for (const off of this.#offs) off();
		this.#notices.clear(JOB_NOTICE);
		this.#notices.clear(JOB_STOP_FAILED);
	}

	#say() {
		const { job, text } = this.watch.state;
		if (job && (job.running || job.id === this.#ended)) this.#notices.raise(jobNotice(job, text, this.#opts.mayStop), name => this.#run(name));
		else this.#notices.clear(JOB_NOTICE);
	}

	#run(name: string) {
		if (name === 'output') this.#opts.output();
		else if (name === 'stop') void this.#stopJob();
	}

	// the job as last seen, if it still runs (one that ended meanwhile isn't
	// stopped; the plugin stops whichever runs)
	async #stopJob() {
		if (!this.watch.state.job?.running) return;
		this.#notices.clear(JOB_STOP_FAILED);
		try {
			await stopJob(this.#ubus);
		} catch (e) {
			if (this.#stopped) return;
			if (isSessionGone(e)) return this.#opts.expired();
			this.#notices.raise({ id: JOB_STOP_FAILED, tone: 'warn', title: protect('error', t('sewr.core.common.couldnt_stop', 'Couldn\'t stop it: {error}', { error: packageError(e) })), lasts: { ms: 8000 } });
		}
		this.check();
	}
}
