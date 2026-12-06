// Extensions: what other packages add to sewr (docs/extensions.md). A
// package installs definitions, /usr/share/sewr/ext.d/NAME.json, which
// the sewr-ext plugin hands out as text (`list` and `get`, through startup.ts and
// its in-memory copy, ExtFiles); this module checks them (format 2) and
// says, for each contribution a definition makes to a slot (slots.ts),
// whether it's shown.
//
// A definition is refused as a whole for a fault (a parse error, another
// format, names outside their character sets, limits passed, anything
// known but invalid, used or not); a contribution is left out, the rest
// shown, for what the client doesn't know (ext-check.ts's unknown(): a
// slot, a widget, a key in it or in a shared entry it uses), for a key
// another definition earlier in the index or a built-in has, and for a
// guard the router couldn't answer. Guards (what must be installed for a
// contribution to show) are answered by sewr-ext guards, in the request
// that asks the session's access for the contributions' calls
// (views/ext-list.ts). Nothing in a definition is run, rendered as HTML
// or followed as a link.

import { type AccessCheck } from './client.ts';
import { checkAction, checkInput, checkSource, checkThen, filePath, inputChoices, type Shared, type Source, thenCycle, usesChecks } from './plugin-page.ts';
import { collecting, CONFIG, DefError, FILE_NAME, ID, isObj, keys, list, MODULE, name, noting, OBJECT, oneOf, own, type Prose, PROTO, SLOT } from './ext-check.ts';
import { FEATURES } from './catalogue.ts';
import { byteLength } from './reply.ts';
import { type BuiltIn, SLOTS, type Slot } from './slots.ts';
import { perLocale, t } from './i18n.ts';
import { locale, wording } from './locale.ts';

export const EXT_FILE_MAX = 64 * 1024;
const MAX = { contributions: 16, sources: 16, actions: 8, inputs: 4, guards: 8, files: 64 };
// (the definition schema's too: ui/tools/ext-schema.ts)
export { MAX as DEF_MAX };

// --- guards

export const GUARD_KINDS = ['netifdProto', 'ubus', 'file', 'uci', 'feature', 'module'] as const;
export type GuardKind = typeof GUARD_KINDS[number];

export interface Guard {
	kind: GuardKind;
	value: string;
}

// a guard as sewr-ext answers it: true (present), false (absent), null
// (the router's sewr doesn't know it, or can't check that value); none:
// no answer (the call failed, or the session may not make it)
export type GuardAnswers = Map<string, boolean | null>;
export const guardKey = (g: Guard) => `${g.kind}:${g.value}`;

// a guard file's path: what sewr-ext checks: a file path as a call's
// (plugin-page.ts's filePath), under the directories programs and their
// files live in, of letters, digits and _.+@%:,=~- only
export const GUARD_FILE = /^\/(usr|lib|bin|sbin|etc\/init\.d)\/[A-Za-z0-9_.+@%:,=~/-]+$/;

function checkGuard(v: unknown, at: string): Guard {
	if (!isObj(v) || Object.keys(v).length !== 1) throw new DefError(`${at}: not { kind: value }`);
	const [k, x] = Object.entries(v)[0];
	const kind = oneOf(k, at, GUARD_KINDS, 'guard', 'file');
	// a kind the client doesn't know may take any value
	if (!GUARD_KINDS.includes(k as GuardKind)) return { kind, value: '' };
	if (typeof x !== 'string') throw new DefError(`${at}.${k}: not a string`);
	if (kind === 'feature') return { kind, value: oneOf(x, `${at}.${k}`, FEATURES, 'feature', FEATURES[0]) };
	if (kind === 'file' && !GUARD_FILE.test(filePath(x, `${at}.${k}`))) throw new DefError(`${at}.${k}: not under /usr, /lib, /bin, /sbin or /etc/init.d, or not of plain characters`);
	return { kind, value: kind === 'file' ? x : name(x, `${at}.${k}`, { netifdProto: PROTO, ubus: OBJECT, uci: CONFIG, module: MODULE }[kind]) };
}

// --- definitions

