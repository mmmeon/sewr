// Checks ubus replies seen live against api/ubus/*.json: what
// packages/sewr/tests/contract.sh records while the plugin tests run (a
// curl stand-in writes each /ubus request and its reply to a directory,
// one file per call, `REQUEST_BASE64 REPLY_BASE64`). An app package's own
// object is checked the same way against its own contract file, and the
// file itself first.
//
//   node ui/tools/ubus-contract.ts DIR
//   node ui/tools/ubus-contract.ts DIR --contract FILE...
//   node ui/tools/ubus-contract.ts --lint FILE... | --lint FILE [--acl ACL_FILE] [--source PLUGIN]
//
// For each call of a `sewr*` method in a recording (with --contract: of
// the objects those files describe, and only them): a JSON-RPC error
// (uhttpd's: access denied, no such object) is counted, not checked; a status must be
// one the method lists or one every method can answer (api/README.md); an
// OK reply's data must fit the method's result schema, its arguments the
// method's args schema; a refusal's code must be one the method lists. It
// prints each method's count and every mismatch (the first few of each
// kind), and exits 1 when there's any. Calls of other objects (uci,
// session, app objects without --contract) aren't checked.
//
// --lint checks contract files (an app's api/ID-sewr.json) by most of the
// rules ui/core/test/api-schema.test.ts holds sewr's to: named
// OBJECT.json, valid against api/ubus/envelope.schema.json, only the
// schema subset the validator checks (api/README.md), every $ref and
// pattern good, statuses named right, `refused` exactly the codes the
// results can answer (busy always with what), args closed with
// ubus_rpc_session marked as uhttpd's and not required, every required
// argument declared. With --acl, each method's groups exactly those the
// rpcd ACL file grants it, and every method it grants in the contract.
// With --source, the methods and their arguments' names and types those
// the ucode plugin declares (read from its text: `NAME: { args: { … }`).
// Not checked, as sewr's are: replies recorded from a router (contract.sh
// does that live). It prints each problem and exits 1 when there's any.

import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import { basename, join } from 'node:path';
import { resolve, type Schema, unknownKeywords, validate } from './json-schema.ts';

type Json = any;
const API = new URL('../../api/ubus/', import.meta.url);
// statuses every method can answer (api/README.md)
const COMMON = new Set([2, 7, 9]);

const sewrContracts: Record<string, Json> = Object.fromEntries(readdirSync(API).filter(f => f.endsWith('.json') && f !== 'envelope.schema.json')
	.map(f => JSON.parse(readFileSync(new URL(f, API), 'utf8'))).map(c => [c.object, c]));
const sewrObject = (o: unknown): o is string => typeof o === 'string' && (o === 'sewr' || o.startsWith('sewr-'));
// the contracts calls are checked against: sewr's, or those --contract gives
let contracts = sewrContracts;
let checked = (o: unknown): o is string => sewrObject(o);

// check calls of these contracts' objects, and of no other
export function useContracts(list: Json[]): void {
	contracts = Object.fromEntries(list.map(c => [c.object, c]));
	checked = (o: unknown): o is string => typeof o === 'string' && Object.hasOwn(contracts, o);
}


export interface Seen {
	calls: Map<string, { ok: number; status: number; rpc: number }>; // by object.method; rpc: uhttpd's JSON-RPC errors
	problems: Map<string, string[]>;                     // by what's wrong, examples
}

const decode = (b64: string): Json => {
	try {
		const text = Buffer.from(b64, 'base64').toString('utf8');
		// the reply may be followed by what curl's -w added on lines of its own
		return JSON.parse(text.split('\n')[0]);
	} catch {
		return undefined;
	}
};

