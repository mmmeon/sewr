import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	changedValues, checkForm, editRows, type Field, type FormDef, formChanges, type FormErrors, type FormValues, loadForm, NAME,
	type RawSection, replay, sectionValues, shown, stageForm, validateField,
} from '../src/form.ts';
import { systemSettings } from '../src/system.ts';
import { uciText as text, uciList, Uci } from '../src/client.ts';
import { zoneAliases, zoneinfo } from '../src/zoneinfo.ts';
import { Changes } from '../src/changes.ts';
import { FormState } from '../src/form-state.ts';
import { describeChange } from '../src/change-text.ts';
import { ntpSection, systemSection, uciRouter } from './router.ts';
import { bad, ok } from './validate.ts';

test('validators: IP addresses', () => {
	ok('ipv4', '192.168.1.1', '0.0.0.0', '255.255.255.255', '10.0.0.10');
	bad('ipv4', '256.1.1.1', '1.2.3', '1.2.3.4.5', '01.2.3.4', '1.2.3.4 ', 'a.b.c.d', '');
	ok('ipv6', '::', '::1', 'fd00::1', '2001:db8::', 'fe80::1:2:3:4', '1:2:3:4:5:6:7:8', '::ffff:192.168.1.1', '1:2:3:4:5:6:1.2.3.4');
	bad('ipv6', ':', ':::', '1:2:3:4:5:6:7:8:9', '1::2::3', '12345::', 'g::1', 'fe80::1%eth0', '1:2:3:4:5:6:7', '::1.2.3.256');
	ok('ipaddr', '10.0.0.1', 'fd00::1');
	bad('ipaddr', 'router');
});

test('validators: networks', () => {
	ok('cidr4', '192.168.1.0/24', '0.0.0.0/0', '10.0.0.1/32');
	bad('cidr4', '192.168.1.0/33', '192.168.1.0', '192.168.1.0/', 'fd00::/64');
	ok('cidr6', 'fd00::/64', '::/0', '2001:db8::1/128');
	bad('cidr6', 'fd00::/129', '10.0.0.0/8');
	ok('cidr', '10.0.0.0/8', 'fd00::/48');
	bad('cidr', '10.0.0.0', 'x/8');
});

test('validators: MAC, ports, host names', () => {
	ok('mac', '00:11:22:33:44:55', 'aa:BB:cc:dd:ee:ff');
	bad('mac', '00:11:22:33:44', '00-11-22-33-44-55', '0011.2233.4455', '00:11:22:33:44:5g');
	ok('port', '1', '80', '65535');
	bad('port', '0', '65536', '-1', '80a', '');
	ok('portrange', '80', '8000-8080', '1:65535', '22-22');
	bad('portrange', '8080-8000', '0-10', '80-', '1-65536', '80,443');
	ok('hostname', 'router', 'OpenWrt', 'my-router.lan', 'a', 'host_1');
	bad('hostname', '', '-router', 'router-', 'my router', 'a..b', 'a'.repeat(64), `${'a'.repeat(60)}.`.repeat(5));
	ok('host', 'pool.ntp.org', '192.168.1.1', 'fd00::1');
	bad('host', 'not a host');
});

const field = (f: Partial<Field>): Field => ({ option: 'x', label: 'X', type: 'text', ...f });

test('fields: required, numbers, selects, flags, lists', () => {
	assert.equal(validateField(field({ required: true }), ' '), 'Required');
	assert.equal(validateField(field({}), ''), undefined);
	assert.equal(validateField(field({ validate: 'ipv4' }), '1.2.3.4'), undefined);
	assert.match(validateField(field({ validate: 'ipv4' }), '1.2.3')!, /IPv4/);
	assert.equal(validateField(field({ type: 'number', min: 16, max: 100 }), '64'), undefined);
	assert.equal(validateField(field({ type: 'number', min: 16 }), '8'), 'At least 16');
	assert.equal(validateField(field({ type: 'number', max: 100 }), '101'), 'At most 100');
	assert.equal(validateField(field({ type: 'number' }), '1.5'), 'Not a whole number');
	assert.equal(validateField(field({ type: 'select', choices: [['a', 'A']] }), 'b'), 'Not one of the choices');
	assert.equal(validateField(field({ type: 'flag', required: true }), ''), undefined);
	assert.equal(validateField(field({ type: 'list', required: true }), []), 'Add at least one entry');
	assert.match(validateField(field({ type: 'list', validate: 'host' }), ['pool.ntp.org', 'bad host'])!, /^“bad host”: /);
});

test('form values: loaded with defaults, only changes staged, derived options follow', () => {
	const [general, time, logging] = systemSettings.sections;
	const before = sectionValues(general.fields, { ...systemSection, '.name': 'cfg01e48a' });
	assert.deepEqual(before, { hostname: 'OpenWrt', zonename: 'UTC', leds_off: '0' });
	assert.deepEqual(changedValues(general.fields, before, { ...before }), {});
	assert.deepEqual(changedValues(general.fields, before, { ...before, hostname: ' router ', zonename: 'Europe/Berlin' }), {
		hostname: 'router', zonename: 'Europe/Berlin', timezone: zoneinfo['Europe/Berlin'],
	});
	const log = sectionValues(logging.fields, { ...systemSection, '.name': 'cfg01e48a', log_size: undefined });
	assert.deepEqual(log, { log_size: '64', log_file: '', conloglevel: '', log_ip: '', log_remote: '1', log_port: '', log_proto: 'udp', log_trailer_null: '0', log_hostname: '', log_prefix: '' });
	// a value equal to the default doesn't get written
	assert.deepEqual(changedValues(logging.fields, log, { ...log, log_size: '64' }), {});
	// cleared: '' removes the option
	assert.deepEqual(changedValues(logging.fields, log, { ...log, log_size: '' }), { log_size: '' });

	const t = sectionValues(time.fields, ntpSection);
	assert.deepEqual(t.server, ntpSection.server);
	assert.deepEqual(changedValues(time.fields, t, { ...t, server: [...ntpSection.server, ' ', 'pool.ntp.org'] }), {
		server: [...ntpSection.server, 'pool.ntp.org'],
	});
	assert.deepEqual(changedValues(time.fields, t, { ...t, server: [] }), { server: [] });
	// a single value where a list is expected (an option set with `option`)
	assert.deepEqual(sectionValues(time.fields, { ...ntpSection, server: 'one.example' }).server, ['one.example']);
});

