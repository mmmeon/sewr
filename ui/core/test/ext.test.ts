// Extensions (docs/extensions.md): definitions of format 2, refused or a
// contribution left out, keys read before checking and who holds them,
// guards, labels, the slot API with a fixture slot, and the third request
// at sign-in (views/ext-list.ts). Pages themselves: plugin-page.test.ts.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { accessKey } from '../src/client.ts';
import { extGuardsNeeds, extListNeeds } from '../src/access.ts';
import { checkDefinition, checkExtensions, contributionKeys, contributionState, type Extensions, filesKey, guardKey, slotContributions } from '../src/ext.ts';
import { keys, name, OPTION, text } from '../src/ext-check.ts';
import type { PluginPage } from '../src/plugin-page.ts';
import { type Slot, SLOTS } from '../src/slots.ts';
import { EXT_DENIED, EXT_MISSING, loadExtList, recheckExtList, sewrVersionNote } from '../src/views/ext-list.ts';
import { router } from './router.ts';

// a definition with menu pages (each { title, sub?, when? }) and a guard
function def(id: string, pages: object[] = [{}], extra: object = {}) {
	return {
		sewr: 2, id,
		guards: { tool: { file: '/usr/bin/tool' } },
		sources: { info: { object: 'system', method: 'info', parse: { as: 'json' } } },
		contribute: pages.map((p, i) => ({
			slot: 'menu', title: `${id} ${i}`, blocks: [{ type: 'values', source: 'info', items: [{ label: 'Up', field: 'uptime' }] }], ...p,
		})),
		...extra,
	};
}
const file = (name: string, d: unknown) => ({ name, text: typeof d === 'string' ? d : JSON.stringify(d) });
const contributions = (e: Extensions) => e.definitions.flatMap(d => d.contributions);
const ok = (f: string, d: unknown) => {
	const r = checkDefinition(f, d);
	if (!r.ok) assert.fail(r.error);
	return r.def;
};

test('format 2: a definition\'s pages are its menu contributions, at #/p/ID and #/p/ID/SUB', () => {
	const d = ok('tool.json', def('tool', [{}, { sub: 'logs', title: 'Logs' }]));
	assert.deepEqual(d.contributions.map(c => [c.slot, c.key, (c.value as PluginPage).path]),
		[['menu', 'tool.json/', '/p/tool'], ['menu', 'tool.json/logs', '/p/tool/logs']]);
	// two of one key in one definition: refused
	assert.match((checkDefinition('tool.json', def('tool', [{}, {}])) as any).error, /second menu contribution of the same key/);
	assert.match((checkDefinition('tool.json', def('tool', [{ sub: 'a' }, { sub: 'a' }])) as any).error, /second menu/);
	assert.match((checkDefinition('tool.json', def('tool', [{ sub: 'A b' }])) as any).error, /sub: not a valid name/);
	// limits: 16 contributions, 8 guards
	assert.match((checkDefinition('tool.json', def('tool', Array.from({ length: 17 }, (_, i) => ({ sub: `p${i}` })))) as any).error, /more than 16/);
	const guards = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`g${i}`, { uci: 'network' }]));
	assert.match((checkDefinition('tool.json', def('tool', [{}], { guards })) as any).error, /more than 8/);
});

test('format 2: a page uses only the shared entries it names, and through them the rest', () => {
	const d = ok('tool.json', {
		...def('tool'),
		inputs: { span: { label: 'Span', choices: [['60', 'Minute']] } },
		sources: {
			info: { object: 'system', method: 'info', parse: { as: 'json' }, then: ['board'] },
			board: { object: 'system', method: 'board', parse: { as: 'json' }, params: { s: { input: 'span' } } },
			other: { object: 'system', method: 'info', parse: { as: 'json' } },
		},
		actions: { go: { label: 'Go', call: { object: 'file', method: 'exec', params: { command: '/usr/bin/tool' } }, refresh: ['other'] }, unused: { label: 'U', call: { object: 'x', method: 'y' } } },
		contribute: [
			{ slot: 'menu', title: 'A', blocks: [{ type: 'values', source: 'info', items: [{ label: 'Up', field: 'uptime' }] }] },
			{ slot: 'menu', sub: 'b', title: 'B', blocks: [{ type: 'actions', actions: ['go'] }] },
		],
	});
	const [a, b] = d.contributions.map(c => c.value as PluginPage);
	assert.deepEqual([[...a.sources.keys()], [...a.inputs.keys()], [...a.actions.keys()]], [['info', 'board'], ['span'], []]);
	assert.deepEqual([[...b.sources.keys()], [...b.actions.keys()]], [['other'], ['go']]);
});

