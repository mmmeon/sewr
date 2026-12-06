// The extensions on a screen with slots other than `menu` (Interfaces,
// Wireless; the Overview with its slot; a list screen, only if the list it
// was given has something for it: views/list-extras.ts), checked again when it
// opens and when it's loaded again, not on its polls (the Overview's one
// retry of a failed check rides on one)
// (docs/extensions.md, Files and delivery): an administrator's change of
// grants, a deferred rpcd reload or a package added over SSH changes what
// shows without the shell's sign-in answers knowing.
//
// The screen's own first request takes the calls (its context's: the
// list, the guards of the contributions to its slots it knows and
// `session access` for their calls: the session's whole ACL, for many;
// a request more for what it leaves open); one more follows only for what's new
// (a file's new text: its contributions' guards and calls). Until the
// sign-in's answers are in, the screen asks nothing itself and takes the
// shell's. This module is small: the checker (ext.ts, through
// ext-list.ts) loads only when the router lists a definition.

import { type AccessCheck, accessKey, aclQuery, allowed, askOpen, call, type Call, type Json, type Readable, type Result, Store, type Ubus } from '../client.ts';
import { extGuardsNeeds, extListNeeds } from '../access.ts';
import type { Contribution, Guard, GuardAnswers } from '../ext.ts';
import { anyExtensions, type ExtFiles, extListCall } from '../startup.ts';
import type { BaseHooks } from '../hooks.ts';
import type { BuiltIn } from '../slots.ts';
import type { ExtList } from './ext-list.ts';

// what a screen takes of a list (the shell's, or its own)
export type SlotList = Pick<ExtList, 'ext' | 'guards' | 'access' | 'key'> & Partial<Pick<ExtList, 'visible' | 'secretsUnknown'>>;

// What the shell hands a screen with slots: the extensions as it has them
// (undefined until the sign-in's answers are in; null: none, as no file is
// listed, or the session may not list them, or the router's sewr hasn't
// sewr-ext), the texts kept for the run, the sign-in's access answers, and
// what's said of what this client doesn't know.
export interface ExtShared {
	list: SlotList | null | undefined;
	files: ExtFiles;
	access: Map<string, boolean>;
	newer: string;
	failed?: (e: unknown) => void; // a module of the extensions' code that didn't load: the shell's to say (the web's)
}

export const NO_EXTENSIONS: ExtShared = { list: null, files: new Map(), access: new Map(), newer: '' };

// the Overview's slot, its built-in (the screen's own cards, as one: a
// place among the packages', status-slot.ts), and whether a list has
// anything for it: only then does the Overview load anything more
export const STATUS_SLOT = 'status.card';
export const BUILT_IN_CARDS = ['overview'];
export const hasStatusCards = (list: SlotList | null | undefined) => !!list?.ext.definitions.some(d => d.contributions.some(c => c.slot === STATUS_SLOT));

export const GUARDS_PER_CALL = 256;
export const guardsCall = (g: Guard[]) => call('sewr-ext', 'guards', { guards: g.map(x => ({ kind: x.kind, value: x.value })) });
// as ext.ts's guardKey (this module doesn't load the checker)
const keyOf = (g: Guard) => `${g.kind}:${g.value}`;

// the guards' answers from a request's replies (those of guardsCall, in its order)
export function guardAnswers(replies: Result<Json>[], guards: Guard[]): GuardAnswers {
	const answers: GuardAnswers = new Map();
	for (const [i, r] of replies.entries()) {
		const a = r.ok && Array.isArray(r.data?.answers) ? r.data.answers : [];
		guards.slice(i * GUARDS_PER_CALL, (i + 1) * GUARDS_PER_CALL).forEach((g, k) => {
			if (typeof a[k] === 'boolean' || a[k] === null) answers.set(keyOf(g), a[k]);
		});
	}
	return answers;
}

// the contributions to these slots that may show (not left out)
const mine = (list: SlotList, slots: string[]): Contribution[] =>
	list.ext.definitions.flatMap(d => d.contributions).filter(c => slots.includes(c.slot) && !c.left);

export interface SlotCheckState {
	list: SlotList | null | undefined; // what the screen shows from (as ExtShared's)
}

