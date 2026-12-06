// A text input (docs/extensions.md, step 7 item 5): the fixture package
// (fixtures/inputs.json) through the checker, what's refused or left out
// (a typed value only to the definition's own object: never file exec),
// and the page's data: a source taking one isn't asked until its text
// passes its validator and has settled, asked again on each settled change,
// not asked (and said so) when the text is emptied or wrong, its polls only
// with a text, and the select input beside it as before.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { accessKey } from '../src/client.ts';
import { pluginPageChecks, textInputError } from '../src/plugin-page.ts';
import { INPUT_SETTLE_MS, inputWaiting, PluginPageData } from '../src/views/plugin-page.ts';
import { checkDefinition } from '../src/ext.ts';
import { endpoint } from './router.ts';
import { leftOut, menuPage, refused } from './ext-helpers.ts';

const TEXT = readFileSync(new URL('./fixtures/inputs.json', import.meta.url), 'utf8');
const page = () => menuPage('inputs.json', TEXT);
const change = (f: (d: any) => void) => {
	const d = JSON.parse(TEXT);
	f(d);
	return d;
};

test('the fixture: text inputs as checked, beside a select', () => {
	const p = page();
	assert.deepEqual(p.inputs.get('host'), { label: 'Host', choices: [], default: '', text: { validate: 'host', maxLength: 253, placeholder: 'e.g. example.net' } });
	assert.deepEqual(p.inputs.get('port'), { label: 'Port', choices: [], default: '443', text: { validate: 'port', maxLength: 256 } });
	assert.deepEqual(p.inputs.get('family'), { label: 'Family', choices: [['4', 'IPv4'], ['6', 'IPv6']], default: '4' });
	// asked about once (its access doesn't depend on the text), the select's each choice
	const checks = pluginPageChecks(p).map(c => c.function);
	assert.equal(checks.filter(f => f === 'get_lookup').length, 1);
	assert.equal(checks.filter(f => f === 'get_routes').length, 2);
	// type select said, as left out
	assert.deepEqual(menuPage('inputs.json', change(d => d.inputs.family.type = 'select')).inputs.get('family')!.choices.length, 2);
});

