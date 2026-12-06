// The web's search index of the built-in forms (web/dev/search-index.ts,
// made when the build starts) against core's searchForms(), the forms
// themselves, which the terminal's search reads: the same forms, and the
// same results in the same order with the same links, in English and in
// another language, as written and as the web's build compiles it.

import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { afterEach, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { catalogue, compile, singles } from '../../web/dev/i18n.ts';
import { searchIndexModule } from '../../web/dev/search-index.ts';
import { adminAccess } from '../src/admin.ts';
import { accessKey } from '../src/client.ts';
import { setLocale } from '../src/locale.ts';
import { mayRead, PAGES, pageChecks } from '../src/pages.ts';
import { buildIndex, entryHash, search, type SearchAccess, type SearchForm, type SearchPage } from '../src/search.ts';
import { searchForms } from '../src/search-forms.ts';

const c = catalogue();
const { single } = singles(c);
// (the module imports this t, the one the test's core words with)
const code = searchIndexModule(pathToFileURL(resolve(import.meta.dirname, '../src/i18n.ts')).href, c.english);
const load = async (js: string) => (await import(`data:text/javascript,${encodeURIComponent(js)}`)).default as () => SearchForm[];
const written = await load(code);
const compiled = await load(compile(code, single)!);

// another language: every message marked, its placeholders kept; the
// compiled calls find theirs by English, as the web's do
const marked = Object.fromEntries([...c.english].map(([id, en]) => [id, `⟦${en}⟧`]));
const other = () => setLocale('de', marked, Object.fromEntries(single));
afterEach(() => setLocale('en'));

// every check allowed; all but reading uhttpd (Administration's web
// server form); all but the DHCP config's (its pages)
const access = new Map<string, boolean>();
for (const x of [...pageChecks(PAGES), ...Object.values(adminAccess)]) access.set(accessKey(x), true);
const noUhttpd = new Map(access).set(accessKey(adminAccess.webRead), false);
const MAYS: [string, (x: SearchAccess) => boolean][] = [
	['all', () => true],
	['no uhttpd', x => mayRead(noUhttpd, x) === true],
	['no dhcp', x => mayRead(new Proxy(access, { get: (m, k) => (k === 'get' ? (key: string) => !key.includes('dhcp') : Reflect.get(m, k)) }), x) === true],
];
const QUERIES = ['ssh port', 'port', 'dhcp', 'leasetime', 'lease time', 'host', 'hostname', 'dns', 'zone', 'forward', 'wireless', 'ssid', 'mtu', 'log', 'ntp',
	'vlan', 'password', 'ipv6', 'bridge', 'stp', 'route', 'gateway', 'wrls', 'dhcpv6_hostidlength', 'router advertisements dns', 'e', 'x', 'zzzz', 'S', '⟦'];

const same = (label: string, made: () => SearchForm[]) => {
	assert.deepEqual(made(), searchForms(), `${label}: the forms`);
	for (const [name, may] of MAYS) {
		const old = buildIndex(PAGES as SearchPage[], searchForms(), may);
		const index = buildIndex(PAGES as SearchPage[], made(), may);
		assert.deepEqual(index, old, `${label}, ${name}: the index`);
		for (const q of QUERIES) {
			const found = search(index, q, 30);
			assert.deepEqual(found, search(old, q, 30), `${label}, ${name}: “${q}”`);
			assert.deepEqual(found.map(entryHash), search(old, q, 30).map(entryHash));
		}
	}
};

test('search index: the forms and the results as the forms give them, in English', () => {
	same('written', written);
	same('compiled', compiled);
	assert.equal(search(buildIndex(PAGES as SearchPage[], compiled(), () => true), 'ssh port')[0].title, 'Port');
});

test('search index: the forms and the results as the forms give them, in another language', () => {
	other();
	same('written', written);
	same('compiled', compiled);
	// (worded in that language: not the English kept)
	const found = search(buildIndex(PAGES as SearchPage[], compiled(), () => true), 'ssh port');
	assert.ok(found.some(e => e.title === '⟦Port⟧' && e.focus === 'dropbear.@dropbear.Port'));
	assert.ok(found.every(e => e.title.startsWith('⟦') && e.crumb.includes('⟦')));
});

test('search index: worded again when the language changes', () => {
	const before = compiled()[0].sections[0].title;
	other();
	assert.equal(compiled()[0].sections[0].title, `⟦${before}⟧`);
});

test('search index: no form\'s code in it, only t from core\'s i18n', () => {
	assert.deepEqual([...code.matchAll(/^import .*$/gm)].map(m => m[0]), [`import { t } from ${JSON.stringify(pathToFileURL(resolve(import.meta.dirname, '../src/i18n.ts')).href)};`]);
});