test('system form: loads in one request, stages the edited options', async () => {
	const r = uciRouter();
	const uci = new Uci(r.ubus);
	const loaded = await loadForm(uci, systemSettings);
	assert.equal(r.calls.length, 4); // general, ntp, logging (the same section as general), the LEDs
	assert.deepEqual(loaded.map(s => s.rows.map(r => r.name)), [['cfg01e48a'], ['ntp'], ['cfg01e48a'], []]);
	assert.deepEqual(loaded[0].rows[0].values, { hostname: 'OpenWrt', zonename: 'UTC', leds_off: '0' });
	assert.equal(loaded[2].rows[0].values.log_size, '128');

	const rows = editRows(loaded);
	const edited = rows.slice(0, 2).map(s => s[0].values);
	edited[0].hostname = 'bad host';
	await assert.rejects(stageForm(uci, systemSettings, loaded, rows), /General: some values are invalid/);
	assert.deepEqual(await uci.changes(), {});

	edited[0].hostname = 'router';
	edited[0].zonename = 'Europe/Berlin';
	edited[1].server = [];
	assert.equal(await stageForm(uci, systemSettings, loaded, rows), 4);
	assert.deepEqual(await uci.changes(), {
		system: [
			['set', 'cfg01e48a', 'hostname', 'router'],
			['set', 'cfg01e48a', 'zonename', 'Europe/Berlin'],
			['set', 'cfg01e48a', 'timezone', 'CET-1CEST,M3.5.0,M10.5.0/3'],
			['remove', 'ntp', 'server'],
		],
	});
	// the form shows staged values when loaded again
	assert.equal((await loadForm(uci, systemSettings))[0].rows[0].values.hostname, 'router');
});

// --- regressions

test('validators: dotted all-numeric names are no host names, no trailing dot for a system host name', () => {
	bad('host', '999.1.1.1', '1.2.3', '1.2.3.');
	ok('host', 'ntp1.example.', '123', 'a1.2');
	bad('hostname', 'router.', '1.2.3');
	ok('hostname', '123', 'router1');
});

test('validators: no leading zeros in ports and prefixes', () => {
	bad('port', '080', '00');
	bad('portrange', '080-90', '80-090');
	bad('cidr4', '10.0.0.0/032', '10.0.0.0/08');
	bad('cidr6', 'fd00::/064');
	ok('cidr4', '0.0.0.0/0');
});

test('form values: UCI booleans load as flags', () => {
	const flag = field({ option: 'enabled', type: 'flag', default: '1' });
	for (const [raw, v] of [['yes', '1'], ['on', '1'], ['true', '1'], ['enabled', '1'], ['no', '0'], ['off', '0'], ['false', '0'], ['disabled', '0']])
		assert.equal(sectionValues([flag], { ...ntpSection, enabled: raw }).enabled, v, raw);
	assert.equal(sectionValues([flag], { ...ntpSection, enabled: undefined }).enabled, '1');
	// as loaded, nothing to stage
	const before = sectionValues([flag], { ...ntpSection, enabled: 'yes' });
	assert.deepEqual(changedValues([flag], before, { ...before }), {});
});

test('form values: a legacy time zone shows as its new name, stays unless changed, and never blocks Save', async () => {
	const [general] = systemSettings.sections;
	const kiev = sectionValues(general.fields, { ...systemSection, zonename: 'Europe/Kiev', timezone: 'EET-2EEST,M3.5.0/3,M10.5.0/4' });
	assert.equal(kiev.zonename, 'Europe/Kyiv');
	for (const [from, to] of Object.entries(zoneAliases)) assert.ok(to in zoneinfo, `${from} → ${to}`);

	// an unknown zone the router has: not an error until changed
	const r = uciRouter();
	await new Uci(r.ubus).set('system', 'cfg01e48a', { zonename: 'Mars/Olympus' });
	const loaded = await loadForm(new Uci(r.ubus), systemSettings);
	const rows = editRows(loaded);
	const before = loaded[0].rows[0].values;
	assert.equal(validateField(general.fields[1], rows[0][0].values.zonename, before.zonename), undefined);
	rows[0][0].values.hostname = 'router';
	assert.equal(await stageForm(new Uci(r.ubus), systemSettings, loaded, rows), 1);
	assert.equal(validateField(general.fields[1], 'Venus/Maxwell', before.zonename), 'Not one of the choices');
});

test('form state: edits, errors once left, dirty and valid, save stages and reloads', async () => {
	const r = uciRouter();
	const uci = new Uci(r.ubus);
	const changes = new Changes(uci);
	const form = new FormState(uci, systemSettings, { changes });
	await form.load();
	assert.deepEqual([form.state.dirty, form.state.valid], [false, true]);

	form.change(0, 'hostname', 'bad host');
	assert.deepEqual(form.state.sections[0].rows[0].errors, {}); // not until the field is left
	assert.deepEqual([form.state.dirty, form.state.valid], [true, false]);
	form.blur(0, 'hostname');
	assert.match(form.state.sections[0].rows[0].errors.hostname, /host name/);
	assert.equal(await form.save(), false);
	assert.deepEqual(r.staged, []);

	form.change(0, 'hostname', 'router');
	assert.deepEqual(form.state.sections[0].rows[0].errors, {});
	form.change(1, 'server', ['pool.ntp.org']);
	assert.equal(await form.save(), true);
	assert.equal(changes.state.count, 3); // hostname; server removed, then one added
	assert.equal(form.state.dirty, false);
	assert.equal(form.state.sections[0].rows[0].values.hostname, 'router');

	form.change(2, 'log_size', '256');
	form.reset();
	assert.equal(form.state.sections[2].rows[0].values.log_size, '128');
	assert.equal(form.state.dirty, false);
});

// the field showed the default of an option the file doesn't have:
// cleared, it stays unset (rpcd refuses to delete what isn't there)
test('form state: clearing a field that showed the default of an unset option saves, staging nothing for it', async () => {
	const { log_size: _, ...unset } = systemSection;
	const r = uciRouter(undefined, { system: [unset, ntpSection] });
	const uci = new Uci(r.ubus);
	const changes = new Changes(uci);
	const form = new FormState(uci, systemSettings, { changes });
	await form.load();
	assert.equal(form.state.sections[2].rows[0].values.log_size, '64');
	form.change(2, 'log_size', '');
	form.change(0, 'hostname', 'router');
	assert.equal(await form.save(), true, form.state.saveError ?? '');
	assert.equal(r.calls.filter(c => c === 'uci.delete').length, 0);
	assert.deepEqual(changes.state.changes.system?.map(c => c[2]), ['hostname']);
	// one it has (staged): removed
	form.change(2, 'log_size', '256');
	assert.equal(await form.save(), true, form.state.saveError ?? '');
	form.change(2, 'log_size', '');
	assert.equal(await form.save(), true, form.state.saveError ?? '');
	assert.equal(r.calls.filter(c => c === 'uci.delete').length, 1);
});

