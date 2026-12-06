// A small JSON Schema (2020-12) validator for the subset api/*.json uses
// (api/README.md lists it), so the API tests and sewr-ext-check need no
// dependency.
// Keywords outside the subset aren't ignored silently: unknownKeywords()
// names them, and the test fails on any.
//
//   validate(schema, value, root?) → [] or ['/path: what's wrong', …]
//
// root is the document `$ref`s point into (`#/$defs/…`, any JSON pointer
// within it); it's schema itself by default. Lengths are JavaScript's
// (UTF-16 code units).

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
export type Schema = { [k: string]: any } | boolean;

const CHECKED = new Set([
	'type', 'enum', 'const', 'properties', 'required', 'additionalProperties', 'patternProperties', 'propertyNames',
	'minProperties', 'maxProperties', 'prefixItems', 'items', 'minItems', 'maxItems', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'minLength', 'maxLength', 'pattern',
	'anyOf', 'oneOf', 'allOf', 'not', 'if', 'then', 'else', '$ref', '$defs',
]);
const ANNOTATIONS = new Set(['title', 'description', 'default', 'examples', '$comment', '$schema', '$id', 'deprecated']);
// keywords whose value is a schema, a list of them, or a map of them
const SUB = new Set(['additionalProperties', 'propertyNames', 'items', 'not', 'if', 'then', 'else']);
const SUBS = new Set(['anyOf', 'oneOf', 'allOf', 'prefixItems']);
const MAPS = new Set(['properties', 'patternProperties', '$defs']);

// every keyword in schema (and the schemas inside it) the validator doesn't
// check and that isn't an annotation, as 'path: keyword'
export function unknownKeywords(schema: Schema, path = ''): string[] {
	if (typeof schema !== 'object' || schema === null) return [];
	const out: string[] = [];
	for (const [k, v] of Object.entries(schema)) {
		if (k.startsWith('x-') || ANNOTATIONS.has(k)) continue;
		if (!CHECKED.has(k)) out.push(`${path || '/'}: ${k}`);
		else if (SUB.has(k)) out.push(...unknownKeywords(v, `${path}/${k}`));
		else if (SUBS.has(k)) (v as Schema[]).forEach((s, i) => out.push(...unknownKeywords(s, `${path}/${k}/${i}`)));
		else if (MAPS.has(k)) for (const [n, s] of Object.entries(v as object)) out.push(...unknownKeywords(s, `${path}/${k}/${n}`));
	}
	return out;
}

const typeOf = (v: Json): string =>
	v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v === 'number' ? (Number.isInteger(v) ? 'integer' : 'number') : typeof v;

const typeOk = (want: string, v: Json) => {
	const t = typeOf(v);
	return want === t || (want === 'number' && t === 'integer');
};

function equal(a: Json, b: Json): boolean {
	if (a === b) return true;
	if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
	if (Array.isArray(a) !== Array.isArray(b)) return false;
	const ka = Object.keys(a), kb = Object.keys(b);
	return ka.length === kb.length && ka.every(k => equal((a as any)[k], (b as any)[k]));
}

// the schema a `$ref` (a JSON pointer in root) names
export function resolve(root: Schema, ref: string): Schema {
	if (!ref.startsWith('#')) throw new Error(`only local $refs: ${ref}`);
	let at: any = root;
	for (const part of ref.slice(1).split('/').filter(p => p !== '')) {
		const key = decodeURIComponent(part).replace(/~1/g, '/').replace(/~0/g, '~');
		if (at === null || typeof at !== 'object' || !Object.hasOwn(at, key)) throw new Error(`$ref ${ref}: nothing at ${key}`);
		at = at[key];
	}
	return at;
}

const patterns = new Map<string, RegExp>();
const re = (p: string) => {
	let r = patterns.get(p);
	if (!r) patterns.set(p, (r = new RegExp(p)));
	return r;
};

