// The per-method reference for client authors (docs/api-reference.md),
// made from the contract files (api/ubus/*.json): each sewr object and
// method with its ACL grants, stability, arguments, result, statuses,
// refusals and notes, so the reference can't drift from the contract.
// core/test/api-docs.test.ts checks the file is current.
//
//   node tools/api-reference.ts           write docs/api-reference.md
//   node tools/api-reference.ts --check   exit 1 if the file isn't current

import { readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

type Json = any;
type Schema = Record<string, Json>;

const API = resolve(import.meta.dirname, '../../api/ubus');
export const REFERENCE_FILE = resolve(import.meta.dirname, '../../docs/api-reference.md');

// sewr first, then the others by name
export function contracts(dir = API): Json[] {
	return readdirSync(dir).filter(f => f.endsWith('.json') && f !== 'envelope.schema.json').sort()
		.map(f => JSON.parse(readFileSync(resolve(dir, f), 'utf8')))
		.sort((a, b) => (a.object === 'sewr' ? -1 : b.object === 'sewr' ? 1 : a.object < b.object ? -1 : 1));
}

// GitHub's heading anchors: lower case, only letters, digits, spaces, - and _, spaces as -
const slug = (heading: string): string => heading.toLowerCase().replace(/[^a-z0-9 _-]/g, '').replace(/ /g, '-');
const cell = (s: string): string => s.replace(/\|/g, '\\|');
const code = (v: unknown): string => (v === '' ? "`''`" : `\`${typeof v === 'string' ? v : JSON.stringify(v)}\``);
const sentence = (s: string | undefined): string => (!s ? '' : /[.!?:)]$/.test(s) ? s : `${s}.`);
const link = (see: string): string => `[${see.replace(/^procedures\.md#/, 'procedures: ')}](../api/ubus/${see})`;

const methodHeading = (object: string, method: string) => `${object} ${method}`;
const typeHeading = (object: string, name: string) => `${object} type ${name}`;

class Renderer {
	readonly object: string;
	readonly defs: Record<string, Schema>;
	readonly used = new Set<string>(); // complex defs linked to, listed under the object's types

	constructor(c: Json) {
		this.object = c.object;
		this.defs = c.$defs ?? {};
	}

