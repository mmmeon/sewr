// Step 6a's widgets (docs/extensions.md, Widgets): a fixture package
// (fixtures/widgets.json) through the checker, and what each block does in
// core: tabs, a job's log as it comes, a download on a click, a QR code, a
// file edited with its own Save; the signal format, a form's textarea, the
// router's address in a button's call.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { accessKey, JobOutput, pollJob, takeJobOutput, Uci } from '../src/client.ts';
import { appendLog, emptyLog, newLog } from '../src/announce.ts';
import { pickedText } from '../../web/src/save-file.ts';
import { ActionPanels } from '../src/views/proto-actions.ts';
import { FormState } from '../src/form-state.ts';
import { validateField } from '../src/form.ts';
import { allBlocks, type Block, formatValue, pageAccess, pageShown, parseSource, pluginFormDef, pluginPageChecks, type PluginPage } from '../src/plugin-page.ts';
import { BINARY_MAX, callWith, CALL_MAX, FILE_MAX, fileBytesText, NOT_UTF8, readFile, readFileText, readFill, TEXT_MAX } from '../src/reply.ts';
import { describeChange } from '../src/change-text.ts';
import { buttonNotes, cellText, downloadView, FILE_CHANGED, FILE_NOT_YOURS, fileView, jobLogView, logOutcome, logText, pluginChart, PluginPageData, qrOf } from '../src/views/plugin-page.ts';
import { protoStatusView } from '../src/views/interfaces.ts';
import { denied, endpoint, type FakeCall, uciRouter } from './router.ts';
import { leftOut, menuPage, refused } from './ext-helpers.ts';

const TEXT = readFileSync(new URL('./fixtures/widgets.json', import.meta.url), 'utf8');
const page = () => menuPage('widgets.json', TEXT);

// the fixture with its page's blocks replaced, more shared entries beside
const withBlocks = (blocks: unknown[], more: { sources?: object; actions?: object } = {}) => {
	const d = JSON.parse(TEXT);
	d.contribute[0].blocks = blocks;
	delete d.contribute[0].form;
	Object.assign(d.sources, more.sources);
	Object.assign(d.actions, more.actions);
	return d;
};
const allowed = (p: PluginPage, deny: (key: string) => boolean = () => false) => new Map(pluginPageChecks(p).map(c => [accessKey(c), !deny(accessKey(c))]));
const flush = async () => {
	for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r));
};

// the plugin's answers, by method (a function of the call, or a value)
function plugin(methods: Record<string, unknown>) {
	const calls: FakeCall[] = [];
	const r = endpoint(c => {
		calls.push(c);
		const m = methods[c.method];
		if (m === undefined) return undefined;
		const x = typeof m === 'function' ? m(c) : m;
		return x === denied ? x : { result: [0, x] };
	});
	return Object.assign(r, { asked: calls });
}
const blockOf = <T extends Block['type']>(p: PluginPage, type: T) => allBlocks(p.blocks).find(b => b.type === type) as Extract<Block, { type: T }>;

const STATE = { signal: -67, join: 'WIFI:T:WPA;S:x;;' };
const pageData = (methods: Record<string, unknown>, opts = {}) => {
	const p = page();
	const r = plugin({ status: STATE, get_job: { job: null }, read_notes: { text: 'a\nb\n', version: 'v1' }, ...methods });
	const d = new PluginPageData(r.ubus, p, allowed(p), undefined, { host: '[fd00::1]', ...opts });
	return { p, r, d };
};

test('the fixture: every block known, nested in tabs, the form after them; what it uses asked of rpcd', () => {
	const p = page();
	assert.deepEqual(p.blocks.map(b => b.type), ['values', 'tabs', 'form']);
	assert.deepEqual(allBlocks(p.blocks).map(b => b.type), ['values', 'log', 'actions', 'file', 'download', 'download', 'qr', 'form']);
	assert.deepEqual([...p.sources.keys()].sort(), ['export', 'job', 'notes', 'public', 'state']);
	assert.deepEqual([...p.actions.keys()].sort(), ['backup', 'generate', 'run', 'stop', 'write']);
	assert.ok(pluginPageChecks(p).some(c => accessKey(c).includes('write_notes')));
});

