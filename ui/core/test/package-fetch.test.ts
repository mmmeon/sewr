// Installing a package from a URL (a download job that becomes an upload)
// and LuCI's translations offered with an install.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkPackageUpload, fetchPackage, listedText, packageUrlError, startAction } from '../src/packages.ts';
import { jobOk, jobOutcome, jobTitle, type PackageJob, urlFileName } from '../src/package-job.ts';
import { loadTranslationOffer, luciLanguages, translationOffer } from '../src/package-translations.ts';
import { jobOutputLabel, jobWaiting } from '../src/views/packages.ts';
import { stopJobQuestion } from '../src/views/package-job.ts';
import { endpoint } from './router.ts';

const router = (over: Record<string, (p: any) => object>) => endpoint(c => (c.object === 'sewr-packages' && over[c.method] ? over[c.method](c.params) : undefined));

// --- URLs

test('package URL: https taken; http only when meant', () => {
	assert.equal(packageUrlError('https://downloads.openwrt.org/releases/25.12.5/packages/x86_64/luci/luci-i18n-firewall-de-26.330.28933~0ffd555.apk'), undefined);
	assert.equal(packageUrlError(' https://example.org:8443/a.apk?x=1&y=%20 '), undefined);
	assert.equal(packageUrlError('https://[fd00::1]:443/a.apk'), undefined);
	assert.match(packageUrlError('http://example.org/a.apk')!, /http URL has no TLS/);
	assert.equal(packageUrlError('http://example.org/a.apk', { http: true }), undefined);
});

test('package URL: what the router refuses', () => {
	assert.match(packageUrlError('')!, /Required/);
	assert.match(packageUrlError('ftp://example.org/a.apk')!, /starting with https/);
	assert.match(packageUrlError('file:///tmp/a.apk')!, /starting with https/);
	assert.match(packageUrlError('/tmp/a.apk')!, /starting with https/);
	assert.match(packageUrlError('HTTPS://example.org/a.apk')!, /starting with https/);
	assert.match(packageUrlError('https://example.org/a.apk#x')!, /fragment/);
	assert.match(packageUrlError('https://user:pass@example.org/a.apk')!, /user name or password/);
	assert.match(packageUrlError('https://example.org/a b.apk')!, /no spaces/);
	assert.match(packageUrlError('https://exämple.org/a.apk')!, /ASCII/);
	assert.match(packageUrlError('https://-x.org/a.apk')!, /host name/);
	assert.match(packageUrlError('https://example.org:0/a.apk')!, /port/);
	assert.match(packageUrlError('https://example.org:65536/a.apk')!, /port/);
	assert.match(packageUrlError('https://example.org/"a".apk')!, /percent-encode/);
	assert.match(packageUrlError('https://example.org/a\\b.apk')!, /percent-encode/);
	assert.match(packageUrlError(`https://example.org/${'a'.repeat(2048)}`)!, /Too long/);
});

test('package URL: the file a job names', () => {
	assert.equal(urlFileName('https://example.org/x/whois-5.6.apk?***'), 'whois-5.6.apk');
	assert.equal(urlFileName('https://example.org/'), 'example.org');
	assert.equal(urlFileName(undefined), 'the package');
});

// --- the download job

const job = (over: Partial<PackageJob> & Record<string, unknown> = {}) => ({ id: 'a'.repeat(32), action: 'fetch', started: 100, running: true, url: 'https://example.org/whois.apk', limit: 33554432, ...over });

test('fetch: started, the upload it becomes; http sent only when meant', async () => {
	const id = 'b'.repeat(32);
	const r = router({ fetch: () => ({ result: [0, { started: true, job: job(), now: 101, upload: { id }, limit: 33554432 }] }) });
	const s = await fetchPackage(r.ubus, ' https://example.org/whois.apk ');
	assert.deepEqual(r.bodies[0][0].params[3], { url: 'https://example.org/whois.apk' });
	assert.equal(s.started, true);
	assert.equal(s.upload, id);
	assert.equal(s.limit, 33554432);
	assert.equal(s.job.action, 'fetch');
	assert.equal(s.job.url, 'https://example.org/whois.apk');
	assert.equal(jobTitle(s.job), 'Downloading whois.apk');
	await fetchPackage(r.ubus, 'http://example.org/whois.apk', { http: true });
	assert.deepEqual(r.bodies[1][0].params[3], { url: 'http://example.org/whois.apk', http: true });
	await assert.rejects(fetchPackage(r.ubus, 'http://example.org/whois.apk'), /no TLS/);
	assert.equal(r.calls.length, 2);
});

