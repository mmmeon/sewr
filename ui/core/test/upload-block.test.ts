// An upload block (docs/extensions.md, step 7 item 7): the fixture package
// (fixtures/upload.json) through the checker, what's refused or left out
// (the upload's id only in an actions block's button, to the definition's
// own object, on a page with an upload block; one block a page; none on a
// card), access (the block and its buttons only with all four methods),
// and the page's data: the file sent in chunks, checked, its id what a
// button takes once the check passed; a refusal said and the button kept
// off; cancel and a failed upload remove what came; an earlier visit's or
// another session's upload said; the client's 32 MiB cap over the
// plugin's max; a button that used the upload up lets it go.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { accessKey, ubusAccess } from '../src/client.ts';
import { checkDefinition } from '../src/ext.ts';
import { allBlocks, pageAccess, pluginPageChecks, uploadChecks, UPLOAD_METHODS } from '../src/plugin-page.ts';
import { UPLOAD_FIRST } from '../src/reply.ts';
import { actionsView, PluginPageData } from '../src/views/plugin-page.ts';
import {
	blockEarlierText, blockCheckOutcome, blockHeldText, blockUploadHelp, blockUploadLimit, UPLOAD_BLOCK_CANCELLED, UPLOAD_BLOCK_FAILED, UPLOAD_BLOCK_GONE, UPLOAD_BLOCK_NOT_PASSED, UPLOAD_BLOCK_PASSED, UPLOAD_CLIENT_MAX, type UploadBlock, type UploadFile, uploadView,
} from '../src/views/plugin-upload.ts';
import { otherText } from '../src/views/earlier-upload.ts';
import { endpoint } from './router.ts';
import { uploadPlugin as plugin } from './upload-plugin.ts';
import { leftOut, menuPage, refused } from './ext-helpers.ts';

const TEXT = readFileSync(new URL('./fixtures/upload.json', import.meta.url), 'utf8');
const page = () => menuPage('upload.json', TEXT);
const change = (f: (d: any) => void) => {
	const d = JSON.parse(TEXT);
	f(d);
	return d;
};
const flush = async () => {
	for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r));
};

test('the fixture: an upload block and the buttons that take its id, as checked', () => {
	const p = page();
	const b = allBlocks(p.blocks).find(x => x.type === 'upload');
	assert.deepEqual(b, { type: 'upload', title: 'A database to restore', accept: ['.db', '.db.gz'], note: 'Exported earlier from this page, or by the tool.' });
	assert.deepEqual(p.actions.get('restore')!.call.params, { id: { upload: true } });
	// the four methods asked about with the page's calls (and with the list's, again)
	const checks = pluginPageChecks(p).map(accessKey);
	for (const m of UPLOAD_METHODS) assert.ok(checks.includes(accessKey(ubusAccess('upload-sewr', m))), m);
	const r = checkDefinition('upload.json', JSON.parse(TEXT));
	assert.ok(r.ok);
	assert.ok(r.def.contributions[0].checks.some(c => accessKey(c) === accessKey(ubusAccess('upload-sewr', 'check_upload'))));
	// a top-level key named upload is a parameter's name
	menuPage('upload.json', change(d => d.actions.clear.call.params = { upload: 'all' }));
});

