// A window of polls kept in the client (docs/extensions.md, A window of
// polls): a chart's or a tile's trend's `keep`. Each poll's rows (those
// its `where` keeps, at most KEEP_PER_POLL) are added, stamped with their
// own x where they have a number there (a plugin that samples on its own)
// and with when the answer came where they don't; the last span seconds
// are kept, at most KEEP_ROWS rows, only the fields the chart reads. A row
// no newer than the last of its line (splitBy's value) adds nothing, so a
// plugin's own history given on every poll adds only what's new. Held by
// the page (or the Overview's cards): leaving it drops the window.
//
// The chart draws the rows as it would a source's (chartSeries, a rate's
// growth per second worked out there), with gap: three polls missed (the
// page hidden, the router away, a failed load) break the line, and a rate
// across them is none.

import { chartGap } from './chart-stats.ts';
import { num } from './format-value.ts';
import { type Block, KEEP_SPAN, matchesWhere, type Row, spanMost, type Where } from './plugin-page.ts';

// when an answer came (s): a clock that only goes forward, so a time step
// (NTP) doesn't drop samples
export const monotonicNow = () => (performance.timeOrigin + performance.now()) / 1000;

export const KEEP_PER_POLL = 64; // of one line, a poll
export const KEEP_POLL_ROWS = 256; // of all lines, a poll
const KEEP_SPACINGS = 32; // own-x spacings remembered
export const KEEP_ROWS = 10000;

// the rows a kept chart draws, and the time between two that breaks its line
export interface KeptRows {
	rows: Row[];
	gap: number;
	own?: boolean; // the rows carry their own x (the router's wall clock), not the client's stamp
}

export interface KeepSpec {
	source: string;
	x: string;
	splitBy?: string;
	fields: string[];
	where?: Where;
	span: number; // s kept
}

// what a block keeps, if it keeps a window: a chart's, or a tile's trend's
// (span: its own, or its input's largest choice, else KEEP_SPAN)
export function keepSpec(b: Block, inputs: Map<string, { choices: [string, string][] }>): KeepSpec | undefined {
	const of = (k: { source: string; x: string; where?: Where; span?: number | { input: string } }, fields: string[], splitBy?: string): KeepSpec => ({
		source: k.source, x: k.x, fields, ...(splitBy ? { splitBy } : {}), ...(k.where ? { where: k.where } : {}),
		span: spanMost(k.span, inputs, KEEP_SPAN, 60),
	});
	if (b.type === 'chart' && b.keep) return of(b, b.series.map(s => s.field), b.splitBy);
	if (b.type === 'tile' && b.trend?.keep) return of(b.trend, [b.trend.field]);
	return undefined;
}

export class PollWindow {
	readonly spec: KeepSpec;
	#rows: Row[] = [];                 // by time, oldest first
	#times: number[] = [];             // each row's
	#last = new Map<string, number>(); // each line's newest time
	#call?: string;
	#own = new Map<string, number>();  // each line's newest own-x time
	#spacings: number[] = [];          // the latest times between a line's own-x rows

	constructor(spec: KeepSpec) {
		this.spec = spec;
	}

	get rows(): Row[] {
		return this.#rows;
	}

	// whether the rows have their own x (a wall clock), else they are stamped by the steady clock
	get ownX(): boolean {
		return this.#own.size > 0;
	}

	clear(): void {
		this.#rows = [];
		this.#times = [];
		this.#last.clear();
		this.#own.clear();
		this.#spacings = [];
	}

	// The time (s) between two points that breaks the line, for a source
	// polled every pollS: three polls, or three of the typical spacing of
	// the rows' own x where that is slower (a plugin sampling every 30 s).
	gap(pollS: number): number {
		const sorted = this.#spacings.slice().sort((p, q) => p - q);
		return chartGap(Math.max(pollS, sorted[sorted.length >> 1] ?? 0) * 1000);
	}

