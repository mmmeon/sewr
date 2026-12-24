import assert from 'node:assert/strict';
import { test } from 'node:test';
import { asOwnGroups, moveGroup, placePage } from '../src/menu-edit.ts';
import { barSections, menuGroups, OWN_GROUPS_MAX, parseMenuChoice } from '../src/menu-groups.ts';
import { type PageInfo, PAGES } from '../src/pages.ts';
import { parseAccountPrefs } from '../src/prefs.ts';
import { buildIndex } from '../src/search.ts';

const extra = (path: string, group: PageInfo['group']): PageInfo => ({ path, title: path, group });
const all = [...PAGES, extra('/p/vnstat', 'Status'), extra('/p/ddns', 'Services'), extra('/p/speed', 'Plugins')];
const paths = (gs: { pages: { path: string }[] }[]) => gs.flatMap(g => g.pages.map(p => p.path));

test('menu groups: every page once, however they are grouped', () => {
	const want = all.map(p => p.path).sort();
	for (const g of [undefined, 'thing', [], [{ name: 'Mine', pages: ['/log', '/gone'] }]] as const)
		assert.deepEqual(paths(menuGroups(all, g as never)).sort(), want, JSON.stringify(g));
});

test('menu groups: by what they are about, a package\'s by its group; no empty group', () => {
	const g = menuGroups(all, 'thing');
	assert.deepEqual(g.map(x => x.label), ['Network', 'Wi-Fi', 'Devices', 'Health', 'Router']);
	const at = (label: string) => g.find(x => x.label === label)!.pages.map(p => p.path);
	assert.ok(at('Network').includes('/p/ddns') && at('Health').includes('/p/vnstat') && at('Router').includes('/p/speed'));
	assert.deepEqual(menuGroups([PAGES[0]], 'thing').map(x => x.label), ['Health']);
});

test('menu groups: the user\'s own in their order, what they haven\'t placed after them in sewr\'s', () => {
	const g = menuGroups(all, [{ name: 'Daily', pages: ['/log', '/'] }, { name: 'Empty', pages: [] }]);
	assert.deepEqual([g[0].label, g[0].pages.map(p => p.path)], ['Daily', ['/log', '/']]);
	assert.deepEqual(g.slice(1).map(x => x.label), ['Status', 'Network', 'System', 'Services', 'Plugins']);
	assert.equal(new Set(g.map(x => x.group)).size, g.length);
});

test('menu groups: edits: a copy to start from, a page moved, a group moved', () => {
	const own = asOwnGroups(menuGroups(all));
	assert.deepEqual(menuGroups(all, own).map(g => [g.label, g.pages]), menuGroups(all).map(g => [g.label, g.pages]));
	const moved = placePage(own, '/log', 1);
	assert.ok(!moved[0].pages.includes('/log') && moved[1].pages.at(-1) === '/log');
	assert.ok(!placePage(own, '/log', undefined).some(g => g.pages.includes('/log')));
	assert.deepEqual(moveGroup(own, 0, 1).slice(0, 2).map(g => g.name), ['Network', 'Status']);
	assert.deepEqual(moveGroup(own, 0, -1), own);
	// what the router keeps for a login is 8 KiB, the dismissed notices with it
	assert.ok(JSON.stringify(own).length < 1500);
});

test('menu choice: what is one is kept, the rest dropped', () => {
	for (const v of [null, 'x', [], { bar: 'tabs' }, { groups: 'x' }, { groups: { a: 1 } }]) assert.deepEqual(parseMenuChoice(v), {}, JSON.stringify(v));
	assert.deepEqual(parseMenuChoice({ bar: 'find', groups: 'thing', more: 1 }), { bar: 'find', groups: 'thing' });
	assert.deepEqual(parseMenuChoice({ groups: [{ name: ' A ', pages: ['/', '/', 'x', 3], icon: 'wifi' }, { name: '', pages: [] }, { name: 'B', pages: ['/', '/log'], icon: 'url(x)' }, null] }),
		{ groups: [{ name: 'A', pages: ['/'], icon: 'wifi' }, { name: 'B', pages: ['/log'] }] });
	assert.equal(parseMenuChoice({ groups: Array.from({ length: 40 }, (_, i) => ({ name: `g${i}`, pages: [] })) }).groups?.length, OWN_GROUPS_MAX);
	assert.deepEqual(parseAccountPrefs({ menu: { bar: 'menu', x: 1 } }), { menu: { bar: 'menu' } });
});

test('menu: the bar\'s sections: five at most beside Find without Services and Plugins, three beside More', () => {
	const sewr = menuGroups(all);
	assert.deepEqual(barSections(sewr, 'both').map(g => g.group), ['Status', 'Network', 'System']);
	assert.deepEqual(barSections(sewr, 'sections').length, 3);
	assert.equal(barSections(menuGroups(all, 'thing'), 'both').length, 5);
	for (const bar of ['find', 'menu']) assert.deepEqual(barSections(sewr, bar), []);
});

test('menu groups: the search says the group the menu has a page in', () => {
	const [e] = buildIndex([{ ...PAGES[0], groupLabel: 'Daily' }], [], () => true);
	assert.equal(e.crumb, 'Daily');
});
