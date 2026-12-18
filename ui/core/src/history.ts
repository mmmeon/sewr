// The router's history of applies (the sewr plugin's `history`, granted
// by the private-sewr-secret-history ACL group; api/ubus/procedures.md,
// History) and undoing one: its reverse staged as ordinary changes, so
// the bar applies it as any other (the checks before applying, rollback).
//
// An undo is all or nothing, and refused, saying why, unless every change
// can be put back exactly: never a guess. Refused whatever the router has
// now (undoBlocked: no Undo is offered): a section the apply removed,
// retyped or moved (an undo doesn't put sections back or in order); one
// whose name the record doesn't know (its config changed while the apply
// waited); an option that was empty. Refused by what the router has now:
// a config with changes staged; a config whose places its names don't
// account for; and a section that isn't as the apply left it: by the same
// name and type, the options the apply set (an anonymous section, and one
// it added: all its options, with no other section of its type like it).
// An anonymous section's name is its place and type (libuci's cfgNNHHHH),
// so one added or removed before it since renames it: it's then not
// found, and refused too.
//
// After staging, what's staged is read back and must be what the apply
// found. If it isn't, or a call fails part way, what the undo staged is
// taken back, config by config, only where the config holds nothing but
// the undo's own changes, each at most once (another tab's edit would go
// with it otherwise);
// a config left (another's changes there, or the revert failed: the link
// dropped) is marked risky and said, never claimed clean.
//
// Option names come from the router: any, __proto__ included, is an own
// property (built with Object.fromEntries, read with own()).

import { isSessionGone, type Json, type Ubus, Uci, type UciChange, type UciChanges, type UciSection, type UciValue } from './client.ts';
import type { StagedSnapshots } from './snapshot.ts';
import { isSecretOption, valueText } from './change-text.ts';
import { isList } from './format-value.ts';
import { errorText } from './errors.ts';
import { t } from './i18n.ts';
import { protect } from './locale.ts';

/** an option's value in a record: a string, a list's strings, null for none */
export type HistoryValue = string | string[] | null;

/** what an apply changed in one section, or 'order' for a config whose sections it moved */
export interface HistoryChange {
	config: string;
	op: string; // 'added' | 'changed' | 'removed' | 'retyped' | 'order' (another: one this version doesn't know)
	section?: string | null; // its name once confirmed; null: not known for certain
	type?: string;
	wasType?: string;
	anonymous?: boolean;
	options: Record<string, [HistoryValue, HistoryValue]>; // [old, new]
	after?: Record<string, string | string[]>; // an anonymous section changed: every option it had then
}

export type HistoryRecord =
	| { id: string; time: number; login?: string; client?: string; changes: HistoryChange[]; tooBig?: string[] }
	| { id: string; unreadable: true };

export interface History {
	records: HistoryRecord[]; // newest first
	keep?: { records: number; bytes: number };
}

const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
// a value as recorded; undefined: not one
const valueOf = (v: unknown): HistoryValue | undefined => (v === null || typeof v === 'string' || isList(v) ? v : undefined);
// an own property's value (an option named like one of Object's, __proto__ included, as any)
const own = <T,>(o: Record<string, T>, k: string): T | undefined => (Object.hasOwn(o, k) ? o[k] : undefined);

function changeOf(c: Json): HistoryChange | undefined {
	const config = str(c?.config), op = str(c?.op);
	if (!config || !op) return undefined;
	const unknown = { config, op: 'unknown', options: {} };
	const options: [string, [HistoryValue, HistoryValue]][] = [];
	for (const [k, v] of Object.entries<Json>(c.options ?? {})) {
		const old = valueOf(Array.isArray(v) ? v[0] : undefined), now = valueOf(Array.isArray(v) ? v[1] : undefined);
		// a value that isn't one: the change can't be known, so neither undone
		if (old === undefined || now === undefined) return unknown;
		options.push([k, [old, now]]);
	}
	let after: Record<string, string | string[]> | undefined;
	if (c.after && typeof c.after === 'object') {
		const all = Object.entries<unknown>(c.after);
		if (!all.every(([, v]) => typeof v === 'string' || isList(v))) return unknown;
		after = Object.fromEntries(all) as Record<string, string | string[]>;
	}
	return {
		config, op, options: Object.fromEntries(options),
		...(c.section === null || typeof c.section === 'string' ? { section: c.section } : {}),
		...(str(c.type) ? { type: c.type } : {}),
		...(str(c.was_type) ? { wasType: c.was_type } : {}),
		...(typeof c.anonymous === 'boolean' ? { anonymous: c.anonymous } : {}),
		...(after ? { after } : {}),
	};
}

