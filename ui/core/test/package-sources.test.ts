// The Packages page's install from a URL and with LuCI's translations, as
// both clients drive them: PackageUpload's download (an http URL only from
// its question's yes), the download's upload checked once its job ended,
// a LuCI package's translations offered after its install from a file;
// PackageInstall's question (translations ticked by default) and its
// install of exactly what the question listed.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Store } from '../src/client.ts';
import { listedByName, uploadWaits } from '../src/packages.ts';
import { type PackageJob } from '../src/package-job.ts';
import { AFTER_WORDS, downloadQuestion, installedAlreadyText, FETCH_KEY, type JobFollow, PackageActions, packageUrlShown, PackageUpload, TRANSLATIONS_KEY, uploadFacts } from '../src/views/packages.ts';
import { installQuestion, PackageInstall } from '../src/views/package-install.ts';
import { endpoint } from './router.ts';

const client = { kind: 'web' as const };
const ID = 'a'.repeat(32), UP = 'b'.repeat(32), JOB2 = 'c'.repeat(32);

// a watch the test moves on by hand
class Watch extends Store<{ job?: PackageJob }> implements JobFollow {
	constructor() {
		super({});
	}
	show(job: PackageJob) {
		this.setState({ job });
	}
	poll = async () => {};
	expect = () => {};
	expectNext = () => {};
}

const tick = () => new Promise(r => setTimeout(r, 0));

function setup(over: Record<string, (p: any) => object> = {}) {
	const calls: { method: string; params: any }[] = [];
	const r = endpoint(c => {
		if (c.object !== 'sewr-packages') return undefined;
		calls.push({ method: c.method, params: c.params });
		if (over[c.method]) return over[c.method](c.params);
		if (c.method === 'fetch') return { result: [0, { started: true, job: { id: ID, action: 'fetch', started: 1, running: true, url: c.params.url, ...(c.params.http ? { http: true } : {}) }, upload: { id: UP }, limit: 1 << 25 }] };
		if (c.method === 'check_upload') return { result: [0, { size: 5000, sha256: 'd'.repeat(64), signature: 'trusted', valid: true, trusted: true, messages: '', url: 'https://example.org/luci-app-x.apk', package: { name: 'luci-app-x', version: '1', depends: [], provides: [] } }] };
		if (c.method === 'start') return { result: [0, { started: true, job: { id: JOB2, action: c.params.action, started: 2, running: true, ...(c.params.names ? { names: c.params.names } : { name: c.params.name }) } }] };
		if (c.method === 'translations') return { result: [0, { luci: true, lang: 'de', installed: ['luci-app-x'], available: [{ name: 'luci-i18n-x-de', version: '1' }], lists: { updated: 1, now: 2 } }] };
		return undefined;
	});
	const watch = new Watch();
	const actions = new PackageActions(r.ubus, watch);
	const up = new PackageUpload(r.ubus, undefined, watch);
	up.start();
	return { r, calls, watch, actions, up };
}

test('URL: shown once touched; http is asked, not an error', () => {
	assert.equal(packageUrlShown('ftp://x/a.apk', false), undefined);
	assert.match(packageUrlShown('ftp://x/a.apk', true)!, /starting with https/);
	assert.equal(packageUrlShown('http://example.org/a.apk', true), undefined);
	assert.equal(downloadQuestion('https://example.org/a.apk'), undefined);
	const q = downloadQuestion(' http://example.org/a.apk ')!;
	assert.equal(q.ask, 'Download over http now?');
	assert.match(q.detail, /anyone between the router and the server/);
	assert.equal(q.url, 'http://example.org/a.apk');
});

test('download: an http URL only with its question\'s yes, for that URL', async () => {
	const { calls, actions, up } = setup();
	assert.equal(await up.download(actions, 'http://example.org/a.apk'), false);
	assert.equal(await up.download(actions, 'http://example.org/a.apk', 'http://example.org/b.apk'), false);
	assert.equal(await up.download(actions, 'ftp://example.org/a.apk', 'ftp://example.org/a.apk'), false);
	assert.equal(calls.length, 0);
	assert.equal(await up.download(actions, ' http://example.org/a.apk ', 'http://example.org/a.apk'), true);
	assert.deepEqual(calls[0], { method: 'fetch', params: { url: 'http://example.org/a.apk', http: true } });
	assert.deepEqual(up.state.fetching, { job: ID, started: 1, upload: UP, url: 'http://example.org/a.apk' });
	// one at a time
	assert.equal(await up.download(actions, 'https://example.org/b.apk'), false);
});

