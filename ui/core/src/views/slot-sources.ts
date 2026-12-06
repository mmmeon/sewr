// A slot's sources on a screen that isn't theirs (a card's on the Overview,
// a list's columns, a protocol's buttons' needs). One controller for all a
// screen has: their sources go in one request, however many contributions
// and definitions they're from, each source once. Those with a `poll` go by
// their interval, those of one interval in one request, each chain its
// interval after its last load ended (a chain never overlaps itself; the
// first load, one on coming back and r are outside the chains), never
// oftener than the screen's own poll, and nothing while the page is hidden
// or the router away.
//
// Their client is quiet: a source that gets no answer says nothing of the
// router (a package's slow command isn't the router gone), which only the
// screen's and the shell's own requests do. It never signs anyone out:
// uhttpd's access denied (-32002) is a session ended and an ACL miss alike,
// so it's said where the source shows and asked again, and the screen's own
// poll finds a session gone. Status 6 is rpcd's own refusal, in a session
// that's alive: what that source shows goes until a reload, a list or
// coming back.

import { alwaysVisible, type ReachableSource, type Visibility } from '../controllers.ts';
import { type Json, Store, type Ubus, UbusStatus } from '../client.ts';
import { concreteCall, type Source } from '../plugin-page.ts';
import { PollChains, pollWhileVisible, type Timers } from '../poll-chains.ts';
import { sourceKey } from './slot-key.ts';
import { keyedRows } from '../format-value.ts';
import { pluginCallError, sourceReply, type SourceState, whileReachable } from './plugin-page.ts';

export type SlotSourceState = SourceState & { denied?: true }; // rpcd refused it after all: gone till the next check

// a poll: no oftener than the screens' own
export const SLOT_POLL_S = 5;

// one source, with what its call needs
export interface Wanted {
	file: string;
	source: Source;
	inputs: Record<string, string>;
	ago?: ReadonlySet<string>; // the fields a block or column draws as an ago
}

export interface SourcesOptions {
	visibility?: Visibility;
	reachable?: ReachableSource;
	timers?: Timers;
	minPollS?: number; // a poll no oftener than this: the screen's own
	now?: () => number; // (s) when an answer came: what an ago is drawn against, else the client's clock
}

export class SlotSources<S extends { data: Record<string, SlotSourceState> } = { data: Record<string, SlotSourceState> }> extends Store<S> {
	protected ubus: Ubus;
	#visibility: Visibility;
	#timers?: Timers;
	#minPoll: number;
	#at: () => number; // ms
	#wanted = new Map<string, Wanted>(); // by sourceKey
	#seq = new Map<string, number>();
	#off?: () => void;
	#on = false;       // started
	#runs = 0;         // other sources or a stop: what's under way is dropped
	#given = '';       // what the sources are for: the same again changes nothing
	#loaded = false;   // the first load's made

	constructor(ubus: Ubus, initial: S, opts: SourcesOptions = {}) {
		super(initial);
		this.ubus = ubus.with({ quiet: true });
		const v = opts.visibility ?? alwaysVisible;
		this.#visibility = opts.reachable ? whileReachable(v, opts.reachable) : v;
		this.#timers = opts.timers;
		this.#minPoll = opts.minPollS ?? SLOT_POLL_S;
		this.#at = opts.now ? () => opts.now!() * 1000 : () => Date.now();
	}

	start(): void {
		this.#on = true;
		this.#begin();
	}

	stop(): void {
		this.#on = false;
		this.#runs++;
		this.#off?.();
		this.#off = undefined;
	}

	protected get wanted(): Map<string, Wanted> {
		return this.#wanted;
	}