// one call (request) and its reply
export function checkCall(req: Json, res: Json, seen: Seen): void {
	if (req?.method !== 'call' || !Array.isArray(req.params)) return;
	const [, object, method, args] = req.params;
	if (!checked(object)) return;
	const name = `${object}.${method}`;
	const problem = (what: string, example: unknown) => {
		const key = `${name}: ${what}`;
		const list = seen.problems.get(key) ?? [];
		if (list.length < 3) list.push(JSON.stringify(example).slice(0, 300));
		seen.problems.set(key, list);
	};
	const c = contracts[object];
	const d = c?.methods?.[method];
	if (!res || typeof res !== 'object') return problem('no reply recorded', req);
	if (!d) return res.error ? undefined : problem('in no contract', res);
	const counts = seen.calls.get(name) ?? { ok: 0, status: 0, rpc: 0 };
	seen.calls.set(name, counts);
	// uhttpd's own (access denied, no object or method): counted, not checked
	if (res.error) return void counts.rpc++;
	const r = res.result;
	if (!Array.isArray(r) || typeof r[0] !== 'number') return problem('a reply that isn\'t [status] or [0, data]', res);
	if (r[0] !== 0) {
		counts.status++;
		if (!COMMON.has(r[0]) && !d.statuses.some((s: Json) => s.status === r[0])) problem(`status ${r[0]} isn't in its contract`, args);
		return;
	}
	counts.ok++;
	const errs = validate(d.result as Schema, r[1], c);
	if (errs.length) problem(`reply doesn't fit: ${errs[0].slice(0, 200)}`, r[1]);
	const code = r[1]?.refused;
	if (code !== undefined && !d.refused.some((x: Json) => x.code === code)) problem(`refused ${JSON.stringify(code)} isn't listed`, r[1]);
	// what the method took must be what its contract says it takes
	const a = validate(d.args as Schema, { ...(args ?? {}) }, c);
	if (a.length) problem(`arguments it took don't fit its args: ${a[0].slice(0, 200)}`, args);
}

// every recording in dir
export function checkDir(dir: string): Seen {
	const seen: Seen = { calls: new Map(), problems: new Map() };
	for (const f of readdirSync(dir).filter(f => f.endsWith('.rec')).sort()) {
		const [q, s] = readFileSync(join(dir, f), 'utf8').trim().split(' ');
		const req = decode(q ?? ''), res = decode(s ?? '');
		if (Array.isArray(req)) {
			const byId = new Map((Array.isArray(res) ? res : []).map((x: Json) => [x?.id, x]));
			for (const r of req) checkCall(r, byId.get(r?.id), seen);
		} else checkCall(req, res, seen);
	}
	return seen;
}

const STATUS_NAMES = ['', 'INVALID_COMMAND', 'INVALID_ARGUMENT', 'METHOD_NOT_FOUND', 'NOT_FOUND', 'NO_DATA', 'PERMISSION_DENIED', 'TIMEOUT', 'NOT_SUPPORTED', 'UNKNOWN_ERROR', 'CONNECTION_FAILED'];

// the `refused` codes a result schema can answer: every const or enum
// under a property named refused, through $refs
function refusedCodes(c: Json, s: Json, seen = new Set<Json>()): Set<string> {
	const out = new Set<string>();
	if (s === null || typeof s !== 'object' || seen.has(s)) return out;
	seen.add(s);
	if (typeof s.$ref === 'string') for (const x of refusedCodes(c, resolve(c, s.$ref), seen)) out.add(x);
	const r = s.properties?.refused;
	if (r) for (const v of [r.const, ...(r.enum ?? [])]) if (v !== undefined) out.add(v);
	for (const [k, v] of Object.entries(s)) if (k !== '$ref') for (const x of refusedCodes(c, v, seen)) out.add(x);
	return out;
}

// a declared argument's JSON type, as a ucode plugin declares it by a
// default: '' string, 0 integer, 0.5 double, false boolean, [ … ] array,
// { … } object; anything else (null, a name, an expression) a type this
// can't read, marked by UNREAD
const UNREAD = '?';
function declaredType(v: string): string {
	if (/^'(?:[^'\\]|\\.)*'$/s.test(v) || /^"(?:[^"\\]|\\.)*"$/s.test(v)) return 'string';
	if (/^-?[0-9]+$/.test(v)) return 'integer';
	if (/^-?[0-9]+\.[0-9]+$/.test(v)) return 'number';
	if (v === 'true' || v === 'false') return 'boolean';
	if (v.startsWith('[') && v.endsWith(']')) return 'array';
	if (v.startsWith('{') && v.endsWith('}')) return 'object';
	return UNREAD + v;
}

