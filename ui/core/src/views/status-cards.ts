// The packages' cards on the Overview (the status.card slot), as both
// clients show them. Everything here loads only once the router lists a
// card (the Overview's own code is the first page load's, which has none
// of this: views/ext-recheck.ts's overviewCardsHook), and only after the
// Overview's own request has answered, so a card never holds up the
// built-in ones.
//
// Their sources are a SlotSources' (slot-sources.ts): one request for all
// the cards, polled by their intervals, never oftener than the Overview's
// own poll; a card that gets no answer says nothing of the router, and
// never signs anyone out. A card is shown only for what the session may call.

import type { ReachableSource, Visibility } from '../controllers.ts';
import { agoFields, anyAllowed, callChecks, concreteCall, lookingItems, type Source } from '../plugin-page.ts';
import type { Timers } from '../poll-chains.ts';
import { BUILT_IN_ORDER, type CardBlock, type StatusCard } from '../status-slot.ts';
import { type Ubus } from '../client.ts';
import { BUILT_IN_CARDS, slotParts, type SlotList, STATUS_SLOT } from './ext-recheck.ts';
import { OVERVIEW_POLL_MS } from './overview.ts';
import { sourceKey } from './slot-key.ts';
import { SlotSources, type SlotSourceState, type Wanted } from './slot-sources.ts';
import { lookedUp } from '../lookup.ts';
import { type KeptRows, keepSpec, monotonicNow, PollWindow } from '../kept.ts';

export type CardSourceState = SlotSourceState;

const keptKey = (file: string, card: StatusCard, i: number) => `${file}/${card.id}/${i}`;

const BUILT_IN = { key: BUILT_IN_CARDS[0], value: { id: '', title: '', order: BUILT_IN_ORDER, blocks: [], sources: new Map(), inputs: {} } satisfies StatusCard };

interface Placed {
	card: StatusCard;
	file: string;
}

interface State {
	before: Placed[];                       // order under 50: above the built-in cards
	after: Placed[];                        // the rest: under them
	notes: string[];                        // those left out, with why
	data: Record<string, CardSourceState>;  // by sourceKey
}

// a block as a client draws it
export interface CardBlockView {
	block: CardBlock;
	state?: CardSourceState; // text: none
	trend?: CardSourceState; // a tile's trend's source
	kept?: KeptRows;         // the window of polls a chart or a tile's trend keeps
}

export interface CardView {
	key: string;   // unique among the cards
	title: string;
	blocks: CardBlockView[];
	inputs: Record<string, string>;
}

export class StatusCards extends SlotSources<State> {
	#takes = 0;        // the latest list wins
	#kept = new Map<string, { block: CardBlock; source: string; call: string; poll: number; window: PollWindow }>(); // by card and block (keptKey)
	#clock: () => number;

	// (now: when an answer came, s, for a kept window)
	constructor(ubus: Ubus, opts: { visibility?: Visibility; reachable?: ReachableSource; timers?: Timers; now?: () => number } = {}) {
		super(ubus, { before: [], after: [], notes: [], data: {} }, { ...opts, minPollS: OVERVIEW_POLL_MS / 1000 });
		this.#clock = opts.now ?? monotonicNow;
	}

	// A poll added to the windows that keep its source: those of the cards
	// shown, kept while the Overview is (a card changed starts its own over).
	protected override took(k: string, rows: Record<string, string>[]): boolean {
		let grew = false;
		for (const w of this.#kept.values()) if (w.source === k && w.window.add(rows, this.#clock(), w.call, w.poll)) grew = true;
		return grew;
	}

	#keep(placed: Placed[]): void {
		const was = this.#kept;
		this.#kept = new Map();
		for (const { card, file } of placed) card.blocks.forEach((block, i) => {
			const choices = new Map(Object.entries(card.inputs).map(([id, v]): [string, { choices: [string, string][] }] => [id, { choices: [[v, v]] }]));
			const spec = keepSpec(block, choices);
			if (!spec) return;
			const key = keptKey(file, card, i), old = was.get(key);
			// (its call as the source makes it now: the window starts over if that changed; polled at the Overview's 5 s at least)
			const src = card.sources.get(spec.source);
			const call = src ? JSON.stringify(concreteCall(src, card.inputs)) : '', poll = Math.max(src?.poll ?? 0, OVERVIEW_POLL_MS / 1000);
			this.#kept.set(key, { block, source: sourceKey(file, spec.source), call, poll, window: old && JSON.stringify(old.block) === JSON.stringify(block) ? old.window : new PollWindow(spec) });
		});
	}