/** sewr history's reply, as the page uses it */
export function parseHistory(r: Json): History {
	const records: HistoryRecord[] = [];
	for (const x of Array.isArray(r?.records) ? r.records : []) {
		const id = str(x?.id);
		if (!id) continue;
		if (x.error !== undefined || typeof x.time !== 'number' || !Array.isArray(x.changes)) {
			records.push({ id, unreadable: true });
			continue;
		}
		const changes = (x.changes as Json[]).map(changeOf).map((c, i) => c ?? { config: str(x.changes[i]?.config) ?? '?', op: 'unknown', options: {} });
		records.push({
			id, time: x.time, changes,
			...(str(x.login) ? { login: x.login } : {}),
			...(str(x.client) ? { client: x.client } : {}),
			...(x.too_big ? { tooBig: Array.isArray(x.configs) ? x.configs.filter((c: unknown) => typeof c === 'string') : [] } : {}),
		});
	}
	const keep = r?.keep && typeof r.keep.records === 'number' && typeof r.keep.bytes === 'number' ? { records: r.keep.records, bytes: r.keep.bytes } : undefined;
	return { records, ...(keep ? { keep } : {}) };
}

/** the history; throws what the call throws (the session gone, no access) */
export async function loadHistory(ubus: Ubus): Promise<History> {
	return parseHistory(await ubus.call<Json>('sewr', 'history'));
}

// --- the text of a change (a secret's values as ••••)

/**
 * whether an option's values are never shown: change-text's rule by
 * default; every option (MASK_ALL) when a package's secret fields can't be
 * known (the extensions' list unknown)
 */
export type SecretRule = (config: string, option: string) => boolean;
export const MASK_ALL: SecretRule = () => true;

const SECRET = '••••';
function shownValue(config: string, option: string, v: HistoryValue, secret: SecretRule = isSecretOption): string {
	if (v === null) return t('sewr.core.history.no_value', 'none');
	if (secret(config, option)) return SECRET;
	return Array.isArray(v) ? `[${v.map(valueText).join(', ')}]` : valueText(v);
}

// where a change is: config.section, or its type where the name isn't known
const placeOf = (c: HistoryChange) => (c.section ? `${c.config}.${c.section}` : (c.type ? t('sewr.core.history.a_typed_section_unnamed', '{config} (a {type} section whose name isn\'t known)', { config: c.config, type: c.type }) : t('sewr.core.history.a_section_whose_name_isn', '{config} (a section whose name isn\'t known)', { config: c.config })));

/** one change as lines of text: the section's, then each option's old and new value */
export function historyChangeLines(c: HistoryChange, secret: SecretRule = isSecretOption): string[] {
	const at = placeOf(c);
	const options = Object.entries(c.options);
	const shown = (o: string, v: HistoryValue) => shownValue(c.config, o, v, secret);
	switch (c.op) {
		case 'order': return [t('sewr.core.history.sections_moved', '{config}: sections moved', { config: c.config })];
		case 'added': return [t('sewr.core.history.new_section', '{typed, select, yes {{at}: new {type} section} other {{at}: new section}}', { at, typed: c.type ? 'yes' : 'no', type: c.type ?? '' }), ...options.map(([o, [, v]]) => `  ${o} = ${shown(o, v)}`)];
		case 'removed': return [t('sewr.core.history.section_removed', '{at}: {type} section removed', { at, type: c.type ?? '' }).replace(':  ', ': '), ...options.map(([o, [v]]) => `  ${t('sewr.core.history.was', '{option} was {value}', { option: o, value: shown(o, v) })}`)];
		case 'changed':
		case 'retyped': return [
			...(c.op === 'retyped' ? [t('sewr.core.history.type_changed', '{at}: type {was} → {now}', { at, was: c.wasType ?? '?', now: c.type ?? '?' })] : []),
			...options.map(([o, [old, now]]) => `${at}.${o}: ${shown(o, old)} → ${shown(o, now)}`),
		];
		default: return [t('sewr.core.history.a_change_this_version_of', '{config}: a change this version of sewr can\'t show', { config: c.config })];
	}
}

