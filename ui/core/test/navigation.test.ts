import assert from 'node:assert/strict';
import { test } from 'node:test';
import { accessKey } from '../src/client.ts';
import { uciNeeds } from '../src/access.ts';
import { groupPages, hiddenPagesText, mayRead, mayWrite, navigation, PAGE_GROUPS, pageAcl, pageChecks, type PageInfo, PAGES, pageSlug, narrowWindow, navFits } from '../src/pages.ts';

// rpcd's answers: everything allowed but what's listed
const answers = (denied: string[] = []) =>
	new Map(pageChecks(PAGES).map(c => [accessKey(c), !denied.includes(accessKey(c))]));

test('pages: every page has a group, a unique path and title', () => {
	assert.equal(new Set(PAGES.map(p => p.path)).size, PAGES.length);
	assert.equal(new Set(PAGES.map(p => p.title)).size, PAGES.length);
	assert.ok(PAGES.every(p => PAGE_GROUPS.includes(p.group)));
	assert.equal(PAGES[0].path, '/');
});

test('navigation: nothing before rpcd answered, then by group in the catalog\'s order', () => {
	assert.deepEqual(navigation(PAGES, undefined).groups.map(g => g.pages.map(p => p.path)), [['/', '/wireless', '/log'], ['/settings']]);
	assert.deepEqual(navigation(PAGES, undefined).hidden, []);
	const all = navigation(PAGES, answers());
	assert.deepEqual(all.groups.map(g => g.group), ['Status', 'Network', 'System', 'Plugins']);
	assert.deepEqual(all.groups.flatMap(g => g.pages), PAGES);
	assert.equal(all.hidden.length, 0);
	assert.equal(hiddenPagesText(all.hidden, all.hiddenAcls), undefined);
});

test('navigation: pages the ACL doesn\'t grant are left out and said, with the groups that grant them', () => {
	const n = navigation(PAGES, answers(['ubus:sewr-monitor:processes', 'uci:system:read', 'ubus:sewr-monitor:conntrack']));
	assert.deepEqual(n.hidden.map(p => p.title), ['Processes', 'Connections', 'System']);
	assert.deepEqual(n.hiddenAcls, ['private-sewr-watch-processes', 'private-sewr-watch-hosts', 'sewr-settings']);
	assert.ok(!n.groups.flatMap(g => g.pages).some(p => p.title === 'System'));
	assert.equal(hiddenPagesText(n.hidden, n.hiddenAcls),
		'Not shown (no access): Processes, Connections, System. ACL groups: private-sewr-watch-processes, private-sewr-watch-hosts, sewr-settings.');
	const one = navigation(PAGES, answers(['uci:system:read']));
	assert.equal(hiddenPagesText(one.hidden, one.hiddenAcls),
		'Not shown (no access): System. ACL groups: sewr-settings.');
});

test('navigation: a group with nothing the session may open isn\'t listed', () => {
	const network = PAGES.filter(p => p.group === 'Network').flatMap(p => p.needs!.read.map(accessKey));
	assert.deepEqual(navigation(PAGES, answers(network)).groups.map(g => g.group), ['Status', 'System', 'Plugins']);
});

test('navigation: a page with an order goes among its group\'s pages by it; the built-in ones count as 50, ties keep the list\'s order', () => {
	const extra = (path: string, group: PageInfo['group'], order?: number): PageInfo => ({ path, title: path, group, ...(order !== undefined ? { order } : {}) });
	const all = [...PAGES, extra('/p/ddns', 'Services'), extra('/p/vnstat', 'Status', 0), extra('/p/nlbw', 'Status', 60), extra('/p/late', 'Status'),
		extra('/p/pbr', 'Network', 50), extra('/p/first', 'Services', 1)];
	const n = navigation(all, new Map(pageChecks(all).map(c => [accessKey(c), true])));
	assert.deepEqual(n.groups.map(g => g.group), ['Status', 'Network', 'System', 'Services', 'Plugins']);
	const paths = (g: string) => n.groups.find(x => x.group === g)!.pages.map(p => p.path);
	const status = PAGES.filter(p => p.group === 'Status').map(p => p.path);
	assert.deepEqual(paths('Status'), ['/p/vnstat', ...status, '/p/late', '/p/nlbw']);
	assert.deepEqual(paths('Network').at(-1), '/p/pbr');
	assert.deepEqual(paths('Services'), ['/p/first', '/p/ddns']);
	assert.deepEqual(groupPages(all, 'Status').map(p => p.path), paths('Status'));
});

