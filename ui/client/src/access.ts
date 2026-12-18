// What the session's ACLs allow, from rpcd's `session access`. Many checks
// at once are answered from the session's whole ACL (`session access`
// without object and function: one call, however many checks) matched as
// rpcd matches it; a few, or what the ACL leaves open (an rpcd that
// doesn't hand it out, a pattern this doesn't match as rpcd does), are
// asked check by check. One batch answers either way.

import { call } from './load.ts';
import type { Call, Result, Ubus } from './ubus.ts';

/**
 * scope 'ubus': object and method; 'uci': config and 'read'/'write';
 * 'file': path and 'read'/'write'/'exec'
 */
export interface AccessCheck {
	scope: string;
	object: string;
	function: string;
}

/** A check of a ubus method: `object`, `method`. */
export const ubusAccess = (object: string, method: string): AccessCheck => ({ scope: 'ubus', object, function: method });
/** A check of a UCI config, for reading or writing. */
export const uciAccess = (config: string, fn: 'read' | 'write'): AccessCheck => ({ scope: 'uci', object: config, function: fn });

/** A check's key in checkAccess's answers. */
export const accessKey = (c: AccessCheck) => `${c.scope}:${c.object}:${c.function}`;

/**
 * The session.access calls that answer the checks, one per distinct check,
 * and the answers from their replies, by accessKey (for sending them with
 * other calls; aclQuery sends one call for many)
 */
export function accessQuery(checks: AccessCheck[]): { calls: Call[]; answers: (replies: Result<unknown>[]) => Map<string, boolean> } {
	const distinct = new Map(checks.map(c => [accessKey(c), c]));
	return {
		calls: [...distinct.values()].map(c => call('session', 'access', { ...c })),
		answers: replies => new Map([...distinct.keys()].map((k, i) => {
			const r = replies[i];
			if (!r.ok) throw r.error;
			return [k, (r.data as { access?: boolean } | undefined)?.access === true];
		})),
	};
}

/**
 * The session's whole ACL as rpcd hands it out: by scope ('ubus', 'uci',
 * 'file', 'access-group', …), each object's pattern with its functions'
 */
export type Acl = Record<string, Record<string, string[]>>;

/** From this many distinct checks on, aclQuery and checkAccess ask for the whole ACL. */
export const ACL_FROM = 20;

/**
 * rpcd's whole ACL from `session access`'s reply, or undefined for
 * anything else (an rpcd that answers it as a check). It must grant
 * `session access` itself: uhttpd let the call through.
 */
export function parseAcl(data: unknown): Acl | undefined {
	const isTable = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
	if (!isTable(data)) return undefined;
	for (const scope of Object.values(data)) {
		if (!isTable(scope)) return undefined;
		for (const fns of Object.values(scope)) if (!Array.isArray(fns) || !fns.every(f => typeof f === 'string')) return undefined;
	}
	const acl = data as Acl;
	return aclAllows(acl, ubusAccess('session', 'access')) === true ? acl : undefined;
}