// a definition's file as the plugin lists it (startup.ts has put in the
// text it didn't send again)
export interface ExtFile {
	name: string;
	key?: string;
	text?: string;
	error?: string;
}

// a contribution the slot checked, or a slot the client doesn't know
export interface Contribution<C = unknown> {
	file: string;      // the definition's file (NAME.json)
	slot: string;
	key?: string | string[]; // its key in the slot, or keys (read before checking: slots.ts)
	value?: C;         // as the slot checked it (none for a slot the client doesn't know)
	guards: Guard[];   // what its when names
	checks: AccessCheck[]; // what to ask rpcd for the calls it makes (those of the shared entries it uses)
	left?: string;     // why it isn't shown whatever the guards say: what it uses that the client doesn't know, a key another has
	newer?: true;      // left out for what the client doesn't know (a newer one may)
}

export interface Definition {
	file: string;
	key?: string;  // the file's, as listed (its text changes it)
	id: string;
	contributions: Contribution[];
	// a built-in's (checkDefinition's builtIn): its sources, checked, those
	// no page uses too (built-in-defs.ts joins one to another's lookups)
	sources?: Map<string, Source>;
	// its texts, each place once, with its key if it has one
	// (checkDefinition's noted: for sewr-ext-check's warnings)
	noted?: Prose[];
}

export interface Extensions {
	definitions: Definition[];                    // those not refused, in the index's order
	refused: { file: string; error: string }[];   // and why (the plugin's errors too)
	files?: string;                               // which files these are (filesKey): none if one has no key
}

// [name, value] of an object of shared entries, at most max
function entries(v: unknown, at: string, max: number): [string, unknown][] {
	if (v === undefined) return [];
	if (!isObj(v)) throw new DefError(t('sewr.core.check.not_an_object', '{at}: not an object', { at }));
	const e = Object.entries(v);
	if (e.length > max) throw new DefError(t('sewr.core.check.more_than_entries', '{at}: more than {max} entries', { at, max }));
	return e.map(([k, x]) => [name(k, at, ID), x]);
}

// What a definition's shared entries are, as checked: each with what it
// has that the client doesn't know.
interface Entries extends Shared {
	unknown: Map<string, string[]>; // 'sources.ID': what
	guards: Map<string, Guard>;
}

function sharedEntries(o: Record<string, unknown>, id: string, builtIn: boolean): Entries {
	const d: Entries = { inputs: new Map(), sources: new Map(), actions: new Map(), guards: new Map(), unknown: new Map(), ...(builtIn ? { builtIn: true as const } : {}) };
	const add = <T>(kind: string, map: Map<string, T>, id: string, r: { value: T; unknown: string[] }) => {
		map.set(id, r.value);
		if (r.unknown.length) d.unknown.set(`${kind}.${id}`, r.unknown);
	};
	for (const [id, x] of entries(o.guards, 'guards', MAX.guards)) add('guards', d.guards, id, collecting(() => checkGuard(x, `guards.${id}`)));
	for (const [id, x] of entries(o.inputs, 'inputs', MAX.inputs)) add('inputs', d.inputs, id, collecting(() => checkInput(x, `inputs.${id}`)));
	const sources = entries(o.sources, 'sources', MAX.sources);
	for (const [k, x] of sources) add('sources', d.sources, k, collecting(() => checkSource(x, `sources.${k}`, d.inputs, id, builtIn)));
	// after every source is known
	for (const [k, x] of sources) if (isObj(x)) d.sources.get(k)!.then = checkThen(x, `sources.${k}`, d.sources);
	thenCycle(d.sources);
	inputChoices(d, id);
	for (const [k, x] of entries(o.actions, 'actions', MAX.actions)) add('actions', d.actions, k, collecting(() => checkAction(x, `actions.${k}`, d.inputs, d.sources, id, builtIn)));
	return d;
}

const isKnownSlot = (s: string) => own(SLOTS, s);

// a contribution's keys in its slot, from its key as the slot reads it
const keyList = (key: string | string[] | undefined): string[] => (key === undefined ? [] : Array.isArray(key) ? key : [key]);

