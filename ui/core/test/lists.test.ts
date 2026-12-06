// Step 6b: what packages add to the lists on built-in screens (LIST.column,
// LIST.action), a button above a page, a page's buttons with a reply or a
// page to open, a protocol's buttons with a page's keys, and checks across
// rows and sources in slots, with the fixture package (fixtures/lists.json).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { accessKey, Uci } from '../src/client.ts';
import { extListNeeds } from '../src/access.ts';
import { Changes } from '../src/changes.ts';
import { checkDefinition, checkExtensions, type Contribution } from '../src/ext.ts';
import { FormState } from '../src/form-state.ts';
import { NAME, TYPE } from '../src/form.ts';
import { builtInProtocols, interfaceForm, type InterfacesContext, type Protocol } from '../src/interfaces.ts';
import { keyValue, rowKeyError } from '../src/list-slot.ts';
import { pageAccess, pageShown, pluginFormDef, type PluginPage } from '../src/plugin-page.ts';
import { ACTION_BUSY } from '../src/reply.ts';
import type { ExtShared, SlotList } from '../src/views/ext-recheck.ts';
import { LIST_COLUMNS, ListExtras } from '../src/views/list-extras.ts';
import { SlotSources } from '../src/views/slot-sources.ts';
import { PluginPageData } from '../src/views/plugin-page.ts';
import { ActionPanels, rowButtons } from '../src/views/proto-actions.ts';
import { ROW_GONE, SAVE_FIRST } from '../src/views/panels.ts';
import { CHILDREN, IFACES, refreshKeys } from '../src/views/interfaces.ts';
import { hasSlots, pageSlots } from '../src/views/slot-hook.ts';
import { partSources } from '../src/views/slot-key.ts';
import { type FakeCall, router, uciRouter } from './router.ts';

const TEXT = readFileSync(new URL('./fixtures/lists.json', import.meta.url), 'utf8');
const ROWS = readFileSync(new URL('./fixtures/rows.json', import.meta.url), 'utf8');
const fixture = () => JSON.parse(TEXT);
const checked = (d: unknown = fixture(), file = 'lists.json') => {
	const r = checkDefinition(file, d);
	if (!r.ok) assert.fail(r.error);
	return r.def;
};
const refused = (change: (d: any) => void, why: RegExp) => {
	const d = fixture();
	change(d);
	const r = checkDefinition('lists.json', d);
	assert.equal(r.ok, false, JSON.stringify(why));
	assert.match((r as { error: string }).error, why);
};
const leftAt = (change: (d: any) => void, slot: string, why: RegExp) => {
	const d = fixture();
	change(d);
	const c = checked(d).contributions.find(x => x.slot === slot)!;
	assert.match(c.left ?? '', why);
	assert.equal(c.newer, true);
};
const slot = (d: any, s: string) => d.contribute.find((c: { slot: string }) => c.slot === s);

test('the fixture: every contribution checked, none left out', () => {
	for (const c of [...checked().contributions, ...checked(JSON.parse(ROWS), 'rows.json').contributions]) assert.equal(c.left, undefined, `${c.slot}: ${c.left}`);
});