// where the bracket opened at src[open] closes (strings and comments
// skipped), or -1
function closing(src: string, open: number): number {
	let depth = 0;
	for (let i = open; i < src.length; i++) {
		const ch = src[i];
		if (ch === "'" || ch === '"') {
			for (i++; i < src.length && src[i] !== ch; i++) if (src[i] === '\\') i++;
		} else if (ch === '/' && src[i + 1] === '/') i = src.indexOf('\n', i) < 0 ? src.length : src.indexOf('\n', i);
		else if (ch === '/' && src[i + 1] === '*') i = src.indexOf('*/', i + 2) < 0 ? src.length : src.indexOf('*/', i + 2) + 1;
		else if ('{[('.includes(ch)) depth++;
		else if ('}])'.includes(ch) && --depth === 0) return i;
	}
	return -1;
}

// an object literal's body split at its top-level commas: [key, value text]
function entries(body: string): [string, string][] {
	const out: [string, string][] = [];
	let start = 0;
	for (let i = 0; i <= body.length; i++) {
		const ch = body[i];
		if (i < body.length && '{[("\''.includes(ch)) {
			const end = ch === "'" || ch === '"' ? closingQuote(body, i) : closing(body, i);
			if (end < 0) break;
			i = end;
			continue;
		}
		if (i < body.length && ch !== ',') continue;
		const part = body.slice(start, i).replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, '').trim();
		start = i + 1;
		if (!part) continue;
		const m = part.match(/^(?:([A-Za-z_][A-Za-z0-9_]*)|'([^']*)'|"([^"]*)")\s*:\s*([\s\S]*)$/);
		out.push(m ? [m[1] ?? m[2] ?? m[3], m[4].trim()] : [part, '']);
	}
	return out;
}
function closingQuote(s: string, at: number): number {
	for (let i = at + 1; i < s.length; i++) {
		if (s[i] === '\\') i++;
		else if (s[i] === s[at]) return i;
	}
	return -1;
}