export function validate(schema: Schema, value: unknown, root: Schema = schema, path = ''): string[] {
	const v = value as Json;
	const at = path || '/';
	if (schema === true) return [];
	if (schema === false) return [`${at}: not allowed`];
	const s = schema;
	const errs: string[] = [];
	if (s.$ref !== undefined) errs.push(...validate(resolve(root, s.$ref), v, root, path));
	if (s.type !== undefined) {
		const types: string[] = Array.isArray(s.type) ? s.type : [s.type];
		if (!types.some(t => typeOk(t, v))) return [...errs, `${at}: ${typeOf(v)}, not ${types.join(' or ')}`];
	}
	if (s.enum !== undefined && !(s.enum as Json[]).some(e => equal(e, v))) errs.push(`${at}: ${JSON.stringify(v)} isn't one of ${JSON.stringify(s.enum)}`);
	if (s.const !== undefined && !equal(s.const, v)) errs.push(`${at}: ${JSON.stringify(v)}, not ${JSON.stringify(s.const)}`);
	if (typeof v === 'string') {
		if (s.minLength !== undefined && v.length < s.minLength) errs.push(`${at}: shorter than ${s.minLength}`);
		if (s.maxLength !== undefined && v.length > s.maxLength) errs.push(`${at}: longer than ${s.maxLength}`);
		if (s.pattern !== undefined && !re(s.pattern).test(v)) errs.push(`${at}: doesn't match ${s.pattern}`);
	}
	if (typeof v === 'number') {
		if (s.minimum !== undefined && v < s.minimum) errs.push(`${at}: below ${s.minimum}`);
		if (s.maximum !== undefined && v > s.maximum) errs.push(`${at}: above ${s.maximum}`);
		if (s.exclusiveMinimum !== undefined && v <= s.exclusiveMinimum) errs.push(`${at}: not above ${s.exclusiveMinimum}`);
		if (s.exclusiveMaximum !== undefined && v >= s.exclusiveMaximum) errs.push(`${at}: not below ${s.exclusiveMaximum}`);
	}
	if (Array.isArray(v)) {
		if (s.minItems !== undefined && v.length < s.minItems) errs.push(`${at}: fewer than ${s.minItems} items`);
		if (s.maxItems !== undefined && v.length > s.maxItems) errs.push(`${at}: more than ${s.maxItems} items`);
		// prefixItems: the first items, each by its own schema; items: those after them
		const prefix: Schema[] = s.prefixItems ?? [];
		prefix.forEach((sub, i) => i < v.length && errs.push(...validate(sub, v[i], root, `${path}/${i}`)));
		if (s.items !== undefined) v.forEach((x, i) => i >= prefix.length && errs.push(...validate(s.items, x, root, `${path}/${i}`)));
	}
	if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
		const keys = Object.keys(v);
		for (const k of s.required ?? []) if (!Object.hasOwn(v, k)) errs.push(`${at}: ${k} missing`);
		if (s.minProperties !== undefined && keys.length < s.minProperties) errs.push(`${at}: fewer than ${s.minProperties} members`);
		if (s.maxProperties !== undefined && keys.length > s.maxProperties) errs.push(`${at}: more than ${s.maxProperties} members`);
		for (const k of keys) {
			const p = `${path}/${k}`;
			if (s.propertyNames !== undefined) errs.push(...validate(s.propertyNames, k, root, `${p} (name)`));
			let matched = false;
			if (s.properties && Object.hasOwn(s.properties, k)) {
				matched = true;
				errs.push(...validate(s.properties[k], v[k], root, p));
			}
			for (const [pat, sub] of Object.entries<Schema>(s.patternProperties ?? {}))
				if (re(pat).test(k)) {
					matched = true;
					errs.push(...validate(sub, v[k], root, p));
				}
			if (!matched && s.additionalProperties !== undefined) {
				if (s.additionalProperties === false) errs.push(`${at}: ${k} isn't allowed`);
				else errs.push(...validate(s.additionalProperties, v[k], root, p));
			}
		}
	}
	if (s.allOf) for (const sub of s.allOf) errs.push(...validate(sub, v, root, path));
	if (s.anyOf) {
		const tries = (s.anyOf as Schema[]).map(sub => validate(sub, v, root, path));
		if (!tries.some(t => t.length === 0)) errs.push(`${at}: matches none of anyOf (${tries.map(t => t[0]).join('; ')})`);
	}
	if (s.oneOf) {
		const n = (s.oneOf as Schema[]).filter(sub => validate(sub, v, root, path).length === 0).length;
		if (n !== 1) errs.push(`${at}: matches ${n} of oneOf, not 1`);
	}
	if (s.not !== undefined && validate(s.not, v, root, path).length === 0) errs.push(`${at}: matches not`);
	if (s.if !== undefined) {
		const branch = validate(s.if, v, root, path).length === 0 ? s.then : s.else;
		if (branch !== undefined) errs.push(...validate(branch, v, root, path));
	}
	return errs;
}