// --- undo

/** one step of an undo: a section deleted, or options set (unset: removed) */
export type UndoStep =
	| { config: string; section: string; remove: true }
	| { config: string; section: string; set: Record<string, UciValue>; unset: string[] };

/** an undo: its steps, or why it can't be done (conflicts: refused, nothing staged) */
export interface UndoPlan {
	steps: UndoStep[];
	conflicts: string[];
	configs: string[];
}

/** a config as committed, as sewr committed gives it (an error or undefined: it couldn't be read) */
export type CommittedConfig = Record<string, UciSection> | { error: string } | undefined;

const optionsOf = (s: UciSection) => Object.fromEntries(Object.entries(s).filter(([k]) => !k.startsWith('.'))) as Record<string, UciValue>;
const sameValue = (a: HistoryValue | UciValue | undefined, b: HistoryValue | UciValue | undefined) =>
	(a ?? null) === (b ?? null) || (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => x === b[i]));
function sameOptions(a: Record<string, UciValue | HistoryValue>, b: Record<string, UciValue | HistoryValue>): boolean {
	const ka = Object.keys(a).filter(k => a[k] !== null), kb = Object.keys(b).filter(k => b[k] !== null);
	return ka.length === kb.length && ka.every(k => sameValue(own(a, k), own(b, k)));
}
const isError = (c: CommittedConfig): c is { error: string } | undefined => !c || typeof (c as { error?: unknown }).error === 'string';

// every option a section had once the apply was confirmed, where the
// record has them all: one it added (each new value), an anonymous one it
// changed (after); a named one it changed: only those it set (null)
function optionsAfter(c: HistoryChange): Record<string, HistoryValue> | null {
	if (c.op === 'added') return Object.fromEntries(Object.entries(c.options).map(([o, [, v]]) => [o, v]));
	return c.after ?? null;
}

// the options as the apply found them: after, with the changed ones back
function optionsBefore(c: HistoryChange): Record<string, HistoryValue> | null {
	const after = optionsAfter(c);
	if (!after) return null;
	return Object.fromEntries([...Object.entries(after).filter(([o]) => !Object.hasOwn(c.options, o)), ...Object.entries(c.options).map(([o, [old]]): [string, HistoryValue] => [o, old])]);
}


const TOO_BIG = () => protect('state', t('sewr.core.history.too_big', 'Its changes were too many to keep, only which configs it changed.'));

/**
 * Why a record can't be undone whatever the router has now (none: it may
 * be, depending on what the router has): the page offers no Undo then.
 */
export function undoBlocked(record: HistoryRecord): string[] {
	if ('unreadable' in record) return [t('sewr.core.history.its_record_couldn_t_be', 'Its record couldn\'t be read.')];
	if (record.tooBig) return [TOO_BIG()];
	if (!record.changes.length) return [t('sewr.core.history.it_has_no_changes_to', 'It has no changes to undo.')];
	const out: string[] = [];
	for (const c of record.changes) {
		const at = placeOf(c);
		if (c.op === 'order') out.push(t('sewr.core.history.the_apply_moved_sections_which', '{config}: the apply moved sections, which an undo doesn\'t put back.', { config: c.config }));
		else if (c.op === 'removed') out.push(t('sewr.core.history.removed_section_no_undo', '{typed, select, yes {{at}: the apply removed this {type} section, which an undo doesn\'t put back.} other {{at}: the apply removed this section, which an undo doesn\'t put back.}}', { at, typed: c.type ? 'yes' : 'no', type: c.type ?? '' }));
		else if (c.op === 'retyped') out.push(t('sewr.core.history.the_apply_changed_its_type', '{at}: the apply changed its type, which an undo doesn\'t put back.', { at }));
		else if (c.op !== 'added' && c.op !== 'changed') out.push(t('sewr.core.history.a_change_this_version', '{config}: a change this version of sewr doesn\'t know, so it can\'t undo it.', { config: c.config }));
		else if (!c.section || !c.type) out.push(t('sewr.core.history.the_config_changed_while_the', '{at}: the config changed while the apply waited, so the section can\'t be found for certain.', { at }));
		else if (c.anonymous && c.op === 'changed' && !c.after) out.push(t('sewr.core.history.the_record_lacks_its_options', '{at}: the record lacks its options, so it can\'t be found for certain.', { at }));
		else if (c.op === 'changed')
			// rpcd's set of '' (or of an empty list) removes the option
			for (const [o, [old]] of Object.entries(c.options))
				if (old === '' || (Array.isArray(old) && !old.length)) out.push(t('sewr.core.history.was_empty', '{option} was empty before, which can\'t be set back.', { option: `${at}.${o}` }));
	}
	return out;
}

