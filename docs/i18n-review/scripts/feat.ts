// Dump every t() call in ui/{core,web,tui}/src (not demo) with its ancestors, compactly.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parseSource, kindAt, messagesIn } from '/home/who/r/sewr/ui/web/dev/i18n.ts';

const UI = '/home/who/r/sewr/ui';
type N = { type: string; start: number; end: number; [k: string]: any };
const lit = (n: N | undefined): any => {
	if (!n) return undefined;
	if (n.type === 'Literal') return n.value;
	if (n.type === 'TemplateLiteral' && n.expressions.length === 0) return n.quasis[0].value.cooked;
	if (n.type === 'UnaryExpression' && n.operator === '!' && n.argument.type === 'Literal') return !n.argument.value;
	return undefined;
};
const keyName = (k: N | undefined): string => (k ? (k.name ?? k.value ?? (k.type === 'PrivateIdentifier' ? '#' + k.name : '')) : '') + '';
const calleeName = (c: N): string => {
	if (c.type === 'Identifier') return c.name;
	if (c.type === 'MemberExpression') {
		const p = c.property;
		const pn = p.type === 'PrivateIdentifier' ? '#' + p.name : p.name ?? '';
		const o = c.object.type === 'Identifier' ? c.object.name : c.object.type === 'ThisExpression' ? 'this' : c.object.type === 'MemberExpression' ? calleeName(c.object) : '?';
		return o + '.' + pn;
	}
	return '?';
};
const sources = (dir: string): string[] => readdirSync(dir).flatMap(f => {
	const p = join(dir, f);
	if (statSync(p).isDirectory()) return f === 'demo' ? [] : sources(p);
	return /\.tsx?$/.test(f) && !f.endsWith('.d.ts') ? [p] : [];
});
const out: any[] = [];
for (const file of ['core/src', 'web/src', 'tui/src'].flatMap(r => sources(join(UI, r)))) {
	const code = readFileSync(file, 'utf8');
	const msgs = messagesIn(code, file);
	if (!msgs.length) continue;
	const byStart = new Map(msgs.map(m => [m.call.start, m]));
	const ast = parseSource(code, file);
	const src = (n: N | undefined) => (n ? code.slice(n.start, n.end) : '');
	const anc: N[] = [];
	const visit = (node: any) => {
		if (!node || typeof node !== 'object') return;
		if (Array.isArray(node)) return node.forEach(visit);
		const n = node as N;
		const typed = typeof n.type === 'string';
		if (typed && n.type === 'CallExpression' && byStart.has(n.start)) {
			const m = byStart.get(n.start)!;
			const chain: any[] = [];
			let child: N = n;
			for (let i = anc.length - 1; i >= 0; i--) {
				const a = anc[i];
				const T = a.type;
				if (T === 'CallExpression' || T === 'NewExpression') {
					const args = a.arguments as N[];
					const ai = args.findIndex(x => x === child);
					chain.push({ t: T === 'NewExpression' ? 'new' : 'call', name: calleeName(a.callee), arg: ai, a0: lit(args[0]) });
				} else if (T === 'JSXElement') {
					const o = a.openingElement;
					const at = (nm: string) => o.attributes.find((x: N) => x.type === 'JSXAttribute' && x.name.name === nm);
					const v = (nm: string) => { const x = at(nm); if (!x) return undefined; const l = lit(x.value); return l !== undefined ? l : x.value?.type === 'JSXExpressionContainer' ? (lit(x.value.expression) ?? '{' + src(x.value.expression).slice(0, 80) + '}') : true; };
					const nm = o.name.name ?? (o.name.property?.name ?? '');
					chain.push({ t: 'jsx', tag: nm, cls: v('class') ?? v('className'), role: v('role'), state: v('data-state'), aside: v('data-aside'), color: v('color'), attr: child === a.openingElement ? 1 : 0 });
				} else if (T === 'Property') {
					if (child === a.key) { child = a; continue; }
					const obj = anc[i - 1];
					const sib: any = {};
					if (obj?.type === 'ObjectExpression') for (const p of obj.properties) if (p.type === 'Property' && p !== a) { const l = lit(p.value); sib[keyName(p.key)] = l !== undefined ? l : (p.value.type === 'ArrowFunctionExpression' || p.value.type === 'FunctionExpression' ? 'fn' : '?'); }
					chain.push({ t: 'prop', key: keyName(a.key), kind: a.kind, sib });
				} else if (T === 'FunctionDeclaration' || T === 'FunctionExpression' || T === 'ArrowFunctionExpression') {
					let name = a.id?.name ?? '';
					const p = anc[i - 1];
					if (!name && p) {
						if (p.type === 'VariableDeclarator') name = p.id.name ?? '';
						else if (p.type === 'Property' || p.type === 'MethodDefinition' || p.type === 'PropertyDefinition') name = keyName(p.key);
					}
					chain.push({ t: 'fn', name, ret: a.returnType ? src(a.returnType.typeAnnotation).slice(0, 80) : '', inParams: a.params?.includes?.(child) ? 1 : 0 });
				} else if (T === 'VariableDeclarator') {
					chain.push({ t: 'var', name: a.id?.name ?? '', type: a.id?.typeAnnotation ? src(a.id.typeAnnotation.typeAnnotation).slice(0, 80) : '' });
				} else if (T === 'PropertyDefinition') {
					chain.push({ t: 'cprop', name: keyName(a.key) });
				} else if (T === 'MethodDefinition') {
					chain.push({ t: 'method', name: keyName(a.key), kind: a.kind });
				} else if (T === 'TSAsExpression' || T === 'TSSatisfiesExpression') {
					chain.push({ t: 'as', type: src(a.typeAnnotation).slice(0, 80) });
				} else if (T === 'MemberExpression' && a.computed && child === a.object) {
					chain.push({ t: 'index' });
				} else if (T === 'ConditionalExpression') {
					chain.push({ t: 'cond', test: child === a.test ? 1 : 0 });
				} else if (T === 'ReturnStatement') {
					chain.push({ t: 'ret' });
				} else if (T === 'ThrowStatement') {
					chain.push({ t: 'throw' });
				} else if (T === 'ClassDeclaration' || T === 'ClassExpression') {
					chain.push({ t: 'class', name: a.id?.name ?? '', sup: a.superClass ? src(a.superClass) : '' });
				} else if (T === 'AssignmentExpression') {
					chain.push({ t: 'assign', left: src(a.left).slice(0, 60) });
				}
				child = a;
			}
			const line = code.slice(0, n.start).split('\n').length;
			out.push({ id: m.id, en: m.english, at: `${file.slice(UI.length + 1)}:${line}`, now: kindAt(m), place: m.place, chain });
		}
		if (typed) anc.push(n);
		for (const k in n) if (k !== 'type' && k !== 'start' && k !== 'end') visit(n[k]);
		if (typed) anc.pop();
	};
	visit(ast);
}
console.log(JSON.stringify(out));
console.error('calls', out.length);
