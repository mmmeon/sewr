// Definitions past what a list reply carries: got one at a time (sewr-ext
// get), with what happens when a file changes, a part fails, or two loads
// meet. The texts here are small: `more` is the router's word, not their size.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ExtFiles } from '../src/startup.ts';
import { loadExtList, recheckExtList } from '../src/views/ext-list.ts';
import { denied, endpoint } from './router.ts';

const text = (id: string, label = 'T') => JSON.stringify({ sewr: 2, id, contribute: [{ slot: 'menu', title: label, sub: 'p', blocks: [{ type: 'text', text: 'x' }] }] });
const O = (files: ExtFiles) => ({ reserved: [], newer: '', files });
const OF = (l: { ext: { definitions: { file: string }[]; refused: { file: string; error: string }[] } }) => ({ shown: l.ext.definitions.map(d => d.file), refused: l.ext.refused });

// a router holding files: { name: { key, text } }, which get and list read as
// they are when asked (a test changes them between calls through onGet)
function holding(files: Record<string, { key: string; text: string } | { error: string }>, opts: { onGet?: (name: string, n: number) => object | void; carried?: number; access?: object; version?: () => string } = {}) {
	const gets: string[] = [];
	const requests: number[] = [];
	let lists = 0;
	const r = endpoint(c => {
		if (c.object === 'sewr-ext' && c.method === 'get') {
			const name = (c.params as { name: string }).name;
			gets.push(name);
			const said = opts.onGet?.(name, gets.length);
			if (said) return said;
			const f = files[name];
			return { result: [0, f ? { name, ...f } : { name, error: 'not there' }] };
		}
		if (c.object === 'session' && c.method === 'access') return opts.access;
		if (c.object === 'sewr-ext' && c.method === 'list') {
			lists++;
			const have = new Map(((c.params as { have?: { name: string; key: string }[] }).have ?? []).map(h => [h.name, h.key]));
			return { result: [0, {
				files: Object.entries(files).map(([name, f], i) => ('error' in f ? { name, error: f.error }
					: have.get(name) === f.key ? { name, key: f.key } : i < (opts.carried ?? 1) ? { name, ...f } : { name, key: f.key, more: true })),
				skipped: [], version: opts.version?.() ?? 'dev',
			}] };
		}
		return undefined;
	});
	return { ...r, gets, requests, lists: () => lists };
}

const listOf = (files: Record<string, { key: string; text: string }>, carried = 1) => ({
	files: Object.entries(files).map(([name, f], i) => (i < carried ? { name, ...f } : { name, key: f.key, more: true })), skipped: [], version: 'dev',
});

test('a list with files past its limit: each got, one call to a request, in order', async () => {
	const held = { 'a.json': { key: '1', text: text('a') }, 'b.json': { key: '2', text: text('b') }, 'c.json': { key: '3', text: text('c') } };
	const r = holding(held);
	const files: ExtFiles = new Map();
	const l = await loadExtList(r.ubus, listOf(held), new Map(), O(files));
	assert.deepEqual(r.gets, ['b.json', 'c.json']);
	assert.deepEqual(OF(l), { shown: ['a.json', 'b.json', 'c.json'], refused: [] });
	assert.equal(files.get('c.json')?.key, '3');
	assert.equal(r.lists(), 0);
});

test('only one get is under way at a time', async () => {
	const held = { 'a.json': { key: '1', text: text('a') }, 'b.json': { key: '2', text: text('b') }, 'c.json': { key: '3', text: text('c') } };
	let open = 0, most = 0;
	const r = holding(held);
	const ubus = { ...r.ubus, batch: async (calls: never[]) => {
		most = Math.max(most, ++open);
		await new Promise(f => setTimeout(f, 1));
		open--;
		return r.ubus.batch(calls);
	} } as unknown as typeof r.ubus;
	await loadExtList(ubus, listOf(held, 0), new Map(), O(new Map()));
	assert.equal(most, 1);
});

test('what the client has by its key isn\'t got again', async () => {
	const held = { 'a.json': { key: '1', text: text('a') }, 'b.json': { key: '2', text: text('b') } };
	const files: ExtFiles = new Map([['b.json', held['b.json']]]);
	const r = holding(held);
	await loadExtList(r.ubus, listOf(held), new Map(), O(files));
	assert.deepEqual(r.gets, []);
});

