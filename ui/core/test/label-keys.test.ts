// Translation keys (docs/i18n.md, step 10 (d)): a definition's texts as
// the checker notes them, each place with its { text, key } key if it has
// one; a state's values aren't texts; choice and map labels take keys; a
// tab's id is its label's key, else its place; sewr's own definitions have
// a key on every text, under sewr., each place its own.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BUILT_IN_DEFINITIONS } from '../src/built-in-defs.ts';
import { checkDefinition } from '../src/ext.ts';
import type { Block } from '../src/plugin-page.ts';
import { menuPage } from './ext-helpers.ts';

const k = (text: string, key: string) => ({ text, key });
const def = (blocks: unknown[], more: object = {}) => ({ sewr: 2, id: 'demo', ...more, contribute: [{ slot: 'menu', title: k('Demo', 'demo.title'), blocks }] });
const SOURCE = { sources: { s: { object: 'demo-sewr', method: 'status', parse: { as: 'json' } } } };
const TABLE = {
	type: 'table', source: 's',
	columns: [
		{ label: k('State', 'demo.state'), field: 'state', map: { up: k('up', 'demo.state.up'), down: 'down' } },
		{ label: 'Name', field: 'name' },
	],
	least: { field: 'level', label: 'Level', values: [['a', k('All', 'demo.all')], ['b', 'Some']] },
	state: { field: 'state', problem: [k('down', 'demo.not_a_label')] },
};

test('keys: each place noted with its key or none, a state\'s values not at all', () => {
	const r = checkDefinition('demo.json', def([TABLE], SOURCE), { noted: true });
	assert.ok(r.ok);
	const at = 'contribute[0].blocks[0]';
	assert.deepEqual(r.def.noted?.map(p => [p.at, p.text, p.key]).sort(), [
		[`${at}.columns[0].label`, 'State', 'demo.state'],
		[`${at}.columns[0].map.down`, 'down', undefined],
		[`${at}.columns[0].map.up`, 'up', 'demo.state.up'],
		[`${at}.columns[1].label`, 'Name', undefined],
		[`${at}.least.label`, 'Level', undefined],
		[`${at}.least.values[0][1]`, 'All', 'demo.all'],
		[`${at}.least.values[1][1]`, 'Some', undefined],
		['contribute[0].title', 'Demo', 'demo.title'],
	]);
	// (only when asked)
	const plain = checkDefinition('demo.json', def([TABLE], SOURCE));
	assert.ok(plain.ok);
	assert.equal(plain.def.noted, undefined);
	// what's shown is the text, as before
	const p = menuPage('demo.json', def([TABLE], SOURCE));
	const t = p.blocks[0] as Extract<Block, { type: 'table' }>;
	assert.equal(p.title, 'Demo');
	assert.deepEqual(t.columns[0].map, Object.assign(Object.create(null), { up: 'up', down: 'down' }));
	assert.deepEqual(t.least?.values, [['a', 'All'], ['b', 'Some']]);
});

test('keys: one text under two keys keeps both, each at its place', () => {
	const r = checkDefinition('demo.json', def([{ type: 'text', text: k('Demo', 'demo.again') }]), { noted: true });
	assert.ok(r.ok);
	assert.deepEqual(r.def.noted?.map(p => [p.at, p.text, p.key]).sort(), [
		['contribute[0].blocks[0].text', 'Demo', 'demo.again'],
		['contribute[0].title', 'Demo', 'demo.title'],
	]);
	// a key out of its character set is a fault, as before
	assert.equal(checkDefinition('demo.json', def([{ type: 'text', text: k('x', 'Not.Valid') }])).ok, false);
});