test('download: checked once its job ended whole; one that failed leaves nothing', async () => {
	const { calls, watch, actions, up } = setup();
	assert.equal(await up.download(actions, 'https://example.org/luci-app-x.apk'), true);
	assert.equal(calls[0].params.http, undefined);
	watch.show({ id: ID, action: 'fetch', started: 1, running: false, code: 0, size: 5000 });
	await tick();
	await tick();
	assert.equal(up.state.fetching, undefined);
	assert.deepEqual(up.state.uploaded, { id: UP, name: 'luci-app-x.apk', size: 5000, url: 'https://example.org/luci-app-x.apk' });
	assert.equal(up.state.checked?.package?.name, 'luci-app-x');
	assert.ok(uploadFacts(up.state.checked!).some(f => f.label === 'Downloaded from' && f.text === 'https://example.org/luci-app-x.apk'));

	const b = setup();
	await b.up.download(b.actions, 'https://example.org/a.apk');
	b.watch.show({ id: ID, action: 'fetch', started: 1, running: false, code: 8 });
	await tick();
	assert.equal(b.up.state.fetching, undefined);
	assert.equal(b.up.state.uploaded, undefined);
	assert.ok(!b.calls.some(c => c.method === 'check_upload'));
});

test('download: refused by the router, said under the download\'s key', async () => {
	const { actions, up } = setup({ fetch: () => ({ result: [0, { refused: 'no_room', available: 1 << 20 }] }) });
	assert.equal(await up.download(actions, 'https://example.org/a.apk'), false);
	assert.equal(actions.state.error?.key, FETCH_KEY);
	assert.match(actions.state.error!.text, /RAM to spare/);
	assert.equal(up.state.fetching, undefined);
});

test('upload: refused while a download runs, in core\'s words', async () => {
	const { up } = setup({
		upload_info: () => ({ result: [0, { max: 1 << 25, reserve: 0, mem_available: 1 << 28 }] }),
		upload: () => ({ result: [0, { refused: 'busy', what: 'job', job: { id: ID, action: 'fetch', started: 1, running: true } }] }),
	});
	const bytes = new Uint8Array(10);
	await up.upload({ name: 'a.apk', size: 10, open: async () => ({ data: bytes, hash: async () => '' }) }, { max: 1 << 25, reserve: 0, chunk: 1 << 16 } as never);
	assert.match(up.state.error!, /A download is running: wait for it to end, or stop it, then upload/);
});

test('after a LuCI package\'s install from a file: its translations offered, then installed', async () => {
	const { calls, watch, actions, up } = setup();
	await up.download(actions, 'https://example.org/luci-app-x.apk');
	watch.show({ id: ID, action: 'fetch', started: 1, running: false, code: 0, size: 5000 });
	await tick();
	await tick();
	assert.equal(await up.install(actions, true), true);
	assert.deepEqual(up.state.after, { name: 'luci-app-x', job: { id: JOB2, started: 2 } });
	watch.show({ id: JOB2, action: 'install_file', started: 2, running: false, code: 0 });
	await tick();
	await tick();
	assert.deepEqual(up.state.after, { name: 'luci-app-x', install: ['luci-i18n-x-de'] });
	assert.equal(await up.installTranslations(actions), true);
	assert.deepEqual(calls.at(-1)!.params.names ?? calls.at(-1)!.params.name, 'luci-i18n-x-de');
	assert.equal(up.state.after, undefined);
	assert.notEqual(actions.state.error?.key, TRANSLATIONS_KEY);
});

test('after an install that failed: nothing offered', async () => {
	const { watch, actions, up } = setup();
	await up.download(actions, 'https://example.org/luci-app-x.apk');
	watch.show({ id: ID, action: 'fetch', started: 1, running: false, code: 0, size: 5000 });
	await tick();
	await tick();
	await up.install(actions, true);
	watch.show({ id: JOB2, action: 'install_file', started: 2, running: false, code: 1 });
	await tick();
	assert.equal(up.state.after, undefined);
});