test('form state: a set that fails after another section was staged still updates the bar', async () => {
	const r = uciRouter();
	const uci = new Uci(r.ubus);
	const changes = new Changes(uci);
	const form = new FormState(uci, systemSettings, { changes });
	await form.load();
	form.change(0, 'hostname', 'router');
	form.change(1, 'enabled', '0');
	r.drop = c => c.method === 'set' && c.params.section === 'ntp';
	assert.equal(await form.save(), false);
	assert.match(form.state.saveError ?? '', /request failed/);
	assert.equal(changes.state.count, 1);
});

test('form state: an expired session asks for a login', async () => {
	const r = uciRouter();
	let expired = 0;
	const form = new FormState(new Uci(r.ubus), systemSettings, { onExpired: () => expired++ });
	r.expired = true;
	await form.load();
	assert.equal(expired, 1);
	assert.equal(form.state.loadError, undefined);
});

test('validators: netmasks, prefixes', () => {
	ok('netmask', '255.255.255.0', '255.255.0.0', '0.0.0.0', '255.255.255.255', '255.255.255.252');
	bad('netmask', '255.0.255.0', '255.255.255.1', '24', '');
	bad('cidr4', '10.0.0.0/24/1', '10.0.0.0/-1');
});

test('numbers: no leading zeros (the init scripts\' shell arithmetic reads 0100 as octal)', () => {
	const n = field({ type: 'number', min: 0 });
	assert.equal(validateField(n, '0100'), 'Not a whole number');
	assert.equal(validateField(n, '00'), 'Not a whole number');
	assert.equal(validateField(n, '0'), undefined);
	assert.equal(validateField(n, '100'), undefined);
	assert.equal(validateField(field({ type: 'number' }), '-5'), undefined);
});

test('lists: an option with spaces is a list, as the init scripts and LuCI read it', () => {
	assert.deepEqual(uciList('aa:bb:cc:dd:ee:01 aa:bb:cc:dd:ee:02'), ['aa:bb:cc:dd:ee:01', 'aa:bb:cc:dd:ee:02']);
	assert.deepEqual(uciList('  one  '), ['one']);
	assert.deepEqual(uciList(['a b']), ['a b']); // a list's entries stay as they are
	const list = field({ option: 'server', type: 'list' });
	assert.deepEqual(sectionValues([list], { server: 'a.example b.example' }).server, ['a.example', 'b.example']);
});

test('depends: shown for any matching set, values as flags and tests', () => {
	const f = { option: 'x', label: 'X', type: 'text' as const };
	assert.ok(shown({ ...f, depends: { a: '1' } }, { a: '1' }));
	assert.ok(!shown({ ...f, depends: { a: '1' } }, { a: '0' }));
	assert.ok(shown({ ...f, depends: { a: ['', 'x'] } }, {}));
	assert.ok(shown({ ...f, depends: [{ a: '1' }, { b: 'on' }] }, { a: '0', b: 'on' }));
	assert.ok(!shown({ ...f, depends: { a: '1', b: 'on' } }, { a: '1', b: 'off' }));
	assert.ok(shown({ ...f, depends: { name: v => v !== '' } }, { name: 'pc' }));
	assert.ok(!shown({ ...f, hidden: true }, {}));
});

test('clearWhenHidden: an edit that hides the field removes the option; hidden as loaded, it stays', () => {
	const fields: Field[] = [
		field({ option: 'mode', type: 'select', choices: [['a', 'A'], ['b', 'B']] }),
		field({ option: 'secret', depends: { mode: 'a' }, clearWhenHidden: true }),
		field({ option: 'names', type: 'list', depends: { mode: 'a' }, clearWhenHidden: true }),
		field({ option: 'kept', depends: { mode: 'a' } }),
	];
	const before = { mode: 'a', secret: 'hunter22', names: ['x'], kept: 'k' };
	// hidden by the edit: removed, the plain depends field keeps its value
	assert.deepEqual(changedValues(fields, before, { ...before, mode: 'b' }), { mode: 'b', secret: '', names: '' });
	// shown again before saving: nothing to remove
	assert.deepEqual(changedValues(fields, before, { ...before, mode: 'a' }), {});
	// nothing set: nothing to remove
	assert.deepEqual(changedValues(fields, { mode: 'a', secret: '', names: [], kept: '' }, { mode: 'b', secret: '', names: [], kept: '' }), { mode: 'b' });
	// hidden as loaded (a stale value from elsewhere): left alone, also when the row changes
	const stale = { mode: 'b', secret: 'old', names: ['y'], kept: '' };
	assert.deepEqual(changedValues(fields, stale, { ...stale }), {});
	assert.deepEqual(changedValues(fields, stale, { ...stale, kept: 'z' }), {});
});

// radios and the networks on them, as wireless will have them: a field's
// choices from another section's rows (by section name), and a list field
// with choices
const radios = [
	{ '.anonymous': false, '.type': 'wifi-device', '.name': 'radio0', band: '2g' },
	{ '.anonymous': false, '.type': 'wifi-device', '.name': 'radio1', band: '5g' },
	{ '.anonymous': true, '.type': 'wifi-iface', '.name': 'cfg033579', device: 'radio0', ssid: 'home', mode: 'ap', proto: 'gone' },
	{ '.anonymous': true, '.type': 'wifi-iface', '.name': 'cfg043579', device: 'radio1', ssid: 'iot', mode: 'sta' },
];
const wireless: FormDef = {
	config: 'wireless',
	sections: [
		{
			id: 'radios', title: 'Radios', type: 'wifi-device', rowTitle: v => String(v.band), remove: true,
			fields: [{ option: 'band', label: 'Band', type: 'select', choices: [['2g', '2.4 GHz'], ['5g', '5 GHz']] }],
		},
		{
			title: 'Networks', type: 'wifi-iface', filter: s => s.mode !== 'sta', rowTitle: v => String(v.ssid), add: { label: 'Add' }, sortable: true,
			fields: [
				{ option: 'ssid', label: 'SSID', type: 'text' },
				{
					option: 'device', label: 'Radio', type: 'select', required: true,
					choices: ({ section }) => section('radios').map(r => [r.name ?? r.key, `${r.name} (${r.values.band})`]),
				},
				{ option: 'proto', label: 'Protocols', type: 'list', choices: [['a', 'A'], ['b', 'B']] },
			],
		},
	],
};

