import assert from 'node:assert/strict';
import { test } from 'node:test';
import { adminAccess } from '../src/admin.ts';
import { accessKey } from '../src/client.ts';
import { mayRead, PAGES, type PageInfo, pageChecks } from '../src/pages.ts';
import { addRecent, buildIndex, entryHash, groupByPage, groupResults, markParts, matchRanges, parseFocus, recentEntries, search, type SearchAccess, type SearchEntry, type SearchForm, type SearchPage, withPackagePages, wordScore } from '../src/search.ts';
import { searchFormDefs, searchForms } from '../src/search-forms.ts';
import { focusSection } from '../src/form.ts';

const all = () => true;
const titles = (r: SearchEntry[]) => r.map(e => e.title);

test('search: word scores, prefix over word start over substring over letters in order', () => {
	assert.equal(wordScore('dh', 'dhcp'), 4);
	assert.equal(wordScore('log', 'kernel log'), 3);
	assert.equal(wordScore('ost', 'hostname'), 2);
	assert.equal(wordScore('wrls', 'wireless'), 1);
	assert.equal(wordScore('wrls', 'wireless', false), 0);
	assert.equal(wordScore('zz', 'wireless'), 0);
});

test('search: pages rank by how the title matches', () => {
	const pages: SearchPage[] = [
		{ path: '/a', title: 'Kernel log', group: 'Status' },
		{ path: '/b', title: 'Logins', group: 'System' },
		{ path: '/c', title: 'Catalog', group: 'System' },
		{ path: '/d', title: 'Long garden', group: 'System' },
	];
	const index = buildIndex(pages, [], all);
	// prefix, then word start, then substring, then letters in order
	assert.deepEqual(titles(search(index, 'log')), ['Logins', 'Kernel log', 'Catalog', 'Long garden']);
	assert.deepEqual(titles(search(index, '')), []);
	assert.deepEqual(titles(search(index, 'xyz')), []);
});

test('search: built-in settings, a field found with its section\'s words; deep link to it', () => {
	const pages = PAGES as SearchPage[];
	const index = buildIndex(pages, searchForms(), all);
	const [first] = search(index, 'ssh port');
	assert.equal(first.kind, 'field');
	assert.equal(first.path, '/admin');
	assert.equal(first.title, 'Port');
	assert.match(first.focus!, /^dropbear\.@dropbear\.Port$/);
	assert.equal(entryHash(first), '#/admin?focus=dropbear.%40dropbear.Port');
	assert.equal(search(index, 'dhcp')[0].title, 'DHCP');
	assert.equal(search(index, 'dhcp')[0].kind, 'page');
	// the option name finds it too
	assert.ok(search(index, 'leasetime').some(e => e.path === '/dhcp' && e.focus?.endsWith('.leasetime')));
	// odhcpd's per-interface options, by name and by words
	for (const q of ['dhcpv6_hostidlength', 'ra_offlink', 'host id length', 'router advertisements dns'])
		assert.ok(search(index, q).some(e => e.path === '/dhcp' && e.kind === 'field'), q);
});

test('search: pages the session may not open, and their settings, aren\'t found', () => {
	const access = new Map<string, boolean>();
	// every check allowed but the DHCP config's
	const may = (p: SearchAccess) => mayRead(new Proxy(access, {
		get: (t, k) => (k === 'get' ? (key: string) => !key.includes('dhcp') : Reflect.get(t, k)),
	}) as Map<string, boolean>, p) === true;
	const index = buildIndex(PAGES as SearchPage[], searchForms(), may);
	assert.ok(!index.some(e => e.path === '/dhcp' || e.path === '/dns'));
	assert.ok(index.some(e => e.path === '/admin' && e.kind === 'field'));
	assert.deepEqual(search(index, 'leasetime').filter(e => e.path === '/dhcp'), []);
});