test('a file changed between the list and its get: listed again, and only what isn\'t held got', async () => {
	const held: Record<string, { key: string; text: string }> = { 'a.json': { key: '1', text: text('a') }, 'b.json': { key: '2', text: text('b') }, 'c.json': { key: '3', text: text('c') } };
	const old = listOf(held);
	held['c.json'] = { key: '9', text: text('c', 'New') };
	const r = holding(held);
	const files: ExtFiles = new Map();
	const l = await loadExtList(r.ubus, old, new Map(), O(files));
	assert.equal(r.lists(), 1);
	assert.deepEqual(r.gets, ['b.json', 'c.json']); // c as it's now, kept by its new key: no third get
	assert.equal(files.get('c.json')?.key, '9');
	assert.deepEqual(OF(l).refused, []);
	assert.ok(l.ext.definitions.some(d => d.file === 'c.json' && d.key === '9'));
});

test('an install between two gets (every key changes): no mix of the two', async () => {
	const held: Record<string, { key: string; text: string }> = { 'a.json': { key: 'g1:1', text: text('a') }, 'b.json': { key: 'g1:2', text: text('b') }, 'c.json': { key: 'g1:3', text: text('c') } };
	const old = listOf(held, 0);
	const r = holding(held, { onGet: (name, n) => {
		if (n !== 1) return;
		const was = { name, ...held[name] };
		for (const k of Object.keys(held)) held[k] = { key: held[k].key.replace('g1', 'g2'), text: held[k].text };
		return { result: [0, was] };
	} });
	const files: ExtFiles = new Map();
	const l = await loadExtList(r.ubus, old, new Map(), O(files));
	assert.deepEqual(l.ext.definitions.map(d => d.key), ['g2:1', 'g2:2', 'g2:3']);
	assert.deepEqual([...files.values()].map(f => f.key), ['g2:1', 'g2:2', 'g2:3']);
});

test('a file gone since the list: listed again, not shown, nothing said of it', async () => {
	const held: Record<string, { key: string; text: string }> = { 'a.json': { key: '1', text: text('a') }, 'b.json': { key: '2', text: text('b') } };
	const old = listOf(held);
	delete held['b.json'];
	const r = holding(held);
	const files: ExtFiles = new Map();
	const l = await loadExtList(r.ubus, old, new Map(), O(files));
	assert.deepEqual(OF(l), { shown: ['a.json'], refused: [] });
	assert.equal(files.has('b.json'), false);
});

test('a file that turned bad: what the next list says of it', async () => {
	const held: Record<string, { key: string; text: string } | { error: string }> = { 'a.json': { key: '1', text: text('a') }, 'b.json': { key: '2', text: text('b') } };
	const old = listOf(held as Record<string, { key: string; text: string }>);
	held['b.json'] = { error: 'not owned by root, or others may change it' };
	const l = await loadExtList(holding(held).ubus, old, new Map(), O(new Map()));
	assert.deepEqual(OF(l), { shown: ['a.json'], refused: [{ file: 'b.json', error: 'not owned by root, or others may change it' }] });
});

test('a file that keeps changing: tried a bounded number of times, then refused by itself', async () => {
	const held: Record<string, { key: string; text: string }> = { 'a.json': { key: '1', text: text('a') }, 'b.json': { key: '2', text: text('b') } };
	const old = listOf(held);
	const r = holding(held, { onGet: (name, n) => {
		held[name] = { key: `x${n}`, text: text('b') };
		return { result: [0, { name, key: `y${n}`, text: text('b') }] };
	} });
	const l = await loadExtList(r.ubus, old, new Map(), O(new Map()));
	assert.ok(r.gets.length <= 3, `${r.gets.length} gets`);
	assert.deepEqual(OF(l).shown, ['a.json']);
	assert.match(OF(l).refused[0].error, /changing/);
});