test('choices from the form: worked out per row, checked against, a value the row has shown too', async () => {
	const r = uciRouter(Date.now, { wireless: radios });
	const loaded = await loadForm(new Uci(r.ubus), wireless);
	assert.deepEqual(loaded[1].rows.map(x => x.name), ['cfg033579']); // filtered: no client
	const rows = editRows(loaded);
	let [net] = checkForm(wireless, loaded, rows)[1];
	assert.deepEqual(net.fields.find(f => f.option === 'device')!.choices, [['radio0', 'radio0 (2g)'], ['radio1', 'radio1 (5g)']]);
	// a list entry the router has that isn't a choice: shown, fine until changed
	assert.deepEqual(net.fields.find(f => f.option === 'proto')!.choices, [['a', 'A'], ['b', 'B'], ['gone', 'gone']]);
	assert.deepEqual(net.errors, {});

	rows[1][0].values.proto = ['gone', 'c'];
	rows[1][0].values.device = 'radio9';
	[net] = checkForm(wireless, loaded, rows)[1];
	assert.match(net.errors.proto, /“c”: Not one of the choices/);
	assert.equal(net.errors.device, 'Not one of the choices');
	assert.deepEqual(net.fields.find(f => f.option === 'device')!.choices!.at(-1), ['radio9', 'radio9']);
	// the radio removed: no longer a choice
	rows[1][0].values = { ...loaded[1].rows[0].values };
	rows[0][0].removed = true;
	assert.deepEqual(checkForm(wireless, loaded, rows)[1][0].fields.find(f => f.option === 'device')!.choices, [['radio1', 'radio1 (5g)'], ['radio0', 'radio0']]);
});

test('moving rows of a filtered section only reorders those sections', async () => {
	const r = uciRouter(Date.now, { wireless: [...radios, { '.anonymous': true, '.type': 'wifi-iface', '.name': 'cfg053579', device: 'radio1', ssid: 'guest', mode: 'ap' }] });
	const uci = new Uci(r.ubus);
	const form = new FormState(uci, wireless);
	await form.load();
	form.move(1, 1, -1);
	assert.equal(await form.save(), true);
	assert.deepEqual((await uci.sections('wireless')).map(s => s['.name']), ['radio0', 'radio1', 'cfg053579', 'cfg043579', 'cfg033579']);
});

test('a single section that doesn\'t exist has no rows', async () => {
	const r = uciRouter(Date.now, { system: [ntpSection] });
	const loaded = await loadForm(new Uci(r.ubus), systemSettings);
	assert.deepEqual(loaded.map(s => s.rows.length), [0, 1, 0, 0]);
	assert.equal(await stageForm(new Uci(r.ubus), systemSettings, loaded, editRows(loaded)), 0);
});

test('raw: text as typed, spaces count; other fields are trimmed', () => {
	const fields: Field[] = [field({ option: 'pass', raw: true, validate: s => (s.length < 3 ? 'short' : undefined) }), field({ option: 'name' })];
	const before = { pass: 'abc', name: 'x' };
	assert.deepEqual(changedValues(fields, before, { pass: ' abc ', name: ' x ' }), { pass: ' abc ' });
	assert.equal(validateField(fields[0], '  '), 'short');
	assert.equal(validateField(fields[0], ''), undefined);
	assert.equal(validateField({ ...fields[0], required: true }, ''), 'Required');
});

test('a required field the router doesn\'t have doesn\'t block saving the rest', async () => {
	const r = uciRouter(Date.now, { system: [{ ...systemSection, hostname: undefined }, ntpSection] });
	const form = new FormState(new Uci(r.ubus), systemSettings);
	await form.load();
	form.change(0, 'zonename', 'Europe/Berlin');
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('system').map(c => c[2]), ['zonename', 'timezone']);
});

test('clearWhenHidden: an unset option showing its default isn\'t removed (rpcd refuses to delete what isn\'t there)', async () => {
	const fields: Field[] = [
		field({ option: 'proto', type: 'select', choices: [['dhcp', 'DHCP'], ['static', 'Static']] }),
		field({ option: 'peerdns', type: 'flag', default: '1', depends: { proto: 'dhcp' }, clearWhenHidden: true }),
	];
	// unset: loads as its default, nothing to remove
	assert.deepEqual(changedValues(fields, { proto: 'dhcp', peerdns: '1' }, { proto: 'static', peerdns: '1' }), { proto: 'static' });
	// set otherwise: removed
	assert.deepEqual(changedValues(fields, { proto: 'dhcp', peerdns: '0' }, { proto: 'static', peerdns: '0' }), { proto: 'static', peerdns: '' });
	// against the fake rpcd, which answers NOT_FOUND like rpcd
	const def: FormDef = { config: 'network', sections: [{ title: 'WAN', section: 'wan', fields }] };
	const r = uciRouter(Date.now, { network: [{ '.anonymous': false, '.type': 'interface', '.name': 'wan', proto: 'dhcp' }] });
	const form = new FormState(new Uci(r.ubus), def);
	await form.load();
	form.change(0, 'proto', 'static');
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('network'), [['set', 'wan', 'proto', 'static']]);
});

// interfaces as a named section, bridges whose type a filter needs
const network = [
	{ '.anonymous': false, '.type': 'interface', '.name': 'loopback', proto: 'static', device: 'lo' },
	{ '.anonymous': false, '.type': 'globals', '.name': 'globals', ula_prefix: 'fd00::/48' },
	{ '.anonymous': true, '.type': 'device', '.name': 'cfg030f15', name: 'br-lan', type: 'bridge', ports: ['eth0'] },
	{ '.anonymous': true, '.type': 'device', '.name': 'cfg040f15', name: 'eth1', macaddr: '00:11:22:33:44:55' },
	{ '.anonymous': false, '.type': 'interface', '.name': 'lan', proto: 'static', device: 'br-lan' },
];
const named: FormDef<{ names: string[] }> = {
	config: 'network',
	context: async uci => ({ names: (await uci.sections('network')).map(s => s['.name']) }),
	sections: [
		{
			id: 'interfaces', title: 'Interfaces', type: 'interface', filter: s => s['.name'] !== 'loopback',
			rowTitle: (v, name) => name ?? (text(v[NAME]) || 'New interface'),
			summary: (v, _ctx, name) => `${name ?? 'new'}: ${text(v.proto)}`,
			add: { label: 'Add', values: { proto: 'none' } },
			named: {
				label: 'Name',
				validate: (n, ctx) => (n.length > 15 ? 'At most 15 characters' : ctx.context?.names.includes(n) ? `${n} is taken` : undefined),
			},
			remove: true,
			removeNote: (name, ctx) => `${name} was one of ${ctx?.names.length} sections`,
			fields: [{ option: 'proto', label: 'Protocol', type: 'select', choices: [['none', 'None'], ['static', 'Static']] }],
		},
		{
			id: 'bridges', title: 'Bridges', type: 'device', filter: s => s.type === 'bridge', rowTitle: v => text(v.name) || 'New bridge',
			add: { label: 'Add', values: { type: 'bridge' } },
			fields: [
				{ option: 'name', label: 'Name', type: 'text', required: true },
				{ option: 'type', label: 'Type', type: 'text', hidden: true },
				{ option: 'ports', label: 'Ports', type: 'list' },
			],
		},
	],
};

