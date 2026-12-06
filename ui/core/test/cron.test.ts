import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	cronCommandError, cronCommandNote, cronFieldError, cronLine, type CronLine, crontabText, describeSchedule, isCronUser, loadCronUsers, loadCrontab, parseCrontab,
	saveCrontab,
} from '../src/cron.ts';
import { CRON_NOTE, CRON_STEPS_HELP, cronDraftView, cronNote, CronTasks, cronUserLabel, keptLinesText, presetOf } from '../src/views/cron.ts';
import { endpoint } from './router.ts';

test('fields: what busybox crond reads as written', () => {
	const ok: [number, string][] = [
		[0, '*'], [0, '0'], [0, '59'], [0, '*/5'], [0, '0-30/10'], [0, '1,15,30'], [0, '05'], [1, '23'], [1, '8-18'], [2, '1'], [2, '31'],
		[3, '12'], [3, 'jan'], [3, 'JAN-mar'], [3, 'jun,dec'], [4, '0'], [4, '6'], [4, 'mon-fri'], [4, 'SUN'], [4, '1-5/2'],
		// a range from a higher value wraps around (busybox counts on past the top)
		[0, '30-10'], [1, '22-2'], [1, '22-2/2'], [3, 'nov-feb'], [4, 'fri-mon'],
	];
	for (const [i, s] of ok) assert.equal(cronFieldError(i, s), undefined, `${i} ${s}`);
	const bad: [number, string][] = [
		[0, ''], [0, '60'], [0, '1-70'], [0, '*/0'], [0, '*/100'], [0, '5/10'], [0, '1,,2'], [0, ','], [0, '-1'], [0, '1-2-3'],
		[0, 'jan'], [1, '24'], [2, '0'], [2, '32'], [3, '0'], [3, '13'], [3, 'january'], [4, '7'], [4, 'monday'], [0, '@reboot'], [0, '1;2'],
		[0, '$(x)'], [0, '1\n*'], [0, '* '], [0, '١'],
	];
	for (const [i, s] of bad) assert.notEqual(cronFieldError(i, s), undefined, `${i} ${JSON.stringify(s)}`);
});

test('commands: one line, no #, no control characters; % noted', () => {
	assert.equal(cronCommandError('/usr/bin/x --a "b c" > /tmp/log 2>&1'), undefined);
	assert.equal(cronCommandError('date +%Y-%m-%d'), undefined);
	assert.match(cronCommandNote('date +%Y')!, /passed to the shell as it is/);
	assert.equal(cronCommandNote('date'), undefined);
	assert.equal(cronCommandError('a\tb'), undefined);
	for (const bad of ['', '  ', 'a\nb', 'a\rb', 'curl http://x/#frag', 'echo a # comment', 'a\u0000b', 'a\u001bb', 'x'.repeat(4000)])
		assert.notEqual(cronCommandError(bad), undefined, JSON.stringify(bad));
});

test('parse: entries, disabled entries, comments, blank lines and lines crond would skip, kept as written', () => {
	const text = [
		'# backups', '17 * * * * /usr/bin/apk-upgradable-check cron', '#0 4 * * 1 /sbin/reboot', '', '  */5\t*  * * *   echo hi  ',
		'@reboot echo boot', 'PATH=/usr/bin', '61 * * * * echo bad', '* * * * echo five', '# just a comment with words in it',
	].join('\n') + '\n';
	const lines = parseCrontab(text);
	assert.deepEqual(lines.map(l => l.kind), ['comment', 'entry', 'entry', 'blank', 'entry', 'other', 'other', 'other', 'other', 'comment']);
	const e = lines[1];
	assert.ok(e.kind === 'entry');
	assert.deepEqual([e.fields, e.command, e.enabled], [['17', '*', '*', '*', '*'], '/usr/bin/apk-upgradable-check cron', true]);
	const off = lines[2];
	assert.ok(off.kind === 'entry' && !off.enabled && off.command === '/sbin/reboot');
	const spaced = lines[4];
	assert.ok(spaced.kind === 'entry' && spaced.command === 'echo hi' && spaced.fields[0] === '*/5');
	assert.equal(crontabText(lines), text); // nothing changes by reading it
	assert.equal(crontabText([]), '');
});