test('tab ids: the label\'s key, else the place; a key of digits or a key twice the place', () => {
	const tab = (label: unknown) => ({ label, blocks: [{ type: 'table', source: 's', columns: [{ label: 'A', field: 'a' }] }] });
	const p = menuPage('demo.json', def([{ type: 'tabs', tabs: [tab(k('Status', 'demo.status')), tab('Plain'), tab(k('Again', 'demo.status')), tab(k('Four', '4')), tab(k('Five', 'demo.five'))] }], SOURCE));
	const t = p.blocks[0] as Extract<Block, { type: 'tabs' }>;
	assert.deepEqual(t.tabs.map(x => [x.label, x.id]), [['Status', 'demo.status'], ['Plain', '2'], ['Again', '3'], ['Four', '4'], ['Five', 'demo.five']]);
});

test('sewr\'s own definitions: every text has a key, under sewr., none a prefix of another', () => {
	const all = new Set<string>();
	let places = 0;
	for (const b of BUILT_IN_DEFINITIONS) {
		const r = checkDefinition(`${String(b.definition.id)}.json`, b.definition, { builtIn: true, noted: true });
		assert.ok(r.ok);
		const noted = r.def.noted ?? [];
		assert.deepEqual(noted.filter(p => p.key === undefined).map(p => p.at), [], String(b.definition.id));
		// (every place's key: none lost to another place of the same text)
		const outside = noted.filter(p => !p.key!.startsWith('sewr.')).map(p => `${p.at}: ${p.key}`);
		assert.deepEqual(outside, []);
		for (const p of noted) all.add(p.key!);
		places += noted.length;
	}
	assert.ok(places > 100);
	// a flat catalogue could nest them: no key is another's prefix
	const keys = [...all];
	assert.deepEqual(keys.filter(a => keys.some(b => b.startsWith(`${a}.`))), []);
});

test('worded where checked (step 10 (e)): a keyed text in the UI\'s language, one without a key and a state\'s values in English; the page\'s English title kept', async () => {
	const { setLocale } = await import('../src/locale.ts');
	const { filesKey } = await import('../src/ext.ts');
	const files = [{ name: 'demo.json', key: 'k1', text: '' }];
	const before = filesKey(files);
	setLocale('de', { 'demo.title': 'Vorführung', 'demo.state': 'Zustand', 'demo.state.up': 'läuft', 'demo.not_a_label': 'aus' });
	try {
		assert.notEqual(filesKey(files), before, 'a check in another language is another');
		const r = checkDefinition('demo.json', def([TABLE], SOURCE));
		assert.ok(r.ok);
		const page = r.def.contributions[0].value as { title: string; english?: string; blocks: Block[] };
		assert.equal(page.title, 'Vorführung');
		assert.equal(page.english, 'Demo');
		const table = page.blocks[0] as unknown as { columns: { label: string; map?: { labels: Record<string, string> } }[]; state: { problem: string[] } };
		assert.deepEqual(table.columns.map(c => c.label), ['Zustand', 'Name']);
		assert.equal(JSON.stringify(table).includes('läuft'), true);
		assert.deepEqual(table.state.problem, ['down']);
	} finally {
		setLocale('en');
	}
	const r = checkDefinition('demo.json', def([TABLE], SOURCE));
	assert.ok(r.ok);
	assert.equal((r.def.contributions[0].value as { title: string; english?: string }).english, undefined);
});

test('worded where checked: a translation longer than the text may be, or with a line where none may be, gives the English; another catalogue is another check', async () => {
	const { setLocale } = await import('../src/locale.ts');
	const { filesKey } = await import('../src/ext.ts');
	const files = [{ name: 'demo.json', key: 'k1', text: '' }];
	setLocale('de', { 'demo.title': 'x'.repeat(500), 'demo.state': 'Zu\nstand' });
	const first = filesKey(files);
	try {
		const r = checkDefinition('demo.json', def([TABLE], SOURCE));
		assert.ok(r.ok);
		const page = r.def.contributions[0].value as { title: string; blocks: Block[] };
		assert.equal(page.title, 'Demo');
		assert.equal((page.blocks[0] as unknown as { columns: { label: string }[] }).columns[0].label, 'State');
		setLocale('de', { 'demo.title': 'Vorführung' });
		assert.notEqual(filesKey(files), first);
	} finally {
		setLocale('en');
	}
});
