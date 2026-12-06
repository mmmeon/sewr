// Processes as sewr's own definition (docs/extensions.md, step 8 item 9;
// core/src/built-in-defs.ts PROCESSES): what the code page it replaced was
// tested for (its loader's call, %CPU over two polls, the counts, kernel
// threads hidden, the filter, the sort, End and Kill offered or not, the
// kill's params, the questions, the strong one forced), now through the
// definition as the shells show it (PluginPageData, rowButtonsView: as
// both clients draw it), sewr-monitor's processes reply read by
// processRows and kill's params typed by its types (pid an int).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { accessKey } from '../src/client.ts';
import { BUILT_IN_DEFINITIONS, builtInChecks, builtInPolled, checkBuiltIns, processRows } from '../src/built-in-defs.ts';
import { processesNeeds } from '../src/page-access.ts';
import { PAGES } from '../src/pages.ts';
import { type Block, pluginPageChecks, type Row } from '../src/plugin-page.ts';
import { parseProcesses } from '../src/processes.ts';
import { cellText, PluginPageData, rowButtonsView, rowSeverity, sourceErrorText } from '../src/views/plugin-page.ts';
import { denied, endpoint } from './router.ts';
import { unkeyed } from './ext-helpers.ts';

type Table = Extract<Block, { type: 'table' }>;
type Values = Extract<Block, { type: 'values' }>;
const built = () => checkBuiltIns().find(b => b.info.path === '/processes')!;
const flush = async () => {
	for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r));
};

const p = (pid: number, comm: string, x: Record<string, unknown> = {}) => ({
	pid, uid: 0, comm, state: 'S', ppid: 1, flags: 4194560, utime: 0, stime: 0, start: String(pid * 10), rss: 4096, cmd: `/usr/sbin/${comm}`, ...x,
});
// a router's reply: init (pid 1), rpcd itself, uhttpd (the router runs on
// it), two of a user's, a kernel thread
const reply = (cpu: number, ticks: Record<number, number> = {}) => ({
	self: 310, cpu: `cpu  ${cpu} 0 0 1000 0 0 0 0`, truncated: false,
	users: [{ uid: 0, name: 'root' }, { uid: 81, name: 'ubus' }, { uid: 453, name: 'dnsmasq' }],
	processes: [
		p(1, 'procd', { cmd: '/sbin/procd', utime: ticks[1] ?? 0 }),
		p(310, 'rpcd', { cmd: '/sbin/rpcd -s /var/run/ubus/ubus.sock -t 30', utime: ticks[310] ?? 0 }),
		p(388, 'uhttpd', { uid: 81, cmd: '/usr/sbin/uhttpd -f -h /www', utime: ticks[388] ?? 0, rss: 425 * 4096 }),
		p(1503, 'dnsmasq', { uid: 453, cmd: '/usr/sbin/dnsmasq -C /var/etc/dnsmasq.conf', utime: ticks[1503] ?? 0, rss: 2 * 1024 * 1024 }),
		p(500, 'sleep', { cmd: 'sleep 600', utime: ticks[500] ?? 0 }),
		p(7, 'kworker/0:1', { ppid: 2, flags: 69238880, cmd: '', rss: 0, state: 'I', utime: ticks[7] ?? 0 }),
	],
});
// 400 ticks of all CPUs apart: dnsmasq used 300 (75 %), sleep 20 (5 %)
const FIRST = reply(0), SECOND = reply(400, { 1503: 300, 500: 20 });

