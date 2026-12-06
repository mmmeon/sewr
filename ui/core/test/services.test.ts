import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	actionRisk, isServiceName, newScriptRisk, loadRcLocal, loadServices, loadStartupOrder, ORDER_KEPT_NOTE, orderError, orderRisk, rcLocalErrors, rcLocalNote, rcLocalText, saveRcLocal,
	serviceAction, serviceActions, serviceOrderText, setServiceOrder, sortServices, useNewScript,
} from '../src/services.ts';
import { TERMINAL_CLIENT, WEB_CLIENT } from '../src/views/common.ts';
import {
	orderDraftView, orderView, RC_LOCAL_WORDS, RcLocalEditor, rcLocalView, serviceActionQuestion, ServiceActions, serviceStateView, StartupOrder,
} from '../src/views/services.ts';
import { endpoint } from './router.ts';

// rpcd's rc list in the dev container (trimmed)
const rc = {
	boot: { start: 10, stop: 90, enabled: true },
	cron: { start: 50, enabled: true, running: true },
	dnsmasq: { start: 19, enabled: true, running: false },
	uhttpd: { start: 50, enabled: true, running: true },
	umount: { stop: 90, enabled: true },
	'bad/name': { enabled: true },
};

test('services: the list by name; names rpcd wouldn\'t take dropped', async () => {
	const l = await loadServices(endpoint(() => ({ result: [0, rc] })).ubus);
	assert.deepEqual(l.map(s => s.name), ['boot', 'cron', 'dnsmasq', 'uhttpd', 'umount']);
	assert.deepEqual(l[1], { name: 'cron', start: 50, enabled: true, running: true });
	assert.deepEqual(l[4], { name: 'umount', stop: 90, enabled: true });
});

test('services: start, stop and restart only for procd services', async () => {
	const l = await loadServices(endpoint(() => ({ result: [0, rc] })).ubus);
	const by = (n: string) => serviceActions(l.find(s => s.name === n)!);
	assert.deepEqual(by('cron'), ['restart', 'reload', 'stop', 'disable']);
	assert.deepEqual(by('dnsmasq'), ['start', 'disable']);
	assert.deepEqual(by('umount'), ['disable']); // its stop unmounts the file systems
});

test('services: what asks first, and what asks strongly', () => {
	assert.deepEqual(actionRisk('cron', 'restart', WEB_CLIENT), { ask: false });
	assert.deepEqual(actionRisk('cron', 'start', WEB_CLIENT), { ask: false });
	assert.deepEqual(actionRisk('cron', 'enable', WEB_CLIENT), { ask: false });
	assert.equal(actionRisk('cron', 'stop', WEB_CLIENT).ask, true);
	assert.equal(actionRisk('cron', 'stop', WEB_CLIENT).strong, undefined);
	for (const [n, a] of [['uhttpd', 'stop'], ['uhttpd', 'restart'], ['rpcd', 'disable'], ['network', 'restart'], ['network', 'stop'], ['firewall', 'stop'],
		['firewall', 'disable'], ['dropbear', 'disable'], ['boot', 'disable'], ['umount', 'disable'], ['log', 'stop']] as const) {
		const r = actionRisk(n, a, WEB_CLIENT);
		assert.ok(r.ask && r.strong, `${n} ${a}`);
	}
	assert.match(actionRisk('uhttpd', 'stop', WEB_CLIENT).text!, /cuts this page/);
	assert.ok(actionRisk('dnsmasq', 'stop', WEB_CLIENT).ask && !actionRisk('dnsmasq', 'stop', WEB_CLIENT).strong);
	assert.match(actionRisk('dnsmasq', 'disable', WEB_CLIENT).text!, /when the router next starts/);
	assert.equal(actionRisk('uhttpd', 'start', WEB_CLIENT).ask, false);
});