test('format 2: what the client doesn\'t know in a shared entry leaves out what uses it, directly or through another, and nothing else', () => {
	const sources = {
		info: { object: 'system', method: 'info', parse: { as: 'json' } },
		odd: { object: 'system', method: 'info', parse: { as: 'xml' } },
		via: { object: 'system', method: 'board', parse: { as: 'json' }, then: ['odd'] },
	};
	const page = (source: string, sub?: string) => ({ slot: 'menu', ...(sub ? { sub } : {}), title: source, blocks: [{ type: 'values', source, items: [{ label: 'x', field: 'x' }] }] });
	const d = ok('tool.json', { ...def('tool'), sources, contribute: [page('info'), page('odd', 'odd'), page('via', 'via')] });
	assert.deepEqual(d.contributions.map(c => [c.left, c.newer]), [
		[undefined, undefined],
		['sources.odd.parse.as: unknown parse.as “xml”', true],
		['sources.odd.parse.as: unknown parse.as “xml”', true],
	]);
	// a button's refresh too
	const d2 = ok('tool.json', {
		...def('tool'), sources,
		actions: { go: { label: 'Go', call: { object: 'x', method: 'y' }, refresh: ['odd'] } },
		contribute: [{ slot: 'menu', title: 'T', blocks: [{ type: 'actions', actions: ['go'] }] }],
	});
	assert.match(d2.contributions[0].left!, /parse.as/);
	// an unknown guard kind or feature: only contributions whose when names it
	const d3 = ok('tool.json', {
		...def('tool', [{ when: ['new'] }, { sub: 'b', when: ['feat'] }, { sub: 'c', when: ['tool'] }]),
		guards: { tool: { file: '/usr/bin/tool' }, new: { kernelModule: 'gre' }, feat: { feature: 'hostapd:mlo' } },
	});
	assert.deepEqual(d3.contributions.map(c => c.left), ['guards.new: unknown guard “kernelModule”', 'guards.feat.feature: unknown feature “hostapd:mlo”', undefined]);
	// whatever the value of a kind it doesn't know (a newer kind may take a list)
	const d4 = ok('tool.json', { ...def('tool', [{ when: ['mods'] }, { sub: 'b' }]), guards: { mods: { kernelModule: ['gre', 'ip_gre'] } } });
	assert.deepEqual(d4.contributions.map(c => c.left), ['guards.mods: unknown guard “kernelModule”', undefined]);
	// but a fault in an unused entry refuses the definition
	assert.match((checkDefinition('tool.json', { ...def('tool'), sources: { ...sources, bad: { object: 'session', method: 'list', parse: { as: 'json' } } } }) as any).error, /may not call session/);
});