test('checks: tabs, log, download, qr and file refuse faults; what\'s new elsewhere leaves out', () => {
	const refuse = (blocks: unknown[], why: RegExp, more = {}) => refused('widgets.json', withBlocks(blocks, more), why);
	refuse([{ type: 'tabs', tabs: [] }], /fewer than 1/);
	refuse([{ type: 'tabs', tabs: Array.from({ length: 9 }, (_, i) => ({ label: `T${i}`, blocks: [{ type: 'text', text: 'x' }] })) }], /more than 8/);
	refuse([{ type: 'tabs', tabs: [{ label: 'A', blocks: Array.from({ length: 13 }, () => ({ type: 'text', text: 'x' })) }, { label: 'B', blocks: Array.from({ length: 12 }, () => ({ type: 'text', text: 'x' })) }] }], /more than 24, those in its tabs counted/);
	refuse([{ type: 'log', source: 'state' }], /doesn't read a job/);
	refuse([{ type: 'values', source: 'job', items: [{ label: 'A', field: 'a' }] }], /reads a job, not rows/);
	refuse([{ type: 'qr', source: 'export', field: 'a' }], /reads a file, not rows/);
	refuse([{ type: 'download' }], /a source or an action, one of them/);
	refuse([{ type: 'download', source: 'export', action: 'backup' }], /not both/);
	refuse([{ type: 'download', action: 'run' }], /doesn't reply with a file/);
	for (const name of ['../x', '/etc/passwd', '.hidden', 'a/b', 'x‮', '', 'x'.repeat(65)]) refuse([{ type: 'download', source: 'export', name }], /not a file name/);
	refuse([{ type: 'file', read: 'state', write: 'write' }], /doesn't read a file/);
	refuse([{ type: 'file', read: 'notes', write: 'nope' }], /no action/);
	// never rpcd's file write, and no other object
	refused('widgets.json', withBlocks([{ type: 'file', read: 'notes', write: 'w' }], { actions: { w: { label: 'W', call: { object: 'file', method: 'write', params: { path: '/etc/x' } } } } }), /file write isn't allowed/);
	refuse([{ type: 'file', read: 'notes', write: 'w' }], /goes only to the definition's own object/, { actions: { w: { label: 'W', call: { object: 'other', method: 'w' } } } });
	refuse([{ type: 'file', read: 'notes', write: 'w' }], /text and version are the client's/, { actions: { w: { label: 'W', call: { object: 'widgets-sewr', method: 'w', params: { text: 'x' } } } } });
	refuse([{ type: 'file', read: 'notes', write: 'write' }, { type: 'actions', actions: ['write'] }], /only that block's Save makes it/);
	// a job's and a file's sources: the package's own plugin, what the client adds its own
	refused('widgets.json', withBlocks([{ type: 'text', text: 'x' }], { sources: { j: { object: 'other', method: 'get_job', parse: { as: 'job' } } } }), /only from the definition's own object/);
	refused('widgets.json', withBlocks([{ type: 'text', text: 'x' }], { sources: { j: { object: 'widgets-sewr', method: 'get_job', params: { offset: 1 }, parse: { as: 'job' } } } }), /client's to send/);
	refused('widgets.json', withBlocks([{ type: 'text', text: 'x' }], { sources: { f: { object: 'file', method: 'read', params: { path: '/etc/passwd' }, parse: { as: 'file' } } } }), /only from the definition's own object/);
	refused('widgets.json', withBlocks([{ type: 'text', text: 'x' }], { sources: { f: { object: 'widgets-sewr', method: 'read', parse: { as: 'file' }, poll: 5 } } }), /a file has no poll or then/);
	// tabs in a tab: left out, a later client may
	leftOut('widgets.json', withBlocks([{ type: 'tabs', tabs: [{ label: 'A', blocks: [{ type: 'tabs', tabs: [{ label: 'B', blocks: [{ type: 'text', text: 'x' }] }] }] }] }]), /tabs in a tab/);
	leftOut('widgets.json', withBlocks([{ type: 'gauge' }]), /unknown widget “gauge”/);
	leftOut('widgets.json', withBlocks([{ type: 'text', text: 'x' }, { type: 'values', source: 'y', items: [{ label: 'A', field: 'a' }] }], { sources: { y: { object: 'widgets-sewr', method: 'status', parse: { as: 'cbor' } } } }), /unknown parse\.as “cbor”/);
	// a panel on a download, a reply on a file's write, a file from a plain button: no user yet
	leftOut('widgets.json', withBlocks([{ type: 'download', action: 'p' }], { actions: { p: { label: 'P', reply: 'file', fields: [{ name: 'a', label: 'A', type: 'text' }], call: { object: 'widgets-sewr', method: 'p', params: { a: { field: 'a' } } } } } }), /a panel on a button outside an actions block/);
	leftOut('widgets.json', withBlocks([{ type: 'file', read: 'notes', write: 'w' }], { actions: { w: { label: 'W', reply: 'show', call: { object: 'widgets-sewr', method: 'w' } } } }), /a file block's Save that uses a reply/);
	leftOut('widgets.json', withBlocks([{ type: 'actions', actions: ['backup'] }]), /a button that makes a file outside a download block/);
});

test('textarea fields: a page\'s form only; file and binary refused where they mean nothing', () => {
	const form = (f: object) => {
		const d = JSON.parse(TEXT);
		d.contribute[0].form.sections[0].fields = [{ option: 'x', label: 'X', ...f }];
		return d;
	};
	refused('widgets.json', form({ type: 'text', file: true }), /file: only for a textarea/);
	refused('widgets.json', form({ type: 'textarea', binary: true }), /binary: only with file/);
	refused('widgets.json', form({ type: 'textarea', validate: 'host' }), /only for text and list/);
	const p = page();
	const def = pluginFormDef(p.form!, () => undefined, () => false);
	const motd = def.sections[0].fields.find(f => f.option === 'motd')!;
	assert.deepEqual([motd.type, motd.file, motd.raw], ['textarea', true, true]);
	const cert = def.sections[0].fields.find(f => f.option === 'cert')!;
	assert.equal(cert.binary, true);
	assert.equal(validateField(motd, 'line\nline\n'), undefined);
	assert.match(validateField(motd, 'x\u0007') ?? '', /Not plain text/);
	assert.match(validateField(motd, 'x'.repeat(TEXT_MAX + 1)) ?? '', /Longer than 32 KiB/);
	assert.equal(validateField(motd, 'x\u0007', 'x\u0007'), undefined, 'a loaded value stands');
	assert.equal(describeChange('widgets', ['set', 'main', 'motd', 'a\nb\n']), 'widgets.main.motd = 2 lines');
	assert.equal(describeChange('widgets', ['set', 'main', 'cert', 'A'.repeat(32768)]), 'widgets.main.cert = 32768 bytes');
});

test('the signal format; a value\'s empty on a page, a status value\'s sub', () => {
	assert.equal(formatValue('-67', 'signal'), '-67 dBm');
	assert.equal(formatValue('-67.4', 'signal'), '-67 dBm');
	assert.equal(formatValue('0', 'signal'), '–');
	assert.equal(formatValue('weak', 'signal'), 'weak');
	assert.equal(formatValue(undefined, 'signal'), '–');
	assert.deepEqual(cellText({ label: 'A', field: 'a', format: 'text', empty: 'None yet' }, {}), { main: 'None yet' });
	const p = { label: 'P', status: { rows: 'r', match: 'name', blocks: [{ type: 'values', items: [{ label: 'A', field: 'a', format: 'text', sub: { field: 'b', format: 'signal' } }] }] } } as never;
	const v = protoStatusView(p, 'x', { status: 'ok', data: { r: [{ name: 'x', a: 'up', b: -50 }] } });
	assert.deepEqual(v!.blocks[0], { type: 'values', items: [{ label: 'A', value: { text: 'up · -50 dBm' } }] });
});

test('the router\'s address in a button\'s call: as the client reaches it, without [ ]', async () => {
	const c = callWith({ object: 'x-sewr', method: 'm', params: { a: { host: true }, b: 'x' } }, { host: '[fd00::1]' });
	assert.deepEqual(c.params, { a: 'fd00::1', b: 'x' });
	const { d, r, p } = pageData({ make_backup: { data: 'AA==' } });
	d.start();
	await flush();
	await d.download(allBlocks(p.blocks).filter(b => b.type === 'download')[1] as never);
	assert.deepEqual(r.asked.find(x => x.method === 'make_backup')!.params, { address: 'fd00::1' });
	d.stop();
});

test('a page\'s form: a Generate fills the row, a computed field is worked out and never loaded with the page', async () => {
	const d = JSON.parse(TEXT);
	d.sources.pub = { object: 'widgets-sewr', method: 'get_public', params: { key: { row: 'key' } }, parse: { as: 'json' } };
	d.actions.gen = { label: 'Generate', reply: 'fill', call: { object: 'widgets-sewr', method: 'gen' } };
	d.contribute[0].form.sections[0].fields = [{ option: 'key', label: 'Key', type: 'text', generate: 'gen' }, { type: 'computed', name: 'pub', label: 'Public', source: 'pub', value: 'value' }];
	const p = menuPage('widgets.json', d);
	assert.ok(p.sources.has('pub') && p.actions.has('gen'));
	const r = plugin({ status: STATE, get_job: { job: null }, read_notes: { text: '' }, gen: { values: { key: 'abc' } }, get_public: (c: FakeCall) => ({ value: `pub-${c.params.key}` }) });
	const data = new PluginPageData(r.ubus, p, allowed(p));
	data.start();
	await flush();
	assert.ok(!r.asked.some(c => c.method === 'get_public'), 'not with the page');
	const def = pluginFormDef(p.form!, () => undefined, () => false, data.formCalls());
	const [key, pub] = def.sections[0].fields;
	const gen = key.generate as { values: (u: unknown, row: object) => Promise<object>; offered: (c?: unknown) => boolean };
	assert.equal(gen.offered(), true);
	assert.deepEqual(await gen.values(r.ubus, {}), { key: 'abc' });
	assert.equal(await pub.derive!.value(r.ubus, 'abc'), 'pub-abc');
	data.stop();
	const no = new PluginPageData(r.ubus, p, allowed(p, k => k.includes('gen')));
	assert.equal((pluginFormDef(p.form!, () => undefined, () => false, no.formCalls()).sections[0].fields[0].generate as typeof gen).offered(), false);
	// what it takes is a field of its list; not a button's
	d.contribute[0].form.sections[0].fields = [{ option: 'x', label: 'X', type: 'text' }, { type: 'computed', name: 'pub', label: 'Public', source: 'pub', value: 'value' }];
	refused('widgets.json', d, /worked out from key, which isn't a field here/);
	d.contribute[0].form.sections[0].fields = [{ option: 'key', label: 'Key', type: 'text' }];
	d.contribute[0].blocks.unshift({ type: 'values', source: 'pub', items: [{ label: 'A', field: 'a' }] });
	refused('widgets.json', d, /only a computed field uses it/);
});

test('tabs: only those with something for the session; the choice is the page\'s; a tab of nothing left out', () => {
	const p = page();
	const t = p.blocks.find(b => b.type === 'tabs') as Extract<Block, { type: 'tabs' }>;
	const r = plugin({});
	const d = new PluginPageData(r.ubus, p, allowed(p));
	assert.deepEqual(d.tabsOf(t).tabs.map(x => x.label), ['Job', 'Files', 'Code']);
	assert.equal(d.tabsOf(t).chosen, 0);
	d.start();
	d.chooseTab(t, 2);
	assert.deepEqual(d.tabsOf(t).blocks.map(b => b.type), ['qr']);
	d.stop();
	// a session that may call neither the job nor its buttons
	const no = new PluginPageData(r.ubus, p, allowed(p, k => /get_job|"run"|"stop"|\brun\b|\bstop\b/.test(k)));
	assert.deepEqual(no.tabsOf(t).tabs.map(x => x.label), ['Files', 'Code']);
	assert.equal(no.tabsOf(t).chosen, 1);
	// a page with only text in its tabs isn't offered
	const only = menuPage('widgets.json', withBlocks([{ type: 'tabs', tabs: [{ label: 'A', blocks: [{ type: 'text', text: 'x' }] }] }]));
	assert.equal(pageShown(only, pageAccess(only, allowed(only))), false);
	assert.equal(pageShown(p, pageAccess(p, allowed(p))), true);
	assert.equal(pageShown(p, pageAccess(p, new Map())), false);
});

test('a job\'s log: read from its offset, with the source\'s own params; a row only while it runs', async () => {
	const out = new JobOutput();
	const asked: object[] = [];
	const reply = (o: object) => async (a: object) => {
		asked.push(a);
		return o;
	};
	const read = (r: { job: { id: string } }) => r.job;
	await takeJobOutput(reply({ job: { id: 'a', running: true }, output: 'one\n', offset: 0, next: 4, size: 4 }), read, out);
	await takeJobOutput(reply({ job: { id: 'a', running: true }, output: 'two\n', offset: 4, next: 8, size: 20 }), read, out);
	assert.equal(out.text, 'one\ntwo\n');
	assert.equal(out.more, true);
	assert.deepEqual(asked[1], { id: 'a', offset: 4, generation: 0 });
	await takeJobOutput(reply({ job: { id: 'b', running: false }, output: 'new\n', offset: 0, next: 4, size: 4 }), read, out);
	assert.equal(out.text, 'new\n');
	assert.deepEqual({ ...parseSource({ as: 'job' }, { job: { id: 'a', running: true, started: 5 } })[0] }, { id: 'a', running: '1', started: '5' });
	assert.deepEqual(parseSource({ as: 'job' }, { job: { id: 'a', running: false } }), []);
	assert.deepEqual(parseSource({ as: 'job' }, { job: null }), []);
	assert.deepEqual(parseSource({ as: 'file' }, { text: 'x' }), []);
});

test('a job\'s log on a page: polled while it runs, its button busy, then its then; nothing in another request', async () => {
	let running = true, output = 'one\n';
	const { d, r } = pageData({
		get_job: (c: FakeCall) => ({ job: { id: 'j1', running, title: 'Job \u001b[31m', ...(running ? {} : { code: 3 }) }, output: output.slice(c.params.offset), offset: c.params.offset, next: output.length, size: output.length }),
	});
	d.start();
	await flush();
	const job = d.state.logs.job;
	assert.equal(job.job!.id, 'j1');
	assert.equal(job.job!.title, '(not plain text)');
	assert.equal(job.text, 'one\n');
	assert.equal(d.actionState('run').busy, true, 'a row while it runs');
	assert.equal(d.actionState('stop').missing, false);
	const state = () => r.asked.filter(c => c.method === 'status').length;
	const before = state();
	output += 'two\n';
	running = false;
	await d.load(['job']);
	await flush();
	assert.equal(d.state.logs.job.text, 'one\ntwo\n');
	assert.equal(logOutcome(d.state.logs.job.job!), 'Ended with exit status 3.');
	assert.equal(d.actionState('run').busy, false);
	assert.equal(d.actionState('stop').missing, true);
	assert.equal(state(), before + 1, 'its then loaded');
	d.stop();
	// the session's end: signed out, as any source
	let gone = 0;
	const x = pageData({ get_job: denied }, {});
	x.d.on = { expired: () => void gone++ };
	x.d.start();
	await flush();
	assert.equal(gone, 1);
	x.d.stop();
});

test('a job\'s log: no poll while the page isn\'t visible; held to its end', async () => {
	let visible = false;
	const listeners = new Set<() => void>();
	const { d, r } = pageData({ get_job: (c: FakeCall) => ({ job: { id: 'j', running: true }, output: `${'x'.repeat(300 * 1024)}\nlast\n`, offset: 0, next: 1, size: 1 }) }, {
		visibility: { visible: () => visible, subscribe: (f: () => void) => (listeners.add(f), () => listeners.delete(f)) },
	});
	d.start();
	await flush();
	assert.equal(r.calls.length, 0, 'nothing while hidden');
	visible = true;
	listeners.forEach(f => f());
	await flush();
	assert.ok(r.asked.some(c => c.method === 'get_job'));
	assert.ok(d.state.logs.job.text.length <= 256 * 1024);
	assert.ok(d.state.logs.job.text.endsWith('last\n'));
	assert.equal(d.state.logs.job.cut, true);
	d.stop();
});

test('logText: colour codes each a mark, a line written over shows its last, CR LF a line end', () => {
	assert.equal(logText('a\r\nb\n'), 'a\nb\n');
	assert.equal(logText('10%\r50%\r100%\ndone\n'), '100%\ndone\n');
	assert.equal(logText('\u001b[31mred\u001b[0m\n'), '�[31mred�[0m\n');
	assert.ok(!/[\u0000-\u0008\u000b-\u001f\u009b]/.test(logText('\u009b31m\u0007x\n')));
});

test('a download: nothing until a click; a source\'s or a button\'s; bytes as they came; names and errors', async () => {
	const { d, r, p } = pageData({
		get_report: { text: 'café\n', name: '../evil.html', notes: ['Made for you.'] },
		make_backup: () => ({ data: 'AAEC/wA=', name: 'back.bin' }),
	});
	d.start();
	await flush();
	assert.ok(!r.asked.some(c => c.method === 'get_report'), 'never with the page\'s loads');
	const [src, act] = allBlocks(p.blocks).filter(b => b.type === 'download') as Extract<Block, { type: 'download' }>[];
	const f = (await d.download(src))!;
	assert.equal(f.name, 'export.txt', 'a name that isn\'t a file name: the block\'s');
	assert.equal(Buffer.from(f.bytes).toString('utf8'), 'café\n');
	assert.deepEqual(d.state.downloads['/export'].said, [{ text: 'Made for you.' }]);
	d.closeDownload(src);
	assert.equal(d.state.downloads['/export'], undefined);
	const g = (await d.download(act))!;
	assert.equal(g.name, 'back.bin');
	assert.equal(Buffer.from(g.bytes).toString('hex'), '000102ff00');
	d.stop();
	assert.equal(readFile({ data: 'not base64!' }, 'x').ok, false);
	assert.equal(readFile({}, 'x').ok, false);
	assert.deepEqual(readFile({ error: 'No' }, 'x'), { ok: false, lines: ['No'] });
	assert.equal(readFile({ text: 'x'.repeat(FILE_MAX + 1) }, 'x').ok, false);
});

test('a QR code: the row\'s text, or what\'s said', () => {
	const b = { type: 'qr', source: 's', field: 'join', row: 'last', empty: 'Nothing.' } as const;
	assert.ok('matrix' in qrOf(b, [{ join: 'hello' }]));
	assert.deepEqual(qrOf(b, []), { say: 'Nothing.' });
	assert.deepEqual(qrOf(b, [{ join: 'x\u001b[0m' }]), { say: '(not plain text)' });
	assert.ok('say' in qrOf(b, [{ join: 'x'.repeat(4000) }]));
});

test('a file block: loaded with the page, written by its own Save with its version; a conflict keeps the edits', async () => {
	let version = 'v1';
	let conflictAs: object = { conflict: true };
	const { d, r, p } = pageData({
		read_notes: () => ({ text: 'a\r\nb\n', version }),
		write_notes: (c: FakeCall) => (c.params.version === version ? (version = 'v2', { version, notes: ['Written.'] }) : conflictAs),
	});
	const b = blockOf(p, 'file');
	d.start();
	await flush();
	assert.equal(d.state.files.notes.text, 'a\nb\n');
	assert.equal(d.state.files.notes.version, 'v1');
	await d.saveFile(b);
	assert.ok(!r.asked.some(c => c.method === 'write_notes'), 'nothing to save without edits');
	d.editFile('notes', 'a\nb\n');
	assert.equal(d.state.files.notes.edit, undefined, 'as loaded: no edits');
	d.editFile('notes', 'mine\n');
	await d.load(['notes']);
	assert.equal(d.state.files.notes.edit, 'mine\n', 'a load leaves edits');
	version = 'v9';
	await d.saveFile(b);
	assert.equal(d.state.files.notes.edit, 'mine\n');
	assert.deepEqual(d.state.files.notes.said, [{ text: FILE_CHANGED(), error: true }]);
	// the same said for an app plugin that answers by the error convention's refusal
	conflictAs = { refused: 'conflict' };
	d.editFile('notes', 'once more\n');
	await d.saveFile(b);
	assert.deepEqual(d.state.files.notes.said, [{ text: FILE_CHANGED(), error: true }]);
	// another refusal: said, never "saved"; the edits stay
	conflictAs = { refused: 'busy', what: 'command' };
	await d.saveFile(b);
	assert.deepEqual(d.state.files.notes.said, [{ text: 'Busy: try again when it has finished.', error: true }]);
	conflictAs = { refused: 'read_only' };
	await d.saveFile(b);
	assert.deepEqual(d.state.files.notes.said, [{ text: 'The router refused it (read_only)', error: true }]);
	assert.equal(d.state.files.notes.edit, 'once more\n');
	// the plugin's own words come first, as for every reply
	conflictAs = { refused: 'conflict', error: 'Someone else saved it.' };
	await d.saveFile(b);
	assert.deepEqual(d.state.files.notes.said, [{ text: 'Someone else saved it.', error: true }]);
	await d.loadFile('notes');
	assert.equal(d.state.files.notes.version, 'v9');
	assert.equal(d.state.files.notes.edit, undefined);
	d.editFile('notes', 'mine\n');
	await d.saveFile(b);
	await flush();
	assert.equal(d.state.files.notes.edit, undefined);
	assert.deepEqual(r.asked.filter(c => c.method === 'write_notes').at(-1)!.params, { text: 'mine\n', version: 'v9' });
	assert.equal(d.state.files.notes.said?.[0].text, 'Saved on the router.');
	d.stop();
});

test('a file block: what can\'t be edited isn\'t offered; what can\'t be sent isn\'t; an error from its plugin', async () => {
	const { d, p, r } = pageData({ read_notes: { text: 'x\u0000y' }, write_notes: { error: 'No' } });
	d.start();
	await flush();
	assert.equal(d.state.files.notes.text, undefined);
	assert.match(d.state.files.notes.error!, /Not plain text/);
	d.stop();
	const e = pageData({ write_notes: { error: 'No' } });
	const b = blockOf(p, 'file');
	e.d.start();
	await flush();
	e.d.editFile('notes', 'x');
	await e.d.saveFile(b);
	assert.deepEqual(e.d.state.files.notes.said, [{ text: 'No', error: true }]);
	assert.equal(e.d.state.files.notes.edit, 'x');
	e.d.editFile('notes', 'é'.repeat(TEXT_MAX));
	await e.d.saveFile(b);
	assert.match(e.d.state.files.notes.said![0].text, /Longer than/);
	e.d.fileIn('notes', { error: 'too big' });
	assert.deepEqual(e.d.state.files.notes.said, [{ text: 'too big', error: true }]);
	e.d.fileIn('notes', { text: '﻿z\r\n' });
	assert.equal(e.d.state.files.notes.edit, 'z\n');
	e.d.stop();
	assert.deepEqual(readFileText({ text: 'x', version: 'bad\nversion' }), { ok: true, text: 'x', notes: [] });
	assert.equal(e.r.asked.filter(c => c.method === 'write_notes').length, 1, 'only the first: nothing past its limits was sent');
	assert.equal(r.asked.filter(c => c.method === 'write_notes').length, 0, 'text that isn\'t plain has no Save');
	assert.ok(BINARY_MAX * 4 / 3 <= TEXT_MAX && CALL_MAX > TEXT_MAX);
});

// --- what the review found


test('a job\'s output held: at most LOG_KEEP bytes, with no line end to cut at too, in characters of several bytes', async () => {
	for (const output of ['x'.repeat(600 * 1024), '\r'.repeat(600 * 1024), 'é'.repeat(300 * 1024)]) {
		const { d } = pageData({ get_job: { job: { id: 'j', running: false }, output, offset: 0, next: 1, size: 1 } });
		d.start();
		await flush();
		const kept = d.state.logs.job.text;
		assert.ok(new TextEncoder().encode(kept).length <= 256 * 1024, String(kept.length));
		assert.ok(kept.length > 0);
		d.stop();
	}
});

test('logText is linear: a long run of carriage returns takes no time', () => {
	const t = performance.now();
	assert.equal(logText(`a${'\r'.repeat(128 * 1024)}b\n`), 'b\n');
	assert.ok(performance.now() - t < 500);
});

test('the output as it\'s announced: a cut start or a line written over isn\'t new text', () => {
	const big = Array.from({ length: 50 }, (_, i) => `line ${i}\n`).join('');
	const a = appendLog(emptyLog, big);
	const b = appendLog(a, `${big.slice(70)}next\n`);
	assert.equal(b.chunks.map(c => c.text).join(''), `${big.slice(70)}next\n`);
	assert.deepEqual(b.chunks.at(-1)!.text, 'next\n');
	assert.equal(b.chunks[0].key, a.chunks[0].key, 'what stayed keeps its key');
	const c = appendLog(appendLog(emptyLog, 'a\n10%'), 'a\n20%');
	assert.equal(c.chunks.map(x => x.text).join(''), 'a\n20%');
	assert.equal(c.chunks.at(-1)!.text, '20%');
	assert.equal(c.chunks[0].text, 'a\n');
});

test('a plugin that says there\'s more without moving isn\'t polled at once', async () => {
	const out = new JobOutput();
	const read = (r: { job: { id: string; running: boolean } }) => r.job;
	const stuck = { job: { id: 'a', running: false }, output: '', offset: 0, next: 0, size: 100 };
	await takeJobOutput(async () => stuck, read, out);
	assert.equal(out.more, false);
	let polls = 0;
	const p = pollJob(async o => {
		polls++;
		return takeJobOutput(async () => stuck, read, o);
	}, { state: () => {}, error: () => {}, expired: () => {}, ended: () => {} }, { intervalMs: 1000, errorText: String, passing: () => false });
	await p.poll();
	await new Promise(r => setTimeout(r, 30));
	p.stop();
	assert.equal(polls, 1);
});

test('while a job runs: every interval, at once while there\'s more', async () => {
	let polls = 0;
	const size = 8;
	const p = pollJob(async o => {
		polls++;
		const offset = o.next;
		return takeJobOutput(async () => ({ job: { id: 'a', running: true }, output: 'x', offset, next: offset + 1, size }), (r: { job: { id: string; running: boolean } }) => r.job, o);
	}, { state: () => {}, error: () => {}, expired: () => {}, ended: () => {} }, { intervalMs: 10_000, errorText: String, passing: () => false });
	await p.poll();
	await new Promise(r => setTimeout(r, 40));
	p.stop();
	assert.equal(polls, 8);
});

test('a job read that fails: said, and an optional one is nothing to say; a file the same; a lost request ends Loading', async () => {
	const failed = { error: { code: -32000, message: 'Object not found' } };
	const { d, r: j, p: wp } = pageData({});
	j.override = c => (c.method === 'get_job' ? failed : undefined);
	d.start();
	await flush();
	assert.ok(d.state.logs.job.error);
	const v = jobLogView(d, blockOf(wp, 'log'));
	assert.ok(v.error && !v.none, 'what failed, not "nothing has run yet"');
	d.stop();
	const opt = JSON.parse(TEXT);
	opt.sources.job.optional = true;
	opt.sources.notes.optional = true;
	const p = menuPage('widgets.json', opt);
	const r = endpoint(c => (c.method === 'status' ? { result: [0, STATE] } : { result: [4] }));
	const o = new PluginPageData(r.ubus, p, allowed(p));
	o.start();
	await flush();
	assert.equal(o.state.logs.job.error, undefined);
	assert.equal(o.state.files.notes.error, undefined);
	assert.equal(o.state.files.notes.text, '');
	o.stop();
	const lost = page();
	const e = endpoint(() => ({ result: [0, {}] }));
	e.down = true;
	const l = new PluginPageData(e.ubus, lost, allowed(lost));
	l.start();
	await flush();
	assert.ok(l.state.files.notes.error);
	l.stop();
});

test('a job the block can\'t say holds no button either', () => {
	assert.deepEqual(parseSource({ as: 'job' }, { job: { running: true } }), []);
	assert.deepEqual(parseSource({ as: 'job' }, { job: { id: 'a\u0007', running: true } }), []);
});

test('a file block: the write\'s version stands, what\'s typed during a save stays', async () => {
	const { d, r, p } = pageData({
		read_notes: () => ({ error: { code: -1, message: 'x' } }),
		write_notes: () => ({ version: 'v2' }),
	});
	const b = blockOf(p, 'file');
	d.start();
	await flush();
	r.override = c => (c.method === 'read_notes' ? { result: [0, { text: 'a\n', version: 'v1' }] } : undefined);
	await d.load(['notes']);
	d.editFile('notes', 'one');
	r.override = c => (c.method === 'read_notes' ? { result: [5] } : undefined);
	await d.saveFile(b);
	assert.equal(d.state.files.notes.version, 'v2', 'the reply\'s, though the reload failed');
	r.override = c => (c.method === 'read_notes' ? { result: [0, { text: 'one', version: 'v2' }] } : undefined);
	await d.loadAgain('notes');
	d.editFile('notes', 'two');
	r.onCall = c => {
		if (c.method === 'write_notes') d.editFile('notes', 'three');
	};
	const save = d.saveFile(b);
	await save;
	assert.equal(d.state.files.notes.edit, 'three', 'typed during the save');
	assert.equal(d.state.files.notes.text, 'two');
	d.stop();
});

test('text that came through a replacement character isn\'t offered', () => {
	assert.equal(readFileText({ text: 'caf�\n' }).ok, false);
});

test('checks: a file block\'s read takes no input; what never has rows isn\'t named for them', () => {
	const inputs = { i: { label: 'I', choices: [['a', 'A']] } };
	const withInput = withBlocks([{ type: 'file', read: 'r', write: 'write' }], { sources: { r: { object: 'widgets-sewr', method: 'read_x', params: { which: { input: 'i' } }, parse: { as: 'file' } } } });
	withInput.inputs = inputs;
	refused('widgets.json', withInput, /takes no input/);
	const computed = (blocks: unknown[], fields: unknown[]) => {
		const d = JSON.parse(TEXT);
		d.sources.pub = { object: 'widgets-sewr', method: 'get_public', params: { key: { row: 'key' } }, parse: { as: 'json' } };
		d.contribute[0].blocks = [...blocks, { type: 'form' }];
		d.contribute[0].form.sections[0].fields = fields;
		return d;
	};
	const fields = [{ option: 'key', label: 'Key', type: 'text' }, { type: 'computed', name: 'pub', label: 'Public', source: 'pub', value: 'value' }];
	refused('widgets.json', computed([{ type: 'table', source: 'pub', columns: [{ label: 'A', field: 'a' }] }], fields), /takes a form's value/);
	refused('widgets.json', computed([{ type: 'qr', source: 'pub', field: 'a' }], fields), /takes a form's value/);
	const file = JSON.parse(TEXT);
	file.actions.stop.needs = ['notes'];
	refused('widgets.json', file, /a file has no rows/);
	const busy = JSON.parse(TEXT);
	busy.actions.run.busyWhile = 'export';
	refused('widgets.json', busy, /a file has no rows/);
	const ro = JSON.parse(TEXT);
	ro.contribute[0].form.sections[0].readOnlyUnless = 'notes';
	refused('widgets.json', ro, /a file has no rows/);
	const from = JSON.parse(TEXT);
	from.contribute[0].form.sections[0].fields[0] = { option: 'name', label: 'N', type: 'select', choicesFrom: { source: 'export', value: 'a' } };
	refused('widgets.json', from, /a file has no rows/);
});

test('a source\'s download leaves another button\'s running alone', async () => {
	const { d, p, r } = pageData({ get_report: { text: 'x' } });
	const [src] = allBlocks(p.blocks).filter(b => b.type === 'download') as Extract<Block, { type: 'download' }>[];
	d.start();
	await flush();
	// a button pressed while the file is being made
	r.onCall = c => {
		if (c.method === 'get_report') (d as unknown as { patch: (x: object) => void }).patch({ running: 'run' });
	};
	await d.download(src);
	assert.equal(d.state.running, 'run');
	d.stop();
});

test('a form too long to send: refused at Save, whatever its fields passed', async () => {
	const u = uciRouter(Date.now, { widgets: [{ '.name': 'main', '.type': 'main', '.anonymous': false, name: 'x' }] });
	const p = page();
	const form = new FormState(new Uci(u.ubus), pluginFormDef(p.form!, () => undefined, () => false));
	await form.load();
	form.change(0, 'motd', 'a'.repeat(32000));
	form.change(0, 'cert', 'b'.repeat(32000));
	assert.equal(await form.save(), false);
	assert.match(form.state.saveError ?? '', /too long to send/i);
	assert.ok(!u.calls.includes('uci.set'));
	form.change(0, 'cert', '"'.repeat(31000));
	form.change(0, 'motd', '');
	assert.equal(await form.save(), false, 'as JSON: each quote takes two');
	form.change(0, 'cert', 'short\n');
	assert.equal(await form.save(), true);
});

test('a fill takes a textarea\'s lines, checked as the field checks them', () => {
	const f = { option: 'pem', label: 'PEM', type: 'textarea', raw: true } as const;
	const ok = readFill({ values: { pem: 'a\nb\n' } }, [f]);
	assert.ok(ok.ok && ok.fill.values.pem === 'a\nb\n');
	assert.equal(readFill({ values: { pem: 'a\u0007\n' } }, [f]).ok, false);
	assert.equal(readFill({ values: { name: 'a\nb' } }, [{ option: 'name', label: 'N', type: 'text' }]).ok, false);
});

test('a chart of negative values: the domain holds them', () => {
	const b: Extract<Block, { type: 'chart' }> = { type: 'chart', source: 's', x: 't', series: [{ field: 'v', label: 'V' }], format: 'signal', span: 3600 };
	const now = 10_000;
	const c = pluginChart(b, [{ t: String(now - 60), v: '-67' }, { t: String(now - 30), v: '-71' }], {}, now);
	const [lo, hi] = c.domain;
	assert.ok(lo <= -71 && hi >= -67 && hi < 0, String(c.domain));
	assert.ok(c.format(hi).endsWith('dBm') && c.format(lo).endsWith('dBm'));
	assert.deepEqual(pluginChart({ ...b, format: 'number' }, [{ t: String(now - 60), v: '-5' }, { t: String(now - 30), v: '20' }], {}, now).domain, [-10, 25]);
	assert.deepEqual(pluginChart({ ...b, format: 'number' }, [{ t: String(now - 60), v: '7' }], {}, now).domain, [0, 10]);
});

test('a QR code of a value the row cut isn\'t a code of part of it', () => {
	const b = { type: 'qr', source: 's', field: 'join', row: 'last' } as const;
	const [row] = parseSource({ as: 'json', path: [] }, { join: 'x'.repeat(2000) });
	assert.match(JSON.stringify(qrOf(b, [row])), /too long/i);
});

test('a status value\'s sub says its prefix, as a page\'s', () => {
	const p = { label: 'P', status: { rows: 'r', match: 'name', blocks: [{ type: 'values', items: [{ label: 'A', field: 'a', format: 'text', sub: { field: 'b', format: 'number', prefix: '±' } }] }] } } as never;
	const v = protoStatusView(p, 'x', { status: 'ok', data: { r: [{ name: 'x', a: 'up', b: 5 }] } });
	assert.deepEqual(v!.blocks[0], { type: 'values', items: [{ label: 'A', value: { text: 'up · ± 5' } }] });
});

test('the views: a log with its start gone says so, for that job only; a download and a Save say why they\'re off', async () => {
	let id = 'a';
	const { d, p, r } = pageData({ get_job: () => ({ job: { id, running: false }, output: 'x\n'.repeat(200 * 1024), offset: 0, next: 1, size: 1 }) });
	const log = blockOf(p, 'log');
	d.start();
	await flush();
	assert.ok(jobLogView(d, log).cut);
	assert.ok(new TextEncoder().encode(jobLogView(d, log).text).length <= 256 * 1024);
	id = 'b';
	r.override = c => (c.method === 'get_job' ? { result: [0, { job: { id, running: false }, output: 'y\n', offset: 0, next: 2, size: 2 }] } : undefined);
	await d.load(['job']);
	assert.equal(jobLogView(d, log).cut, undefined);
	d.stop();
	assert.deepEqual(buttonNotes({ busy: true, notes: ['Not now.'] }).map(x => x.text), ['Busy: try again when it has finished.', 'Not now.']);
	const def = JSON.parse(TEXT);
	def.actions.backup.needs = ['state'];
	def.actions.backup.unavailable = 'Nothing to back up.';
	def.actions.write.busyWhile = 'job';
	const q = menuPage('widgets.json', def);
	const x = plugin({ status: {}, get_job: { job: { id: 'j', running: true }, output: '', offset: 0, next: 0, size: 0 }, read_notes: { text: 'a' } });
	x.override = c => (c.method === 'status' ? { result: [0, []] } : undefined);
	const e = new PluginPageData(x.ubus, q, allowed(q));
	e.start();
	await flush();
	const down = (allBlocks(q.blocks).filter(b => b.type === 'download') as Extract<Block, { type: 'download' }>[])[1];
	const dv = downloadView(e, down);
	assert.equal(dv.disabled, true);
	assert.deepEqual(dv.said.map(s => s.text), ['Nothing to back up.']);
	assert.equal(dv.question?.ask, 'Make a backup now?');
	e.editFile('notes', 'b');
	const fv = fileView(e, blockOf(q, 'file'));
	assert.equal(fv.saveDisabled, true);
	assert.ok(fv.said.some(s => /Busy/.test(s.text)));
	assert.equal(fv.drop, 'Drop the edits');
	e.stop();
});

test('a read-only session: a file block\'s text, no Save, said; nothing it can\'t do offered', async () => {
	const p = page();
	const r = plugin({ status: STATE, get_job: { job: null }, read_notes: { text: 'a\n', version: 'v' } });
	const d = new PluginPageData(r.ubus, p, allowed(p, k => k.includes('write_notes')));
	d.start();
	await flush();
	const v = fileView(d, blockOf(p, 'file'));
	assert.deepEqual([v.writable, v.saying, v.shown], [false, FILE_NOT_YOURS(), true]);
	d.editFile('notes', 'x');
	await d.saveFile(blockOf(p, 'file'));
	assert.ok(!r.asked.some(c => c.method === 'write_notes'));
	d.stop();
});

test('what can\'t be sent isn\'t: past a call\'s limit in JSON, within the text\'s', async () => {
	const { d, p, r } = pageData({});
	d.start();
	await flush();
	d.editFile('notes', '"'.repeat(31 * 1024));
	await d.saveFile(blockOf(p, 'file'));
	assert.match(d.state.files.notes.said![0].text, /Too long to send/);
	assert.ok(!r.asked.some(c => c.method === 'write_notes'));
	d.stop();
});

test('a job gone hidden part way: its next poll isn\'t scheduled, coming back asks at once', async () => {
	let visible = true;
	const listeners = new Set<() => void>();
	const { d, r } = pageData({ get_job: { job: { id: 'j', running: true }, output: '', offset: 0, next: 0, size: 0 } }, {
		visibility: { visible: () => visible, subscribe: (f: () => void) => (listeners.add(f), () => listeners.delete(f)) },
	});
	d.start();
	await flush();
	const jobs = () => r.asked.filter(c => c.method === 'get_job').length;
	assert.equal(jobs(), 1);
	visible = false;
	listeners.forEach(f => f());
	await d.load(['job']);
	const hidden = jobs();
	await new Promise(res => setTimeout(res, 1100));
	assert.equal(jobs(), hidden, 'no poll while hidden');
	visible = true;
	listeners.forEach(f => f());
	await flush();
	assert.equal(jobs(), hidden + 1);
	d.stop();
});

test('{ host } through a page\'s button, a file\'s write and a panel', async () => {
	const def = JSON.parse(TEXT);
	def.actions.run.call.params = { from: { host: true } };
	def.actions.write.call.params = { from: { host: true } };
	const p = menuPage('widgets.json', def);
	const r = plugin({ status: STATE, get_job: { job: null }, read_notes: { text: '' }, run: {}, write_notes: {} });
	const d = new PluginPageData(r.ubus, p, allowed(p), undefined, { host: '[fd00::1]' });
	d.start();
	await flush();
	await d.run('run');
	assert.deepEqual(r.asked.find(c => c.method === 'run')!.params, { from: 'fd00::1' });
	d.editFile('notes', 'x');
	await d.saveFile(blockOf(p, 'file'));
	assert.deepEqual(r.asked.find(c => c.method === 'write_notes')!.params, { from: 'fd00::1', text: 'x' });
	d.stop();
});

test('a file\'s bytes as text: UTF-8 or refused, base64 for a binary field', () => {
	assert.deepEqual(fileBytesText(new TextEncoder().encode('café')), { text: 'café' });
	assert.deepEqual(fileBytesText(Uint8Array.of(0x63, 0xe9)), { error: NOT_UTF8() }, 'Latin-1');
	assert.deepEqual(fileBytesText(Uint8Array.of(0, 1, 0xff), true), { text: 'AAH/' });
	assert.ok(BINARY_MAX * 4 / 3 <= TEXT_MAX, 'its base64 fits a textarea');
});

test('Generate and a computed field through FormState: the row filled, the source asked once it settles', async () => {
	const def = JSON.parse(TEXT);
	def.sources.pub = { object: 'widgets-sewr', method: 'get_public', params: { key: { row: 'key' } }, parse: { as: 'json' } };
	def.actions.gen = { label: 'Generate', reply: 'fill', call: { object: 'widgets-sewr', method: 'gen' } };
	def.contribute[0].form.sections[0].fields = [{ option: 'key', label: 'Key', type: 'text', generate: 'gen' }, { type: 'computed', name: 'pub', label: 'Public', source: 'pub', value: 'value' }];
	const p = menuPage('widgets.json', def);
	const u = uciRouter(Date.now, { widgets: [{ '.name': 'main', '.type': 'main', '.anonymous': false }] });
	const asked: string[] = [];
	u.override = c => {
		if (c.method === 'gen') return { result: [0, { values: { key: 'abc' } }] };
		if (c.method === 'get_public') {
			asked.push(c.params.key);
			return { result: [0, { value: `pub-${c.params.key}` }] };
		}
		return undefined;
	};
	const data = new PluginPageData(u.ubus, p, allowed(p));
	const form = new FormState(new Uci(u.ubus), pluginFormDef(p.form!, () => undefined, () => false, data.formCalls()));
	await form.load();
	await form.generate(0, 'key', 0);
	form.change(0, 'key', 'abcd');
	form.change(0, 'key', 'abcde');
	await new Promise(res => setTimeout(res, 700));
	assert.deepEqual(asked, ['abcde'], 'one call for what settled');
});

// --- the second review

test('a chart with no point in its span keeps a domain it can draw', () => {
	const b: Extract<Block, { type: 'chart' }> = { type: 'chart', source: 's', x: 't', series: [{ field: 'v', label: 'V' }], format: 'bps', span: 3600 };
	const c = pluginChart(b, [{ t: '100', v: '5000' }], {}, 1_000_000);
	assert.deepEqual(c.domain, [0, 1]);
	assert.deepEqual(pluginChart(b, [], {}, 1_000_000).domain, [0, 1]);
});

test('a file read that fails: only a missing one is empty, a loaded file stays with its version, no Save over it', async () => {
	const failed = { result: [6] }, missing = { error: { code: -32000, message: 'Object not found' } };
	const opt = JSON.parse(TEXT);
	opt.sources.notes.optional = true;
	const p = menuPage('widgets.json', opt);
	const r = plugin({ status: STATE, get_job: { job: null }, read_notes: { text: 'real\n', version: 'v1' }, write_notes: { version: 'v2' } });
	const d = new PluginPageData(r.ubus, p, allowed(p));
	const b = blockOf(p, 'file');
	r.override = c => (c.method === 'read_notes' ? failed : undefined);
	d.start();
	await flush();
	assert.equal(d.state.files.notes.text, undefined, 'an error isn\'t an empty file, optional or not');
	assert.ok(d.state.files.notes.error);
	r.override = c => (c.method === 'read_notes' ? missing : undefined);
	await d.load(['notes']);
	assert.equal(d.state.files.notes.text, '', 'a missing one is');
	assert.equal(d.state.files.notes.error, undefined);
	r.override = undefined;
	await d.load(['notes']);
	assert.deepEqual([d.state.files.notes.text, d.state.files.notes.version], ['real\n', 'v1']);
	for (const bad of [failed, missing]) {
		r.override = c => (c.method === 'read_notes' ? bad : undefined);
		await d.load(['notes']);
		assert.deepEqual([d.state.files.notes.text, d.state.files.notes.version], ['real\n', 'v1'], 'never blanked');
		assert.ok(d.state.files.notes.error);
	}
	d.editFile('notes', 'typed');
	assert.equal(fileView(d, b).saveDisabled, true, 'no Save over a read that failed');
	await d.saveFile(b);
	assert.ok(!r.asked.some(c => c.method === 'write_notes'));
	r.override = undefined;
	await d.loadAgain('notes');
	assert.equal(d.state.files.notes.error, undefined, 'the read answered, edits or not');
	assert.equal(d.state.files.notes.edit, 'typed');
	assert.equal(fileView(d, b).saveDisabled, false);
	d.stop();
});

test('a lost request\'s error goes once the router answers, with edits held', async () => {
	const { d, r } = pageData({});
	d.start();
	await flush();
	d.editFile('notes', 'x');
	r.down = true;
	await d.load(['notes']);
	assert.ok(d.state.files.notes.error);
	r.down = false;
	await d.load(['notes']);
	assert.equal(d.state.files.notes.error, undefined);
	assert.equal(d.state.files.notes.edit, 'x');
	d.stop();
});

test('an optional job read that fails is no data: no old job, no button held', async () => {
	const def = JSON.parse(TEXT);
	def.sources.job.optional = true;
	const p = menuPage('widgets.json', def);
	const r = plugin({ status: STATE, get_job: { job: { id: 'j', running: true }, output: 'x\n', offset: 0, next: 2, size: 2 }, read_notes: { text: '' } });
	const d = new PluginPageData(r.ubus, p, allowed(p));
	d.start();
	await flush();
	assert.equal(d.actionState('run').busy, true);
	r.override = c => (c.method === 'get_job' ? { result: [7] } : undefined);
	await d.load(['job']);
	await flush();
	assert.equal(d.state.logs.job.job, undefined);
	assert.equal(d.state.logs.job.error, undefined);
	assert.equal(d.actionState('run').busy, false);
	d.stop();
});

test('a job\'s output: a reply without any says no more; an empty answer of a new job isn\'t progress', async () => {
	const out = new JobOutput();
	const read = (r: { job: { id: string; running: boolean } }) => r.job;
	await takeJobOutput(async () => ({ job: { id: 'a', running: true }, output: 'x', offset: 0, next: 1, size: 9 }), read, out);
	assert.equal(out.more, true);
	await takeJobOutput(async () => ({ job: { id: 'a', running: true } }), read, out);
	assert.equal(out.more, false);
	await takeJobOutput(async () => ({ job: { id: 'a', running: true }, output: 'y', offset: 1, next: 2, size: 9 }), read, out);
	await takeJobOutput(async () => ({ job: { id: 'b', running: false }, output: '', offset: 0, next: 0, size: 9 }), read, out);
	assert.equal(out.more, false, 'nothing came');
});

test('a start cut and a last line rewritten together announce only what\'s new; half a line isn\'t common', () => {
	const lines = Array.from({ length: 60 }, (_, i) => `line number ${i} of the output\n`).join('');
	const a = appendLog(appendLog(emptyLog, `${lines}10%`), `${lines}10%`);
	const b = appendLog(a, `${lines.slice(90)}20%`);
	assert.equal(b.chunks.map(c => c.text).join(''), `${lines.slice(90)}20%`);
	assert.equal(b.chunks.at(-1)!.text, '20%');
	assert.equal(b.chunks[0].key, a.chunks[0].key);
	const c = appendLog(appendLog(emptyLog, 'abc'), 'abd');
	assert.deepEqual(c.chunks.map(x => x.text), ['abd'], 'no whole line in common: another output');
	assert.ok(newLog(c).next === c.next && newLog(c).text === '', 'a new job\'s keys go on');
});

test('a replacement mark typed in a file block is refused at Save: the file couldn\'t be read back', async () => {
	const { d, p, r } = pageData({ write_notes: {} });
	d.start();
	await flush();
	d.editFile('notes', 'a�b');
	await d.saveFile(blockOf(p, 'file'));
	assert.ok(!r.asked.some(c => c.method === 'write_notes'));
	assert.equal(d.state.files.notes.said?.[0].error, true);
	d.stop();
});

test('pickedText: a text file, one that isn\'t UTF-8, a binary one, too large; the input emptied', async () => {
	const pick = (bytes: number[] | Uint8Array, binary?: boolean) => {
		const input = { files: [new File([Uint8Array.from(bytes)], 'f')], value: 'x' };
		return { input, got: pickedText({ target: input } as unknown as Event, binary) };
	};
	const t = pick([0x61, 0x0d, 0x0a]);
	assert.equal(t.input.value, '');
	assert.deepEqual(await t.got, { text: 'a\r\n' });
	assert.ok('error' in (await pick([0x63, 0xe9]).got)!);
	assert.deepEqual(await pick([0, 1, 255], true).got, { text: 'AAH/' });
	assert.match(JSON.stringify(await pick(new Uint8Array(BINARY_MAX + 1), true).got), /larger than 24 KiB/);
	assert.equal(await pickedText({ target: { files: [], value: '' } } as unknown as Event), undefined);
});

test('{ host } and a binary field through a row\'s panel', async () => {
	const action = { id: 'a', on: 'all', label: 'A', reply: 'show', secret: false, checks: [], fields: [{ name: 'cert', label: 'C', type: 'textarea', file: true, binary: true }], call: { object: 'x-sewr', method: 'a', params: { at: { host: true }, cert: { field: 'cert' } } } };
	const r = plugin({ a: { text: 'done' } });
	const panels = new ActionPanels(r.ubus, '[fd00::2]');
	panels.open('k', { ...action, exit: {}, refresh: [] } as never, { there: () => true, values: fields => ({ row: {}, fields }) });
	panels.type('k', 'cert', 'AAH/');
	await panels.run('k');
	assert.deepEqual(r.asked.find(c => c.method === 'a')!.params, { at: 'fd00::2', cert: 'AAH/' });
});

test('a button that opens a panel takes the last button\'s result away', async () => {
	const def = JSON.parse(TEXT);
	def.actions.run.done = 'Started.';
	const p = menuPage('widgets.json', def);
	const r = plugin({ status: STATE, get_job: { job: null }, read_notes: { text: 'a\nb\n', version: 'v1' }, run: {} });
	const d = new PluginPageData(r.ubus, p, allowed(p), undefined, { host: '[fd00::1]' });
	d.start();
	await flush();
	await d.run('run');
	assert.equal(d.state.result?.message, 'Started.');
	await d.run('generate');
	assert.equal(d.panels.view('generate')?.action.label, 'Generate');
	assert.equal(d.state.result, undefined);
	d.stop();
});
