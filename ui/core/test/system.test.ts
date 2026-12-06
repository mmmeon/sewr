import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Changes } from '../src/changes.ts';
import { FormState } from '../src/form-state.ts';
import { LED_COLORS, LED_SECTION, ledNote, ledTriggers, parseLeds, reboot, rebootError, systemSettings, systemValidators as v } from '../src/system.ts';
import { RestartAction } from '../src/restart-watch.ts';
import { restartQuestion, restartingText } from '../src/views/restart.ts';
import { UbusError, Uci } from '../src/client.ts';
import { denied, endpoint, ntpSection, notFound, type Section, systemSection, uciRouter } from './router.ts';
import { bad, ok } from './validate.ts';
import { TERMINAL_CLIENT, WEB_CLIENT } from '../src/views/common.ts';

// LED sections as a router has them: one with netdev, one with a switch
// trigger and its port mask (read-only here), one for an LED that's gone
const leds: Section[] = [
	{ '.anonymous': false, '.type': 'led', '.name': 'led_wan', name: 'WAN', sysfs: 'green:wan', trigger: 'netdev', dev: 'eth1', mode: 'link tx rx' },
	{ '.anonymous': false, '.type': 'led', '.name': 'led_lan', name: 'LAN', sysfs: 'green:lan', trigger: 'switch0', port_mask: '0x1e' },
	{ '.anonymous': true, '.type': 'led', '.name': 'cfg0592bd', name: 'Old', sysfs: 'amber:gone', trigger: 'heartbeat' },
];
// what the plugin lists (/sys/class/leds)
const sysLeds = [
	{ name: 'green:wan', triggers: ['none', 'default-on', 'timer', 'heartbeat', 'netdev', 'phy0tpt'], active: 'netdev' },
	{ name: 'green:lan', triggers: ['none', 'switch0', 'usbport', 'timer'], active: 'switch0' },
	{ name: 'green:power', triggers: ['none', 'default-on', 'timer', 'pattern'], active: 'default-on' },
];

async function loaded(opts: { leds?: unknown; devices?: unknown } = {}) {
	const r = uciRouter(Date.now, { system: [systemSection, ntpSection, ...leds] });
	r.override = c => (c.object === 'sewr-system' && c.method === 'leds' ? opts.leds ?? { result: [0, { leds: sysLeds }] }
		: c.object === 'network.device' && c.method === 'status' ? opts.devices ?? { result: [0, { 'br-lan': {}, eth1: {}, eth0: {}, lo: {} }] }
		: undefined);
	const uci = new Uci(r.ubus);
	const form = new FormState(uci, systemSettings, { changes: new Changes(uci) });
	await form.load();
	return { r, uci, form };
}
const rows = (form: FormState<any>) => form.state.sections[LED_SECTION].rows;
const opts = (form: FormState<any>, row: number) => rows(form)[row].fields.map(f => f.option);
const choices = (form: FormState<any>, row: number, option: string) => rows(form)[row].fields.find(f => f.option === option)?.choices?.map(c => c[0]);

test('the plugin\'s LEDs as the dev container\'s sewr-system answered (a host\'s multicolour LED, through harness.uc); an older sewr\'s', () => {
	const recorded = {
		name: 'chromeos:multicolor:charging', triggers: ['none', 'default', 'usb-gadget', 'kbd-capslock', 'disk-activity', 'cpu0', 'panic', 'phy0rx', 'phy0assoc', 'rfkill1'],
		active: 'none', brightness: 0, max_brightness: 100, colors: ['red', 'green', 'blue', 'yellow', 'white', 'amber'],
	};
	assert.deepEqual(parseLeds([recorded, { name: 'input2::capslock', triggers: ['none', 'kbd-capslock'], active: 'kbd-capslock' }, { name: 'a/b', triggers: [] }]), [
		{ name: 'chromeos:multicolor:charging', triggers: recorded.triggers, active: 'none', max: 100, colors: ['red', 'green', 'blue', 'yellow', 'white', 'amber'] },
		{ name: 'input2::capslock', triggers: ['none', 'kbd-capslock'], active: 'kbd-capslock' },
	]);
	assert.deepEqual(ledTriggers(parseLeds([recorded]), recorded.name).slice(-3).map(c => c[1]), ['Wi-Fi phy0: receiving (phy0rx)', 'Wi-Fi phy0: a client connected (phy0assoc)', 'rfkill1']);
});

