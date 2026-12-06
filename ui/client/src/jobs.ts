// A job's output as it comes (api/ubus/procedures.md, Package jobs): a
// plugin's method answering with a job (its id, whether it runs) and the
// output from a byte offset, polled while it runs, with the generation
// that says the router cut the output since.

import { isSessionGone } from './ubus.ts';

/**
 * A job as a reply carries it, `{ job: { id, running, code?, title? } }`
 * (sewr-packages' job, start and stop; an app's log block): undefined for
 * none, or for one that isn't a job (no id, an id past 64 characters, no
 * running). Other members (sewr-packages' action, lost, locked, …) are
 * the reply's to read.
 */
export interface Job {
	id: string;
	running: boolean;
	/** its exit status, once it has ended */
	code?: number;
	/** as sent: text for people */
	title?: string;
}

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The job a reply carries (Job), or undefined. */
export function jobFrom(r: unknown): Job | undefined {
	const j = isObj(r) ? r.job : undefined;
	if (!isObj(j) || typeof j.id !== 'string' || !j.id || j.id.length > 64 || typeof j.running !== 'boolean') return undefined;
	return {
		id: j.id, running: j.running, ...(Number.isInteger(j.code) ? { code: j.code as number } : {}),
		...(typeof j.title === 'string' ? { title: j.title } : {}),
	};
}

/** A job's output as polled, in the plugin's byte offsets. */
export class JobOutput {
	id?: string;
	text = '';
	/** the byte offset to ask from */
	next = 0;
	/** how often the router has cut this output (offsets are of that file) */
	generation = 0;
	/** the router has more of it than this (ask again at once) */
	more = false;

	/** starts over: another job, or its output cut */
	clear(id?: string, generation = 0) {
		this.id = id;
		this.text = '';
		this.next = 0;
		this.generation = generation;
		this.more = false;
	}
}

/**
 * The job the reply says (undefined: none yet; read: the reply's job), its
 * output added to out. The plugin sends another job's output from its
 * start (it gets out's id), and the output from its start again after
 * cutting it to its tail (it gets out's generation: offsets of the file
 * before the cut mean nothing in the one after).
 */
export async function takeJobOutput<J extends { id: string }>(ask: (args: { id: string; offset: number; generation: number }) => Promise<any>, read: (r: any) => J | undefined, out: JobOutput): Promise<J | undefined> {
	const r = await ask({ id: out.id ?? '', offset: out.next, generation: out.generation });
	const from = out.next;
	out.more = false;
	const j = read(r);
	if (!j) {
		out.clear();
		return undefined;
	}
	if (typeof r.output !== 'string' || typeof r.offset !== 'number' || typeof r.next !== 'number') return j;
	// another job, or its output cut since: from the start
	const generation = typeof r.generation === 'number' ? r.generation : 0;
	if (j.id !== out.id || generation !== out.generation || r.offset === 0) out.clear(j.id, generation);
	// (only if this answer moved it: a plugin's word alone never has it asked at once)
	let moved = out.next !== from; // back to the start
	if (r.offset === out.next) {
		out.text += r.output;
		out.next = r.next;
		moved = r.next !== r.offset;
	}
	out.more = typeof r.size === 'number' && out.next < r.size && moved;
	return j;
}

/**
 * Polls the job for a page: now, then every intervalMs while it runs, and
 * at once while the router has more of its output than out, running or
 * not. One
 * poll at a time, chained; a poll asked for meanwhile follows it.
 * on.ended once a job seen running (or expected: one the page started)
 * has ended; expectNext(prev): the next job that isn't prev (a start that
 * got no answer may have started one). stop() ends it for good: a poll
 * under way when it's called changes nothing and schedules nothing (the
 * page has another client
 * by then).
 */
export interface JobPoller {
	/** polls now (after the one under way, if any) */
	poll: () => Promise<void>;
	/** the job with this id: on.ended once it has ended */
	expect: (id: string) => void;
	/**
	 * the next job that isn't prev, asked for again (backing off) for up
	 * to NEXT_WINDOW intervals while there's none: a start rpcd gave up on
	 * may still begin; none by then, none() is called
	 */
	expectNext: (prev?: string, none?: () => void) => void;
	/** no more polls, for good */
	stop: () => void;
}