// A ucode rpcd plugin's methods and their declared arguments, read from
// its source: every `NAME: {` followed (on the same line or the next) by
// `args: { … }`, as sewr's plugins and the templates write them. An
// argument whose default this can't read has the type UNREAD + its text
// (contractProblems says so). One object per file: the methods of every
// object it registers are taken together.
export function pluginMethods(src: string): Record<string, Record<string, string>> {
	const out: Record<string, Record<string, string>> = {};
	for (const m of src.matchAll(/(?:^|[\s{,])([a-z_][a-z0-9_]*): \{\s*args: \{/g)) {
		const open = m.index + m[0].length - 1;
		const end = closing(src, open);
		if (end < 0) continue;
		const args: Record<string, string> = {};
		for (const [k, v] of entries(src.slice(open + 1, end))) args[k] = declaredType(v);
		out[m[1]] = args;
	}
	return out;
}

export interface LintOptions {
	file?: string;        // the contract's path: named OBJECT.json
	acl?: Json;           // the rpcd ACL file's groups
	source?: string;      // the plugin's source text
}

// an argument schema, through a $ref
const deref = (c: Json, s: Json): Json => (s && typeof s === 'object' && typeof s.$ref === 'string' ? resolve(c, s.$ref) : s);

// What's wrong with a contract file (c, parsed), each as a line. With
// file, its name; with acl, each method's groups exactly those the ACL
// file grants it and no method of the object granted but missing; with
// source, the methods and argument names and types the plugin declares.
export function contractProblems(c: Json, opts: LintOptions = {}): string[] {
	const envelope = JSON.parse(readFileSync(new URL('envelope.schema.json', API), 'utf8'));
	const out = validate(envelope, c).map(e => `envelope: ${e}`);
	if (out.length) return out;
	if (opts.file && basename(opts.file) !== `${c.object}.json`) out.push(`the file is named ${basename(opts.file)}, not after its object (${c.object}.json)`);
	for (const [n, s] of Object.entries<Json>(c.$defs ?? {})) out.push(...unknownKeywords(s, `/$defs/${n}`).map(k => `a keyword the validator doesn't check: ${k}`));
	const walk = (s: Json, at: string): void => {
		if (s === null || typeof s !== 'object') return;
		try {
			if (typeof s.$ref === 'string') resolve(c, s.$ref);
			if (typeof s.pattern === 'string') new RegExp(s.pattern);
		} catch (e) {
			out.push(`${at}: ${(e as Error).message}`);
		}
		for (const [k, v] of Object.entries(s)) walk(v, `${at}/${k}`);
	};
	walk(c, '');
	if (out.length) return out;
	for (const [m, d] of Object.entries<Json>(c.methods)) {
		const at = `${c.object}.${m}`;
		out.push(...[...unknownKeywords(d.args, `/${m}/args`), ...unknownKeywords(d.result, `/${m}/result`)].map(k => `a keyword the validator doesn't check: ${k}`));
		if (d.stability === 'experimental' && !d.stability_note) out.push(`${at}: experimental without a stability_note`);
		for (const s of d.statuses) if (STATUS_NAMES[s.status] !== s.name) out.push(`${at}: status ${s.status} is ${STATUS_NAMES[s.status] ?? 'no ubus status'}, not ${s.name}`);
		if (new Set(d.statuses.map((s: Json) => s.status)).size !== d.statuses.length) out.push(`${at}: a status listed twice`);
		const listed: string[] = d.refused.map((r: Json) => r.code);
		const answered = [...refusedCodes(c, d.result)].sort();
		if (new Set(listed).size !== listed.length) out.push(`${at}: a refused code listed twice`);
		if (JSON.stringify([...new Set(listed)].sort()) !== JSON.stringify(answered)) out.push(`${at}: refused lists ${JSON.stringify(listed)}, its result can answer ${JSON.stringify(answered)}`);
		for (const code of listed) if (!/^[a-z][a-z_]{1,31}$/.test(code)) out.push(`${at}: refused code ${JSON.stringify(code)}: a short lower-case code`);
		if (listed.includes('busy') && !validate(d.result, { refused: 'busy' }, c).length) out.push(`${at}: busy without what fits its result`);
		// the arguments: an object schema, closed, the session uhttpd adds marked as such
		const props = d.args?.properties ?? {};
		const required: string[] = d.args?.required ?? [];
		if (d.args?.type !== 'object' || d.args?.additionalProperties !== false) out.push(`${at}: args isn't an object schema with additionalProperties false`);
		const session = deref(c, props.ubus_rpc_session);
		if (!session) out.push(`${at}: args has no ubus_rpc_session (uhttpd adds it to every call)`);
		else if (session['x-injected'] !== 'uhttpd') out.push(`${at}: ubus_rpc_session isn't marked "x-injected": "uhttpd"`);
		if (required.includes('ubus_rpc_session')) out.push(`${at}: ubus_rpc_session is required, but it isn't the client's to send`);
		for (const r of required) if (!Object.hasOwn(props, r)) out.push(`${at}: requires ${r}, which args doesn't declare`);
		if (opts.acl) {
			const grants = Object.entries<Json>(opts.acl).flatMap(([group, g]) =>
				(['read', 'write'] as const).filter(how => g?.[how]?.ubus?.[c.object]?.includes(m)).map(how => `${group}:${how}`)).sort();
			const says = d.acl.map((a: Json) => `${a.group}:${a.access}`).sort();
			if (JSON.stringify(says) !== JSON.stringify(grants)) out.push(`${at}: acl says ${says.join(', ')}, the ACL file grants ${grants.join(', ') || 'nothing'}`);
		}
	}
	if (opts.acl) {
		const granted = new Set(Object.values<Json>(opts.acl).flatMap(g => (['read', 'write'] as const).flatMap(how => g?.[how]?.ubus?.[c.object] ?? [])));
		for (const m of granted) if (m !== '*' && !Object.hasOwn(c.methods, m)) out.push(`${c.object}.${m}: the ACL file grants it, the contract hasn't it`);
		if (granted.has('*')) out.push(`${c.object}: the ACL file grants every method (*): grant each by name`);
	}
	if (opts.source !== undefined) {
		const table = pluginMethods(opts.source);
		const names = (o: object) => Object.keys(o).sort().join(', ');
		if (names(table) !== names(c.methods)) out.push(`methods: the plugin declares ${names(table) || 'none this reads'}, the contract has ${names(c.methods)}`);
		for (const [m, args] of Object.entries(table)) {
			const d = c.methods[m];
			if (!d) continue;
			const props = d.args?.properties ?? {};
			if (names(args) !== names(props)) out.push(`${c.object}.${m}: the plugin declares ${names(args) || 'no arguments'}, the contract's args ${names(props) || 'none'}`);
			for (const [a, type] of Object.entries(args)) {
				if (type.startsWith(UNREAD)) {
					out.push(`can't read the default of ${a} in ${c.object}.${m} (${type.slice(UNREAD.length).slice(0, 40) || 'nothing'}): declare it by '', 0, 0.0, false, [] or {}`);
					continue;
				}
				const t = deref(c, props[a])?.type;
				if (props[a] && t !== type) out.push(`${c.object}.${m}: ${a} is declared ${type}, the contract says ${JSON.stringify(t)}`);
			}
		}
	}
	return out;
}

const readJson = (f: string): Json => JSON.parse(readFileSync(f, 'utf8'));

// --lint FILE... [--acl ACL_FILE] [--source PLUGIN]
function lint(argv: string[], usage: string): number {
	const files: string[] = [];
	let acl: string | undefined, source: string | undefined;
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		if (a === '--acl' || a === '--source') {
			const f = argv[++i];
			if (!f) return console.error(usage), 2;
			if (a === '--acl') acl = f;
			else source = f;
		} else if (a.startsWith('-')) return console.error(usage), 2;
		else files.push(a);
	}
	if (!files.length || ((acl || source) && files.length > 1)) {
		console.error(files.length ? '--acl and --source are for one contract file' : usage);
		return 2;
	}
	const opts: LintOptions = {};
	try {
		if (acl) opts.acl = readJson(acl);
		if (source) opts.source = readFileSync(source, 'utf8');
	} catch (e) {
		console.error((e as Error).message);
		return 2;
	}
	let bad = 0;
	for (const f of files) {
		let problems: string[];
		try {
			problems = contractProblems(readJson(f), { ...opts, file: f });
		} catch (e) {
			problems = [(e as Error).message];
		}
		for (const p of problems) console.log(`FAIL ${f}: ${p}`);
		if (problems.length) bad++;
		else console.log(`ok   ${f}${opts.source === undefined ? ' (methods not held to the plugin: no --source)' : ''}`);
	}
	return bad ? 1 : 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(import.meta.filename)) {
	const usage = 'usage: node ui/tools/ubus-contract.ts DIR [--contract FILE...] | --lint FILE... | --lint FILE [--acl ACL_FILE] [--source PLUGIN]';
	const [dir, ...rest] = process.argv.slice(2);
	if (dir === '--lint') process.exit(lint(rest, usage));
	if (!dir || dir.startsWith('-') || (rest.length && (rest[0] !== '--contract' || rest.length < 2))) {
		console.error(usage);
		process.exit(2);
	}
	if (rest.length) useContracts(rest.slice(1).map(readJson));
	const seen = checkDir(dir);
	const all = Object.values(contracts).flatMap(c => Object.keys(c.methods).map(m => `${c.object}.${m}`)).sort();
	for (const m of all) {
		const n = seen.calls.get(m);
		console.log(`${n ? `${String(n.ok).padStart(5)} ok ${String(n.status).padStart(4)} status ${String(n.rpc).padStart(4)} rpc error` : '    - not seen                    '}  ${m}`);
	}
	const okSeen = all.filter(m => (seen.calls.get(m)?.ok ?? 0) > 0).length;
	console.log(`${okSeen} of ${all.length} methods answered OK at least once`);
	const never = all.filter(m => !(seen.calls.get(m)?.ok));
	if (never.length) console.log(`never OK: ${never.join(', ')}`);
	for (const [what, examples] of seen.problems) {
		console.log(`FAIL ${what}`);
		for (const e of examples) console.log(`     ${e}`);
	}
	if (seen.problems.size) process.exit(1);
	console.log('all replies fit the contract');
}