test('lines written for entries; a line break never gets into one', () => {
	assert.equal(cronLine({ fields: ['0', '4', '*', '*', '*'], command: ' /sbin/x ', enabled: true }), '0 4 * * * /sbin/x');
	assert.equal(cronLine({ fields: ['0', '4', '*', '*', '*'], command: '/sbin/x', enabled: false }), '#0 4 * * * /sbin/x');
	// what a line with an injected break parses to: not an entry, two lines
	const lines = parseCrontab('0 4 * * * echo a\n* * * * * reboot\n');
	assert.equal(lines.length, 2);
});

test('schedules in words', () => {
	const d = (s: string) => describeSchedule(s.split(' '));
	assert.equal(d('* * * * *'), 'every minute');
	assert.equal(d('*/5 * * * *'), 'every 5 minutes');
	assert.equal(d('17 * * * *'), 'hourly at :17');
	assert.equal(d('*/15 4 * * *'), 'every 15 minutes from 04:00 to 04:59');
	assert.equal(d('0 */6 * * *'), 'every 6 hours at :00');
	assert.equal(d('30 4 * * *'), 'daily at 04:30');
	assert.equal(d('0 4,16 * * *'), 'daily at 04:00, 16:00');
	assert.equal(d('0 4 * * 1'), 'at 04:00 on Monday');
	assert.equal(d('0 4 * * mon-fri'), 'at 04:00 on Monday to Friday');
	assert.equal(d('0 4 1 * *'), 'at 04:00 on day 1 of the month');
	assert.equal(d('0 4 1 jan *'), 'at 04:00 on day 1 of the month in January');
	assert.equal(d('0 4 1 * 0'), 'at 04:00 on day 1 of the month or on Sunday');
	assert.equal(d('1-5 2 * * *'), 'minute 1-5, hour 2');
	assert.equal(d('0 22-2 * nov-feb fri-mon'), 'minute 0, hour 22-2 in November to February on Friday to Monday');
});

