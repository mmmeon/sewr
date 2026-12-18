// The extensions the router lists, checked, with their guards' answers and
// what the session may call of each, in one request (the third at
// sign-in: docs/extensions.md, Files and delivery): both shells load it
// when the router lists any (a module of its own: a page's data and
// blocks, views/plugin-page.ts, load only with the page). The `menu`
// slot's pages come out of it; the slots on other screens take the
// checked definitions and the guards' answers from it.

import { type AccessCheck, accessKey, aclQuery, allowed, askOpen, call, type Json, type Ubus } from '../client.ts';
import { extGuardsNeeds } from '../access.ts';
import { markSecret } from '../change-text.ts';
import { askedGuards, checkExtensions, type ExtFile, type Extensions, filesKey, type Guard, type GuardAnswers, guardKey, slotContributions } from '../ext.ts';
import { formChecks, markPageSecrets, pageAccess, pageShown, type PluginPage, pluginPageChecks } from '../plugin-page.ts';
import { own, shownLine, shownText } from '../format-value.ts';
import { type ExtFiles, extListCall, extRefusedText } from '../startup.ts';
import { type BuiltIn, SLOTS } from '../slots.ts';
import { guardAnswers, GUARDS_PER_CALL, guardsCall, type SlotList, STATUS_SLOT } from './ext-recheck.ts';
import { t } from '../i18n.ts';
import { locale, protect, wording } from '../locale.ts';

// a definition refused (no path), or a contribution left out (a page's:
// its path), with why
export interface ExtNote {
	file: string;
	path?: string;
	text: string;
}

export interface ExtList {
	ext: Extensions;              // the definitions, checked (for the slots on other screens)
	guards: GuardAnswers;         // the router's answers to their guards
	pages: PluginPage[];          // the menu's pages that show
	visible: Set<string>;         // paths the session may use something of
	notes: ExtNote[];             // refused definitions and what's left out, with why
	access: Map<string, boolean>; // rpcd's answers for the pages' calls
	version?: string;             // sewr's, as the router says it (X.Y.Z-rN, dev)
	key: string;                  // the list and the answers as text: the same again keeps the pages
	// which options are secret isn't known of every definition: one refused
	// (by the client or the router), a file the router skipped, ext.d
	// refused, or a contribution this client couldn't read (an unknown slot)
	secretsUnknown?: true;
}

export interface ExtOptions {
	reserved: string[];  // titles the built-in pages have, which a package's page can't take
	newer: string;       // what's said of what the client doesn't know ("a newer sewr-web may know it")
	files?: ExtFiles;    // the texts kept for the run (startup.ts), which the list leaves out
}

// Files past what a list reply carries (`more`: docs/extensions.md, `get`):
// got here, a call to a request and one after the other, so a router sends
// at most one file at a time however many there are, and each loaded with
// the checker, not the first load. A file is read whole on the router, so
// a reply is all of it, as of its key. A key other than the list's says the
// list is out of date (an install changes every key): it's listed again,
// what's kept staying by its key, so the texts shown are all of one moment;
// after EXT_TRIES lists a file that still moves is refused by itself. A file
// the router says something of (gone, turned bad) is listed again too, once
// the rest have been asked: said again of the same key, that's the file's
// own, and it's refused by itself with those words. A login that may not get
// one has it refused by itself (uhttpd answers it as a session gone, and
// `get` isn't among the sign-in's checks: so the session is asked). Any other
// failure rejects (ExtLoadFailed), as a list that fails: what's shown stands,
// and no list shows with a file missing, which would hand its keys in the
// slots to a later file; what came stays kept for the next try.
const EXT_TRIES = 3;
const moreFiles = (reply: Json): { name: string; key: string }[] => (Array.isArray(reply?.files) ? reply.files : [])
	.filter((f: Json) => f?.more === true && typeof f.name === 'string' && typeof f.key === 'string');

// a load that couldn't be finished: for the shell to say and try again (startup.ts's isExtLoadFailure)
class ExtLoadFailed extends Error {
	extLoad = true as const;
}