/**
 * The undo of a record, against the configs as committed now (by
 * config) and what the session has staged: its steps, or the conflicts
 * that refuse it.
 */
export function planUndo(record: HistoryRecord, committed: Record<string, CommittedConfig>, staged: UciChanges, secret: SecretRule = isSecretOption): UndoPlan {
	const blocked = undoBlocked(record);
	if (blocked.length) return { steps: [], conflicts: blocked, configs: 'unreadable' in record ? [] : [...new Set(record.changes.map(c => c.config))] };
	if ('unreadable' in record) return { steps: [], conflicts: [], configs: [] }; // (undoBlocked says so)
	const configs = [...new Set(record.changes.map(c => c.config))];
	const conflicts: string[] = [];
	const steps: UndoStep[] = [];
	const unreadable = new Set<string>();
	for (const config of configs) {
		if (staged[config]?.length) conflicts.push(t('sewr.core.common.config_has_staged', '{config} has changes staged: apply or revert them first.', { config }));
		const cur = own(committed, config);
		if (isError(cur)) {
			conflicts.push((cur?.error ? t('sewr.core.history.couldn_t_be_read_error', '{config} couldn\'t be read ({error}).', { config, error: cur.error }) : t('sewr.core.history.couldn_t_be_read', '{config} couldn\'t be read (or isn\'t there).', { config })));
			unreadable.add(config);
			continue;
		}
		// each place once, by its name: else a section can't be found for certain
		const places = Object.values(cur).map(s => s['.index']).sort((a, b) => (a ?? 0) - (b ?? 0));
		if (places.some((p, i) => p !== i)) {
			conflicts.push(t('sewr.core.history.s_section_names_don_t', '{config}\'s section names don\'t account for each of its places, so its sections can\'t be found for certain.', { config }));
			unreadable.add(config);
		}
	}
	for (const c of record.changes) {
		const at = placeOf(c);
		if (unreadable.has(c.config)) continue;
		const cur = own(committed, c.config) as Record<string, UciSection>;
		const s = own(cur, c.section!);
		if (!s) {
			conflicts.push(t('sewr.core.history.isn_t_there_any_more', '{at} isn\'t there any more{anonymous, select, yes { (or a section before it was added or removed since, which renames it)} other {}}.', { at, anonymous: c.anonymous ? 'yes' : 'no' }));
			continue;
		}
		if (s['.type'] !== c.type || !!s['.anonymous'] !== !!c.anonymous) {
			conflicts.push(t('sewr.core.history.is_a_section_now_not', '{at} is {now, select, anonymous {an anonymous {type} section} other {a {type} section}} now, not the apply\'s {was, select, anonymous {anonymous {was_type} section} other {{was_type} section}}.', {
				at, now: s['.anonymous'] ? 'anonymous' : 'named', type: s['.type'], was: c.anonymous ? 'anonymous' : 'named', was_type: c.type,
			}));
			continue;
		}
		const now = optionsOf(s);
		const whole = c.anonymous || c.op === 'added' ? optionsAfter(c) : null;
		if ((c.anonymous || c.op === 'added') && !whole) {
			conflicts.push(t('sewr.core.history.the_record_lacks_its_options_conflict', '{at}: the record lacks its options, so it can\'t be found for certain.', { at }));
			continue;
		}
		const differ = whole
			? [...new Set([...Object.keys(whole), ...Object.keys(now)])].filter(o => !sameValue(own(whole, o), own(now, o)))
			: Object.entries(c.options).filter(([o, [, v]]) => !sameValue(v, own(now, o))).map(([o]) => o);
		if (differ.length) {
			for (const o of differ) {
				const set = whole ? own(whole, o) : own(c.options, o)![1];
				conflicts.push(secret(c.config, o)
					? t('sewr.core.history.option_changed', '{option} has changed since the apply.', { option: `${at}.${o}` })
					: t('sewr.core.history.option_now_not', '{option} is {now} now, not {was} as the apply left it.', { option: `${at}.${o}`, now: shownValue(c.config, o, own(now, o) ?? null), was: shownValue(c.config, o, set ?? null) }));
			}
			continue;
		}
		if (whole && c.anonymous && Object.values(cur).some(x => x['.name'] !== c.section && x['.type'] === c.type && sameOptions(optionsOf(x), whole))) {
			conflicts.push(t('sewr.core.history.another_section_has_the_same', '{at}: another {type} section has the same options, so which one the apply left can\'t be told.', { at, type: c.type }));
			continue;
		}
		if (c.op === 'added') {
			steps.push({ config: c.config, section: c.section!, remove: true });
			continue;
		}
		const entries = Object.entries(c.options);
		steps.push({
			config: c.config, section: c.section!,
			set: Object.fromEntries(entries.filter(([, [old]]) => old !== null).map(([o, [old]]) => [o, old as UciValue])),
			unset: entries.filter(([, [old]]) => old === null).map(([o]) => o),
		});
	}
	return conflicts.length ? { steps: [], conflicts, configs } : { steps, conflicts, configs };
}

