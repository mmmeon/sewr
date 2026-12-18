// The web shell's own calls at startup, in two requests: the router's name
// (the header) with every access check the pages need (the session's
// whole ACL, matched here as rpcd matches it), then what those
// answers allow: the extensions' list, the staged changes and an apply
// waiting (Changes.sync takes those replies). The first page's loads come
// besides. Each call is made only once the answers say the session may.
//
// The list is the definitions as the router has them, not yet checked:
// the shell loads the code that checks and shows them (ext.ts) only when
// there are any, which on most routers there aren't. Their text is kept
// in memory for the run (ExtFiles), so a listing sends a file's text only
// when the client doesn't have it by its key.

import { type AccessCheck, aclQuery, allowed, askOpen, call, changesCall, type Json, pendingCall, type Result, type SyncReplies, type Ubus } from './client.ts';
import { extListNeeds } from './access.ts';
import { keepAcl } from './session-acl.ts';
import { syncNeeds } from './changes.ts';
import { type Board, boardCall, parseBoard } from './overview.ts';
import { t } from './i18n.ts';
import { protect } from './locale.ts';

export interface Startup {
	access: Map<string, boolean>; // by accessKey
	board?: Board;                // when asked for and answered
}

// The access checks' answers, with the board when asked for (the first
// time): from the session's whole ACL (aclQuery: one call; kept for the
// session, session-acl.ts), with a request
// more for what it leaves open (an older rpcd: every check). Throws when
// the session is gone.
export async function loadStartup(ubus: Ubus, checks: AccessCheck[], withBoard: boolean): Promise<Startup> {
	const q = aclQuery(checks, keepAcl(ubus));
	const replies = await ubus.batch<Json>([...(withBoard ? [boardCall()] : []), ...q.calls]);
	const b = withBoard ? replies.shift() : undefined;
	return { access: await askOpen(ubus, checks, q.answers(replies)), ...(b?.ok ? { board: parseBoard(b.data) } : {}) };
}

// The definitions' text as last listed, by file name, with its key: in
// memory for the run (a page load on the web, the terminal's process) and
// nowhere else. A list is asked with the keys it has (`have`); the router
// leaves out the text of those, which views/ext-list.ts takes from here.
export type ExtFiles = Map<string, { key: string; text: string }>;

export interface FollowUp {
	ext?: Json;             // the extensions' list (allowed; undefined: none, the plugin missing)
	extFailed?: true;       // the list was asked for and failed: what was listed before stands
	extDenied?: true;       // rpcd refused it (the answers allowed it): none, as not allowed
	sync?: SyncReplies;     // for Changes.sync (allowed)
}

// What the answers allow, in one request (none if nothing). Each part on
// its own: a list that fails says so (extFailed), the staged changes'
// replies are Changes.sync's to handle. Throws when the session is gone.
export async function loadFollowUp(ubus: Ubus, access: Map<string, boolean>, files: ExtFiles): Promise<FollowUp> {
	const listed = allowed(access, extListNeeds) === true;
	const staged = allowed(access, syncNeeds) === true;
	const replies = await ubus.batch([...(listed ? [extListCall(files)] : []), ...(staged ? [changesCall(), pendingCall()] : [])]);
	const list = listed ? extListReply(replies.shift()!) : undefined;
	return {
		...extListPart(list),
		...(staged ? { sync: { changes: replies[0], pending: replies[1] } } : {}),
	};
}

export const extListCall = (files: ExtFiles) => call('sewr-ext', 'list', { have: [...files].slice(0, 64).map(([name, f]) => ({ name, key: f.key })) });

// The list on its own, as loadFollowUp has it (the terminal's shell asks
// for it once the answers say it may: its staged changes are
// Changes.sync's own calls). Throws when the session is gone.
export async function loadExtListOnly(ubus: Ubus, files: ExtFiles): Promise<Pick<FollowUp, 'ext' | 'extFailed' | 'extDenied'>> {
	const [r] = await ubus.batch<Json>([extListCall(files)]);
	return extListPart(extListReply(r));
}

const extListPart = (list: ReturnType<typeof extListReply>): Pick<FollowUp, 'ext' | 'extFailed' | 'extDenied'> =>
	(!list ? {} : 'failed' in list ? { extFailed: true } : 'denied' in list ? { extDenied: true } : { ext: list.reply });

// the list's reply (the texts files has left out: views/ext-list.ts puts
// them in); undefined where the plugin is missing (an older sewr), denied
// where rpcd refused it; failed otherwise (said on the console). Throws
// when the session is gone.
function extListReply(r: Result<Json>): { reply: Json } | { failed: true } | { denied: true } | undefined {
	if (r.ok) return { reply: r.data };
	if (r.error.accessDenied) throw r.error;
	if (r.error.forbidden) return { denied: true };
	if (r.error.notFound) return undefined;
	console.warn(`sewr: extensions not listed: ${r.error.message.replace(/[^\x20-\x7e]/g, '?')}`);
	return { failed: true };
}

// whether the list has anything: definitions, or files it skipped
// (or a refusal of them all, which the list says)
export const anyExtensions = (reply: Json | undefined) =>
	(Array.isArray(reply?.files) && reply.files.length > 0) || (Array.isArray(reply?.skipped) && reply.skipped.length > 0) || typeof reply?.refused === 'string';

// What new answers and the list they allowed mean for the extensions
// shown: none (the list not allowed, missing or empty: what was listed
// before goes), keep (it failed: what was listed stands), or load (check
// the definitions: views/ext-list.ts, nextExtList).
export function extListStep(access: Map<string, boolean>, f: Pick<FollowUp, 'ext' | 'extFailed'>): 'none' | 'keep' | 'load' {
	if (allowed(access, extListNeeds) !== true) return 'none';
	if (f.extFailed) return 'keep';
	return anyExtensions(f.ext) ? 'load' : 'none';
}

// A load of the definitions that couldn't be finished (a part that failed:
// views/ext-list.ts) or a list that failed: what's listed stands, the shells
// say so and ask again after this long.
export const EXT_RETRY_MS = 30_000;
export const EXT_LOAD_FAILED = () => protect('warning', t('sewr.core.startup.ext_load_failed', 'The pages other packages add couldn\'t all be loaded from the router, so some may be missing. Trying again.'));
export const isExtLoadFailure = (e: unknown) => (e as { extLoad?: unknown } | null)?.extLoad === true;

// what the shells say of pages other packages add: one the session may
// use nothing of, one whose definition was refused or left out
export const EXT_NO_ACCESS = () => protect('state', t('sewr.core.startup.ext_no_access', 'Your account isn\'t allowed to use anything on this page. It comes from another package, whose own rpcd ACL group (in /usr/share/rpcd/acl.d) grants it.'));
export const extRefusedText = (file: string, error: string) => t('sewr.core.startup.the_definition_usr_share_sewr', 'The definition /usr/share/sewr/ext.d/{file} was refused: {error}.', { file, error });
