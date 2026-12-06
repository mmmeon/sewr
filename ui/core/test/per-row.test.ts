// Values and buttons per row, choices from a source and checks across
// fields (format 2, added without a new format: docs/extensions.md, Rows,
// choices and checks): the checker's faults and what it leaves out, the
// page's controller (per-row calls in a request of their own, a row's
// button), the view models both clients draw, and the form layer's typed
// selects and cross-field checks. The fixture is fixtures/perrow.json.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { accessKey, Uci } from '../src/client.ts';
import { checkForm, shownFields } from '../src/form.ts';
import { FormState } from '../src/form-state.ts';
import { formFieldDef, PAGE_MAX, pluginFormDef, type PluginPage, pluginPageChecks } from '../src/plugin-page.ts';
import { CONFIRM_VALUE_MAX, cellText, confirmValue, listRowNotes, listRowsOf, PluginPageData, ROW_ASKING, rowBound, rowButtonsView, rowCall, rowKeys, rowValuesView, savedRows } from '../src/views/plugin-page.ts';
import { stampReply } from '../src/format-value.ts';
import { lookedField } from '../src/lookup.ts';
import { leftOut, menuPage, outcome, refused } from './ext-helpers.ts';
import { router, uciRouter } from './router.ts';

const TEXT = readFileSync(new URL('./fixtures/perrow.json', import.meta.url), 'utf8');
const def = () => JSON.parse(TEXT);
const page = (d = def()) => menuPage('perrow.json', d);
const table = (d: any) => d.contribute[0].blocks[1];
const list = (d: any) => d.contribute[0].form.sections[0];
const noTimers = { timers: { set: () => 0, clear: () => {} } };
const until = async (ok: () => boolean, ms = 2000) => {
	const end = Date.now() + ms;
	while (!ok()) {
		if (Date.now() > end) throw new Error('timed out');
		await new Promise(r => setTimeout(r, 2));
	}
};
const all = (p: PluginPage, but: (k: string) => boolean = () => false) => new Map(pluginPageChecks(p).map(c => [accessKey(c), !but(accessKey(c))]));

const LINKS = { links: [{ name: 'wan', bytes: 1000 }, { name: 'lan', bytes: 2000 }, { name: 'bad\u001b[31m', bytes: 1 }, { name: 'wan', bytes: 3 }] };
const replies = (more: Record<string, unknown> = {}) => ({
	'perrow-sewr.get_periods': { result: [0, { periods: [{ period: '2026-10-01', title: 'October' }, { period: '2026-09-01' }, { period: 'x\u0007y' }] }] },
	'perrow-sewr.get_links': (q: any) => ({ result: [0, q.period ? { links: [{ name: 'wan', bytes: 7 }] } : LINKS] }),
	'perrow-sewr.get_link': (q: any) => (q.name === 'lan' ? { result: [4] } : { result: [0, { state: 'up', rx: 2048, tx: 1024 }] }),
	'perrow-sewr.reset_link': { result: [0, { code: 0 }] },
	...more,
});

// --- the checker

test('checked: a table\'s and a list\'s values and buttons per row, an input\'s and a select\'s choices from a source, checks across fields', () => {
	const p = page();
	const t = p.blocks[1];
	assert.ok(t.type === 'table');
	assert.deepEqual(t.rowValues?.map(v => [v.source, v.label, v.field]), [['link', 'State', 'state'], ['link', 'Today', 'rx']]);
	assert.deepEqual(t.rowActions, ['reset']);
	const s = p.form!.sections[0];
	assert.ok('type' in s);
	assert.deepEqual([s.rowValues?.map(v => v.source), s.rowActions], [['item'], ['kick']]);
	assert.deepEqual(s.checks?.map(c => [c.at, c.op, c.level]), [['every', '>=', 'error'], ['force', '>=', 'error'], ['force', '!=', 'hint']]);
	assert.deepEqual(s.fields[0].choicesFrom, { source: 'kinds', value: 'name', suffix: '.json', typed: true });
	assert.deepEqual(p.inputs.get('period')?.choicesFrom, { source: 'periods', value: 'period', label: 'title' });
	// the page has what they use: the input's source, the rows' sources and buttons
	assert.deepEqual([...p.sources.keys()].sort(), ['item', 'kinds', 'link', 'links', 'periods']);
	assert.deepEqual([...p.actions.keys()].sort(), ['kick', 'reset']);
});

