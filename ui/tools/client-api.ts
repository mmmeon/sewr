// The client's types for sewr's ubus objects, from the contract
// (api/ubus/*.json): ui/client/src/contract.ts, committed, and checked
// current by ui/client/test/api.test.ts.
//
//   node ui/tools/client-api.ts          writes it
//   node ui/tools/client-api.ts --check  exit 1 if it isn't current
//
// For each object an interface of its methods, each with its `args` (the
// arguments a client sends: those uhttpd adds, `x-injected`, left out),
// its `result` (the reply's data, refusals included: they're OK replies)
// and its `refused` codes; the $defs they share as an interface of their
// own. Then what the client needs at run time: each object's methods (for
// sewrApi), its short name, and the methods whose TIMEOUT is uncertain.
//
// Schemas map to types as the subset api/README.md lists allows: `type`
// (integer and number are number), `enum`, `const` (a number's is widened
// to number: a later version may send another), `properties` and
// `required`, `additionalProperties`, `items`/`prefixItems`, `anyOf`/
// `oneOf` (a union), `allOf` (an intersection), `$ref` to `#/$defs/…`.
// Constraints (lengths, patterns, ranges) aren't types; `if`/`not` are
// left out. Descriptions become doc comments.

import { readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

type Json = any;

const API_DIR = resolve(import.meta.dirname, '../../api/ubus');
const SEWR = resolve(import.meta.dirname, '../../packages/sewr/root/usr/share/rpcd/ucode/sewr');
export const CONTRACT_FILE = resolve(import.meta.dirname, '../client/src/contract.ts');

const pascal = (s: string) => s.split(/[^a-zA-Z0-9]+/).filter(Boolean).map(w => w[0].toUpperCase() + w.slice(1)).join('');
const key = (k: string) => (/^[A-Za-z_$][\w$]*$/.test(k) ? k : str(k));
// an object's short name in sewrApi: sewr-monitor is monitor, sewr is sewr
const short = (object: string) => (object === 'sewr' ? 'sewr' : object.replace(/^sewr-/, ''));

// a string in single quotes, as the repository writes them
const str = (v: unknown) => (typeof v === 'string' ? `'${v.replace(/\\/g, '\\\\').replace(/'/g, '\\\'')}'` : JSON.stringify(v));

// text in lines of at most width characters, broken at spaces
function wrap(text: string, width: number): string[] {
	const out: string[] = [];
	for (const para of text.split('\n')) {
		let line = '';
		for (const word of para.split(/ +/)) {
			if (line && line.length + 1 + word.length > width) {
				out.push(line);
				line = word;
			} else line = line ? `${line} ${word}` : word;
		}
		out.push(line);
	}
	return out;
}

// a doc comment of text, at indent (none for none)
function doc(text: unknown, indent: string): string {
	if (typeof text !== 'string' || !text.trim()) return '';
	const width = Math.max(40, 96 - indent.length * 4);
	const lines = wrap(text.trim().replace(/\*\//g, '*\\/'), width);
	return lines.length === 1
		? `${indent}/** ${lines[0]} */\n`
		: `${indent}/**\n${lines.map(l => `${indent} * ${l}`.trimEnd()).join('\n')}\n${indent} */\n`;
}

class Writer {
	readonly defs: string; // the $defs interface's name
	readonly schema: Json; // the object's file

	constructor(defs: string, schema: Json) {
		this.defs = defs;
		this.schema = schema;
	}

	// what a $ref points at in this file (a JSON pointer from #)
	def(ref: string): Json {
		if (!ref.startsWith('#/')) throw new Error(`${this.schema.object}: a $ref outside the file: ${ref}`);
		let at: Json = this.schema;
		for (const part of ref.slice(2).split('/').map(p => p.replace(/~1/g, '/').replace(/~0/g, '~'))) {
			if (at === null || typeof at !== 'object' || !(part in at)) throw new Error(`${this.schema.object}: unknown $ref ${ref}`);
			at = at[part];
		}
		return at;
	}

	injected(s: Json): boolean {
		return !!s && (s['x-injected'] !== undefined || (typeof s.$ref === 'string' && this.injected(this.def(s.$ref))));
	}

	// the type of a schema, written at indent
	type(s: Json, indent: string): string {
		if (s === true || s === undefined) return 'unknown';
		if (s === false) return 'never';
		const parts: string[] = [];
		const base = this.#base(s, indent);
		if (base) parts.push(base);
		for (const k of ['anyOf', 'oneOf'] as const)
			if (Array.isArray(s[k])) parts.push(this.#union(s[k], indent));
		if (Array.isArray(s.allOf)) parts.push(s.allOf.map((x: Json) => this.#paren(this.type(x, indent))).join(' & '));
		if (!parts.length) return 'unknown';
		return parts.length === 1 ? parts[0] : parts.map(p => this.#paren(p)).join(' & ');
	}

	#paren(t: string): string {
		return /^[\w$.'"[\]<>]+$/.test(t) || t.startsWith('{') ? t : `(${t})`;
	}

	#union(list: Json[], indent: string): string {
		const ts = [...new Set(list.map(x => this.type(x, indent)))];
		if (ts.length === 1) return ts[0];
		// one branch per line, each with its title as a comment
		const inner = `${indent}\t`;
		return `\n${list.map(x => `${inner}| ${typeof x?.title === 'string' ? `/* ${x.title} */ ` : ''}${this.type(x, inner)}`).join('\n')}`;
	}

	#base(s: Json, indent: string): string | undefined {
		if (typeof s.$ref === 'string') {
			// a def by its name; anything deeper in the file, as it is there
			const name = /^#\/\$defs\/([^/]+)$/.exec(s.$ref)?.[1];
			const target = this.def(s.$ref);
			return name ? `${this.defs}[${str(name.replace(/~1/g, '/').replace(/~0/g, '~'))}]` : this.type(target, indent);
		}
		if ('const' in s) return typeof s.const === 'number' ? 'number' : str(s.const);
		if (Array.isArray(s.enum)) return [...new Set(s.enum.map((v: unknown) => (typeof v === 'number' ? 'number' : str(v))))].join(' | ');
		const types: string[] = Array.isArray(s.type) ? s.type : typeof s.type === 'string' ? [s.type] : s.properties ? ['object'] : [];
		if (!types.length) return undefined;
		return [...new Set(types.map(t => this.#typeName(t, s, indent)))].join(' | ');
	}

	#typeName(t: string, s: Json, indent: string): string {
		switch (t) {
			case 'string': return 'string';
			case 'integer': case 'number': return 'number';
			case 'boolean': return 'boolean';
			case 'null': return 'null';
			case 'array': {
				if (Array.isArray(s.prefixItems)) {
					const head = s.prefixItems.map((x: Json) => this.type(x, indent));
					const rest = s.items === false ? [] : [`...${this.#paren(this.type(s.items, indent))}[]`];
					return `[${[...head, ...rest].join(', ')}]`;
				}
				return `${this.#paren(this.type(s.items, indent))}[]`;
			}
			case 'object': return this.object(s, indent);
			default: throw new Error(`${this.schema.object}: unknown type ${t}`);
		}
	}

	// an object's type; args: leave out what uhttpd adds
	object(s: Json, indent: string, args = false): string {
		const required = new Set<string>(Array.isArray(s.required) ? s.required : []);
		const props = Object.entries<Json>(s.properties ?? {}).filter(([, p]) => !(args && this.injected(p)));
		const inner = `${indent}\t`;
		const lines = props.map(([k, p]) => {
			const d = p?.description ?? (typeof p?.$ref === 'string' ? this.def(p.$ref).description : undefined);
			return `${doc(d, inner)}${inner}${key(k)}${required.has(k) ? '' : '?'}: ${this.type(p, inner)};`;
		});
		const extra = s.additionalProperties;
		if (extra !== false && extra !== undefined && extra !== true) lines.push(`${inner}[key: string]: ${props.length ? 'unknown' : this.type(extra, inner)};`);
		else if (extra !== false && !args) lines.push(`${inner}[key: string]: unknown;`);
		if (!lines.length) return args ? 'Record<string, never>' : '{}';
		return `{\n${lines.join('\n')}\n${indent}}`;
	}
}

interface Contract {
	object: string;
	file: string;
	schema: Json;
}

export function contracts(): Contract[] {
	return readdirSync(API_DIR).filter(f => /^sewr(-[a-z]+)?\.json$/.test(f)).sort()
		.map(f => ({ file: f, schema: JSON.parse(readFileSync(join(API_DIR, f), 'utf8')) }))
		.map(c => ({ ...c, object: c.schema.object as string }))
		.sort((a, b) => (a.object === 'sewr' ? -1 : b.object === 'sewr' ? 1 : a.object.localeCompare(b.object)));
}

// the contract's version, rpcd/ucode/sewr's API (sewr info's api)
export function apiVersion(): number {
	const m = /^const API = (\d+);$/m.exec(readFileSync(SEWR, 'utf8'));
	if (!m) throw new Error(`no API constant in ${SEWR}`);
	return Number(m[1]);
}

export function contractText(): string {
	const all = contracts();
	const formats = new Set(all.map(c => c.schema.format));
	if (formats.size !== 1) throw new Error(`more than one envelope format: ${[...formats].join(', ')}`);
	const out: string[] = [
		'// Generated by ui/tools/client-api.ts from api/ubus/*.json: don\'t edit it, run',
		'// node ui/tools/client-api.ts. The types of sewr\'s ubus objects: each method\'s',
		'// args, result (refusals included) and refused codes. A result type says what',
		'// this version sends; a later one may add members, which a client ignores.',
		'',
		'// the envelope format of the files these come from',
		`export const CONTRACT_FORMAT = ${str([...formats][0])};`,
		'// the contract\'s version they describe (sewr info\'s api, api/README.md)',
		`export const API = ${apiVersion()};`,
		'',
	];
	for (const c of all) {
		const name = pascal(c.object);
		const w = new Writer(`${name}Defs`, c.schema);
		const defs = Object.entries<Json>(c.schema.$defs ?? {});
		if (defs.length) {
			out.push(`// what ${c.object}'s methods share`);
			out.push(`export interface ${name}Defs {`);
			for (const [k, d] of defs) out.push(`${doc(d.description, '\t')}\t${key(k)}: ${w.type(d, '\t')};`);
			out.push('}', '');
		}
		out.push(`${doc(`${c.object}: ${c.schema.description ?? ''}`.trim(), '')}export interface ${name}Methods {`);
		for (const [m, d] of Object.entries<Json>(c.schema.methods)) {
			const groups = (d.acl ?? []).map((a: Json) => `${a.group} (${a.access})`).join(', ');
			const notes = [
				d.description,
				groups && `ACL: ${groups}.`,
				d.stability === 'experimental' ? `Experimental: ${d.stability_note ?? ''}` : undefined,
				d.effects?.length ? `Effects: ${d.effects.join(', ')}.` : undefined,
			].filter(Boolean).join('\n');
			const refused = [...new Set<string>((d.refused ?? []).map((r: Json) => r.code))];
			out.push(`${doc(notes, '\t')}\t${key(m)}: {`);
			out.push(`\t\targs: ${w.object(d.args ?? {}, '\t\t', true)};`);
			out.push(`\t\tresult: ${w.type(d.result, '\t\t')};`);
			out.push(`\t\trefused: ${refused.length ? refused.map(str).join(' | ') : 'never'};`);
			out.push('\t};');
		}
		out.push('}', '');
	}
	out.push('// every sewr object, by its ubus name');
	out.push('export interface Contract {');
	for (const c of all) out.push(`\t${key(c.object)}: ${pascal(c.object)}Methods;`);
	out.push('}', '');
	out.push('// each object by its name in sewrApi (sewr-monitor: monitor)');
	out.push('export const OBJECTS = {');
	for (const c of all) out.push(`\t${key(short(c.object))}: ${str(c.object)},`);
	out.push('} as const;', '');
	out.push('// each object\'s methods');
	out.push('export const METHODS: { readonly [O in keyof Contract]: readonly (keyof Contract[O] & string)[] } = {');
	for (const c of all) out.push(`\t${key(c.object)}: [${Object.keys(c.schema.methods).map(str).join(', ')}],`);
	out.push('};', '');
	out.push('// the methods whose TIMEOUT is uncertain: the router may still carry the call out');
	out.push('export const UNCERTAIN: readonly string[] = [');
	for (const c of all)
		for (const [m, d] of Object.entries<Json>(c.schema.methods))
			if ((d.statuses ?? []).some((s: Json) => s.uncertain && s.status === 7)) out.push(`\t${str(`${c.object}.${m}`)},`);
	out.push('];', '');
	// (a union's first branch goes on a line of its own)
	return out.join('\n').replace(/ +\n/g, '\n');
}

// run as a script (by any path), not imported
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(import.meta.filename)) {
	const text = contractText();
	if (process.argv.includes('--check')) {
		let now = '';
		try {
			now = readFileSync(CONTRACT_FILE, 'utf8');
		} catch {
			// none yet
		}
		if (now !== text) {
			console.error('ui/client/src/contract.ts is not current: run node ui/tools/client-api.ts');
			process.exitCode = 1;
		}
	} else {
		writeFileSync(CONTRACT_FILE, text);
	}
}