test('services: names with / or .. never sent; no answer counts as done', async () => {
	for (const bad of ['../x', 'a/b', '..', '.', '', 'a b', 'x;reboot']) assert.equal(isServiceName(bad), false, bad);
	const r = endpoint(({ params }) => (params.name === 'cron' ? { result: [0] } : { result: [4] }));
	await assert.rejects(serviceAction(r.ubus, '../init.d/cron', 'restart'));
	assert.deepEqual(r.calls, []);
	assert.equal(await serviceAction(r.ubus, 'cron', 'restart'), 'done');
	assert.deepEqual(r.bodies[0][0].params[3], { name: 'cron', action: 'restart' });
	await assert.rejects(serviceAction(r.ubus, 'gone', 'restart'), (e: any) => e.code === 4);
	r.down = true;
	assert.equal(await serviceAction(r.ubus, 'uhttpd', 'restart'), 'no-answer');
});

test('services view: a script\'s state, the question in each client\'s words', async () => {
	const l = await loadServices(endpoint(() => ({ result: [0, rc] })).ubus);
	assert.deepEqual(serviceStateView(l[1]), { running: { text: 'running', label: 'running', tone: 'good' }, boot: 'starts at boot (50)', enabled: true, order: 'start 50' });
	assert.deepEqual(serviceStateView(l[4]), { boot: 'starts at boot', enabled: true, order: 'stop 90' });
	assert.equal(serviceStateView({ name: 'x', enabled: false, running: false }).boot, 'disabled');
	assert.equal(serviceActionQuestion('cron', 'restart', WEB_CLIENT), undefined);
	const q = serviceActionQuestion('uhttpd', 'stop', TERMINAL_CLIENT)!;
	assert.deepEqual([q.label, q.ask, q.strong], ['Stop uhttpd', 'Stop uhttpd now?', true]);
	assert.match(q.detail, /^sewr talks to the router through uhttpd: stopping it cuts sewr \(and LuCI\) off/);
});

