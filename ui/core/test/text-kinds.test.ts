// Kinds of a definition's texts (docs/extensions.md, Kinds of text): a
// text may say its kind ({ text, key, kind }), else its place's; a text of
// several kinds is parts, said one after another with the hidden ones left
// out; an aside follows the user's switches as core's own do, a protected
// kind never hides, nor does a label; the checker notes each part with its
// kind; a section's readOnlyNote stays when its help is hidden.

import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { checkDefinition, filesKey } from '../src/ext.ts';
import { ASIDE_KINDS, setAsides } from '../src/locale.ts';
import { pluginFormDef, type PluginPage } from '../src/plugin-page.ts';
import { leftOut, menuPage, refused } from './ext-helpers.ts';

after(() => setAsides(ASIDE_KINDS));

const k = (text: string, key: string, kind?: string) => ({ text, key, ...(kind ? { kind } : {}) });
const SOURCES = { sources: { s: { object: 'demo-sewr', method: 'status', parse: { as: 'json' } } } };
const def = (page: object, more: object = {}) => ({ sewr: 2, id: 'demo', ...SOURCES, ...more, contribute: [{ slot: 'menu', title: k('Demo', 'demo.title'), ...page }] });
const values = (o: object = {}) => ({ type: 'values', source: 's', items: [{ label: k('Up', 'demo.up'), field: 'up' }], ...o });
const NOTE = [k('What it shows.', 'demo.what_it_shows'), k('Stopping it drops traffic.', 'demo.stopping_drops', 'warning')];
const STOP = { actions: { stop: { label: k('Stop', 'demo.stop'), call: { object: 'demo-sewr', method: 'stop' } } } };
const PAGE = {
	intro: k('A page.', 'demo.a_page'),
	blocks: [
		{ type: 'text', text: k('About it.', 'demo.about_it', 'explain') },
		values({ empty: [k('Nothing yet.', 'demo.nothing_yet'), k('Start it first.', 'demo.start_it', 'advice')] }),
		{ type: 'text', title: k('Read me', 'demo.read_me'), text: 'Always.' },
		{ type: 'actions', actions: ['stop'], note: NOTE },
	],
};

const page = (d: object = def(PAGE, STOP)) => menuPage('demo.json', d);
// (the fields these tests read, of whichever block it is)
const block = (p: PluginPage, i: number) => p.blocks[i] as unknown as { text?: string; note?: string; empty?: string; items: { label: string }[] };

test('kinds: every aside shown, a text and its parts said whole', () => {
	const p = page();
	assert.equal(p.intro, 'A page.');
	assert.equal(block(p, 0).text, 'About it.');
	assert.equal(block(p, 3).note, 'What it shows. Stopping it drops traffic.');
	assert.equal(block(p, 1).empty, 'Nothing yet. Start it first.');
	assert.equal(block(p, 2).text, 'Always.');
});

test('kinds: a hidden aside is left out, its protected parts kept; a label or a plain text never hides', () => {
	setAsides([]);
	try {
		const p = page();
		assert.equal(p.intro, undefined, 'an intro explains: hidden');
		assert.equal(block(p, 0).text, '', 'a text block made an explanation');
		assert.equal(block(p, 3).note, 'Stopping it drops traffic.');
		assert.equal(block(p, 1).empty, 'Nothing yet.');
		assert.equal(block(p, 2).text, 'Always.', 'a text block is text unless it says');
		assert.equal(p.title, 'Demo');
		// a label that says it's an explanation is shown all the same
		const l = page(def({ blocks: [values({ items: [{ label: k('Up', 'demo.up', 'explain'), field: 'up' }] })] }));
		assert.equal(block(l, 0).items[0].label, 'Up');
		// a placeholder is an example: hidden with them
		const input = { inputs: { q: { label: k('Host', 'demo.host'), type: 'text', validate: 'host', placeholder: k('router.lan', 'demo.router_lan') } } };
		assert.equal(menuPage('demo.json', def({ blocks: [{ type: 'input', input: 'q' }] }, input)).inputs.get('q')?.text?.placeholder, undefined);
	} finally {
		setAsides(ASIDE_KINDS);
	}
	// one switch at a time: only the kinds hidden go
	setAsides(['explain']);
	try {
		assert.equal(block(page(), 1).empty, 'Nothing yet.');
		assert.equal(block(page(), 0).text, 'About it.');
	} finally {
		setAsides(ASIDE_KINDS);
	}
});