// A contribution: its slot's check, with what it uses of the shared
// entries; one in a slot the client doesn't know is only that.
function contribution(x: unknown, at: string, file: string, id: string, d: Entries): Contribution {
	if (!isObj(x)) throw new DefError(t('sewr.core.check.not_an_object', '{at}: not an object', { at }));
	const slotName = name(x.slot, `${at}.slot`, SLOT);
	const slot: Slot<unknown> | undefined = isKnownSlot(slotName) ? SLOTS[slotName] : undefined;
	if (slot?.whenRequired && !own(x, 'when')) throw new DefError(t('sewr.core.ext.when_is_missing', '{at}: “when” is missing', { at }));
	const when = own(x, 'when') ? list(x.when, `${at}.when`, MAX.guards, (g, a) => {
		const n = name(g, a, ID);
		if (!d.guards.has(n)) throw new DefError(t('sewr.core.ext.no_guard', '{at}: no guard “{guard}”', { at: a, guard: n }));
		return n;
	}) : [];
	if (slot?.whenRequired && !when.length) throw new DefError(t('sewr.core.ext.when_names_no_guard', '{at}: “when” names no guard', { at }));
	const c: Contribution = { file, slot: slotName, guards: when.map(n => d.guards.get(n)!), checks: [] };
	const key = slot?.key(file, x);
	if (key !== undefined) c.key = key;
	if (!slot) {
		c.left = `${at}.slot: unknown slot “${slotName}”`;
		c.newer = true;
		return c;
	}
	const r = collecting(() => slot.check(x, at, { file, id, shared: d }));
	c.value = r.value;
	const u = slot.uses(r.value);
	c.checks = slot.checks?.(r.value) ?? usesChecks(u, d);
	// what it has, and what the entries it uses (and its guards) have, that the client doesn't know
	const used = [
		...[...u.inputs].map(k => `inputs.${k}`), ...[...u.sources].map(k => `sources.${k}`), ...[...u.actions].map(k => `actions.${k}`),
		...when.map(k => `guards.${k}`),
	];
	const unknown = [...r.unknown, ...used.flatMap(k => d.unknown.get(k) ?? [])];
	if (unknown.length) {
		c.left = unknown[0];
		c.newer = true;
	}
	return c;
}

export type DefParse = { ok: true; def: Definition } | { ok: false; error: string };

// what a built-in definition's id begins with (built-in-defs.ts); no
// package's may begin sewr
export const BUILT_IN_PREFIX = 'sewr-';

// A definition file (its name, NAME.json, and its JSON, parsed), checked:
// refused as a whole, with why, or its contributions with whether each is
// left out. builtIn: one of sewr's own (built-in-defs.ts), which may make
// sewr's calls in BUILT_IN_CALLS (rule 6): the client's to say of its own,
// never a definition's; one from the router (checkExtensions) never is.
// noted: its texts come with it, each where it is, with its key if it
// has one. (A translation, step 10 (e), will word a text where text()
// checks it, which has its key: docs/i18n.md, Step 10 (d) as built.)
export function checkDefinition(file: string, json: unknown, how: { builtIn?: boolean; noted?: boolean } = {}): DefParse {
	if (!how.noted) return checkedDefinition(file, json, how);
	const r = noting(() => checkedDefinition(file, json, how));
	if (!r.value.ok) return r.value;
	// each place once; one checked twice, again from what its first check
	// made, has its key from that check
	const noted = new Map<string, Prose>();
	for (const p of r.prose) if (!noted.get(p.at)?.key) noted.set(p.at, p);
	r.value.def.noted = [...noted.values()];
	return r.value;
}