test('refused, as faults: a row\'s call that takes nothing of the row, its parent, what the row hasn\'t; a row\'s button elsewhere or opening a page', () => {
	const cases: [(d: any) => void, RegExp][] = [
		[d => (d.sources.link.params = { name: 'wan' }), /takes nothing of the row/],
		[d => (d.sources.link.params = { name: { parent: 'name' } }), /takes only the row's values/],
		[d => (d.sources.link.params = { name: { row: '.name' } }), /takes “.name”, which the row doesn't have/],
		[d => (d.sources.item.params = { item: { row: 'nope' } }), /takes “nope”, which the row doesn't have/],
		[d => delete list(d).named, /takes “.name”, which the row doesn't have/],
		[d => (d.sources.link.object = 'other'), /goes only to the definition's own object/],
		[d => (d.actions.reset.call.object = 'file'), /goes only to the definition's own object|file/],
		[d => d.contribute[0].blocks.push({ type: 'actions', actions: ['reset'] }), /is a row's, and also elsewhere/],
		[d => (table(d).rowActions = ['reset', 'reset']), /a button twice/],
		[d => (table(d).rowValues = [{ source: 'links', label: 'x', field: 'x' }]), /takes nothing of the row/],
		[d => (d.contribute[0].form.sections.push({ title: 'One', section: 'main', rowActions: ['kick'], fields: [{ option: 'a', label: 'A', type: 'text' }] })), /only for a type's sections/],
		// a source with a row's value nothing per row uses
		[d => d.contribute[0].blocks.push({ type: 'values', source: 'link', items: [{ label: 'x', field: 'x' }] }), /takes a form's value/],
	];
	for (const [change, why] of cases) {
		const d = def();
		change(d);
		refused('perrow.json', d, why);
	}
});

test('refused: an input\'s choices from a source that isn\'t there, takes an input, or go to a command; checks that name what isn\'t a number or a unit', () => {
	const cases: [(d: any) => void, RegExp][] = [
		[d => (d.inputs.period.choicesFrom.source = 'nope'), /no source “nope”/],
		[d => (d.sources.periods.params = { p: { input: 'period' } }), /takes an input itself/],
		[d => (d.sources.links.object = 'other'), /input period's choices come from the router: a call with one goes only to the definition's own object/],
		[d => (d.inputs.period.choices = [['60', 'A minute']], d.inputs.period.default = '60', d.contribute[0].blocks.push({ type: 'chart', source: 'links', x: 'bytes', series: [{ field: 'bytes', label: 'B' }], span: { input: 'period' } })), /choices come from the router, not a number of seconds/],
		[d => (list(d).fields[0].choicesFrom.suffix = '../x'), /suffix/],
		[d => (list(d).fields.push({ option: 'z', label: 'Z', type: 'text', choicesFrom: { source: 'kinds', value: 'name', typed: true } })), /choices only for select|typed: only for a select/],
		[d => (list(d).checks[0].left.option = 'kind'), /isn't a number field/],
		[d => (list(d).checks[0].left.unit = 'kind'), /isn't a select of fixed choices/],
		[d => (list(d).fields[2].choices.push(['days', 'days'])), /choice “days” isn't one of the check's units/],
		[d => (list(d).checks[0].right.unit = 'weeks'), /isn't one of the check's units/],
		[d => delete list(d).checks[0].units, /the check has no units/],
		[d => (list(d).checks[0].left = { value: 1 }), /compares no option/],
		[d => (list(d).checks[0].at = 'nope'), /no field “nope”/],
		[d => (list(d).checks[1].when = [{ nope: '1' }]), /no field “nope”/],
	];
	for (const [change, why] of cases) {
		const d = def();
		change(d);
		refused('perrow.json', d, why);
	}
});

test('left out, said, for what this client doesn\'t know: a key in a row\'s value, in choicesFrom, in an input\'s, a comparison, a reply on a row\'s button', () => {
	const cases: [(d: any) => void, RegExp][] = [
		[d => (table(d).rowValues[0].colour = 'red'), /unknown key “colour”/],
		[d => (table(d).rowThings = []), /unknown key “rowThings”/],
		[d => (list(d).fields[0].choicesFrom.sorted = true), /unknown key “sorted”/],
		[d => (d.inputs.period.choicesFrom.typed = true), /unknown key “typed”/],
		[d => (list(d).checks[0].op = '~='), /unknown comparison “~=”/],
		[d => (list(d).checks[0].level = 'warning'), /unknown check level “warning”/],
		[d => (d.actions.reset.reply = 'show'), /a reply or a panel on a button of a page's rows/],
		[d => (d.sources.link.params.period = { input: 'period' }), /a row's source with an input/],
	];
	for (const [change, why] of cases) {
		const d = def();
		change(d);
		leftOut('perrow.json', d, why);
	}
	// on a card, a table's values per row aren't known: the card's left out, not the definition
	const d = def();
	d.contribute.push({ slot: 'status.card', id: 'links', title: 'Links', blocks: [table(d)] });
	const r = outcome('perrow.json', JSON.stringify(d));
	assert.ok('page' in r);
});

// --- the page

test('a table\'s values per row: asked after the page\'s own request, each call once, a row whose value can\'t be sent never asked', async () => {
	const p = page();
	const r = router(replies());
	const calls: unknown[] = [];
	r.onCall = c => c.method === 'get_link' && calls.push(c.params);
	const d = new PluginPageData(r.ubus, p, all(p), undefined, noTimers);
	d.start();
	await until(() => d.state.loaded && r.requests.length >= 2);
	assert.deepEqual(r.requests[0].sort(), ['file.list', 'perrow-sewr.get_links', 'perrow-sewr.get_periods']);
	// wan twice in the rows: asked once; the row with a control character: never
	assert.deepEqual(calls, [{ name: 'wan' }, { name: 'lan' }]);
	const t = p.blocks[1] as Extract<PluginPage['blocks'][number], { type: 'table' }>;
	const view = (name: string) => rowValuesView(d, t.rowValues, { values: { name } });
	assert.deepEqual(view('wan'), [{ label: 'State', main: 'Up' }, { label: 'Today', main: '↓ 2.00 KiB', sub: '↑ 1.00 KiB' }]);
	assert.equal(view('lan')[0].main, '–');
	assert.match(view('lan')[0].failed ?? '', /./);
	assert.deepEqual(view('bad\u001b[31m').map(v => v.main), ['–', '–']);
	assert.equal(view('eth9')[0].main, ROW_ASKING);
	// a poll or a reload of the table asks them again
	await d.load(['links']);
	assert.equal(calls.length, 4);
	d.stop();
});

test('a row\'s values asked again while an earlier ask is on its way: asked, and only the latest reply kept', async () => {
	const p = page();
	let state = 'old';
	const r = router(replies({ 'perrow-sewr.get_link': () => ({ result: [0, { state, rx: 1, tx: 1 }] }) }));
	// the first ask of the row's values answers only once the gate opens
	let open!: () => void;
	const gate = new Promise<void>(res => { open = res; });
	let held = false;
	const ubus = Object.create(r.ubus);
	ubus.batch = async (calls: any[]) => {
		const out = await r.ubus.batch(calls);
		if (!held && calls.some(c => c.method === 'get_link')) {
			held = true;
			await gate;
		}
		return out;
	};
	const d = new PluginPageData(ubus, p, all(p), undefined, noTimers);
	d.start();
	await until(() => held);
	const t = p.blocks[1] as Extract<PluginPage['blocks'][number], { type: 'table' }>;
	const view = () => rowValuesView(d, t.rowValues, { values: { name: 'wan' } })[0].main;
	// a reload asks again though the first is on its way, and its reply is kept
	state = 'new';
	await d.load(['links']);
	await until(() => view() !== ROW_ASKING);
	const now = view();
	// the first ask's reply, older, comes last: not kept
	open();
	await new Promise(res => setTimeout(res, 20));
	assert.equal(view(), now);
	assert.notEqual(now, ROW_ASKING);
	d.stop();
});

test('a row\'s button: its call with the row\'s value, asked first, said for that row only; the table and the row\'s values again', async () => {
	const p = page();
	const r = router(replies());
	const d = new PluginPageData(r.ubus, p, all(p), undefined, noTimers);
	d.start();
	await until(() => d.state.loaded);
	const t = p.blocks[1] as Extract<PluginPage['blocks'][number], { type: 'table' }>;
	const wan = { values: { name: 'wan' } }, lan = { values: { name: 'lan' } };
	const v = rowButtonsView(d, t.rowActions, wan);
	assert.deepEqual(v.buttons.map(b => [b.id, b.label, b.disabled, b.question?.ask]), [['reset', 'Reset', false, 'Reset this link\'s counts?']]);
	const before = r.calls.length;
	await d.runRow('reset', wan, t.rowValues);
	const after = r.calls.slice(before);
	// the table again (its rows' values with it), and the row's values
	assert.deepEqual(after.sort(), ['perrow-sewr.get_link', 'perrow-sewr.get_link', 'perrow-sewr.get_link', 'perrow-sewr.get_links', 'perrow-sewr.reset_link']);
	assert.deepEqual(r.bodies.flat().find((b: any) => b.params?.[2] === 'reset_link').params[3], { name: 'wan' });
	assert.deepEqual(rowButtonsView(d, t.rowActions, wan).said, { text: 'Reset.', ok: true });
	assert.equal(rowButtonsView(d, t.rowActions, lan).said, undefined);
	// a row whose value can't be sent has no button
	assert.deepEqual(rowButtonsView(d, t.rowActions, { values: { name: 'a\nb' } }).buttons, []);
	// a session that may not press it: none
	const ro = new PluginPageData(r.ubus, p, all(p, k => k.includes('reset_link')), undefined, noTimers);
	assert.deepEqual(rowButtonsView(ro, t.rowActions, wan).buttons, []);
	d.stop();
});

// --- a confirm that names the row

test('a row\'s confirm naming a field: checked; a fault on a button with no row, left out on a list\'s row or with a key this client doesn\'t know', () => {
	const d = def();
	d.actions.reset.confirm = { text: 'Reset this link\'s counts?', key: 'perrow.reset', field: 'name' };
	const a = page(d).actions.get('reset')!;
	assert.deepEqual([a.confirm, a.confirmField], ['Reset this link\'s counts?', 'name']);
	const noRow = (extra: object) => ({ label: 'All', call: { object: 'perrow-sewr', method: 'reset_all' }, confirm: { text: 'Reset every link?', key: 'perrow.all', field: 'name' }, ...extra });
	const faults: [(d: any) => void, RegExp][] = [
		// a button with no row, where it's used: an actions block, a download, a file's save
		[d => {
			d.actions.all = noRow({});
			d.contribute[0].blocks.push({ type: 'actions', actions: ['all'] });
		}, /confirm\.field: only a row's button names its row/],
		[d => {
			d.actions.all = noRow({ reply: 'file' });
			d.contribute[0].blocks.push({ type: 'download', title: 'Export', action: 'all' });
		}, /confirm\.field: only a row's button names its row/],
		[d => {
			d.actions.all = noRow({});
			d.sources.cfg = { object: 'perrow-sewr', method: 'read_cfg', parse: { as: 'file' } };
			d.contribute[0].blocks.push({ type: 'file', title: 'Config', read: 'cfg', write: 'all' });
		}, /confirm\.field: only a row's button names its row/],
		[d => {
			d.actions.all = noRow({ open: '' });
			delete d.actions.all.call;
			d.contribute[0].blocks.push({ type: 'actions', actions: ['all'] });
		}, /confirm\.field: only a row's button names its row/],
		[d => (d.actions.reset.confirm = { text: 'Reset?', key: 'perrow.reset', field: 'a b' }), /confirm\.field: not a valid name/],
		[d => (d.actions.reset.confirm = { key: 'perrow.reset', field: 'name' }), /confirm: “text” is missing/],
		[d => (d.actions.reset.confirm = { text: 'Reset?', field: 'name' }), /confirm: “key” is missing/],
		[d => (d.actions.reset.confirm = { text: { text: 'Reset?', key: 'perrow.reset' }, key: 'perrow.reset', field: 'name' }), /confirm\.text: not a string/],
		[d => (d.actions.reset.confirm = { text: '', key: 'perrow.reset', field: 'name' }), /confirm\.text/],
	];
	for (const [change, why] of faults) {
		const x = def();
		change(x);
		refused('perrow.json', x, why);
	}
	const left: [(d: any) => void, RegExp][] = [
		[d => (d.actions.kick.confirm = { text: 'Kick it?', key: 'perrow.kick', field: 'kind' }), /a confirm naming a field on a list's row/],
		[d => (d.actions.reset.confirm = { text: 'Reset?', key: 'perrow.reset', field: 'name', strong: true }), /unknown key “strong”/],
		// a form field's generate
		[d => {
			d.actions.gen = { label: 'Generate', reply: 'fill', call: { object: 'perrow-sewr', method: 'generate' }, confirm: { text: 'Replace it?', key: 'perrow.gen', field: 'name' } };
			d.contribute[0].form.sections[0].fields.push({ option: 'gen', label: 'Gen', type: 'text', generate: 'gen' });
		}, /a form's Generate with confirm/],
	];
	for (const [change, why] of left) {
		const x = def();
		change(x);
		leftOut('perrow.json', x, why);
	}
	// unused where it has no row: not a fault (no page of the definition uses it)
	const unused = def();
	unused.actions.all = noRow({});
	page(unused);
});

test('a confirm naming a field: minus its field it is the older { text, key }, which an older checker reads', () => {
	// an older checker knows { text, key } only: given the new form, field is an unknown key there, and key is there, so it leaves out the pages using it (not the definition)
	const d = def();
	d.actions.reset.confirm = { text: 'Reset this link\'s counts?', key: 'perrow.reset', field: 'name' };
	const { field: _, ...older } = d.actions.reset.confirm;
	d.actions.reset.confirm = older;
	const a = page(d).actions.get('reset')!;
	assert.deepEqual([a.confirm, a.confirmField], ['Reset this link\'s counts?', undefined]);
	// without a key it is refused here, as the older checker would refuse it whole (reading { text, key } without its key)
	d.actions.reset.confirm = { text: 'Reset?', field: 'name' };
	refused('perrow.json', d, /confirm: “key” is missing/);
});

test('a row\'s confirm naming a field: the confirming button says it, as the table\'s column draws it, else as text; the plain one for a value empty, missing or not one line; cut when long', async () => {
	const d = def();
	d.actions.reset.confirm = { text: 'Reset this link\'s counts?', key: 'perrow.reset', field: 'name' };
	const p = page(d);
	const r = router(replies());
	const data = new PluginPageData(r.ubus, p, all(p), undefined, noTimers);
	const t = p.blocks[1] as Extract<PluginPage['blocks'][number], { type: 'table' }>;
	const q = (values: Record<string, string>) => rowButtonsView(data, t.rowActions, { values }, t.columns).buttons[0]?.question;
	assert.deepEqual(q({ name: 'wan' }), { ask: 'Reset this link\'s counts?', detail: '', label: 'Reset wan' });
	// a field of a column with a format: as the column draws it
	p.actions.get('reset')!.confirmField = 'bytes';
	assert.equal(q({ name: 'wan', bytes: '2048' })?.label, 'Reset 2.00 KiB');
	// none of the table's columns: as text
	p.actions.get('reset')!.confirmField = 'note';
	assert.equal(q({ name: 'wan', note: 'uplink' })?.label, 'Reset uplink');
	// empty, spaces, missing, two lines or a control character: the plain question
	for (const note of ['', '  ', undefined, 'a\nb', 'a\u001b[31m'])
		assert.deepEqual(q({ name: 'wan', ...note === undefined ? {} : { note } }), { ask: 'Reset this link\'s counts?', detail: '', label: 'Reset' }, JSON.stringify(note));
	// long: cut
	const label = q({ name: 'wan', note: 'x'.repeat(100) })!.label;
	assert.equal(label, `Reset ${'x'.repeat(CONFIRM_VALUE_MAX - 1)}…`);
	// without the columns: as text
	p.actions.get('reset')!.confirmField = 'bytes';
	assert.equal(rowButtonsView(data, t.rowActions, { values: { name: 'wan', bytes: '2048' } }).buttons[0].question?.label, 'Reset 2048');
	// long, by what the user sees as a character: a letter with its accent, an emoji sequence (a code point's cut would split them)
	for (const unit of ['e\u0301', '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}'])
		assert.equal(confirmValue('n', { n: unit.repeat(100) }), `${unit.repeat(CONFIRM_VALUE_MAX - 1)}…`);
	assert.equal(confirmValue('n', { n: 'e\u0301'.repeat(CONFIRM_VALUE_MAX) }), 'e\u0301'.repeat(CONFIRM_VALUE_MAX));
	// an ago: the time drawn on the row, as its reply came
	const AT = new Date(2027, 0, 15, 12, 0, 0).getTime(); // local noon
	const seen = stampReply([{ seen: '5' }], AT)[0];
	assert.equal(confirmValue('seen', seen, [{ label: 'Seen', field: 'seen', format: 'ago' }]), new Date(AT - 5000).toLocaleTimeString());
	// a column's map, and a name looked up (its value the second line, not said)
	assert.equal(confirmValue('state', { state: 'up' }, [{ label: 'State', field: 'state', format: 'text', map: { up: 'Up' } }]), 'Up');
	const host = { label: 'Host', field: 'ip', format: 'text' as const, lookup: { source: 'leases', key: 'ip', value: 'name' } };
	assert.equal(confirmValue('ip', { ip: '192.168.1.10', [lookedField(host)]: 'laptop' }, [host]), 'laptop');
	assert.equal(confirmValue('ip', { ip: '192.168.1.10' }, [host]), '192.168.1.10');
	// a column's sub or empty text never stands for the value: a map to nothing, with a second line and an empty text, names no one
	const blank = { label: 'State', field: 'state', format: 'text' as const, map: { up: '' }, empty: 'none', sub: { field: 'mac', format: 'text' as const } };
	assert.equal(cellText(blank, { state: 'up', mac: 'aa:bb' }).main, 'aa:bb');
	assert.equal(confirmValue('state', { state: 'up', mac: 'aa:bb' }, [blank]), undefined);
});

test('values a session may not ask aren\'t shown, and never asked', async () => {
	const p = page();
	const r = router(replies());
	const d = new PluginPageData(r.ubus, p, all(p, k => k.includes('get_link"') || k.endsWith('get_link')), undefined, noTimers);
	d.start();
	await until(() => d.state.loaded);
	await new Promise(res => setTimeout(res, 20));
	assert.ok(!r.calls.includes('perrow-sewr.get_link'));
	assert.deepEqual(rowValuesView(d, (p.blocks[1] as any).rowValues, { values: { name: 'wan' } }), []);
	d.stop();
});

test('a list\'s saved rows: their values asked with their names, as saved; a new row none; its buttons', async () => {
	const p = page();
	const r = router(replies({
		'perrow-sewr.get_item': (q: any) => ({ result: [0, { seen: `${q.item}:${q.kind}` }] }),
		'perrow-sewr.kick_item': { result: [0, { code: 3 }] },
	}));
	const d = new PluginPageData(r.ubus, p, all(p), undefined, noTimers);
	d.start();
	await until(() => d.state.loaded);
	const u = uciRouter(Date.now, { perrow: [
		{ '.name': 'one', '.type': 'item', '.anonymous': false, kind: 'a' },
		{ '.name': 'two', '.type': 'item', '.anonymous': false },
	] });
	const form = new FormState(new Uci(u.ubus), pluginFormDef(p.form!, () => undefined, () => false));
	await form.load();
	assert.ok(listRowsOf(d, 0));
	const saved = savedRows(d, form, 0);
	assert.deepEqual(saved.rows.map(x => [x.name, x.values.kind]), [['one', 'a'], ['two', '']]);
	await d.formRows(0, saved.rows);
	const s = p.form!.sections[0] as any;
	assert.deepEqual(rowValuesView(d, s.rowValues, saved.rows[0]), [{ label: 'seen', main: 'one:a' }]);
	// two has no kind: its call can't be made
	assert.deepEqual(rowValuesView(d, s.rowValues, saved.rows[1]), [{ label: 'seen', main: '–' }]);
	assert.equal(rowCall(p.sources.get('item')!, saved.rows[1]), undefined);
	await d.runRow('kick', saved.rows[1], s.rowValues);
	assert.deepEqual(rowButtonsView(d, s.rowActions, saved.rows[1]).said, { text: 'Not running.', ok: false });
	d.stop();
});

test('a list\'s row button missing what it needs: why said once for the form (listRowNotes), not per row', async () => {
	const x = def();
	x.actions.kick = { ...x.actions.kick, needs: ['kinds'], unavailable: 'No kinds to kick yet.' };
	const p = page(x);
	const d = new PluginPageData(router(replies({ 'file.list': { result: [0, { entries: [] }] } })).ubus, p, all(p), undefined, noTimers);
	d.start();
	await until(() => d.state.loaded);
	const s = p.form!.sections[0] as any;
	const row = { values: { kind: 'a' }, name: 'one' };
	const v = rowButtonsView(d, s.rowActions, row);
	assert.deepEqual([v.buttons.map(b => [b.id, b.disabled]), v.unavailable], [[['kick', true]], []]);
	assert.deepEqual(listRowNotes(d), ['No kinds to kick yet.']);
	// the session may not press it: nothing said
	const ro = new PluginPageData(router(replies({ 'file.list': { result: [0, { entries: [] }] } })).ubus, p, all(p, k => k.includes('kick_item')), undefined, noTimers);
	ro.start();
	await until(() => ro.state.loaded);
	assert.deepEqual(listRowNotes(ro), []);
	d.stop();
	ro.stop();
});

test('an input\'s choices: its own, then what the source lists (plain lines only); a past choice made; gone, the first again', async () => {
	const p = page();
	const r = router(replies());
	const d = new PluginPageData(r.ubus, p, all(p), undefined, noTimers);
	d.start();
	await until(() => d.state.loaded);
	assert.deepEqual(d.choices('period'), [['', 'Now'], ['2026-10-01', 'October'], ['2026-09-01', '2026-09-01']]);
	d.setInput('period', '2026-10-01');
	await until(() => d.rows('links')?.length === 1);
	assert.equal(d.chosen('period'), '2026-10-01');
	// the source answers without it (or fails): back to the input's own
	d.state.data.periods = { rows: [] };
	assert.equal(d.chosen('period'), '');
	// at most PAGE_MAX.inputChoices from the source (extensions.md: 64)
	d.state.data.periods = { rows: Array.from({ length: 100 }, (_, i) => ({ period: `p${i}` })) };
	assert.equal(PAGE_MAX.inputChoices, 64);
	assert.equal(d.choices('period').length, 1 + 64);
	// a session that may not list them: only its own
	const ro = new PluginPageData(r.ubus, p, all(p, k => k.includes('get_periods')), undefined, noTimers);
	assert.deepEqual(ro.choices('period'), [['', 'Now']]);
	d.stop();
});

// --- the form layer

test('a select of choices from a source, typed: a text field while the source gives none, then its values cut of their suffix', () => {
	const p = page();
	const j = (p.form!.sections[0] as any).fields[0];
	let rows: any[] | undefined;
	const f = formFieldDef(j, () => rows, false);
	const shown = () => shownFields([f], { kind: 'mine' }, { kind: 'mine' }, { section: () => [] });
	assert.deepEqual([shown().fields[0].type, shown().fields[0].choices], ['text', undefined]);
	assert.equal(shown().check[0].type, 'text');
	rows = [{ name: 'a.json' }, { name: 'b.json' }, { name: '.json' }, { name: 'readme' }];
	assert.equal(shown().fields[0].type, 'select');
	assert.deepEqual(shown().fields[0].choices, [['', 'None'], ['a', 'a'], ['b', 'b'], ['mine', 'mine']]);
	rows = [];
	assert.equal(shown().fields[0].type, 'text');
});

test('checks across fields: in units, an empty option as what it stands for, when, as an error (blocking) or a hint', async () => {
	const p = page();
	const u = uciRouter(Date.now, { perrow: [{ '.name': 'one', '.type': 'item', '.anonymous': false, every: '10', unit: 'minutes', force: '72', force_unit: 'hours' }] });
	const form = new FormState(new Uci(u.ubus), pluginFormDef(p.form!, () => undefined, () => false));
	await form.load();
	const row = () => form.state.sections[0].rows[0];
	// as loaded: nothing said (only rows that change are checked)
	assert.deepEqual([row().errors, row().hints], [{}, {}]);
	const say = (o: string, v: string) => {
		form.change(0, o, v);
		form.blur(0, o);
		return { errors: { ...row().errors }, hints: { ...row().hints }, blocking: row().blocking };
	};
	assert.deepEqual(say('every', '240').errors, {});
	assert.deepEqual(say('unit', 'seconds').errors, { every: 'At least 5 minutes.' });
	assert.equal(row().blocking, true);
	assert.deepEqual(say('every', '300').errors, {});
	// force (72 hours) against every (300 s): fine; 4 minutes against 5: not
	assert.deepEqual(say('force_unit', 'minutes'), { errors: {}, hints: {}, blocking: false });
	assert.deepEqual(say('force', '4').errors, { force: 'At least the check interval.' });
	// 0: its when lets it be, and a hint says what it means
	assert.deepEqual(say('force', '0'), { errors: {}, hints: { force: '0: once.' }, blocking: false });
	// emptied: the value it stands for (72), in the unit chosen (minutes): 72 min ≥ 5 min
	assert.deepEqual(say('force', ''), { errors: {}, hints: {}, blocking: false });
	// what isn't a number: the field's own check says so, the comparison nothing
	assert.deepEqual(say('every', 'x').errors, { every: 'Not a whole number' });
	void checkForm;
});

test('a polled table with a row action: its rows keep their keys as their values change; one without per-row calls is keyed by its content', async () => {
	const p = page();
	let bytes = 1000;
	const r = router(replies({ 'perrow-sewr.get_links': () => ({ result: [0, { links: [{ name: 'wan', bytes }, { name: 'lan', bytes: 5 }, { name: 'wan', bytes }] }] }) }));
	const d = new PluginPageData(r.ubus, p, all(p), undefined, noTimers);
	d.start();
	await until(() => d.state.loaded);
	const t = p.blocks[1] as Extract<PluginPage['blocks'][number], { type: 'table' }>;
	const keys = () => rowKeys(d.rows('links')!, undefined, row => rowBound(d, t, row));
	const before = keys();
	assert.equal(new Set(before).size, 3);
	bytes = 2000;
	await d.load(['links']);
	assert.notDeepEqual(d.rows('links')!.map(x => x.bytes), ['1000', '5', '1000']);
	assert.deepEqual(keys(), before);
	// without per-row calls: the content, so a changed row is a new one
	const content = (rows: Record<string, string>[]) => rowKeys(rows);
	assert.notEqual(content([{ name: 'wan', bytes: '1' }])[0], content([{ name: 'wan', bytes: '2' }])[0]);
	d.stop();
});

test('a lookup source reloading asks no row value again that was answered; the table\'s own source does', async () => {
	const p = menuPage('perrow.json', (() => {
		const d = def();
		d.sources.names = { object: 'perrow-sewr', method: 'get_names', parse: { as: 'json', path: ['names'] } };
		table(d).columns[0].lookup = { source: 'names', key: 'id', value: 'title' };
		return d;
	})());
	const r = router(replies({ 'perrow-sewr.get_names': { result: [0, { names: [{ id: 'wan', title: 'WAN' }] }] } }));
	const calls: unknown[] = [];
	r.onCall = c => c.method === 'get_link' && calls.push(c.params);
	const d = new PluginPageData(r.ubus, p, all(p), undefined, noTimers);
	d.start();
	await until(() => d.state.loaded && calls.length >= 2);
	const n = calls.length;
	await d.load(['names']);
	assert.equal(calls.length, n);
	await d.load(['links']);
	assert.ok(calls.length > n);
	d.stop();
});