test('search: a package\'s page and its form are found', () => {
	const pages: SearchPage[] = [{
		path: '/p/vpn', title: 'VPN', group: 'Plugins', intro: 'Tunnels to elsewhere',
		form: { config: 'vpn', sections: [{ title: 'Server', section: 'main', fields: [{ option: 'listen', label: 'Listen port', type: 'text', help: 'UDP' }] }] },
	}];
	const index = buildIndex(pages, [], all);
	assert.equal(search(index, 'tunnels')[0].path, '/p/vpn');
	const [f] = search(index, 'listen');
	assert.deepEqual([f.kind, f.crumb, f.focus], ['field', 'Plugins › VPN › Server', 'vpn.main.listen']);
	assert.deepEqual(buildIndex(pages, [], () => false), []);
});

test('search: every form\'s page is a built-in page, and every focus names a section of its form', () => {
	const paths = new Set(PAGES.map(p => p.path));
	const defs = searchFormDefs();
	for (const f of defs) assert.ok(paths.has(f.path), f.path);
	for (const e of buildIndex(PAGES as SearchPage[], searchForms(), all)) {
		if (!e.focus) continue;
		const spec = parseFocus(e.focus)!;
		assert.ok(spec, e.focus);
		assert.ok(defs.some(f => f.path === e.path && focusSection(f.def, spec) >= 0), e.focus);
	}
});

test('search: sections that share a uci section (System\'s General and Logging) are each found, and an option focuses its own', () => {
	const index = buildIndex(PAGES as SearchPage[], searchForms(), all);
	const section = search(index, 'Logging').find(e => e.kind === 'section' && e.path === '/system');
	assert.equal(section?.focus, 'system.@system[0]');
	const def = searchFormDefs().find(f => f.path === '/system')!.def;
	const titleOf = (focus: string) => def.sections[focusSection(def, parseFocus(focus)!)].title;
	assert.equal(titleOf('system.@system[0]'), 'General');
	assert.equal(titleOf('system.@system[0].hostname'), 'General');
	for (const o of ['log_size', 'log_ip']) assert.equal(titleOf(`system.@system[0].${o}`), 'Logging');
	for (const q of ['Remote log server', 'log_size']) {
		const f = search(index, q).find(e => e.kind === 'field' && e.path === '/system');
		assert.ok(f, q);
		assert.equal(titleOf(f.focus!), 'Logging');
	}
});

test('search: focus queries', () => {
	assert.deepEqual(parseFocus('dhcp.@host.mac'), { config: 'dhcp', section: '@host', option: 'mac' });
	assert.deepEqual(parseFocus('system.@system[0]'), { config: 'system', section: '@system[0]' });
	assert.equal(parseFocus('nope'), undefined);
	assert.equal(parseFocus(null), undefined);
});

test('search: a form a page shows only with more access (uhttpd on Administration) isn\'t found without it', () => {
	// every check the pages need, but reading uhttpd
	const access = new Map<string, boolean>();
	for (const c of pageChecks(PAGES)) access.set(accessKey(c), true);
	for (const c of Object.values(adminAccess)) access.set(accessKey(c), true);
	access.set(accessKey(adminAccess.webRead), false);
	const may = (p: Pick<PageInfo, 'needs'>) => mayRead(access, p) === true;
	const index = buildIndex(PAGES as SearchPage[], searchForms(), may);
	assert.ok(index.some(e => e.focus?.startsWith('dropbear.')));
	assert.deepEqual(index.filter(e => e.focus?.startsWith('uhttpd.')), []);
	access.set(accessKey(adminAccess.webRead), true);
	assert.ok(buildIndex(PAGES as SearchPage[], searchForms(), may).some(e => e.focus?.startsWith('uhttpd.')));
});

test('search: a package\'s intro and form joined to its page by path', () => {
	const pages: SearchPage[] = [{ path: '/', title: 'Overview', group: 'Status' }, { path: '/p/x', title: 'X', group: 'Plugins' }];
	const form = { config: 'x', sections: [] };
	assert.deepEqual(withPackagePages(pages, [{ path: '/p/x', intro: 'Hi', form }]), [pages[0], { ...pages[1], intro: 'Hi', form }]);
	assert.deepEqual(withPackagePages(pages, undefined), pages);
});