// whether this session may call get; throws when it's gone
async function mayGet(ubus: Ubus): Promise<boolean> {
	const [r] = await ubus.batch<Json>([call('session', 'access', { scope: 'ubus', object: 'sewr-ext', function: 'get' })]);
	if (!r.ok) throw r.error;
	return r.data?.access === true;
}

async function getFiles(ubus: Ubus, first: Json, files: ExtFiles): Promise<{ reply: Json; errors: Map<string, string> }> {
	const errors = new Map<string, string>();
	const said = new Map<string, { key: string; error: string }>(); // what the router said of a file, by its list's key
	let reply = first;
	for (let tries = 1; ; tries++) {
		let again = false;
		for (const f of moreFiles(reply)) {
			if (files.get(f.name)?.key === f.key || errors.has(f.name)) continue;
			const [r] = await ubus.batch<Json>([call('sewr-ext', 'get', { name: f.name })]);
			if (!r.ok) {
				if (r.error.accessDenied && !await mayGet(ubus)) {
					errors.set(f.name, t('sewr.core.views.ext-list.this_login_may_not_get', 'this login may not get it (sewr-ext get)'));
					continue;
				}
				throw new ExtLoadFailed(`sewr-ext get: ${r.error.message}`);
			}
			const d = r.data;
			if (d?.name !== f.name || !(typeof d.error === 'string' || (typeof d.key === 'string' && typeof d.text === 'string'))) throw new ExtLoadFailed('sewr-ext get: not the file asked for');
			if (typeof d.error === 'string') {
				const was = said.get(f.name);
				if (was?.key === f.key && was.error === d.error) errors.set(f.name, d.error);
				else {
					said.set(f.name, { key: f.key, error: d.error });
					again = true;
				}
				continue;
			}
			files.set(f.name, { key: d.key, text: d.text });
			if (d.key !== f.key) {
				again = true;
				break;
			}
		}
		if (!again) return { reply, errors };
		if (tries === EXT_TRIES) {
			for (const f of moreFiles(reply)) if (files.get(f.name)?.key !== f.key && !errors.has(f.name)) errors.set(f.name, said.get(f.name)?.error ?? 'changing');
			return { reply, errors };
		}
		const [l] = await ubus.batch<Json>([extListCall(files)]);
		if (!l.ok) throw l.error.accessDenied ? l.error : new ExtLoadFailed(`sewr-ext list: ${l.error.message}`);
		reply = l.data;
	}
}

// each ExtFiles' loads, one after the other: a screen's and the shell's meet
// at sign-in, and the second finds what the first got
const turns = new WeakMap<ExtFiles, Promise<unknown>>();
function inTurn<T>(files: ExtFiles, run: () => Promise<T>): Promise<T> {
	const r = (turns.get(files) ?? Promise.resolve()).then(run);
	turns.set(files, r.catch(() => undefined));
	return r;
}

// A list's files with their texts (extTexts), those past what it carries got
// first, and the list they're of.
const listedFiles = (ubus: Ubus, reply: Json, files: ExtFiles) => inTurn(files, async () => {
	const got = moreFiles(reply).length ? await getFiles(ubus, reply, files) : { reply, errors: new Map<string, string>() };
	return { reply: got.reply, files: extTexts(got.reply, files, got.errors) };
});

// The list's files, each with its text: one the router sent is kept in
// files (by its key), one it left out taken from there; files no longer
// listed (or listed with an error, or without a text files has by that
// key: a reply crossing another) are dropped from it. errors: what's said of
// those of its `more` not got.
export function extTexts(reply: Json, files: ExtFiles, errors?: Map<string, string>): ExtFile[] {
	const listed: Json[] = Array.isArray(reply?.files) ? reply.files : [];
	const names = new Set<string>();
	const out = listed.map(f => {
		if (typeof f?.name !== 'string' || typeof f.key !== 'string') return f;
		names.add(f.name);
		if (typeof f.text === 'string') {
			files.set(f.name, { key: f.key, text: f.text });
			return f;
		}
		const had = files.get(f.name);
		if (had && had.key === f.key) return { ...f, text: had.text };
		files.delete(f.name);
		return { name: f.name, error: errors?.get(f.name) ?? t('sewr.core.views.ext-list.listed_without_its_text', 'listed without its text') };
	});
	for (const n of [...files.keys()]) if (!names.has(n)) files.delete(n);
	return out;
}

