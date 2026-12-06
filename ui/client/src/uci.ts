// UCI over rpcd's core `uci` object: read and stage changes; applying them
// with rollback goes through the sewr rpcd plugin
// (packages/sewr/root/usr/share/rpcd/ucode/sewr).
//
// Changes are staged per session (rpcd keeps a delta directory for each
// session id), so they're private to this login until applied and are lost
// with the session. Applying with rollback commits them and reloads the
// services; unless confirmed within the timeout, rpcd restores the old
// files and puts the changes back as staged.
//
// rpcd answers (checked against the dev container over /ubus):
//   get of a missing section: status 0, no data
//   set of a missing section: NOT_FOUND
//   set with an empty list: INVALID_ARGUMENT (delete the option instead)
//   set with '': removes the option
//   a config the ACL doesn't list: PERMISSION_DENIED (a status, not
//   uhttpd's "Access denied")

import { ClientError, isBusy, refusal } from './errors.ts';
import { call, unwrap } from './load.ts';
import { type Result, Ubus, UbusError, ubusError, UbusStatus } from './ubus.ts';

/** An option's value: a string, or a list's strings. */
export type UciValue = string | string[];

/** a value as text, trimmed ('' for a list) */
export const uciText = (v: UciValue | undefined) => (typeof v === 'string' ? v.trim() : '');

/**
 * a list option's entries. An option set with `option` instead of `list` is
 * a list too, split on whitespace as the init scripts (and LuCI) read it.
 */
export const uciList = (v: UciValue | undefined): string[] => (Array.isArray(v) ? v : v ? v.split(/\s+/).filter(Boolean) : []);

/** A section as `uci get` answers it. */
export interface UciSection {
	'.name': string;
	'.type': string;
	'.anonymous': boolean;
	'.index'?: number; // only when getting several sections
	[option: string]: UciValue | boolean | number | undefined;
}

/**
 * as `uci changes` lists them: [op, section, option?, value?], e.g.
 * ['set', 'cfg01e48a', 'hostname', 'router'], ['add', 'cfg03096b', 'timeserver'],
 * ['remove', 'ntp', 'server'], ['list-add', 'ntp', 'server', 'pool.ntp.org'];
 * a moved section has its new index where the option would be:
 * ['order', 'cfg06fe63', 4]
 */
export type UciChange = [op: string, section: string, option?: string | number, value?: string];

/** Staged changes, by config. */
export type UciChanges = Record<string, UciChange[]>;

/**
 * how an apply ended, as the plugin recorded it: 'not-applied' when rpcd
 * never carried out an apply whose call timed out; 'ended' when rpcd
 * stopped waiting before its timer ran out (a plain uci confirm or rollback)
 */
export type ApplyEnd = 'confirmed' | 'rolled-back' | 'timed-out' | 'not-applied' | 'ended';

/**
 * What Uci.apply found: applied (a token, seconds until rollback and of
 * holdoff), nothing staged, busy (another apply waits), or external: an
 * outside tool's rollback is pending (tool: its name, as the router gave
 * it: show it as text), or a tool is arming one (no tool), which sewr
 * can't confirm or undo (docs/api.md, Outside rollbacks)
 */
export type ApplyResult =
	| { status: 'applied'; token: string; remaining: number; holdoff: number } // seconds
	| { status: 'nothing' }
	| { status: 'busy' }
	| { status: 'external'; tool?: string };

/**
 * the plugin's `pending`: own: this session's apply; remaining, holdoff:
 * seconds; token: if this session may confirm; foreign: a plain uci apply
 * nobody can confirm; last: how the last apply ended (age: seconds since
 * it was sent), when nothing is pending
 */
export interface Pending {
	pending: boolean;
	own?: boolean;
	remaining?: number;
	holdoff?: number;
	token?: string;
	foreign?: boolean;
	last?: { result: ApplyEnd; own: boolean; age: number };
	// outside tools' pending rollbacks, in every variant while there are
	// any (a router whose sewr predates them has none): the contract's
	// pending (contract.ts) has their shape
	external?: unknown[];
	external_more?: number;
	external_unnamed?: number;
	external_error?: string;
}

/**
 * what confirm/rollback found: confirmed; within the holdoff (wait
 * seconds); the apply has ended (how); 'none': an unknown token and nothing
 * waits (LuCI confirmed it, which leaves no record, or rpcd restarted,
 * which keeps the changes); 'other': another apply waits
 */
export type SettleResult =
	| { status: 'confirmed' }
	| { status: 'wait'; wait: number }
	| { status: 'ended'; how: ApplyEnd }
	| { status: 'none' }
	| { status: 'other' };

const status = (e: unknown, code: number) => e instanceof UbusError && e.hasStatus(code);