test('format 2: guards are { kind: value } with values in their kind\'s character set; when names guards the definition has', () => {
	const g = (guards: object) => checkDefinition('tool.json', def('tool', [{ when: Object.keys(guards) }], { guards }));
	for (const v of [{ file: '/usr/bin/../../etc/shadow' }, { file: '/etc/shadow' }, { file: '/usr/bin/a b' }, { file: 'usr/bin/x' }, { file: '/usr//bin' },
		{ uci: '../x' }, { ubus: 'a b' }, { netifdProto: '-x' }, { file: '/usr/bin/x', uci: 'y' }, { file: 1 }])
		assert.equal(g({ x: v }).ok, false, JSON.stringify(v));
	for (const v of [{ file: '/usr/bin/tool' }, { file: '/etc/init.d/ddns' }, { file: '/lib/netifd/proto/gre.sh' }, { uci: 'ddns' }, { ubus: 'network.wireless' },
		{ netifdProto: 'wireguard' }, { feature: 'hostapd:eap' }])
		assert.ok(g({ x: v }).ok, JSON.stringify(v));
	assert.match((checkDefinition('tool.json', def('tool', [{ when: ['nope'] }])) as any).error, /no guard “nope”/);
});

test('format 2: labels may be { text, key }; the text is shown', () => {
	const d = ok('tool.json', def('tool', [{ title: { text: 'Speed test', key: 'speedtest.title' }, intro: { text: 'Hi', key: 'speedtest.intro' } }]));
	assert.deepEqual([(d.contributions[0].value as PluginPage).title, (d.contributions[0].value as PluginPage).intro], ['Speed test', 'Hi']);
	assert.equal(checkDefinition('tool.json', def('tool', [{ title: { text: 'T', key: 'Bad Key' } }])).ok, false);
	assert.equal(checkDefinition('tool.json', def('tool', [{ title: { text: 'T' } }])).ok, false);
	assert.equal(checkDefinition('tool.json', def('tool', [{ title: { text: '', key: 'a' } }])).ok, false);
	assert.match(ok('tool.json', def('tool', [{ title: { text: 'T', key: 'a', plural: 'x' } }])).contributions[0].left!, /unknown key “plural”/);
});

test('keys: read from the file\'s name before checking, refused or not; the first file in the index keeps a key, a built-in always', () => {
	const fixture: Slot<string> = {
		key: (_f, raw) => (typeof raw.proto === 'string' && /^[a-z]{1,8}$/.test(raw.proto) ? raw.proto : undefined),
		check: (raw, at) => name(keys(raw, at, ['slot', 'when', 'proto'], ['proto']).proto, `${at}.proto`, OPTION),
		uses: () => ({ inputs: new Set(), sources: new Set(), actions: new Set() }),
		builtIns: ['static'],
	};
	SLOTS['test.proto'] = fixture as Slot<unknown>;
	try {
		const p = (id: string, proto: unknown, extra: object = {}) => ({ sewr: 2, id, contribute: [{ slot: 'test.proto', proto }], ...extra });
		// a refused a.json holds a's keys (its file's name, not its id)
		assert.deepEqual(contributionKeys('a.json', { ...p('ddns', 'gre'), id: 'ddns' }), [{ slot: 'test.proto', key: 'gre' }]);
		assert.deepEqual(contributionKeys('a.json', { sewr: 1, contribute: [{ slot: 'test.proto', proto: 'gre' }] }), []);
		assert.deepEqual(contributionKeys('a.json', p('a', 7)), []);
		const e = checkExtensions([
			file('a.json', { ...p('a', 'gre'), oops: true }),   // refused, still holds gre
			file('b.json', p('b', 'gre')),
			file('c.json', p('c', 'ipip')),
			file('d.json', p('d', 'ipip')),
			file('e.json', p('e', 'static')),
		]);
		assert.deepEqual(e.refused.map(r => r.file), ['a.json']);
		assert.deepEqual(contributions(e).map(c => [c.file, c.left]), [
			['b.json', 'a.json, which comes first, holds the same test.proto key though it was refused'],
			['c.json', undefined],
			['d.json', 'c.json makes the same test.proto contribution and comes first: it\'s kept'],
			['e.json', 'sewr has this test.proto contribution built in'],
		]);
		// the slot's parts: its built-in (as its screen gives it) first, then what shows
		assert.deepEqual(slotContributions<string>('test.proto', e, new Map(), [{ key: 'static', value: 'static' }]).shown,
			[{ value: 'static' }, { value: 'ipip', file: 'c.json' }]);
	} finally {
		delete SLOTS['test.proto'];
	}
});