test('kinds: the switches are another check (filesKey), as another language is', () => {
	const files = [{ name: 'demo.json', key: 'k1', text: '' }];
	const before = filesKey(files);
	setAsides(['hint']);
	try {
		assert.notEqual(filesKey(files), before);
	} finally {
		setAsides(ASIDE_KINDS);
	}
});

test('kinds: noted with each part, its kind, whether it says one and its place\'s', () => {
	const r = checkDefinition('demo.json', def(PAGE, STOP), { noted: true });
	assert.ok(r.ok);
	const at = 'contribute[0].blocks[1]';
	const got = (r.def.noted ?? []).filter(p => /^contribute\[0\]\.blocks\[[013]\]/.test(p.at))
		.map(p => [p.at, p.kind, p.place.kind, !!p.given, p.part?.parts ?? 0]).sort();
	assert.deepEqual(got, [
		['contribute[0].blocks[0].text', 'explain', 'text', true, 0],
		[`${at}.empty[0]`, 'state', 'state', false, 2],
		[`${at}.empty[1]`, 'advice', 'state', true, 2],
		[`${at}.items[0].label`, 'text', 'text', false, 0],
		['contribute[0].blocks[3].note[0]', 'explain', 'explain', false, 2],
		['contribute[0].blocks[3].note[1]', 'warning', 'explain', true, 2],
	]);
	// a check's message: an error, or a hint's said where a warning is
	const form = { form: { config: 'demo', sections: [{
		title: 'S', section: 'main', fields: [{ option: 'a', label: 'A', type: 'number' }, { option: 'b', label: 'B', type: 'number' }],
		checks: [{ at: 'a', left: { option: 'a' }, op: '<=', right: { option: 'b' }, message: 'Too big' }, { at: 'b', left: { option: 'b' }, op: '>=', right: { value: 0 }, level: 'hint', message: 'Odd' }],
	}] } };
	const c = checkDefinition('demo.json', def({ blocks: [values()], ...form }), { noted: true });
	assert.ok(c.ok);
	assert.deepEqual(c.def.noted?.filter(p => p.at.endsWith('.message')).map(p => p.kind), ['error', 'warning']);
});

test('kinds: an unknown kind is left out (a newer client may know it); parts only where a text may be parts, 1 to 4, within its length', () => {
	leftOut('demo.json', def({ intro: k('A page.', 'demo.a_page', 'aside'), blocks: [values()] }), /kind of text “aside”/);
	// a kind needs a key, as { text, key } does
	refused('demo.json', def({ intro: { text: 'A page.', kind: 'explain' }, blocks: [values()] }), /intro: “key” is missing/);
	// a label, a title, a choice: one text
	refused('demo.json', def({ blocks: [values({ items: [{ label: [k('Up', 'demo.up')], field: 'up' }] })] }), /items\[0\]\.label: not a string/);
	refused('demo.json', def({ blocks: [{ type: 'actions', actions: ['stop'], note: [] }] }, STOP), /note: fewer than 1 entries/);
	refused('demo.json', def({ blocks: [{ type: 'actions', actions: ['stop'], note: Array.from({ length: 5 }, (_, i) => k('A.', `demo.a${i}`)) }] }, STOP), /note: more than 4 entries/);
	refused('demo.json', def({ blocks: [{ type: 'actions', actions: ['stop'], note: ['A plain string.', k('B.', 'demo.b')] }] }, STOP), /note\[0\]: not an object/);
	refused('demo.json', def({ blocks: [values({ empty: [k('x'.repeat(150), 'demo.a'), k('y'.repeat(60), 'demo.b')] })] }), /empty: longer than 200 characters/);
	// one part is parts all the same (sewr-ext-check warns)
	assert.equal(block(page(def({ blocks: [{ type: 'actions', actions: ['stop'], note: [k('Only.', 'demo.only')] }] }, STOP)), 0).note, 'Only.');
});