test('fetch: refusals and a job that runs', async () => {
	const answer = (a: object) => router({ fetch: () => ({ result: [0, a] }) }).ubus;
	await assert.rejects(fetchPackage(answer({ refused: 'credentials' }), 'https://example.org/a.apk'), /process list/);
	await assert.rejects(fetchPackage(answer({ refused: 'http' }), 'https://example.org/a.apk'), /no TLS/);
	await assert.rejects(fetchPackage(answer({ refused: 'no_room', available: 9437184, reserve: 8388608 }), 'https://example.org/a.apk'), /RAM to spare for a download \(9\.0 MiB available\)/);
	await assert.rejects(fetchPackage(answer({ refused: 'later' }), 'https://example.org/a.apk'), /refused it \(later\)/);
	const other = { id: 'c'.repeat(32), action: 'install', name: 'nano', started: 90, running: true };
	const s = await fetchPackage(answer({ refused: 'busy', what: 'job', job: other, now: 100 }), 'https://example.org/a.apk');
	assert.deepEqual([s.started, s.job.name, s.upload], [false, 'nano', undefined]);
	await assert.rejects(fetchPackage(router({ fetch: () => ({ result: [8] }) }).ubus, 'https://example.org/a.apk'), /can't download packages/);
});

test('fetch: how a download reads once it ended', () => {
	const done = { ...job({ running: false, code: 0, ended: 102, size: 9133 }) } as PackageJob;
	assert.equal(jobOk(done), true);
	assert.equal(jobTitle(done), 'Downloaded whois.apk');
	assert.match(jobOutcome(done), /^Downloaded 8\.9 KiB\. The router checks it as an uploaded package/);
	const failed = (o: object) => ({ ...job({ running: false, ended: 102 }), ...o }) as PackageJob;
	assert.equal(jobTitle(failed({ code: 8 })), 'Couldn\'t download whois.apk');
	assert.match(jobOutcome(failed({ code: 8 })), /answered with an error \(exit status 8\)/);
	assert.match(jobOutcome(failed({ code: 4 })), /couldn't reach the server/);
	assert.match(jobOutcome(failed({ code: 5 })), /certificate isn't one the router trusts/);
	assert.match(jobOutcome(failed({ code: 2, tooBig: true, limit: 33554432 })), /bigger than 32\.0 MiB/);
	assert.match(jobOutcome(failed({ code: 0, empty: true })), /sent nothing/);
	assert.equal(jobOk(failed({ code: 0, empty: true })), false); // exit status 0, but nothing kept
	assert.match(jobOutcome(failed({ code: 3 })), /exit status 3/);
	assert.match(jobOutcome(failed({ code: -1 })), /couldn't run/);
	assert.equal(jobTitle(failed({ code: null, stopped: true })), 'Stopped downloading whois.apk');
	assert.match(jobOutcome(failed({ code: null, stopped: true })), /nothing was kept/);
});

test('fetch: the job read back from the router keeps its fields', async () => {
	const r = router({ start: () => ({ result: [0, { started: true, job: job({ http: true, running: false, code: 2, too_big: true, size: 5 }), now: 101 }] }) });
	const s = await startAction(r.ubus, 'update');
	assert.deepEqual([s.job.http, s.job.tooBig, s.job.size, s.job.limit], [true, true, 5, 33554432]);
});

// --- the check of a download, and the lists

test('check: a download says its URL and the versions the lists have', async () => {
	const reply = {
		size: 9133, sha256: 'b'.repeat(64), signature: 'untrusted', valid: true, trusted: false, messages: 'the upload: UNTRUSTED signature',
		url: 'https://downloads.openwrt.org/x/luci-i18n-firewall-de.apk', listed: ['26.330.28933~0ffd555', 7],
		package: { name: 'luci-i18n-firewall-de', version: '26.330.28933~0ffd555', depends: ['luci-app-firewall'], provides: [] },
	};
	const c = await checkPackageUpload(router({ check_upload: () => ({ result: [0, reply] }) }).ubus, 'a'.repeat(32));
	assert.equal(c.url, reply.url);
	assert.deepEqual(c.listed, ['26.330.28933~0ffd555']);
	assert.match(listedText(c)!, /have luci-i18n-firewall-de at this version: install it by name instead/);
	assert.match(listedText({ ...c, listed: ['1', '2'] })!, /at 1 and 2: installing it by name/);
	assert.equal(listedText({ ...c, listed: [] }), undefined);
	assert.equal(listedText({ ...c, trusted: true }), undefined);
	assert.equal(listedText({ ...c, listed: undefined }), undefined);
});

// --- installing a package and its translations

test('install: a package and its translations in one job', async () => {
	const r = router({ start: p => ({ result: [0, { started: true, job: { id: 'a'.repeat(32), action: 'install', started: 1, running: true, names: p.names } }] }) });
	const s = await startAction(r.ubus, 'install', ['luci-app-firewall', 'luci-i18n-firewall-de']);
	assert.deepEqual(r.bodies[0][0].params[3], { action: 'install', names: ['luci-app-firewall', 'luci-i18n-firewall-de'] });
	assert.equal(jobTitle(s.job), 'Installing luci-app-firewall and luci-i18n-firewall-de');
	await assert.rejects(startAction(r.ubus, 'install', ['a', 'a']), /twice/);
});

// --- LuCI's translations

const candidates = (names: string[]) => names.map(name => ({ name, version: '26.330' }));

test('translations: the languages, from installed base translations and luci.main.lang', () => {
	assert.deepEqual(luciLanguages(['luci-i18n-base-de', 'luci-i18n-base-pt-br', 'luci-i18n-firewall-fr', 'luci-base'], 'auto'), ['de', 'pt-br']);
	assert.deepEqual(luciLanguages(['luci-i18n-base-de'], 'zh_cn'), ['de', 'zh-cn']);
	assert.deepEqual(luciLanguages(['luci-i18n-base-de'], 'de'), ['de']);
	assert.deepEqual(luciLanguages([], null), []);
	assert.deepEqual(luciLanguages(['luci-i18n-base-'], 'x y'), []);
});

test('translations: luci-app-X comes with luci-i18n-X for each language there is', () => {
	const o = translationOffer('luci-app-firewall', {
		installed: ['luci-base', 'luci-i18n-base-de', 'luci-i18n-base-zh-cn', 'luci-i18n-firewall-zh-cn'],
		available: candidates(['luci-i18n-firewall-de', 'luci-i18n-firewall-fr', 'luci-i18n-firewall-zh-cn', 'luci-i18n-firewall-zh-tw']),
		lang: 'auto',
	});
	assert.equal(o.luci, true);
	assert.deepEqual(o.languages, ['de', 'zh-cn']);
	assert.deepEqual(o.packages, [
		{ name: 'luci-i18n-firewall-de', version: '26.330', language: 'de', installed: false },
		{ name: 'luci-i18n-firewall-zh-cn', version: '26.330', language: 'zh-cn', installed: true },
	]);
	assert.deepEqual(o.install, ['luci-i18n-firewall-de']);
});

test('translations: a base with dashes, and a language only luci.main.lang names', () => {
	const o = translationOffer('luci-app-package-manager', { installed: [], available: candidates(['luci-i18n-package-manager-pt-br', 'luci-i18n-package-manager-de']), lang: 'pt_br' });
	assert.deepEqual(o.install, ['luci-i18n-package-manager-pt-br']);
	// a translation missing from the lists isn't offered
	assert.deepEqual(translationOffer('luci-app-firewall', { installed: ['luci-i18n-base-de'], available: [], lang: null }).packages, []);
});

test('translations: a base translation comes with the translations of installed LuCI packages', () => {
	const o = translationOffer('luci-i18n-base-de', {
		installed: ['luci-base', 'luci-app-firewall', 'luci-mod-network', 'luci-theme-bootstrap', 'luci-i18n-firewall-fr', 'whois'],
		available: candidates(['luci-i18n-firewall-de', 'luci-i18n-firewall-fr', 'luci-i18n-attendedsysupgrade-de', 'luci-i18n-base-de']),
	});
	assert.deepEqual(o.install, ['luci-i18n-firewall-de']);
	assert.deepEqual(o.packages.map(p => p.language), ['de']);
});

test('translations: none for what is no LuCI package, or a translation itself', () => {
	for (const name of ['whois', 'luci-base', 'luci-i18n-firewall-de', 'luci-i18n-base-'])
		assert.deepEqual(translationOffer(name, { installed: ['luci-i18n-base-de'], available: candidates(['luci-i18n-firewall-de']) }), { luci: false, languages: ['de'], packages: [], install: [] });
});

test('translations: loaded from the router', async () => {
	const r = router({
		translations: p => ({
			result: [0, p.name === 'whois' ? { luci: false, lang: null, installed: [], available: [], lists: { updated: 1, now: 2 } } : {
				luci: true, lang: 'de', installed: ['luci-app-firewall', 'bad name'],
				available: [{ name: 'luci-i18n-firewall-de', version: '1' }, { name: 'luci-i18n-firewall-fr', version: '1' }, { name: '-x', version: '1' }],
				lists: { updated: 1, now: 2 },
			}],
		}),
	});
	const o = await loadTranslationOffer(r.ubus, 'luci-app-firewall');
	assert.deepEqual([o.languages, o.install, o.lists.updated], [['de'], ['luci-i18n-firewall-de'], 1]);
	assert.deepEqual((await loadTranslationOffer(r.ubus, 'whois')).luci, false);
	await assert.rejects(loadTranslationOffer(r.ubus, '-v'), /name/);
	await assert.rejects(loadTranslationOffer(router({ translations: () => ({ result: [0, { refused: 'busy', what: 'limit' }] }) }).ubus, 'luci-app-x'), /busy/);
	// a router whose sewr hasn't the method: nothing offered
	assert.equal((await loadTranslationOffer(router({ translations: () => ({ result: [3] }) }).ubus, 'luci-app-x')).luci, false);
});

test('fetch: the job panel names uclient-fetch, and stopping keeps nothing', () => {
	const j = job() as PackageJob;
	assert.equal(jobOutputLabel(j), 'uclient-fetch\'s output');
	assert.equal(jobWaiting(j), 'Waiting for uclient-fetch…');
	assert.equal(stopJobQuestion(j).label, 'Stop the download');
	assert.equal(stopJobQuestion({ ...j, action: 'install' }).label, 'Stop apk');
});