test('search: may is told a page from a form with needs of its own', () => {
	const asked: string[] = [];
	buildIndex(PAGES as SearchPage[], searchForms(), x => (asked.push(`${x.kind} ${x.path}`), true));
	assert.ok(asked.includes('page /admin'));
	assert.ok(asked.includes('form /admin'));
	assert.ok(!asked.includes('form /dhcp'));
});

test('search: the words found, as spans to mark; letters in order each; overlaps joined', () => {
	assert.deepEqual(matchRanges('MAC address', 'add'), [[4, 7]]);
	assert.deepEqual(matchRanges('MAC address', 'mac addr'), [[0, 3], [4, 8]]);
	assert.deepEqual(matchRanges('Wireless', 'wrls'), [[0, 1], [2, 3], [4, 5], [6, 7]]);
	assert.deepEqual(matchRanges('Hostname', 'host st'), [[0, 4]]);
	assert.deepEqual(matchRanges('Hostname', 'zz'), []);
	assert.deepEqual(matchRanges('Hostname', ''), []);
	assert.deepEqual(markParts('MAC address', [[4, 7]]), [['MAC ', false], ['add', true], ['ress', false]]);
	assert.deepEqual(markParts('abc', [[0, 3]]), [['abc', true]]);
	assert.deepEqual(markParts('abc', []), [['abc', false]]);
});

test('search: results by kind, each in rank order, the group of the best result first; empty kinds left out', () => {
	const e = (kind: SearchEntry['kind'], title: string): SearchEntry => ({ id: `${kind} /${title}`, kind, title, crumb: '', path: `/${title}`, words: '' });
	const g = groupResults([e('field', 'a'), e('page', 'b'), e('field', 'c'), e('page', 'd')]);
	assert.deepEqual(g.map(x => [x.label, titles(x.entries)]), [['Settings', ['a', 'c']], ['Pages', ['b', 'd']]]);
	assert.deepEqual(groupResults([]), []);
});

test('search: results by page in the menu\'s order, the page first, then what was found on it; a page the menu hasn\'t last', () => {
	const e = (kind: SearchEntry['kind'], title: string, path: string): SearchEntry => ({ id: `${kind} ${path} ${title}`, kind, title, crumb: `X › ${title}`, path, words: '' });
	const g = groupByPage([e('field', 'Lease time', '/dhcp'), e('page', 'Firewall', '/firewall'), e('page', 'DHCP', '/dhcp'), e('section', 'Zones', '/firewall'), e('field', 'Odd', '/p/x')],
		[{ path: '/dhcp', title: 'DHCP' }, { path: '/firewall', title: 'Firewall' }]);
	assert.deepEqual(g.map(x => [x.label, x.path, titles(x.entries)]), [
		['DHCP', '/dhcp', ['DHCP', 'Lease time']], ['Firewall', '/firewall', ['Firewall', 'Zones']], ['X › Odd', '/p/x', ['Odd']],
	]);
});

test('search: recent pages, newest first, once each, at most five; only pages the index has', () => {
	let r: string[] = [];
	for (const p of ['/a', '/b', '/a', '/c', '/d', '/e', '/f']) r = addRecent(r, p);
	assert.deepEqual(r, ['/f', '/e', '/d', '/c', '/a']);
	const index = buildIndex([{ path: '/a', title: 'A', group: 'System' }, { path: '/c', title: 'C', group: 'System' }], [], all);
	assert.deepEqual(titles(recentEntries(index, ['/x', '/c', '/a'])), ['C', 'A']);
});

test('search: an entry\'s id is its kind, page and place, never its words; a second field of one option #2', () => {
	const pages: SearchPage[] = [{ path: '/x', title: 'X', group: 'Network' }];
	const form = (labels: string[]): SearchForm => ({ path: '/x', config: 'c', sections: [{ key: 's', title: 'S', fields: labels.map(label => ({ option: 'o', label })) }] });
	const index = buildIndex(pages, [form(['One', 'Two'])], () => true);
	assert.deepEqual(index.map(e => e.id), ['page /x', 'section /x c.s', 'field /x c.s.o', 'field /x c.s.o #2']);
});