test('validators: LED names and network devices', () => {
	ok(v.line, 'WAN', 'Power LED ü', 'x'.repeat(64));
	bad(v.line, 'a\nb', 'tab\t', 'x'.repeat(65));
	ok(v.logFile, '/tmp/system.log', '/var/log/x', '/mnt/usb/log', '/etcetera/x', '/overlay/upper/log');
	bad(v.logFile, 'tmp/x', '/etc/config/system', '/etc', '/rom/x', '/usr/x', '/lib/x', '/bin/x', '/sbin/x', '/proc/x', '/sys/x', '/dev/x', '/www/x', '/boot/x', '/overlay/upper/etc/config/system');
	ok(v.device, 'eth0', 'br-lan', 'wlan0.1', 'phy0-ap0', 'x'.repeat(15));
	bad(v.device, 'eth 0', 'eth0;reboot', '../x', '$(x)', 'x'.repeat(16), '');
});

test('LEDs: rows with titles and summaries, the trigger\'s own fields', async () => {
	const { form } = await loaded();
	assert.deepEqual(rows(form).map(r => [r.title, r.summary]), [
		['WAN', 'green:wan · Network device activity (eth1)'],
		['LAN', 'green:lan · Switch ports (switch0)'],
		['Old', 'amber:gone · Heartbeat (blinks with the load)'],
	]);
	assert.deepEqual(opts(form, 0), ['name', 'sysfs', 'trigger', 'default', 'dev', 'mode', 'interval']);
	assert.deepEqual(rows(form)[0].values.mode, ['link', 'tx', 'rx']);
	assert.deepEqual(rows(form)[0].fields.find(f => f.option === 'dev')?.suggestions, [['br-lan', 'br-lan'], ['eth0', 'eth0'], ['eth1', 'eth1']]);
	// the router's LEDs; triggers of the chosen one, without those needing settings the page hasn't
	assert.deepEqual(choices(form, 0, 'sysfs'), ['green:wan', 'green:lan', 'green:power']);
	assert.deepEqual(choices(form, 0, 'trigger'), ['none', 'default-on', 'timer', 'heartbeat', 'netdev', 'phy0tpt']);
	form.change(LED_SECTION, 'trigger', 'timer', 0);
	assert.deepEqual(opts(form, 0), ['name', 'sysfs', 'trigger', 'default', 'delayon', 'delayoff']);
	// an LED that's gone: its value stays a choice; triggers fall back to the common ones
	assert.deepEqual(choices(form, 2, 'sysfs'), ['green:wan', 'green:lan', 'green:power', 'amber:gone']);
	assert.deepEqual(choices(form, 2, 'trigger'), ['none', 'default-on', 'heartbeat', 'timer', 'netdev']);
});