test('named sections: a new row asks for its name, checked, and is added under it', async () => {
	const r = uciRouter(Date.now, { network });
	const uci = new Uci(r.ubus);
	const form = new FormState(uci, named, { changes: new Changes(uci) });
	await form.load();
	assert.deepEqual(form.state.sections[0].rows.map(x => [x.title, x.summary]), [['lan', 'lan: static']]);
	const row = form.add(0);
	let view = form.state.sections[0].rows[row];
	assert.equal(view.values[NAME], '');
	assert.deepEqual(view.fields.map(f => [f.option, f.label, f.required]), [[NAME, 'Name', true], ['proto', 'Protocol', undefined]]);
	assert.equal(view.title, 'New interface');
	// the name is checked: given, UCI's characters, not another row's, then the section's rules
	const nameError = (name: string) => {
		form.change(0, NAME, name, row);
		form.blur(0, NAME, row);
		return form.state.sections[0].rows[row].errors[NAME];
	};
	assert.equal(nameError(''), 'Required');
	assert.equal(nameError('my-lan'), 'Only letters, digits and _');
	assert.equal(nameError('lan'), 'lan is already taken');
	assert.equal(nameError('a_very_long_name_x'), 'At most 15 characters');
	assert.equal(nameError('globals'), 'globals is taken'); // another type's section, from the context
	assert.equal(nameError('loopback'), 'loopback is taken'); // filtered out of the rows
	assert.equal(form.state.valid, false);
	// two new rows can't have one name
	const other = form.add(0);
	form.change(0, NAME, 'guest', other);
	assert.equal(nameError('guest'), 'guest is already taken');
	form.remove(0, other);
	assert.equal(nameError(' guest '), undefined);
	assert.equal(form.state.sections[0].rows[row].title, 'guest');
	form.change(0, 'proto', 'static', row);
	assert.equal(await form.save(), true);
	// rpcd lists a named add as a set of the section
	assert.deepEqual(r.changes('network'), [['set', 'guest', 'interface'], ['set', 'guest', 'proto', 'static']]);
	// now the section: no name field, titled by its name, and edits survive a reload
	view = form.state.sections[0].rows[1];
	assert.deepEqual([view.name, view.title, view.summary, view.fields.map(f => f.option)], ['guest', 'guest', 'guest: static', ['proto']]);
	form.change(0, 'proto', 'none', 1);
	await form.load();
	assert.equal(form.state.notice, undefined);
	assert.equal(form.state.sections[0].rows[1].values.proto, 'none');
	assert.equal(form.state.dirty, true);
});

test('named sections: a name another section got since isn\'t added over it (rpcd would retype that section)', async () => {
	const r = uciRouter(Date.now, { network });
	const uci = new Uci(r.ubus);
	const loaded = await loadForm(uci, named);
	const rows = editRows(loaded);
	rows[0].push({ key: 'new:1', values: { [NAME]: 'wan', proto: 'none' } });
	// another session's wan, committed meanwhile, as another type
	r.commit('network', list => [...list, { '.anonymous': false, '.type': 'device', '.name': 'wan' }]);
	await assert.rejects(stageForm(uci, named, loaded, rows), /wan is taken by another section of network/);
	assert.deepEqual(r.changes('network'), []);
});

test('hidden values are written for a new row (the type its section\'s filter needs), never for an existing one', async () => {
	const r = uciRouter(Date.now, { network });
	const uci = new Uci(r.ubus);
	const form = new FormState(uci, named, { changes: new Changes(uci) });
	await form.load();
	assert.deepEqual(form.state.sections[1].rows.map(x => x.title), ['br-lan']); // eth1's device section isn't a bridge
	const row = form.add(1);
	assert.ok(!form.state.sections[1].rows[row].fields.some(f => f.option === 'type'));
	form.change(1, 'name', 'br-guest', row);
	form.change(1, 'ports', ['eth2'], row);
	form.change(1, 'ports', ['eth0', 'eth3'], 0);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('network'), [
		['remove', 'cfg030f15', 'ports'], ['list-add', 'cfg030f15', 'ports', 'eth0'], ['list-add', 'cfg030f15', 'ports', 'eth3'],
		['add', 'cfg000001', 'device'], ['set', 'cfg000001', 'name', 'br-guest'],
		['remove', 'cfg000001', 'ports'], ['list-add', 'cfg000001', 'ports', 'eth2'], ['set', 'cfg000001', 'type', 'bridge'],
	]);
	assert.deepEqual(form.state.sections[1].rows.map(x => x.title), ['br-lan', 'br-guest']);
});

test('a removed row says what its removal leaves behind', async () => {
	const r = uciRouter(Date.now, { network });
	const form = new FormState(new Uci(r.ubus), named);
	await form.load();
	assert.equal(form.state.sections[0].rows[0].note, undefined);
	form.remove(0, 0);
	assert.equal(form.state.sections[0].rows[0].note, 'lan was one of 5 sections');
	form.restore(0, 0);
	assert.equal(form.state.sections[0].rows[0].note, undefined);
});

test('replay: a named add (a set of the section) adds it, or retypes one that\'s there', () => {
	const lan: RawSection = { name: 'lan', type: 'interface', anonymous: false, options: { proto: 'static' } };
	assert.deepEqual(replay([lan], [['set', 'guest', 'interface'], ['set', 'guest', 'proto', 'dhcp']]), [
		lan, { name: 'guest', type: 'interface', anonymous: false, options: { proto: 'dhcp' } },
	]);
	assert.deepEqual(replay([lan], [['set', 'lan', 'device']]), [{ ...lan, type: 'device' }]);
});

test('named sections: every name is checked before anything is staged (no Save that stops part way)', async () => {
	const r = uciRouter(Date.now, { network });
	const uci = new Uci(r.ubus);
	const loaded = await loadForm(uci, named);
	const rows = editRows(loaded);
	rows[0][0].values = { ...rows[0][0].values, proto: 'none' };
	rows[0].push({ key: 'new:1', values: { [NAME]: 'iot', proto: 'none' } }, { key: 'new:2', values: { [NAME]: 'wan', proto: 'none' } });
	r.commit('network', list => [...list, { '.anonymous': false, '.type': 'device', '.name': 'wan' }]);
	await assert.rejects(stageForm(uci, named, loaded, rows), /wan is taken/);
	assert.deepEqual(r.changes('network'), []);
});