test('pages: read and write access, and the ACL group', () => {
	const system = PAGES.find(p => p.path === '/system')!;
	assert.deepEqual(system.needs, uciNeeds('system'));
	assert.equal(pageAcl(system), 'sewr-settings');
	assert.equal(mayRead(undefined, system), undefined);
	assert.equal(mayRead(answers(), system), true);
	assert.equal(mayWrite(answers(), system), true);
	assert.equal(mayWrite(answers(['uci:system:write']), system), false);
	assert.equal(mayRead(answers(['uci:system:write']), system), true);
});

test('pageSlug: a path as a safe value, whatever a package names its page', () => {
	assert.equal(pageSlug('/'), 'overview');
	assert.equal(pageSlug('/network/wifi'), 'network-wifi');
	assert.equal(pageSlug('/kernel-log'), 'kernel-log');
	assert.equal(pageSlug('/p/vnstat2/Totals'), 'p-vnstat2-totals');
	assert.equal(pageSlug('/p/a b"><x/y_z'), 'p-a-b-x-y-z');
	assert.equal(pageSlug('/p/ünï'), 'p-n');
	assert.equal(pageSlug('/ü'), undefined);
	assert.equal(pageSlug(''), undefined);
	const long = pageSlug(`/p/${'a'.repeat(40)}/${'b'.repeat(40)}`)!;
	assert.equal(long.length, 64);
	assert.match(long, /^p-a+-b+$/);
	assert.match(pageSlug(`/p/${'a'.repeat(61)}/b`)!, /^p-a+$/, 'no hyphen left at the cut');
	for (const p of PAGES) assert.match(pageSlug(p.path)!, /^[a-z0-9]+(-[a-z0-9]+)*$/, p.path);
	assert.equal(new Set(PAGES.map(p => pageSlug(p.path))).size, PAGES.length, 'every page has its own');
});

test('narrowWindow: a phone either way up is, a desktop window is not; by the text size', () => {
	assert.equal(narrowWindow(393, 16), true);
	assert.equal(narrowWindow(740, 16), true);
	assert.equal(narrowWindow(1280, 16), false);
	assert.equal(narrowWindow(1280, 32), true);
});

test('navFits: the sidebar and the page fit when their columns do not outgrow the width', () => {
	assert.equal(navFits('210.4px 640px', 1280), true);
	assert.equal(navFits('210.4px 1069.6px', 1280), true, 'the page takes what is left');
	assert.equal(navFits('210.4px 640px', 850.4), true, 'exactly');
	assert.equal(navFits('210.4px 640px', 850.3), false, 'a hair under');
	assert.equal(navFits('210.4px 640px', 830), false);
	assert.equal(navFits('320px 640px', 800), false, 'a wide sidebar and the page');
	assert.equal(navFits('256px 640px', 895), false);
	assert.equal(navFits('256px 640px', 896), true);
	// the answer is of the columns and the width: asked twice, the same
	assert.equal(navFits('210.4px 640px', 850), navFits('210.4px 640px', 850));
	// not pixels: it fits (the sidebar is the default)
	assert.equal(navFits('none', 10), true);
	assert.equal(navFits('', 10), true);
	assert.equal(navFits('210px 1fr', 10), true);
});

test('navFits: tracks the browser rounds to six digits still fit a width they fill', () => {
	assert.equal(navFits('150.016px 11850px', 12000), true, 'Chromium: 6 significant digits, so 11849.984 is 11850');
	assert.equal(navFits('210.4px 14789.6px', 15000), true);
	assert.equal(navFits('150px 11900px', 12000), false, 'but not a real overflow');
	assert.equal(navFits('210.4px 640px', 850.3), false, 'and still exact at ordinary widths');
});