function pageData(handle: (c: { method: string; params: any }) => object | undefined = () => undefined, access?: Map<string, boolean>) {
	const { page } = built();
	let n = 0, now = 1000;
	const killed: Record<string, unknown>[] = [];
	const r = endpoint(c => {
		if (c.object !== 'sewr-monitor') return undefined;
		const own = handle(c);
		if (own) return own;
		if (c.method === 'processes') return { result: [0, n++ ? SECOND : FIRST] };
		if (c.method === 'kill') return (killed.push({ ...c.params }), { result: [0, { killed: true, pid: c.params.pid, signal: c.params.signal }] });
		return undefined;
	});
	let expired = 0;
	const d = new PluginPageData(r.ubus, page, access ?? new Map(pluginPageChecks(page).map(c => [accessKey(c), true])), undefined, { now: () => now });
	d.on = { ...d.on, expired: () => void expired++ };
	const t = page.blocks.find((b): b is Table => b.type === 'table')!;
	const values = page.blocks.find((b): b is Values => b.type === 'values')!;
	// two polls a poll apart
	const twice = async () => {
		await d.load();
		now += 5;
		await d.load();
	};
	return { page, d, r, t, values, killed, twice, expired: () => expired };
}
const col = (t: Table, label: string) => t.columns.find(c => c.label === label)!;
const shown = (d: PluginPageData, t: Table) => d.tableOf(t, d.rows('processes')!).rows;
const texts = (t: Table, rows: Row[], label: string) => rows.map(x => cellText(col(t, label), x).main);
const byPid = (d: PluginPageData, pid: number) => d.rows('processes')!.find(x => x.pid === String(pid))!;
const buttons = (d: PluginPageData, t: Table, pid: number) => rowButtonsView(d, t.rowActions, { values: byPid(d, pid) }, t.columns).buttons;

test('Processes: sewr\'s own definition, the rule 4 fixture at the built-in page\'s place, title and access', () => {
	const b = built();
	const info = PAGES.find(x => x.path === '/processes')!;
	assert.equal(b.info, info);
	assert.deepEqual([b.page.id, b.page.title, b.page.group, b.page.path], ['sewr-processes', 'Processes', 'Status', '/processes']);
	assert.equal(info.needs, processesNeeds, 'the code page\'s access: processes to read, kill to end one');
	assert.deepEqual(builtInChecks([b]).map(c => `${c.object} ${c.function}`), ['sewr-monitor processes', 'sewr-monitor kill']);
	const def = BUILT_IN_DEFINITIONS.find(x => x.path === '/processes')!;
	assert.equal(def.rows?.processes, processRows);
	// (pid an int, its types say; start a string)
	assert.deepEqual(JSON.parse(JSON.stringify(def.definition)).actions.end.call.types, { pid: 'int' });
	// the fixture's table but for the filter's fields and the limit; its End
	// and Kill but for sewr-monitor's object, the start field (none where
	// the code page offered no kill) and one source to refresh
	const fixture = JSON.parse(readFileSync(new URL('./fixtures/rule4-processes.json', import.meta.url), 'utf8'));
	const json = unkeyed(def.definition);
	const table = fixture.contribute[0].blocks[2];
	// (why a row has no kill: a code in sewr's rows, the Command column's map words it)
	table.columns[5].sub.map = { self: '(answers sewr: not killed from here)', init: '(pid 1: not killed from here)' };
	assert.deepEqual(json.contribute[0].blocks[2], {
		...table, limit: 500, filter: { ...table.filter, fields: ['command', 'user', 'pid'] }, rowActions: ['end', 'kill', 'force_end', 'force_kill'],
	});
	for (const id of ['end', 'kill']) {
		const a = fixture.actions[id];
		assert.deepEqual(json.actions[id], {
			...a, call: { ...a.call, object: 'sewr-monitor', params: { ...a.call.params, start: { row: 'kill_start' } } }, refresh: ['processes'],
			// (Kill's question says procd may start it again, as the code page's;
			// its key sewr's own)
			confirm: { ...a.confirm, key: `sewr.${a.confirm.key}.confirm`, ...(id === 'kill' ? { text: `${a.confirm.text} A service procd watches may be started again.` } : {}) },
		});
	}
	// its counts from the rows, as the code page counted the list
	assert.deepEqual(json.contribute[0].blocks[0], { ...fixture.contribute[0].blocks[0], source: 'processes' });
	// every 5 s as the code page polled
	assert.equal(b.page.sources.get('processes')!.poll, 5);
	assert.equal(b.page.sources.get('processes')!.rows, processRows);
});

test('Processes: polled every 5 s, or at the client\'s interval when that is longer (the terminal\'s -i)', () => {
	const { page } = built();
	assert.equal(builtInPolled(page, 2000), page);
	assert.equal(builtInPolled(page, 60_000).sources.get('processes')!.poll, 60);
});