/** the timeouts sewr apply takes, in seconds (rpcd/ucode/sewr) */
export const APPLY_TIMEOUT_MIN = 30;
/** the longest */
export const APPLY_TIMEOUT_MAX = 600;

/**
 * UCI over rpcd's `uci` object on one session: reading and staging, and
 * applying through `sewr`.
 */
export class Uci {
	readonly ubus: Ubus;

	constructor(ubus: Ubus) {
		this.ubus = ubus;
	}

	/**
	 * one section (by name or as '@type[index]'), staged changes included;
	 * undefined if there's no such section
	 */
	async section(config: string, section: string): Promise<UciSection | undefined> {
		const r = await this.ubus.call<{ values?: UciSection } | undefined>('uci', 'get', { config, section });
		return r?.values;
	}

	/**
	 * several sections of one config in one request (by name or as
	 * '@type[index]'); undefined for each that doesn't exist
	 */
	async sectionsByName(config: string, sections: string[]): Promise<(UciSection | undefined)[]> {
		const replies = await this.ubus.batch<{ values?: UciSection } | undefined>(
			sections.map(section => call('uci', 'get', { config, section })));
		return replies.map(r => {
			if (!r.ok) throw r.error;
			return r.data?.values;
		});
	}

	/** the sections of a config, optionally of one type, in file order */
	async sections(config: string, type?: string): Promise<UciSection[]> {
		const r = await this.ubus.call<{ values?: Record<string, UciSection> } | undefined>('uci', 'get', type ? { config, type } : { config });
		return Object.values(r?.values ?? {}).sort((a, b) => (a['.index'] ?? 0) - (b['.index'] ?? 0));
	}

	/**
	 * Stages option values; '' or [] removes the option (rpcd refuses an
	 * empty list in set, so removals are a separate delete).
	 */
	async set(config: string, section: string, values: Record<string, UciValue>): Promise<void> {
		const set: Record<string, UciValue> = {};
		const remove: string[] = [];
		for (const [k, v] of Object.entries(values))
			if (v === '' || (Array.isArray(v) && v.length === 0)) remove.push(k);
			else set[k] = v;
		if (Object.keys(set).length) await this.ubus.call('uci', 'set', { config, section, values: set });
		if (remove.length) await this.ubus.call('uci', 'delete', { config, section, options: remove });
	}

	/** a new section; returns its name (generated if not given) */
	async add(config: string, type: string, values: Record<string, UciValue> = {}, name?: string): Promise<string> {
		const r = await this.ubus.call<{ section: string }>('uci', 'add', { config, type, values, ...(name ? { name } : {}) });
		return r.section;
	}

	/** removes a section, or one of its options */
	async delete(config: string, section: string, option?: string): Promise<void> {
		await this.ubus.call('uci', 'delete', option ? { config, section, option } : { config, section });
	}

	/**
	 * moves the given sections to the top of the config, in this order (the
	 * rest keep theirs, after them)
	 */
	async order(config: string, sections: string[]): Promise<void> {
		await this.ubus.call('uci', 'order', { config, sections });
	}

	/** staged changes of this session, by config */
	async changes(): Promise<UciChanges> {
		const [r] = await this.ubus.batch([changesCall()]);
		return stagedFrom(r);
	}

	/** drops the staged changes of one config */
	async revert(config: string): Promise<void> {
		await this.ubus.call('uci', 'revert', { config });
	}

	// --- applying, through the sewr rpcd plugin (the `sewr` object),
	// which keeps the pending apply on the router (LuCI's slot)

