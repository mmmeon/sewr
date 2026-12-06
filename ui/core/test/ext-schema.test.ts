// The definition schema (api/ext/format-2.json, made by tools/ext-schema.ts)
// against the checker (ext.ts's checkDefinition): every definition sewr's
// packages and the tests' fixtures have is valid, and on a set of samples
// (a valid definition, fixtures/ext-schema/demo.json, each changed in one
// place) the schema says valid exactly when the checker accepts the
// definition and leaves nothing out. The samples have every kind of
// refusal and of leaving out a schema can say; those it can't are listed
// on their own, the checker's answer being the one that counts.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { checkDefinition } from '../src/ext.ts';
import { CHECKER_ONLY, schemaText } from '../../tools/ext-schema.ts';
import { unknownKeywords, validate } from '../../tools/json-schema.ts';

const repo = new URL('../../../', import.meta.url).pathname;
const schemaFile = join(repo, 'api/ext/format-2.json');
const schema = JSON.parse(readFileSync(schemaFile, 'utf8'));
const fixtures = join(repo, 'ui/core/test/fixtures');

type Outcome = 'ok' | 'left' | 'refused';
const outcome = (file: string, json: unknown): Outcome => {
	const r = checkDefinition(file, json);
	return !r.ok ? 'refused' : r.def.contributions.some(c => c.left) ? 'left' : 'ok';
};
const valid = (json: unknown) => validate(schema, json).length === 0;

test('ext schema: the file is current and uses only the keywords the validator checks', () => {
	assert.ok(readFileSync(schemaFile, 'utf8') === schemaText(), 'api/ext/format-2.json is not current: run node ui/tools/ext-schema.ts');
	assert.deepEqual(unknownKeywords(schema), []);
	assert.equal(schema['x-checker-only'].length, CHECKER_ONLY.length);
});

// every definition a package installs, and every fixture that is one
const definitions = [
	...readdirSync(join(repo, 'packages')).flatMap(p => {
		const dir = join(repo, 'packages', p, 'root/usr/share/sewr/ext.d');
		try {
			return readdirSync(dir).filter(f => f.endsWith('.json')).map(f => join(dir, f));
		} catch {
			return [];
		}
	}),
	...readdirSync(fixtures).filter(f => f.endsWith('.json')).map(f => join(fixtures, f))
		.filter(f => JSON.parse(readFileSync(f, 'utf8'))?.sewr === 2),
	join(fixtures, 'ext-schema/demo.json'),
];

test('ext schema: every package\'s definition and every fixture definition is valid, and the checker shows all of it', () => {
	assert.ok(definitions.length >= 16, `only ${definitions.length} definitions found`);
	for (const f of definitions) {
		const json = JSON.parse(readFileSync(f, 'utf8'));
		assert.equal(outcome(basename(f), json), 'ok', f);
		const errors = validate(schema, json);
		assert.equal(errors.length, 0, `${f}: ${errors.slice(0, 3).join('; ')}`);
	}
});

const base = JSON.parse(readFileSync(join(fixtures, 'ext-schema/demo.json'), 'utf8'));
// the demo with one change
type Def = any;
const change = (f: (d: Def) => void) => {
	const d = structuredClone(base);
	f(d);
	return d;
};
const page = (d: Def) => d.contribute[0];
const named = (d: Def) => page(d).form.sections[0];
const card = (d: Def) => d.contribute[1];
const proto = (d: Def) => d.contribute[2];
const device = (d: Def) => d.contribute[3];
const part = (d: Def) => d.contribute[4];
const column = (d: Def) => d.contribute[5];
const long = (n: number) => 'x'.repeat(n);
const field = (x: object) => ({ option: 'extra', label: 'Extra', type: 'text', ...x });

// an upload block on the page, and a button in an actions block that takes its upload's id
const withUpload = (f: (d: Def) => void = () => {}) => change(d => {
	d.actions.restore = { label: 'Restore', call: { object: 'demo-sewr', method: 'restore', params: { id: { upload: true } } }, confirm: 'Restore it?' };
	page(d).blocks.push({ type: 'upload', title: 'A file', accept: ['.db', '.tar.gz'], note: 'From an export.' }, { type: 'actions', actions: ['restore'] });
	f(d);
});

// a chart (of the polled source stats) or a tile, added to the page, with its bits changed
const chartOf = (chart: object = {}, series: object = {}) => change(d => page(d).blocks.push({ type: 'chart', title: 'Rx', source: 'stats', x: 't', format: 'bps', series: [{ field: 'rx', label: 'In', ...series }], ...chart }));
const tileOf = (trend: object = {}, value: object = {}) => change(d => page(d).blocks.push({ type: 'tile', title: 'Rx', source: 'stats', value: { field: 'rx', format: 'bps', ...value }, trend: { x: 't', ...trend } }));

// a table (of the polled source stats) whose last column is a rate by rateBy, and a flow on it
const RATE_COLUMNS = [{ label: 'Name', field: 'name' }, { label: 'In', field: 'bps', format: 'bps', rate: { of: 'rx', scale: 8 } }];
const rateTable = (table: object = {}, rate: object = {}, column: object = {}) => change(d => page(d).blocks.push({
	type: 'table', source: 'stats', rateBy: ['name'], columns: [RATE_COLUMNS[0], { ...RATE_COLUMNS[1], ...column, rate: { ...RATE_COLUMNS[1].rate, ...rate } }], ...table,
}));
const rateFlow = (flow: object = {}) => change(d => page(d).blocks.push({
	type: 'flow', source: 'stats', value: 'bps', format: 'bps', rate: { of: 'rx', scale: 8 }, rateBy: ['src', 'dst'],
	views: [{ label: 'By host', columns: [{ field: 'src', label: 'From' }, { field: 'dst', label: 'To' }] }], ...flow,
}));
// a rate flow whose first column (src) is looked up as lookup says
const lookedFlow = (lookup: object) => rateFlow({ views: [{ label: 'By host', columns: [{ field: 'src', label: 'From', lookup }, { field: 'dst', label: 'To' }] }] });
const LOOKUP = { source: 'stats', key: 'ip', value: 'name' };
const without = (d: Def, ...keys: string[]) => {
	const b = page(d).blocks.at(-1);
	for (const k of keys) delete b[k];
	return d;
};

// a button on the page table's rows (its column day), asked first as confirm says
const rowButton = (confirm: unknown) => change(d => {
	d.actions.drop = { label: 'Drop', call: { object: 'demo-sewr', method: 'drop', params: { day: { row: 'day' } } }, confirm };
	page(d).blocks[2].rowActions = ['drop'];
});