test('the checker: bad uploads refused, naming the place; what a newer client may know left out', () => {
	const blocks = (d: any) => d.contribute[0].blocks;
	refused('upload.json', change(d => blocks(d).push({ type: 'upload' })), /blocks: an upload block twice/);
	refused('upload.json', change(d => blocks(d).splice(1, 1)), /button restore takes the upload's id, and the page has no upload block/);
	refused('upload.json', change(d => blocks(d)[1].accept = ['db']), /blocks\[1\]\.accept\[0\]: not a file name's ending/);
	refused('upload.json', change(d => blocks(d)[1].accept = []), /blocks\[1\]\.accept/);
	refused('upload.json', change(d => blocks(d)[1].note = 3), /blocks\[1\]\.note/);
	refused('upload.json', change(d => d.actions.restore.call.object = 'network'), /actions\.restore\.call: a call with the upload's id goes only to the definition's own object, upload-sewr/);
	refused('upload.json', change(d => d.actions.restore.call = { object: 'file', method: 'exec', params: { command: '/usr/bin/restore', params: [{ upload: true }] } }), /actions\.restore\.call/);
	refused('upload.json', change(d => d.actions.restore.call.params.id = { upload: 'yes' }), /params\.id\.upload: not true/);
	refused('upload.json', change(d => d.actions.restore.call.params = { upload: true }), /a placeholder as the whole of them/);
	refused('upload.json', change(d => d.sources.status.params = { id: { upload: true } }), /sources\.status: a source takes no upload's id/);
	// only an actions block's button: not a download's, a row's or a file's Save
	refused('upload.json', change(d => {
		d.actions.restore.reply = 'file';
		blocks(d)[2].actions = ['import'];
		blocks(d).push({ type: 'download', action: 'restore' });
	}), /button restore takes the upload's id: only an actions block's button does/);
	refused('upload.json', change(d => {
		d.sources.list = { object: 'upload-sewr', method: 'list', parse: { as: 'json', path: ['rows'] } };
		d.actions.restore.call.params.name = { row: 'name' };
		blocks(d)[2].actions = ['import'];
		blocks(d).push({ type: 'table', source: 'list', columns: [{ label: 'Name', field: 'name' }], rowActions: ['restore'] });
	}), /button restore/);
	// a key this client doesn't know; a card (nothing to send from); a built-in page's button
	leftOut('upload.json', change(d => blocks(d)[1].label = 'Send'), /unknown key “label”/);
	const card = checkDefinition('upload.json', change(d => d.contribute.push({ slot: 'status.card', id: 'db', title: 'DB', blocks: [{ type: 'upload' }] })));
	assert.ok(card.ok);
	assert.match(card.def.contributions[1].left!, /a card has no upload block/);
	const built = checkDefinition('upload.json', change(d => d.contribute.push({ slot: 'page.action', page: '/system', action: 'restore' })));
	assert.ok(built.ok);
	assert.match(built.def.contributions[1].left!, /a button that takes an upload's id here/);
});

test('access: the block only with all four methods; a button taking its id only with them', () => {
	const p = page();
	const all = new Map(pluginPageChecks(p).map(c => [accessKey(c), true]));
	const a = pageAccess(p, all);
	assert.equal(a.upload, true);
	assert.ok(a.actions.has('restore') && a.actions.has('import') && a.actions.has('clear'));
	const without = new Map([...all, [accessKey(uploadChecks('upload')[3]), false]]);
	const b = pageAccess(p, without);
	assert.equal(b.upload, false);
	assert.deepEqual([...b.actions], ['clear']);
	const d = new PluginPageData(endpoint(() => undefined).ubus, p, without);
	assert.equal(d.upload, undefined);
	assert.ok(!d.shown().some(x => x.type === 'upload'));
});

const bytes = (n: number) => new Uint8Array(n).map((_, i) => i % 251);
const inMemory = (name: string, data: Uint8Array): UploadFile => ({ name, size: data.length, open: async () => ({ data }) });

async function pageData(o: Parameters<typeof plugin>[0] = {}) {
	const p = page();
	const fake = plugin(o);
	const d = new PluginPageData(fake.r.ubus, p, new Map(pluginPageChecks(p).map(c => [accessKey(c), true])));
	d.start();
	await flush();
	const block = allBlocks(p.blocks).find((x): x is UploadBlock => x.type === 'upload')!;
	const view = () => uploadView(d.state.upload, block, d.callOut());
	const actions = () => actionsView(d, allBlocks(p.blocks).find(x => x.type === 'actions') as never);
	return { d, ...fake, view, actions };
}

test('the page: a file sent in chunks and checked; its id what Restore takes once the check passed', async () => {
	const { d, calls, chunks, view, actions } = await pageData();
	assert.ok(calls.includes('upload_info'));
	assert.equal(view().help, 'A .db or .db.gz file of at most 1 MiB. The router checks it before anything uses it.');
	assert.equal(view().accept, '.db,.db.gz');
	// before: Restore and Import off, said why; Clear as ever
	assert.equal(d.actionState('restore').missing, true);
	assert.equal(d.actionState('clear').missing, false);
	// (said under the buttons, and the panelled one's own line left out: `said`)
	assert.deepEqual(actions().notes, [UPLOAD_FIRST()]);
	assert.deepEqual(actions().buttons.filter(b => b.disabled).map(b => [b.key, b.disabled, b.said]), [['import', UPLOAD_FIRST(), true]]);
	await d.run('restore');
	assert.ok(!calls.includes('restore'));
	calls.length = 0;
	await d.upload!.send(inMemory('stats.db', bytes(80000)));
	assert.deepEqual(chunks, [36864, 36864, 6272]);
	assert.deepEqual(calls, ['upload', 'upload u1', 'upload u1', 'check_upload u1', 'upload_info']);
	assert.equal(d.state.upload.checked, true);
	assert.deepEqual(d.state.upload.said, [{ text: UPLOAD_BLOCK_PASSED() }, { text: '3 tables, 1,204 rows' }]);
	assert.equal(view().held?.text, blockHeldText('stats.db', 80000));
	assert.equal(view().other, undefined);
	assert.equal(view().earlier, undefined);
	// the button now: the id in its call; used up, the page lets it go
	assert.equal(d.actionState('restore').missing, false);
	assert.deepEqual(actions().notes, []);
	calls.length = 0;
	await d.run('restore');
	await flush();
	assert.deepEqual(calls.slice(0, 1), ['restore u1']);
	assert.ok(calls.includes('upload_info'));
	assert.equal(d.state.upload.id, undefined);
	assert.equal(d.actionState('restore').missing, true);
	assert.equal(d.state.result?.message, 'Restored.');
	// the next upload takes what the last button said away
	const sending = d.upload!.send(inMemory('next.db', bytes(10)));
	assert.equal(d.state.result, undefined);
	await sending;
	d.stop();
});

test('the page: a panel\'s button takes the id with its fields', async () => {
	const { d, r, view } = await pageData();
	await d.upload!.send(inMemory('list.db', bytes(10)));
	assert.ok(view().held?.checked);
	await d.run('import');
	d.panels.type('import', 'name', 'blocked');
	await d.panels.run('import');
	const sent = r.bodies.flat().find((b: any) => b.params[2] === 'import');
	assert.deepEqual(sent.params[3], { id: 'u1', name: 'blocked' });
	d.stop();
});

test('the page: a refused check said, the button kept off; Check again asks again', async () => {
	let ok = false;
	const { d, calls } = await pageData({ check: () => (ok ? { valid: true, notes: 'fine' } : { error: ['Not an SQLite database', 'header: 00 00'] }) });
	await d.upload!.send(inMemory('x.db', bytes(100)));
	assert.equal(d.state.upload.checked, false);
	assert.deepEqual(d.state.upload.said, [{ text: 'Not an SQLite database', error: true }, { text: 'header: 00 00', error: true }]);
	assert.equal(d.actionState('restore').missing, true);
	ok = true;
	calls.length = 0;
	await d.upload!.check();
	assert.deepEqual(calls, ['check_upload u1', 'upload_info']);
	assert.equal(d.state.upload.checked, true);
	assert.deepEqual(d.state.upload.said, [{ text: UPLOAD_BLOCK_PASSED() }, { text: 'fine' }]);
	// a refusal as a button's
	const busy = await pageData({ check: () => ({ refused: 'busy' }) });
	await busy.d.upload!.send(inMemory('x.db', bytes(100)));
	assert.equal(busy.d.state.upload.checked, false);
	assert.match(busy.d.state.upload.said![0].text, /Busy/);
	d.stop();
	busy.d.stop();
});

test('the page: cancelled between chunks, what came is removed; too big said before sending', async () => {
	const { d, calls, now, view } = await pageData();
	let reads = 0;
	const slow: UploadFile = {
		name: 'big.db', size: 100000, open: async () => ({
			data: {
				size: 100000, read: async (offset: number, length: number) => {
					if (++reads === 2) d.upload!.cancel();
					return bytes(100000).subarray(offset, offset + length);
				},
			},
		}),
	};
	await d.upload!.send(slow);
	assert.deepEqual(d.state.upload.said, [{ text: UPLOAD_BLOCK_CANCELLED(), error: false }]);
	assert.ok(calls.includes('discard u1'));
	assert.equal(now(), undefined);
	assert.equal(view().busy, false);
	// past the plugin's max: refused here, nothing sent
	calls.length = 0;
	await d.upload!.send(inMemory('huge.db', bytes(1048577)));
	assert.match(d.state.upload.said![0].text, /Couldn't upload the file: Too big \(at most 1 MiB\)/);
	assert.deepEqual(calls, []);
	await d.upload!.send(inMemory('empty.db', bytes(0)));
	assert.match(d.state.upload.said![0].text, /The file is empty/);
	d.stop();
});

test('the limit: the plugin\'s max, never past the client\'s 32 MiB', () => {
	assert.equal(blockUploadLimit({ max: 1024 }), 1024);
	assert.equal(blockUploadLimit({ max: 0 }), UPLOAD_CLIENT_MAX);
	assert.equal(blockUploadLimit({ max: 128 * 1048576 }), UPLOAD_CLIENT_MAX);
	assert.equal(blockUploadLimit(), UPLOAD_CLIENT_MAX);
	assert.equal(blockUploadHelp(undefined, 33554432), 'A file of at most 32 MiB. The router checks it before anything uses it.');
	assert.equal(blockUploadHelp(['.a', '.b', '.c'], 2048), 'A .a, .b or .c file of at most 2 KiB. The router checks it before anything uses it.');
});

test('the page: an earlier visit\'s upload said, checked or removed; another session\'s said', async () => {
	const earlier = { id: 'old', received: 500, size: 500 };
	const { d, calls, view, now } = await pageData({ upload: earlier });
	assert.equal(view().earlier?.text, blockEarlierText({ ...earlier, checked: false }));
	assert.equal(view().earlier?.checkable, true);
	await d.upload!.check(view().earlier!.upload);
	assert.ok(calls.includes('check_upload old'));
	assert.equal(d.state.upload.id, 'old');
	assert.equal(view().earlier, undefined);
	assert.equal(view().held?.text, blockHeldText('', 500));
	assert.equal(d.actionState('restore').missing, false);
	await d.upload!.remove();
	assert.ok(calls.includes('discard old'));
	assert.equal(now(), undefined);
	assert.equal(view().held, undefined);
	assert.equal(d.actionState('restore').missing, true);
	d.stop();
	// incomplete: can't be checked, only removed
	const part = await pageData({ upload: { id: 'old', received: 100, size: 500 } });
	assert.equal(part.view().earlier?.checkable, false);
	assert.match(part.view().earlier!.text, /incomplete: it can't be checked/);
	part.d.stop();
	// another session's: said, replaced by an upload
	const other = await pageData({ other: 2048 });
	assert.equal(other.view().other, otherText('file', 2048));
	assert.equal(other.view().other, 'Another session has a file uploaded on the router (2.0 KiB); uploading one replaces it.');
	other.d.stop();
});

test('the page: the router refuses a chunk (no room): said, nothing held', async () => {
	const { d, r } = await pageData();
	r.override = c => (c.method === 'upload' ? { result: [0, { refused: 'no_room', needed: 2048, available: 1024, reserve: 0 }] } : undefined);
	await d.upload!.send(inMemory('x.db', bytes(100)));
	assert.match(d.state.upload.said![0].text, /ran out of RAM for the upload \(1\.0 KiB free, 2\.0 KiB still to come\)/);
	assert.equal(d.state.upload.id, undefined);
	assert.equal(d.state.upload.phase, 'idle');
	d.stop();
});

test('the check passes only on an explicit valid: true; anything else fails, said with its notes or error', async () => {
	const notPassed: [unknown, unknown[]][] = [
		['ok', [{ text: UPLOAD_BLOCK_NOT_PASSED(), error: true }]],
		[null, [{ text: UPLOAD_BLOCK_NOT_PASSED(), error: true }]],
		[{}, [{ text: UPLOAD_BLOCK_NOT_PASSED(), error: true }]],
		[{ notes: ['fine'] }, [{ text: UPLOAD_BLOCK_NOT_PASSED(), error: true }, { text: 'fine', error: true }]],
		[{ valid: 'yes' }, [{ text: UPLOAD_BLOCK_NOT_PASSED(), error: true }]],
		[{ valid: false, notes: ['bad header', 'row 3'] }, [{ text: UPLOAD_BLOCK_FAILED(), error: true }, { text: 'bad header', error: true }, { text: 'row 3', error: true }]],
		[{ valid: true, error: 'broken' }, [{ text: 'broken', error: true }]],
		[{ valid: true, refused: 'busy' }, [{ text: 'The router is busy: try again in a moment.', error: true }]],
		[{ valid: true, refused: 7 }, [{ text: 'The router refused the check.', error: true }]],
		[{ valid: true, refused: { no: 1 } }, [{ text: 'The router refused the check.', error: true }]],
	];
	for (const [reply, said] of notPassed) {
		const out = blockCheckOutcome(reply);
		assert.equal(out.ok, false, JSON.stringify(reply));
		if (!(reply as any)?.refused || typeof (reply as any).refused !== 'string') assert.deepEqual(out.said, said, JSON.stringify(reply));
		else assert.ok(out.said.every(s => s.error));
	}
	assert.deepEqual(blockCheckOutcome({ valid: true, notes: 'fine' }), { ok: true, said: [{ text: UPLOAD_BLOCK_PASSED() }, { text: 'fine' }] });
	// through the page: a reply without valid leaves the buttons off, and the plugin refuses the id as unchecked
	const { d, calls } = await pageData({ check: () => ({ size: 3, notes: ['looks fine'] }) });
	await d.upload!.send(inMemory('x.db', bytes(100)));
	assert.equal(d.state.upload.checked, false);
	assert.deepEqual(d.state.upload.said, [{ text: UPLOAD_BLOCK_NOT_PASSED(), error: true }, { text: 'looks fine', error: true }]);
	assert.equal(d.actionState('restore').missing, true);
	await d.run('restore');
	assert.ok(!calls.some(c => c.startsWith('restore')));
	d.stop();
});

test('the checker: an upload block on a definition whose own object would be one of sewr\'s is refused (its id begins sewr)', () => {
	const only = (id: string) => ({ sewr: 2, id, contribute: [{ slot: 'menu', title: 'Upload', blocks: [{ type: 'upload' }] }] });
	refused('sewr.json', only('sewr'), /id: “sewr” begins sewr/);
	assert.ok(checkDefinition('other.json', only('other')).ok);
});

test('the page: a panel button\'s call out holds the upload block off as a plain button\'s does', async () => {
	const { d, r, calls, view } = await pageData();
	await d.upload!.send(inMemory('x.db', bytes(100)));
	assert.equal(d.callOut(), false);
	assert.equal(view().busy, false);
	await d.run('import');
	d.panels.type('import', 'name', 'blocked');
	let out: boolean[] = [];
	r.onCall = c => {
		if (c.method !== 'import') return;
		out = [d.callOut(), view().busy];
		void d.upload!.remove();
		void d.upload!.check();
		void d.upload!.send(inMemory('y.db', bytes(10)));
	};
	await d.panels.run('import');
	assert.deepEqual(out, [true, true]);
	assert.ok(!calls.includes('discard u1'));
	assert.equal(calls.filter(c => c.startsWith('check_upload')).length, 1);
	assert.equal(calls.filter(c => c === 'upload').length, 1);
	assert.equal(d.callOut(), false);
	d.stop();
});

test('the page: an upload found gone with no button having used it is said', async () => {
	const { d, r, now } = await pageData();
	await d.upload!.send(inMemory('x.db', bytes(100)));
	assert.ok(d.state.upload.checked);
	// gone from the router (idle too long, another session's upload replaced it)
	await r.ubus.call('upload-sewr', 'discard', { id: 'u1' });
	assert.equal(now(), undefined);
	await d.upload!.info();
	assert.deepEqual(d.state.upload.said, [{ text: UPLOAD_BLOCK_GONE(), error: true }]);
	assert.equal(d.state.upload.id, undefined);
	assert.equal(d.state.upload.checked, undefined);
	d.stop();
});

test('the page: a new upload replaces what was said of the router\'s; an earlier Remove never discards the new one', async () => {
	const { d, calls, view, now } = await pageData({ upload: { id: 'old', received: 500, size: 500 } });
	const earlier = view().earlier!.upload;
	assert.equal(earlier.id, 'old');
	await d.upload!.send(inMemory('new.db', bytes(100)));
	// (the old one is replaced on the router: not said as still there)
	assert.equal(view().earlier, undefined);
	assert.equal(d.state.upload.info?.otherUpload, false);
	assert.equal(d.state.upload.id, 'u1');
	calls.length = 0;
	// the earlier upload's Remove, as it was drawn: it discards that id, never the held one
	await d.upload!.remove(earlier.id);
	assert.ok(calls.includes('discard old'));
	assert.ok(!calls.includes('discard u1'));
	assert.equal(now()?.id, 'u1');
	assert.equal(d.state.upload.id, 'u1');
	assert.equal(d.state.upload.checked, true);
	assert.equal(view().held?.id, 'u1');
	await d.upload!.remove(view().held!.id);
	assert.ok(calls.includes('discard u1'));
	assert.equal(d.state.upload.id, undefined);
	d.stop();
	// another session's upload, said before: not said once this one went
	const other = await pageData({ other: 2048 });
	assert.ok(other.view().other);
	await other.d.upload!.send(inMemory('new.db', bytes(100)));
	assert.equal(other.d.state.upload.info?.otherUpload, false);
	assert.equal(other.view().other, undefined);
	other.d.stop();
});