test('install by name: a LuCI package asked first, its translations ticked, installed as listed', async () => {
	const { calls, actions, r } = setup();
	const inst = new PackageInstall(r.ubus);
	inst.start();
	assert.equal(inst.open('whois', 's'), false);
	assert.equal(inst.open('luci-app-x', 's'), true);
	assert.equal(installQuestion(inst.state.asking!, client), undefined); // still listing
	await tick();
	await tick();
	const q = installQuestion(inst.state.asking!, client)!;
	assert.deepEqual(q.names, ['luci-app-x', 'luci-i18n-x-de']);
	assert.equal(q.ask, 'Install luci-app-x and its translation now?');
	// what the question didn't list: nothing sent
	assert.equal(await inst.install(actions, client, ['luci-app-x']), false);
	assert.ok(!calls.some(c => c.method === 'start'));
	// unticked: the question changes with it, and so must the yes
	inst.setTranslations(false);
	assert.equal(await inst.install(actions, client, q.names), false);
	assert.deepEqual(installQuestion(inst.state.asking!, client)!.names, ['luci-app-x']);
	inst.setTranslations(true);
	assert.equal(await inst.install(actions, client, q.names), true);
	assert.deepEqual(calls.find(c => c.method === 'start')!.params.names, ['luci-app-x', 'luci-i18n-x-de']);
	assert.equal(inst.state.asking, undefined);
	assert.equal(installQuestion({ name: 'luci-app-x', key: 's', loading: false, translations: true }, client, { opts: { simulate: true } })!.label, 'Simulate installing luci-app-x');
});

test('download: another job since (the download\'s end unseen): no longer followed, the upload info asked again', async () => {
	let changed = 0;
	const { watch, actions, r } = setup();
	const up = new PackageUpload(r.ubus, { expired: () => {}, changed: () => void changed++ }, watch);
	up.start();
	await up.download(actions, 'https://example.org/a.apk');
	assert.ok(up.state.fetching);
	const before = changed;
	// an older job seen (the one before the download) changes nothing
	watch.show({ id: 'e'.repeat(32), action: 'install', started: 0, running: false, code: 0 });
	assert.ok(up.state.fetching);
	watch.show({ id: JOB2, action: 'install', name: 'nano', started: 5, running: true });
	assert.equal(up.state.fetching, undefined);
	assert.equal(up.state.after, undefined);
	assert.equal(changed, before + 1);
	assert.ok(!r.bodies.flat().some((b: any) => b.params?.[2] === 'check_upload'));
});

test('the translations\' second install says when it\'s simulated', () => {
	assert.equal(AFTER_WORDS.install(1), 'Install the translation');
	assert.equal(AFTER_WORDS.install(2, true), 'Simulate installing the translations');
});

test('install by name instead: only a version the lists have; an upload waits for a download', () => {
	const c = { size: 1, signature: 'untrusted' as const, valid: true, trusted: false, messages: '', listed: ['1'], package: { name: 'luci-app-x', version: '1', depends: [], provides: [] } };
	assert.deepEqual(listedByName(c), { name: 'luci-app-x', version: '1' });
	assert.equal(listedByName({ ...c, listed: ['2'] }), undefined);
	assert.equal(listedByName({ ...c, trusted: true }), undefined);
	assert.match(installedAlreadyText('luci-app-x', '1'), /^luci-app-x 1 is installed already\.$/);
	assert.match(uploadWaits({ id: ID, action: 'fetch', started: 1, running: true })!, /A download is running/);
	assert.equal(uploadWaits({ id: ID, action: 'fetch', started: 1, running: false }), undefined);
	assert.equal(uploadWaits({ id: ID, action: 'install', started: 1, running: true }), undefined);
});

test('install by name: translations that can\'t be listed are said, and it installs alone', async () => {
	const { calls, actions, r } = setup({ translations: () => ({ result: [6] }) });
	const inst = new PackageInstall(r.ubus);
	inst.start();
	inst.open('luci-app-x', 's');
	await tick();
	await tick();
	assert.match(inst.state.asking!.error!, /^Can't list its translations: /);
	const q = installQuestion(inst.state.asking!, client)!;
	assert.deepEqual(q.names, ['luci-app-x']);
	assert.equal(await inst.install(actions, client, q.names), true);
	assert.equal(calls.find(c => c.method === 'start')!.params.name, 'luci-app-x');
});

test('download: a job whose start isn\'t known (0) doesn\'t end the following', async () => {
	const { watch, actions, up } = setup({ fetch: c => ({ result: [0, { started: true, job: { id: ID, action: 'fetch', started: 0, running: true, url: c.url }, upload: { id: UP } }] }) });
	await up.download(actions, 'https://example.org/a.apk');
	watch.show({ id: JOB2, action: 'install', name: 'nano', started: 5, running: true });
	assert.ok(up.state.fetching);
	const b = setup();
	await b.up.download(b.actions, 'https://example.org/a.apk');
	b.watch.show({ id: JOB2, action: 'install', name: 'nano', started: 0, running: true });
	assert.ok(b.up.state.fetching);
});