test('named sections: a named add whose answer got lost is the row\'s own section after the reload', async () => {
	const r = uciRouter(Date.now, { network });
	const uci = new Uci(r.ubus);
	const form = new FormState(uci, named, { changes: new Changes(uci) });
	await form.load();
	const row = form.add(0);
	form.change(0, NAME, 'guest', row);
	r.loseReply = 'uci.add';
	assert.equal(await form.save(), false);
	assert.match(form.state.saveError!, /stopped part way/);
	assert.equal(form.state.notice, undefined);
	// one row for guest, the section that was added
	assert.deepEqual(form.state.sections[0].rows.map(x => [x.name, x.title]), [['lan', 'lan'], ['guest', 'guest']]);
	assert.equal(form.state.dirty, false);
});

test('fixed fields: set on a new row, read-only and never written after', async () => {
	const def: FormDef = {
		config: 'network',
		sections: [{
			title: 'Devices', type: 'device', rowTitle: v => text(v.name), add: { label: 'Add' },
			fields: [{ option: 'name', label: 'Name', type: 'text', fixed: true }, { option: 'mtu', label: 'MTU', type: 'number' }],
		}],
	};
	const loaded = await loadForm(new Uci(uciRouter(Date.now, { network }).ubus), def);
	const rows = editRows(loaded);
	rows[0][0].values = { ...rows[0][0].values, name: 'br-x', mtu: '1400' };
	rows[0].push({ key: 'new:1', values: { name: 'br-y', mtu: '' } });
	const [[existing, , added]] = checkForm(def, loaded, rows);
	assert.equal(existing.fields[0].readOnly, true);
	assert.equal(added.fields[0].readOnly, undefined);
	assert.deepEqual(formChanges(def, loaded, rows)[0].set, [{ name: 'cfg030f15', values: { mtu: '1400' } }]);
	assert.deepEqual(formChanges(def, loaded, rows)[0].add, [{ key: 'new:1', values: { name: 'br-y' } }]);
});

test('checks get what the edit changes; hints are said without blocking; a removal check blocks', async () => {
	const seen: (FormValues | undefined)[] = [];
	const def: FormDef = {
		config: 'network',
		sections: [{
			id: 'interfaces', title: 'Interfaces', type: 'interface', rowTitle: (_v, n) => n ?? 'new', remove: true, add: { label: 'Add' },
			check: (_v, ctx) => (seen.push(ctx.changed), {}),
			hint: (v): FormErrors => (text(v.proto) === 'none' ? { proto: 'No address then' } : {}),
			checkRemove: (name, values, ctx) => (values.proto === 'static' && ctx.rows.length ? `${name} is the last static one` : undefined),
			fields: [{ option: 'proto', label: 'Protocol', type: 'text' }, { option: 'device', label: 'Device', type: 'text' }],
		}],
	};
	const r = uciRouter(Date.now, { network });
	const form = new FormState(new Uci(r.ubus), def);
	await form.load();
	const lan = form.state.sections[0].rows.findIndex(x => x.name === 'lan');
	form.change(0, 'proto', 'none', lan);
	assert.deepEqual(seen.at(-1), { proto: 'none' });
	assert.deepEqual(form.state.sections[0].rows[lan].hints, { proto: 'No address then' });
	assert.equal(form.state.valid, true);
	form.reset();
	form.add(0);
	assert.equal(seen.at(-1), undefined); // a new row: everything is new
	form.reset();
	form.remove(0, lan);
	assert.equal(form.state.sections[0].rows[lan].removeError, 'lan is the last static one');
	assert.equal(form.state.valid, false);
	assert.equal(await form.save(), false);
	assert.deepEqual(r.changes('network'), []);
});

test('locked rows: read-only but for the fields the lock leaves, never written; suggestions worked out per row', async () => {
	const def: FormDef<{ hosts: string[] }> = {
		config: 'system',
		sections: [{
			title: 'Servers', type: 'timeserver', rowTitle: () => 'server',
			locked: o => ('interface' in o ? { reason: 'has an interface', editable: ['enabled'] } : undefined),
			fields: [
				{ option: 'enabled', label: 'On', type: 'flag' },
				{ option: 'server', label: 'Servers', type: 'list', suggestions: ctx => (ctx.context?.hosts ?? []).map(h => [h, h]) },
			],
		}],
	};
	const r = uciRouter(Date.now, { system: [systemSection, { ...ntpSection, interface: 'lan' }, { '.anonymous': true, '.type': 'timeserver', '.name': 'cfg03aaaa', enabled: '1' }] });
	const loadedForm = await loadForm(new Uci(r.ubus), def);
	const edited = editRows(loadedForm);
	edited[0][0].values = { enabled: '0', server: ['x.example'] };
	edited[0][1].values = { enabled: '0', server: ['y.example'] };
	const checks = checkForm(def, loadedForm, edited, { hosts: ['a', 'b'] });
	assert.equal(checks[0][0].locked, 'has an interface');
	assert.deepEqual(checks[0][0].fields.map(f => [f.option, !!f.readOnly]), [['enabled', false], ['server', true]]);
	assert.equal(checks[0][1].locked, undefined);
	assert.deepEqual(checks[0][1].fields[1].suggestions, [['a', 'a'], ['b', 'b']]);
	assert.deepEqual(formChanges(def, loadedForm, edited)[0].set, [
		{ name: 'ntp', values: { enabled: '0' } },
		{ name: 'cfg03aaaa', values: { enabled: '0', server: ['y.example'] } },
	]);
});

test('lists: a default when unset, and a value an emptied list is written as (odhcpd\'s ra_flags none)', () => {
	const fields = [field({ option: 'flags', type: 'list', default: 'other-config', emptyAs: 'none', choices: [['managed-config', 'M'], ['other-config', 'O']] })];
	// unset: the default; 'none' alone: empty; otherwise as set
	assert.deepEqual(sectionValues(fields, {}), { flags: ['other-config'] });
	assert.deepEqual(sectionValues(fields, { flags: ['none'] }), { flags: [] });
	assert.deepEqual(sectionValues(fields, { flags: 'none' }), { flags: [] });
	assert.deepEqual(sectionValues(fields, { flags: ['managed-config', 'other-config'] }), { flags: ['managed-config', 'other-config'] });
	// the default kept: nothing written; emptied: 'none'; other entries as they are
	const unset = sectionValues(fields, {});
	assert.deepEqual(changedValues(fields, unset, { flags: ['other-config'] }), {});
	assert.deepEqual(changedValues(fields, unset, { flags: [] }), { flags: ['none'] });
	assert.deepEqual(changedValues(fields, unset, { flags: ['managed-config', 'other-config'] }), { flags: ['managed-config', 'other-config'] });
	// 'none' as loaded and still empty: nothing to write
	assert.deepEqual(changedValues(fields, sectionValues(fields, { flags: ['none'] }), { flags: [] }), {});
	// without emptyAs, an emptied list is removed as before
	const plain = [field({ option: 'l', type: 'list', default: 'a b' })];
	assert.deepEqual(sectionValues(plain, {}), { l: ['a', 'b'] });
	assert.deepEqual(changedValues(plain, sectionValues(plain, {}), { l: [] }), { l: [] });
});