	// The sources a list asks for, with what else the state takes: loaded
	// only if they changed. Nothing's asked of a poll: this is called when a
	// list comes.
	async give(wanted: Map<string, Wanted>, part?: Partial<S>): Promise<void> {
		const given = JSON.stringify([...wanted].map(([k, { source: s, inputs, ago }]) => [k, concreteCall(s, inputs), s.poll, s.parse, s.optional, s.then, [...ago ?? []]]));
		const same = given === this.#given;
		this.#given = given;
		this.#wanted = wanted;
		const data = same ? this.state.data : {};
		this.patch({ ...part, data } as Partial<S>);
		if (same) {
			// a list is a check: what rpcd refused is asked again
			if (this.#on && this.#visibility.visible()) await this.load(this.#stale().filter(k => data[k]?.denied));
			return;
		}
		this.#runs++;
		this.#off?.();
		this.#off = undefined;
		this.#loaded = false;
		this.#begin();
	}

	// loads what's on screen at once, then polls: once started and given sources
	#begin() {
		if (!this.#on || this.#off) return;
		const polled = new Map<number, string[]>();
		for (const [k, w] of this.#wanted) if (w.source.poll) {
			const every = Math.max(w.source.poll, this.#minPoll);
			polled.set(every, [...polled.get(every) ?? [], k]);
		}
		const first = () => {
			this.#loaded = true;
			void this.load();
		};
		if (this.#visibility.visible()) first();
		const chains = new PollChains(id => this.load(polled.get(Number(id))!.filter(k => !this.state.data[k]?.denied)), this.#timers);
		this.#off = pollWhileVisible(chains, [...polled.keys()].map((every): [string, number] => [String(every), every]), this.#visibility, () => {
			if (!this.#loaded) return first();
			void this.load([...new Set([...[...polled.values()].flat(), ...this.#stale()])]);
		});
	}

	// what's to ask again: what a lost answer left, what rpcd refused
	#stale = () => [...this.#wanted.keys()].filter(k => this.state.data[k]?.net || this.state.data[k]?.denied);

	// (r in the terminal) everything again, while there's anyone to ask
	reload = (): Promise<void> => (this.#visibility.visible() ? this.load() : Promise.resolve());

	// a source's rows as loaded now (sourceKey k): whether what's kept of
	// them changed (a window of polls: the screen draws again though the
	// rows are as before)
	protected took(_k: string, _rows: Record<string, string>[]): boolean {
		return false;
	}

	// a source's rows as loaded
	rows = (file: string, id: string): Record<string, string>[] | undefined => this.state.data[sourceKey(file, id)]?.rows;

	// Sources in one request (all by default); a source whose data changed
	// loads what it names in `then`, within its definition.
	load = async (ids = [...this.#wanted.keys()]): Promise<void> => {
		const list = ids.filter(k => this.#wanted.has(k));
		if (!list.length || !this.#on) return;
		const run = this.#runs;
		const mine = list.map(k => {
			const n = (this.#seq.get(k) ?? 0) + 1;
			this.#seq.set(k, n);
			return n;
		});
		const current = (i: number) => run === this.#runs && this.#seq.get(list[i]) === mine[i];
		let replies;
		try {
			replies = await this.ubus.batch<Json>(list.map(k => {
				const w = this.#wanted.get(k)!;
				return concreteCall(w.source, w.inputs);
			}));
		} catch (e) {
			// no answer: the shell's to say, once anything of its own finds it
			const failed = list.filter((_, i) => current(i));
			const d = this.state.data;
			if (failed.length) this.patch({ data: { ...d, ...Object.fromEntries(failed.map(k => [k, { ...d[k], denied: undefined, error: pluginCallError(e), net: true as const }])) } } as unknown as Partial<S>);
			return;
		}
		// (the whole batch came now)
		const at = this.#at();
		const next: Record<string, SlotSourceState> = {};
		const then = new Set<string>();
		for (const [i, r] of replies.entries()) {
			if (!current(i)) continue;
			const k = list[i], { file, source: s, ago } = this.#wanted.get(k)!, before = this.state.data[k];
			// rpcd's own refusal, in a live session: its answer has changed since the check
			if (!r.ok && r.error.hasStatus(UbusStatus.PERMISSION_DENIED)) {
				next[k] = { denied: true };
				continue;
			}
			// a session ended, or an ACL miss: asked again on coming back
			if (!r.ok && r.error.accessDenied) {
				next[k] = { ...before, denied: undefined, error: pluginCallError(r.error), net: true };
				continue;
			}
			const got = sourceReply(s, r, at);
			if ('error' in got) {
				next[k] = { ...before, denied: undefined, net: undefined, error: got.error };
				continue;
			}
			const { rows } = got;
			// (an ago by the time it shows: a reply with the same age a poll on shows a later time, and its rows, stamp and all, are taken)
			const key = JSON.stringify(keyedRows(rows, ago));
			const grew = this.took(k, rows);
			if (before?.key === key && !before.error && !grew) continue;
			if (before?.key !== undefined && before.key !== key) s.then.forEach(t => then.add(sourceKey(file, t)));
			next[k] = { rows, key };
		}
		if (Object.keys(next).length) this.patch({ data: { ...this.state.data, ...next } } as unknown as Partial<S>);
		if (then.size) await this.load([...then]);
	};
}