/**
 * What's staged in a config after an undo, against what the apply found:
 * each problem (none: exactly that)
 */
export function undoStagedProblems(record: HistoryRecord, config: string, view: Record<string, UciSection>, secret: SecretRule = isSecretOption): string[] {
	if ('unreadable' in record) return [];
	const out: string[] = [];
	for (const c of record.changes) {
		if (c.config !== config || !c.section) continue;
		const s = own(view, c.section);
		if (c.op === 'added') {
			if (s) out.push(t('sewr.core.history.is_still_there', '{section} is still there', { section: placeOf(c) }));
			continue;
		}
		if (!s) {
			out.push(t('sewr.core.history.is_gone', '{section} is gone', { section: placeOf(c) }));
			continue;
		}
		const now = optionsOf(s);
		const before = c.anonymous ? optionsBefore(c) : null;
		const wrong = before
			? [...new Set([...Object.keys(before), ...Object.keys(now)])].filter(o => !sameValue(own(before, o), own(now, o)))
			: Object.entries(c.options).filter(([o, [old]]) => !sameValue(old, own(now, o))).map(([o]) => o);
		for (const o of wrong) out.push(secret(config, o) ? t('sewr.core.history.not_what_it_was', '{option} isn\'t what it was', { option: `${placeOf(c)}.${o}` }) : t('sewr.core.history.option_is', '{option} is {value}', { option: `${placeOf(c)}.${o}`, value: shownValue(config, o, own(now, o) ?? null) }));
	}
	return out;
}

/**
 * what came of an undo: staged (configs); refused (why: nothing staged);
 * staged wrong (problems) or a call failed part way (failed: its message),
 * then taken back but for left: configs that may still hold part of it
 */
export type UndoOutcome =
	| { staged: string[] }
	| { conflicts: string[] }
	| { reverted: string[]; left: string[] }
	| { failed: string; left: string[] };

/**
 * Stages the undo of a record (Changes.staging and refresh are the
 * caller's): reads what's committed and staged now, plans, stages each
 * config's steps (around its snapshot, as a Save), then reads what's
 * staged back. Staged wrong, or a call failing part way: what it staged is
 * taken back where that's certain (takeBack). Throws when the session is
 * gone (what it staged went with it), or a read before staging fails.
 */