// a config with no file: rpcd's uci get answers NOT_FOUND (4); a section
// that isn't there is an empty answer
const noFile: FormDef = {
	config: 'wireless',
	sections: [{ type: 'wifi-device', title: 'Radios', rowTitle: v => text(v.type), add: { label: 'Add' }, fields: [{ option: 'type', label: 'Type', type: 'text' }] }],
};

test('a config that isn\'t there loads as missing, with no rows to add to', async () => {
	const r = uciRouter(Date.now, { system: [systemSection] });
	assert.deepEqual(await loadForm(new Uci(r.ubus), noFile), [{ rows: [], missing: true }]);
	const form = new FormState(new Uci(r.ubus), noFile);
	await form.load();
	assert.deepEqual(form.state.sections, [{ rows: [], missing: true }]);
	assert.equal(form.add(0), -1);
	// a config that's there, with none of the type: not missing
	const present = await loadForm(new Uci(r.ubus), { ...noFile, config: 'system' });
	assert.deepEqual(present, [{ rows: [] }]);
});

test('a refused or failed uci get still fails the load', async () => {
	const r = uciRouter(Date.now, { system: [systemSection] });
	r.override = c => (c.object === 'uci' && c.method === 'get' ? { result: [6] } : undefined); // PERMISSION_DENIED
	await assert.rejects(loadForm(new Uci(r.ubus), noFile), /uci\.get/);
	r.override = c => (c.object === 'uci' && c.method === 'get' ? { result: [2] } : undefined); // INVALID_ARGUMENT
	await assert.rejects(loadForm(new Uci(r.ubus), noFile), /uci\.get/);
});

// a section with variants: each value of `kind` brings its own fields (as
// a protocol does an interface's), one of them for the section's `dev`
const tunnels: FormDef = {
	config: 'net',
	sections: [{
		id: 'ifaces', title: 'Interfaces', type: 'iface', rowTitle: (_, name) => name ?? 'new', add: { label: 'Add', values: { kind: 'a' } },
		fields: [
			{ option: 'kind', label: 'Kind', type: 'select', choices: [['a', 'A'], ['b', 'B'], ['c', 'C'], ['d', 'D']] },
			{ option: 'dev', label: 'Device', type: 'select', choices: [['br-lan', 'br-lan'], ['eth1', 'eth1']], depends: { kind: ['a', 'b', 'd'] }, clearWhenHidden: true },
			{ option: 'mtu', label: 'MTU', type: 'number' },
		],
		variants: {
			option: 'kind', after: () => 'dev',
			fields: new Map<string, Field[]>([
				['a', [{ option: 'addr', label: 'Addresses', type: 'list', required: true, validate: 'cidr4' }, { option: 'mask', label: 'Mask', type: 'text' }]],
				['b', [{ option: 'addr', label: 'Endpoint', type: 'text', validate: 'ipv4' }, { option: 'key', label: 'Key', type: 'text', secret: true }]],
				['c', [{ option: 'dev', label: 'Modem', type: 'select', required: true, choices: [['/dev/cdc-wdm0', 'cdc-wdm0']] }]],
				['d', [{ option: 'addr', label: 'Peer', type: 'text', validate: 'ipv4' }]],
				['s', [{ option: 'addr', label: 'Secret', type: 'text', secret: true }]],
			]),
		},
	}],
};

test('variants: a value\'s own fields, its stored values loaded into them; a switch keeps only what passes the new field as new', async () => {
	const r = uciRouter(undefined, { net: [
		{ '.anonymous': false, '.type': 'iface', '.name': 'one', kind: 'a', dev: 'br-lan', addr: ['10.0.0.1/24'], mask: '255.0.0.0', mtu: '1400' },
		{ '.anonymous': false, '.type': 'iface', '.name': 'two', kind: 'b', dev: 'eth1', addr: '10.9.0.1' },
	] });
	const uci = new Uci(r.ubus);
	const form = new FormState(uci, tunnels, { changes: new Changes(uci) });
	await form.load();
	const row = (n: number) => form.state.sections[0].rows[n];
	const fields = (n: number) => row(n).fields.map(f => `${f.option}:${f.label}`);
	assert.deepEqual(fields(0), ['kind:Kind', 'dev:Device', 'addr:Addresses', 'mask:Mask', 'mtu:MTU']);
	assert.deepEqual(fields(1), ['kind:Kind', 'dev:Device', 'addr:Endpoint', 'key:Key', 'mtu:MTU']);
	assert.deepEqual([row(0).values.addr, row(1).values.addr], [['10.0.0.1/24'], '10.9.0.1']);
	// a list isn't kept for a text field; back, the list it had
	form.change(0, 'kind', 'b', 0);
	assert.deepEqual([row(0).values.addr, row(0).values.mtu, 'mask' in row(0).values], ['', '1400', false]);
	form.change(0, 'kind', 'a', 0);
	assert.deepEqual([row(0).values.addr, row(0).values.mask], [['10.0.0.1/24'], '255.0.0.0']);
	assert.equal(form.state.dirty, false);
	// a text that passes the new field's checks is kept; the old field's value only by passing
	form.change(0, 'kind', 'd', 1);
	assert.equal(row(1).values.addr, '10.9.0.1');
	form.change(0, 'addr', 'x', 1);
	form.change(0, 'kind', 'b', 1);
	assert.equal(row(1).values.addr, '10.9.0.1', 'what b held, as x isn\'t an IPv4 address');
	// a field of its own for the section's option: br-lan isn't one of its choices; back, the section's again
	form.change(0, 'kind', 'c', 0);
	assert.deepEqual(fields(0), ['kind:Kind', 'dev:Modem', 'mtu:MTU']);
	assert.equal(row(0).values.dev, '');
	form.change(0, 'dev', '/dev/cdc-wdm0', 0);
	form.change(0, 'kind', 'a', 0);
	assert.equal(row(0).values.dev, 'br-lan');
	form.change(0, 'kind', 'c', 0);
	assert.equal(row(0).values.dev, '/dev/cdc-wdm0');
	form.reset();

	// Save: only the chosen value's fields and the section's; the old one's options not kept removed
	form.change(0, 'kind', 'b', 0);
	form.change(0, 'addr', '192.0.2.1', 0);
	form.change(0, 'key', 'k', 0);
	assert.equal(await form.save(), true, form.state.saveError ?? '');
	assert.deepEqual(r.changes('net'), [
		['set', 'one', 'kind', 'b'], ['set', 'one', 'addr', '192.0.2.1'], ['set', 'one', 'key', 'k'], ['remove', 'one', 'mask'],
	]);
	// the section's field replaced by one of the value's own: what the file has goes unless kept
	form.change(0, 'kind', 'c', 1);
	form.blur(0, 'dev', 1);
	assert.equal(row(1).errors.dev, 'Required');
	assert.equal(await form.save(), false);
	form.change(0, 'dev', '/dev/cdc-wdm0', 1);
	assert.equal(await form.save(), true, form.state.saveError ?? '');
	assert.deepEqual(r.changes('net').slice(4), [['set', 'two', 'kind', 'c'], ['set', 'two', 'dev', '/dev/cdc-wdm0'], ['remove', 'two', 'addr']]);
});

