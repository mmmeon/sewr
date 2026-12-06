// The section.fields slot (docs/extensions.md): the catalogue's
// wireless.networks, and a fixture package (fixtures/wifi-roaming.json, as
// a package would install it in ext.d) adding options and a choice to a
// Wi-Fi network.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { CATALOGUE, placeFields, type SectionPart } from '../src/catalogue.ts';
import { checkDefinition, checkExtensions, contributionKeys, slotContributions } from '../src/ext.ts';
import { describeChange } from '../src/change-text.ts';
import { sectionSlot } from '../src/section-slot.ts';
import { loadExtList } from '../src/views/ext-list.ts';

const ROAMING = readFileSync(new URL('./fixtures/wifi-roaming.json', import.meta.url), 'utf8');
const roaming = JSON.parse(ROAMING);
const part = (c: object, id = 'x') => ({ sewr: 2, id, guards: { g: { file: '/usr/bin/x' } }, contribute: [{ slot: 'section.fields', when: ['g'], screen: 'wireless.networks', ...c }] });
const contribution = (d: unknown) => {
	const r = checkDefinition('x.json', d);
	if (!r.ok) assert.fail(r.error);
	return r.def.contributions[0];
};
const refused = (c: object, why: RegExp) => {
	const r = checkDefinition('x.json', part(c));
	assert.equal(r.ok, false, JSON.stringify(c));
	assert.match((r as { error: string }).error, why);
};
const left = (c: object, why: RegExp) => assert.match(contribution(part(c)).left ?? '', why, JSON.stringify(c));
const flag = (option: string, more: object = {}) => ({ option, label: option, type: 'flag', ...more });
const file = (name: string, d: unknown, key = '1') => ({ name, key, text: JSON.stringify(d) });

test('a contribution: its choices and own fields, an option the screen has left out by itself', () => {
	const c = contribution({ ...roaming, id: 'x' });
	assert.equal(c.left, undefined);
	const p = c.value as SectionPart;
	assert.equal(p.screen, 'wireless.networks');
	assert.equal(p.after, 'isolate');
	assert.deepEqual(p.fields.map(f => f.option), ['ieee80211k', 'bss_transition']);
	assert.deepEqual(p.choices.encryption, [{ value: 'wpa3-192', label: 'WPA3-EAP 192-bit', short: 'WPA3-192' }]);
	// a short form is the value if none
	assert.deepEqual((contribution(part({ choices: { encryption: [['a', 'A']] } })).value as SectionPart).choices.encryption, [{ value: 'a', label: 'A', short: 'a' }]);
	// a choice the screen has: left out by itself, as a field is (the rest stays)
	const q = contribution(part({ choices: { encryption: [['wpa2', 'Mine'], ['b', 'B']] }, fields: [flag('auth_server'), flag('own')] }));
	assert.equal(q.left, undefined);
	assert.deepEqual((q.value as SectionPart).choices.encryption.map(x => x.value), ['b']);
	assert.deepEqual((q.value as SectionPart).fields.map(f => f.option), ['own']);
});