test('ServiceActions: one at a time, what it did, then the list again; the session\'s end said', async () => {
	let answer: object = { result: [0] };
	const r = endpoint(() => answer);
	let loads = 0, expired = 0;
	const a = new ServiceActions(r.ubus, { expired: () => expired++, done: () => void loads++ });
	a.start();
	const run = a.run('cron', 'restart');
	assert.deepEqual(a.state.busy, { name: 'cron', action: 'restart' });
	await a.run('dnsmasq', 'stop'); // one at a time: not sent
	await run;
	assert.deepEqual([a.state.busy, a.state.result], [undefined, { ok: true, name: 'cron', text: 'cron restarted.' }]);
	assert.equal(loads, 1);
	answer = { result: [4] };
	await a.run('gone', 'start');
	assert.deepEqual(a.state.result, { ok: false, name: 'gone', text: 'Couldn\'t start gone: the router has no such script any more' });
	r.down = true;
	await a.run('uhttpd', 'restart');
	assert.match(a.state.result!.text, /^uhttpd: the router didn't answer in time/);
	r.down = false;
	r.expired = true;
	await a.run('cron', 'stop');
	assert.equal(expired, 1);
	assert.equal(a.getState().busy, undefined);
	assert.deepEqual(r.calls, ['rc.init', 'rc.init', 'rc.init']); // not the one while down, nor dnsmasq's while busy
	a.clear();
	assert.equal(a.state.result, undefined);
});

test('services: reload only for running procd services, asked where it matters; the order shown and sorted by', async () => {
	assert.deepEqual(serviceActions({ name: 'umount', stop: 90, enabled: true }), ['disable']); // a plain script's reload is a restart
	assert.deepEqual(serviceActions({ name: 'x', enabled: true, running: false }), ['start', 'disable']);
	assert.equal(actionRisk('cron', 'reload', WEB_CLIENT).ask, false);
	assert.equal(actionRisk('rpcd', 'reload', WEB_CLIENT).strong, true);
	assert.match(actionRisk('rpcd', 'reload', WEB_CLIENT).text!, /more open files/);
	// an apply under way: rpcd's reload or restart ends its rollback, as a reboot does
	const own = { phase: 'confirming', deadline: 0, own: true, unreachable: false } as const;
	for (const a of ['reload', 'restart'] as const) {
		assert.match(actionRisk('rpcd', a, WEB_CLIENT, own).text!, / The waiting apply's changes will be kept: confirm or undo it first\.$/, a);
		assert.match(actionRisk('rpcd', a, WEB_CLIENT, { ...own, own: false }).text!, /wait for it to be confirmed or undone first\.$/, a);
		assert.doesNotMatch(actionRisk('rpcd', a, WEB_CLIENT, { phase: 'idle' }).text!, /apply/, a);
		assert.match(serviceActionQuestion('rpcd', a, WEB_CLIENT, own)!.detail, /will be kept/, a);
	}
	assert.doesNotMatch(actionRisk('uhttpd', 'restart', WEB_CLIENT, own).text!, /apply/);
	for (const n of ['uhttpd', 'network', 'firewall']) assert.equal(actionRisk(n, 'reload', TERMINAL_CLIENT).strong, true, n);
	assert.deepEqual(actionRisk('dnsmasq', 'reload', WEB_CLIENT), { ask: true, text: 'dnsmasq reloads its settings as saved; what changed takes effect at once.' });
	const list = [{ name: 'b', start: 50, enabled: true }, { name: 'a', start: 95, stop: 5, enabled: true }, { name: 'c', enabled: false }, { name: 'aa', start: 50, enabled: true }];
	assert.deepEqual(sortServices(list, 'start').map(s => s.name), ['aa', 'b', 'a', 'c']);
	assert.deepEqual(sortServices(list, 'name').map(s => s.name), ['a', 'aa', 'b', 'c']);
	assert.equal(serviceOrderText(list[1]), 'start 95 · stop 05');
	assert.equal(serviceOrderText(list[2]), undefined);
	// the dev container's reply shape: rc list as recorded
	const r = endpoint(() => ({ result: [0, { cron: { start: 50, enabled: true, running: true }, done: { start: 95, enabled: true } }] }));
	await new ServiceActions(r.ubus, { expired: () => {}, done: () => {} }).run('cron', 'reload');
	assert.deepEqual(r.bodies.at(-1)[0].params.slice(1), ['rc', 'init', { name: 'cron', action: 'reload' }]);
});

// /etc/rc.local as the dev container has it (base-files')
const RC_LOCAL = '# Put your custom commands here that should be executed once\n# the system init finished. By default this file does nothing.\n\nexit 0\n';

test('rc.local: written as LuCI writes it; new lines with control characters refused; commands after exit said', () => {
	assert.equal(rcLocalText('  echo a\r\nexit 0  \n\n'), 'echo a\nexit 0\n');
	assert.equal(rcLocalText(''), '\n');
	assert.deepEqual(rcLocalErrors(`${RC_LOCAL}echo\tok`, RC_LOCAL), []);
	assert.deepEqual(rcLocalErrors('echo \x1b[31m\nexit 0', RC_LOCAL), [{ line: 1, error: 'No control characters (but tabs)' }]);
	assert.deepEqual(rcLocalErrors('x'.repeat(4097), ''), [{ line: 1, error: 'Too long (at most 4096 bytes a line)' }]);
	assert.equal(rcLocalNote(RC_LOCAL), undefined);
	assert.match(rcLocalNote(`${RC_LOCAL}echo late\n`)!, /^Line 4 exits: the commands after it never run/);
	assert.equal(rcLocalNote('exit 0\n# a comment\n'), undefined);
});

test('rc.local: loaded and saved with its version; a conflict, a refusal and an older sewr said', async () => {
	let file = RC_LOCAL;
	const sent: any[] = [];
	const r = endpoint(({ method, params }) => {
		if (method === 'rc_local') return { result: [0, { text: file, version: `v${file.length}`, exists: true, max: 32768 }] };
		sent.push(params);
		if (params.version !== `v${file.length}`) return { result: [0, { refused: 'conflict' }] };
		file = params.text;
		return { result: [0, { changed: true, version: `v${file.length}` }] };
	});
	const f = await loadRcLocal(r.ubus);
	assert.deepEqual({ ...f, text: undefined }, { text: undefined, version: `v${RC_LOCAL.length}`, exists: true, max: 32768 });
	const saved = await saveRcLocal(r.ubus, f, 'logger hi\r\nexit 0');
	assert.deepEqual(saved, { version: 'v17', text: 'logger hi\nexit 0\n' });
	assert.equal(file, 'logger hi\nexit 0\n');
	await assert.rejects(saveRcLocal(r.ubus, f, 'x'), /changed on the router/);
	await assert.rejects(saveRcLocal(endpoint(() => ({ result: [0, { refused: 'invalid_line', line: 1 }] })).ubus, f, 'x'), /line 1/);
	await assert.rejects(saveRcLocal(endpoint(() => ({ result: [2] })).ubus, f, 'x'), /at most 32 KiB/);
	assert.deepEqual(await loadRcLocal(endpoint(() => ({ result: [0, { refused: 'unreadable', max: 32768 }] })).ubus), { text: '', version: '', exists: true, max: 32768, unreadable: true });

	const e = new RcLocalEditor(r.ubus);
	e.start();
	await e.load();
	assert.equal(rcLocalView(e.state.file!, e.state.text).dirty, false);
	e.edit(`${e.state.text}\n`); // a line break more isn't a change
	assert.equal(rcLocalView(e.state.file!, e.state.text).dirty, false);
	await e.save();
	assert.equal(e.state.result?.text, RC_LOCAL_WORDS.unchanged);
	e.edit('echo \x01');
	await e.save(); // refused here: not sent
	assert.equal(sent.length, 2);
	e.edit('logger boot\nexit 0\n');
	await e.save();
	assert.deepEqual(e.state.result, { ok: true, text: RC_LOCAL_WORDS.saved });
	assert.equal(file, 'logger boot\nexit 0\n');
	file = 'changed elsewhere\n';
	e.edit('x');
	await e.save();
	assert.match(e.state.result!.text, /^Couldn't save: \/etc\/rc.local changed on the router/);
	const old = new RcLocalEditor(endpoint(() => ({ result: [3] })).ubus);
	old.start();
	await old.load();
	assert.match(old.state.loadError!, /older version/);
});

test('services: a NAME.apk-new beside a script is held, never acted on; the script pending', async () => {
	const l = await loadServices(endpoint(() => ({ result: [0, { ...rc, 'cron.apk-new': { start: 50, enabled: false, running: false }, 'lone.apk-new': { enabled: false } }] })).ubus);
	const by = (n: string) => l.find(s => s.name === n)!;
	assert.deepEqual(by('cron.apk-new'), { name: 'cron.apk-new', start: 50, enabled: false, running: false, held: 'cron' });
	assert.equal(by('cron').pending, true);
	assert.deepEqual(serviceActions(by('cron.apk-new')), []);
	assert.equal(serviceStateView(by('cron.apk-new')).boot, 'the package\'s new cron script, not in use');
	assert.equal(by('lone.apk-new').held, undefined); // no script of that name: an ordinary one
});

test('start order: what a typed number may be', () => {
	for (const ok of ['0', '07', '10', '99', ' 50 ']) assert.equal(orderError(ok), undefined, ok);
	for (const bad of ['', '100', '-1', '5.5', 'x', '1e1']) assert.equal(orderError(bad), 'A whole number from 0 to 99', bad);
	assert.match(orderError('8')!, /^Not 8 or 9: rpcd and LuCI read 08 and 09 back as 0/);
	assert.match(orderError('09')!, /^Not 8 or 9/);
});

test('start order: startup read; set_order and use_new_script sent and their refusals said', async () => {
	let answer: object = { result: [0, { scripts: { cron: { start_line: true, stop_line: false, package: { start: 50 } }, uhttpd: { start_line: true, stop_line: true, pending: true }, 'a/b': { start_line: true } } }] };
	const r = endpoint(() => answer);
	assert.deepEqual(await loadStartupOrder(r.ubus), { cron: { startLine: true, stopLine: false, package: { start: 50 } }, uhttpd: { startLine: true, stopLine: true, pending: true } });
	answer = { result: [0, { changed: true, enabled: true, package: { start: 50 } }] };
	assert.deepEqual(await setServiceOrder(r.ubus, 'cron', { start: 70 }), { changed: true, enabled: true, package: { start: 50 } });
	assert.deepEqual(r.bodies.at(-1)![0].params.slice(1), ['sewr-system', 'set_order', { name: 'cron', start: 70 }]);
	const calls = r.calls.length;
	await assert.rejects(setServiceOrder(r.ubus, 'cron', { start: 8 }), /Not 8 or 9/);
	await assert.rejects(setServiceOrder(r.ubus, 'cron', {}), /No number to set/);
	await assert.rejects(setServiceOrder(r.ubus, 'cron.apk-new', { start: 10 }));
	await assert.rejects(setServiceOrder(r.ubus, '../x', { start: 10 }));
	assert.equal(r.calls.length, calls); // none of these sent
	answer = { result: [0, { refused: 'unsupported', option: 'STOP' }] };
	await assert.rejects(setServiceOrder(r.ubus, 'cron', { stop: 10 }), /no plain STOP= line at its top/);
	answer = { result: [0, { refused: 'not_script' }] };
	await assert.rejects(setServiceOrder(r.ubus, 'cron', { stop: 10 }), /only a plain script that only root can change/);
	answer = { result: [0, { refused: 'too_big' }] };
	await assert.rejects(setServiceOrder(r.ubus, 'cron', { stop: 10 }), /over 1 MiB/);
	answer = { result: [9] };
	await assert.rejects(setServiceOrder(r.ubus, 'cron', { stop: 10 }), /Writing the script or its links failed/);
	answer = { result: [0, { enabled: true, kept: true, replaced: '/etc/sewr/init.d-replaced/uhttpd', start: 70, stop: 10 }] };
	assert.deepEqual(await useNewScript(r.ubus, 'uhttpd', true), { enabled: true, kept: true, replaced: '/etc/sewr/init.d-replaced/uhttpd', start: 70, stop: 10 });
	answer = { result: [0, { refused: 'unsupported', option: 'START' }] };
	await assert.rejects(useNewScript(r.ubus, 'uhttpd', false), /The START= line of the script or of the package's new one isn't a plain line/);
	await assert.rejects(useNewScript(r.ubus, 'uhttpd', true), /isn't a plain line at the top/);
	assert.deepEqual(r.bodies.at(-1)![0].params.slice(1), ['sewr-system', 'use_new_script', { name: 'uhttpd', keep_order: true }]);
	answer = { result: [4] };
	await assert.rejects(useNewScript(r.ubus, 'uhttpd', false), /No new script waits for uhttpd any more/);
});

test('start order: moving a boot or network script asks strongly; what is kept and lost said', () => {
	assert.deepEqual(orderRisk('cron', WEB_CLIENT), { ask: false });
	for (const n of ['network', 'boot', 'uhttpd', 'dropbear']) assert.equal(orderRisk(n, WEB_CLIENT).strong, true, n);
	assert.match(orderRisk('network', TERMINAL_CLIENT).text!, /sewr can't undo it/);
	assert.match(ORDER_KEPT_NOTE(), /package upgrade or reinstall keeps your edited script and puts the package's new one beside it \(\.apk-new\)/);
	assert.match(ORDER_KEPT_NOTE(), /A firmware upgrade and a reset bring back the package's order, unless the upgrade keeps all of \/etc's changed files \(sysupgrade -c\)\./);
});

test('start order view: what a script offers, the numbers typed checked, a line that can\'t change said', () => {
	const cron = { name: 'cron', start: 50, stop: 10, enabled: true };
	assert.deepEqual(orderView(cron, undefined), { editable: false });
	assert.deepEqual(orderView(cron, { startLine: false, stopLine: false }), { editable: false });
	assert.deepEqual(orderView({ ...cron, held: 'x' }, { startLine: true, stopLine: true }), { editable: false });
	const v = orderView(cron, { startLine: true, stopLine: false, package: { start: 60 }, pending: true });
	assert.equal(v.editable, true);
	assert.deepEqual(v.package, { text: 'Its order was changed here: the package\'s is start 60.', order: { start: 60 } });
	assert.equal(orderView(cron, { startLine: true, stopLine: true, package: { start: 60, stop: 5 } }).package?.text, 'Its order was changed here: the package\'s is start 60 and stop 05.');
	assert.equal(orderView(cron, { startLine: true, stopLine: true, package: { stop: 5 } }).package?.text, 'Its order was changed here: the package\'s is stop 05.');
	assert.match(v.pending!, /^The package has a newer cron script, not in use/);
	const o = { startLine: true, stopLine: false };
	const fixed = 'Its stop order (10) can\'t be changed here: the script has no plain STOP= line at its top, or sets it elsewhere too.';
	assert.deepEqual(orderDraftView(cron, o, { name: 'cron', start: '50', stop: 'x' }), { change: {}, ok: true, fixed }); // the stop line can't change: not read
	assert.deepEqual(orderDraftView(cron, o, { name: 'cron', start: ' 70 ', stop: '10' }), { change: { start: 70 }, ok: true, fixed });
	assert.equal(orderDraftView(cron, { startLine: true, stopLine: true }, { name: 'cron', start: '09', stop: '05' }).start?.slice(0, 10), 'Not 8 or 9');
	assert.deepEqual(orderDraftView(cron, { startLine: true, stopLine: true }, { name: 'cron', start: '50', stop: '05' }), { change: { stop: 5 }, ok: true });
	assert.equal(orderDraftView({ name: 'x', start: 50, enabled: true }, o, { name: 'x', start: '50', stop: '' }).fixed, undefined); // no stop number to speak of
	assert.deepEqual(newScriptRisk('cron', WEB_CLIENT), { ask: false });
	assert.equal(newScriptRisk('dropbear', WEB_CLIENT).strong, undefined);
	assert.match(newScriptRisk('uhttpd', TERMINAL_CLIENT).text!, /how sewr reaches it/);
});

test('StartupOrder: read, a new order saved, set back, the new script put in place; refusals said', async () => {
	let scripts: object = { cron: { start_line: true, stop_line: false }, uhttpd: { start_line: true, stop_line: true, pending: true } };
	let reply: object = { result: [0, { changed: true, enabled: true }] };
	const r = endpoint(({ method }) => (method === 'startup' ? { result: [0, { scripts }] } : reply));
	let loads = 0;
	const o = new StartupOrder(r.ubus, WEB_CLIENT, { expired: () => {}, done: () => void loads++ });
	o.start();
	await o.load();
	assert.deepEqual(o.state.orders?.cron, { startLine: true, stopLine: false });
	const cron = { name: 'cron', start: 50, enabled: true };
	o.edit(cron);
	assert.deepEqual(o.state.draft, { name: 'cron', start: '50', stop: '' });
	assert.equal(o.question(cron), undefined);
	await o.save(cron); // no change: nothing sent
	assert.deepEqual(o.state.result, { ok: true, name: 'cron', text: 'No change.' });
	assert.equal(o.state.draft, undefined);
	o.edit(cron);
	o.setStart('8');
	await o.save(cron); // wrong: not sent, the draft kept
	assert.ok(o.state.draft);
	assert.equal(r.calls.filter(c => c !== 'sewr-system.startup').length, 0);
	o.setStart('70');
	scripts = { cron: { start_line: true, stop_line: false, package: { start: 50 } }, uhttpd: { start_line: true, stop_line: true, pending: true } };
	const saving = o.save(cron);
	assert.deepEqual(o.state.busy, { name: 'cron', work: 'order' });
	await saving;
	assert.deepEqual(r.bodies.at(-2)![0].params.slice(1), ['sewr-system', 'set_order', { name: 'cron', start: 70 }]);
	assert.deepEqual(o.state.result, { ok: true, name: 'cron', text: 'Order set: cron takes its new place at the next boot.' });
	assert.deepEqual([o.state.draft, o.state.busy], [undefined, undefined]); // busy until read again
	assert.deepEqual(o.state.orders?.cron.package, { start: 50 });
	assert.equal(loads, 1);
	reply = { result: [0, { changed: true, enabled: false }] };
	o.edit({ name: 'uhttpd', start: 50, enabled: true });
	await o.setBack({ ...cron, start: 70 }); // a draft open: nothing else done
	o.cancel();
	await o.setBack({ ...cron, start: 70 });
	assert.deepEqual(r.bodies.at(-2)![0].params.slice(1), ['sewr-system', 'set_order', { name: 'cron', start: 50 }]);
	assert.equal(o.state.result?.text, 'Order set: cron is disabled, and takes its new place once it\'s enabled.');
	scripts = { cron: { start_line: true, stop_line: false }, lone: { start_line: true, stop_line: true, pending: true } };
	await o.load();
	reply = { result: [0, { enabled: true, kept: true, replaced: '/etc/sewr/init.d-replaced/lone', start: 50 }] };
	assert.equal(o.newScriptQuestion('lone'), undefined);
	await o.useNew('lone', true);
	assert.deepEqual(r.bodies.at(-2)![0].params.slice(1), ['sewr-system', 'use_new_script', { name: 'lone', keep_order: true }]);
	assert.equal(o.state.result?.text, 'The new lone script is in place, with your order. If it\'s running, it runs the old script until it or the router restarts. The script it replaced is kept at /etc/sewr/init.d-replaced/lone, readable by root only.');
	scripts = { lone: { start_line: true, stop_line: true, pending: true } };
	await o.load();
	reply = { result: [0, { refused: 'too_big' }] };
	await o.useNew('lone', false);
	assert.deepEqual(o.state.result, { ok: false, name: 'lone', text: 'Couldn\'t put the new lone script in place: The script is over 1 MiB: the router doesn\'t read or change one that big' });
	await o.useNew('cron', false); // no new script waits: not sent
	assert.equal(r.calls.filter(c => c === 'sewr-system.use_new_script').length, 2);
});

test('StartupOrder: what the router needs to come up is asked first; not confirmed, nothing is sent', async () => {
	let scripts: object = { network: { start_line: true, stop_line: true, pending: true }, cron: { start_line: true, stop_line: true } };
	const r = endpoint(({ method }) => (method === 'startup' ? { result: [0, { scripts }] } : { result: [0, { changed: true, enabled: true, kept: false }] }));
	const o = new StartupOrder(r.ubus, TERMINAL_CLIENT, { expired: () => {}, done: () => {} });
	o.start();
	await o.load();
	const network = { name: 'network', start: 20, stop: 90, enabled: true };
	o.edit(network);
	assert.equal(o.question(network), undefined); // nothing changed yet
	o.setStart('21');
	const q = o.question(network)!;
	assert.deepEqual([q.label, q.ask, q.strong], ['Change the order of network', 'Change the order of network now?', true]);
	assert.match(q.detail, /sewr can't undo it/);
	await o.save(network); // not confirmed: refused
	assert.equal(r.calls.filter(c => c === 'sewr-system.set_order').length, 0);
	assert.equal(o.state.draft?.start, '21');
	o.setStart('20');
	assert.equal(o.question(network), undefined); // back as it was: no change to ask about
	o.setStart('21');
	assert.deepEqual(o.question(network)!.change, { start: 21 });
	const asked = o.question(network)!.change;
	o.setStart('99'); // edited under the question: its yes doesn't save 99
	await o.save(network, asked);
	assert.equal(r.calls.filter(c => c === 'sewr-system.set_order').length, 0);
	o.setStart('21');
	await o.save(network, asked);
	assert.equal(r.calls.filter(c => c === 'sewr-system.set_order').length, 1);
	assert.deepEqual(r.bodies.find(b => b[0].params[2] === 'set_order')![0].params[3], { name: 'network', start: 21 });
	const u = o.newScriptQuestion('network')!;
	assert.deepEqual([u.label, u.strong], ['Use the new network script', false]);
	await o.useNew('network', true); // not confirmed: refused
	assert.equal(r.calls.filter(c => c === 'sewr-system.use_new_script').length, 0);
	await o.useNew('network', true, true);
	assert.equal(r.calls.filter(c => c === 'sewr-system.use_new_script').length, 1);
	// while a draft is open nothing else is done; a draft of a script startup no longer lists goes with the next read
	o.edit({ name: 'cron', start: 50, stop: 10, enabled: true });
	scripts = { network: { start_line: true, stop_line: true, pending: true } };
	await o.useNew('network', false, true); // a draft open: not done
	assert.equal(r.calls.filter(c => c === 'sewr-system.use_new_script').length, 1);
	await o.load();
	assert.equal(o.state.draft, undefined);
});