	// A poll's rows, answered at `at` (s), for `call` (another call, an
	// input changed: the window starts over); pollS: the source's poll,
	// half of which a row stamped `at` must be after its line's last (a
	// refresh right after a poll); whether it changed.
	add(rows: Row[], at: number, call = '', pollS = 0): boolean {
		let changed = false;
		if (call !== this.#call) {
			changed = this.#rows.length > 0;
			this.clear();
			this.#call = call;
		}
		const { x, splitBy, fields, where, span } = this.spec;
		// each line's row at each time (of one line at one time, the last)
		const got = new Map<string, { t: number; line: string; r: Row; own: boolean }>();
		for (const r of rows) {
			if (!matchesWhere(r, where)) continue;
			const n = num(r[x] ?? '');
			const own = Number.isFinite(n), t = own ? n : at, line = splitBy ? r[splitBy] ?? '' : '';
			got.set(JSON.stringify([line, t]), { t, line, r, own });
		}
		if (!got.size) return changed;
		const stamped = [...got.values()].sort((p, q) => p.t - q.t);
		// all of it older than the window by its span: the clock went back, start over
		if (this.#times.length && stamped.at(-1)!.t < this.#times.at(-1)! - span) {
			this.clear();
			changed = true;
		}
		// the rows to add: within the span before the newest, newer than their line's last
		// (a stamped one also not within half a poll of it)
		const end = Math.max(this.#times.at(-1) ?? -Infinity, stamped.at(-1)!.t);
		const fresh = stamped.filter(({ t, line, own }) => {
			const last = this.#last.get(line);
			return t >= end - span && (last === undefined || (t > last && (own || t - last >= pollS / 2)));
		});
		for (const { t, line, own } of fresh) {
			if (!own) continue;
			const was = this.#own.get(line);
			if (was !== undefined) this.#spacings = [...this.#spacings, t - was].slice(-KEEP_SPACINGS);
			this.#own.set(line, t);
		}
		// the newest of each line, and of all
		const per = new Map<string, number>();
		const adding = fresh.reverse().filter(({ line }) => {
			const n = per.get(line) ?? 0;
			per.set(line, n + 1);
			return n < KEEP_PER_POLL;
		}).slice(0, KEEP_POLL_ROWS).reverse();
		// (the list handed out last isn't pushed into: copied on the first change)
		let copied = false;
		let late = false;
		for (const { t, line, r } of adding) {
			this.#last.set(line, t);
			const row: Row = { [x]: String(t) };
			for (const f of [...(splitBy ? [splitBy] : []), ...fields, ...Object.keys(where ?? {})]) if (r[f] !== undefined) row[f] = r[f];
			if (this.#times.length && t < this.#times.at(-1)!) late = true;
			if (!copied) {
				this.#rows = this.#rows.slice();
				copied = true;
			}
			this.#rows.push(row);
			this.#times.push(t);
			changed = true;
		}
		if (!changed) return false;
		if (late) {
			const order = this.#times.map((t, i) => [t, i] as const).sort((p, q) => p[0] - q[0] || p[1] - q[1]);
			this.#rows = order.map(([, i]) => this.#rows[i]);
			this.#times = order.map(([t]) => t);
		}
		// the span before the newest, at most KEEP_ROWS
		const newest = this.#times.at(-1)!;
		let drop = 0;
		while (drop < this.#times.length && (this.#times[drop] < newest - span || this.#times.length - drop > KEEP_ROWS)) drop++;
		if (drop) {
			this.#rows = this.#rows.slice(drop);
			this.#times = this.#times.slice(drop);
			const lines = new Set(splitBy ? this.#rows.map(r => r[splitBy] ?? '') : ['']);
			for (const l of this.#last.keys()) if (!lines.has(l)) this.#last.delete(l);
		}
		return true;
	}
}

// the windows a page's or a card's blocks keep, by block; inputs: the
// page's (an input's choices are a span's)
export function keptWindows(blocks: Block[], inputs: Map<string, { choices: [string, string][] }>): Map<Block, PollWindow> {
	const out = new Map<Block, PollWindow>();
	for (const b of blocks) {
		const spec = keepSpec(b, inputs);
		if (spec) out.set(b, new PollWindow(spec));
	}
	return out;
}