test('a part that fails rejects the load, as a list that fails: nothing half shown, and what came is kept for the retry', async () => {
	const held = { 'a.json': { key: '1', text: text('a') }, 'b.json': { key: '2', text: text('b') }, 'c.json': { key: '3', text: text('c') } };
	let fail = true;
	const r = holding(held, { onGet: name => (name === 'c.json' && fail ? { result: [9] } : undefined) });
	const files: ExtFiles = new Map();
	await assert.rejects(loadExtList(r.ubus, listOf(held), new Map(), O(files)));
	assert.equal(files.get('b.json')?.key, '2');
	fail = false;
	r.gets.length = 0;
	const l = await loadExtList(r.ubus, listOf(held), new Map(), O(files));
	assert.deepEqual(r.gets, ['c.json']);
	assert.equal(l.ext.definitions.length, 3);
});

test('a get the login may not make (uhttpd says the same as for a session gone): asked, and that file refused by itself', async () => {
	const held = { 'a.json': { key: '1', text: text('a') }, 'b.json': { key: '2', text: text('b') } };
	const r = holding(held, { onGet: () => denied, access: { result: [0, { access: false }] } });
	const l = await loadExtList(r.ubus, listOf(held), new Map(), O(new Map()));
	assert.deepEqual(OF(l).shown, ['a.json']);
	assert.match(OF(l).refused[0].error, /may not/);
	assert.ok(r.calls.includes('session.access'));
});

test('denied, and the session answers it may: not the login\'s doing, a failed load', async () => {
	const held = { 'a.json': { key: '1', text: text('a') }, 'b.json': { key: '2', text: text('b') } };
	const r = holding(held, { onGet: () => denied, access: { result: [0, { access: true }] } });
	await assert.rejects(loadExtList(r.ubus, listOf(held), new Map(), O(new Map())), (e: { extLoad?: boolean }) => !!e.extLoad);
});

test('the session gone in a get is said as such', async () => {
	const held = { 'a.json': { key: '1', text: text('a') }, 'b.json': { key: '2', text: text('b') } };
	const r = holding(held, { onGet: () => denied, access: denied });
	await assert.rejects(loadExtList(r.ubus, listOf(held), new Map(), O(new Map())), (e: { accessDenied?: boolean }) => !!e.accessDenied);
});

test('a reply that isn\'t the file asked for isn\'t taken', async () => {
	const held = { 'a.json': { key: '1', text: text('a') }, 'b.json': { key: '2', text: text('b') } };
	for (const bad of [{ name: 'a.json', key: '2', text: text('a') }, { name: 'b.json', key: '2' }, { name: 'b.json', key: 2, text: 'x' }, 'x']) {
		const files: ExtFiles = new Map();
		await assert.rejects(loadExtList(holding(held, { onGet: () => ({ result: [0, bad] }) }).ubus, listOf(held), new Map(), O(files)));
		assert.equal(files.has('b.json'), false);
	}
});

test('two loads at once: one get of each file, and both see all', async () => {
	const held = { 'a.json': { key: '1', text: text('a') }, 'b.json': { key: '2', text: text('b') } };
	const r = holding(held);
	const files: ExtFiles = new Map();
	const asked = { guards: new Set<string>(), answers: new Map(), checks: new Set<string>(), access: new Map() };
	const [one, two] = await Promise.all([
		loadExtList(r.ubus, listOf(held), new Map(), O(files)),
		recheckExtList(r.ubus, listOf(held), asked, undefined, new Map(), [], O(files)),
	]);
	assert.deepEqual(r.gets, ['b.json']);
	assert.equal(one.ext.definitions.length, 2);
	assert.equal(two.ext.definitions.length, 2);
});

test('a load that failed doesn\'t stop the next one', async () => {
	const held = { 'a.json': { key: '1', text: text('a') }, 'b.json': { key: '2', text: text('b') } };
	let fail = true;
	const r = holding(held, { onGet: () => (fail ? { result: [9] } : undefined) });
	const files: ExtFiles = new Map();
	const first = loadExtList(r.ubus, listOf(held), new Map(), O(files));
	const second = (async () => {
		await first.catch(() => undefined);
		fail = false;
		return loadExtList(r.ubus, listOf(held), new Map(), O(files));
	})();
	await assert.rejects(first);
	assert.equal((await second).ext.definitions.length, 2);
});