test('Processes: sewr-monitor processes, without asking procd\'s marks; the counts; the columns as the code page drew them', async () => {
	const { d, r, t, values, page } = pageData();
	d.start();
	await flush();
	assert.deepEqual(r.requests, [['sewr-monitor.processes']]);
	// the page's polls don't ask for procd's marks (a round trip to procd each)
	assert.deepEqual(r.bodies[0][0]?.params[3] ?? r.bodies[0].params[3], {});
	const counts = d.valuesRow(values, d.rows('processes')!)!;
	assert.deepEqual(values.items.map(i => cellText(i, counts).main), ['6', '1', 'all']);
	const rows = d.rows('processes')!;
	assert.deepEqual(texts(t, [byPid(d, 310)], 'Command'), ['/sbin/rpcd -s /var/run/ubus/ubus.sock -t 30']);
	assert.equal(cellText(col(t, 'Command'), byPid(d, 310)).sub, '(answers sewr: not killed from here)');
	assert.equal(cellText(col(t, 'Command'), byPid(d, 7)).main, '[kworker/0:1]');
	assert.deepEqual(texts(t, [byPid(d, 1503)], 'User'), ['dnsmasq']);
	// (none for a kernel thread's 0: the clients draw it –, as the code page)
	assert.deepEqual(texts(t, [byPid(d, 1503), byPid(d, 7)], 'Memory'), ['2.00 MiB', undefined]);
	assert.equal(rows.length, 6);
	assert.equal(page.blocks[1].type, 'text');
	d.stop();
	// more than the router lists
	const more = pageData(c => (c.method === 'processes' ? { result: [0, { ...FIRST, truncated: true }] } : undefined));
	await more.d.load();
	assert.equal(cellText(more.values.items[2], more.d.valuesRow(more.values, more.d.rows('processes')!)!).main, 'first 1024');
});

test('Processes: %CPU of two polls, as parseProcesses works it out; none from the first; a row at 50 % or more marked', async () => {
	const { d, t } = pageData();
	await d.load();
	assert.ok(shown(d, t).every(x => x.cpu === undefined));
	assert.ok(texts(t, shown(d, t), 'CPU').every(x => x === undefined));
	d.stop();
	const two = pageData();
	await two.twice();
	const rows = two.d.looked(two.t, two.d.rows('processes')!);
	const want = parseProcesses(SECOND, parseProcesses(FIRST));
	assert.deepEqual(rows.map(x => [x.pid, x.cpu]), want.processes.map(x => [String(x.pid), x.cpu === undefined ? undefined : String(x.cpu)]));
	const v = shown(two.d, two.t);
	assert.deepEqual(v.slice(0, 2).map(x => [x.pid, cellText(col(two.t, 'CPU'), x).main]), [['1503', '75%'], ['500', '5%']]);
	assert.deepEqual(v.map(x => rowSeverity(two.t, x)), ['warning', ...v.slice(1).map(() => undefined)]);
	two.d.stop();
});

test('Processes: by CPU first, then by any column', async () => {
	const { d, t, twice } = pageData();
	await twice();
	assert.deepEqual(shown(d, t).map(x => x.pid).slice(0, 2), ['1503', '500']);
	d.chooseTable(t, { text: '', sort: { column: t.columns.indexOf(col(t, 'Memory')), descending: true } });
	assert.equal(shown(d, t)[0].pid, '1503');
	d.chooseTable(t, { text: '', sort: { column: t.columns.indexOf(col(t, 'PID')), descending: false } });
	assert.deepEqual(shown(d, t).map(x => x.pid), ['1', '310', '388', '500', '1503']);
	d.stop();
});

test('Processes: kernel threads hidden at first, shown when chosen', async () => {
	const { d, t } = pageData();
	await d.load();
	assert.equal(d.tableChoice(t).least, 'process');
	assert.ok(!shown(d, t).some(x => x.pid === '7'));
	assert.equal(t.least!.label, 'Kernel threads');
	d.chooseTable(t, { text: '', least: 'thread' });
	assert.ok(shown(d, t).some(x => x.pid === '7'));
	d.stop();
});

test('Processes: the filter, in the command, the user and the pid; not rpcd\'s note', async () => {
	const { d, t } = pageData();
	await d.load();
	const pids = (text: string) => {
		d.chooseTable(t, { text, least: 'process' });
		return shown(d, t).map(x => x.pid);
	};
	assert.deepEqual(pids('UHTTPD'), ['388']);
	assert.deepEqual(pids('ubus'), ['310', '388'], 'rpcd\'s command and uhttpd\'s user');
	assert.deepEqual(pids('1503'), ['1503']);
	assert.deepEqual(pids('answers'), []);
	d.stop();
});