// The guards' answers and rpcd's for the access checks, in one request
// (none for nothing to ask; many checks answered from the session's whole
// ACL, with a request more for what it leaves open).
async function ask(ubus: Ubus, guards: Guard[], checks: AccessCheck[]): Promise<{ guards: GuardAnswers; access: Map<string, boolean> }> {
	const q = aclQuery(checks);
	const calls = [];
	for (let i = 0; i < guards.length; i += GUARDS_PER_CALL) calls.push(guardsCall(guards.slice(i, i + GUARDS_PER_CALL)));
	const replies = calls.length || q.calls.length ? await ubus.batch<Json>([...calls, ...q.calls]) : [];
	return { guards: guardAnswers(replies.slice(0, calls.length), guards), access: await askOpen(ubus, checks, q.answers(replies.slice(calls.length))) };
}

// The definitions the router lists (reply: the list's, startup.ts), checked,
// with every definition's guards and what the session may call of each,
// in one request (startup: the sign-in's answers, whether it may ask the
// guards).
export async function loadExtList(ubus: Ubus, reply: Json, startup: Map<string, boolean>, o: ExtOptions): Promise<ExtList> {
	const { reply: listed, files } = await listedFiles(ubus, reply, o.files ?? new Map());
	const ext = checkExtensions(files);
	const asked = allowed(startup, extGuardsNeeds) === true ? askedGuards(ext) : [];
	const candidates = ext.definitions.flatMap(d => d.contributions).filter(c => c.slot === 'menu' && !c.left).map(c => c.value as PluginPage);
	// a card's too: the Overview is the page sign-in opens, before these answers
	const cards = ext.definitions.flatMap(d => d.contributions).filter(c => c.slot === STATUS_SLOT && !c.left).flatMap(c => c.checks);
	const { guards, access } = await ask(ubus, asked, [...candidates.flatMap(pluginPageChecks), ...cards]);
	return listOf(ext, files, listed, guards, access, o);
}

// A screen's check again (views/ext-recheck.ts): the list's reply (its
// texts kept, as at sign-in), checked, with the answers its request had
// (asked: the guards and access checks by key), and one more request for
// the guards and calls of contributions to its slots it didn't ask for
// (a new text's). Other answers are those of the list before (prev).
export async function recheckExtList(ubus: Ubus, reply: Json, asked: { guards: Set<string>; answers: GuardAnswers; checks: Set<string>; access: Map<string, boolean> },
	prev: SlotList | undefined, startup: Map<string, boolean>, slots: string[], o: ExtOptions): Promise<ExtList> {
	const { reply: listed, files } = await listedFiles(ubus, reply, o.files ?? new Map());
	// the same files as before: nothing to check again
	const key = filesKey(files);
	const ext = key && prev?.ext.files === key ? prev.ext : checkExtensions(files);
	const mine = ext.definitions.flatMap(d => d.contributions).filter(c => slots.includes(c.slot) && !c.left);
	const guards = allowed(startup, extGuardsNeeds) === true
		? [...new Map(mine.flatMap(c => c.guards).filter(g => !asked.guards.has(guardKey(g))).map(g => [guardKey(g), g])).values()] : [];
	const more = await ask(ubus, guards, mine.flatMap(c => c.checks).filter(c => !asked.checks.has(accessKey(c))));
	return listOf(ext, files, listed, new Map([...prev?.guards ?? [], ...asked.answers, ...more.guards]),
		new Map([...prev?.access ?? [], ...asked.access, ...more.access]), o);
}