	#def(s: Schema): [string, Schema] | undefined {
		const m = typeof s.$ref === 'string' ? /^#\/\$defs\/(.+)$/.exec(s.$ref) : null;
		if (!m || !this.defs[m[1]]) return undefined;
		return [m[1], this.defs[m[1]]];
	}

	// a $ref deeper than #/$defs/NAME, resolved: shown as if written in place
	#flat(s: Schema): Schema {
		if (typeof s.$ref !== 'string' || this.#def(s) || !s.$ref.startsWith('#/')) return s;
		let at: Json = { $defs: this.defs };
		for (const k of s.$ref.slice(2).split('/')) at = at?.[k.replace(/~1/g, '/').replace(/~0/g, '~')];
		if (!at || typeof at !== 'object') throw new Error(`${this.object}: no ${s.$ref}`);
		return { ...at, ...Object.fromEntries(Object.entries(s).filter(([k]) => k !== '$ref')) };
	}

	// too big for one line: an object with members, an anyOf of such, a list of such
	complex(s: Schema): boolean {
		s = this.#flat(s);
		const d = this.#def(s);
		if (d) return this.complex(d[1]);
		if (s.properties && Object.keys(s.properties).length) return !this.#small(s);
		if (Array.isArray(s.anyOf)) return s.anyOf.some((b: Schema) => this.complex(b) && !this.#def(b));
		if (s.items) return this.complex(s.items) && !this.#def(s.items);
		if (s.additionalProperties && typeof s.additionalProperties === 'object') return this.complex(s.additionalProperties);
		return false;
	}

	// an object of up to four members, each one simple and unexplained: shown on one line
	#small(s: Schema): boolean {
		const props = Object.values((s.properties ?? {}) as Record<string, Schema>);
		const plain = (p: Schema): boolean => {
			const d = this.#def(p);
			return d ? plain(d[1]) : Object.keys(p).every(k => ['type', 'const', 'enum'].includes(k)) && !Array.isArray(p.type) && p.type !== 'array' && p.type !== 'object';
		};
		return props.length <= 4 && props.every(p => !p.description && plain(p));
	}

	// a schema as a short type, or the link to its type entry
	type(s: Schema): string {
		s = this.#flat(s);
		const d = this.#def(s);
		if (d) {
			if (!this.complex(d[1])) return this.type(d[1]);
			this.used.add(d[0]);
			return `[${d[0]}](#${slug(typeHeading(this.object, d[0]))})`;
		}
		if ('const' in s) return code(s.const);
		if (Array.isArray(s.enum)) return s.enum.map(code).join(' | ');
		if (Array.isArray(s.anyOf)) return s.anyOf.map((b: Schema) => this.type(b)).join(' or ');
		const types: string[] = Array.isArray(s.type) ? s.type : s.type ? [s.type] : [];
		const main = types.filter(t => t !== 'null');
		let text = main.map(t => this.#one(t, s)).join(' or ') || (types.length ? '' : 'any');
		if (types.includes('null')) text = text ? `${text} or null` : 'null';
		return text;
	}

	#one(t: string, s: Schema): string {
		const range = (lo: unknown, hi: unknown, unit = '') => (lo !== undefined && hi !== undefined ? `${lo}–${hi}${unit}`
			: lo !== undefined ? `at least ${lo}${unit}` : hi !== undefined ? `at most ${hi}${unit}` : '');
		const parts: string[] = [];
		if (t === 'string') {
			const r = s.minLength === 1 && s.maxLength === undefined ? 'not empty' : range(s.minLength, s.maxLength, ' bytes');
			if (r) parts.push(r);
			if (s.pattern) parts.push(`matching ${code(s.pattern)}`);
		} else if (t === 'integer' || t === 'number') {
			const r = range(s.minimum ?? (s.exclusiveMinimum !== undefined ? `>${s.exclusiveMinimum}` : undefined), s.maximum);
			if (r) parts.push(r);
		} else if (t === 'array') {
			const r = range(s.minItems, s.maxItems, ' items');
			const item = s.items ? this.type(s.items) : '';
			const of = !s.items ? 'list' : this.complex(s.items) && !this.#def(s.items) ? 'list of objects'
				: `list of ${item.replace(/^(string|integer|number|boolean|object)(,|$)/, (_, w) => `${w}s`)}`;
			return r ? `${of}, ${r}` : of;
		} else if (t === 'object') {
			if (s.properties && Object.keys(s.properties).length) {
				const required = new Set<string>(s.required ?? []);
				const members = Object.entries(s.properties as Record<string, Schema>)
					.map(([k, p]) => `${k}${required.has(k) ? '' : '?'}: ${'const' in p ? JSON.stringify(p.const) : this.type(p).replace(/`/g, '')}`);
				return `\`{ ${members.join(', ')} }\``;
			}
			const ap = s.additionalProperties;
			if (ap && typeof ap === 'object' && !s.properties) return `object of names to ${this.complex(ap) && !this.#def(ap) ? 'objects' : this.type(ap)}`;
			return 'object';
		}
		return parts.length ? `${t}, ${parts.join(', ')}` : t;
	}

	// a complex schema's parts as nested bullets
	parts(s: Schema, depth = 0): string[] {
		s = this.#flat(s);
		const pad = '  '.repeat(depth);
		if (this.#def(s)) return [];
		const out: string[] = [];
		if (Array.isArray(s.anyOf)) {
			for (const b of (s.anyOf as Schema[]).map(x => this.#flat(x))) {
				const bd = this.#def(b);
				const shown = bd ? bd[1] : b;
				const title = shown.title ?? (this.complex(b) ? 'object' : 'or');
				const what = !this.complex(b) || bd ? `: ${this.type(b)}` : '';
				out.push(`${pad}- **${title}**${what}${shown.description ? `${what ? '.' : ':'} ${sentence(shown.description)}` : ''}`);
				if (!bd && this.complex(b)) out.push(...this.parts(b, depth + 1));
			}
			return out;
		}
		if (s.properties) {
			const required = new Set<string>(s.required ?? []);
			for (const [name, raw] of Object.entries(s.properties as Record<string, Schema>)) {
				const p = this.#flat(raw);
				const pd = this.#def(p);
				const desc = p.description ?? (pd && !this.complex(pd[1]) ? pd[1].description : undefined);
				const inline = this.complex(p) && !pd ? (Array.isArray(p.anyOf) ? 'one of' : p.items ? this.type(p) : 'object') : this.type(p);
				out.push(`${pad}- \`${name}\`${required.has(name) ? '' : ' (optional)'}: ${inline}${desc ? `. ${sentence(desc)}` : ''}`);
				if (this.complex(p) && !pd) out.push(...this.parts(p.items && !p.properties ? p.items : p, depth + 1));
			}
			return out;
		}
		if (s.items) return this.parts(s.items, depth);
		if (s.additionalProperties && typeof s.additionalProperties === 'object') return this.parts(s.additionalProperties, depth);
		return out;
	}

	result(s: Schema): string[] {
		if (!this.complex(s) || this.#def(s)) return [`**Result**: ${this.type(s)}${s.description ? `. ${sentence(s.description)}` : ''}`];
		const head = Array.isArray(s.anyOf) ? 'one of' : s.items && !s.properties ? 'a list of objects' : 'an object';
		return [`**Result**, ${head}${s.description ? ` (${s.description.replace(/\.$/, '')})` : ''}:`, '', ...this.parts(s)];
	}

	args(s: Schema): string[] {
		const props = Object.entries((s.properties ?? {}) as Record<string, Schema>).filter(([, p]) => {
			const d = this.#def(p);
			return !(p['x-injected'] || (d && d[1]['x-injected']));
		});
		if (!props.length) return ['**Arguments**: none.'];
		const required = new Set<string>(s.required ?? []);
		const rows = props.map(([name, p]) => {
			const d = this.#def(p);
			const desc = p.description ?? (d && !this.complex(d[1]) ? d[1].description : undefined);
			const when = required.has(name) ? 'required' : 'default' in p ? `default ${code(p.default)}` : 'optional';
			return `| \`${name}\` | ${cell(this.type(p))} | ${when} | ${cell(sentence(desc))} |`;
		});
		return ['**Arguments**:', '', '| Name | Type | | Description |', '|---|---|---|---|', ...rows];
	}
}

function method(r: Renderer, name: string, m: Json): string[] {
	const out = [`### ${methodHeading(r.object, name)}`, '', sentence(m.description), ''];
	out.push(`- **ACL**: ${m.acl.map((a: Json) => `\`${a.group}\` (${a.access})`).join(', ')}`);
	out.push(`- **Stability**: ${m.stability}${m.stability_note ? `. ${sentence(m.stability_note)}` : ''}`);
	if (m.effects?.length) out.push(`- **Effects**: ${m.effects.join(', ')}`);
	out.push('', ...r.args(m.args), '', ...r.result(m.result), '');
	if (m.statuses?.length) {
		out.push('**Statuses**:', '', '| Status | When |', '|---|---|');
		for (const st of m.statuses) out.push(`| ${st.status} ${st.name}${st.uncertain ? ' (uncertain)' : ''} | ${cell(st.when)} |`);
		out.push('');
	}
	if (m.refused?.length) {
		out.push('**Refused**:', '', '| Code | When |', '|---|---|');
		for (const x of m.refused) out.push(`| \`${x.code}\` | ${cell(x.when)} |`);
		out.push('');
	}
	if (m.errors?.length) {
		out.push('**Text for people** (don\'t match on it):', '');
		for (const e of m.errors) out.push(`- \`${e.at}\`: ${e.when}`);
		out.push('');
	}
	if (m.notes?.length) {
		out.push('**Notes**:', '');
		for (const n of m.notes) out.push(`- ${sentence(n)}`);
		out.push('');
	}
	if (m.see?.length) out.push(`See ${m.see.map(link).join(', ')}.`, '');
	return out;
}