export async function stageUndo(ubus: Ubus, record: HistoryRecord, snapshots?: StagedSnapshots, secret: SecretRule = isSecretOption): Promise<UndoOutcome> {
	const uci = new Uci(ubus);
	const configs = 'unreadable' in record ? [] : [...new Set(record.changes.map(c => c.config))];
	const [staged, committed] = await Promise.all([
		uci.changes(),
		configs.length ? ubus.call<{ configs?: Record<string, CommittedConfig> }>('sewr', 'committed', { configs }) : Promise.resolve({ configs: {} }),
	]);
	const plan = planUndo(record, committed?.configs ?? {}, staged, secret);
	if (plan.conflicts.length) return { conflicts: plan.conflicts };
	const touched: string[] = [];
	const problems: string[] = [];
	try {
		for (const config of plan.configs) {
			const steps = plan.steps.filter(s => s.config === config);
			if (!steps.length) continue;
			touched.push(config);
			const stage = async () => {
				for (const s of steps) {
					if ('remove' in s) await uci.delete(config, s.section);
					else await uci.set(config, s.section, Object.fromEntries([...Object.entries(s.set), ...s.unset.map((o): [string, string] => [o, ''])]));
				}
			};
			await (snapshots ? snapshots.around(uci, config, stage) : stage());
		}
		for (const config of touched) {
			const view = await uci.sections(config);
			problems.push(...undoStagedProblems(record, config, Object.fromEntries(view.map(s => [s['.name'], s])), secret));
		}
	} catch (e) {
		if (isSessionGone(e)) throw e;
		return { failed: errorText(e), left: await takeBack(uci, plan, touched, snapshots) };
	}
	if (problems.length) return { reverted: problems, left: await takeBack(uci, plan, touched, snapshots) };
	return { staged: touched };
}

// Whether what's staged in config is the plan's own steps and nothing
// else, as rpcd lists them: a value set once; a list as at most one remove
// of the option, then a list-add per item, in the list's order; an unset as
// at most one remove; a section's removal once. Each expected change is
// taken at most once (part of them: a staging cut short), so another tab's
// removal of the option, its own list-add or another value is never ours.
function onlyOwnChanges(plan: UndoPlan, config: string, changes: UciChange[]): boolean {
	const key = (...p: unknown[]) => JSON.stringify(p);
	const once = new Set<string>(); // each matches one change at most
	const lists = new Map<string, string[]>(); // section/option: the items still to add, in order
	for (const s of plan.steps.filter(x => x.config === config)) {
		if ('remove' in s) {
			once.add(key('remove', s.section));
			continue;
		}
		for (const [o, v] of Object.entries(s.set)) {
			if (Array.isArray(v)) {
				once.add(key('remove', s.section, o));
				lists.set(key(s.section, o), [...v]);
			} else once.add(key('set', s.section, o, v));
		}
		for (const o of s.unset) once.add(key('remove', s.section, o));
	}
	for (const [op, section, option, value] of changes) {
		if (op === 'list-add') {
			const left = lists.get(key(section, option));
			if (!left?.length || left[0] !== value) return false;
			left.shift();
			continue;
		}
		const k = op === 'set' ? (value === undefined ? undefined : key('set', section, option, value)) : op === 'remove' ? (option === undefined ? key('remove', section) : key('remove', section, option)) : undefined;
		if (!k || !once.delete(k)) return false;
	}
	return true;
}

// What the undo staged taken back, config by config: reverted (its
// snapshot forgotten) only where the config holds nothing but the undo's
// own steps, as read now; the configs left (something else staged there,
// another tab's; or the read or the revert failed) are marked risky and
// returned: they may hold part of the undo.
async function takeBack(uci: Uci, plan: UndoPlan, configs: string[], snapshots?: StagedSnapshots): Promise<string[]> {
	let now: UciChanges | undefined;
	try {
		now = await uci.changes();
	} catch {
		// not known: none is taken back
	}
	const left: string[] = [];
	for (const config of configs) {
		let reverted = false;
		if (now && onlyOwnChanges(plan, config, own(now, config) ?? [])) {
			try {
				await uci.revert(config);
				reverted = true;
			} catch {
				// left, below
			}
		}
		if (reverted) snapshots?.forget(config);
		else {
			left.push(config);
			snapshots?.markRisky(config);
		}
	}
	return left;
}