test('checks: what\'s malformed refuses; a name a newer client may have leaves out', () => {
	refused(d => { d.actions.wake.call = { object: 'file', method: 'exec', params: { command: '/bin/true' } }; }, /runs a command/);
	refused(d => { d.actions.wake.call = { object: 'file', method: 'exec', params: { command: '/bin/true', params: [{ row: 'mac' }] } }; }, /goes only to the definition's own object/);
	refused(d => { d.actions.wake.call.object = 'other'; }, /goes only to the definition's own object/);
	refused(d => { d.actions.wake.call.params = { x: 'fixed' }; }, /a row's button takes the row/);
	refused(d => { d.actions.wake.call.params = { x: { parent: 'mac' } }; }, /in the row's parent/);
	refused(d => { slot(d, 'dhcp.leases.column').source = 'nope'; }, /no source “nope”/);
	refused(d => { slot(d, 'dhcp.leases.action').action = 'nope'; }, /no action “nope”/);
	refused(d => { d.actions.check.call.params = { x: { row: 'mac' } }; }, /goes only|a page has no rows/);
	refused(d => { d.actions.svcpage.open = 'nope'; }, /no page \/p\/lists\/nope/);
	refused(d => { d.actions.svcpage.call = { object: 'lists-sewr', method: 'x' }; }, /a call or a page to open, not both/);
		refused(d => { d.actions.svcpage.reply = 'show'; }, /a button that opens a page makes no call/);
	refused(d => { slot(d, 'dhcp.leases.action').slot = 'dhcp.leases.action'; d.contribute.push({ ...slot(d, 'dhcp.leases.action') }); }, /a second dhcp\.leases\.action contribution/);
	leftAt(d => { slot(d, 'dhcp.leases.column').match = 'hostname'; }, 'dhcp.leases.column', /no key “hostname”/);
	leftAt(d => { d.actions.wake.call.params.mac = { row: 'hostname' }; }, 'dhcp.leases.action', /no key “hostname”/);
	leftAt(d => { d.contribute[0].surprise = 1; }, 'dhcp.leases.column', /unknown key “surprise”/);
	leftAt(d => { slot(d, 'page.action').page = '/nowhere'; }, 'page.action', /no page “\/nowhere”/);
	leftAt(d => { d.actions.kick.reply = 'fill'; }, 'wireless.clients.action', /a button with reply fill here/);
	// a list with no actions has no slot for them, as any slot a client doesn't know
	const d = fixture();
	d.contribute.push({ slot: 'routes.action', action: 'wake' });
	assert.match(checked(d).contributions.at(-1)!.left ?? '', /unknown slot/);
	// a row's value as a key's type says
	assert.equal(rowKeyError('mac', '00:11:22:33:44:55'), undefined);
	assert.match(rowKeyError('mac', 'nope; reboot') ?? '', /Not a MAC/);
	assert.match(rowKeyError('ip', '1.2.3') ?? '', /Not an IP/);
	assert.equal(rowKeyError('name', 'wan_6'), undefined);
	assert.match(rowKeyError('name', 'a b') ?? '', /Not a name/);
	assert.match(rowKeyError('name', '') ?? '', /no such value/);
	assert.equal(keyValue('mac', 'AA:BB'), 'aa:bb');
});

// what a screen has of the fixture: every call allowed unless says otherwise
function slotList(may: (key: string) => boolean = () => true, d = fixture()): SlotList {
	const ext = checkExtensions([{ name: 'lists.json', key: '1', text: JSON.stringify(d) }]);
	const contributions = ext.definitions[0].contributions;
	const access = new Map(contributions.flatMap((c: Contribution) => c.checks).map(c => [accessKey(c), may(accessKey(c))]));
	const guards = new Map([['ubus:lists-sewr', true]]) as SlotList['guards'];
	return { ext, guards, access, key: 'k', visible: new Set(['/p/lists', '/p/lists/details']) };
}
const VENDORS = { vendors: [{ mac: 'aa:bb:cc:dd:ee:01', vendor: 'Acme' }, { mac: 'AA:BB:CC:DD:EE:02', vendor: '\u001b[31mevil' }] };
const answers = (more: Record<string, unknown> = {}) => ({
	'lists-sewr.get_vendors': { result: [0, VENDORS] }, 'lists-sewr.wake': { result: [0, { ok: true }] }, 'lists-sewr.kick': { result: [0, { text: 'kicked\n', name: 'kick.txt' }] },
	...more,
});
const LEASES = { column: 'dhcp.leases.column', action: 'dhcp.leases.action' };
const tick = () => new Promise(r => setTimeout(r, 5));
// a call's parameters as sent (the last), and what a fake router answers a method of the fixture with
const paramsOf = (r: { bodies: any[] }, method: string) => r.bodies.flat().filter(b => b.params?.[2] === method).at(-1)?.params[3];
const replies = new WeakMap<object, Record<string, object>>();
function reply(r: { override?: ((c: FakeCall) => object | undefined) }, method: string, answer: object) {
	const map = replies.get(r) ?? {};
	replies.set(r, map);
	map[method] = answer;
	r.override = c => (c.object === 'lists-sewr' || c.object === 'rows-sewr' ? map[c.method] : undefined);
}
async function leases(r: ReturnType<typeof router>, list: SlotList = slotList(), opts: object = {}) {
	const x = new ListExtras(r.ubus, LEASES, { host: 'h', ...opts });
	x.start();
	await x.take(list, 'newer');
	await tick();
	return x;
}
const ROW = { mac: 'AA:BB:CC:DD:EE:01', ip: '192.168.1.10' };

test('a screen with nothing for it: nothing to load', () => {
	assert.equal(hasSlots(null, LEASES), false);
	assert.equal(hasSlots(slotList(), { column: 'connections.nope', action: 'nope' }), false);
	assert.equal(hasSlots(slotList(), LEASES), true);
	assert.equal(hasSlots(slotList(), pageSlots('/firmware')), true);
	assert.equal(hasSlots(slotList(), pageSlots('/backup')), false);
});

test('a column: one call however many rows, matched by its key whatever the case; not plain text is said as such; a row without one its empty', async () => {
	const r = router(answers());
	const x = await leases(r);
	assert.deepEqual(x.columns(), [{ key: '+lists.json/vendor', header: 'Vendor' }]);
	const before = r.calls.filter(c => c === 'lists-sewr.get_vendors').length;
	assert.equal(before, 1);
	assert.equal(x.cells(ROW)['+lists.json/vendor'], 'Acme');
	assert.equal(x.cells({ mac: 'aa:bb:cc:dd:ee:02', ip: '' })['+lists.json/vendor'], '(not plain text)');
	assert.equal(x.cells({ mac: '00:00:00:00:00:00', ip: '' })['+lists.json/vendor'], 'unknown');
	for (let i = 0; i < 100; i++) x.cells({ mac: `aa:bb:cc:dd:ee:${i}`, ip: '' });
	assert.equal(r.calls.filter(c => c === 'lists-sewr.get_vendors').length, before);
	x.stop();
});

test('a slow column holds nothing up, a failing one says so under the list; the list\'s rows stay', async () => {
	const r = router(answers({ 'lists-sewr.get_vendors': { error: { code: -32000, message: 'Object not found' } } }));
	const x = new ListExtras(r.ubus, LEASES, { host: 'h' });
	x.start();
	const taken = x.take(slotList(), 'newer');
	await taken;
	await tick();
	assert.equal(x.cells(ROW)['+lists.json/vendor'], '–');
	assert.match(x.said().map(s => s.text).join(), /Vendor: Can't load this/);
	assert.equal(x.said().find(s => /Vendor/.test(s.text))?.error, true);
	x.stop();
});

test('the session may not: a column and a button are left out, and their source isn\'t called', async () => {
	const r = router(answers());
	const x = await leases(r, slotList(k => !/get_vendors|wake/.test(k)));
	assert.deepEqual(x.columns(), []);
	assert.deepEqual(x.buttons(ROW), []);
	assert.equal(r.calls.includes('lists-sewr.get_vendors'), false);
	x.stop();
});

test('a row\'s button: the row\'s values, checked first; what\'s wrong isn\'t sent; refresh and the list again; what it said outlives the row', async () => {
	const r = router(answers());
	let done = 0;
	const x = await leases(r, slotList(), { done: () => { done++; } });
	x.sync([JSON.stringify(ROW)]);
	const [b] = x.buttons(ROW);
	assert.equal(b.action.confirm, 'Send a wake-up packet to this device?');
	x.press(b);
	await tick();
	assert.deepEqual(paramsOf(r, 'wake'), { mac: ROW.mac, ip: ROW.ip });
	assert.deepEqual(x.panels.said(b.key), [{ text: 'Sent.' }]);
	assert.equal(done, 1);
	assert.equal(r.calls.filter(c => c === 'lists-sewr.get_vendors').length, 2);
	// the row gone: what it said stays, under the list
	x.sync([]);
	assert.deepEqual(x.said().map(s => s.text), ['Sent.']);
	// a value that isn't its key's type: not sent
	const n = r.calls.length;
	const bad = { mac: 'x; reboot', ip: '1.2.3.4' };
	x.sync([JSON.stringify(bad)]);
	const [c] = x.buttons(bad);
	x.press(c);
	await tick();
	assert.match(x.panels.said(c.key)[0].text, /mac: Not a MAC address.*not sent/);
	assert.equal(x.panels.said(c.key)[0].error, true);
	assert.equal(r.calls.length, n);
	x.stop();
});

test('a row gone between a poll and a press: no call, said; a panel with its row gone closes and keeps nothing', async () => {
	const r = router(answers());
	const x = await leases(r);
	x.sync([JSON.stringify(ROW)]);
	const [b] = x.buttons(ROW);
	x.sync([]);
	x.press(b);
	await tick();
	assert.deepEqual(x.panels.said(b.key), [{ text: ROW_GONE(), error: true }]);
	assert.equal(r.calls.includes('lists-sewr.wake'), false);
	// a panel
	const d = fixture();
	d.actions.wake.fields = [{ name: 'why', label: 'Why', type: 'text' }];
	const y = await leases(router(answers()), slotList(undefined, d));
	y.sync([JSON.stringify(ROW)]);
	const [p] = y.buttons(ROW);
	y.press(p);
	assert.ok(y.panels.view(p.key));
	y.sync([]);
	assert.equal(y.panels.view(p.key), undefined);
	x.stop();
	y.stop();
});

test('a reply on a list\'s button: a text shown, closed with the panel; a failed call and a reply\'s error are said; an exit status as the definition says', async () => {
	const CLIENTS = { column: 'wireless.clients.column', action: 'wireless.clients.action' };
	const r = router(answers());
	const x = new ListExtras(r.ubus, CLIENTS, { host: 'h' });
	x.start();
	await x.take(slotList(), 'n');
	const row = { mac: ROW.mac };
	x.sync([JSON.stringify(row)]);
	const [b] = x.buttons(row);
	x.press(b);
	await tick();
	assert.equal(x.panels.view(b.key)?.show?.text, 'kicked\n');
	x.panels.close(b.key);
	assert.equal(x.panels.view(b.key), undefined);
	x.stop();
	// a plain button's { error }, a call that fails
	for (const [reply, said] of [[{ result: [0, { error: 'Refused.' }] }, 'Refused.'], [{ error: { code: -32000, message: 'Object not found' } }, /Couldn't wake/], [{ result: [0, { code: 4, stderr: 'no way' }] }, /exit status 4.*no way/]] as const) {
		const q = router(answers({ 'lists-sewr.wake': reply }));
		const y = await leases(q);
		y.sync([JSON.stringify(ROW)]);
		const [c] = y.buttons(ROW);
		y.press(c);
		await tick();
		assert.match(y.panels.said(c.key)[0].text, typeof said === 'string' ? new RegExp(said) : said);
		assert.equal(y.panels.said(c.key)[0].error, true);
		y.stop();
	}
});

test('a button that opens a page: only one the session may open; needs and busyWhile off with why', async () => {
	const opened: string[] = [];
	const r = router({ 'lists-sewr.get_services': { result: [0, { services: [] }] }, 'lists-sewr.get_ready': { result: [0, { rows: [] }] } });
	const SERVICES = { column: 'services.column', action: 'services.action' };
	const x = new ListExtras(r.ubus, SERVICES, { host: 'h', open: p => opened.push(p) });
	x.start();
	await x.take(slotList(), 'n');
	const row = { service: 'rpcd' };
	x.sync([JSON.stringify(row)]);
	x.press(x.buttons(row)[0]);
	assert.deepEqual(opened, ['/p/lists/details']);
	const list = slotList();
	const hidden = new ListExtras(r.ubus, SERVICES, { host: 'h' });
	await hidden.take({ ...list, visible: new Set() }, 'n');
	assert.deepEqual(hidden.buttons(row), []);
	x.stop();
	// needs: off until its source has rows
	const INTERFACES = { column: 'interfaces.column', action: 'interfaces.action' };
	let ready = false;
	const q = router({ 'lists-sewr.get_ifstate': { result: [0, { interfaces: [] }] }, 'lists-sewr.get_ready': () => ({ result: [0, { rows: ready ? [{ ok: 1 }] : [] }] }) });
	const y = new ListExtras(q.ubus, INTERFACES, { host: 'h' });
	y.start();
	await y.take(slotList(), 'n');
	await tick();
	assert.equal(y.buttons({ interface: 'lan' })[0].disabled, 'Not ready yet.');
	ready = true;
	await y.load();
	assert.equal(y.buttons({ interface: 'lan' })[0].disabled, undefined);
	y.stop();
	// busyWhile on a page's button
	const b = router({ 'lists-sewr.get_busy': { result: [0, { rows: [{ what: 'x' }] }] } });
	const z = new ListExtras(b.ubus, pageSlots('/firmware'), { host: 'h' });
	z.start();
	await z.take(slotList(), 'n');
	await tick();
	assert.equal(z.buttons()[0].disabled, ACTION_BUSY());
	z.stop();
});

test('a slow column: the list\'s cells wait for nothing, each says it\'s coming, and an answer for sources no longer wanted does nothing', async () => {
	let answer!: (v: object) => void;
	const r = router(answers());
	const slow = new Promise<object>(res => { answer = res; });
	const x = new ListExtras(r.ubus, LEASES, { host: 'h' });
	(x as unknown as { ubus: { batch: unknown } }).ubus.batch = async () => [{ ok: true, data: await slow }];
	x.start();
	await x.take(slotList(), 'n');
	assert.equal(x.cells(ROW)['+lists.json/vendor'], '…');
	assert.deepEqual(x.said(), []);
	x.stop();
	answer(VENDORS);
	await tick();
	assert.equal(x.cells(ROW)['+lists.json/vendor'], '…');
});

test('a button that became busy or lost what it needs after it was drawn: not pressed, its panel\'s call not made', async () => {
	let rows: object[] = [{ ok: 1 }];
	const r = router({ 'lists-sewr.get_ifstate': { result: [0, { interfaces: [] }] }, 'lists-sewr.get_ready': () => ({ result: [0, { rows }] }), 'lists-sewr.probe': { result: [0, { code: 0 }] } });
	const x = new ListExtras(r.ubus, { column: 'interfaces.column', action: 'interfaces.action' }, { host: 'h' });
	x.start();
	await x.take(slotList(), 'n');
	await tick();
	const row = { interface: 'lan' };
	x.sync([JSON.stringify(row)]);
	const [b] = x.buttons(row);
	x.press(b);
	rows = [];
	await x.load();
	await x.panels.run(b.key);
	assert.equal(r.calls.includes('lists-sewr.probe'), false);
	assert.match(x.panels.view(b.key)!.said[0].text, /Not ready yet/);
	x.stop();
	// pressed as drawn, gone since
	const y = new ListExtras(r.ubus, { column: 'interfaces.column', action: 'interfaces.action' }, { host: 'h' });
	rows = [{ ok: 1 }];
	y.start();
	await y.take(slotList(), 'n');
	await tick();
	y.sync([JSON.stringify(row)]);
	const [c] = y.buttons(row);
	rows = [];
	await y.load();
	y.press(c);
	assert.equal(y.panels.view(c.key), undefined);
	y.stop();
});

// --- a page's buttons

function pageOf(d = fixture()): PluginPage {
	return checked(d).contributions.find(c => c.slot === 'menu')!.value as PluginPage;
}
const allowed = (p: PluginPage, not = /$^/) => new Map(checkedPageChecks(p).map(k => [k, !not.test(k)]));
function checkedPageChecks(p: PluginPage) {
	return [...p.actions.values()].flatMap(x => (x.call.object ? [accessKey({ scope: 'ubus', object: x.call.object, function: x.call.method })] : []))
		.concat(...['get', 'changes'].map(m => accessKey({ scope: 'ubus', object: 'uci', function: m })), accessKey({ scope: 'ubus', object: 'sewr', function: 'pending' }), accessKey({ scope: 'uci', object: 'lists', function: 'read' }),
			...['set', 'add', 'delete', 'order', 'revert'].map(m => accessKey({ scope: 'ubus', object: 'uci', function: m })), ...['apply', 'confirm', 'rollback'].map(m => accessKey({ scope: 'ubus', object: 'sewr', function: m })), accessKey({ scope: 'uci', object: 'lists', function: 'write' }));
}

const LISTS_CONFIG = [{ '.name': 'main', '.type': 'main', '.anonymous': false, name: 'x' }, { '.name': 'second', '.type': 'main', '.anonymous': false, name: 'y' }, { '.name': 'cfg1', '.type': 'item', '.anonymous': true, code: 'a' }];
function twoSections(d = fixture(), fixed = false) {
	const main = d.contribute.find((c: { form?: object }) => c.form);
	main.form.sections.splice(1, 0, { title: 'Second', section: 'second', fields: [{ option: 'note', label: 'Note there', type: 'text' }, { option: 'other', label: 'Other', type: 'text' }] });
	if (fixed) {
		d.sources.never = { object: 'lists-sewr', method: 'get_never', parse: { as: 'json', path: ['rows'] } };
		main.form.sections[0].readOnlyUnless = 'never';
	}
	return d;
}
async function pageWithForm(reply: object, d = twoSections(), rows: Record<string, []> = {}) {
	const page = pageOf(d);
	const r = uciRouter(Date.now, { lists: LISTS_CONFIG } as never);
	r.override = c => (c.object === 'lists-sewr' ? reply : undefined);
	const uci = new Uci(r.ubus);
	const form = new FormState(uci, pluginFormDef(page.form!, id => rows[id], id => !rows[id]?.length), { changes: new Changes(uci) });
	const opened: string[] = [];
	const data = new PluginPageData(r.ubus, page, allowed(page), { expired: () => {}, open: p => opened.push(p) }, { visible: new Set(['/p/lists/details']) });
	data.start();
	await form.load();
	return { r, form, data, opened };
}

test('a page\'s buttons: a panel before a call, its text shown; a page opened', async () => {
	const page = pageOf();
	assert.deepEqual([...page.actions.keys()].sort(), ['pagefill', 'pageshow', 'svcpage']);
	const { r, data: d, opened } = await pageWithForm({ result: [0, { text: 'the report\n', name: 'report.txt', notes: ['A note.'] }] });
	await d.run('svcpage');
	assert.deepEqual(opened, ['/p/lists/details']);
	await d.run('pageshow');
	assert.equal(d.panels.view('pageshow')?.action.fields[0].name, 'topic');
	await d.panels.run('pageshow');
	assert.equal(d.panels.view('pageshow')?.errors.topic, 'Required');
	assert.equal(r.calls.includes('lists-sewr.report'), false);
	d.panels.type('pageshow', 'topic', 'wifi');
	await d.panels.run('pageshow');
	assert.deepEqual(paramsOf(r, 'report'), { topic: 'wifi' });
	assert.equal(d.panels.view('pageshow')?.show?.text, 'the report\n');
	assert.deepEqual(d.panels.view('pageshow')?.said, [{ text: 'A note.' }]);
	d.stop();
});

test('a page\'s fill: into the first named section with the option, as edits, nothing staged; no form, nothing; what\'s let go isn\'t filled', async () => {
	const { form, data: d, r } = await pageWithForm({ result: [0, { values: { note: 'n', other: 'o' }, notes: ['From it.'] }] });
	const gone = d.takeForm(form);
	await d.run('pagefill');
	await tick();
	assert.equal(form.state.sections[0].rows[0].values.note, 'n');
	assert.equal(form.state.sections[1].rows[0].values.note || undefined, undefined);
	assert.equal(form.state.sections[1].rows[0].values.other, 'o');
	assert.deepEqual(d.panels.view('pagefill')?.said.map(s => s.text), ['Set: Note, Other.', 'From it.', 'Nothing is staged until you save.']);
	assert.equal(r.calls.includes('uci.set'), false);
	d.panels.close('pagefill');
	// what it may not fill: nothing of it
	form.reset();
	gone();
	await d.run('pagefill');
	await tick();
	assert.match(d.panels.view('pagefill')!.said[0].text, /The form isn't loaded/);
	assert.equal(form.state.sections[0].rows[0].values.note || undefined, undefined);
	d.stop();
});

test('a page\'s fill: an option no named section has takes nothing, a textarea\'s text stays; a read-only section isn\'t filled, the next one is', async () => {
	const a = await pageWithForm({ result: [0, { values: { note: 'n', nope: 'x' } }] });
	a.data.takeForm(a.form);
	await a.data.run('pagefill');
	await tick();
	assert.match(a.data.panels.view('pagefill')!.said.map(s => s.text).join(' '), /Nothing was taken from it:.*nope/);
	assert.equal(a.form.state.sections[0].rows[0].values.note || undefined, undefined);
	a.data.stop();
	const b = await pageWithForm({ result: [0, { values: { note: 'n' } }] }, twoSections(fixture(), true));
	b.data.takeForm(b.form);
	await b.data.run('pagefill');
	await tick();
	assert.equal(b.form.state.sections[1].rows[0].values.note, 'n');
	assert.equal(b.form.state.sections[0].rows[0].values.note || undefined, undefined);
	b.data.stop();
});

test('a form not loaded yet takes no fill', async () => {
	const page = pageOf(twoSections());
	const r = uciRouter(Date.now, { lists: LISTS_CONFIG } as never);
	r.override = c => (c.object === 'lists-sewr' ? { result: [0, { values: { note: 'n' } }] } : undefined);
	const uci = new Uci(r.ubus);
	const form = new FormState(uci, pluginFormDef(page.form!, () => undefined, () => true), { changes: new Changes(uci) });
	const d = new PluginPageData(r.ubus, page, allowed(page), undefined, { visible: new Set() });
	d.start();
	d.takeForm(form);
	await d.run('pagefill');
	await tick();
	assert.match(d.panels.view('pagefill')!.said[0].text, /The form isn't loaded/);
	d.stop();
});

test('a read-only login isn\'t offered a fill it couldn\'t save, nor a page it may not open', () => {
	const page = pageOf();
	const answers = allowed(page, /"write"|uci.*set|uci.*add|uci.*delete|uci.*order|uci.*revert|sewr.*apply|sewr.*confirm|sewr.*rollback/);
	const d = new PluginPageData(router({}).ubus, page, answers, undefined, { visible: new Set() });
	assert.equal(d.access.actions.has('pagefill'), false);
	assert.equal(d.access.actions.has('svcpage'), false);
	assert.equal(d.access.actions.has('pageshow'), true);
});

test('unique on a page\'s list: its other rows as edited; on a named section it\'s unknown', async () => {
	const named = fixture();
	named.contribute.find((c: { form?: object }) => c.form).form.sections[0].fields[0].unique = true;
	assert.match(checked(named).contributions.find(c => c.slot === 'menu')!.left ?? '', /unknown key “unique”/);
	const page = pageOf();
	const def = pluginFormDef(page.form!, () => undefined, () => false);
	const r = uciRouter(Date.now, { lists: [{ '.name': 'main', '.type': 'main', '.anonymous': false }, { '.name': 'cfg1', '.type': 'item', '.anonymous': true, code: 'a' }, { '.name': 'cfg2', '.type': 'item', '.anonymous': true, code: 'b' }] } as never);
	const form = new FormState(new Uci(r.ubus), def, { changes: new Changes(new Uci(r.ubus)) });
	await form.load();
	form.change(1, 'code', 'a', 1);
		assert.equal(form.state.sections[1].rows[1].blocking, true);
	form.change(1, 'code', 'c', 1);
	assert.equal(form.state.sections[1].rows[1].blocking, false);
});

test('a page\'s panel whose button needs what went since: said, no call', async () => {
	const d = fixture();
	d.actions.pageshow.needs = ['ready'];
	d.actions.pageshow.unavailable = 'Not ready yet.';
	const page = pageOf(d);
	let rows: object[] = [{ ok: 1 }];
	const r = router({ 'lists-sewr.get_ready': () => ({ result: [0, { rows }] }), 'lists-sewr.get_vendors': { result: [0, VENDORS] }, 'lists-sewr.get_busy': { result: [0, { rows: [] }] } });
	const answers = new Map([...allowed(page), ...[...page.sources.values()].map(s => [accessKey({ scope: 'ubus', object: s.object, function: s.method }), true] as const)]);
	const data = new PluginPageData(r.ubus, page, answers, undefined, { visible: new Set() });
	data.start();
	await tick();
	await data.run('pageshow');
	data.panels.type('pageshow', 'topic', 'x');
	rows = [];
	await data.load();
	await data.panels.run('pageshow');
	assert.equal(r.calls.includes('lists-sewr.report'), false);
	assert.match(data.panels.view('pageshow')!.said[0].text, /Not ready yet/);
	data.stop();
});

// --- a protocol's rows

function listProto(d = JSON.parse(ROWS)): Protocol {
	return checked(d, 'rows.json').contributions.find(c => c.slot === 'interfaces.proto')!.value as Protocol;
}
const ctxMore = (rows: Record<string, Record<string, string>[]> = {}) => ({ ask: () => ({ calls: [], take: () => {} }), may: () => true, sourceRows: (_f: string, s: string) => rows[s] });
async function tunnels(rows?: Record<string, Record<string, string>[]>, extra: object[] = [], def = JSON.parse(ROWS)) {
	const network = [
		{ '.name': 'lan', '.type': 'interface', '.anonymous': false, proto: 'static' },
		{ '.name': 'tun0', '.type': 'interface', '.anonymous': false, proto: 'listp', listkey: 'k0' },
		{ '.name': 'p1', '.type': 'listp_tun0', '.anonymous': false, desc: 'One' },
		{ '.name': 'p2', '.type': 'listp_tun0', '.anonymous': false, desc: 'Two' },
		{ '.name': 'p3', '.type': 'listp_other', '.anonymous': false, desc: 'Other' },
		...extra,
	];
	const r = uciRouter(Date.now, { network, firewall: [], wireless: [], dhcp: [] } as never);
	const uci = new Uci(r.ubus);
	const p = listProto(def);
	const protocols = [...builtInProtocols, p];
	const form = new FormState<InterfacesContext>(uci, interfaceForm(protocols, ctxMore(rows)), { changes: new Changes(uci) });
	await form.load();
	return { r, uci, form, p, protocols };
}
const rowIndex = (form: FormState<InterfacesContext>, name: string) => form.state.sections[IFACES].rows.findIndex(x => x.name === name);
const childIndex = (form: FormState<InterfacesContext>, name: string) => form.state.sections[CHILDREN].rows.findIndex(x => x.name === name);

test('rowActions on rows: a plain button on the protocol\'s own rows, save first, busy and asked as a page\'s, its call with .name', async () => {
	const { r, form, protocols } = await tunnels({ busy: [] });
	const offered = protocols.map(p => p.proto);
	const at = rowIndex(form, 'tun0');
	assert.deepEqual(rowButtons(form, protocols, IFACES, rowIndex(form, 'lan'), true, offered), []);
	const [b] = rowButtons(form, protocols, IFACES, at, false, offered);
	assert.equal(b.action.label, 'Reconnect');
	assert.equal(b.action.confirm, 'Reconnect this tunnel?');
	assert.equal(b.disabled, undefined);
	reply(r, 'reconnect', { result: [0, { ok: true }] });
	const panels = new ActionPanels(r.ubus, 'h');
	const after: string[] = [];
	panels.after = a => after.push(...a.refresh);
	panels.press(form, protocols, IFACES, b);
	await tick();
	assert.deepEqual(paramsOf(r, 'reconnect'), { interface: 'tun0' });
	assert.deepEqual(panels.said(b.key), [{ text: 'Reconnecting.' }]);
	assert.deepEqual(after, ['busy']);
	// an edit: save first
	form.change(IFACES, 'listkey', 'k1', at);
	assert.equal(rowButtons(form, protocols, IFACES, at, true, offered)[0].disabled, SAVE_FIRST());
	form.reset();
	const busy = await tunnels({ busy: [{ what: 'x' }] });
	assert.equal(rowButtons(busy.form, busy.protocols, IFACES, rowIndex(busy.form, 'tun0'), true, offered)[0].disabled, ACTION_BUSY());
});

test('a child row\'s fill: its own fields, as edits, whatever is saved; an option it may not fill takes nothing; a read-only login isn\'t offered it', async () => {
	const { r, form, protocols } = await tunnels();
	const offered = protocols.map(p => p.proto);
	const j = childIndex(form, 'p1');
	const [b] = rowButtons(form, protocols, CHILDREN, j, true, offered);
	assert.equal(b.action.reply, 'fill');
	assert.deepEqual(rowButtons(form, protocols, CHILDREN, j, false, offered), []);
	reply(r, 'fill_peer', { result: [0, { values: { weight: 'w-p1' } }] });
	const panels = new ActionPanels(r.ubus, 'h');
	panels.press(form, protocols, CHILDREN, b);
	await tick();
	assert.deepEqual(paramsOf(r, 'fill_peer'), { peer: 'p1' });
	assert.equal(form.state.sections[CHILDREN].rows[j].values.weight, 'w-p1');
	assert.match(panels.view(b.key)!.said.map(s => s.text).join(' '), /Set: Weight.*Nothing is staged/);
	reply(r, 'fill_peer', { result: [0, { values: { nope: 'x' } }] });
	panels.close(b.key);
	panels.press(form, protocols, CHILDREN, rowButtons(form, protocols, CHILDREN, j, true, offered)[0]);
	await tick();
	assert.match(panels.view(b.key)!.said.map(s => s.text).join(' '), /Nothing was taken/);
	// a new row has no name to send
	const k = form.add(CHILDREN, { [TYPE]: 'listp_tun0', '.name': '' } as never);
	assert.equal(rowButtons(form, protocols, CHILDREN, k, true, offered)[0].disabled, SAVE_FIRST());
});

test('a child list with names: a new row asks one, not a section the config has; sortable within its parent, stepping over another\'s rows', async () => {
	const { form } = await tunnels();
	const i = CHILDREN;
	const added = form.add(i, { [TYPE]: 'listp_tun0' });
	assert.equal(form.state.sections[i].rows[added].fields[0].label, 'Name');
	form.change(i, '.name', 'tun0', added);
		assert.equal(form.state.sections[i].rows[added].blocking, true);
	form.change(i, '.name', 'p9', added);
	assert.equal(form.state.sections[i].rows[added].blocking, false);
	form.reset();
	const names = () => form.state.sections[i].rows.map(x => x.name);
	assert.deepEqual(names(), ['p1', 'p2', 'p3']);
	form.move(i, 0, 1);
	assert.deepEqual(names(), ['p2', 'p1', 'p3']);
	// p1 has no other row of its parent after it: p3 is another's
	form.move(i, 1, 1);
	assert.deepEqual(names(), ['p2', 'p1', 'p3']);
});

test('a child row with a name through Save: added under its name, of its interface\'s type', async () => {
	const { form, r } = await tunnels();
	const added = form.add(CHILDREN, { [TYPE]: 'listp_tun0' });
	form.change(CHILDREN, '.name', 'p9', added);
	form.change(CHILDREN, 'desc', 'Nine', added);
	assert.equal(await form.save(), true);
	const add = r.bodies.flat().find(b => b.params?.[1] === 'uci' && b.params?.[2] === 'add')?.params[3];
	assert.equal(add.name, 'p9');
	assert.equal(add.type, 'listp_tun0');
});

test('a move among a parent\'s rows through Save: uci order, the rows it moved', async () => {
	const { form, r } = await tunnels();
	form.move(CHILDREN, 0, 1);
	assert.equal(await form.save(), true);
	const order = r.bodies.flat().find(b => b.params?.[1] === 'uci' && b.params?.[2] === 'order')?.params[3];
	assert.deepEqual(order.sections.filter((n: string) => n === 'p1' || n === 'p2'), ['p2', 'p1']);
});

test('in a protocol: unique among its interfaces, differsFrom another field, choices from a source as loaded', async () => {
	const { form, p } = await tunnels({ modems: [{ path: '/dev/m0', name: 'First' }] }, [{ '.name': 'tun1', '.type': 'interface', '.anonymous': false, proto: 'listp', listkey: 'k1' }]);
	const at = rowIndex(form, 'tun1');
	form.change(IFACES, 'listkey', 'k0', at);
	assert.equal(form.state.sections[IFACES].rows[at].blocking, true);
	form.change(IFACES, 'listkey', 'k2', at);
	form.change(IFACES, 'alt', 'k2', at);
	assert.equal(form.state.sections[IFACES].rows[at].blocking, true);
	form.change(IFACES, 'alt', 'other', at);
	assert.equal(form.state.sections[IFACES].rows[at].blocking, false);
	const f = p.fields.find(x => x.option === 'modem')!;
	assert.deepEqual((f.choices as (c: object) => unknown)({ context: form.context }), [['/dev/m0', 'First']]);
	assert.deepEqual([...partSources([p], () => true).keys()].sort().map(k => k.split('\n')[1]), ['busy', 'modems']);
	assert.deepEqual([...partSources([p], () => false).keys()], []);
});

test('section.fields: generate, unique, differsFrom and choices from a source', () => {
	const part = checked(JSON.parse(ROWS), 'rows.json').contributions.find(c => c.slot === 'section.fields')!.value as { fields: { option: string; generate?: { label: string }; choices?: unknown }[]; check: (v: object, s: object[]) => Record<string, string>; sources: Map<string, unknown>; file: string };
	assert.equal(part.fields[0].generate?.label, 'Generate');
	assert.deepEqual(part.check({ list_tag: 'a' }, [{ list_tag: 'a' }]), { list_tag: 'Already in another row of this list' });
	assert.deepEqual(part.check({ list_other: 'home', ssid: 'home' }, []), { list_other: 'The same as its ssid' });
	assert.deepEqual(part.check({ list_tag: 'a', list_other: 'b', ssid: 'c' }, [{ list_tag: 'z' }]), {});
	assert.deepEqual([...part.sources.keys()], ['modems']);
	assert.equal(part.file, 'rows.json');
});

// --- two packages, one id

const twoFiles = (make: (id: string) => object) => {
	const files = ['a', 'b'].map(id => ({ name: `${id}.json`, key: '1', text: JSON.stringify(make(id)) }));
	const ext = checkExtensions(files);
	const access = new Map(ext.definitions.flatMap(d => d.contributions).flatMap(c => c.checks).map(c => [accessKey(c), true]));
	return { ext, access, guards: new Map(), key: 'k', visible: new Set<string>() } as SlotList;
};
const columnOf = (id: string, more: object = {}) => ({
	sewr: 2, id,
	sources: { s: { object: `${id}-sewr`, method: 'get_x', parse: { as: 'json', path: ['rows'] } } },
	actions: { go: { label: id, refresh: ['s'], call: { object: `${id}-sewr`, method: 'go', params: { mac: { row: 'mac' } } } } },
	contribute: [{ slot: 'dhcp.leases.column', id: 'c', source: 's', match: 'mac', label: `By ${id}`, field: 'v' }, { slot: 'dhcp.leases.action', action: 'go' }],
	...more,
});
const ofTwo = () => router({
	'a-sewr.get_x': { result: [0, { rows: [{ mac: ROW.mac, v: 'from a' }] }] }, 'b-sewr.get_x': { result: [0, { rows: [{ mac: ROW.mac, v: 'from b' }] }] },
	'a-sewr.go': { result: [0, {}] }, 'b-sewr.go': { result: [0, {}] },
});

test('two files, one column id: each heading its own values, and a button loads its own file\'s source again', async () => {
	const r = ofTwo();
	const x = new ListExtras(r.ubus, LEASES, { host: 'h' });
	x.start();
	await x.take(twoFiles(columnOf), 'n');
	await tick();
	const heads = x.columns(), cells = x.cells(ROW);
	assert.deepEqual(heads.map(c => [c.header, cells[c.key]]), [['By a', 'from a'], ['By b', 'from b']]);
	x.sync([JSON.stringify(ROW)]);
	const before = r.calls.filter(c => c === 'b-sewr.get_x').length, others = r.calls.filter(c => c === 'a-sewr.get_x').length;
	x.press(x.buttons(ROW)[1]);
	await tick();
	assert.equal(r.calls.filter(c => c === 'b-sewr.get_x').length, before + 1);
	assert.equal(r.calls.filter(c => c === 'a-sewr.get_x').length, others);
	x.stop();
});

test('refreshKeys: by the button\'s own file', () => {
	assert.deepEqual(refreshKeys({ file: 'b.json', refresh: ['s'] } as never), ['b.json\ns']);
});

test('two columns on one source, by different fields: each its own match', async () => {
	const d = fixture();
	d.contribute.push({ slot: 'dhcp.leases.column', id: 'byip', source: 'vendors', match: 'ip', by: 'addr', label: 'By address', field: 'vendor' });
	const r = router(answers({ 'lists-sewr.get_vendors': { result: [0, { vendors: [{ mac: ROW.mac, addr: 'x', vendor: 'by mac' }, { mac: 'zz', addr: ROW.ip, vendor: 'by ip' }] }] } }));
	const x = await leases(r, slotList(undefined, d));
	const cells = x.cells(ROW);
	assert.deepEqual(x.columns().map(c => cells[c.key]), ['by mac', 'by ip']);
	x.stop();
});

test('columns past the limit: said, and their sources not called', async () => {
	const d = fixture();
	d.contribute = d.contribute.filter((c: { slot: string }) => c.slot.startsWith('dhcp') || c.slot === 'menu');
	for (const n of [1, 2, 3, 4]) {
		d.sources[`more${n}`] = { object: 'lists-sewr', method: `get_more${n}`, parse: { as: 'json', path: ['rows'] } };
		d.contribute.push({ slot: 'dhcp.leases.column', id: `m${n}`, source: `more${n}`, match: 'mac', label: `M${n}`, field: 'v' });
	}
	const r = router(answers({ 'lists-sewr.get_more1': { result: [0, { rows: [] }] }, 'lists-sewr.get_more2': { result: [0, { rows: [] }] }, 'lists-sewr.get_more3': { result: [0, { rows: [] }] } }));
	const x = await leases(r, slotList(undefined, d));
	assert.equal(x.columns().length, LIST_COLUMNS);
	assert.match(x.said().map(s => s.text).join(), /A column from lists.json isn't shown: a list takes 4/);
	assert.equal(r.calls.includes('lists-sewr.get_more4'), false);
	x.stop();
});

test('a poll on a list, a protocol or a section: no oftener than every 5 s', async () => {
	const set: number[] = [];
	const timers = { set: (_: () => void, ms: number) => { set.push(ms); return 0; }, clear: () => {} };
	const src = { object: 'x', method: 'get', parse: { as: 'json', path: [] }, poll: 3, then: [], optional: false } as never;
	const s = new SlotSources(router({ 'x.get': { result: [0, {}] } }).ubus, { data: {} }, { timers });
	s.start();
	await s.give(new Map([['k', { file: 'f', source: src, inputs: {} }]]));
	await tick();
	assert.ok(set.length > 0);
	assert.ok(set.every(ms => ms === 5000), String(set));
	s.stop();
	const lists: number[] = [];
	const d = fixture();
	d.sources.vendors.poll = 3;
	const x = new ListExtras(router(answers()).ubus, LEASES, { host: 'h', timers: { set: (_, ms) => { lists.push(ms); return 0; }, clear: () => {} } });
	x.start();
	await x.take(slotList(undefined, d), 'n');
	await tick();
	assert.ok(lists.length > 0 && lists.every(ms => ms === 5000), String(lists));
	x.stop();
});

test('shell(): checked again in a request of its own, then taken; one that fails takes what the shell has', async () => {
	const list = slotList();
	const ext = { list, files: new Map(), access: new Map([[accessKey(extListNeeds[0]), true]]), newer: 'n' } as ExtShared;
	const r = router(answers({ 'sewr-ext.list': { result: [0, { files: [{ name: 'lists.json', key: '1', text: TEXT }], version: 'dev' }] }, 'session.access': { result: [0, { access: true }] } }));
	const x = new ListExtras(r.ubus, LEASES, { host: 'h' });
	x.start();
	await x.shell(ext);
	await tick();
	assert.ok(r.calls.includes('sewr-ext.list'));
	assert.ok(r.requests.findIndex(q => q.includes('sewr-ext.list')) < r.requests.findIndex(q => q.includes('lists-sewr.get_vendors')));
	assert.deepEqual(x.columns().map(c => c.header), ['Vendor']);
	x.stop();
	const q = router(answers({ 'sewr-ext.list': { error: { code: -32000, message: 'Object not found' } } }));
	const y = new ListExtras(q.ubus, LEASES, { host: 'h' });
	y.start();
	await y.shell(ext);
	await tick();
	assert.deepEqual(y.columns().map(c => c.header), ['Vendor']);
	y.stop();
});

test('a panel field\'s default from a row: only what its key\'s type takes; a value that fails starts empty', async () => {
	const d = fixture();
	d.actions.wake.fields = [{ name: 'to', label: 'To', type: 'text', default: { row: 'ip' } }];
	d.actions.wake.call.params = { mac: { row: 'mac' }, to: { field: 'to' } };
	const r = router(answers());
	const x = await leases(r, slotList(undefined, d));
	const bad = { mac: ROW.mac, ip: '1.2.3.4; reboot' };
	x.sync([JSON.stringify(bad), JSON.stringify(ROW)]);
	x.press(x.buttons(bad)[0]);
	assert.equal(x.panels.view(x.buttons(bad)[0].key)?.fields[0].value, '');
	x.press(x.buttons(ROW)[0]);
	assert.equal(x.panels.view(x.buttons(ROW)[0].key)?.fields[0].value, ROW.ip);
	x.stop();
});

test('page.action may run a command, as a page\'s button; a row\'s value never goes to one', () => {
	const d = fixture();
	d.actions.check.call = { object: 'file', method: 'exec', params: { command: '/bin/true' } };
	assert.equal(checked(d).contributions.find(c => c.slot === 'page.action')!.left, undefined);
});

test('a button in a form this client doesn\'t know: leaves out what uses it, refuses nothing', () => {
	const d = fixture();
	delete d.actions.wake.call;
	d.actions.wake.call2 = { later: true };
	const c = checked(d).contributions;
	assert.match(c.find(x => x.slot === 'dhcp.leases.action')!.left ?? '', /unknown key “call2”|no call this client knows/);
	assert.equal(c.find(x => x.slot === 'dhcp.leases.column')!.left, undefined);
	const unused = fixture();
	unused.actions.spare = { label: 'S', later: 1 };
	assert.equal(checked(unused).contributions.find(x => x.slot === 'dhcp.leases.column')!.left, undefined);
});

test('an open button gives a page no access: a page with only that isn\'t shown, two pages don\'t keep each other', () => {
	const d = { sewr: 2, id: 'o', actions: { a: { label: 'A', open: 'b' }, b: { label: 'B', open: '' } }, contribute: [
		{ slot: 'menu', title: 'One', blocks: [{ type: 'actions', actions: ['a'] }] },
		{ slot: 'menu', sub: 'b', title: 'Two', blocks: [{ type: 'actions', actions: ['b'] }] },
	] };
	for (const c of checked(d, 'o.json').contributions) assert.equal(pageShown(c.value as PluginPage, pageAccess(c.value as PluginPage, new Map())), false);
});

test('checks of a protocol: a needs or busyWhile on its status source is refused', () => {
	const d = JSON.parse(ROWS);
	const p = d.contribute.find((c: { slot: string }) => c.slot === 'interfaces.proto');
	d.sources.st = { object: 'rows-sewr', method: 'get_busy', parse: { as: 'json' } };
	p.status = { source: 'st', rows: 'r', match: 'name', blocks: [{ type: 'values', items: [{ label: 'X', field: 'x' }] }] };
	d.actions.reconnect.busyWhile = 'st';
	const r = checkDefinition('rows.json', d);
	assert.match(r.ok ? '' : r.error, /status/);
	const e = JSON.parse(ROWS);
	const q = e.contribute.find((c: { slot: string }) => c.slot === 'interfaces.proto');
	q.rowActions = [{ action: 'gone', on: 'all' }];
	e.actions.gone = { label: 'G', open: 'x' };
	e.contribute.push({ slot: 'menu', sub: 'x', title: 'X', blocks: [{ type: 'text', text: 'x' }] });
	assert.match(checked(e, 'rows.json').contributions.find(c => c.slot === 'interfaces.proto')!.left ?? '', /a row's button that opens a page/);
});

test('a press carries its row: rows moved under it, the call goes to that row, gone means none', async () => {
	const { r, form, protocols } = await tunnels({ busy: [] }, [{ '.name': 'tun1', '.type': 'interface', '.anonymous': false, proto: 'listp' }]);
	const offered = protocols.map(p => p.proto);
	const at = rowIndex(form, 'tun1');
	const [b] = rowButtons(form, protocols, IFACES, at, true, offered);
	reply(r, 'reconnect', { result: [0, { ok: true }] });
	const panels = new ActionPanels(r.ubus, 'h');
	panels.press(form, protocols, IFACES, b);
	await tick();
	assert.deepEqual(paramsOf(r, 'reconnect'), { interface: 'tun1' });
	// a row gone: no call
	const n = r.calls.length;
	panels.press(form, protocols, IFACES, { ...b, rowKey: 'gone' });
	await tick();
	assert.equal(r.calls.length, n);
	assert.deepEqual(panels.said(b.key), [{ text: ROW_GONE(), error: true }]);
});

test('a panel open on a row since edited: not sent, save first', async () => {
	const d = JSON.parse(ROWS);
	d.actions.reconnect.fields = [{ name: 'why', label: 'Why', type: 'text' }];
	const { r, form, protocols } = await tunnels({ busy: [] }, [], d);
	const offered = protocols.map(p => p.proto);
	const at = rowIndex(form, 'tun0');
	const [b] = rowButtons(form, protocols, IFACES, at, true, offered);
	reply(r, 'reconnect', { result: [0, { ok: true }] });
	const panels = new ActionPanels(r.ubus, 'h');
	panels.press(form, protocols, IFACES, b);
	form.change(IFACES, 'listkey', 'k9', at);
	await panels.run(b.key);
	assert.equal(r.calls.includes('rows-sewr.reconnect'), false);
	assert.deepEqual(panels.view(b.key)!.said, [{ text: SAVE_FIRST(), error: true }]);
});

test('an import\'s button with .name on a new row: save first', async () => {
	const d = JSON.parse(ROWS);
	d.actions.reconnect.reply = 'fill';
	const p = d.contribute.find((c: { slot: string }) => c.slot === 'interfaces.proto');
	p.rowActions[0].on = 'all';
	const { form, protocols } = await tunnels(undefined, [], d);
	const j = form.add(IFACES, { proto: 'static' });
	const offered = protocols.map(x => x.proto);
	assert.equal(rowButtons(form, protocols, IFACES, j, true, offered).find(b => b.action.label === 'Reconnect')?.disabled, SAVE_FIRST());
});

test('a new child row may not take a new interface\'s name', async () => {
	const { form } = await tunnels();
	const i = form.add(IFACES, {});
	form.change(IFACES, NAME, 'newif', i);
	const j = form.add(CHILDREN, { [TYPE]: 'listp_tun0' });
	form.change(CHILDREN, NAME, 'newif', j);
	assert.equal(form.state.sections[CHILDREN].rows[j].blocking, true);
});

test('unique and differsFrom on a field depends hides: no block', async () => {
	const d = JSON.parse(ROWS);
	const p = d.contribute.find((c: { slot: string }) => c.slot === 'interfaces.proto');
	p.fields[0].depends = [{ alt: 'show' }];
	p.fields.find((f: { option?: string }) => f.option === 'alt').depends = [{ modem: 'show' }];
	p.children[0].fields[1].unique = true;
	p.children[0].fields[1].depends = [{ desc: 'show' }];
	const { form } = await tunnels(undefined, [{ '.name': 'tun1', '.type': 'interface', '.anonymous': false, proto: 'listp', listkey: 'k0' }], d);
	const at = rowIndex(form, 'tun1');
	form.change(IFACES, 'auto', '0', at);
	assert.equal(form.state.sections[IFACES].rows[at].blocking, false);
	form.change(CHILDREN, 'weight', '1', 0);
	form.change(CHILDREN, 'weight', '1', 1);
	assert.equal(form.state.sections[CHILDREN].rows[1].blocking, false);
});

test('a screen gone: a call that ends after it does nothing of the screen\'s', async () => {
	let done = 0;
	let answer!: (v: object) => void;
	const r = router(answers());
	const x = await leases(r, slotList(), { done: () => { done++; } });
	x.sync([JSON.stringify(ROW)]);
	(x.panels as unknown as { ubus: { call: unknown } }).ubus.call = () => new Promise(res => { answer = res; });
	x.press(x.buttons(ROW)[0]);
	x.stop();
	answer({});
	await tick();
	assert.equal(done, 0);
});

test('a file block\'s write may not be a button that opens a page', () => {
	const d = fixture();
	d.contribute.find((c: { form?: object }) => c.form).blocks.push({ type: 'file', read: 'notes', write: 'svcpage' });
	d.sources.notes = { object: 'lists-sewr', method: 'read_notes', parse: { as: 'file' } };
	const r = checkDefinition('lists.json', d);
	assert.match(r.ok ? '' : r.error, /goes only to the definition's own object/);
});

test('a no-call button in a form this client doesn\'t know, on every interface\'s row: left out, nothing refused', () => {
	const d = JSON.parse(ROWS);
	d.actions.later = { label: 'L', someday: 1 };
	d.contribute.find((c: { slot: string }) => c.slot === 'interfaces.proto').rowActions.push({ action: 'later', on: 'all' });
	assert.match(checked(d, 'rows.json').contributions.find(c => c.slot === 'interfaces.proto')!.left ?? '', /unknown key “someday”/);
});
