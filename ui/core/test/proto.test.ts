// The interfaces.proto slot (docs/extensions.md): a fixture package
// (fixtures/gre.json, as a package would install it in ext.d) adds GRE to
// Interfaces next to sewr's own protocols; what a protocol's contribution
// may say, its fields held apart from other protocols' of the same
// option, and the screen's check again with each of its loads
// (views/ext-recheck.ts).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { accessKey, Uci } from '../src/client.ts';
import { extGuardsNeeds, extListNeeds } from '../src/access.ts';
import { Changes } from '../src/changes.ts';
import { checkDefinition, checkExtensions, slotContributions } from '../src/ext.ts';
import { FormState } from '../src/form-state.ts';
import { builtInProtocols, interfaceForm, interfaceSettings, loadInterfacesContext, type Protocol, protoChoices } from '../src/interfaces.ts';
import { BUILT_IN_PROTOS, PROTO_SLOT_OPTIONS } from '../src/protocols.ts';
import { type ExtShared, SlotCheck } from '../src/views/ext-recheck.ts';
import { loadExtList } from '../src/views/ext-list.ts';
import { interfaceProtocols, PROTO_SLOT } from '../src/views/interfaces.ts';
import { router, type Section, uciRouter } from './router.ts';

const GRE = readFileSync(new URL('./fixtures/gre.json', import.meta.url), 'utf8');
const gre = JSON.parse(GRE);
const file = (name: string, d: unknown, key = '1') => ({ name, key, text: typeof d === 'string' ? d : JSON.stringify(d) });
// a definition with one protocol (its element's keys besides slot)
const proto = (id: string, c: object) => ({ sewr: 2, id, contribute: [{ slot: 'interfaces.proto', ...c }] });
const protocolOf = (d: unknown) => {
	const r = checkDefinition('x.json', d);
	if (!r.ok) assert.fail(r.error);
	return r.def.contributions[0];
};

test('a protocol: its keys, its own fields (not those every interface has, but a device of its own), its summary', () => {
	const c = protocolOf({ ...gre, id: 'x' });
	assert.equal(c.left, undefined);
	assert.equal(c.key, 'gre');
	const p = c.value as Protocol;
	assert.deepEqual([p.proto, p.label, p.device, p.peer, p.prefixes], ['gre', 'GRE tunnel', 'own', false, undefined]);
	// metric is every interface's: left out by itself
	assert.deepEqual(p.fields.map(f => f.option), ['ipaddr', 'peeraddr', 'mtu', 'ttl']);
	assert.equal(p.summary!({ peeraddr: '198.51.100.9' }), '198.51.100.9');
	const own = protocolOf(proto('x', { proto: '3g', label: 'Mobile', device: 'own', peer: true, prefixes: true, fields: [{ option: 'device', label: 'Modem', type: 'text' }] })).value as Protocol;
	assert.deepEqual([own.fields.map(f => f.option), own.peer, own.prefixes], [['device'], true, true]);
	const needs = protocolOf(proto('x', { proto: 'l2tp', label: 'L2TP', fields: [{ option: 'device', label: 'Device', type: 'text' }, { option: 'server', label: 'Server', type: 'text' }] })).value as Protocol;
	assert.deepEqual([needs.device, needs.fields.map(f => f.option)], ['needs', ['server']]);
});