test('the checker: bad text inputs refused, naming the place', () => {
	refused('inputs.json', change(d => delete d.inputs.host.validate), /inputs\.host: “validate” is missing/);
	refused('inputs.json', change(d => d.inputs.host.choices = [['a', 'A']]), /inputs\.host\.choices: a text input is typed/);
	refused('inputs.json', change(d => d.inputs.host.choicesFrom = { source: 'routes', value: 'target' }), /inputs\.host\.choicesFrom/);
	refused('inputs.json', change(d => d.inputs.host.maxLength = 0), /inputs\.host\.maxLength/);
	refused('inputs.json', change(d => d.inputs.host.maxLength = 257), /inputs\.host\.maxLength/);
	refused('inputs.json', change(d => d.inputs.host.validate = 3), /inputs\.host\.validate/);
	refused('inputs.json', change(d => d.inputs.port.default = 'http'), /inputs\.port\.default: doesn't pass its validator \(port\)/);
	refused('inputs.json', change(d => d.inputs.port.default = '44\n3'), /inputs\.port\.default: not one plain line/);
	refused('inputs.json', change(d => d.inputs.port.default = ' 443'), /inputs\.port\.default/);
	refused('inputs.json', change(d => d.inputs.port.default = ''), /inputs\.port\.default/);
	refused('inputs.json', change(d => Object.assign(d.inputs.host, { maxLength: 3, default: 'a.example' })), /inputs\.host\.default/);
	refused('inputs.json', change(d => d.inputs.host.placeholder = ''), /inputs\.host\.placeholder/);
	// a select's keys stay a select's
	refused('inputs.json', change(d => d.inputs.family.validate = 'port'), /inputs\.family\.validate: only for a text input/);
	refused('inputs.json', change(d => delete d.inputs.family.choices), /inputs\.family: “choices” is missing/);
	// what's typed goes only to the definition's own object: never file exec, never another
	refused('inputs.json', change(d => d.sources.lookup = {
		object: 'file', method: 'exec', readonlyExec: true, params: { command: '/usr/bin/nslookup', params: ['status', { input: 'host' }] }, parse: { as: 'tsv', from: 'stdout' },
	}), /sources\.lookup: input host is typed: a call with it goes only to the definition's own object, inputs-sewr/);
	refused('inputs.json', change(d => d.sources.lookup.object = 'network.interface'), /sources\.lookup: input host is typed/);
	// nor a job, a file or a chart's span
	refused('inputs.json', change(d => d.sources.lookup.parse = { as: 'job' }), /sources\.lookup: a job takes no typed input/);
	refused('inputs.json', change(d => d.contribute[0].blocks.push({ type: 'chart', source: 'routes', x: 't', series: [{ field: 'n', label: 'N' }], span: { input: 'port' } })),
		/span: input port is typed/);
	// a choices source with one: as a select's
	refused('inputs.json', change(d => d.inputs.family.choicesFrom = { source: 'lookup', value: 'address' }), /choicesFrom: lookup takes an input itself/);
});

test('the checker: a text input with no default and no input block on the page is refused (it would wait forever)', () => {
	const noField = (d: any) => {
		d.contribute[0].blocks = d.contribute[0].blocks.filter((b: any) => b.input !== 'host');
	};
	refused('inputs.json', change(noField), /page inputs: source lookup takes text input host, which has no default, and the page has no input block for it/);
	// with a default it starts with a text; or the field in a tab
	menuPage('inputs.json', change(d => (noField(d), d.inputs.host.default = 'example.net')));
	menuPage('inputs.json', change(d => {
		noField(d);
		d.contribute[0].blocks.push({ type: 'tabs', tabs: [{ label: 'Type', blocks: [{ type: 'input', input: 'host' }] }] });
	}));
});

test('the checker: a key named host in a call\'s params is a parameter, a nested { host: true } the placeholder', () => {
	const named = change(d => d.sources.lookup.params = { host: { input: 'host' } });
	menuPage('inputs.json', named);
	// nested below the top level it is still the router's address (in a button's call)
	menuPage('inputs.json', change(d => {
		d.actions = { gen: { label: 'Gen', call: { object: 'inputs-sewr', method: 'gen', params: { to: { host: true } } } } };
		d.contribute[0].blocks.push({ type: 'actions', actions: ['gen'] });
	}));
	// a placeholder as the whole of the params says to name the parameter
	refused('inputs.json', change(d => d.sources.lookup.params = { input: 'host' }), /name the parameter/);
	refused('inputs.json', change(d => d.sources.probe.params = { row: 'x' }), /name the parameter/);
	refused('inputs.json', change(d => d.sources.probe.params = { host: true }), /a placeholder as the whole of them/);
});

test('the checker: what this client doesn\'t know, left out', () => {
	leftOut('inputs.json', change(d => d.inputs.host.validate = 'dnsname'), /unknown validator “dnsname”/);
	leftOut('inputs.json', change(d => d.inputs.host.type = 'number'), /unknown input type “number”/);
	leftOut('inputs.json', change(d => d.inputs.host.trim = false), /unknown key “trim”/);
	// a card has nothing to type in
	const card = change(d => d.contribute.push({ slot: 'status.card', id: 'lookup', title: 'Lookup', blocks: [{ type: 'values', source: 'lookup', items: [{ label: 'A', field: 'address' }] }] }));
	const r = checkDefinition('inputs.json', card);
	assert.ok(r.ok);
	assert.equal(r.def.contributions.length, 2);
	assert.match(r.def.contributions[1].left!, /a card's source with a typed input \(host\)/);
	// a card with the select's default, as before
	const ok = checkDefinition('inputs.json', change(d => d.contribute.push({ slot: 'status.card', id: 'routes', title: 'Routes', blocks: [{ type: 'values', source: 'routes', items: [{ label: 'T', field: 'target' }] }] })));
	assert.ok(ok.ok && !ok.def.contributions[1].left);
});

test('textInputError: empty is nothing to say; past maxLength, not one line, or not passing', () => {
	const t = { validate: 'host' as const, maxLength: 12 };
	assert.equal(textInputError(t, ''), undefined);
	assert.equal(textInputError(t, '   '), undefined);
	assert.equal(textInputError(t, ' example.net '), undefined);
	assert.equal(textInputError(t, 'a.example.net'), 'At most 12 characters');
	assert.equal(textInputError(t, 'a\u001b[2J'), 'Not one line of plain text');
	assert.equal(textInputError(t, 'not a host'), 'Not a host name or IP address');
});

// timers the test fires: the settles' (500 ms) and the polls'
function fakeTimers() {
	let n = 0;
	const pending = new Map<number, { fn: () => void; ms: number }>();
	return {
		timers: { set: (fn: () => void, ms: number) => (pending.set(++n, { fn, ms }), n), clear: (t: unknown) => void pending.delete(t as number) },
		count: (ms: number) => [...pending.values()].filter(x => x.ms === ms).length,
		fire(ms: number) {
			for (const [k, x] of [...pending]) if (x.ms === ms) {
				pending.delete(k);
				x.fn();
			}
		},
	};
}
const flush = async () => {
	for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r));
};

function pageData(def?: unknown) {
	const p = def ? menuPage('inputs.json', def) : page();
	const asked: string[] = [];
	const r = endpoint(c => {
		if (c.object !== 'inputs-sewr') return undefined;
		asked.push(`${c.method} ${JSON.stringify(c.params)}`);
		if (c.method === 'get_lookup') return { result: [0, { addresses: [{ address: `192.0.2.${String((c.params as { name: string }).name).length}`, type: 'A' }] }] };
		if (c.method === 'get_probe') return { result: [0, { open: '1' }] };
		if (c.method === 'get_routes') return { result: [0, { routes: [{ target: 'default' }] }] };
		return undefined;
	});
	const t = fakeTimers();
	const d = new PluginPageData(r.ubus, p, new Map(pluginPageChecks(p).map(c => [accessKey(c), true])), undefined, { timers: t.timers });
	return { d, asked, t };
}

test('the page: a text with no default waits, unasked; one with a default and the select load at once', async () => {
	const { d, asked } = pageData();
	assert.deepEqual(d.state.data.lookup, { waiting: inputWaiting('Host') });
	d.start();
	await flush();
	assert.deepEqual(asked.sort(), ['get_probe {"port":"443"}', 'get_routes {"family":"4"}']);
	assert.equal(d.state.data.lookup.waiting, 'Type Host to see this.');
	assert.equal(d.rows('lookup'), undefined);
	assert.deepEqual(d.rows('probe')?.map(r => ({ ...r })), [{ open: '1' }]);
	assert.equal(d.chosen('host'), '');
	assert.equal(d.chosen('port'), '443');
	d.stop();
});

test('the page: a text is asked once it passes and has settled, and again on each settled change', async () => {
	const { d, asked, t } = pageData();
	d.start();
	await flush();
	asked.length = 0;
	// typed, a key at a time: nothing asked before it settles, the last text then
	for (const s of ['e', 'ex', 'example.net']) d.setInput('host', s);
	assert.equal(d.chosen('host'), 'example.net');
	assert.equal(t.count(INPUT_SETTLE_MS), 1);
	await flush();
	assert.deepEqual(asked, []);
	t.fire(INPUT_SETTLE_MS);
	await flush();
	assert.deepEqual(asked, ['get_lookup {"name":"example.net"}']);
	assert.deepEqual(d.rows('lookup')?.map(r => ({ ...r })), [{ address: '192.0.2.11', type: 'A' }]);
	assert.equal(d.state.data.lookup.waiting, undefined);
	// trimmed; the same text again isn't asked
	asked.length = 0;
	d.setInput('host', ' example.net ');
	t.fire(INPUT_SETTLE_MS);
	await flush();
	assert.deepEqual(asked, []);
	// another: the rows stay until it's answered
	d.setInput('host', 'a.example');
	assert.deepEqual(d.rows('lookup')?.map(r => ({ ...r })), [{ address: '192.0.2.11', type: 'A' }]);
	t.fire(INPUT_SETTLE_MS);
	await flush();
	assert.deepEqual(asked, ['get_lookup {"name":"a.example"}']);
	assert.deepEqual(d.rows('lookup')?.map(r => ({ ...r })), [{ address: '192.0.2.9', type: 'A' }]);
	// only its own sources: the others aren't asked again
	assert.ok(!(asked as string[]).some(a => a.startsWith('get_probe') || a.startsWith('get_routes')));
	d.stop();
});

test('the page: a wrong text says why once it settles, isn\'t asked, and its source waits; emptied, the same without the error', async () => {
	const { d, asked, t } = pageData();
	d.start();
	await flush();
	d.setInput('host', 'example.net');
	t.fire(INPUT_SETTLE_MS);
	await flush();
	asked.length = 0;
	d.setInput('host', 'not a host');
	// (while typing: nothing said yet)
	assert.equal(d.inputError('host'), undefined);
	t.fire(INPUT_SETTLE_MS);
	await flush();
	assert.equal(d.inputError('host'), 'Not a host name or IP address');
	assert.deepEqual(asked, []);
	assert.deepEqual(d.state.data.lookup, { waiting: inputWaiting('Host') });
	assert.equal(d.values().host, '');
	d.setInput('host', '');
	t.fire(INPUT_SETTLE_MS);
	await flush();
	assert.equal(d.inputError('host'), undefined);
	assert.deepEqual(asked, []);
	assert.ok(d.state.data.lookup.waiting);
	// a text past its maxLength
	d.setInput('port', '4430000');
	t.fire(INPUT_SETTLE_MS);
	await flush();
	assert.match(d.inputError('port')!, /Not a port/);
	assert.ok(d.state.data.probe.waiting);
	d.stop();
});

test('the page: an answer for a text since emptied is dropped; polls and r ask only with a text', async () => {
	const { d, asked, t } = pageData();
	d.start();
	await flush();
	// a poll (and everything again) while it waits: not asked
	asked.length = 0;
	t.fire(30_000);
	await d.load();
	await flush();
	assert.ok(!asked.some(a => a.startsWith('get_lookup')), JSON.stringify(asked));
	assert.ok(asked.includes('get_probe {"port":"443"}'));
	// with a text: polled with it
	d.setInput('host', 'example.net');
	t.fire(INPUT_SETTLE_MS);
	await flush();
	asked.length = 0;
	t.fire(30_000);
	await flush();
	assert.deepEqual(asked, ['get_lookup {"name":"example.net"}']);
	// emptied while an answer is on its way: dropped, it waits
	d.setInput('host', 'a.example');
	t.fire(INPUT_SETTLE_MS);
	d.setInput('host', '');
	t.fire(INPUT_SETTLE_MS);
	await flush();
	assert.deepEqual(d.state.data.lookup, { waiting: inputWaiting('Host') });
	d.stop();
});

test('the page: a text input named host is sent under host', async () => {
	const { d, asked, t } = pageData(change(x => x.sources.lookup.params = { host: { input: 'host' } }));
	d.start();
	await flush();
	d.setInput('host', 'example.net');
	t.fire(INPUT_SETTLE_MS);
	await flush();
	assert.ok(asked.includes('get_lookup {"host":"example.net"}'), JSON.stringify(asked));
	d.stop();
});

test('the page: a source\'s then follows its first answer after waiting, and the first after the text was emptied', async () => {
	const { d, asked, t } = pageData(change(x => {
		x.sources.lookup.then = ['routes'];
	}));
	d.start();
	await flush();
	asked.length = 0;
	d.setInput('host', 'example.net');
	t.fire(INPUT_SETTLE_MS);
	await flush();
	assert.deepEqual(asked.filter(a => a.startsWith('get_routes')), ['get_routes {"family":"4"}']);
	d.setInput('host', '');
	t.fire(INPUT_SETTLE_MS);
	await flush();
	asked.length = 0;
	d.setInput('host', 'example.net');
	t.fire(INPUT_SETTLE_MS);
	await flush();
	assert.deepEqual(asked.filter(a => a.startsWith('get_routes')), ['get_routes {"family":"4"}']);
	d.stop();
});

test('the page: the select input beside them as before', async () => {
	const { d, asked } = pageData();
	d.start();
	await flush();
	asked.length = 0;
	d.setInput('family', '6');
	await flush();
	assert.ok(asked.includes('get_routes {"family":"6"}'));
	assert.ok(!asked.some(a => a.startsWith('get_lookup')));
	assert.deepEqual(d.choices('family'), [['4', 'IPv4'], ['6', 'IPv6']]);
	d.stop();
});