// one load's calls, and what takes their replies (in their order)
export interface SlotAsk {
	calls: Call[];
	// (whether the follow-up it made, if any, went through: never rejects)
	take(replies: Result<Json>[]): Promise<boolean> | undefined;
}

// A screen's slots' extensions: the shell's (shell()), checked again with
// each of its loads (ask(): calls for its request, and what takes their
// replies). Loads may overlap: each takes its own replies, and the
// latest asked that answered wins.
export class SlotCheck extends Store<SlotCheckState> {
	#ubus: Ubus;
	#slots: string[];
	#shared: ExtShared;
	#asks = 0;   // loads asked
	#taken = 0;  // the latest of them that answered: an earlier one's replies are dropped
	#runs = 0;   // bumped when the shell's list comes or the screen goes: what's under way is dropped

	constructor(ubus: Ubus, slots: string[], shared: ExtShared) {
		super({ list: shared.list });
		this.#ubus = ubus;
		this.#slots = slots;
		this.#shared = shared;
	}

	start(): void {}

	// a contribution's sources as loaded (the screen's: slot-hook.ts)
	rowsOf?: (file: string, source: string) => Record<string, string>[] | undefined;
	sourceRows(file: string, source: string) {
		return this.rowsOf?.(file, source);
	}

	// whether the session may make these calls, as the answers this
	// screen has say (the shell's list's, then its own check's)
	may(alts: AccessCheck[][]): boolean {
		const access = this.state.list?.access;
		return !!access && alts.some(a => a.every(c => access.get(accessKey(c)) === true));
	}

	// what's under way says nothing
	stop(): void {
		this.#runs++;
	}

	// the shell's extensions, as they are now: a new list of its own (the
	// sign-in's answers in, or asked again) is taken
	shell(shared: ExtShared): void {
		const was = this.#shared.list;
		this.#shared = shared;
		if (shared.list !== was) {
			this.#runs++;
			this.setState({ list: shared.list });
		}
	}