	/**
	 * Commits every staged change of this session and reloads the affected
	 * services; rpcd undoes it after timeout seconds unless confirmed.
	 * 'nothing': nothing was staged; 'busy': an apply is waiting for
	 * confirmation (from any session, or LuCI); 'external': an outside
	 * tool's rollback is pending (tool: its name), or a
	 * tool is arming one (the busy refusal's what 'external'), nothing
	 * applied: ask pending (external) for it. A call the plugin's queue
	 * left unrun throws (nothing was applied). TIMEOUT throws as it is: rpcd
	 * may still carry the apply out (the caller asks pending). The plugin
	 * takes a timeout of 30 to 600 s (it refuses others, rather than
	 * change them): another throws here, unsent. A ClientError's code says
	 * which: timeout_range (unsent), timeout_refused, busy (the queue),
	 * refused (another refusal), malformed (no token). client: what this
	 * client calls itself, for the router's history (sewr's: web,
	 * terminal); a sewr from before the history refuses it (nothing
	 * applied), and the apply is sent again without it.
	 */
	async apply(timeout: number, client?: string): Promise<ApplyResult> {
		if (!Number.isInteger(timeout) || timeout < APPLY_TIMEOUT_MIN || timeout > APPLY_TIMEOUT_MAX)
			throw new ClientError('timeout_range', `The rollback timeout has to be ${APPLY_TIMEOUT_MIN} to ${APPLY_TIMEOUT_MAX} seconds (whole seconds): nothing was applied`, { min: APPLY_TIMEOUT_MIN, max: APPLY_TIMEOUT_MAX });
		let r: { token: string; remaining: number; holdoff: number; refused?: string; external?: unknown; what?: unknown };
		try {
			try {
				r = await this.ubus.call('sewr', 'apply', client ? { timeout, client } : { timeout });
			} catch (e) {
				// INVALID_ARGUMENT applies nothing: rpcd's check of the
				// arguments, before the plugin runs, or the plugin's own
				if (!client || !status(e, UbusStatus.INVALID_ARGUMENT)) throw e;
				r = await this.ubus.call('sewr', 'apply', { timeout });
			}
		} catch (e) {
			if (status(e, UbusStatus.NO_DATA)) return { status: 'nothing' };
			if (status(e, UbusStatus.INVALID_ARGUMENT)) throw new ClientError('timeout_refused', 'The router didn\'t take the apply\'s timeout: nothing was applied');
			throw e;
		}
		const no = refusal(r);
		if (no === 'pending') return r.external ? { status: 'external', tool: typeof r.external === 'string' ? r.external : undefined } : { status: 'busy' };
		if (no === 'busy' && r.what === 'external') return { status: 'external' };
		if (no === 'busy') throw new ClientError('busy', 'The router is busy with other apply calls: nothing was applied; try again.');
		if (no || typeof r.token !== 'string') throw no ? new ClientError('refused', `The router refused the apply (${no})`, { refused: no }) : new ClientError('malformed', 'The router refused the apply');
		return { status: 'applied', token: r.token, remaining: r.remaining, holdoff: r.holdoff };
	}

	/** what's waiting for confirmation, if anything */
	async pending(): Promise<Pending> {
		const [r] = await this.ubus.batch([pendingCall()]);
		return pendingFrom(r);
	}

	/** keeps the applied changes, once the plugin's holdoff is over */
	confirm(token: string): Promise<SettleResult> {
		return this.#settle('confirm', token);
	}

	/** undoes the waiting apply now */
	rollback(token: string): Promise<SettleResult> {
		return this.#settle('rollback', token);
	}

	// a refusal: 'holdoff' (wait), 'busy' (the plugin's queue: try again in
	// a second), 'pending' (another apply waits), 'not_own' (another
	// session's apply: only it may undo)
	async #settle(method: 'confirm' | 'rollback', token: string): Promise<SettleResult> {
		let r: { confirmed?: boolean; wait?: number; ended?: ApplyEnd; refused?: string };
		try {
			r = await this.ubus.call('sewr', method, { token });
		} catch (e) {
			if (status(e, UbusStatus.NO_DATA)) return { status: 'none' };
			throw e;
		}
		const no = refusal(r);
		if (no === 'holdoff') return { status: 'wait', wait: typeof r.wait === 'number' ? r.wait : 1 };
		if (no === 'busy') return { status: 'wait', wait: 1 };
		if (no) return { status: 'other' };
		if (r.ended) return { status: 'ended', how: r.ended };
		return { status: 'confirmed' };
	}
}

/**
 * the call behind changes(), for a client that sends it with other calls
 * (sewr's startup does), and its reply read (stagedFrom)
 */
export const changesCall = () => call('uci', 'changes');
/** an outside tool's name (docs/external-tools.md, A): its file is /var/run/sewr/external/NAME.json */
export const TOOL_NAME = /^[a-z0-9][a-z0-9-]{0,31}$/;
/** the call behind pending(), to send with others; its reply: pendingFrom */
export const pendingCall = () => call('sewr', 'pending');
/** changesCall's reply read: the staged changes, by config */
export const stagedFrom = (r: Result<unknown>): UciChanges => (unwrap(r) as { changes?: UciChanges } | undefined)?.changes ?? {};
/**
 * A busy answer (the plugin's queue left the call unrun) says nothing of
 * what waits: it throws as a TIMEOUT would, an error that passes, so every
 * caller asks again rather than read it as nothing pending.
 */
export const pendingFrom = (r: Result<unknown>): Pending => {
	const p = unwrap(r);
	if (isBusy(p)) throw ubusError('status', UbusStatus.TIMEOUT, pendingCall(), { reason: 'queue' });
	return p as Pending;
};
/** Whether an error is pendingFrom's busy. */
export const pendingBusy = (e: unknown) => e instanceof UbusError && e.hasStatus(UbusStatus.TIMEOUT) && e.object === 'sewr' && e.method === 'pending';

/** How many changes are staged. */
export const countChanges = (c: UciChanges) => Object.values(c).reduce((n, l) => n + l.length, 0);