test('guards: shown when all are present; absent hides silently; unknown or unanswered leaves out, said', () => {
	const d = ok('tool.json', def('tool', [{ when: ['tool'] }]));
	const c = d.contributions[0];
	const k = guardKey(c.guards[0]);
	assert.equal(k, 'file:/usr/bin/tool');
	assert.deepEqual(contributionState(c, new Map([[k, true]])), { shown: true });
	assert.deepEqual(contributionState(c, new Map([[k, false]])), { absent: true });
	assert.match((contributionState(c, new Map([[k, null]])) as any).left, /a newer sewr on the router may/);
	assert.match((contributionState(c, new Map()) as any).left, /couldn't be checked/);
	// a built-in hides only on a definite absent
	SLOTS['test.card'] = { key: () => undefined, check: () => 0, uses: () => ({ inputs: new Set(), sources: new Set(), actions: new Set() }), builtIns: ['eap'] } as Slot<unknown>;
	try {
		const k2 = 'feature:hostapd:eap';
		const eap = [{ key: 'eap', value: 'eap', guards: [{ kind: 'feature' as const, value: 'hostapd:eap' }] }];
		assert.equal(slotContributions('test.card', undefined, new Map(), eap).shown.length, 1);
		assert.equal(slotContributions('test.card', undefined, new Map([[k2, null]]), eap).shown.length, 1);
		assert.equal(slotContributions('test.card', undefined, new Map([[k2, false]]), eap).shown.length, 0);
	} finally {
		delete SLOTS['test.card'];
	}
});

test('sign-in, third request: every guard once and the pages\' access in one request; pages by their guards', async () => {
	const answers: Record<string, boolean | null> = { 'file:/usr/bin/tool': true, 'file:/usr/bin/gone': false, 'feature:hostapd:eap': null };
	const r = router({
		'sewr-ext.guards': (p: any) => ({ result: [0, { answers: p.guards.map((g: any) => answers[`${g.kind}:${g.value}`]) }] }),
		'session.access': { result: [0, { access: true }] },
	});
	const guards = { tool: { file: '/usr/bin/tool' }, gone: { file: '/usr/bin/gone' }, eap: { feature: 'hostapd:eap' } };
	const reply = {
		files: [
			file('a.json', def('a', [{ when: ['tool'] }, { sub: 'b', when: ['gone'] }, { sub: 'c', when: ['eap'] }, { sub: 'd' }], { guards })),
			file('b.json', def('b', [{ when: ['tool', 'eap'] }], { guards })),
		],
		version: '0.2.0-r1',
	};
	const startup = new Map([...extListNeeds, ...extGuardsNeeds].map(c => [accessKey(c), true]));
	const l = await loadExtList(r.ubus, reply, startup, { reserved: [], newer: 'a newer sewr-web may know it' });
	assert.equal(r.requests.length, 1, 'one request');
	assert.deepEqual(r.requests[0].filter(c => c === 'sewr-ext.guards').length, 1);
	assert.deepEqual(r.bodies[0][0].params[3].guards, [{ kind: 'file', value: '/usr/bin/tool' }, { kind: 'file', value: '/usr/bin/gone' }, { kind: 'feature', value: 'hostapd:eap' }]);
	assert.deepEqual(l.pages.map(p => p.path), ['/p/a', '/p/a/d']);
	assert.deepEqual(l.notes.map(n => [n.path, /newer sewr on the router/.test(n.text)]), [['/p/a/c', true], ['/p/b', true]]);
	assert.equal(l.version, '0.2.0-r1');
	// the guards not allowed: not asked, and what needs one isn't shown
	const r2 = router({ 'session.access': { result: [0, { access: true }] } });
	const l2 = await loadExtList(r2.ubus, reply, new Map([[accessKey(extListNeeds[0]), true]]), { reserved: [], newer: '' });
	assert.ok(!r2.calls.includes('sewr-ext.guards'));
	assert.deepEqual(l2.pages.map(p => p.path), ['/p/a/d']);
	assert.ok(l2.notes.every(n => /couldn't be checked/.test(n.text)));
});

test('sign-in, third request: more than 256 guards go in more calls of the same request', async () => {
	const files = Array.from({ length: 40 }, (_, i) => file(`f${i}.json`, {
		...def(`f${i}`), guards: Object.fromEntries(Array.from({ length: 8 }, (_, k) => [`g${k}`, { file: `/usr/bin/t${i}-${k}` }])),
		contribute: [{ slot: 'menu', title: `F${i}`, when: Array.from({ length: 8 }, (_, k) => `g${k}`), blocks: [{ type: 'text', text: 'x' }] }],
	}));
	const r = router({ 'sewr-ext.guards': (p: any) => ({ result: [0, { answers: p.guards.map(() => true) }] }) });
	const startup = new Map([...extListNeeds, ...extGuardsNeeds].map(c => [accessKey(c), true]));
	await loadExtList(r.ubus, { files }, startup, { reserved: [], newer: '' });
	assert.equal(r.requests.length, 1);
	assert.deepEqual(r.bodies[0].filter((b: any) => b.params[1] === 'sewr-ext').map((b: any) => b.params[3].guards.length), [256, 64]);
});

test('the terminal on the router\'s sewr: older than its floor; a later major (minor while 0.x) than the sewr it was built with; dev', () => {
	// built from a tree with sewr 0.3.1, whose sewr-web needs 0.2.0
	const note = (v: string | undefined) => sewrVersionNote(v, '0.2.0', '0.3.1');
	assert.match(note('0.1.0-r1')!, /older than this terminal needs \(0\.2\.0 or later\)/);
	assert.equal(note('0.2.0-r1'), undefined);
	assert.equal(note('0.3.1-r1'), undefined, 'the sewr it was built with');
	assert.equal(note('0.3.9-r2'), undefined);
	assert.match(note('0.4.0-r1')!, /newer than this terminal knows/);
	assert.equal(sewrVersionNote('1.4.0-r1', '1.0.0', '1.2.0'), undefined);
	assert.match(sewrVersionNote('2.0.0-r1', '1.0.0', '1.2.0')!, /newer/);
	assert.equal(note('dev'), undefined);
	assert.equal(note(undefined), undefined);
	assert.match(EXT_MISSING(), /no extensions/);
	assert.match(EXT_DENIED(), /may not list/);
});

test('the checks\' building blocks: a label\'s text, an unknown key outside an entry is a fault', () => {
	assert.equal(text({ text: 'A', key: 'a.b' }, 'x', 10), 'A');
	assert.throws(() => keys({ a: 1, b: 2 }, 'definition', ['a']), /unknown key “b”/);
});

test('a note on a definition is held once, whatever it quotes: C1 in what it refused, a file\'s name', async () => {
	const r = router({});
	const l = await loadExtList(r.ubus, { files: [{ name: 'a\x9d52;c;x\x9c.json', key: 'k', text: '{}' }], skipped: ['b\x1b]0;t\x07.json'] }, new Map(), { reserved: [], newer: '' });
	assert.equal(l.notes.length, 2);
	for (const n of l.notes) {
		assert.ok(!/[\x00-\x1f\x7f-\x9f]/.test(n.text + n.file));
		assert.match(n.text, /isn't plain text/);
	}
});

test('a file the router refused, by its code, said in words; a code this client doesn\'t know, as it is', () => {
	const r = checkExtensions([{ name: 'a.json', error: 'not_root' }, { name: 'b.json', error: 'too_big' }, { name: 'c.json', error: 'later_code' }]).refused;
	assert.deepEqual(r.map(x => x.error), ['not owned by root, or others may change it', 'larger than 65536 bytes', 'later_code']);
});

test('ext.d the router refused (not a directory only root may change): said in the list, not read as no extensions', async () => {
	const l = await loadExtList(router({}).ubus, { refused: 'unsafe_dir', version: 'dev' }, new Map(), { reserved: [], newer: '' });
	assert.equal(l.pages.length, 0);
	assert.equal(l.notes.length, 1);
	assert.match(l.notes[0].text, /ext\.d.*only root/);
	assert.equal(l.version, 'dev');
});

test('the limits: 64 files, not 65; bytes, not characters; a long name keeps its place among those refused', () => {
	const file = (n: number) => ({ name: `f${n}.json`, key: String(n), text: '{}' });
	assert.equal(checkExtensions(Array.from({ length: 70 }, (_, i) => file(i))).refused.length, 64);
	const big = '"' + 'é'.repeat(33000) + '"';
	assert.match(checkExtensions([{ name: 'a.json', key: '1', text: big }]).refused[0].error, /longer than/);
	const long = `${'a'.repeat(80)}.json`;
	assert.deepEqual(checkExtensions([{ name: 'b.json', key: '1', text: '{}' }, { name: long, key: '2', error: 'e' }, { name: 'c.json', key: '3', text: '{}' }].reverse()).refused.map(x => x.file[0]), ['c', 'a', 'b']);
});

test('a contribution to a slot this client doesn\'t know is said, in the list\'s notes', async () => {
	const text = JSON.stringify({ sewr: 2, id: 'future', contribute: [{ slot: 'some.slot' }] });
	const l = await loadExtList(router({}).ubus, { files: [{ name: 'future.json', key: '1', text }] }, new Map(), { reserved: [], newer: 'a newer one may know it' });
	assert.equal(l.notes.length, 1);
	assert.match(l.notes[0].text, /unknown slot “some\.slot”: a newer one may know it/);
});

test('the same files on a recheck aren\'t checked again', async () => {
	const text = JSON.stringify({ sewr: 2, id: 'x', contribute: [{ slot: 'some.slot' }] });
	const files = new Map();
	const reply = { files: [{ name: 'x.json', key: '1', text }] };
	const first = await loadExtList(router({}).ubus, reply, new Map(), { reserved: [], newer: '', files });
	const asked = { guards: new Set<string>(), answers: new Map(), checks: new Set<string>(), access: new Map() };
	const again = await recheckExtList(router({}).ubus, { files: [{ name: 'x.json', key: '1' }] }, asked, first, new Map(), [], { reserved: [], newer: '', files });
	assert.equal(again.ext, first.ext);
	const other = await recheckExtList(router({}).ubus, { files: [{ name: 'x.json', key: '2', text }] }, asked, first, new Map(), [], { reserved: [], newer: '', files });
	assert.notEqual(other.ext, first.ext);
});

test('past 64 files the recheck still knows them for the same', () => {
	const files = Array.from({ length: 70 }, (_, i) => ({ name: `f${i}.json`, key: String(i), text: '{}' }));
	assert.equal(checkExtensions(files).files, filesKey(files));
});

test('a module guard: a name, never a path, and answered as any guard', () => {
	const def = (value: unknown) => ({ sewr: 2, id: 'm', guards: { k: { module: value } }, contribute: [{ slot: 'menu', title: 'T', when: ['k'], blocks: [{ type: 'text', text: 'x' }] }] });
	for (const bad of ['../../etc/passwd', 'a/b', 'a.ko', '', 'a b', 'x'.repeat(56), 5]) assert.equal(checkDefinition('m.json', def(bad)).ok, false, String(bad));
	const r = checkDefinition('m.json', def('nf_conntrack'));
	assert.ok(r.ok);
	const c = r.def.contributions[0];
	assert.deepEqual(c.guards, [{ kind: 'module', value: 'nf_conntrack' }]);
	assert.deepEqual(contributionState(c, new Map([['module:nf_conntrack', true]])), { shown: true });
	assert.deepEqual(contributionState(c, new Map([['module:nf_conntrack', false]])), { absent: true });
	assert.ok('left' in contributionState(c, new Map([['module:nf_conntrack', null]])));
});