test('Processes: End and Kill on a process, Force end and Force kill on what the router runs on, none on pid 1, rpcd itself or a kernel thread', async () => {
	const { d, t } = pageData();
	await d.load();
	const ids = (pid: number) => buttons(d, t, pid).map(b => b.label);
	assert.deepEqual(ids(1503), ['End', 'Kill']);
	assert.deepEqual(ids(500), ['End', 'Kill']);
	assert.deepEqual(ids(388), ['Force end', 'Force kill']);
	assert.deepEqual(ids(1), []);
	assert.deepEqual(ids(310), []);
	assert.deepEqual(ids(7), []);
	d.stop();
	// without kill's grant: the list alone
	const { page } = built();
	const no = pageData(undefined, new Map([[accessKey(pluginPageChecks(page)[0]), true], [accessKey(pluginPageChecks(page).find(c => c.function === 'kill')!), false]]));
	await no.d.load();
	assert.equal(no.d.rows('processes')!.length, 6);
	assert.deepEqual(buttons(no.d, no.t, 1503), []);
	no.d.stop();
});

test('Processes: the questions, naming the process; the strong one says what the router runs on it', async () => {
	const { d, t } = pageData();
	await d.load();
	const [end, kill] = buttons(d, t, 1503);
	assert.deepEqual(end.question, { ask: 'Send TERM to this process? It asks it to end. A service procd watches may be started again.', detail: '', label: 'End dnsmasq (1503)' });
	assert.deepEqual(kill.question, { ask: 'Send KILL to this process? It ends it at once, without a chance to clean up. A service procd watches may be started again.', detail: '', label: 'Kill dnsmasq (1503)' });
	const [force, forceKill] = buttons(d, t, 388);
	assert.equal(force.question!.label, 'Force end uhttpd (388)');
	// (strong: both clients draw it red; End and Kill are ordinary questions)
	assert.equal(force.question!.strong, true);
	assert.equal(forceKill.question!.strong, true);
	assert.equal(end.question!.strong, undefined);
	assert.equal(kill.question!.strong, undefined);
	assert.match(force.question!.ask, /^Send TERM to this process\? It asks it to end\. The router depends on this process\. /);
	assert.match(force.question!.ask, /If uhttpd doesn't come back, only SSH helps\.$/);
	assert.match(forceKill.question!.ask, /^Send KILL to this process\? It ends it at once/);
	d.stop();
});

test('Processes: the kill\'s params as the code page sent them (pid a number, start a string, forced for the strong one); the list loaded again', async () => {
	const { d, t, r, killed } = pageData();
	await d.load();
	await d.runRow('end', { values: byPid(d, 1503) }, t.rowValues);
	await d.runRow('kill', { values: byPid(d, 500) }, t.rowValues);
	await d.runRow('force_end', { values: byPid(d, 388) }, t.rowValues);
	await d.runRow('force_kill', { values: byPid(d, 388) }, t.rowValues);
	assert.deepEqual(killed, [
		{ pid: 1503, start: '15030', signal: 'TERM' },
		{ pid: 500, start: '5000', signal: 'KILL' },
		{ pid: 388, start: '3880', signal: 'TERM', force: true },
		{ pid: 388, start: '3880', signal: 'KILL', force: true },
	]);
	// each followed by the list (the code page didn't load it again)
	assert.equal(r.calls.filter(c => c === 'sewr-monitor.processes').length, 5);
	d.stop();
});

test('Processes: what came of a kill, on its row: sent, refused, the process gone, busy, without naming it (the row does)', async () => {
	let answer: object = { result: [0, { killed: true, pid: 1503, signal: 'TERM' }] };
	const { d, t } = pageData(c => (c.method === 'kill' ? answer : undefined));
	await d.load();
	const said = async () => {
		await d.runRow('end', { values: byPid(d, 1503) }, t.rowValues);
		return rowButtonsView(d, t.rowActions, { values: byPid(d, 1503) }, t.columns).said;
	};
	const no = (text: string) => ({ text, ok: false });
	assert.deepEqual(await said(), { text: 'TERM sent.', ok: true });
	answer = { result: [0, { refused: 'changed' }] };
	assert.deepEqual(await said(), no('Already ended, and its pid is another process\'s now'));
	answer = { result: [0, { refused: 'busy', what: 'command' }] };
	assert.deepEqual(await said(), no('Another kill is still running: try again'));
	answer = { result: [0, { refused: 'kernel' }] };
	assert.deepEqual(await said(), no('Its pid is a kernel thread\'s now: the router doesn\'t kill those'));
	answer = { result: [0, { refused: 'thread' }] };
	assert.deepEqual(await said(), no('Its pid is a thread\'s now: the router doesn\'t kill threads one by one'));
	answer = { result: [0, { refused: 'critical' }] };
	assert.deepEqual(await said(), no('Its pid is now a process the router depends on: it needs Force end or Force kill'));
	// (a refusal the page doesn't know: as any button's)
	answer = { result: [0, { refused: 'init' }] };
	assert.deepEqual(await said(), no('The router refused it (init)'));
	// a failed kill says the plugin's detail too
	answer = { result: [0, { killed: false, error: 'failed', detail: 'kill: (1503) - No such process' }] };
	assert.deepEqual(await said(), no('failed: kill: (1503) - No such process'));
	answer = { result: [0, { killed: false, error: 'exec_failed', detail: 'status 7' }] };
	assert.deepEqual(await said(), no('exec_failed: status 7'));
	// the process ended since the poll (the plugin's NOT_FOUND)
	answer = { result: [4] };
	assert.deepEqual(await said(), no('Already ended'));
	d.stop();
});

test('Processes: what came of a kill whose process the list loaded after it no longer has: said at the table, the process named, until the next button', async () => {
	let gone = false, answer: object = { result: [0, { killed: true, pid: 1503, signal: 'TERM' }] };
	const without = (r: ReturnType<typeof reply>) => ({ ...r, processes: r.processes.filter(x => x.pid !== 1503) });
	const { d, t } = pageData(c => (c.method === 'kill' ? (gone = true, answer) : c.method === 'processes' && gone ? { result: [0, without(FIRST)] } : undefined));
	await d.load();
	const row = byPid(d, 1503);
	assert.equal(d.tableSaid(t), undefined);
	await d.runRow('end', { values: row }, t.rowValues);
	// the row went with the list loaded again (refresh), what was said with it on the code page's row
	assert.equal(d.rows('processes')!.some(x => x.pid === '1503'), false);
	assert.deepEqual(d.tableSaid(t), { text: 'End dnsmasq (1503): TERM sent.', ok: true });
	// the process ended from outside: its row still listed, the kill's NOT_FOUND; said the same way, the button and the row first
	answer = { result: [4] };
	await d.runRow('end', { values: row }, t.rowValues);
	assert.deepEqual(d.tableSaid(t), { text: 'End dnsmasq (1503): Already ended', ok: false });
	// the next button, on a row still listed: said on its row, nothing at the table
	await d.runRow('end', { values: byPid(d, 500) }, t.rowValues);
	assert.equal(d.tableSaid(t), undefined);
	assert.deepEqual(rowButtonsView(d, t.rowActions, { values: byPid(d, 500) }, t.columns).said, { text: 'Already ended', ok: false });
	// a row the filter hides: at the table too
	d.chooseTable(t, { text: 'dnsmasq' });
	assert.deepEqual(d.tableSaid(t), { text: 'End sleep (500): Already ended', ok: false });
	d.stop();
});

test('Processes: none; why not; the session gone', async () => {
	const none = pageData(c => (c.method === 'processes' ? { result: [0, { ...FIRST, processes: [] }] } : undefined));
	await none.d.load();
	assert.deepEqual(none.d.rows('processes'), []);
	assert.equal(none.t.empty, 'No processes.');
	none.d.stop();
	const why = async (answer: object, text: RegExp) => {
		const x = pageData(c => (c.method === 'processes' ? answer : undefined));
		await x.d.load();
		const e = x.d.state.data.processes.error ?? '';
		assert.match(e, text);
		assert.match(sourceErrorText(e), /^Can't load this: /);
		x.d.stop();
	};
	await why({ result: [0, { refused: 'busy', what: 'limit' }] }, /busy/);
	await why({ result: [0, { error: 'failed', detail: 'no /proc' }] }, /^the router can't read it \(/);
	const gone = pageData(c => (c.method === 'processes' ? denied : undefined));
	await gone.d.load();
	assert.equal(gone.expired(), 1);
	gone.d.stop();
});