// [what, the definition, what the checker does]: the schema says valid only for ok
const SAMPLES: [string, Def, Outcome][] = [
	['the demo', base, 'ok'],
	// the definition
	['another format', change(d => d.sewr = 1), 'refused'],
	['no id', change(d => delete d.id), 'refused'],
	['an id out of its character set', change(d => d.id = 'Demo'), 'refused'],
	['a top-level key the client doesn\'t know', change(d => d.extra = 1), 'refused'],
	['no contributions', change(d => d.contribute = []), 'refused'],
	['17 contributions', change(d => d.contribute = Array.from({ length: 17 }, (_, i) => ({ ...card(d), id: `c${i}` }))), 'refused'],
	['a contribution that isn\'t an object', change(d => d.contribute.push('menu')), 'refused'],
	// guards
	['9 guards', change(d => { for (let i = 0; i < 7; i++) d.guards[`g${i}`] = { ubus: 'x' }; }), 'refused'],
	['a guard name out of its set', change(d => d.guards.Bin = d.guards.bin), 'refused'],
	['a guard of two kinds', change(d => d.guards.bin.ubus = 'demo'), 'refused'],
	['an empty guard', change(d => d.guards.bin = {}), 'refused'],
	['a guard file outside the programs\' directories', change(d => d.guards.bin = { file: '/tmp/demo' }), 'refused'],
	['a guard file with ..', change(d => d.guards.bin = { file: '/usr/../bin/demo' }), 'refused'],
	['a guard file with a space', change(d => d.guards.bin = { file: '/usr/bin/de mo' }), 'refused'],
	['a guard value that isn\'t a string', change(d => d.guards.bin = { ubus: 5 }), 'refused'],
	['a module guard with a path', change(d => d.guards.mod = { module: 'net/demo' }), 'refused'],
	['a guard kind the client doesn\'t know', change(d => d.guards.bin = { gizmo: 'x' }), 'left'],
	['a feature the client doesn\'t know', change(d => d.guards.bin = { feature: 'hostapd:wep' }), 'left'],
	['a known feature', change(d => d.guards.bin = { feature: 'hostapd:sae' }), 'ok'],
	['when not a list', change(d => page(d).when = 'bin'), 'refused'],
	['section.fields without when', change(d => delete part(d).when), 'refused'],
	['devices.type with an empty when', change(d => device(d).when = []), 'refused'],
	// inputs
	['5 inputs', change(d => { for (let i = 0; i < 4; i++) d.inputs[`i${i}`] = d.inputs.period; }), 'refused'],
	['an input without choices', change(d => delete d.inputs.period.choices), 'refused'],
	['an input with 13 choices', change(d => d.inputs.period.choices = Array.from({ length: 13 }, (_, i) => [`c${i}`, `C${i}`])), 'refused'],
	['a choice whose value isn\'t a string', change(d => d.inputs.period.choices[0] = [1, 'One']), 'refused'],
	['a choice of one member', change(d => d.inputs.period.choices[0] = ['d']), 'refused'],
	['a choice of three members', change(d => d.inputs.period.choices[0] = ['d', 'Days', 'D']), 'refused'],
	['a choice value of two lines', change(d => d.inputs.period.choices[0] = ['d\ne', 'Days']), 'refused'],
	['an empty label', change(d => d.inputs.period.label = ''), 'refused'],
	['a label of spaces', change(d => d.inputs.period.label = '   '), 'refused'],
	['a label of 65 characters', change(d => d.inputs.period.label = long(65)), 'refused'],
	['a label of 64 characters', change(d => d.inputs.period.label = long(64)), 'ok'],
	['a label with a direction override', change(d => d.inputs.period.label = 'Per‮iod'), 'refused'],
	['a label with a control character', change(d => d.inputs.period.label = 'Per\u0007iod'), 'refused'],
	['a label of two lines', change(d => d.inputs.period.label = 'Per\niod'), 'refused'],
	['a label\'s key out of its set', change(d => d.inputs.period.label = { text: 'Period', key: 'Demo Period' }), 'refused'],
	['a label without its key', change(d => d.inputs.period.label = { text: 'Period' }), 'refused'],
	['an input key the client doesn\'t know', change(d => d.inputs.period.hint = 'x'), 'left'],
	['a text input', change(d => {
		d.inputs.q = { label: 'Query', type: 'text', validate: 'host', placeholder: 'e.g. example.net', maxLength: 253, default: 'example.net' };
		d.sources.look = { object: 'demo-sewr', method: 'lookup', params: { q: { input: 'q' } }, parse: { as: 'json' } };
		page(d).blocks.push({ type: 'input', input: 'q' }, { type: 'values', source: 'look', items: [{ label: 'A', field: 'a' }] });
	}), 'ok'],
	['a select input said to be one', change(d => d.inputs.period.type = 'select'), 'ok'],
	['a text input without a validator', change(d => d.inputs.q = { label: 'Query', type: 'text' }), 'refused'],
	['a text input with choices', change(d => d.inputs.q = { label: 'Query', type: 'text', validate: 'host', choices: [['a', 'A']] }), 'refused'],
	['a text input of 257 characters', change(d => d.inputs.q = { label: 'Query', type: 'text', validate: 'host', maxLength: 257 }), 'refused'],
	['a text input\'s default of two lines', change(d => d.inputs.q = { label: 'Query', type: 'text', validate: 'host', default: 'a\nb' }), 'refused'],
	['a select input with a validator', change(d => d.inputs.period.validate = 'host'), 'refused'],
	['a text input\'s validator the client doesn\'t know', change(d => {
		d.inputs.q = { label: 'Query', type: 'text', validate: 'dnsname' };
		page(d).blocks.push({ type: 'input', input: 'q' });
	}), 'left'],
	['an input type the client doesn\'t know', change(d => d.inputs.period.type = 'number'), 'left'],
	['choicesFrom with a suffix out of its set', change(d => d.inputs.period.choicesFrom = { source: 'stats', value: 'name', suffix: '/x' }), 'refused'],
	// sources
	['a source calling uci', change(d => d.sources.stats.object = 'uci'), 'refused'],
	['a source calling sewr\'s own', change(d => d.sources.stats.object = 'sewr-ext'), 'refused'],
	['a source without parse', change(d => delete d.sources.stats.parse), 'refused'],
	['a parse kind the client doesn\'t know', change(d => d.sources.stats.parse.as = 'xml'), 'left'],
	['json with columns', change(d => d.sources.stats.parse.columns = ['a']), 'refused'],
	['tsv with a path', change(d => d.sources.stats.parse = { as: 'tsv', path: ['a'] }), 'refused'],
	['tsv with columns', change(d => d.sources.stats.parse = { as: 'tsv', columns: ['a', 'b'] }), 'ok'],
	['a job with a from', change(d => d.sources.stats.parse = { as: 'job', from: 'x' }), 'refused'],
	['a path of 9', change(d => d.sources.stats.parse.path = Array(9).fill('a')), 'refused'],
	['a poll of 2 s', change(d => d.sources.stats.poll = 2), 'refused'],
	['a poll that isn\'t whole', change(d => d.sources.stats.poll = 3.5), 'refused'],
	['then of 9', change(d => d.sources.stats.then = Array(9).fill('hist')), 'refused'],
	['a source key the client doesn\'t know', change(d => d.sources.stats.cache = true), 'left'],
	['a command without readonlyExec', change(d => delete d.sources.hist.readonlyExec), 'refused'],
	['readonlyExec false', change(d => d.sources.hist.readonlyExec = false), 'refused'],
	['readonlyExec on a ubus call', change(d => d.sources.stats.readonlyExec = true), 'refused'],
	['a command that runs others', change(d => d.sources.hist.params.command = '/bin/sh'), 'refused'],
	['a relative command', change(d => d.sources.hist.params.command = 'vnstat'), 'refused'],
	['a command with an unknown key', change(d => d.sources.hist.params.env = 'x'), 'left'],
	['an argument with a control character', change(d => d.sources.hist.params.params[0] = '--js\u0001on'), 'refused'],
	['file read', change(d => d.sources.hist = { object: 'file', method: 'read', params: { path: '/etc/demo.conf' }, parse: { as: 'tsv' } }), 'ok'],
	['file read of a relative path', change(d => d.sources.hist = { object: 'file', method: 'read', params: { path: 'demo.conf' }, parse: { as: 'tsv' } }), 'refused'],
	['file write from a source', change(d => d.sources.hist = { object: 'file', method: 'write', params: { path: '/etc/demo' }, parse: { as: 'tsv' } }), 'refused'],
	['a placeholder as the whole params', change(d => d.sources.stats.params = { input: 'period' }), 'refused'],
	['params that aren\'t an object', change(d => d.sources.stats.params = ['a']), 'refused'],
	['ubus_rpc_session in params', change(d => d.sources.stats.params = { ubus_rpc_session: 'x' }), 'refused'],
	['a params key Object has', change(d => d.sources.stats.params = JSON.parse('{"constructor":"x"}')), 'refused'],
	['a params key out of its set', change(d => d.sources.stats.params = { 'a-b': 1 }), 'refused'],
	['params 5 deep', change(d => d.sources.stats.params = { a: { b: { c: { d: { e: 1 } } } } }), 'refused'],
	['params 4 deep', change(d => d.sources.stats.params = { a: { b: { c: { d: 1 } } } }), 'ok'],
	['a params string of 513', change(d => d.sources.stats.params = { a: long(513) }), 'refused'],
	['a params list of 17', change(d => d.sources.stats.params = { a: Array(17).fill(1) }), 'refused'],
	['null in params', change(d => d.sources.stats.params = { a: null }), 'refused'],
	['a panel field in a source', change(d => d.sources.stats.params = { a: { field: 'x' } }), 'refused'],
	['the router\'s address in a source', change(d => d.sources.stats.params = { a: { host: true } }), 'left'],
	['host other than true', change(d => d.actions.reset.call.params = { a: { host: 1 } }), 'refused'],
	['the router\'s address as the whole of the params', change(d => d.actions.reset.call.params = { host: true }), 'refused'],
	['an input with another key', change(d => d.sources.hist.params.params[1] = { input: 'period', x: 1 }), 'left'],
	['a row value not a name', change(d => d.actions.wake.call.params.mac = { row: 'a b' }), 'refused'],
	['a nested object that has a row and more', change(d => d.actions.reset.call.params.opts = { row: 'x', more: 1 }), 'ok'],
	['a param sent as an int', change(d => d.actions.wake.call.types = { mac: 'int' }), 'ok'],
	['a param type the client doesn\'t know', change(d => d.actions.wake.call.types = { mac: 'double' }), 'left'],
	['a param type that isn\'t a string', change(d => d.actions.wake.call.types = { mac: 1 }), 'refused'],
	['types that aren\'t an object', change(d => d.actions.wake.call.types = ['mac']), 'refused'],
	['types naming a param out of its set', change(d => d.actions.wake.call.types = { 'a-b': 'int' }), 'refused'],
	['a file source with a poll', change(d => d.sources.stats.parse = { as: 'file' }), 'refused'],
	// buttons
	['9 buttons', change(d => { for (let i = 0; i < 7; i++) d.actions[`a${i}`] = d.actions.reset; }), 'refused'],
	['a button without a label', change(d => delete d.actions.reset.label), 'refused'],
	['a call and a page to open', change(d => d.actions.reset.open = ''), 'refused'],
	['a button with neither', change(d => delete d.actions.reset.call), 'left'],
	['a page to open with a reply', change(d => d.actions.reset = { label: 'Open', open: '', reply: 'show' }), 'refused'],
	['a page to open out of its set', change(d => d.actions.reset = { label: 'Open', open: 'Other' }), 'refused'],
	['a button calling session', change(d => d.actions.reset.call.object = 'session'), 'refused'],
	['a button calling file read', change(d => d.actions.reset.call = { object: 'file', method: 'read', params: { path: '/etc/x' } }), 'refused'],
	['a button running a command', change(d => d.actions.reset.call = { object: 'file', method: 'exec', params: { command: '/usr/bin/demo', params: ['go'] } }), 'ok'],
	['an input in a button\'s call', change(d => d.actions.reset.call.params = { p: { input: 'period' } }), 'refused'],
	['a reply kind the client doesn\'t know', change(d => d.actions.reset.reply = 'mail'), 'left'],
	['secret without a shown reply', change(d => d.actions.reset.secret = true), 'refused'],
	['secret with a shown reply', change(d => Object.assign(d.actions.reset, { secret: true, reply: 'show' })), 'ok'],
	['5 panel fields', change(d => d.actions.reset.fields = Array.from({ length: 5 }, (_, i) => ({ name: `f${i}`, label: 'F', type: 'text' }))), 'refused'],
	['a panel field type the client doesn\'t know', change(d => d.actions.reset.fields = [{ name: 'f', label: 'F', type: 'color' }]), 'left'],
	['a validator on a panel textarea', change(d => d.actions.reset.fields = [{ name: 'f', label: 'F', type: 'textarea', validate: 'host' }]), 'refused'],
	['a panel file on a text field', change(d => d.actions.reset.fields = [{ name: 'f', label: 'F', type: 'text', file: true }]), 'refused'],
	['a panel binary without file', change(d => d.actions.reset.fields = [{ name: 'f', label: 'F', type: 'textarea', binary: true }]), 'refused'],
	['a list default on a text panel field', change(d => d.actions.reset.fields = [{ name: 'f', label: 'F', type: 'text', default: ['a'] }]), 'refused'],
	['a panel default placeholder the client doesn\'t know', change(d => d.actions.reset.fields = [{ name: 'f', label: 'F', type: 'text', default: { clock: true } }]), 'left'],
	['an exit status out of its range', change(d => d.actions.reset.exit = { 0: 'Fine' }), 'refused'],
	['an exit status', change(d => d.actions.reset.exit = { 2: 'Nothing to reset' }), 'ok'],
	['busyWhile since without maxSeconds', change(d => d.actions.reset.busyWhile = { source: 'stats', since: 'started' }), 'refused'],
	['busyWhile maxSeconds under 60', change(d => d.actions.reset.busyWhile = { source: 'stats', since: 'started', maxSeconds: 30 }), 'refused'],
	['a button key the client doesn\'t know', change(d => d.actions.reset.colour = 'red'), 'left'],
	// a page
	['a title of 49', change(d => page(d).title = long(49)), 'refused'],
	['a page without blocks', change(d => delete page(d).blocks), 'refused'],
	['25 blocks', change(d => page(d).blocks = Array(25).fill({ type: 'text', text: 'x' })), 'refused'],
	['a group the client doesn\'t know', change(d => page(d).group = 'Games'), 'left'],
	['an order of 100', change(d => page(d).order = 100), 'refused'],
	['a sub out of its set', change(d => page(d).sub = 'Main'), 'refused'],
	['a page key the client doesn\'t know', change(d => page(d).icon = 'x'), 'left'],
	['a block the client doesn\'t know', change(d => page(d).blocks.push({ type: 'gauge', source: 'stats' })), 'left'],
	['a block that isn\'t an object', change(d => page(d).blocks.push('text')), 'refused'],
	['a block key the client doesn\'t know', change(d => page(d).blocks[1].style = 'big'), 'left'],
	['values without items', change(d => delete page(d).blocks[1].items), 'refused'],
	['values of 17 items', change(d => page(d).blocks[1].items = Array(17).fill({ label: 'A', field: 'a' })), 'refused'],
	['a row the client doesn\'t know', change(d => page(d).blocks[1].row = 'middle'), 'left'],
	['a format the client doesn\'t know', change(d => page(d).blocks[1].items[0].format = 'hex'), 'left'],
	// ago: a row's value against its reply's time; nowhere a value isn't drawn with its row
	['an ago value', change(d => page(d).blocks[1].items[0].format = 'ago'), 'ok'],
	['an ago second line', change(d => page(d).blocks[1].items[0].sub = { field: 'seen', format: 'ago' }), 'ok'],
	['an ago column', change(d => page(d).blocks[2].columns[0].format = 'ago'), 'ok'],
	['an ago on a card', change(d => card(d).blocks[0].items[0].format = 'ago'), 'ok'],
	['an ago column on a built-in list', change(d => column(d).format = 'ago'), 'ok'],
	['an ago tile', change(d => page(d).blocks.push({ type: 'tile', title: 'Seen', source: 'stats', value: { field: 'seen', format: 'ago' } })), 'ok'],
	['an ago tile with a trend', change(d => page(d).blocks.push({ type: 'tile', title: 'Seen', source: 'stats', value: { field: 'seen', format: 'ago' }, trend: { x: 't' } })), 'refused'],
	['an ago chart', chartOf({ format: 'ago' }), 'refused'],
	['an ago flow', change(d => page(d).blocks.push({ type: 'flow', source: 'stats', value: 'rx', format: 'ago', views: [{ label: 'By host', columns: [{ field: 'host', label: 'Host' }, { field: 'port', label: 'Port' }] }] })), 'refused'],
	['an ago in a protocol\'s status', change(d => {
		d.sources.peers = { object: 'demo-sewr', method: 'status', parse: { as: 'json' } };
		proto(d).status = { source: 'peers', rows: 'peers', match: 'name', blocks: [{ type: 'values', items: [{ label: 'Seen', field: 'seen', format: 'ago' }] }] };
	}), 'refused'],
	['an ago second line in a protocol\'s status', change(d => {
		d.sources.peers = { object: 'demo-sewr', method: 'status', parse: { as: 'json' } };
		proto(d).status = { source: 'peers', rows: 'peers', match: 'name', blocks: [{ type: 'table', rows: 'list', columns: [{ label: 'A', field: 'a', sub: { field: 'seen', format: 'ago' } }] }] };
	}), 'refused'],
	// log formats: time-ms wherever time is; priority and message anywhere a format is
	['a time-ms column', change(d => page(d).blocks[2].columns[0].format = 'time-ms'), 'ok'],
	['a time-ms chart', chartOf({ format: 'time-ms' }), 'ok'],
	['a time-ms tile with a trend', tileOf({}, { format: 'time-ms' }), 'ok'],
	['a time-ms in a protocol\'s status', change(d => {
		d.sources.peers = { object: 'demo-sewr', method: 'status', parse: { as: 'json' } };
		proto(d).status = { source: 'peers', rows: 'peers', match: 'name', blocks: [{ type: 'values', items: [{ label: 'Seen', field: 'seen', format: 'time-ms' }] }] };
	}), 'ok'],
	['time-ms bars', change(d => page(d).blocks.push({ type: 'bars', source: 'stats', category: 'host', series: [{ field: 'rx', label: 'Rx' }], format: 'time-ms' })), 'refused'],
	['a priority column with a least and a state by severity', change(d => Object.assign(page(d).blocks[2], {
		columns: [{ label: 'Level', field: 'priority', format: 'priority' }, { label: 'Message', field: 'msg', format: 'message' }],
		least: { field: 'priority', label: 'Severity', values: [['debug', 'All'], ['warn', 'Warnings'], ['err', 'Errors']] },
		state: { field: 'priority', problem: ['err', 'crit', 'alert', 'emerg'], warning: ['warn'] },
	})), 'ok'],
	['a priority second line', change(d => page(d).blocks[2].columns[0].sub = { field: 'priority', format: 'priority' }), 'ok'],
	['a message value', change(d => page(d).blocks[1].items[0].format = 'message'), 'ok'],
	['a message on a card', change(d => card(d).blocks[0].items[0].format = 'message'), 'ok'],
	['a message column on a built-in list', change(d => column(d).format = 'message'), 'ok'],
	['a map key Object has', change(d => page(d).blocks[1].items[0].map = JSON.parse('{"__proto__":"x"}')), 'refused'],
	['a map of 33', change(d => page(d).blocks[1].items[0].map = Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`k${i}`, 'V']))), 'refused'],
	['where of 5 fields', change(d => page(d).blocks[1].where = { a: 'x', b: 'x', c: 'x', d: 'x', e: 'x' }), 'refused'],
	['where with an empty list', change(d => page(d).blocks[1].where = { a: [] }), 'refused'],
	['a sub value with a label', change(d => page(d).blocks[1].items[0].sub = { field: 'tx', label: 'Tx' }), 'left'],
	['a table limit of 501', change(d => page(d).blocks[2].limit = 501), 'refused'],
	['a table\'s filter, sort and least', change(d => Object.assign(page(d).blocks[2], { filter: { placeholder: 'Day' }, sort: { field: 'day', descending: true }, least: { field: 'k', label: 'Kind', values: [['a', 'A'], ['b', 'B']], default: 'b' } })), 'ok'],
	['a table\'s filter and sort off', change(d => Object.assign(page(d).blocks[2], { filter: false, sort: false })), 'ok'],
	['a table\'s filter as a string', change(d => page(d).blocks[2].filter = 'yes'), 'refused'],
	['a table\'s filter over its fields', change(d => page(d).blocks[2].filter = { placeholder: 'Day', fields: ['day'] }), 'ok'],
	['a table\'s filter over a second line\'s field', change(d => Object.assign(page(d).blocks[2], { columns: [{ label: 'Day', field: 'day', sub: { field: 'n' } }], filter: { fields: ['n'] } })), 'ok'],
	['a table\'s filter over no fields', change(d => page(d).blocks[2].filter = { fields: [] }), 'refused'],
	['a table\'s filter fields not a list', change(d => page(d).blocks[2].filter = { fields: 'day' }), 'refused'],
	['a table\'s filter key the client doesn\'t know', change(d => page(d).blocks[2].filter = { fields: ['day'], regex: true }), 'left'],
	['a table\'s sort descending without a field', change(d => page(d).blocks[2].sort = { descending: true }), 'refused'],
	['a table\'s sort key the client doesn\'t know', change(d => page(d).blocks[2].sort = { field: 'day', nulls: 'last' }), 'left'],
	['a table\'s least of one value', change(d => page(d).blocks[2].least = { field: 'k', label: 'Kind', values: [['a', 'A']] }), 'refused'],
	['a table\'s least of 17 values', change(d => page(d).blocks[2].least = { field: 'k', label: 'Kind', values: Array.from({ length: 17 }, (_, i) => [`v${i}`, 'V']) }), 'refused'],
	['a table\'s least without a label', change(d => page(d).blocks[2].least = { field: 'k', values: [['a', 'A'], ['b', 'B']] }), 'refused'],
	['a table\'s totals per group', change(d => page(d).blocks[2].groupBy = { field: 'day', label: 'Per day', count: 'Rows', grouped: true }), 'ok'],
	['a table\'s totals per group without a label', change(d => page(d).blocks[2].groupBy = { field: 'day', count: 'Rows' }), 'refused'],
	['a table\'s totals per group grouped as a string', change(d => page(d).blocks[2].groupBy = { field: 'day', label: 'Per day', count: 'Rows', grouped: 'yes' }), 'refused'],
	['a table grouped with neither sum nor count', change(d => page(d).blocks[2].groupBy = { field: 'day', label: 'Per day' }), 'refused'],
	['a table\'s totals per group with an empty sum', change(d => page(d).blocks[2].groupBy = { field: 'day', label: 'Per day', sum: [] }), 'refused'],
	['a table\'s totals per group key the client doesn\'t know', change(d => page(d).blocks[2].groupBy = { field: 'day', label: 'Per day', count: 'Rows', top: 5 }), 'left'],
	['a table\'s row state', change(d => page(d).blocks[2].state = { field: 'k', problem: ['err', 'crit'], warning: ['warn'], ok: ['info'] }), 'ok'],
	['a table\'s row state without a field', change(d => page(d).blocks[2].state = { problem: ['err'] }), 'refused'],
	['a table\'s row state of a value, not a list', change(d => page(d).blocks[2].state = { field: 'k', problem: 'err' }), 'refused'],
	['a table\'s row state with a map (a tile\'s only)', change(d => page(d).blocks[2].state = { field: 'k', problem: ['err'], map: { err: 'Error' } }), 'left'],
	['a card\'s table with a row state', change(d => card(d).blocks.push({ type: 'table', source: 'stats', columns: [{ label: 'A', field: 'a' }], state: { field: 'a', warning: ['1'] } })), 'ok'],
	// a slot is sewr's public API: only sewr's own definitions' tables carry one (step 8 item 8)
	['a table naming a list\'s slot (sewr\'s own only)', change(d => page(d).blocks[2].slot = { name: 'connections.column', keys: { source: 'day', destination: 'day' } }), 'refused'],
	['a table\'s column looked up', change(d => page(d).blocks[2].columns[0].lookup = { source: 'stats', key: 'ip', value: 'name' }), 'ok'],
	['a values item looked up', change(d => Object.assign(page(d).blocks[1].items[0], { format: 'text', lookup: { source: 'stats', key: 'ip', value: 'name' } })), 'ok'],
	['a card\'s table column looked up', change(d => card(d).blocks.push({ type: 'table', source: 'stats', columns: [{ label: 'A', field: 'a', lookup: { source: 'stats', key: 'ip', value: 'name' } }] })), 'ok'],
	['a value looked up of a number format', change(d => page(d).blocks[1].items[0].lookup = { source: 'stats', key: 'ip', value: 'name' }), 'refused'],
	['a value looked up with a map', change(d => Object.assign(page(d).blocks[2].columns[0], { map: { a: 'A' }, lookup: { source: 'stats', key: 'ip', value: 'name' } })), 'refused'],
	['a lookup without a key', change(d => page(d).blocks[2].columns[0].lookup = { source: 'stats', value: 'name' }), 'refused'],
	['a lookup key the client doesn\'t know', change(d => page(d).blocks[2].columns[0].lookup = { source: 'stats', key: 'ip', value: 'name', fold: true }), 'left'],
	['a flow\'s column looked up', lookedFlow(LOOKUP), 'ok'],
	['a flow\'s column looked up by MAC', lookedFlow({ ...LOOKUP, type: 'mac' }), 'ok'],
	['a flow\'s column lookup without a value', lookedFlow({ source: 'stats', key: 'ip' }), 'refused'],
	['a flow\'s column lookup of a type there isn\'t', lookedFlow({ ...LOOKUP, type: 'ip' }), 'left'],
	['a flow\'s column lookup key the client doesn\'t know', lookedFlow({ ...LOOKUP, fold: true }), 'left'],
	['a second line looked up', change(d => page(d).blocks[2].columns[0].sub = { field: 'x', lookup: { source: 'stats', key: 'ip', value: 'name' } }), 'left'],
	['a chart span under a minute', change(d => page(d).blocks.push({ type: 'chart', source: 'stats', x: 't', series: [{ field: 'rx', label: 'Rx' }], span: 59 })), 'refused'],
	['a chart', change(d => page(d).blocks.push({ type: 'chart', source: 'stats', x: 't', series: [{ field: 'rx', label: 'Rx' }], span: 3600, format: 'bps' })), 'ok'],
	['a tile', change(d => page(d).blocks.push({ type: 'tile', title: 'Rx', source: 'stats', value: { field: 'rx', format: 'bytes' }, measure: 'total', state: { field: 's', ok: ['ok'] }, trend: { source: 'hist', x: 't', span: 3600 } })), 'ok'],
	['a tile on a card', change(d => card(d).blocks.push({ type: 'tile', title: 'Rx', source: 'stats', value: { field: 'rx' }, trend: { x: 't', span: 3600 } })), 'ok'],
	['a tile without a title', change(d => page(d).blocks.push({ type: 'tile', source: 'stats', value: { field: 'rx' } })), 'refused'],
	['a tile with a shape', change(d => page(d).blocks.push({ type: 'tile', title: 'Rx', source: 'stats', value: { field: 'rx' }, shape: 'pair' })), 'left'],
	['a tile of totals as a line', change(d => page(d).blocks.push({ type: 'tile', title: 'Rx', source: 'stats', value: { field: 'rx' }, measure: 'total', forms: ['line'] })), 'left'],
	['7 series', change(d => page(d).blocks.push({ type: 'chart', source: 'stats', x: 't', series: Array(7).fill({ field: 'rx', label: 'Rx' }) })), 'refused'],
	['bars', change(d => page(d).blocks.push({ type: 'bars', source: 'stats', category: 'k', series: [{ field: 'rx', label: 'Rx' }], format: 'percent', shape: 'parts', order: 'source', top: 24 })), 'ok'],
	['bars of a format that is no length', change(d => page(d).blocks.push({ type: 'bars', source: 'stats', category: 'k', series: [{ field: 'rx', label: 'Rx' }], format: 'time' })), 'refused'],
	['bars with more than 24 kept', change(d => page(d).blocks.push({ type: 'bars', source: 'stats', category: 'k', series: [{ field: 'rx', label: 'Rx' }], top: 25 })), 'refused'],
	['bars in a shape the client doesn\'t know', change(d => page(d).blocks.push({ type: 'bars', source: 'stats', category: 'k', series: [{ field: 'rx', label: 'Rx' }], shape: 'pair' })), 'left'],
	...([
		['a chart of totals as bars', { measure: 'total', shape: 'pair', forms: ['bars'] }, 'ok'],
		['a chart of totals as a line', { measure: 'total', forms: ['line'] }, 'left'],
		['a chart of totals in parts as an area', { measure: 'total', shape: 'parts', forms: ['area', 'bars'] }, 'ok'],
		['a chart of totals in a pair as an area', { measure: 'total', shape: 'pair', forms: ['area'] }, 'left'],
		['a chart of levels, no measure said, as dots', { forms: ['dots'] }, 'left'],
		['a chart of events as dots', { measure: 'event', forms: ['dots'] }, 'ok'],
		['a chart of events as bars', { measure: 'event', forms: ['bars'] }, 'left'],
		['a chart form the client doesn\'t know', { forms: ['heatmap'] }, 'left'],
		['a chart measure the client doesn\'t know', { measure: 'rate' }, 'left'],
		['a chart with no forms', { forms: [] }, 'refused'],
		['a pair of one series', { shape: 'pair' }, 'refused'],
	] as const).map(([what, kind, out]): [string, Def, Outcome] => [what, change(d => page(d).blocks.push({
		type: 'chart', source: 'stats', x: 't', series: [{ field: 'rx', label: 'Rx' }, ...'shape' in kind && kind.shape === 'pair' && what !== 'a pair of one series' ? [{ field: 'tx', label: 'Tx' }] : []], ...kind,
	})), out]),
	['a download with a source and an action', change(d => page(d).blocks.push({ type: 'download', source: 'stats', action: 'reset' })), 'refused'],
	['a download name beginning with a space', change(d => {
		d.sources.cfg = { object: 'demo-sewr', method: 'read_file', parse: { as: 'file' } };
		page(d).blocks.push({ type: 'download', source: 'cfg', name: ' demo.txt' });
	}), 'refused'],
	['a download', change(d => {
		d.sources.cfg = { object: 'demo-sewr', method: 'read_file', parse: { as: 'file' } };
		page(d).blocks.push({ type: 'download', source: 'cfg', name: 'demo.txt' });
	}), 'ok'],
	['tabs', change(d => page(d).blocks = [{ type: 'tabs', tabs: [{ label: 'One', blocks: [{ type: 'text', text: 'Hello' }] }] }, { type: 'form' }]), 'ok'],
	['a form in a tab', change(d => page(d).blocks = [{ type: 'tabs', tabs: [{ label: 'One', blocks: [{ type: 'text', text: 'Hello' }] }, { label: 'Two', blocks: [{ type: 'form' }] }] }]), 'ok'],
	['tabs in a tab', change(d => page(d).blocks.push({ type: 'tabs', tabs: [{ label: 'One', blocks: [{ type: 'tabs', tabs: [{ label: 'In', blocks: [{ type: 'text', text: 'x' }] }] }] }] })), 'left'],
	['9 tabs', change(d => page(d).blocks.push({ type: 'tabs', tabs: Array(9).fill({ label: 'T', blocks: [{ type: 'text', text: 'x' }] }) })), 'refused'],
	['a text block of 1001', change(d => page(d).blocks.push({ type: 'text', text: long(1001) })), 'refused'],
	['a text block of two lines', change(d => page(d).blocks.push({ type: 'text', text: 'One\nTwo' })), 'ok'],
	// a page's form
	['a field type the client doesn\'t know', change(d => named(d).fields.push(field({ type: 'colour' }))), 'left'],
	['a select without choices', change(d => named(d).fields.push(field({ type: 'select' }))), 'refused'],
	['min on a text field', change(d => named(d).fields.push(field({ min: 1 }))), 'refused'],
	['a validator on a flag', change(d => named(d).fields.push(field({ type: 'flag', validate: 'host' }))), 'refused'],
	['a validator the client doesn\'t know', change(d => named(d).fields.push(field({ validate: 'zip' }))), 'left'],
	['secret on a number', change(d => named(d).fields.push(field({ type: 'number', secret: true }))), 'refused'],
	['file on a text field', change(d => named(d).fields.push(field({ file: true }))), 'refused'],
	['binary without file', change(d => named(d).fields.push(field({ type: 'textarea', binary: true }))), 'refused'],
	['choices on a text field', change(d => named(d).fields.push(field({ choices: [['a', 'A']] }))), 'refused'],
	['201 choices', change(d => named(d).fields.push(field({ type: 'select', choices: Array.from({ length: 201 }, (_, i) => [`${i}`, 'C']) }))), 'refused'],
	['typed choices on a list', change(d => named(d).fields.push(field({ type: 'list', choicesFrom: { source: 'stats', value: 'name', typed: true } }))), 'refused'],
	['a default of two lines', change(d => named(d).fields.push(field({ default: 'a\nb' }))), 'refused'],
	['empty depends', change(d => named(d).fields.push(field({ depends: [] }))), 'refused'],
	['a depends of nothing', change(d => named(d).fields.push(field({ depends: {} }))), 'refused'],
	['depends with not', change(d => named(d).fields.push(field({ depends: [{ mode: { not: ['b'] } }, { enabled: '1' }] }))), 'ok'],
	['unique on a named section\'s field', change(d => named(d).fields.push(field({ unique: true }))), 'left'],
	['an option out of its set', change(d => named(d).fields.push(field({ option: 'an option' }))), 'refused'],
	['a field without a label', change(d => named(d).fields.push({ option: 'x', type: 'text' })), 'refused'],
	['a field key the client doesn\'t know', change(d => named(d).fields.push(field({ width: 3 }))), 'left'],
	['a section and a type', change(d => named(d).type = 'demo'), 'refused'],
	['neither a section nor a type', change(d => delete named(d).section), 'refused'],
	['a list\'s keys on a named section', change(d => named(d).remove = true), 'refused'],
	['9 sections', change(d => page(d).form.sections = Array.from({ length: 9 }, (_, i) => ({ ...named(d), section: `s${i}` }))), 'refused'],
	['a section of 33 fields', change(d => named(d).fields = Array.from({ length: 33 }, (_, i) => field({ option: `f${i}` }))), 'refused'],
	['a config out of its set', change(d => page(d).form.config = 'Demo'), 'refused'],
	['a section name out of its set', change(d => named(d).section = '@host[x]'), 'refused'],
	['a section by type and index', change(d => named(d).section = '@demo[0]'), 'ok'],
	['a list without a type key it knows', change(d => page(d).form.sections[1].stack = true), 'left'],
	['options in a list\'s rowTitle', change(d => page(d).form.sections[1].rowTitle = { options: ['name'] }), 'left'],
	['a check', change(d => named(d).checks = [{ at: 'limit', left: { option: 'limit' }, op: '<=', right: { value: 50 }, message: 'At most 50' }]), 'ok'],
	['a comparison the client doesn\'t know', change(d => named(d).checks = [{ at: 'limit', left: { option: 'limit' }, op: '=~', right: { value: 50 }, message: 'x' }]), 'left'],
	['a check of two values', change(d => named(d).checks = [{ at: 'limit', left: { value: 1 }, op: '<=', right: { value: 50 }, message: 'x' }]), 'refused'],
	['an operand of an option and a value', change(d => named(d).checks = [{ at: 'limit', left: { option: 'limit', value: 1 }, op: '<=', right: { value: 50 }, message: 'x' }]), 'refused'],
	['a value operand with empty', change(d => named(d).checks = [{ at: 'limit', left: { option: 'limit' }, op: '<=', right: { value: 50, empty: 0 }, message: 'x' }]), 'refused'],
	['a unit of 0', change(d => named(d).checks = [{ at: 'limit', left: { option: 'limit' }, op: '<=', right: { value: 50, unit: 'k' }, units: { k: 0 }, message: 'x' }]), 'refused'],
	['a check level the client doesn\'t know', change(d => named(d).checks = [{ at: 'limit', left: { option: 'limit' }, op: '<=', right: { value: 50 }, level: 'fatal', message: 'x' }]), 'left'],
	// limits at the limit and past it (the checker's MAX tables, which the schema takes)
	['an input with 12 choices', change(d => d.inputs.period.choices = Array.from({ length: 12 }, (_, i) => [`c${i}`, `C${i}`])), 'ok'],
	['a summary of 4', change(d => page(d).form.sections[1].summary = Array(4).fill('name')), 'ok'],
	['a summary of 5', change(d => page(d).form.sections[1].summary = Array(5).fill('name')), 'refused'],
	['a summary label of 25', change(d => page(d).form.sections[1].summary = [{ option: 'name', label: long(25) }]), 'refused'],
	['refresh of 8', change(d => d.actions.reset.refresh = Array(8).fill('stats')), 'ok'],
	['refresh of 9', change(d => d.actions.reset.refresh = Array(9).fill('stats')), 'refused'],
	['8 checks', change(d => named(d).checks = Array(8).fill({ at: 'limit', left: { option: 'limit' }, op: '<=', right: { value: 50 }, message: 'x' })), 'ok'],
	['9 checks', change(d => named(d).checks = Array(9).fill({ at: 'limit', left: { option: 'limit' }, op: '<=', right: { value: 50 }, message: 'x' })), 'refused'],
	...[16, 17].map((n): [string, Def, Outcome] => [`a check of ${n} units`, change(d => named(d).checks = [{
		at: 'limit', left: { option: 'limit' }, op: '<=', right: { value: 50, unit: 'u0' }, message: 'x',
		units: Object.fromEntries(Array.from({ length: n }, (_, i) => [`u${i}`, i + 1])),
	}]), n === 16 ? 'ok' : 'refused']),
	...[4, 5].map((n): [string, Def, Outcome] => [`${n} buttons per row`, change(d => {
		for (let i = 0; i < n; i++) d.actions[`row${i}`] = d.actions.wake;
		page(d).blocks[2].rowActions = Array.from({ length: n }, (_, i) => `row${i}`);
	}), n === 4 ? 'ok' : 'refused']),
	// limits the checker writes inline (ext-schema.ts's INLINE), past them
	['a help of 401', change(d => named(d).fields.push(field({ help: long(401) }))), 'refused'],
	['a help of 400', change(d => named(d).fields.push(field({ help: long(400) }))), 'ok'],
	['a poll of 3601 s', change(d => d.sources.stats.poll = 3601), 'refused'],
	['a poll of 3600 s', change(d => d.sources.stats.poll = 3600), 'ok'],
	['a note of 601', change(d => page(d).blocks.push({ type: 'actions', actions: ['reset'], note: long(601) })), 'refused'],
	['a note of 600', change(d => page(d).blocks.push({ type: 'actions', actions: ['reset'], note: long(600) })), 'ok'],
	['a check message of 201', change(d => named(d).checks = [{ at: 'limit', left: { option: 'limit' }, op: '<=', right: { value: 50 }, message: long(201) }]), 'refused'],
	['a check message of 200', change(d => named(d).checks = [{ at: 'limit', left: { option: 'limit' }, op: '<=', right: { value: 50 }, message: long(200) }]), 'ok'],
	['an empty of 201', change(d => page(d).blocks[1].empty = long(201)), 'refused'],
	['a prefix of 9', change(d => page(d).blocks[1].items[0].prefix = long(9)), 'refused'],
	['tsv of 33 columns', change(d => d.sources.stats.parse = { as: 'tsv', columns: Array(33).fill('a') }), 'refused'],
	['a map key of 65', change(d => page(d).blocks[1].items[0].map = { [long(65)]: 'X' }), 'refused'],
	['where of 17 values', change(d => page(d).blocks[1].where = { a: Array(17).fill('x') }), 'refused'],
	['depends of 33 values', change(d => named(d).fields.push(field({ depends: { mode: Array(33).fill('a') } }))), 'refused'],
	['an order of 99', change(d => page(d).order = 99), 'ok'],
	// a card
	['a card of 5 blocks', change(d => card(d).blocks = Array(5).fill(card(d).blocks[0])), 'refused'],
	['an input on a card', change(d => card(d).blocks.push({ type: 'input', input: 'period' })), 'left'],
	['a card\'s table with totals per group', change(d => card(d).blocks.push({ type: 'table', source: 'stats', columns: [{ label: 'A', field: 'a' }], groupBy: { field: 'a', label: 'Per A', count: 'N' } })), 'left'],
	['a card\'s table with a sort', change(d => card(d).blocks.push({ type: 'table', source: 'stats', columns: [{ label: 'A', field: 'a' }], sort: true })), 'left'],
	['a card\'s table with buttons per row', change(d => card(d).blocks.push({ type: 'table', source: 'stats', columns: [{ label: 'A', field: 'a' }], rowActions: ['reset'] })), 'left'],
	['a card id out of its set', change(d => card(d).id = 'Demo'), 'refused'],
	['a card order under 0', change(d => card(d).order = -1), 'refused'],
	['a card without a title', change(d => delete card(d).title), 'refused'],
	// a protocol
	['a proto out of its set', change(d => proto(d).proto = 'De mo'), 'refused'],
	['a textarea in a protocol', change(d => proto(d).fields.push(field({ type: 'textarea' }))), 'left'],
	['33 choices in a protocol\'s field', change(d => proto(d).fields.push(field({ type: 'select', choices: Array.from({ length: 33 }, (_, i) => [`${i}`, 'C']) }))), 'refused'],
	['a device the client doesn\'t know', change(d => proto(d).device = 'maybe'), 'left'],
	['two child lists', change(d => proto(d).children = Array(2).fill({ title: 'Peers', fields: [field({})] })), 'refused'],
	['a child list', change(d => proto(d).children = [{ title: 'Peers', fields: [field({ unique: true, differsFrom: { parent: 'peer' } })], rowTitle: { options: ['extra'] } }]), 'ok'],
	['a child list on a proto with a -', change(d => {
		proto(d).proto = 'demo-x';
		proto(d).children = [{ title: 'Peers', fields: [field({})] }];
	}), 'refused'],
	['a child list on switch', change(d => {
		proto(d).proto = 'switch';
		proto(d).children = [{ title: 'Peers', fields: [field({})] }];
	}), 'refused'],
	['rowTitle option and options', change(d => proto(d).children = [{ title: 'Peers', fields: [field({})], rowTitle: { option: 'extra', options: ['extra'] } }]), 'refused'],
	['a status', change(d => {
		d.sources.peers = { object: 'demo-sewr', method: 'status', parse: { as: 'json' } };
		proto(d).status = { source: 'peers', rows: 'peers', match: 'name', blocks: [{ type: 'table', rows: 'list', columns: [{ label: 'A', field: 'a' }] }] };
	}), 'ok'],
	['a status block the client doesn\'t know', change(d => {
		d.sources.peers = { object: 'demo-sewr', method: 'status', parse: { as: 'json' } };
		proto(d).status = { source: 'peers', rows: 'peers', match: 'name', blocks: [{ type: 'chart' }] };
	}), 'left'],
	['a status without match', change(d => proto(d).status = { source: 'stats', rows: 'peers', blocks: [{ type: 'values', items: [{ label: 'A', field: 'a' }] }] }), 'refused'],
	['a row button on a place the client doesn\'t know', change(d => proto(d).rowActions = [{ action: 'reset', on: 'everywhere' }]), 'left'],
	['a protocol without a label', change(d => delete proto(d).label), 'refused'],
	// a device type
	['an on the client doesn\'t know', change(d => device(d).on = 'stack'), 'left'],
	['a device field with choices from a source', change(d => device(d).fields.push(field({ type: 'select', choicesFrom: { source: 'stats', value: 'name' } }))), 'left'],
	['within ports', change(d => device(d).fields.push(field({ type: 'select', within: 'ports' }))), 'ok'],
	['within something else', change(d => device(d).fields.push(field({ type: 'select', within: 'lanes' }))), 'left'],
	['within on a text field', change(d => device(d).fields.push(field({ within: 'ports' }))), 'refused'],
	['a device type out of its set', change(d => device(d).type = 'Demo'), 'refused'],
	// section.fields
	['a catalogue entry the client doesn\'t know', change(d => part(d).screen = 'wireless.radios'), 'left'],
	['after a field the entry doesn\'t have', change(d => part(d).after = 'nope'), 'left'],
	['a raw option', change(d => part(d).fields.push(field({ option: 'hostapd_options' }))), 'refused'],
	['choices for a field that takes none', change(d => part(d).choices = { mode: [['x', 'X']] }), 'left'],
	['a choice with a short form', change(d => part(d).choices = { encryption: [['demo', 'Demo', 'D']] }), 'ok'],
	['a choice of four members', change(d => part(d).choices = { encryption: [['demo', 'Demo', 'D', 'x']] }), 'refused'],
	['a short form of 25', change(d => part(d).choices = { encryption: [['demo', 'Demo', long(25)]] }), 'refused'],
	// lists and pages
	['a column matching a key the list hasn\'t', change(d => column(d).match = 'hostname'), 'left'],
	['a column without an id', change(d => delete column(d).id), 'refused'],
	['a column key the client doesn\'t know', change(d => column(d).width = 3), 'left'],
	['a slot the client doesn\'t know', change(d => column(d).slot = 'firewall.column'), 'left'],
	['a slot out of its set', change(d => column(d).slot = 'Firewall'), 'refused'],
	['a list\'s button key the client doesn\'t know', change(d => d.contribute[6].colour = 'red'), 'left'],
	['a page the client doesn\'t have', change(d => d.contribute[7].page = '/nowhere'), 'left'],
	['a page out of its set', change(d => d.contribute[7].page = 'system'), 'refused'],
	// a window kept in the client, and rates
	['a kept chart', chartOf({ keep: true }), 'ok'],
	['keep false', chartOf({ keep: false }), 'ok'],
	['a series\' rate with its scale', chartOf({}, { rate: true, scale: 8 }), 'ok'],
	['rate false', chartOf({}, { rate: false }), 'ok'],
	['scale without rate', chartOf({}, { scale: 8 }), 'refused'],
	['scale with rate false', chartOf({}, { rate: false, scale: 8 }), 'refused'],
	['scale 0', chartOf({}, { rate: true, scale: 0 }), 'refused'],
	['scale 1e6', chartOf({}, { rate: true, scale: 1e6 }), 'ok'],
	['scale over 1e6', chartOf({}, { rate: true, scale: 2e6 }), 'refused'],
	['a rate on bars (not a key it knows)', change(d => page(d).blocks.push({ type: 'bars', source: 'stats', category: 'k', series: [{ field: 'rx', label: 'In', rate: true }] })), 'left'],
	['a tile\'s rate', tileOf({ rate: true, scale: 8 }), 'ok'],
	['a tile\'s scale without rate', tileOf({ scale: 8 }), 'refused'],
	// rates across polls: a table column's, a flow's; a row state's threshold
	['a table column\'s rate by rateBy', rateTable(), 'ok'],
	['a rate per another counter', rateTable({}, { per: 'total', scale: 100 }, { format: 'percent' }), 'ok'],
	['a rate in number', rateTable({}, {}, { format: 'number' }), 'ok'],
	['a rate in bytes a second', rateTable({}, {}, { format: 'bytes-rate' }), 'ok'],
	['a rate per another counter in bytes', rateTable({}, { per: 'total' }, { format: 'bytes' }), 'ok'],
	['a rate a second in bytes (no /s)', rateTable({}, {}, { format: 'bytes' }), 'refused'],
	['a flow\'s rate a second in bytes (no /s)', rateFlow({ format: 'bytes' }), 'refused'],
	['a rate from zero', rateTable({}, { fromZero: true }), 'ok'],
	['a flow\'s rate from zero in bytes a second', rateFlow({ format: 'bytes-rate', rate: { of: 'rx', fromZero: true } }), 'ok'],
	['a rate from zero per another counter', rateTable({}, { per: 'total', fromZero: true }, { format: 'percent' }), 'refused'],
	['a rate\'s fromZero false', rateTable({}, { fromZero: false }), 'refused'],
	['bars in bytes a second', change(d => page(d).blocks.push({ type: 'bars', source: 'stats', category: 'k', format: 'bytes-rate', series: [{ field: 'rx', label: 'In' }] })), 'ok'],
	['a rate without rateBy', without(rateTable(), 'rateBy'), 'refused'],
	['rateBy without a rate', rateTable({ columns: [RATE_COLUMNS[0], { label: 'In', field: 'rx', format: 'bytes' }] }), 'refused'],
	['rateBy empty', rateTable({ rateBy: [] }), 'refused'],
	['rateBy of 9 fields', rateTable({ rateBy: Array.from({ length: 9 }, (_, i) => `f${i}`) }), 'refused'],
	['a rate drawn as text', rateTable({}, {}, { format: 'text' }), 'refused'],
	['a rate drawn as a time', rateTable({}, {}, { format: 'time' }), 'refused'],
	['a rate without a format', change(d => page(d).blocks.push({ type: 'table', source: 'stats', rateBy: ['name'], columns: [RATE_COLUMNS[0], { label: 'In', field: 'bps', rate: { of: 'rx' } }] })), 'refused'],
	['a rate with a map', rateTable({}, {}, { map: { 0: 'idle' } }), 'refused'],
	['a rate without its counter', change(d => page(d).blocks.push({ type: 'table', source: 'stats', rateBy: ['name'], columns: [RATE_COLUMNS[0], { label: 'In', field: 'bps', format: 'bps', rate: { scale: 8 } }] })), 'refused'],
	['a rate scaled by 0', rateTable({}, { scale: 0 }), 'refused'],
	['a rate\'s key the client doesn\'t know', rateTable({}, { unit: 'bit' }), 'left'],
	['a rate of a format the client doesn\'t know', rateTable({}, {}, { format: 'rate' }), 'left'],
	['a values item\'s rate (only a column\'s)', change(d => page(d).blocks[1].items[0].rate = { of: 'rx' }), 'left'],
	['a rate on a card\'s table', change(d => card(d).blocks.push({ type: 'table', source: 'stats', rateBy: ['name'], columns: RATE_COLUMNS })), 'left'],
	['a flow\'s rate', rateFlow(), 'ok'],
	['a flow\'s rate without rateBy', without(rateFlow(), 'rateBy'), 'refused'],
	['a flow\'s rateBy without a rate', without(rateFlow(), 'rate'), 'refused'],
	['a flow\'s rate drawn as a time', rateFlow({ format: 'time' }), 'refused'],
	['a row state\'s threshold', rateTable({ state: { field: 'bps', atLeast: { warning: 1e6, problem: 1e8 } } }), 'ok'],
	['a row state\'s threshold of a problem alone', change(d => page(d).blocks[2].state = { field: 'day', atLeast: { problem: -5 } }), 'ok'],
	['a threshold with lists', change(d => page(d).blocks[2].state = { field: 'day', warning: ['x'], atLeast: { problem: 5 } }), 'refused'],
	['a threshold of nothing', change(d => page(d).blocks[2].state = { field: 'day', atLeast: {} }), 'refused'],
	['a threshold that isn\'t a number', change(d => page(d).blocks[2].state = { field: 'day', atLeast: { warning: '5' } }), 'refused'],
	['a threshold past 1e15', change(d => page(d).blocks[2].state = { field: 'day', atLeast: { warning: 2e15 } }), 'refused'],
	['a threshold\'s key the client doesn\'t know', change(d => page(d).blocks[2].state = { field: 'day', atLeast: { warning: 1, critical: 2 } }), 'left'],
	['a tile\'s threshold', change(d => page(d).blocks.push({ type: 'tile', title: 'Rx', source: 'stats', value: { field: 'rx', format: 'bps' }, state: { field: 'rx', atLeast: { warning: 1 } } })), 'left'],
	['a card\'s table\'s threshold', change(d => card(d).blocks.push({ type: 'table', source: 'stats', columns: [{ label: 'Rx', field: 'rx', format: 'bytes' }], state: { field: 'rx', atLeast: { warning: 1 } } })), 'ok'],
	// an upload block, and a button that takes its upload's id
	['an upload block', change(d => page(d).blocks.push({ type: 'upload' })), 'ok'],
	['an upload block with a button taking its id', withUpload(), 'ok'],
	['an upload block\'s key the client doesn\'t know', change(d => page(d).blocks.push({ type: 'upload', label: 'Send' })), 'left'],
	['an upload\'s accept that isn\'t an ending', change(d => page(d).blocks.push({ type: 'upload', accept: ['db'] })), 'refused'],
	['an upload\'s accept empty', change(d => page(d).blocks.push({ type: 'upload', accept: [] })), 'refused'],
	['an upload\'s accept of 9', change(d => page(d).blocks.push({ type: 'upload', accept: Array.from({ length: 9 }, (_, i) => `.x${i}`) })), 'refused'],
	['the upload\'s id not true', withUpload(d => d.actions.restore.call.params.id = { upload: 1 }), 'refused'],
	['the upload\'s id as the whole of the params', withUpload(d => d.actions.restore.call.params = { upload: true }), 'refused'],
	['the upload\'s id in a source', change(d => d.sources.stats.params = { id: { upload: true } }), 'refused'],
	['an upload block on a card', change(d => card(d).blocks.push({ type: 'upload' })), 'left'],
	// a confirm naming its row
	['a row\'s button asking first', rowButton('Drop the day?'), 'ok'],
	['a row\'s button whose confirm names a field', rowButton({ text: 'Drop the day?', key: 'demo.drop', field: 'day' }), 'ok'],
	['a confirm naming a field, without a translation key', rowButton({ text: 'Drop the day?', field: 'day' }), 'refused'],
	['a confirm naming a field, without its text', rowButton({ key: 'demo.drop', field: 'day' }), 'refused'],
	['a confirm naming a field out of its set', rowButton({ text: 'Drop the day?', key: 'demo.drop', field: 'the day' }), 'refused'],
	['a confirm naming a field, its text { text, key }', rowButton({ text: { text: 'Drop the day?', key: 'demo.drop' }, key: 'demo.drop', field: 'day' }), 'refused'],
	['a confirm naming a field, its text of 401 characters', rowButton({ text: long(401), key: 'demo.drop', field: 'day' }), 'refused'],
	['a confirm naming a field, its text of two lines', rowButton({ text: 'Drop\nit?', key: 'demo.drop', field: 'day' }), 'refused'],
	['a confirm naming a field, with a key the client doesn\'t know', rowButton({ text: 'Drop the day?', key: 'demo.drop', field: 'day', strong: true }), 'left'],
	['a confirm { text } without a key or field', rowButton({ text: 'Drop the day?' }), 'refused'],
];