test('LEDs: a switch trigger\'s masks and modes; an option sewr doesn\'t show makes the entry read-only but for the name', async () => {
	const { form, uci } = await loaded();
	const lan = rows(form)[1];
	assert.equal(lan.locked, undefined);
	assert.deepEqual(opts(form, 1), ['name', 'sysfs', 'trigger', 'default', 'mode', 'port_mask', 'speed_mask']);
	assert.deepEqual(choices(form, 1, 'mode'), ['link', 'tx', 'rx']); // a switch's, not netdev's
	assert.equal(choices(form, 0, 'mode')?.length, 11);
	form.change(LED_SECTION, 'port_mask', '0x1e; reboot', 1);
	assert.equal(rows(form)[1].blocking, true);
	form.change(LED_SECTION, 'port_mask', '0x0e', 1);
	form.change(LED_SECTION, 'speed_mask', '15', 1);
	assert.ok(await form.save());
	assert.deepEqual((await uci.changes()).system, [['set', 'led_lan', 'port_mask', '0x0e'], ['set', 'led_lan', 'speed_mask', '15']]);

	const r = uciRouter(Date.now, { system: [systemSection, ntpSection, { '.anonymous': true, '.type': 'led', '.name': 'cfg1', name: 'X', sysfs: 'green:wan', trigger: 'pattern', pattern: '1 2' },
		{ '.anonymous': true, '.type': 'led', '.name': 'cfg2', name: 'Y', sysfs: 'green:wan', trigger: 'usbdev', dev: '1-1' }] });
	r.override = c => (c.object === 'sewr-system' ? { result: [0, { leds: sysLeds }] } : undefined);
	const f2 = new FormState(new Uci(r.ubus), systemSettings, { changes: new Changes(new Uci(r.ubus)) });
	await f2.load();
	assert.match(rows(f2)[0].locked!, /options sewr doesn't show \(pattern\)/);
	assert.match(rows(f2)[1].locked!, /the usbdev trigger, whose settings sewr doesn't have/);
	assert.deepEqual(rows(f2)[1].fields.filter(f => !f.readOnly).map(f => f.option), ['name']);
});

test('LEDs: a multicolour LED\'s colours, its brightness, heartbeat\'s and usbport\'s own; every LED off', async () => {
	const { form, uci } = await loaded({
		leds: { result: [0, { leds: [...sysLeds, { name: 'rgb:status', triggers: ['none', 'heartbeat', 'usbport', 'phy0rx'], active: 'none', max_brightness: 255, brightness: 0, colors: ['red', 'green', 'blue'] }], usb_ports: ['usb1-port1', '1-1-port2', 'bad port'] }] },
	});
	assert.deepEqual(form.context?.usbPorts, ['usb1-port1', '1-1-port2']);
	const i = form.add(LED_SECTION);
	form.change(LED_SECTION, 'name', 'Status', i);
	form.change(LED_SECTION, 'sysfs', 'rgb:status', i);
	assert.deepEqual(choices(form, i, 'trigger'), ['none', 'heartbeat', 'usbport', 'phy0rx']);
	assert.equal(rows(form)[i].fields.find(f => f.option === 'trigger')?.choices?.find(c => c[0] === 'phy0rx')?.[1], 'Wi-Fi phy0: receiving (phy0rx)');
	assert.deepEqual(opts(form, i), ['name', 'sysfs', 'trigger', 'default', 'color_red', 'color_green', 'color_blue']);
	form.change(LED_SECTION, 'color_green', '300', i);
	form.blur(LED_SECTION, 'color_green', i);
	assert.match(rows(form)[i].errors.color_green, /At most 255/);
	form.change(LED_SECTION, 'color_green', '128', i);
	form.change(LED_SECTION, 'default', '1', i);
	form.change(LED_SECTION, 'brightness', '100', i);
	form.change(LED_SECTION, 'trigger', 'heartbeat', i);
	form.change(LED_SECTION, 'inverted', '1', i);
	assert.equal(rows(form)[i].blocking, false);
	form.change(LED_SECTION, 'trigger', 'usbport', i);
	assert.deepEqual(rows(form)[i].fields.find(f => f.option === 'port')?.suggestions, [['usb1-port1', 'usb1-port1'], ['1-1-port2', '1-1-port2']]);
	assert.equal(rows(form)[i].blocking, true); // a port is required
	form.change(LED_SECTION, 'port', ['usb1-port1', '../x'], i);
	assert.equal(rows(form)[i].blocking, true);
	form.change(LED_SECTION, 'port', ['usb1-port1'], i);
	assert.equal(rows(form)[i].blocking, false);
	form.change(0, 'leds_off', '1');
	assert.ok(await form.save());
	const ch = (await uci.changes()).system;
	assert.deepEqual(ch.find(c => c[2] === 'leds_off'), ['set', 'cfg01e48a', 'leds_off', '1']);
	assert.deepEqual(Object.fromEntries(ch.filter(c => c[0] !== 'add' && c[2] !== 'leds_off').map(c => [c[2], c[3]])),
		{ name: 'Status', sysfs: 'rgb:status', trigger: 'usbport', default: '1', brightness: '100', color_green: '128', port: 'usb1-port1' });
	// another LED: its colours aren't offered, and a colour kept stays as it is
	form.change(LED_SECTION, 'sysfs', 'green:power', i);
	assert.ok(!opts(form, i).includes('color_green'));
});

test('LEDs: add one, netdev needs a device; only the LED\'s own triggers are taken', async () => {
	const { form, uci } = await loaded();
	const i = form.add(LED_SECTION);
	assert.deepEqual(rows(form)[i].values, {
		name: '', sysfs: '', trigger: 'none', default: '0', brightness: '', ...Object.fromEntries(LED_COLORS.map(c => [`color_${c}`, ''])), delayon: '', delayoff: '',
		inverted: '0', dev: '', mode: [], interval: '', port: [], port_mask: '', speed_mask: '', gpio: '', port_state: '',
	});
	form.change(LED_SECTION, 'name', 'Power', i);
	form.change(LED_SECTION, 'sysfs', 'green:power', i);
	assert.deepEqual(choices(form, i, 'trigger'), ['none', 'default-on', 'timer']); // no pattern
	form.change(LED_SECTION, 'trigger', 'netdev', i); // not one of this LED's
	assert.equal(rows(form)[i].blocking, true);
	form.change(LED_SECTION, 'trigger', 'timer', i);
	form.change(LED_SECTION, 'delayon', '0100', i);
	assert.equal(rows(form)[i].blocking, true);
	form.change(LED_SECTION, 'delayon', '100', i);
	form.change(LED_SECTION, 'delayoff', '900', i);
	assert.equal(rows(form)[i].blocking, false);
	assert.ok(await form.save());
	const added = (await uci.changes()).system.filter(c => c[0] === 'add');
	assert.equal(added.length, 1);
	assert.deepEqual(Object.fromEntries((await uci.changes()).system.filter(c => c[0] === 'set').map(c => [c[2], c[3]])),
		{ name: 'Power', sysfs: 'green:power', trigger: 'timer', delayon: '100', delayoff: '900' });

	// netdev without a device: required; a device name that isn't one: refused
	const j = form.add(LED_SECTION);
	form.change(LED_SECTION, 'name', 'WAN2', j);
	form.change(LED_SECTION, 'sysfs', 'green:wan', j);
	form.change(LED_SECTION, 'trigger', 'netdev', j);
	assert.equal(rows(form)[j].blocking, true);
	form.change(LED_SECTION, 'dev', 'eth1; reboot', j);
	assert.equal(rows(form)[j].blocking, true);
	form.change(LED_SECTION, 'dev', 'eth1', j);
	assert.equal(rows(form)[j].blocking, false);
	// another entry for green:wan: said, not blocking
	assert.match(rows(form)[j].hints.sysfs, /Another LED entry sets this LED too/);
});

test('LEDs: an LED the router doesn\'t list can\'t be picked; a loaded one stays', async () => {
	const { form } = await loaded();
	const i = form.add(LED_SECTION);
	form.change(LED_SECTION, 'name', 'X', i);
	form.change(LED_SECTION, 'sysfs', 'amber:gone', i);
	assert.equal(rows(form)[i].blocking, true);
	form.remove(LED_SECTION, i);
	form.change(LED_SECTION, 'name', 'Old one', 2); // its LED is gone; the row still saves
	assert.equal(rows(form)[2].blocking, false);
});

test('LEDs: without the plugin or devices, the form still loads; triggers fall back', async () => {
	const { form } = await loaded({ leds: notFound, devices: denied });
	assert.equal(form.context?.leds, undefined);
	assert.equal(form.context?.devices, undefined);
	assert.deepEqual(choices(form, 0, 'sysfs'), ['green:wan']); // the row's own value only
	assert.deepEqual(choices(form, 0, 'trigger'), ['none', 'default-on', 'heartbeat', 'timer', 'netdev']);
	assert.deepEqual(ledTriggers(undefined, 'x').map(c => c[1]), ['None (stays as set at start)', 'Always on', 'Heartbeat (blinks with the load)', 'Blink (timer)', 'Network device activity']);
	// names the LED script couldn't use are never offered
	assert.deepEqual(ledTriggers([{ name: 'a', triggers: ['none', '../x', 'a b', 'timer'] }], 'a').map(c => c[0]), ['none', 'timer']);
});

test('logging: the remote server\'s settings show once it has one, TCP\'s null byte with TCP; saved with General\'s edits', async () => {
	const { form, uci } = await loaded();
	const LOG = 2;
	const fields = () => form.state.sections[LOG].rows[0].fields.map(f => f.option);
	assert.deepEqual(fields(), ['log_size', 'log_file', 'conloglevel', 'log_ip']);
	assert.deepEqual(form.state.sections[LOG].rows[0].fields.find(f => f.option === 'conloglevel')?.choices?.map(c => c[0]), ['', '8', '7', '6', '5', '4', '3', '2', '1']);
	form.change(LOG, 'log_ip', 'logs.example');
	assert.deepEqual(fields(), ['log_size', 'log_file', 'conloglevel', 'log_ip', 'log_remote', 'log_port', 'log_proto', 'log_hostname', 'log_prefix']);
	form.change(LOG, 'log_proto', 'tcp');
	assert.ok(fields().includes('log_trailer_null'));
	form.change(LOG, 'log_port', '080');
	form.change(LOG, 'log_file', 'tmp/x');
	form.change(LOG, 'log_prefix', 'a\nb');
	for (const o of ['log_port', 'log_file', 'log_prefix']) form.blur(LOG, o);
	assert.deepEqual(Object.keys(form.state.sections[LOG].rows[0].errors).sort(), ['log_file', 'log_port', 'log_prefix']);
	form.change(LOG, 'log_port', '6514');
	form.change(LOG, 'log_file', '/tmp/system.log');
	form.change(LOG, 'log_prefix', 'router');
	form.change(LOG, 'log_trailer_null', '1');
	form.change(LOG, 'conloglevel', '5');
	form.change(0, 'hostname', 'router');
	assert.ok(await form.save(), form.state.saveError ?? '');
	assert.deepEqual(Object.fromEntries((await uci.changes()).system.map(c => [c[2], c[3]])), {
		hostname: 'router', log_file: '/tmp/system.log', conloglevel: '5', log_ip: 'logs.example', log_port: '6514', log_proto: 'tcp', log_trailer_null: '1', log_prefix: 'router',
	});
	// no server again: its settings stay as they are, hidden
	form.change(LOG, 'log_ip', '');
	assert.deepEqual(fields(), ['log_size', 'log_file', 'conloglevel', 'log_ip']);
});

test('reboot: called once; no answer counts as done, a refusal doesn\'t', async () => {
	let calls = 0;
	const r = endpoint(c => (c.object === 'system' && c.method === 'reboot' ? (calls++, { result: [0] }) : undefined));
	await reboot(r.ubus);
	assert.equal(calls, 1);
	r.down = true;
	await reboot(r.ubus); // the router went down before answering
	const refused = endpoint(() => denied);
	await assert.rejects(reboot(refused.ubus), (e: any) => {
		assert.equal(rebootError(e), 'not allowed for this account');
		return true;
	});
	await assert.rejects(reboot(endpoint(() => notFound).ubus), (e: any) => rebootError(e) === 'the router has no reboot call');
});

test('restart: sending, then restarting; a failed call says why and can be asked again; a session gone expires', async () => {
	let expired = 0;
	let fail: unknown;
	const a = new RestartAction(async () => {
		if (fail) throw fail;
	}, rebootError, () => expired++);
	const phases: string[] = [];
	a.subscribe(s => phases.push(s.phase));
	fail = new UbusError('status', 6, 'Permission denied');
	await a.run();
	assert.deepEqual(a.state, { phase: 'idle', error: 'not allowed for this account' });
	fail = new UbusError('rpc', -32002, 'Access denied');
	await a.run();
	assert.equal(expired, 1);
	fail = undefined;
	await a.run();
	assert.equal(a.state.phase, 'restarting');
	await a.run(); // under way: not again
	a.done();
	assert.deepEqual(phases, ['sending', 'idle', 'idle', 'sending', 'idle', 'sending', 'restarting', 'idle']);
});

test('restart and LED words', () => {
	const own = { phase: 'confirming', deadline: 0, own: true, unreachable: false } as const;
	assert.equal(restartQuestion(TERMINAL_CLIENT, 2, own).detail,
		'Everything connected to it, sewr included, loses the connection for a minute or two; signed-in sessions end. Your 2 unapplied changes are lost: they\'re kept only until the router restarts. The waiting apply\'s changes will be kept: confirm or undo it first.');
	// another session's (no Undo here): waited for
	assert.match(restartQuestion(TERMINAL_CLIENT, 0, { ...own, own: false }).detail, / The waiting apply's changes will be kept: wait for it to be confirmed or undone first\.$/);
	assert.match(restartQuestion(TERMINAL_CLIENT, 0, { ...own, own: false, keep: 'offered', token: 't' }).detail, /wait for it to be confirmed or undone first\.$/);
	// still being applied: not yet waiting
	const applying = restartQuestion(TERMINAL_CLIENT, 0, { phase: 'applying' }).detail;
	assert.match(applying, / The changes being applied will be kept: let the apply finish, then confirm or undo it first\.$/);
	assert.doesNotMatch(applying, /waiting apply/);
	for (const a of [{ phase: 'idle' }, { phase: 'applied' }] as const) assert.doesNotMatch(restartQuestion(TERMINAL_CLIENT, 0, a).detail, /apply/);
	assert.match(restartingText(WEB_CLIENT), /^The router is restarting\. This page waits/);
	assert.equal(ledNote([{ name: 'x', triggers: [] }], 0), undefined);
	assert.equal(ledNote([], 0), 'This router reports no LEDs, so none can be added.');
	assert.equal(ledNote(undefined, 1), 'The router\'s LEDs couldn\'t be listed: LED entries keep their LED, and new ones can\'t be added.');
});