test('load and save: the version sent, the new one kept; conflict and refusal said', async () => {
	let file = '17 * * * * /usr/bin/x\n';
	const r = endpoint(({ method, params }) => {
		if (method === 'crontab') return { result: [0, { text: file, version: `v${file.length}`, exists: true }] };
		if (params.version !== `v${file.length}`) return { result: [0, { refused: 'conflict' }] };
		file = params.text;
		return { result: [0, { changed: true, version: `v${file.length}`, restarted: true }] };
	});
	const tab = await loadCrontab(r.ubus);
	assert.equal(tab.lines.length, 1);
	const added: CronLine = { kind: 'entry', fields: ['0', '4', '*', '*', '*'], command: 'date +%F', enabled: true, raw: '0 4 * * * date +%F' };
	const saved = await saveCrontab(r.ubus, tab, [...tab.lines, added]);
	assert.equal(file, '17 * * * * /usr/bin/x\n0 4 * * * date +%F\n');
	assert.equal(saved.restarted, true);
	assert.equal(saved.crontab.version, `v${file.length}`);
	await assert.rejects(saveCrontab(r.ubus, tab, []), /changed on the router/); // the old version
	await assert.rejects(saveCrontab(endpoint(() => ({ result: [0, { refused: 'invalid_line', line: 2 }] })).ubus, tab, [...tab.lines, added]), /line 2: 0 4 \* \* \* date/);
	// UNKNOWN_ERROR can come after the file was written (cron's restart threw): not "as it was" (AUDIT A-22)
	await assert.rejects(saveCrontab(endpoint(() => ({ result: [9] })).ubus, tab, tab.lines), (e: Error) => /may have been written/.test(e.message) && !/as it was/.test(e.message));
	// a file the router won't read (not a file, too long): said, never an empty crontab to save over
	await assert.rejects(loadCrontab(endpoint(() => ({ result: [0, { refused: 'unreadable', max: 32768 }] })).ubus), /can't read/);
	const noRestart = await saveCrontab(endpoint(() => ({ result: [0, { changed: true, version: 'x', restarted: false }] })).ubus, tab, tab.lines);
	assert.equal(noRestart.restarted, false);
});

test('cron view: a task as written so far, the presets, the lines kept said', () => {
	let v = cronDraftView(['*/5', '', '*', '*', '*'], '', false);
	assert.deepEqual([v.bad, v.fields, v.command, v.schedule], [true, [undefined, undefined, undefined, undefined, undefined], undefined, CRON_STEPS_HELP()]);
	v = cronDraftView(['*/5', '', '*', '*', '*'], '', true);
	assert.deepEqual([v.fields[1], v.command], ['Required (* for every)', 'Enter a command']);
	v = cronDraftView(['0', '4', '*', '*', '1'], 'date +%F', false);
	assert.deepEqual([v.bad, v.schedule], [false, 'Runs at 04:00 on Monday.']);
	assert.match(v.note!, /%/);
	assert.equal(presetOf(['0', '4', '*', '*', '1']), '3', 'the preset\'s place');
	assert.equal(presetOf(['0', '5', '*', '*', '1']), undefined);
	const tab = (text: string) => ({ lines: parseCrontab(text), text, version: '1', exists: true });
	assert.equal(keptLinesText(tab('0 4 * * * date\n')), undefined);
	assert.equal(keptLinesText(tab('# hi\n0 4 * * * date\n')), 'One comment is kept as it is.');
	assert.equal(keptLinesText(tab('@reboot x\n# a\n# b\n')), '2 comments and one line this page can\'t read as a task (busybox crond may skip it) are kept as they are.');
	assert.equal(keptLinesText(tab('@reboot x\n')), 'One line this page can\'t read as a task (busybox crond may skip it) is kept as it is.');
});

test('CronTasks: tasks written in a draft and saved as it is then, switched off, removed by their ids; a conflict loads the file again', async () => {
	let file = '# keep\n17 * * * * /usr/bin/x\n';
	let restarted = true;
	const r = endpoint(({ method, params }) => {
		if (method === 'crontab') return { result: [0, { text: file, version: `v${file.length}`, exists: true }] };
		if (params.version !== `v${file.length}`) return { result: [0, { refused: 'conflict' }] };
		file = params.text;
		return { result: [0, { changed: true, version: `v${file.length}`, restarted }] };
	});
	let expired = 0;
	const t = new CronTasks(r.ubus, { expired: () => expired++ });
	t.start();
	await t.load();
	const [x] = t.tasks();
	assert.deepEqual([x.entry.command, x.index], ['/usr/bin/x', 1]);
	// a new task: errors once tried; saved from the draft as it is when Save is pressed
	t.write('new');
	assert.deepEqual(t.state.draft, { at: 'new', fields: ['0', '4', '*', '*', '*'], command: '', tried: false });
	assert.equal(await t.save(), false);
	assert.equal(t.draftView(t.state.draft!).command, 'Enter a command');
	t.setPreset('3');
	t.setField(0, ' 7');
	t.setCommand(' date ');
	assert.equal(await t.save(), true);
	assert.equal(file, '# keep\n17 * * * * /usr/bin/x\n7 4 * * 1 date\n');
	assert.deepEqual([t.state.result, t.state.draft], [{ ok: true, text: 'Task added.' }, undefined]);
	const [, d] = t.tasks();
	// the ids stay as tasks change and others go
	await t.toggle(x.id);
	assert.equal(file, '# keep\n#17 * * * * /usr/bin/x\n7 4 * * 1 date\n');
	assert.equal(t.state.result?.text, 'Task switched off.');
	restarted = false;
	t.write(x.id);
	t.setPreset('0');
	t.setCommand('/usr/bin/y');
	await t.save();
	assert.equal(file, '# keep\n#*/5 * * * * /usr/bin/y\n7 4 * * 1 date\n'); // still off
	assert.match(t.state.result!.text, /^Task saved\. Cron didn't restart/);
	await t.remove(x.id);
	assert.equal(file, '# keep\n7 4 * * 1 date\n');
	assert.deepEqual(t.tasks().map(k => k.id), [d.id]);
	// changed elsewhere: said, and loaded again
	file = '1 1 * * * other\n';
	assert.equal(await t.remove(d.id), false);
	assert.match(t.state.result!.text, /changed on the router/);
	assert.equal(t.state.tab?.text, file);
	assert.equal(t.state.busy, false);
	r.expired = true;
	t.write('new');
	t.setCommand('date');
	assert.equal(await t.save(), false);
	assert.equal(expired, 1);
});

test('CronTasks: loaded again under an open draft (another client changed the file), the draft stays with its task by its line, or goes, said', async () => {
	let file = '1 1 * * * a\n2 2 * * * b\n';
	const r = endpoint(({ method, params }) => {
		if (method === 'crontab') return { result: [0, { text: file, version: `v${file}` }] };
		if (params.version !== `v${file}`) return { result: [0, { refused: 'conflict' }] };
		file = params.text;
		return { result: [0, { changed: true, version: `v${file}`, restarted: true }] };
	});
	const t = new CronTasks(r.ubus);
	t.start();
	await t.load();
	const ids = () => t.tasks().map(x => [x.entry.command, x.id]);
	const [, b] = t.tasks();
	const before = ids();
	// a line added above b, elsewhere: Save finds the conflict, loads again
	t.write(b.id);
	t.setCommand('b2');
	file = '0 0 * * * new\n1 1 * * * a\n2 2 * * * b\n';
	assert.equal(await t.save(), false);
	assert.match(t.state.result!.text, /changed on the router/);
	// the tasks that are still there keep their ids; the draft is still b's
	assert.deepEqual(ids().filter(([c]) => c !== 'new'), before);
	assert.equal(t.state.draft?.at, b.id);
	assert.equal(await t.save(), true);
	assert.equal(file, '0 0 * * * new\n1 1 * * * a\n2 2 * * * b2\n');
	// a line removed above the task being written
	const [, a2, b2] = t.tasks();
	t.write(b2.id);
	t.setCommand('b3');
	file = '2 2 * * * b2\n';
	assert.equal(await t.save(), false);
	assert.equal(t.state.draft?.at, b2.id);
	assert.equal(await t.save(), true);
	assert.equal(file, '2 2 * * * b3\n');
	// the task itself gone (or changed) elsewhere: the draft goes, said
	t.write(t.tasks()[0].id);
	t.setCommand('x');
	file = '9 9 * * * other\n';
	assert.equal(await t.save(), false);
	assert.equal(t.state.draft, undefined);
	assert.match(t.state.result!.text, /changed on the router.*once more\. The task you were editing isn't there any more/);
	assert.equal(file, '9 9 * * * other\n');
	void a2;
});

// the users reply as the plugin makes it (the dev container's /etc/passwd,
// a crontab for root, and one left by a user that's gone)
const usersReply = {
	users: [
		{ name: 'root', uid: 0, crontab: true }, { name: 'daemon', uid: 1, crontab: false }, { name: 'ftp', uid: 55, crontab: false },
		{ name: 'network', uid: 101, crontab: false }, { name: 'nobody', uid: 65534, crontab: true }, { name: 'bad/name', uid: 3, crontab: false },
	],
	unknown: ['olduser', '../x'],
};

test('users: root first, those with a crontab, the rest; files with no user last; an older sewr: root only', async () => {
	assert.ok(isCronUser('root') && isCronUser('dnsmasq') && isCronUser('a.b-c_d'));
	for (const bad of ['', '.', '..', '../root', 'a/b', 'a b', '-x', 'x'.repeat(33), 'root\n']) assert.equal(isCronUser(bad), false, bad);
	const users = await loadCronUsers(endpoint(() => ({ result: [0, usersReply] })).ubus);
	assert.deepEqual(users.map(u => u.name), ['root', 'nobody', 'daemon', 'ftp', 'network', 'olduser']);
	assert.deepEqual(users.map(cronUserLabel), ['root', 'nobody', 'daemon (no crontab yet)', 'ftp (no crontab yet)', 'network (no crontab yet)', 'olduser (not in /etc/passwd: cron skips it)']);
	assert.deepEqual(await loadCronUsers(endpoint(() => ({ result: [3] })).ubus), [{ name: 'root', uid: 0, crontab: true }]);
	// as the dev container's sewr-cron answered (OpenWrt 25.12.5's /etc/passwd, through harness.uc)
	const recorded = {
		users: [
			{ name: 'root', uid: 0, crontab: true }, { name: 'daemon', uid: 1, crontab: false }, { name: 'ftp', uid: 55, crontab: false },
			{ name: 'network', uid: 101, crontab: false }, { name: 'nobody', uid: 65534, crontab: false }, { name: 'ntp', uid: 123, crontab: false },
			{ name: 'dnsmasq', uid: 453, crontab: false }, { name: 'logd', uid: 0, crontab: false }, { name: 'ubus', uid: 81, crontab: false },
		],
		unknown: [],
	};
	const real = await loadCronUsers(endpoint(() => ({ result: [0, recorded] })).ubus);
	assert.deepEqual(real.map(u => u.name), ['root', 'daemon', 'dnsmasq', 'ftp', 'logd', 'network', 'nobody', 'ntp', 'ubus']);
	assert.equal(cronUserLabel(real[4]), 'logd (uid 0: runs as root) (no crontab yet)');
	assert.deepEqual(cronNote('root'), [...CRON_NOTE]);
	assert.deepEqual(cronNote('nobody').slice(0, 2), ['Commands cron runs on a schedule, ', 'as nobody']);
	assert.match(cronNote('nobody')[2], /\/etc\/crontabs\/nobody/);
});

test('another user\'s crontab: the user sent (root\'s without one, as an older sewr takes it), a user gone said', async () => {
	const files: Record<string, string> = { root: '0 4 * * * date\n', nobody: '' };
	const seen: unknown[] = [];
	const r = endpoint(({ method, params }) => {
		seen.push([method, params.user]);
		if (method === 'users') return { result: [0, usersReply] };
		const u = params.user ?? 'root';
		if (!(u in files)) return { result: [4] };
		if (method === 'crontab') return { result: [0, { text: files[u], version: `v${files[u].length}`, exists: true }] };
		files[u] = params.text;
		return { result: [0, { changed: true, version: `v${files[u].length}`, restarted: true }] };
	});
	const t = new CronTasks(r.ubus);
	t.start();
	await t.loadUsers();
	await t.load();
	assert.equal(t.tasks().length, 1);
	await t.setUser('nobody');
	assert.equal(t.state.user, 'nobody');
	assert.equal(t.tasks().length, 0);
	t.write('new');
	t.setCommand('/usr/bin/true');
	assert.ok(await t.save());
	assert.equal(files.nobody, '0 4 * * * /usr/bin/true\n');
	assert.equal(files.root, '0 4 * * * date\n');
	await t.setUser('ftp'); // in /etc/passwd, but gone since: said
	assert.match(t.state.loadError ?? '', /no user ftp any more/);
	await t.setUser('root');
	assert.equal(t.tasks().length, 1);
	assert.deepEqual(seen, [['users', undefined], ['crontab', undefined], ['crontab', 'nobody'], ['set_crontab', 'nobody'], ['crontab', 'ftp'], ['crontab', undefined]]);
	await assert.rejects(loadCrontab(r.ubus, '../etc/shadow'), /Not a user name/);
});