test('variants: a field the switch brought is checked as new: the loaded value of its option doesn\'t pass for being loaded', async () => {
	const r = uciRouter(undefined, { net: [{ '.anonymous': false, '.type': 'iface', '.name': 'one', kind: 'a', dev: 'wlan9', addr: ['10.0.0.1/24'] }] });
	const uci = new Uci(r.ubus);
	const form = new FormState(uci, tunnels, { changes: new Changes(uci) });
	await form.load();
	const row = () => form.state.sections[0].rows[0];
	// as loaded, a device that isn't a choice is fine while it's unchanged
	form.change(0, 'mtu', '1280');
	assert.equal(form.state.valid, true);
	form.change(0, 'kind', 'c');
	form.change(0, 'dev', 'wlan9');
	form.blur(0, 'dev');
	assert.equal(row().errors.dev, 'Not one of the choices');
	assert.equal(form.state.valid, false);
	// a new row: its value's own fields
	const n = form.add(0, { kind: 'b' });
	assert.deepEqual(form.state.sections[0].rows[n].fields.map(f => f.label), ['Kind', 'Device', 'Endpoint', 'Key', 'MTU']);
});

test('redefine: another definition taken at once without edits, else once they\'re saved or dropped', async () => {
	const r = uciRouter(undefined, { net: [{ '.anonymous': false, '.type': 'iface', '.name': 'one', kind: 'e', addr: '10.1.1.1', mtu: '1400' }] });
	const uci = new Uci(r.ubus);
	const form = new FormState(uci, tunnels, { changes: new Changes(uci) });
	await form.load();
	const row = () => form.state.sections[0].rows[0];
	assert.deepEqual(row().fields.map(f => f.option), ['kind', 'mtu']);
	const s = tunnels.sections[0];
	const more: FormDef = { ...tunnels, sections: [{ ...s, variants: { ...s.variants!, fields: new Map([...s.variants!.fields, ['e', [{ option: 'addr', label: 'E', type: 'text' }]]]) } }] };
	form.change(0, 'mtu', '1300');
	form.redefine(more);
	assert.deepEqual(row().fields.map(f => f.option), ['kind', 'mtu'], 'kept while edited');
	form.reset();
	assert.deepEqual([row().fields.map(f => f.option), row().values.addr], [['kind', 'addr', 'mtu'], '10.1.1.1']);
	form.redefine(tunnels);
	assert.deepEqual(row().fields.map(f => f.option), ['kind', 'mtu'], 'at once');
});

test('variants: a secret\'s value isn\'t carried into a field that isn\'t one; an option no field showed takes the file\'s; a field the switch brought shows its error once left', async () => {
	const r = uciRouter(undefined, { net: [{ '.anonymous': false, '.type': 'iface', '.name': 'one', kind: 's', addr: '10.0.0.9', mtu: '1400' },
		{ '.anonymous': false, '.type': 'iface', '.name': 'two', kind: 'c', dev: '/dev/cdc-wdm0', addr: '192.0.2.1' }] });
	const uci = new Uci(r.ubus);
	const form = new FormState(uci, tunnels, { changes: new Changes(uci) });
	await form.load();
	const row = (n: number) => form.state.sections[0].rows[n];
	form.change(0, 'kind', 'd', 0);
	assert.equal(row(0).values.addr, '', 'a secret\'s value stays in its own field');
	form.change(0, 'kind', 's', 0);
	assert.equal(row(0).values.addr, '10.0.0.9');
	// c has no field for addr: b's takes what the file has, and Save stages nothing for it
	form.change(0, 'kind', 'b', 1);
	assert.equal(row(1).values.addr, '192.0.2.1');
	form.change(0, 'dev', 'eth1', 1);
	assert.equal(await form.save(), true, form.state.saveError ?? '');
	assert.deepEqual(r.changes('net'), [['set', 'two', 'kind', 'b'], ['set', 'two', 'dev', 'eth1']]);
	// an error left under one value isn't shown at once for the field another brings
	form.change(0, 'kind', 'a', 0);
	form.change(0, 'addr', ['x'], 0);
	form.blur(0, 'addr', 0);
	assert.match(row(0).errors.addr, /x/);
	form.change(0, 'kind', 'b', 0);
	form.change(0, 'addr', 'y', 0);
	assert.equal(row(0).errors.addr, undefined);
	form.blur(0, 'addr', 0);
	assert.match(row(0).errors.addr, /IPv4/);
});

test('a definition taken by redefine: its secret fields are marked, as the first one\'s are', async () => {
	const sec = (option: string): FormDef => ({ config: 'adopted', sections: [{ title: 'S', section: 'main', fields: [{ option, label: 'X', type: 'text', secret: true }] }] });
	const r = uciRouter(Date.now, { adopted: [{ '.anonymous': false, '.type': 'x', '.name': 'main' }] });
	const form = new FormState(new Uci(r.ubus), sec('firsttoken'));
	await form.load();
	assert.ok(describeChange('adopted', ['set', 'main', 'latertoken', 'hunter2']).includes('hunter2'));
	form.redefine(sec('latertoken'));
	assert.ok(!describeChange('adopted', ['set', 'main', 'latertoken', 'hunter2']).includes('hunter2'));
});

test('a secret field\'s alias is marked too', async () => {
	const def: FormDef = { config: 'aliased', sections: [{ title: 'S', section: 'main', fields: [{ option: 'zzfirst', alias: 'zzsecond', label: 'X', type: 'text', secret: true }] }] };
	new FormState(new Uci(uciRouter(Date.now, { aliased: [] }).ubus), def);
	assert.ok(!describeChange('aliased', ['set', 'main', 'zzsecond', 'hunter2']).includes('hunter2'));
});