// the list as the shells and screens take it, from the checked definitions and the answers
function listOf(ext: Extensions, files: ExtFile[], reply: Json, guards: GuardAnswers, access: Map<string, boolean>, o: ExtOptions): ExtList {
	const skipped: ExtNote[] = (Array.isArray(reply?.skipped) ? reply.skipped.slice(0, 16) : []).flatMap((n: unknown) =>
		(typeof n === 'string' ? [{ file: n.slice(0, 64), text: extRefusedText(n.slice(0, 64), t('sewr.core.views.ext-list.not_a_valid_file_name', 'not a valid file name')) }] : []));
	const menu = slotContributions<PluginPage>('menu', ext, guards);
	// a title a built-in page has would be two pages of one name
	const taken = new Set(o.reserved.map(tv => tv.trim().toLowerCase()));
	const pages = menu.shown.map(s => s.value).filter(p => !taken.has((p.english ?? p.title).trim().toLowerCase()));
	// every page a definition makes marks its secret fields, those left out
	// too (a guard hides it, its title a built-in page's): the changes'
	// list and the History page mask them whether the page shows or not
	for (const c of ext.definitions.flatMap(d => d.contributions)) if (c.value !== undefined) {
		if (c.slot === 'menu') markPageSecrets(c.value as PluginPage);
		for (const { config, option } of SLOTS[c.slot]?.secrets?.(c.value) ?? []) markSecret(config, option);
	}
	const left = [
		...menu.left.map(l => ({ file: l.file, path: l.value?.path, why: l.why, newer: l.newer })),
		...menu.shown.filter(s => !pages.includes(s.value)).map(s => ({ file: s.file!, path: s.value.path, why: t('sewr.core.views.ext-list.title_built_in', 'title: “{title}” is a built-in page\'s', { title: s.value.english ?? s.value.title }), newer: false })),
	];
	// a slot this client doesn't know: no screen says it, so the list does
	const unknownSlots = ext.definitions.flatMap(d => d.contributions.filter(c => c.left && !own(SLOTS, c.slot)).map(c => ({ file: d.file, why: c.left!, newer: !!c.newer })));
	// the router refused ext.d as a whole (AUDIT A-7)
	const dir: ExtNote[] = typeof reply?.refused === 'string'
		? [{ file: 'ext.d', text: (reply.refused === 'unsafe_dir' ? protect('state', t('sewr.core.views.ext-list.no_definitions_unsafe', 'The router hands out no definitions: /usr/share/sewr/ext.d is not a directory only root may change.')) : protect('state', t('sewr.core.views.ext-list.the_router_hands_out_no', 'The router hands out no definitions: refused ({refusal}).', { refusal: String(reply.refused) }))) }] : [];
	const notes: ExtNote[] = [
		...dir,
		...ext.refused.map(r => ({ file: r.file, text: extRefusedText(r.file, r.error) })), ...skipped,
		...unknownSlots.map(l => ({ file: l.file, text: extLeftText(l.file, `${l.why}${l.newer ? `: ${o.newer}` : ''}`, false) })),
		...left.map(l => ({ file: l.file, ...(l.path ? { path: l.path } : {}), text: extLeftText(l.file, `${l.why}${l.newer ? `: ${o.newer}` : ''}`, !!l.path) })),
	];
	return {
		ext, guards, pages,
		visible: new Set(pages.filter(p => pageShown(p, pageAccess(p, access))).map(p => p.path)),
		notes: notes.map(n => ({ ...n, file: shownText(n.file), text: heldNote(n.text) })),
		access,
		...(typeof reply?.version === 'string' ? { version: reply.version.slice(0, 32) } : {}),
		...(ext.refused.length || skipped.length || dir.length || ext.definitions.some(d => d.contributions.some(c => c.value === undefined)) ? { secretsUnknown: true as const } : {}),
		// what was checked, not the reply: the texts it leaves out the client has;
		// in the language it was worded in
		key: JSON.stringify([locale(), wording.version, files.map(f => [f?.name, f?.key, f?.error]), reply?.skipped, reply?.version, [...access], [...guards]]),
	};
}

// A slot's parts on a screen (views/ext-recheck.ts's slotParts): its
// built-ins and the packages' that show, with the answers the screen has
// itself for some guards (local), and a line for each left out (refused definitions are the
// shell's to say).
export function slotPartsOf<C>(slot: string, list: SlotList, newer: string, builtIns: BuiltIn<C>[], local?: (g: Guard) => boolean | undefined) {
	const guards = new Map(list.guards);
	if (local) for (const c of list.ext.definitions.flatMap(d => d.contributions)) for (const g of c.guards) {
		const a = local(g);
		if (a !== undefined) guards.set(guardKey(g), a);
	}
	const parts = slotContributions<C>(slot, list.ext, guards, builtIns);
	return { shown: parts.shown, notes: parts.left.map(l => heldNote(extLeftText(l.file, `${l.why}${l.newer ? `: ${newer}` : ''}`, false))) };
}