test('a recheck gets what\'s new and keeps the checked definitions when nothing is', async () => {
	const held = { 'a.json': { key: '1', text: text('a') }, 'b.json': { key: '2', text: text('b') } };
	const r = holding(held);
	const files: ExtFiles = new Map();
	const first = await loadExtList(r.ubus, listOf(held), new Map(), O(files));
	const asked = { guards: new Set<string>(), answers: new Map(), checks: new Set<string>(), access: new Map() };
	const again = await recheckExtList(r.ubus, { files: [{ name: 'a.json', key: '1' }, { name: 'b.json', key: '2', more: true }], skipped: [], version: 'dev' }, asked, first, new Map(), [], O(files));
	assert.equal(r.gets.length, 1);
	assert.equal(again.ext, first.ext);
});

test('an older client\'s word for a file without text stands for one that has no `more`', async () => {
	const l = await loadExtList(holding({}).ubus, { files: [{ name: 'a.json', key: '1' }] }, new Map(), O(new Map()));
	assert.deepEqual(OF(l).refused, [{ file: 'a.json', error: 'listed without its text' }]);
});

test('one file the router won\'t give: refused with its own error, the files after it got', async () => {
	const bad = { error: 'not owned by root, or others may change it' };
	const held: Record<string, { key: string; text: string }> = { 'a.json': { key: '1', text: text('a') }, 'b.json': { key: '2', text: text('b') }, 'c.json': { key: '3', text: text('c') }, 'd.json': { key: '4', text: text('d') } };
	const r = holding(held, { onGet: name => (name === 'b.json' ? { result: [0, { name, ...bad }] } : undefined) });
	const l = await loadExtList(r.ubus, listOf(held), new Map(), O(new Map()));
	assert.deepEqual(OF(l), { shown: ['a.json', 'c.json', 'd.json'], refused: [{ file: 'b.json', ...bad }] });
	assert.equal(r.lists(), 1, 'listed again once: the same words of the same key are the file\'s own');
});

test('two files the router won\'t give: each with its own error, whatever came between', async () => {
	const held: Record<string, { key: string; text: string }> = { 'a.json': { key: '1', text: text('a') }, 'b.json': { key: '2', text: text('b') }, 'c.json': { key: '3', text: text('c') }, 'd.json': { key: '4', text: text('d') } };
	const r = holding(held, { onGet: name => (name === 'b.json' || name === 'd.json' ? { result: [0, { name, error: `bad ${name}` }] } : undefined) });
	const l = await loadExtList(r.ubus, listOf(held), new Map(), O(new Map()));
	assert.deepEqual(OF(l), { shown: ['a.json', 'c.json'], refused: [{ file: 'b.json', error: 'bad b.json' }, { file: 'd.json', error: 'bad d.json' }] });
});

test('a file that settles on the third list is taken: three lists are tried', async () => {
	const held: Record<string, { key: string; text: string }> = { 'a.json': { key: '1', text: text('a') }, 'b.json': { key: '2', text: text('b') } };
	const old = listOf(held);
	const r = holding(held, { onGet: (name, n) => {
		if (n === 3) return undefined;
		held[name] = { key: `x${n}`, text: text('b') };
		return { result: [0, { name, key: `y${n}`, text: text('b') }] };
	} });
	const l = await loadExtList(r.ubus, old, new Map(), O(new Map()));
	assert.equal(r.lists(), 2);
	assert.deepEqual(OF(l), { shown: ['a.json', 'b.json'], refused: [] });
});

test('what\'s said of the router comes from the list the texts are of, not the one before', async () => {
	const held: Record<string, { key: string; text: string }> = { 'a.json': { key: '1', text: text('a') }, 'b.json': { key: '2', text: text('b') } };
	const old = listOf(held);
	held['b.json'] = { key: '9', text: text('b') };
	const first = await loadExtList(holding(held, { version: () => '1.2.3-r1' }).ubus, old, new Map(), O(new Map()));
	assert.equal(first.version, '1.2.3-r1');
	const asked = { guards: new Set<string>(), answers: new Map(), checks: new Set<string>(), access: new Map() };
	const again = await recheckExtList(holding(held, { version: () => '1.2.3-r2' }).ubus, old, asked, undefined, new Map(), [], O(new Map()));
	assert.equal(again.version, '1.2.3-r2');
});