function checkedDefinition(file: string, json: unknown, how: { builtIn?: boolean }): DefParse {
	try {
		const m = /^(.*)\.json$/.exec(file);
		if (!m || !FILE_NAME.test(m[1])) throw new DefError(t('sewr.core.ext.not_a_valid_file_name', 'not a valid file name (lower-case letters, digits and -, then .json)'));
		// the definition's own keys are closed: one the client doesn't know is a new format
		const o = keys(json, 'definition', ['sewr', 'id', 'guards', 'inputs', 'sources', 'actions', 'contribute'], ['sewr', 'id', 'contribute']);
		if (o.sewr !== 2) throw new DefError('sewr: not a definition of format 2');
		const id = name(o.id, 'id', FILE_NAME);
		if (id !== m[1]) throw new DefError(`id: “${id}” isn't the file's name`);
		// sewr's own begin sewr-, a package's never sewr (its ID-sewr group
		// can't either: rule 6), so no package's page takes a built-in's id
		if (how.builtIn === true ? !id.startsWith(BUILT_IN_PREFIX) : id.startsWith('sewr')) throw new DefError(how.builtIn === true ? `id: a built-in's begins ${BUILT_IN_PREFIX}` : `id: “${id}” begins sewr, as only sewr's own do`);
		const d = sharedEntries(o, id, how.builtIn === true);
		const contributions = list(o.contribute, 'contribute', MAX.contributions, (x, at) => contribution(x, at, file, id, d), 1);
		// a page a button opens is one of the definition's own
		const paths = new Set(contributions.flatMap(c => (c.slot === 'menu' && c.value ? [(c.value as { path: string }).path] : [])));
		for (const [k, a] of d.actions) if (a.open !== undefined && !paths.has(a.open)) throw new DefError(`actions.${k}.open: no page ${a.open} in the definition`);
		const seen = new Set<string>();
		for (const [i, c] of contributions.entries()) for (const k of new Set(keyList(c.key))) {
			if (seen.has(`${c.slot}\n${k}`)) throw new DefError(`contribute[${i}]: a second ${c.slot} contribution of the same key`);
			seen.add(`${c.slot}\n${k}`);
		}
		return { ok: true, def: { file, id, contributions, ...(how.builtIn === true ? { sources: d.sources } : {}) } };
	} catch (e) {
		if (e instanceof DefError) return { ok: false, error: e.message };
		throw e;
	}
}

// The keys a definition's contributions hold, as both clients read them
// before checking: from a definition of format 2 whose JSON parses,
// refused or not, from each element of contribute that is an object whose
// slot and key members are strings in their character sets, with the
// file's name (never its id).
export function contributionKeys(file: string, json: unknown): { slot: string; key: string }[] {
	if (!isObj(json) || json.sewr !== 2 || !Array.isArray(json.contribute)) return [];
	return json.contribute.slice(0, MAX.contributions).flatMap(x => {
		if (!isObj(x) || typeof x.slot !== 'string' || !SLOT.test(x.slot) || !isKnownSlot(x.slot)) return [];
		const slot = x.slot;
		return keyList(SLOTS[slot].key(file, x)).map(key => ({ slot, key }));
	});
}

// Why sewr-ext refused a file, as its code says (api/ubus/sewr-ext.json):
// in words; a code this client doesn't know (or an older sewr's sentence)
// as it is
const FILE_ERRORS: Record<string, string> = perLocale((): Record<string, string> => ({
	not_file: t('sewr.core.ext.not_a_regular_file', 'not a regular file'),
	unsafe_link: t('sewr.core.ext.file_errors.unsafe_link', 'a link into a directory others may change'),
	not_root: t('sewr.core.ext.not_owned_by_root_or', 'not owned by root, or others may change it'),
	not_readable: t('sewr.core.ext.not_readable_by_everyone', 'not readable by everyone'),
	too_big: t('sewr.core.ext.larger_than_bytes', 'larger than {ext_file_max} bytes', { ext_file_max: EXT_FILE_MAX }),
	unreadable: t('sewr.core.ext.file_errors.unreadable', 'unreadable'),
	changing: t('sewr.core.ext.changing_while_it_was_read', 'changing while it was read'),
	too_many: t('sewr.core.ext.more_than_definitions_left_out', 'more than {files} definitions: left out', { files: MAX.files }),
	not_there: t('sewr.core.ext.not_there', 'not there'),
	unsafe_dir: t('sewr.core.ext.file_errors.unsafe_dir', 'ext.d is not a directory only root may change'),
}));
export const extFileError = (code: string) => (own(FILE_ERRORS, code) ? FILE_ERRORS[code] : code);

