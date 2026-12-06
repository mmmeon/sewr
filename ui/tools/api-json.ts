// How the generated files under api/ are written (api/ext/format-2.json,
// api/theme.json): tabs, and on one line what fits in 100 characters, or
// a list of short plain values, so a change shows as a small diff.

const flat = (v: unknown): string => (Array.isArray(v) ? (v.length ? `[ ${v.map(flat).join(', ')} ]` : '[]')
	: v !== null && typeof v === 'object' ? (Object.keys(v).length ? `{ ${Object.entries(v).map(([k, x]) => `${JSON.stringify(k)}: ${flat(x)}`).join(', ')} }` : '{}')
	: JSON.stringify(v));
export function apiJson(v: unknown, indent = ''): string {
	const one = flat(v);
	const short = Array.isArray(v) && v.every(x => typeof x === 'number' || (typeof x === 'string' && x.length <= 40));
	if (short || one.length + indent.length * 4 <= 100 || v === null || typeof v !== 'object') return one;
	const inner = `${indent}\t`;
	if (Array.isArray(v)) return `[\n${v.map(x => inner + apiJson(x, inner)).join(',\n')}\n${indent}]`;
	return `{\n${Object.entries(v).map(([k, x]) => `${inner}${JSON.stringify(k)}: ${apiJson(x, inner)}`).join(',\n')}\n${indent}}`;
}