test('a protocol: faults refuse its definition; what this client doesn\'t know leaves out the protocol, said', () => {
	const refused = (c: object, why: RegExp) => {
		const r = checkDefinition('x.json', proto('x', c));
		assert.equal(r.ok, false, JSON.stringify(c));
		assert.match((r as { error: string }).error, why);
	};
	refused({ proto: 'Gre', label: 'G' }, /proto: not a valid name/);
	refused({ proto: 'gre' }, /“label” is missing/);
	refused({ proto: 'gre', label: 'G', peer: 'yes' }, /peer: not true or false/);
	refused({ proto: 'gre', label: 'G', fields: [{ option: 'a', label: 'A', type: 'text' }, { option: 'a', label: 'B', type: 'text' }] }, /an option twice/);
	refused({ proto: 'gre', label: 'G', fields: [{ option: 'a', label: 'A', type: 'text', depends: [{ b: '1' }] }] }, /a depends on b, which neither it nor the slot has/);
	refused({ proto: 'gre', label: 'G', fields: [{ option: 'k', label: 'K', type: 'text', secret: true }], summary: ['k'] }, /secret field/);
	refused({ proto: 'gre', label: 'G', summary: ['nope'] }, /no field “nope”/);
	refused({ proto: 'gre', label: 'G', fields: Array.from({ length: 33 }, (_, i) => ({ option: `o${i}`, label: 'O', type: 'text' })) }, /more than 32/);
	refused({ proto: 'gre', label: 'G', fields: [{ option: 'a', label: 'A', type: 'select', choices: Array.from({ length: 33 }, (_, i) => [`${i}`, 'x']) }] }, /more than 32/);
	// a depends on the slot's options is fine
	assert.equal(protocolOf(proto('x', { proto: 'gre', label: 'G', fields: [{ option: 'a', label: 'A', type: 'text', depends: [{ auto: '1' }] }] })).left, undefined);
	// a source's choices, a device this client doesn't know, what comes later (a button on the protocol's own rows, other status blocks, …)
	const child = { title: 'Peers', fields: [{ option: 'k', label: 'K', type: 'text' }] };
	for (const [c, why] of [
		[{ device: 'shared' }, /unknown device “shared”/],
		[{ children: [{ ...child, fields: [{ option: 'k', label: 'K', type: 'textarea' }] }] }, /unknown field type “textarea”/],
		[{ status: { source: 'state', rows: 'r', match: 'name', blocks: [{ type: 'chart' }] } }, /unknown widget “chart”/],
		[{ status: { source: 'state', rows: 'r', match: 'name', blocks: [{ type: 'values', items: [{ label: 'X', field: 'x', format: 'gauge' }] }] } }, /unknown format “gauge”/],
		// what a protocol's calls can't fill in, a page's keys on a Generate, parts no one uses yet
		[{ status: { source: 'chosen', rows: 'r', match: 'name', blocks: [{ type: 'values', items: [{ label: 'X', field: 'x' }] }] } }, /a source with an input in a protocol/],
		[{ fields: [{ option: 'a', label: 'A', type: 'text' }, { type: 'computed', name: 'b', label: 'B', source: 'chosen_row', value: 'b' }] }, /a source with an input in a protocol/],
		[{ fields: [{ option: 'a', label: 'A', type: 'text', generate: 'fill' }] }, /a form's Generate with confirm/],
		[{ fields: [{ option: 'a', label: 'A', type: 'text', generate: 'fill_asked' }] }, /a form's Generate with needs/],
		[{ fields: [{ option: 'a', label: 'A', type: 'text', generate: 'fill_done' }] }, /a form's Generate with done/],
		[{ fields: [{ option: 'a', label: 'A', type: 'text', generate: 'fill_exit' }] }, /a form's Generate with exit/],
		[{ fields: [{ option: 'a', label: 'A', type: 'text', generate: 'fill_refresh' }] }, /a form's Generate with refresh/],
		[{ fields: [{ option: 'a', label: 'A', type: 'text', generate: 'fill_busy' }] }, /a form's Generate with busyWhile/],
		[{ fields: [{ option: 'a', label: 'A', type: 'text', generate: 'fill_off' }] }, /a form's Generate with unavailable/],
	] as const) {
		const d = {
			...proto('x', { proto: 'gre', label: 'G', ...c }),
			inputs: { span: { label: 'Span', choices: [['60', 'Minute']] } },
			sources: {
				modems: { object: 'gre-sewr', method: 'list', parse: { as: 'json' } }, state: { object: 'x-sewr', method: 'status', parse: { as: 'json' } },
				chosen: { object: 'x-sewr', method: 'status', params: { s: { input: 'span' } }, parse: { as: 'json' } },
				chosen_row: { object: 'x-sewr', method: 'get', params: { a: { row: 'a' }, s: { input: 'span' } }, parse: { as: 'json' } },
			},
			actions: Object.fromEntries(Object.entries({
				show: { label: 'S', call: { object: 'x-sewr', method: 'show' }, reply: 'show' },
				fill: { label: 'F', call: { object: 'x-sewr', method: 'fill' }, reply: 'fill', confirm: 'Sure?' },
				fill_asked: { label: 'F', call: { object: 'x-sewr', method: 'fill' }, reply: 'fill', needs: ['state'] },
				fill_done: { label: 'F', call: { object: 'x-sewr', method: 'fill' }, reply: 'fill', done: 'Done.' },
				fill_exit: { label: 'F', call: { object: 'x-sewr', method: 'fill' }, reply: 'fill', exit: { '1': 'Failed' } },
				fill_refresh: { label: 'F', call: { object: 'x-sewr', method: 'fill' }, reply: 'fill', refresh: ['state'] },
				fill_busy: { label: 'F', call: { object: 'x-sewr', method: 'fill' }, reply: 'fill', busyWhile: 'state' },
				fill_off: { label: 'F', call: { object: 'x-sewr', method: 'fill' }, reply: 'fill', unavailable: 'Not now.' },
				plain_fill: { label: 'F', call: { object: 'x-sewr', method: 'fill' }, reply: 'fill' },
			}).filter(([k]) => JSON.stringify(c).includes(`"${k}"`))),
		};
		const l = protocolOf(d);
		assert.match(l.left ?? '', why);
		assert.equal(l.newer, true);
	}
});

test('a protocol\'s key: a built-in\'s stays sewr\'s; of two packages, the first file\'s; the packages after the built-ins, by label', () => {
	const e = checkExtensions([
		file('a.json', proto('a', { proto: 'static', label: 'Mine' })),
		file('b.json', proto('b', { proto: 'ipip', label: 'IP in IP' })),
		file('c.json', proto('c', { proto: 'ipip', label: 'Other' })),
		file('gre.json', GRE),
		file('w.json', proto('w', { proto: 'wireguard', label: 'WG' })),
		file('x.json', proto('x', { proto: 'none', label: 'None of mine' })),
	]);
	// wireguard is a package's key now (sewr-app-wireguard's): any package may give it
	assert.deepEqual(e.definitions.map(d => d.contributions[0].left), [
		'sewr has this interfaces.proto contribution built in', undefined, 'b.json makes the same interfaces.proto contribution and comes first: it\'s kept', undefined,
		undefined, 'sewr has this interfaces.proto contribution built in',
	]);
	return interfaceProtocols({ ext: e, guards: new Map([['file:/lib/netifd/proto/gre.sh', true]]), access: new Map(), key: '' }, 'newer').then(r => {
		assert.deepEqual(r.protocols.map(p => p.proto), ['static', 'dhcp', 'dhcpv6', 'pppoe', 'none', 'gre', 'ipip', 'wireguard']);
		assert.equal(r.notes.length, 3);
		assert.match(r.notes[0], /^An addition from \/usr\/share\/sewr\/ext\.d\/a\.json isn't shown: sewr has this/);
	});
});

test('the choice: a package\'s protocol unless netifd answered without its handler; a netifdProto guard by the screen\'s own answer', async () => {
	const e = checkExtensions([file('gre.json', GRE), file('l2tp.json', { ...proto('l2tp', { proto: 'l2tp', label: 'L2TP', when: ['ppp'] }), guards: { ppp: { netifdProto: 'l2tp' } } })]);
	const list = { ext: e, guards: new Map([['file:/lib/netifd/proto/gre.sh', true], ['netifdProto:l2tp', true]]), access: new Map(), key: '' };
	const { protocols } = await interfaceProtocols(list, '');
	assert.deepEqual(protocols.slice(5).map(p => p.proto), ['gre', 'l2tp']);
	const offered = (protos?: string[]) => protoChoices(protos && { protos } as any, protocols).map(([p]) => p);
	assert.deepEqual(offered(), ['static', 'dhcp', 'dhcpv6', 'pppoe', 'none', 'gre', 'l2tp']);
	assert.deepEqual(offered(['dhcp', 'gre']), ['static', 'dhcp', 'none', 'gre']);
	// netifd's answer, not the sign-in's, for a guard the screen has itself
	assert.deepEqual((await interfaceProtocols(list, '', ['dhcp'])).protocols.slice(5).map(p => p.proto), ['gre']);
	// a guard that's absent: hidden, unsaid; one not answered: left out, said
	const absent = await interfaceProtocols({ ...list, guards: new Map([['file:/lib/netifd/proto/gre.sh', false]]) }, '');
	assert.deepEqual([absent.protocols.length, absent.notes.length], [5, 1]);
	assert.match(absent.notes[0], /l2tp\.json isn't shown: its guard “netifdProto l2tp” couldn't be checked/);
});

// /etc/config/network with a GRE tunnel, and a LAN to switch to one
const network: Section[] = [
	{ '.anonymous': false, '.type': 'interface', '.name': 'lan', device: 'br-lan', proto: 'static', ipaddr: ['192.168.1.1/24'], metric: '5' },
	{ '.anonymous': false, '.type': 'interface', '.name': 'tun', proto: 'gre', ipaddr: '203.0.113.2', peeraddr: '198.51.100.9', mtu: '1400' },
	{ '.anonymous': true, '.type': 'device', '.name': 'cfg030f15', name: 'br-lan', type: 'bridge', ports: ['eth0'] },
];
const IFACES = 0;

async function greForm(protocols: Protocol[]) {
	const r = uciRouter(Date.now, { network, firewall: [], wireless: [], dhcp: [] });
	const uci = new Uci(r.ubus);
	const form = new FormState(uci, interfaceForm(protocols), { changes: new Changes(uci) });
	await form.load();
	return { r, form, rows: () => form.state.sections[IFACES].rows };
}

test('a package\'s protocol on Interfaces: its own fields, held apart from static\'s of the same option; a switch keeps what passes; Save as LuCI', async () => {
	const { protocols } = await interfaceProtocols({ ext: checkExtensions([file('gre.json', GRE)]), guards: new Map([['file:/lib/netifd/proto/gre.sh', true]]), access: new Map(), key: '' }, '');
	const { r, form, rows } = await greForm(protocols);
	const [lan, tun] = [0, 1];
	assert.deepEqual(rows().map(x => x.summary), ['Static address · 192.168.1.1/24 · br-lan', 'GRE tunnel · 198.51.100.9']);
	// its own fields (no device: it makes its own), metric and boot every interface's
	assert.deepEqual(rows()[tun].fields.map(f => f.label), ['Protocol', 'Local address', 'Remote address', 'MTU', 'TTL', 'IPv4 routing table', 'IPv6 routing table', 'Up without a link', 'Bring up at boot']);
	assert.deepEqual(rows()[tun].values.ipaddr, '203.0.113.2');
	// static's ipaddr is a list: not kept as GRE's (a text); the metric (every interface's) stays, hidden
	form.change(IFACES, 'proto', 'gre', lan);
	assert.deepEqual([rows()[lan].values.ipaddr, rows()[lan].values.metric], ['', '5']);
	assert.ok(!rows()[lan].fields.some(f => f.option === 'device'));
	form.change(IFACES, 'peeraddr', '198.51.100.20', lan);
	form.change(IFACES, 'ipaddr', '192.0.2.7', lan);
	// back to static: its addresses as they were
	form.change(IFACES, 'proto', 'static', lan);
	assert.deepEqual(rows()[lan].values.ipaddr, ['192.168.1.1/24']);
	form.change(IFACES, 'proto', 'gre', lan);
	assert.deepEqual([rows()[lan].values.ipaddr, rows()[lan].values.peeraddr], ['192.0.2.7', '198.51.100.20']);
	assert.equal(await form.save(), true, form.state.saveError ?? '');
	// only GRE's options and the slot's; static's and the device gone, as LuCI does
	assert.deepEqual(r.changes('network'), [
		['set', 'lan', 'proto', 'gre'], ['set', 'lan', 'ipaddr', '192.0.2.7'], ['set', 'lan', 'peeraddr', '198.51.100.20'], ['remove', 'lan', 'device'],
	]);
	// a GRE tunnel to static: its local address (a text) isn't kept as static's list: addresses are asked for
	form.change(IFACES, 'proto', 'static', tun);
	assert.deepEqual(rows()[tun].values.ipaddr, []);
	assert.equal(await form.save(), false);
	assert.equal(rows()[tun].errors.ipaddr, 'Add at least one entry');
});

test('a Save takes a definition given while the form was edited; a switch keeps an option the old protocol didn\'t show (the file\'s)', async () => {
	const { r, form, rows } = await greForm(builtInProtocols);
	const { protocols } = await interfaceProtocols({ ext: checkExtensions([file('gre.json', GRE)]), guards: new Map([['file:/lib/netifd/proto/gre.sh', true]]), access: new Map(), key: '' }, '');
	form.change(IFACES, 'proto', 'dhcp', 0);
	form.redefine(interfaceForm(protocols));
	assert.equal(form.def.sections[IFACES].variants!.fields.has('gre'), false);
	assert.equal(await form.save(), true, form.state.saveError ?? '');
	assert.equal(form.def.sections[IFACES].variants!.fields.has('gre'), true, 'taken once saved');
	assert.deepEqual(rows()[1].fields.map(f => f.option), ['proto', 'ipaddr', 'peeraddr', 'mtu', 'ttl', 'ip4table', 'ip6table', 'force_link', 'auto']);
	// a DHCP uplink with an MTU (no field of DHCP's) switched to GRE: its MTU is the file's, and stays
	r.commit('network', list => list.map(x => (x['.name'] === 'lan' ? { ...x, mtu: '1492' } : x)));
	await form.load();
	form.change(IFACES, 'proto', 'gre', 0);
	assert.equal(rows()[0].values.mtu, '1492');
	form.change(IFACES, 'peeraddr', '198.51.100.30', 0);
	assert.equal(await form.save(), true, form.state.saveError ?? '');
	assert.ok(!r.changes('network').some(c => c[2] === 'mtu'), JSON.stringify(r.changes('network')));
});

test('an interface whose protocol no definition gives: by name, its options kept, not switched here', async () => {
	const { form, rows } = await greForm(builtInProtocols);
	assert.deepEqual([rows()[1].summary, rows()[1].fields.map(f => f.option)], ['gre', ['proto', 'auto']]);
	form.change(IFACES, 'proto', 'dhcp', 1);
	assert.equal(await form.save(), false);
	assert.match(rows()[1].errors.proto, /doesn't know the settings of gre: switch it in LuCI/);
	// the package comes: the form takes it at once (no edits), or once they're dropped
	const { protocols } = await interfaceProtocols({ ext: checkExtensions([file('gre.json', GRE)]), guards: new Map([['file:/lib/netifd/proto/gre.sh', true]]), access: new Map(), key: '' }, '');
	form.redefine(interfaceForm(protocols));
	assert.equal(form.def.sections[IFACES].variants!.fields.has('gre'), false, 'kept while edited');
	form.reset();
	assert.deepEqual(rows()[1].fields.map(f => f.option), ['proto', 'ipaddr', 'peeraddr', 'mtu', 'ttl', 'ip4table', 'ip6table', 'force_link', 'auto']);
	assert.equal(rows()[1].values.peeraddr, '198.51.100.9');
});

// --- checked again with the screen's loads

const ALL = new Map([...extListNeeds, ...extGuardsNeeds].map(c => [accessKey(c), true]));

// a router listing these files (a newer key: a new text), with guards answered as given
function extRouter(listed: () => { name: string; key: string; text: string }[], answers: Record<string, boolean | null>) {
	const r = uciRouter(Date.now, { network, firewall: [], wireless: [], dhcp: [] });
	r.override = c => (c.object === 'sewr-ext' && c.method === 'list'
		? { result: [0, { files: listed().map(f => (c.params.have.some((h: any) => h.name === f.name && h.key === f.key) ? { name: f.name, key: f.key } : f)), version: 'dev' }] }
		: c.object === 'sewr-ext' && c.method === 'guards' ? { result: [0, { answers: c.params.guards.map((g: any) => answers[`${g.kind}:${g.value}`] ?? null) }] }
		: c.object === 'network' && c.method === 'get_proto_handlers' ? { result: [0, { static: {}, dhcp: {}, gre: {} }] }
		: undefined);
	return r;
}

const settle = () => new Promise(res => setTimeout(res, 20));

test('checked again: in the context\'s own request (list, guards, access); one more only for a new text; none before the sign-in\'s answers', async () => {
	let files = [file('gre.json', GRE, 'k1')];
	const answers: Record<string, boolean | null> = { 'file:/lib/netifd/proto/gre.sh': true };
	const r = extRouter(() => files, answers);
	const uci = new Uci(r.ubus);
	const shared: ExtShared = { list: undefined, files: new Map(), access: ALL, newer: 'newer' };
	const check = new SlotCheck(r.ubus, [PROTO_SLOT], shared);
	// the sign-in's answers not in: the screen asks nothing itself
	await loadInterfacesContext(uci, check);
	assert.deepEqual(r.requests.at(-1)!.filter(c => c.startsWith('sewr-ext')), ['sewr-ext.guards']); // the kernel's VLANs, the page's own
	// the shell's list: the screen's request asks the list and its protocols' guards
	const list = await loadExtList(r.ubus, { files, version: 'dev' }, ALL, { reserved: [], newer: 'newer', files: shared.files });
	check.shell({ ...shared, list });
	assert.equal(check.state.list, list);
	const n = r.requests.length;
	await loadInterfacesContext(uci, check);
	await settle();
	assert.deepEqual(r.requests.slice(n).map(q => q.filter(c => c.startsWith('sewr-ext'))), [['sewr-ext.guards', 'sewr-ext.list', 'sewr-ext.guards']]);
	assert.equal(check.state.list, list, 'nothing changed: the same list');
	// a guard's answer changed: a new list, no more requests
	answers['file:/lib/netifd/proto/gre.sh'] = false;
	await loadInterfacesContext(uci, check);
	await settle();
	assert.equal(r.requests.length, n + 2);
	assert.deepEqual((await interfaceProtocols(check.state.list, '')).protocols.length, 5);
	// a new definition (installed over SSH): its text, then one more request for its guards
	answers['file:/lib/netifd/proto/gre.sh'] = true;
	files = [...files, file('l2tp.json', { ...proto('l2tp', { proto: 'l2tp', label: 'L2TP', when: ['x'] }), guards: { x: { file: '/lib/netifd/proto/l2tp.sh' } } }, 'k2')];
	answers['file:/lib/netifd/proto/l2tp.sh'] = true;
	await loadInterfacesContext(uci, check);
	await settle();
	assert.deepEqual(r.requests.slice(n + 2).map(q => q.filter(c => c.startsWith('sewr-ext'))), [['sewr-ext.guards', 'sewr-ext.list', 'sewr-ext.guards'], ['sewr-ext.guards']]);
	assert.deepEqual(r.bodies.at(-1).map((b: any) => b.params[3].guards), [[{ kind: 'file', value: '/lib/netifd/proto/l2tp.sh' }]]);
	assert.deepEqual((await interfaceProtocols(check.state.list, '')).protocols.slice(5).map(p => p.proto), ['gre', 'l2tp']);
	// gone from the list: none
	files = [];
	await loadInterfacesContext(uci, check);
	await settle();
	assert.equal(check.state.list, null);
	// may not list them: nothing asked
	check.shell({ ...shared, list: null, access: new Map() });
	const m = r.requests.length;
	await loadInterfacesContext(uci, check);
	assert.deepEqual(r.requests.slice(m).flat().filter(c => c.startsWith('sewr-ext')), ['sewr-ext.guards']);
});

test('checked again: loads that overlap each take their own replies; the latest asked that answered wins', async () => {
	const files = [file('gre.json', GRE, 'k1')];
	const r = extRouter(() => files, { 'file:/lib/netifd/proto/gre.sh': true, 'file:/lib/netifd/proto/l2tp.sh': true });
	const shared: ExtShared = { list: undefined, files: new Map(), access: ALL, newer: '' };
	const list = await loadExtList(r.ubus, { files, version: 'dev' }, ALL, { reserved: [], newer: '', files: shared.files });
	const check = new SlotCheck(r.ubus, [PROTO_SLOT], { ...shared, list });
	const a = check.ask(), b = check.ask();
	assert.deepEqual([a.calls.length, b.calls.length], [2, 2]);
	const ok = (data: unknown) => ({ ok: true as const, data });
	const l2tp = file('l2tp.json', { ...proto('l2tp', { proto: 'l2tp', label: 'L2TP', when: ['x'] }), guards: { x: { file: '/lib/netifd/proto/l2tp.sh' } } }, 'k2');
	// the later load answers first: a new file, gre's guard present
	b.take([ok({ files: [{ name: 'gre.json', key: 'k1' }, l2tp], version: 'dev' }), ok({ answers: [true] })]);
	// the earlier one's replies (gre absent) come after: dropped, not read with b's question
	a.take([ok({ files: [{ name: 'gre.json', key: 'k1' }], version: 'dev' }), ok({ answers: [false] })]);
	await settle();
	assert.deepEqual((await interfaceProtocols(check.state.list, '')).protocols.slice(5).map(p => p.proto), ['gre', 'l2tp']);
});

test('the slot\'s names the checker has apart (protocols.ts) are the page\'s; which protocols the form has, by proto, file and its key', async () => {
	assert.deepEqual(PROTO_SLOT_OPTIONS, interfaceSettings.sections[IFACES].fields.map(f => f.option));
	assert.deepEqual(BUILT_IN_PROTOS, builtInProtocols.map(p => p.proto));
	const list = (key: string, access: [string, boolean][] = []) => ({
		ext: checkExtensions([file('gre.json', GRE, key)]), guards: new Map([['file:/lib/netifd/proto/gre.sh', true]]), access: new Map(access), key: `${key}${access.length}`,
	});
	const [a, b, c] = await Promise.all([interfaceProtocols(list('k1'), ''), interfaceProtocols(list('k1', [['x', true]]), ''), interfaceProtocols(list('k2'), '')]);
	assert.equal(a.key, b.key, 'another answer, the same protocols');
	assert.notEqual(a.key, c.key, 'a new text');
});

test('a switch through another protocol: the file\'s value only for an option no protocol the row had showed (no list into a text, no PPPoE password in clear)', async () => {
	const dial = file('dial.json', proto('dial', {
		proto: 'dial', label: 'Dial-up', device: 'own',
		fields: [{ option: 'password', label: 'Password (shown)', type: 'text' }, { option: 'device', label: 'Modem', type: 'text' }, { option: 'apn', label: 'APN', type: 'text' }],
	}));
	const { protocols } = await interfaceProtocols({ ext: checkExtensions([file('gre.json', GRE), dial]), guards: new Map([['file:/lib/netifd/proto/gre.sh', true]]), access: new Map(), key: '' }, '');
	const r = uciRouter(Date.now, { network: [...network, { '.anonymous': false, '.type': 'interface', '.name': 'wan', device: 'eth1', proto: 'pppoe', username: 'me', password: 'secret' }], firewall: [], wireless: [], dhcp: [] });
	const uci = new Uci(r.ubus);
	const form = new FormState(uci, interfaceForm(protocols), { changes: new Changes(uci) });
	await form.load();
	const rows = () => form.state.sections[IFACES].rows;
	// static's list of addresses, through DHCP, isn't GRE's local address
	form.change(IFACES, 'proto', 'dhcp', 0);
	form.change(IFACES, 'proto', 'gre', 0);
	assert.equal(rows()[0].values.ipaddr, '');
	form.change(IFACES, 'peeraddr', '198.51.100.30', 0);
	// PPPoE's password, through DHCP, isn't shown in a field that isn't secret
	form.change(IFACES, 'proto', 'dhcp', 2);
	form.change(IFACES, 'proto', 'dial', 2);
	assert.equal(rows()[2].values.password, '');
	// a device field of its own sits where the slot's was
	assert.deepEqual(rows()[2].fields.map(f => f.option).slice(0, 4), ['proto', 'password', 'device', 'apn']);
	form.change(IFACES, 'device', '/dev/ttyUSB0', 2);
	assert.equal(await form.save(), true, form.state.saveError ?? '');
	assert.deepEqual(r.changes('network'), [
		['set', 'lan', 'proto', 'gre'], ['set', 'lan', 'peeraddr', '198.51.100.30'], ['remove', 'lan', 'device'], ['remove', 'lan', 'ipaddr'],
		['set', 'wan', 'proto', 'dial'], ['set', 'wan', 'device', '/dev/ttyUSB0'], ['remove', 'wan', 'password'], ['remove', 'wan', 'username'],
	]);
});

test('the built-ins a screen gives are the slot\'s', () => {
	assert.throws(() => slotContributions(PROTO_SLOT, undefined, new Map(), builtInProtocols.slice(1).map(p => ({ key: p.proto, value: p }))), /built-ins other than the slot's/);
	assert.equal(slotContributions(PROTO_SLOT, undefined, new Map(), builtInProtocols.map(p => ({ key: p.proto, value: p }))).shown.length, 5);
});

// a definition with a protocol (its element's keys besides slot) and shared entries
const withShared = (c: object, more: object = {}) => ({
	sewr: 2, id: 'x',
	sources: {
		key: { object: 'x-sewr', method: 'get_key', params: { k: { row: 'priv' } }, parse: { as: 'json' } },
		state: { object: 'x-sewr', method: 'status', parse: { as: 'json' } },
	},
	actions: {
		gen: { label: 'Generate', call: { object: 'x-sewr', method: 'gen' }, reply: 'fill' },
		show: {
			label: 'Show', reply: 'show', secret: true, fields: [{ name: 'f', label: 'F', type: 'text', default: { row: 'pub' } }],
			call: { object: 'x-sewr', method: 'show', params: { a: { field: 'f' }, p: { parent: '.name' }, r: { row: 'pub' } } },
		},
		plain: { label: 'Plain', call: { object: 'x-sewr', method: 'plain' } },
	},
	...more,
	contribute: [{ slot: 'interfaces.proto', proto: 'x', label: 'X', fields: [{ option: 'priv', label: 'Private', type: 'text', secret: true }], ...c }],
});
const kids = (fields: object[] = [], more: object = {}) => ({ children: [{ title: 'Peers', fields: [{ option: 'pub', label: 'Public', type: 'text' }, { option: 'sec', label: 'Secret', type: 'text', secret: true }, ...fields], ...more }] });

test('a protocol\'s generate and computed fields, child list, status and row buttons, and a form\'s values in calls: what\'s known but wrong refuses the definition', () => {
	const fine = checkDefinition('x.json', withShared({
		...kids([{ option: 'k2', label: 'K', type: 'text', unique: true, differsFrom: { parent: 'priv' }, generate: 'gen' }]),
		fields: [{ option: 'priv', label: 'Private', type: 'text', secret: true, generate: 'gen' }, { type: 'computed', name: 'pub', label: 'Public', source: 'key', value: 'pub' }],
		status: { source: 'state', rows: 'interfaces', match: 'name', blocks: [{ type: 'values', items: [{ label: 'Port', field: 'port', empty: 'none' }] }] },
		rowActions: [{ action: 'show', on: 'children' }],
	}));
	assert.ok(fine.ok, (fine as { error: string }).error);
	assert.equal(fine.ok && fine.def.contributions[0].left, undefined);
	const refused = (d: object, why: RegExp) => {
		const r = checkDefinition('x.json', d);
		assert.equal(r.ok, false, JSON.stringify(d).slice(0, 300));
		assert.match((r as { error: string }).error, why);
	};
	const proto = (c: object, more?: object) => withShared(c, more);
	// child lists: their protocol's name, one only, fields, what differsFrom names
	refused(proto({ proto: 'gre_x', ...kids() }), /a-z and 0-9 only/);
	refused(proto({ proto: 'switch', ...kids() }), /not switch/);
	refused(proto({ children: [kids().children[0], kids().children[0]] }), /more than 1 entries/);
	refused(proto({ children: [{ title: 'Peers' }] }), /“fields” is missing/);
	refused(proto(kids([{ option: 'k2', label: 'K', type: 'text', differsFrom: { parent: 'nope' } }])), /differs from the interface's nope, which the protocol doesn't have/);
	refused(proto(kids([], { rowTitle: { options: ['sec'] } })), /“sec” is a secret field/);
	refused(proto(kids([{ option: 'k2', label: 'K', type: 'text', depends: [{ priv: '1' }] }])), /k2 depends on priv, which the list doesn't have/);
	// generate: an action that fills, on a text field, its call taking the row's fields only
	refused(proto({ fields: [{ option: 'priv', label: 'P', type: 'text', generate: 'plain' }] }), /isn't a button that fills the form without a panel/);
	refused(proto({ fields: [{ option: 'priv', label: 'P', type: 'text', generate: 'nope' }] }), /no action “nope”/);
	refused(proto({ fields: [{ option: 'mtu', label: 'M', type: 'number', generate: 'gen' }] }), /only for text fields/);
	refused(proto({ fields: [{ option: 'priv', label: 'P', type: 'text', generate: 'gen' }] }, {
		actions: { gen: { label: 'G', call: { object: 'x-sewr', method: 'gen', params: { a: { row: 'nope' } } }, reply: 'fill' } },
	}), /no field “nope” in the row/);
	// computed: a source that takes one field of the row, which is there
	refused(proto({ fields: [{ type: 'computed', name: 'pub', label: 'P', source: 'state', value: 'x' }] }), /doesn't take one field of the row/);
	refused(proto({ fields: [{ type: 'computed', name: 'pub', label: 'P', source: 'key', value: 'x' }] }), /worked out from priv, which isn't a field here/);
	// a form's values: only to the definition's own object; such a source never polls or reloads
	for (const params of [{ row: 'priv' }, { parent: '.name' }, { field: 'f' }, { input: 'i' }])
		refused(proto({}, { inputs: { i: { label: 'I', choices: [['1', 'One']] } }, sources: { key: { object: 'x-sewr', method: 'get', params, parse: { as: 'json' } } } }), /params: a placeholder as the whole of them/);
	refused(proto({}, { sources: { key: { object: 'network.interface', method: 'dump', params: { k: { row: 'priv' } }, parse: { as: 'json' } } } }), /goes only to the definition's own object, x-sewr/);
	refused(proto({}, { actions: { a: { label: 'A', call: { object: 'file', method: 'exec', params: { command: '/bin/x', params: [{ field: 'f' }] } }, fields: [{ name: 'f', label: 'F', type: 'text' }], reply: 'fill' } } }), /own object, x-sewr/);
	refused(proto({}, { sources: { key: { object: 'x-sewr', method: 'get', params: { k: { row: 'priv' } }, parse: { as: 'json' }, poll: 5 } } }), /no poll or then/);
	refused(proto({}, { sources: { key: { object: 'x-sewr', method: 'get', params: { k: { row: 'priv' } }, parse: { as: 'json' } }, other: { object: 'x-sewr', method: 'list', parse: { as: 'json' }, then: ['key'] } } }), /only a computed field makes it/);
	refused(proto({}, { sources: { key: { object: 'x-sewr', method: 'get', params: { k: { field: 'f' } }, parse: { as: 'json' } } } }), /a source has no panel fields/);
	refused(proto({}, { actions: { a: { label: 'A', call: { object: 'x-sewr', method: 'a', params: { k: { field: 'g' } } }, fields: [{ name: 'f', label: 'F', type: 'text' }] } } }), /no field “g” in its panel/);
	// status: a source of its own (no poll, then or form value)
	refused(proto({ status: { source: 'key', rows: 'r', match: 'name', blocks: [{ type: 'values', items: [{ label: 'X', field: 'x' }] }] } }), /takes a form's value/);
	refused(proto({ status: { source: 'state', rows: 'r', match: 'name', blocks: [{ type: 'values', items: [{ label: 'X', field: 'x' }] }] } }, {
		sources: { state: { object: 'x-sewr', method: 'status', parse: { as: 'json' }, poll: 5 } },
	}), /has a poll or then/);
	// row buttons: a reply; fill on every row; children only with a child list; the form's values they name
	refused(proto({ ...kids(), rowActions: [{ action: 'show', on: 'all' }] }), /fills it \(reply: fill\)/);
	refused(proto({ rowActions: [{ action: 'show', on: 'children' }] }), /the protocol has no child list/);
	refused(proto({ ...kids(), rowActions: [{ action: 'show', on: 'children' }, { action: 'show', on: 'children' }] }), /show a second time/);
	refused(proto({ ...kids([], {}), rowActions: [{ action: 'show', on: 'children' }] }, {
		actions: { show: { label: 'S', reply: 'show', call: { object: 'x-sewr', method: 's', params: { r: { row: '.name' } } } } },
	}), /no “\.name” in the row \(its rows have no names\)/);
	refused(proto({ ...kids(), rowActions: [{ action: 'show', on: 'children' }] }, {
		actions: { show: { label: 'S', reply: 'show', call: { object: 'x-sewr', method: 's', params: { r: { parent: 'nope' } } } } },
	}), /no “nope” in the row's parent/);
	refused(proto({ ...kids(), rowActions: [{ action: 'show', on: 'children' }] }, {
		actions: { show: { label: 'S', reply: 'show', fields: [{ name: 'f', label: 'F', type: 'text', default: { row: 'sec' } }], call: { object: 'x-sewr', method: 's' } } },
	}), /f's default is a secret field's/);
	// a button's panel and reply
	refused(proto({}, { actions: { a: { label: 'A', reply: 'fill', secret: true, call: { object: 'x-sewr', method: 'a' } } } }), /only for a button whose reply is shown/);
	refused(proto({}, { actions: { a: { label: 'A', reply: 'fill', fields: [{ name: 't', label: 'T', type: 'textarea', validate: 'host' }], call: { object: 'x-sewr', method: 'a' } } } }), /only for text and list fields/);
	refused(proto({}, { actions: { a: { label: 'A', reply: 'fill', fields: [{ name: 't', label: 'T', type: 'text', file: true }], call: { object: 'x-sewr', method: 'a' } } } }), /only for a textarea/);
	refused(proto({}, { actions: { a: { label: 'A', reply: 'fill', fields: Array.from({ length: 5 }, (_, i) => ({ name: `f${i}`, label: 'F', type: 'text' })), call: { object: 'x-sewr', method: 'a' } } } }), /more than 4 entries/);
	refused(proto({}, { actions: { a: { label: 'A', reply: 'fill', fields: [{ name: 'f', label: 'F', type: 'text', default: { host: 1 } }], call: { object: 'x-sewr', method: 'a' } } } }), /host: not true/);
});

test('on a page: unique only on a list, a fill needs a named section; a row\'s value in its button refuses it', () => {
	const page = (form: object, blocks: object[] = [{ type: 'form' }], more: object = {}) => ({
		sewr: 2, id: 'x', ...more,
		contribute: [{ slot: 'menu', title: 'X', blocks, form: { config: 'x', sections: [{ title: 'S', type: 't', fields: [{ option: 'a', label: 'A', type: 'text', ...form }] }] } }],
	});
	const left = (d: object, why: RegExp) => {
		const r = checkDefinition('x.json', d);
		assert.ok(r.ok, (r as { error: string }).error);
		assert.match(r.ok ? r.def.contributions[0].left ?? '' : '', why);
	};
	const refused = (d: object, why: RegExp) => assert.match((checkDefinition('x.json', d) as { error: string }).error, why);
	const leftOf = (d: object) => {
		const r = checkDefinition('x.json', d);
		assert.ok(r.ok, (r as { error: string }).error);
		return r.ok ? r.def.contributions[0].left : undefined;
	};
	left({ ...page({}), contribute: [{ slot: 'menu', title: 'X', blocks: [{ type: 'form' }], form: { config: 'x', sections: [{ title: 'S', section: 's', fields: [{ option: 'a', label: 'A', type: 'text', unique: true }] }] } }] }, /unknown key “unique”/);
	assert.equal(leftOf(page({ unique: true })), undefined);
	assert.equal(leftOf(page({ generate: 'gen' }, [{ type: 'form' }], { actions: { gen: { label: 'G', reply: 'fill', call: { object: 'x-sewr', method: 'g' } } } })), undefined);
	// a fill needs a named section to go to
	refused(page({}, [{ type: 'form' }, { type: 'actions', actions: ['gen'] }], { actions: { gen: { label: 'G', reply: 'fill', call: { object: 'x-sewr', method: 'g' } } } }), /the page's has no named section/);
	const r = checkDefinition('x.json', page({}, [{ type: 'actions', actions: ['gen'] }], { actions: { gen: { label: 'G', call: { object: 'x-sewr', method: 'g', params: { a: { row: 'a' } } } } } }));
	assert.match((r as { error: string }).error, /takes a row's value, and a page has no rows/);
	const s = checkDefinition('x.json', page({}, [{ type: 'values', source: 'k', items: [{ label: 'K', field: 'k' }] }], { sources: { k: { object: 'x-sewr', method: 'get', params: { a: { row: 'a' } }, parse: { as: 'json' } } } }));
	assert.match((s as { error: string }).error, /source k takes a form's value: only a computed field uses it/);
	// { host } in a call: a button's, to its own object; a source's is unknown (its answer would differ by client)
	assert.equal(leftOf(page({}, [{ type: 'actions', actions: ['gen'] }], { actions: { gen: { label: 'G', call: { object: 'x-sewr', method: 'g', params: { a: { host: true } } } } } })), undefined);
	refused(page({}, [{ type: 'actions', actions: ['gen'] }], { actions: { gen: { label: 'G', call: { object: 'other', method: 'g', params: { a: { host: true } } } } } }), /goes only to the definition's own object/);
	refused(page({}, [{ type: 'actions', actions: ['gen'] }], { actions: { gen: { label: 'G', call: { object: 'x-sewr', method: 'g', params: { a: { host: 'x' } } } } } }), /host: not true/);
	left(page({}, [{ type: 'values', source: 's', items: [{ label: 'A', field: 'a' }] }], { sources: { s: { object: 'x-sewr', method: 'status', params: { a: { host: true } }, parse: { as: 'json' } } } }), /router's address in a source/);
});

test('SlotCheck.may: any alternative whole (a command, or the command with its arguments), not all of them', () => {
	const cmd = { scope: 'file', object: '/usr/bin/x', function: 'exec' };
	const args = { scope: 'file', object: '/usr/bin/x status', function: 'exec' };
	const base = { scope: 'ubus', object: 'file', function: 'exec' };
	const access = new Map([[accessKey(base), true], [accessKey(args), true]]);
	const check = new SlotCheck(router({}).ubus, [PROTO_SLOT], { list: { ext: { definitions: [], refused: [] }, guards: new Map(), access, key: '' }, files: new Map(), access: new Map(), newer: '' });
	assert.equal(check.may([[base, cmd], [base, args]]), true);
	assert.equal(check.may([[base, cmd]]), false);
});

test('a load under way when the screen goes says nothing, also of a list that came back empty', async () => {
	const r = router({});
	const shared: ExtShared = { list: { ext: { definitions: [], refused: [] }, guards: new Map(), access: new Map(), key: 'k' }, files: new Map(), access: ALL, newer: '' };
	const check = new SlotCheck(r.ubus, [PROTO_SLOT], shared);
	const { take } = check.ask();
	check.stop();
	await take([{ ok: true, data: { files: [] } }] as never);
	assert.notEqual(check.state.list, null);
});

test('a load from before the shell\'s list says nothing of it, also of a list that came back empty', async () => {
	const list = (key: string) => ({ ext: { definitions: [], refused: [] }, guards: new Map(), access: new Map(), key });
	const shared: ExtShared = { list: list('a'), files: new Map(), access: ALL, newer: '' };
	const check = new SlotCheck(router({}).ubus, [PROTO_SLOT], shared);
	const { take } = check.ask();
	const next = list('b');
	check.shell({ ...shared, list: next });
	await take([{ ok: true, data: { files: [] } }] as never);
	assert.equal(check.state.list, next);
});