	// The list as the screen has it now (its own check's, or the shell's):
	// the cards it shows, and their sources loaded only if those changed
	// (which they are, what the session may call).
	async take(list: SlotList | null | undefined, newer: string): Promise<void> {
		const take = ++this.#takes;
		const parts = await slotParts<StatusCard>(STATUS_SLOT, list, newer, [BUILT_IN]);
		if (take !== this.#takes) return;
		const at = parts.shown.findIndex(s => !s.file);
		const placed = (from: typeof parts.shown) => from.filter(s => s.file).map(s => ({ card: s.value, file: s.file! }));
		const before = placed(parts.shown.slice(0, at)), after = placed(parts.shown.slice(at));
		const may = (s: Source, inputs: Record<string, string>) => anyAllowed(list?.access, callChecks(concreteCall(s, inputs)));
		const wanted = new Map<string, Wanted>();
		for (const { card, file } of [...before, ...after]) {
			const ago = agoFields(card.blocks);
			for (const [id, source] of card.sources) if (may(source, card.inputs)) wanted.set(sourceKey(file, id), { file, source, inputs: card.inputs, ago: ago.get(id) });
		}
		this.#keep([...before, ...after]);
		await this.give(wanted, { before, after, notes: parts.notes });
	}

	// the cards at a place, each with the blocks the session gets: one with
	// sources and none of them to show isn't shown; text alone calls nothing
	view(at: 'before' | 'after'): CardView[] {
		return this.state[at].flatMap(({ card, file }) => {
			const shows = (b: CardBlock) => {
				// (a text whose words are hidden, as an explanation may be: not shown)
				if (b.type === 'text') return !!b.text;
				const k = sourceKey(file, b.source);
				return this.wanted.has(k) && !this.state.data[k]?.denied;
			};
			const blocks = card.blocks.filter(shows);
			// a values or table block's rows with the values its items look up (from sources it may call)
			const rowsOf = (s: string) => {
				const k = sourceKey(file, s);
				return this.wanted.has(k) && !this.state.data[k]?.denied ? this.state.data[k]?.rows : undefined;
			};
			const stateOf = (b: Exclude<CardBlock, { type: 'text' }>) => {
				const st = this.state.data[sourceKey(file, b.source)];
				if (!st?.rows || (b.type !== 'values' && b.type !== 'table')) return st;
				const rows = lookedUp(st.rows, lookingItems(b), rowsOf);
				return rows === st.rows ? st : { ...st, rows };
			};
			if (!blocks.length || (!blocks.some(b => b.type !== 'text') && card.blocks.some(b => b.type !== 'text'))) return [];
			return [{
				key: `${file}/${card.id}`, title: card.title, inputs: card.inputs,
				blocks: blocks.map(block => {
					if (block.type === 'text') return { block };
					const kept = this.#kept.get(keptKey(file, card, card.blocks.indexOf(block)));
					return {
						block, state: stateOf(block),
						...(block.type === 'tile' && block.trend ? { trend: this.state.data[sourceKey(file, block.trend.source)] } : {}),
						...(kept ? { kept: { rows: kept.window.rows, gap: kept.window.gap(kept.poll), own: kept.window.ownX } } : {}),
					};
				}),
			}];
		});
	}
}