test('faults refuse the definition; what this client doesn\'t know leaves out the contribution', () => {
	const r = checkDefinition('x.json', { sewr: 2, id: 'x', contribute: [{ slot: 'section.fields', screen: 'wireless.networks' }] });
	assert.match((r as { error: string }).error, /“when” is missing/);
	for (const o of CATALOGUE['wireless.networks'].raw) refused({ fields: [flag(o)] }, /passes raw text/);
	assert.deepEqual([...CATALOGUE['wireless.networks'].raw], ['hostapd_options', 'hostapd_bss_options']);
	refused({ fields: [flag('a'), flag('a')] }, /an option twice/);
	refused({ fields: [flag('a', { depends: [{ nope: '1' }] })] }, /a depends on nope/);
	refused({ fields: Array.from({ length: 33 }, (_, i) => flag(`o${i}`)) }, /more than 32/);
	refused({ fields: [{ option: 'a', label: 'A', type: 'select', choices: Array.from({ length: 33 }, (_, i) => [`${i}`, 'x']) }] }, /more than 32/);
	refused({ choices: { encryption: Array.from({ length: 33 }, (_, i) => [`${i}`, 'x']) } }, /more than 32/);
	refused({ choices: { encryption: [['a', 'A'], ['a', 'B']] } }, /a choice twice/);
	refused({ choices: { encryption: [['a']] } }, /not a \[value, label/);
	refused({ choices: { encryption: [['a', 'A', 'B', 'C']] } }, /not a \[value, label/);
	refused({ choices: { encryption: [['a\u009b', 'A']] } }, /not a valid value/);
	refused({ choices: { encryption: [['a', 'A\u009b']] } }, /control characters/);
	refused({ choices: { encryption: [['a', 'A', 'B\u0007']] } }, /control characters/);
	refused({ choices: 'x' }, /not an object/);
	refused({ fields: [{ option: 'a', label: 'A\u001b[2J', type: 'text' }] }, /control characters/);
	// depends on the entry's fields and its own are fine, a dropped one's too
	assert.equal(contribution(part({ fields: [flag('a', { depends: [{ encryption: 'wpa2', mode: 'ap' }] }), flag('b', { depends: [{ a: '1' }] })] })).left, undefined);
	left({ screen: 'dhcp.pools' }, /unknown catalogue entry “dhcp.pools”/);
	left({ after: 'nope' }, /no field “nope” in wireless.networks/);
	left({ after: 'key1' }, /no field “key1”/);
	left({ choices: { mode: [['mesh', 'Mesh']] } }, /mode takes no choices/);
	left({ surprise: true }, /unknown key “surprise”/);
	left({ fields: [{ option: 'a', label: 'A', type: 'textarea' }] }, /unknown field type “textarea”/);
});

test('keys: entry and option, and entry, field and value; those the screen has hold none', () => {
	assert.deepEqual(contributionKeys('a.json', roaming), [
		{ slot: 'section.fields', key: 'wireless.networks\nencryption=wpa3-192' }, { slot: 'section.fields', key: 'wireless.networks\nieee80211k' },
		{ slot: 'section.fields', key: 'wireless.networks\nbss_transition' },
	]);
	// anything else in an element holds no key
	for (const c of [{ fields: 5 }, { fields: [5, { option: 5 }, { option: 'a b' }] }, { choices: [5] }, { choices: { encryption: [5, [5], 'x'] } }, { screen: 5, fields: [flag('a')] }])
		assert.deepEqual(contributionKeys('a.json', { sewr: 2, contribute: [{ slot: 'section.fields', screen: 'wireless.networks', ...c }] }), []);
	// a name that means something to a plain object reads as any other
	assert.deepEqual(sectionSlot.key('a.json', { screen: 'wireless.networks', choices: { hasOwnProperty: [['a', 'A']] } }), ['wireless.networks\nhasOwnProperty=a']);
});

test('two packages with one option or choice: the first file keeps it, the other is left out whole, both named; in one file a fault', () => {
	const ext = checkExtensions([
		file('a.json', part({ fields: [flag('one')] }, 'a')),
		file('b.json', part({ fields: [flag('two'), flag('one')] }, 'b')),
		file('c.json', part({ choices: { encryption: [['v', 'V']] } }, 'c')),
		file('d.json', part({ choices: { encryption: [['v', 'W']] } }, 'd')),
		file('e.json', part({ fields: [flag('three')] }, 'e')),
	]);
	const left = ext.definitions.map(d => d.contributions[0].left);
	assert.equal(left[0], undefined);
	assert.match(left[1]!, /a\.json makes the same section\.fields contribution and comes first/);
	assert.equal(left[2], undefined);
	assert.match(left[3]!, /c\.json makes the same/);
	assert.equal(left[4], undefined);
	// a refused file's keys stay held
	const held = checkExtensions([
		file('a.json', { ...part({ fields: [flag('one')] }, 'a'), bad: 1 }),
		file('b.json', part({ fields: [flag('one')] }, 'b')),
	]);
	assert.equal(held.refused[0].file, 'a.json');
	assert.match(held.definitions[0].contributions[0].left!, /a\.json, which comes first, holds the same section\.fields key though it was refused/);
	const twice = { sewr: 2, id: 'x', guards: { g: { file: '/usr/bin/x' } }, contribute: [1, 2].map(() => ({ slot: 'section.fields', when: ['g'], screen: 'wireless.networks', fields: [flag('one')] })) };
	assert.match((checkDefinition('x.json', twice) as { error: string }).error, /a second section\.fields contribution of the same key/);
});

test('shown by its guards, after the built-ins', () => {
	const ext = checkExtensions([file('wifi-roaming.json', roaming)]);
	const built = sectionSlot.builtIns!.map(key => ({ key, value: { screen: 'wireless.networks', fields: [], choices: {} } as SectionPart }));
	const on = (a: boolean | null | undefined) => slotContributions<SectionPart>('section.fields', ext, new Map(a === undefined ? [] : [['file:/usr/sbin/usteer', a]]), built);
	assert.equal(on(true).shown.length, built.length + 1);
	assert.equal(on(true).shown.at(-1)!.file, 'wifi-roaming.json');
	assert.equal(on(false).shown.length, built.length);
	assert.deepEqual(on(false).left, []);
	assert.equal(on(null).shown.length, built.length);
	assert.match(on(null).left[0].why, /a newer sewr on the router may/);
	assert.match(on(undefined).left[0].why, /couldn't be checked/);
});

test('fields placed: at after, in order, else at the end', () => {
	const f = (option: string) => ({ option, label: option, type: 'flag' as const });
	const base = [f('a'), f('b')];
	const p = (after: string | undefined, ...o: string[]): SectionPart => ({ screen: 'x', ...(after ? { after } : {}), fields: o.map(f), choices: {} });
	assert.deepEqual(placeFields(base, [p('a', 'x', 'y'), p(undefined, 'z'), p('a', 'w')]).map(x => x.option), ['a', 'x', 'y', 'w', 'b', 'z']);
	assert.deepEqual(base.map(x => x.option), ['a', 'b']);
});

test('when: an empty list guards nothing: a fault where it\'s required', () => {
	refused({ when: [], fields: [flag('a')] }, /“when” names no guard/);
	assert.equal(contribution(part({ fields: [flag('a')] })).left, undefined);
});

test('a list\'s keys on a section field: what isn\'t as described is a fault', () => {
	refused({ fields: [{ ...flag('a'), unique: 'x' }] }, /unique: not true or false/);
	refused({ fields: [{ ...flag('a'), differsFrom: 5 }] }, /differsFrom: not an object/);
	refused({ fields: [{ ...flag('a'), differsFrom: { field: 'nope' } }] }, /differs from nope/);
});

test('two packages sharing a built-in value: left out by itself in both, so neither meets the other', () => {
	const ext = checkExtensions([
		file('a.json', part({ choices: { encryption: [['wpa2', 'Mine']] } }, 'a')),
		file('b.json', part({ choices: { encryption: [['wpa2', 'Mine too']] } }, 'b')),
	]);
	assert.deepEqual(ext.definitions.map(d => d.contributions[0].left), [undefined, undefined]);
	assert.deepEqual(contributionKeys('a.json', part({ choices: { encryption: [['wpa2', 'Mine']] } })), []);
});

test('a clash along a chain: what\'s said of a holder that isn\'t shown itself is true', () => {
	const ext = checkExtensions([
		file('a.json', part({ fields: [flag('one')] }, 'a')),
		file('b.json', part({ fields: [flag('one'), flag('two')] }, 'b')),
		file('c.json', part({ fields: [flag('two')] }, 'c')),
	]);
	const left = ext.definitions.map(d => d.contributions[0].left);
	assert.match(left[1]!, /a\.json makes the same section\.fields contribution and comes first: it's kept/);
	assert.match(left[2]!, /b\.json comes first with the same section\.fields key, though it isn't shown either/);
	assert.ok(!/it's kept/.test(left[2]!));
});

test('a secret field of a package: masked in the change list once the list is in, before any form has it', async () => {
	const d = { ...part({ fields: [{ option: 'sectoken', label: 'Token', type: 'text', secret: true }, flag('plain')] }, 'sec'), id: 'sec' };
	const proto = { sewr: 2, id: 'tun', contribute: [{
		slot: 'interfaces.proto', proto: 'tun', label: 'Tun', fields: [{ option: 'prototoken', label: 'T', type: 'text', secret: true }],
		children: [{ title: 'Peers', fields: [{ option: 'childtoken', label: 'C', type: 'text', secret: true }] }],
	}] };
	const ubus = { batch: async () => [{ ok: true, data: { answers: [true] } }] } as never;
	await loadExtList(ubus, { files: [file('sec.json', d), file('tun.json', proto)], version: 'dev' }, new Map(), { reserved: [], newer: '' });
	const text = (config: string, option: string) => describeChange(config, ['set', 's', option, 'hunter2']);
	assert.ok(!text('wireless', 'sectoken').includes('hunter2'));
	assert.ok(text('wireless', 'plain').includes('hunter2'));
	assert.ok(!text('network', 'prototoken').includes('hunter2'));
	assert.ok(!text('network', 'childtoken').includes('hunter2'));
});

test('clash notes: a key goes by whoever holds it, shown or not', () => {
	const notes = (...parts: object[]) => checkExtensions(parts.map((c, i) => file(`${'abc'[i]}.json`, part(c, 'abc'[i])))).definitions.map(d => d.contributions[0].left);
	const left = notes({ fields: [flag('one')] }, { fields: [flag('one'), flag('two')] }, { fields: [flag('one')] });
	assert.match(left[2]!, /a\.json makes the same section\.fields contribution and comes first: it's kept/);
	// the first left out for what this client doesn't know: not kept
	const unknownFirst = notes({ after: 'nope', fields: [flag('one')] }, { fields: [flag('one')] });
	assert.match(unknownFirst[1]!, /a\.json comes first with the same section\.fields key, though it isn't shown either/);
});