function object(c: Json): string[] {
	const r = new Renderer(c);
	const names = Object.keys(c.methods);
	const out = [
		`## ${c.object}`, '',
		`${sentence(c.description)} Package \`${c.package}\`; contract: [api/ubus/${c.object}.json](../api/ubus/${c.object}.json).`, '',
		'| Method | ACL | Stability |', '|---|---|---|',
		...names.map(n => {
			const m = c.methods[n];
			return `| [${n}](#${slug(methodHeading(c.object, n))}) | ${m.acl.map((a: Json) => `${a.group} (${a.access})`).join(', ')} | ${m.stability} |`;
		}),
		'',
	];
	for (const n of names) out.push(...method(r, n, c.methods[n]));
	// the types linked to, and those they link to in turn
	const done = new Set<string>();
	const types: string[] = [];
	for (let more = true; more;) {
		more = false;
		for (const name of [...r.used].sort()) {
			if (done.has(name)) continue;
			done.add(name);
			more = true;
			const s = r.defs[name];
			types.push(`### ${typeHeading(c.object, name)}`, '');
			if (s.description) types.push(sentence(s.description), '');
			types.push(...(Array.isArray(s.anyOf) ? ['One of:', '', ...r.parts(s)] : r.parts(s)), '');
		}
	}
	return [...out, ...types];
}

export function referenceText(dir = API): string {
	const all = contracts(dir);
	const lines = [
		'<!-- Generated by ui/tools/api-reference.ts from api/ubus/*.json; don\'t edit by hand. -->',
		'',
		'# sewr API reference',
		'',
		'Every method of sewr\'s ubus objects, made from the contract files in',
		'[api/ubus](../api/ubus). [api.md](api.md) is the guide: how to call them,',
		'the procedures that span calls, errors and ACLs.',
		'',
		'Each method lists the ACL groups that grant it (a login needs one), whether',
		'it\'s stable, its arguments (`ubus_rpc_session`, which uhttpd adds, left out),',
		'the `data` of an OK reply `[0, data]`, and the ubus statuses and `refused`',
		'codes it answers besides those every method can answer',
		'([api.md, Errors](api.md#errors)). A status marked uncertain may leave the',
		'work still to happen: ask before assuming either way. Members not listed',
		'may be added by a later version; ignore them. Text in replies is for',
		'people: don\'t match on it.',
		'',
		'| Object | Package | Methods |',
		'|---|---|---|',
		...all.map(c => `| [${c.object}](#${slug(c.object)}) | ${c.package} | ${Object.keys(c.methods).length} |`),
		'',
	];
	for (const c of all) lines.push(...object(c));
	return `${lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
}

// run as a script (by any path), not imported
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(import.meta.filename)) {
	if (process.argv.includes('--check')) {
		let now = '';
		try {
			now = readFileSync(REFERENCE_FILE, 'utf8');
		} catch { /* missing: not current */ }
		if (now !== referenceText()) {
			console.error('docs/api-reference.md is not current: run node ui/tools/api-reference.ts');
			process.exit(1);
		}
	} else writeFileSync(REFERENCE_FILE, referenceText());
}