// what comes before a pattern's first `*`, `?` or `[`: rpcd's key for it
const literal = (p: string) => p.slice(0, p.search(/[*?[]|$/));

// rpcd's match of a name against an ACL pattern (fnmatch with
// FNM_NOESCAPE: `*` any run of characters, `/` and `.` too, `?` one, a
// backslash itself), undefined where this can't tell: a pattern with `[`
// (a bracket expression), or a name or pattern outside ASCII, unless what
// comes before the pattern's first `*`, `?` or `[` already rules it out
function globMatch(p: string, s: string): boolean | undefined {
	if (!s.startsWith(literal(p))) return false;
	if (p.includes('[') || /[^\x00-\x7f]/.test(p + s)) return undefined;
	let i = 0, j = 0, star = -1, from = 0;
	while (j < s.length) {
		if (p[i] === '*') {
			star = i++;
			from = j;
		} else if (i < p.length && (p[i] === '?' || p[i] === s[j])) {
			i++;
			j++;
		} else if (star >= 0) {
			i = star + 1;
			j = ++from;
		} else return false;
	}
	while (p[i] === '*') i++;
	return i === p.length;
}

/**
 * Whether the ACL allows the check, as rpcd answers it: an entry of its
 * scope whose object and function patterns both match. Undefined where
 * that can't be told here (globMatch): ask rpcd. rpcd lists a scope's
 * objects by what comes before their first `*`, `?` or `[`, so two
 * patterns alike up to there (`dup*`, `dup?`) may be listed between each
 * other's functions, the first's twice ("dup*": [...], "dup?": [...],
 * "dup*": [...]), and JSON keeps only the last: a check such a pattern
 * may match isn't denied from the ACL.
 */
export function aclAllows(acl: Acl, c: AccessCheck): boolean | undefined {
	let open = false;
	const scope = Object.hasOwn(acl, c.scope) ? acl[c.scope] : {};
	for (const [object, fns] of Object.entries(scope)) {
		const o = globMatch(object, c.object);
		if (o === false) continue;
		for (const fn of fns) {
			const f = globMatch(fn, c.function);
			if (o && f) return true;
			if (f !== false) open = true;
		}
	}
	const keys = Object.keys(scope).map(literal);
	return open || keys.some((k, i) => keys.indexOf(k) !== i && c.object.startsWith(k)) ? undefined : false;
}

/**
 * The calls that answer the checks, to send with others, and the answers
 * from their replies, by accessKey: many from the whole ACL (one call),
 * fewer than ACL_FROM check by check (accessQuery). A check the ACL leaves
 * open is left out of the answers, all of them where rpcd doesn't hand it
 * out: askOpen asks rpcd for those. got has the whole ACL when it's
 * asked for and handed out (to answer later checks of the session with).
 * Throws where the session is gone.
 */
export function aclQuery(checks: AccessCheck[], got?: (acl: Acl) => void): { calls: Call[]; answers: (replies: Result<unknown>[]) => Map<string, boolean> } {
	const distinct = new Map(checks.map(c => [accessKey(c), c]));
	if (distinct.size < ACL_FROM) return accessQuery(checks);
	return {
		calls: [call('session', 'access', {})],
		answers: ([r]) => {
			const answers = new Map<string, boolean>();
			if (!r.ok) {
				// rpcd's own refusal (an older one wanting a check): asked one by one
				if (r.error.kind === 'status') return answers;
				throw r.error;
			}
			const acl = parseAcl(r.data);
			if (!acl) return answers;
			got?.(acl);
			return aclAnswers(acl, checks);
		},
	};
}

/**
 * The answers the ACL gives, by accessKey: those of the checks it
 * settles (aclAllows), the rest left out for askOpen.
 */
export function aclAnswers(acl: Acl, checks: AccessCheck[]): Map<string, boolean> {
	const answers = new Map<string, boolean>();
	for (const c of checks) {
		const a = aclAllows(acl, c);
		if (a !== undefined) answers.set(accessKey(c), a);
	}
	return answers;
}

/**
 * The answers with those of the checks they leave out asked of rpcd,
 * check by check (no request when there are none). Throws if
 * session.access is refused.
 */
export async function askOpen(ubus: Ubus, checks: AccessCheck[], answers: Map<string, boolean>): Promise<Map<string, boolean>> {
	const open = checks.filter(c => !answers.has(accessKey(c)));
	if (open.length === 0) return answers;
	const q = accessQuery(open);
	return new Map([...answers, ...q.answers(await ubus.batch(q.calls))]);
}

/**
 * Answers for each distinct check, by accessKey (aclQuery's, then
 * askOpen's), got as aclQuery's. Throws if session.access itself is
 * refused: the session is gone (every sewr login may call it).
 */
export async function checkAccess(ubus: Ubus, checks: AccessCheck[], got?: (acl: Acl) => void): Promise<Map<string, boolean>> {
	const q = aclQuery(checks, got);
	return askOpen(ubus, checks, q.answers(await ubus.batch(q.calls)));
}

/** true if every check is allowed; undefined while the answers aren't in */
export function allowed(access: Map<string, boolean> | undefined, checks: AccessCheck[] = []): boolean | undefined {
	if (checks.length === 0) return true;
	if (!access) return undefined;
	return checks.every(c => access.get(accessKey(c)) === true);
}