// which files a list holds, by what changes with their text, in the UI's
// language and its catalogue of the moment (a check words a definition in
// them); undefined when one has no
// key to tell
export function filesKey(all: ExtFile[]): string | undefined {
	const files = all.slice(0, MAX.files);
	return files.every(f => typeof f?.name === 'string' && (typeof f.key === 'string' || typeof f.error === 'string'))
		? `${locale()} ${wording.version} ${JSON.stringify(files.map(f => [f.name, f.key, f.error]))}` : undefined;
}

// The definitions as the plugin lists them, in its order, checked; of two
// contributions of one key in different definitions the first file's is
// kept (refused or not), and a built-in's key is always the built-in's.
export function checkExtensions(files: ExtFile[]): Extensions {
	const given = files.slice(0, MAX.files);
	const key = filesKey(given);
	const out: Extensions = { definitions: [], refused: [], ...(key ? { files: key } : {}) };
	const parsed: { file: string; json: unknown }[] = [];
	for (const f of given) {
		const file = typeof f?.name === 'string' ? f.name.slice(0, 64) : '?';
		if (typeof f?.error === 'string') out.refused.push({ file, error: extFileError(f.error.slice(0, 200)) });
		else if (typeof f?.text !== 'string') out.refused.push({ file, error: t('sewr.core.ext.no_text', 'no text') });
		else if (byteLength(f.text) > EXT_FILE_MAX) out.refused.push({ file, error: t('sewr.core.ext.longer_than_bytes', 'longer than {ext_file_max} bytes', { ext_file_max: EXT_FILE_MAX }) });
		else {
			try {
				parsed.push({ file, json: JSON.parse(f.text) });
			} catch (e) {
				out.refused.push({ file, error: t('sewr.core.ext.not_json', 'not JSON: {reason}', { reason: (e as Error).message.slice(0, 100) }) });
			}
		}
	}
	const keyOf = new Map(given.flatMap(f => (typeof f?.name === 'string' && typeof f.key === 'string' ? [[f.name.slice(0, 64), f.key.slice(0, 128)]] : [])));
	// who holds each key: a built-in, else the first file
	const held = new Map<string, string | null>();
	for (const [s, slot] of Object.entries(SLOTS)) for (const k of slot.builtIns ?? []) held.set(`${s}\n${k}`, null);
	for (const p of parsed) for (const k of contributionKeys(p.file, p.json)) if (!held.has(`${k.slot}\n${k.key}`)) held.set(`${k.slot}\n${k.key}`, p.file);
	const checked = parsed.map(p => ({ file: p.file, r: checkDefinition(p.file, p.json) }));
	const refused = new Set(checked.filter(x => !x.r.ok).map(x => x.file));
	// keys whose holder isn't shown itself: a later file's clash isn't with something kept
	const lost = new Set<string>();
	for (const { file, r } of checked) {
		if (!r.ok) {
			out.refused.push({ file, error: r.error });
			continue;
		}
		for (const c of r.def.contributions) {
			const keys = keyList(c.key);
			const holders = keys.map(k => held.get(`${c.slot}\n${k}`));
			const at = holders.findIndex(h => h !== undefined && h !== file);
			const by = holders[at];
			if (!c.left && holders.includes(null)) c.left = t('sewr.core.ext.sewr_has_this_contribution_built', 'sewr has this {slot} contribution built in', { slot: c.slot });
			else if (!c.left && by) {
				c.left = refused.has(by) ? t('sewr.core.ext.which_comes_first_holds_the', '{by}, which comes first, holds the same {slot} key though it was refused', { by, slot: c.slot })
					: lost.has(`${c.slot}\n${keys[at]}`) ? t('sewr.core.ext.comes_first_with_the_same', '{by} comes first with the same {slot} key, though it isn\'t shown either', { by, slot: c.slot })
					: t('sewr.core.ext.makes_the_same_contribution_and', '{by} makes the same {slot} contribution and comes first: it\'s kept', { by, slot: c.slot });
			}
			// only what it held itself: another's key stays that one's
			if (c.left) keys.forEach((k, i) => holders[i] === file && lost.add(`${c.slot}\n${k}`));
		}
		const key = keyOf.get(file);
		out.definitions.push(key ? { ...r.def, key } : r.def);
	}
	// in the index's order (refused files among them)
	const order = new Map(given.map((f, i) => [typeof f?.name === 'string' ? f.name.slice(0, 64) : '?', i]));
	out.refused.sort((a, b) => (order.get(a.file) ?? 0) - (order.get(b.file) ?? 0));
	return out;
}