// a note on a definition, which quotes what the definition or the router
// gave (a file's name, a value it refused): held once here, as both lists'
// notes go through these two ends
const heldNote = (tv: string) => (shownLine(tv) ? tv : protect('state', t('sewr.core.views.ext-list.an_addition_isn_t_shown', 'An addition isn\'t shown: what\'s said of it isn\'t plain text.')));

// what's said of a contribution left out: a page's at its address, any
// other where its slot is
export const extLeftText = (file: string, why: string, page: boolean) =>
	protect('state', t('sewr.core.views.ext-list.from_usr_share_sewr_ext', '{page, select, yes {A page from /usr/share/sewr/ext.d/{file} isn\'t shown: {why}.} other {An addition from /usr/share/sewr/ext.d/{file} isn\'t shown: {why}.}}', { page: page ? 'yes' : 'no', file, why }));

// The list again (reply: the router's; key: the list shown's, if any):
// keep when it's the same as before (the pages, and what's typed in them,
// stay), else the new one.
export async function nextExtList(ubus: Ubus, reply: Json, startup: Map<string, boolean>, o: ExtOptions, key: string | undefined): Promise<ExtList | 'keep'> {
	const list = await loadExtList(ubus, reply, startup, o);
	return list.key === key ? 'keep' : list;
}

// what a package's page needs: nothing to open (pageShown decides, from the
// answers), its form's config to be written
export const pluginPageNeeds = (p: PluginPage): { read: AccessCheck[]; write?: AccessCheck[] } =>
	({ read: [], ...(p.form ? { write: formChecks(p.form.config).write } : {}) });

// --- the terminal's notes on the router's sewr

// A note on sewr's version as the list says it: older than the lowest the
// terminal works with (floor: X.Y.Z, sewr-web's SEWR_DEPENDS when the
// terminal was built), the router's sewr is too old; a later major than
// the sewr the terminal was built with (built: X.Y.Z, packages/sewr/Makefile's
// version; a later minor while sewr is 0.x: docs/versioning.md), the
// terminal may be too old for it. Nothing for dev, or no version.
export function sewrVersionNote(version: string | undefined, floor: string, built: string): string | undefined {
	const triple = (s: string, re: RegExp) => re.exec(s)?.slice(1).map(Number);
	const v = triple(version ?? '', /^(\d+)\.(\d+)\.(\d+)-r\d+$/);
	const f = triple(floor, /^(\d+)\.(\d+)\.(\d+)$/);
	const b = triple(built, /^(\d+)\.(\d+)\.(\d+)$/);
	if (!v || !f || !b) return undefined;
	if ((v[0] - f[0] || v[1] - f[1] || v[2] - f[2]) < 0) return protect('warning', t('sewr.core.views.ext-list.the_router_s_sewr_is', 'The router\'s sewr ({version}) is older than this terminal needs ({floor} or later): some pages may not work.', { version, floor }));
	if (v[0] > b[0] || (b[0] === 0 && v[0] === 0 && v[1] > b[1]))
		return protect('warning', t('sewr.core.views.ext-list.the_routers_sewr_is', 'The router\'s sewr ({version}) is newer than this terminal knows: a newer sewr terminal may be needed for what it adds.', { version }));
	return undefined;
}

// the list not there (an older sewr) or not allowed
export const EXT_MISSING = () => protect('state', t('sewr.core.views.ext-list.ext_missing', 'The router\'s sewr has no extensions (sewr-ext): it\'s older than this terminal, so other packages\' pages aren\'t shown.'));
export const EXT_DENIED = () => protect('state', t('sewr.core.views.ext-list.ext_denied', 'Your account may not list the pages other packages add (sewr-ext list in the sewr group), or the router\'s sewr is too old to have them.'));