	// A load's calls: none before the sign-in's answers are in, or when the
	// session may not list the extensions. A list that failed leaves what's
	// shown; one with nothing listed: none; else checked (one more request
	// for what's new), and taken if anything changed.
	ask(): SlotAsk {
		const { files, access } = this.#shared;
		const list = this.state.list;
		if (this.#shared.list === undefined || allowed(access, extListNeeds) !== true) return { calls: [], take: () => undefined };
		const n = ++this.#asks;
		const asked = this.#runs;
		const known = list ? mine(list, this.#slots) : [];
		const guards = allowed(access, extGuardsNeeds) === true ? [...new Map(known.flatMap(c => c.guards).map(g => [keyOf(g), g])).values()] : [];
		const checks = known.flatMap(c => c.checks);
		const q = aclQuery(checks);
		const calls: Call[] = [];
		for (let i = 0; i < guards.length; i += GUARDS_PER_CALL) calls.push(guardsCall(guards.slice(i, i + GUARDS_PER_CALL)));
		const take = (replies: Result<Json>[]) => {
			const [r, ...rest] = replies;
			if (!r?.ok || n < this.#taken) return undefined;
			this.#taken = n;
			const run = this.#runs;
			const answers = guardAnswers(rest.slice(0, calls.length), guards);
			let granted: Map<string, boolean>;
			try {
				granted = q.answers(rest.slice(calls.length));
			} catch {
				// rpcd refused session access: the session's end is the screen's own load's to say
				return undefined;
			}
			if (!anyExtensions(r.data)) {
				// (a load from before the shell's list or the screen's end says nothing of them)
				if (asked === run && this.state.list !== null) this.setState({ list: null });
				return undefined;
			}
			const { access: startup, newer, failed } = this.#shared;
			const prev = this.state.list ?? undefined;
			return import('./ext-list.ts').catch((e: unknown) => {
				failed?.(e);
				throw e;
			}).then(async m => m.recheckExtList(this.#ubus, r.data, {
				guards: new Set(guards.map(keyOf)), answers, checks: new Set(checks.map(accessKey)), access: await askOpen(this.#ubus, checks, granted),
			}, prev, startup, this.#slots, { reserved: [], newer, files })).then(next => {
				if (run === this.#runs && n === this.#taken && next.key !== prev?.key) this.setState({ list: next });
				return true;
			}, () => false); // the session gone, or the router away: the screen's load says so
		};
		return { calls: [extListCall(files), ...calls, ...q.calls], take };
	}
}

// A slot's parts as the screen shows them: its built-ins (hidden only on
// a definite absent), then from its list the packages' that show, with
// the answers the screen has itself for some guards (local: on
// Interfaces, netifd's for netifdProto); and what's said of those left
// out, a line each. Without a list the checker isn't loaded.
export async function slotParts<C>(slot: string, list: SlotList | null | undefined, newer: string, builtIns: BuiltIn<C>[],
	local?: (g: Guard) => boolean | undefined): Promise<{ shown: { value: C; file?: string; key?: string }[]; notes: string[] }> {
	if (!list) return { shown: builtIns.filter(b => !(b.guards ?? []).some(g => local?.(g) === false)).map(b => ({ value: b.value })), notes: [] };
	const m = await import('./ext-list.ts');
	return m.slotPartsOf<C>(slot, list, newer, builtIns, local);
}

// A new list of the shell's while a package's page has unsaved edits: the
// page would be made anew from it and they'd go, so the list waits, as a
// form being edited keeps the definition it was built with (FormState's
// redefine). Both shells: offer each new list, release once the edits end.
export class HeldList<T> {
	#list: T | undefined;

	// whether it waits (holding: the page has edits)
	offer(list: T, holding: boolean): boolean {
		this.#list = holding ? list : undefined;
		return holding;
	}

	// what's shown is right after all (the same list again, or none now)
	drop(): void {
		this.#list = undefined;
	}

	// the list that waited, if one did
	release(): T | undefined {
		const l = this.#list;
		this.#list = undefined;
		return l;
	}
}

// what the Overview has of the cards' controller (views/status-cards.ts)
interface CardsStore extends Readable<unknown> {
	start(): void;
	stop(): void;
	take(list: SlotList | null | undefined, newer: string): Promise<unknown>;
}

const NO_CARDS: CardsStore = { start() {}, stop() {}, take: async () => {}, getState: () => undefined, subscribe: () => () => {} };

// The Overview's packages' cards: its check again (a SlotCheck, whose calls
// the first request of the screen's loader takes), and once there's
// anything for the slot and the screen's own cards have answered (ready),
// what shows them: the client's module (load), brought in only then, with
// core's controller. Nothing else runs on a router without a card.
export function overviewCardsHook({ useController, useEffect, useState, useStore }: Pick<BaseHooks, 'useController' | 'useEffect' | 'useState' | 'useStore'>) {
	function useOverviewCheck(ubus: Ubus, ext: ExtShared) {
		const slots = useController(() => new SlotCheck(ubus, [STATUS_SLOT], ext), [ubus]);
		useEffect(() => slots.shell(ext), [ext]);
		return { slots, list: useStore(slots).list };
	}
	function useOverviewCards<M, C extends CardsStore>(list: SlotList | null | undefined, ready: boolean, { newer, failed }: Pick<ExtShared, 'newer' | 'failed'>, load: () => Promise<M>, make: (m: M) => C) {
		const wanted = ready && hasStatusCards(list);
		const [mod, setMod] = useState<M | undefined>(undefined);
		useEffect(() => {
			let on = true;
			// a chunk that doesn't come (offline): the Overview without them, the
			// shell told; tried again with the next list
			if (wanted && !mod) load().then(m => on && setMod(() => m), e => on && failed?.(e));
			return () => {
				on = false;
			};
		}, [wanted, list]);
		const cards: C | CardsStore = useController<C | CardsStore>(() => (mod ? make(mod) : NO_CARDS), [mod]);
		useEffect(() => {
			if (mod) cards.take(list, newer).catch(e => failed?.(e));
		}, [mod, list]);
		// (the screen draws again as they change)
		useStore(cards);
		return mod ? { mod, cards: cards as C } : undefined;
	}
	return { useOverviewCheck, useOverviewCards };
}