/**
 * how long a job that may still start is looked for, and the most a
 * poll waits meanwhile, in intervals (40 s and 8 s at 1 s)
 */
export const NEXT_WINDOW = 40;
const NEXT_STEP_MAX = 8;

/**
 * Polls a job (see JobPoller): load() reads it into its JobOutput
 * (takeJobOutput), `on` hears what comes; errorText and passing say a failure
 * in words and which ones are said only if they last.
 */
export function pollJob<J extends { id: string; running: boolean }>(load: (out: JobOutput) => Promise<J | undefined>, on: {
	state: (s: { job?: J; text: string }) => void;
	error: (message: string) => void;
	expired: () => void;
	ended: () => void;
}, opts: {
	intervalMs: number;
	errorText: (e: unknown) => string;
	/** a failure said only if it lasts */
	passing: (e: unknown) => boolean;
	/**
	 * no next poll while this says so (asked again from outside); watching:
	 * a job runs or is expected
	 */
	paused?: (watching: boolean) => boolean;
	/** what's held of the output, after each load */
	keep?: (out: JobOutput) => void;
}): JobPoller {
	const { intervalMs } = opts;
	const out = new JobOutput();
	let alive = true, inflight = false, again = false, quiet = 0;
	let timer: ReturnType<typeof setTimeout> | undefined;
	// a job's id, or the next job that isn't this one ({ not }: looked
	// for until `until`, every `step` ms, doubling)
	let watched: string | { not?: string; until: number; step: number; none?: () => void } | undefined;
	// a wait that ends by the window's end (the last poll at it), or
	// undefined once it's over: none came, said once
	const within = (w: { until: number; none?: () => void }, ms: number): number | undefined => {
		const left = w.until - Date.now();
		if (left > 0) return Math.min(ms, left);
		watched = undefined;
		w.none?.();
		return undefined;
	};
	const isWatched = (id: string) => (typeof watched === 'string' ? watched === id : !!watched && watched.not !== id);
	const poll = async (): Promise<void> => {
		if (!alive) return;
		if (inflight) {
			again = true;
			return;
		}
		inflight = true;
		clearTimeout(timer);
		let wait: number | undefined;
		try {
			const j = await load(out);
			if (!alive) return;
			quiet = 0;
			opts.keep?.(out);
			on.state({ job: j, text: out.text });
			if (j?.running) {
				watched = j.id;
				wait = out.more ? 0 : intervalMs;
			} else {
				if (j && isWatched(j.id)) {
					watched = undefined;
					on.ended();
				} else if (watched && typeof watched === 'object') {
					// no new job yet: again later (backing off), or none came
					const w = watched;
					wait = within(w, w.step);
					w.step = Math.min(w.step * 2, intervalMs * NEXT_STEP_MAX);
				}
				if (out.more) wait = 0;
			}
		} catch (e) {
			if (!alive) return;
			if (isSessionGone(e)) return on.expired();
			if (watched && opts.passing(e) && ++quiet <= 3) wait = intervalMs;
			else {
				on.error(opts.errorText(e));
				if (watched) wait = intervalMs * 5;
			}
			// a job looked for: the window ends on time, errors or not
			if (wait !== undefined && watched && typeof watched === 'object') wait = within(watched, wait);
		} finally {
			inflight = false;
		}
		if (again) {
			again = false;
			wait = 0;
		}
		if (wait !== undefined && alive && !opts.paused?.(watched !== undefined)) timer = setTimeout(() => void poll(), wait);
	};
	return {
		poll,
		expect: id => void (watched = id),
		expectNext: (prev, none) => void (watched = { not: prev, until: Date.now() + intervalMs * NEXT_WINDOW, step: intervalMs, none }),
		stop: () => {
			alive = false;
			clearTimeout(timer);
		},
	};
}