test('kinds: a confirm in parts asks with its warning; a form field\'s placeholder may be words, an example', () => {
	const action = { actions: { stop: { label: k('Stop', 'demo.stop'), call: { object: 'demo-sewr', method: 'stop' }, confirm: [k('Stop it?', 'demo.stop_it'), k('Traffic drops.', 'demo.traffic_drops', 'warning')] } } };
	const p = menuPage('demo.json', def({ blocks: [{ type: 'actions', actions: ['stop'] }] }, action));
	assert.equal(p.actions.get('stop')?.confirm, 'Stop it? Traffic drops.');
	const form = (placeholder: unknown) => def({ blocks: [values()], form: { config: 'demo', sections: [{ title: 'S', section: 'main', fields: [{ option: 'd', label: 'D', type: 'text', placeholder }] }] } });
	const field = (p: PluginPage) => (p.form!.sections[0].fields[0] as { placeholder?: string }).placeholder;
	assert.equal(field(page(form(k('Phone', 'demo.phone')))), 'Phone');
	assert.equal(field(page(form('eth0.2'))), 'eth0.2');
	setAsides(['explain']);
	try {
		assert.equal(field(page(form(k('Phone', 'demo.phone')))), undefined, 'words: an example, hidden with them');
		assert.equal(field(page(form('eth0.2'))), 'eth0.2', 'a value as written is a value');
	} finally {
		setAsides(ASIDE_KINDS);
	}
});

test('readOnlyNote: a read-only section says so whatever its help, which may be hidden', () => {
	const form = (help: unknown) => def({ blocks: [values()], form: { config: 'demo', sections: [{
		title: 'S', type: 'policy', help, readOnlyUnless: 's', readOnlyNote: k('Not installed.', 'demo.not_installed'), fields: [{ option: 'n', label: 'N', type: 'text' }],
	}] } });
	const help = (p: PluginPage, fixed: boolean) => pluginFormDef(p.form!, () => undefined, () => fixed).sections[0].help;
	const d = form(k('What a policy is.', 'demo.what_a_policy'));
	assert.equal(help(page(d), true), 'What a policy is. Not installed.');
	assert.equal(help(page(d), false), 'What a policy is.');
	setAsides([]);
	try {
		assert.equal(help(page(d), true), 'Not installed.');
		assert.equal(help(page(d), false), undefined);
		// a help in parts: its warning stays, with the note
		const parts = form([k('What a policy is.', 'demo.what_a_policy'), k('Order matters.', 'demo.order_matters', 'warning')]);
		assert.equal(help(page(parts), true), 'Order matters. Not installed.');
	} finally {
		setAsides(ASIDE_KINDS);
	}
});

// a definition's help may be a fragment ("Optional"): closed as a sentence
// before the list's hint is said after it, not run into it
test('a fragment help is closed before the list hint; a sentence is as it was', async () => {
	const { panelFieldHelp } = await import('../src/views/panels.ts');
	const { closed } = await import('../src/reply.ts');
	setAsides(ASIDE_KINDS);
	assert.equal(panelFieldHelp({ type: 'list', help: '0.0.0.0/0, ::/0: everything' }), '0.0.0.0/0, ::/0: everything. Entries between commas or spaces.');
	assert.equal(panelFieldHelp({ type: 'list', help: 'All of them.' }), 'All of them. Entries between commas or spaces.');
	assert.equal(closed('A peer (below)'), 'A peer (below).');
	assert.equal(closed('Is it?'), 'Is it?');
	assert.equal(closed('Say "yes."'), 'Say "yes."');
	assert.equal(closed(''), '');
});