// --- shown or not

export type ContributionState = { shown: true } | { absent: true } | { left: string; newer?: true };

// Whether a package's contribution shows, with the router's answers to
// its guards: all present; a definite absent hides it (its backend isn't
// there: nothing to say); one not answered leaves it out, said.
export function contributionState(c: Contribution, answers: GuardAnswers): ContributionState {
	if (c.left) return { left: c.left, ...(c.newer ? { newer: true as const } : {}) };
	const got = c.guards.map(g => answers.get(guardKey(g)));
	if (got.includes(false)) return { absent: true };
	const i = got.findIndex(a => a !== true);
	if (i < 0) return { shown: true };
	const g = `${c.guards[i].kind} ${c.guards[i].value}`;
	if (got[i] === null && c.guards[i].kind === 'module') return { left: t('sewr.core.ext.the_router_can_t_tell', 'the router can\'t tell whether the kernel has module {module} (or its sewr is too old to know this guard)', { module: c.guards[i].value }) };
	return { left: got[i] === null ? t('sewr.core.ext.the_router_s_sewr_doesn', 'the router\'s sewr doesn\'t know the guard “{guard}”: a newer sewr on the router may', { guard: g }) : t('sewr.core.ext.its_guard_couldn_t_be', 'its guard “{guard}” couldn\'t be checked', { guard: g }) };
}

// the distinct guards of contributions that may show
export const askedGuards = (ext: Extensions): Guard[] =>
	[...new Map(ext.definitions.flatMap(d => d.contributions).filter(c => !c.left).flatMap(c => c.guards).map(g => [guardKey(g), g])).values()];

// A slot's parts as a screen shows them: its built-ins (as the screen
// gives them), unless a guard of theirs is definitely absent (shown on
// unknown: they're in the default packages), then the packages' that
// show, in the index's order and each file's (key: the file's), sorted by
// the slot's order (built-ins first between equals); and the packages'
// left out, with why (absent ones aren't said).
export function slotContributions<C>(slot: string, ext: Extensions | undefined, answers: GuardAnswers, builtIns: BuiltIn<C>[] = []): {
	shown: { value: C; file?: string; key?: string }[];
	left: { file: string; why: string; newer?: true; value?: C }[];
} {
	const s = SLOTS[slot] as Slot<C> | undefined;
	// the screen's built-ins are the slot's (whose keys no package can take)
	if (builtIns.map(b => b.key).join('\n') !== (s?.builtIns ?? []).join('\n')) throw new Error(`${slot}: built-ins other than the slot's`);
	const shown: { value: C; file?: string; key?: string }[] = builtIns.filter(b => !(b.guards ?? []).some(g => answers.get(guardKey(g)) === false))
		.map(b => ({ value: b.value }));
	const left: { file: string; why: string; newer?: true; value?: C }[] = [];
	for (const d of ext?.definitions ?? []) for (const c of d.contributions) {
		if (c.slot !== slot) continue;
		const st = contributionState(c, answers);
		if ('shown' in st) shown.push({ value: c.value as C, file: d.file, ...(d.key ? { key: d.key } : {}) });
		else if ('left' in st) left.push({ file: d.file, why: st.left, ...(st.newer ? { newer: true as const } : {}), ...(c.value !== undefined ? { value: c.value as C } : {}) });
	}
	if (s?.compare) {
		const at = new Map(shown.map((x, i) => [x, i]));
		shown.sort((a, b) => s.compare!(a.value, b.value) || at.get(a)! - at.get(b)!);
	}
	return { shown, left };
}