test('ext schema: valid exactly when the checker accepts the definition and leaves nothing out', () => {
	const kinds = new Set<Outcome>();
	const wrong: string[] = [];
	for (const [what, def, expect] of SAMPLES) {
		const got = outcome('demo.json', def);
		kinds.add(got);
		if (got !== expect) wrong.push(`${what}: the checker says ${got}${got === 'refused' ? ` (${(checkDefinition('demo.json', def) as { error: string }).error.slice(0, 120)})` : ''}`);
		const errors = validate(schema, def);
		if ((errors.length === 0) !== (expect === 'ok')) wrong.push(`${what}: ${errors.length ? errors[0].slice(0, 160) : 'valid against the schema'}`);
	}
	assert.deepEqual(wrong, []);
	assert.equal(kinds.size, 3);
});

// What the schema can't say (its x-checker-only): valid against it, but
// the checker refuses or leaves out; and the other way, a schema closed
// everywhere, while the checker minds only what's used.
const CHECKER_SAYS: [string, Def, Outcome][] = [
	['an id that isn\'t the file\'s name', change(d => d.id = 'other'), 'refused'],
	['when naming no guard', change(d => page(d).when = ['nope']), 'refused'],
	['a block naming no source', change(d => page(d).blocks[1].source = 'nope'), 'refused'],
	['then going round', change(d => {
		d.sources.stats.then = ['hist'];
		d.sources.hist.then = ['stats'];
	}), 'refused'],
	['a source method with an effect', change(d => d.sources.stats.method = 'reboot'), 'refused'],
	['a source method the client doesn\'t know to read', change(d => d.sources.stats.method = 'frobnicate'), 'left'],
	['a readonlyExec subcommand with an effect', change(d => d.sources.hist.params.params = ['start']), 'refused'],
	['an input default not one of its choices', change(d => d.inputs.period.default = 'y'), 'refused'],
	['a form block without a form', change(d => delete page(d).form), 'refused'],
	['a table sorted by a field it has no column of', change(d => page(d).blocks[2].sort = { field: 'nope' }), 'refused'],
	['a table filtered by a field it has no column of', change(d => page(d).blocks[2].filter = { fields: ['nope'] }), 'refused'],
	['a table filtered by a field twice', change(d => page(d).blocks[2].filter = { fields: ['day', 'day'] }), 'refused'],
	['a table\'s least with a value twice', change(d => page(d).blocks[2].least = { field: 'k', label: 'Kind', values: [['a', 'A'], ['a', 'B']] }), 'refused'],
	['a table summing a column of a format not summed', change(d => Object.assign(page(d).blocks[2], { columns: [{ label: 'Day', field: 'day' }, { label: 'N', field: 'n' }], groupBy: { field: 'day', label: 'Per day', sum: ['n'] } })), 'refused'],
	['a text input to a file exec', change(d => d.inputs.period = { label: 'Period', type: 'text', validate: 'uciname' }), 'refused'],
	['a text input to another object', change(d => {
		d.inputs.q = { label: 'Query', type: 'text', validate: 'host' };
		d.sources.look = { object: 'network.interface', method: 'status', params: { q: { input: 'q' } }, parse: { as: 'json' } };
	}), 'refused'],
	['a text input\'s default failing its validator', change(d => d.inputs.q = { label: 'Query', type: 'text', validate: 'port', default: 'http' }), 'refused'],
	['a value looked up from a source there isn\'t', change(d => page(d).blocks[2].columns[0].lookup = { source: 'nope', key: 'ip', value: 'name' }), 'refused'],
	['a table grouped by a field it has no column of', change(d => page(d).blocks[2].groupBy = { field: 'nope', label: 'Per', count: 'Rows' }), 'refused'],
	['a table\'s state on a field its groupBy sums', change(d => Object.assign(page(d).blocks[2], { columns: [{ label: 'Day', field: 'day' }, { label: 'Rx', field: 'rx', format: 'bytes' }], groupBy: { field: 'day', label: 'Per day', sum: ['rx'] }, state: { field: 'rx', warning: ['1'] } })), 'refused'],
	['a table\'s least default not one of its values', change(d => page(d).blocks[2].least = { field: 'k', label: 'Kind', values: [['a', 'A'], ['b', 'B']], default: 'c' }), 'refused'],
	// a priority field's least and state: severity names, the least's least severe first
	['a least on a priority field of values, not severities', change(d => Object.assign(page(d).blocks[2], { columns: [{ label: 'Level', field: 'priority', format: 'priority' }], least: { field: 'priority', label: 'Severity', values: [['7', 'All'], ['3', 'Errors']] } })), 'refused'],
	['a least on a priority field most severe first', change(d => Object.assign(page(d).blocks[2], { columns: [{ label: 'Level', field: 'priority', format: 'priority' }], least: { field: 'priority', label: 'Severity', values: [['err', 'Errors'], ['debug', 'All']] } })), 'refused'],
	['a least on a priority field naming warning, not warn', change(d => Object.assign(page(d).blocks[2], { columns: [{ label: 'Level', field: 'priority', format: 'priority' }], least: { field: 'priority', label: 'Severity', values: [['debug', 'All'], ['warning', 'Warnings']] } })), 'refused'],
	['a state on a priority second line\'s field of values', change(d => Object.assign(page(d).blocks[2], { columns: [{ label: 'Day', field: 'day', sub: { field: 'priority', format: 'priority' } }], state: { field: 'priority', problem: ['3', '11'] } })), 'refused'],
	['a state on a priority field naming error, not err', change(d => Object.assign(page(d).blocks[2], { columns: [{ label: 'Level', field: 'priority', format: 'priority' }], state: { field: 'priority', problem: ['error'] } })), 'refused'],
	['a least by severity on a field no column draws as a priority', change(d => page(d).blocks[2].least = { field: 'priority', label: 'Severity', values: [['err', 'Errors'], ['debug', 'All']] }), 'ok'],
	['bars with a series field twice', change(d => page(d).blocks.push({ type: 'bars', source: 'stats', category: 'k', series: [{ field: 'rx', label: 'A' }, { field: 'rx', label: 'B' }] })), 'refused'],
	['bars with the category as a series', change(d => page(d).blocks.push({ type: 'bars', source: 'stats', category: 'k', series: [{ field: 'k', label: 'K' }] })), 'refused'],
	['a button opening a page the definition hasn\'t', change(d => d.actions.reset = { label: 'Open', open: 'other' }), 'refused'],
	['two pages of one key', change(d => {
		const { form: _, ...other } = page(d);
		d.contribute.push({ ...other, blocks: [{ type: 'text', text: 'x' }] });
	}), 'refused'],
	['a row\'s value to another object', change(d => d.actions.wake.call.object = 'network'), 'refused'],
	['two inputs in a call', change(d => d.sources.hist.params.params.push({ input: 'period' })), 'refused'],
	['types naming no param', change(d => d.actions.wake.call.types = { nope: 'int' }), 'refused'],
	['types on a fixed value', change(d => d.actions.reset.call.types = { all: 'int' }), 'refused'],
	['types on an input whose choices aren\'t whole numbers', change(d => Object.assign(d.sources.stats, { params: { n: { input: 'period' } }, types: { n: 'int' } })), 'refused'],
	['depends on a field the section hasn\'t', change(d => named(d).fields[2].depends = { nope: 'a' }), 'refused'],
	['a window kept of a source with no poll', chartOf({ keep: true, source: 'hist' }), 'refused'],
	['a tile\'s rate of another field than its value\'s', tileOf({ rate: true, field: 'tx' }), 'refused'],
	['a tile\'s value mapped with a rate', tileOf({ rate: true }, { map: { 1: 'On' } }), 'refused'],
	['a rate of a source with no poll', change(d => page(d).blocks.push({ type: 'table', source: 'hist', rateBy: ['name'], columns: RATE_COLUMNS })), 'refused'],
	['rateBy with a field twice', rateTable({ rateBy: ['name', 'name'] }), 'refused'],
	['rateBy naming the rate\'s field', rateTable({ rateBy: ['name', 'bps'] }), 'refused'],
	['a rate in its own counter\'s field', rateTable({}, { of: 'bps' }), 'refused'],
	['a rate per its own counter', rateTable({}, { per: 'rx' }), 'refused'],
	['a rate of another rate', rateTable({ columns: [...RATE_COLUMNS, { label: 'Twice', field: 'more', format: 'number', rate: { of: 'bps' } }] }), 'refused'],
	['one field two rates', rateTable({ columns: [...RATE_COLUMNS, { label: 'Again', field: 'bps', format: 'bps', rate: { of: 'tx' } }] }), 'refused'],
	['a least on a rate', rateTable({ least: { field: 'bps', label: 'At least', values: [['0', 'All'], ['1000', 'Busy']] } }), 'refused'],
	['a state\'s lists on a rate', rateTable({ state: { field: 'bps', warning: ['0'] } }), 'refused'],
	['a where on a rate', rateTable({ where: { bps: '0' } }), 'refused'],
	['a flow\'s where on its rate', rateFlow({ where: { bps: '0' } }), 'refused'],
	['a flow\'s column looked up from a source there isn\'t', lookedFlow({ ...LOOKUP, source: 'nope' }), 'refused'],
	['a flow\'s column on its rate looked up', rateFlow({ views: [{ label: 'By rate', columns: [{ field: 'src', label: 'From' }, { field: 'bps', label: 'Rate', lookup: LOOKUP }] }] }), 'refused'],
	['a threshold\'s problem under its warning', change(d => page(d).blocks[2].state = { field: 'day', atLeast: { warning: 5, problem: 1 } }), 'refused'],
	['a threshold on a priority field', change(d => Object.assign(page(d).blocks[2], { columns: [{ label: 'Level', field: 'priority', format: 'priority' }], state: { field: 'priority', atLeast: { warning: 4 } } })), 'refused'],
	['two upload blocks', withUpload(d => page(d).blocks.push({ type: 'upload' })), 'refused'],
	['a button taking the upload\'s id on a page without an upload block', withUpload(d => page(d).blocks = page(d).blocks.filter((b: Def) => b.type !== 'upload')), 'refused'],
	['a button taking the upload\'s id to another object', withUpload(d => d.actions.restore.call.object = 'network'), 'refused'],
	['a download\'s button taking the upload\'s id', withUpload(d => {
		d.actions.restore.reply = 'file';
		page(d).blocks.pop();
		page(d).blocks.push({ type: 'download', action: 'restore' });
	}), 'refused'],
	['a button taking the upload\'s id on a built-in page', withUpload(d => d.contribute[7].action = 'restore'), 'left'],
	['a list\'s button taking the upload\'s id', change(d => d.actions.wake.call.params.id = { upload: true }), 'left'],
	['a confirm naming a field on a button with no row', change(d => d.actions.reset.confirm = { text: 'Reset the counters?', key: 'demo.reset', field: 'day' }), 'refused'],
	['a confirm naming a field on a built-in list\'s button', change(d => d.actions.wake.confirm = { text: 'Wake it?', key: 'demo.wake', field: 'mac' }), 'left'],
	['a confirm naming a field on a built-in list\'s button that opens a page', change(d => {
		d.actions.look = { label: 'Look', open: '', confirm: { text: 'Look?', key: 'demo.look', field: 'mac' } };
		d.contribute[6].action = 'look';
	}), 'left'],
	['a confirm naming a field on a fill button of a protocol\'s rows', change(d => {
		d.actions.fill = { label: 'Fill', reply: 'fill', call: { object: 'demo-sewr', method: 'fill' }, confirm: { text: 'Fill it?', key: 'demo.fill', field: 'peer' } };
		proto(d).rowActions = [{ action: 'fill', on: 'all' }];
	}), 'left'],
	['a confirm naming a field on a protocol\'s child buttons taking the parent', change(d => {
		d.actions.drop = { label: 'Drop', call: { object: 'demo-sewr', method: 'drop', params: { peer: { parent: 'peer' } } }, confirm: { text: 'Drop the peer?', key: 'demo.drop', field: 'peer' } };
		proto(d).children = [{ title: 'Peers', fields: [field({ unique: true, differsFrom: { parent: 'peer' } })] }];
		proto(d).rowActions = [{ action: 'drop', on: 'children' }];
	}), 'left'],
	['a confirm naming a field on a form\'s generate', change(d => {
		d.actions.gen = { label: 'Generate', reply: 'fill', call: { object: 'demo-sewr', method: 'gen' }, confirm: { text: 'Replace it?', key: 'demo.gen', field: 'peer' } };
		proto(d).fields[0].generate = 'gen';
	}), 'left'],
	['a confirm naming a field on a download\'s button', change(d => {
		d.actions.export = { label: 'Export', reply: 'file', call: { object: 'demo-sewr', method: 'export' }, confirm: { text: 'Export?', key: 'demo.export', field: 'day' } };
		page(d).blocks.push({ type: 'download', title: 'Export', action: 'export' });
	}), 'refused'],
	['a confirm naming a field on a protocol\'s row', change(d => {
		d.actions.drop = { label: 'Drop', call: { object: 'demo-sewr', method: 'drop', params: { peer: { row: 'peer' } } }, confirm: { text: 'Drop the peer?', key: 'demo.drop', field: 'peer' } };
		proto(d).rowActions = [{ action: 'drop', on: 'rows' }];
	}), 'left'],
	['a confirm naming a field on a page list\'s row', change(d => {
		d.actions.drop = { label: 'Drop', call: { object: 'demo-sewr', method: 'drop', params: { host: { row: 'name' } } }, confirm: { text: 'Drop the host?', key: 'demo.drop', field: 'name' } };
		page(d).form.sections[1].rowActions = ['drop'];
	}), 'left'],
];

test('ext schema: what only the checker says is listed, and the schema leaves it to the checker', () => {
	const wrong: string[] = [];
	for (const [what, def, expect] of CHECKER_SAYS) {
		if (outcome('demo.json', def) !== expect) wrong.push(`${what}: the checker says ${outcome('demo.json', def)}`);
		if (!valid(def)) wrong.push(`${what}: ${validate(schema, def)[0].slice(0, 160)}`);
	}
	assert.deepEqual(wrong, []);
	// an unused entry with what the client doesn't know: the checker shows all; the schema is closed
	const unused = change(d => d.sources.spare = { object: 'demo-sewr', method: 'status', parse: { as: 'xml' } });
	assert.equal(outcome('demo.json', unused), 'ok');
	assert.equal(valid(unused), false);
});
