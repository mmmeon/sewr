// sewr.apk's official_urls and feed_of: which feed an upgrade comes from,
// as the Packages page offers it (OpenWrt's own by name, any other as '');
// broken and error_count: the packages an earlier run left broken, and
// the errors apk's summary counts.
// kernel_replaced: whether a run replaced the kernel or a module.
// release_cmp, branch_cmp, RELEASE, VERSION: OpenWrt's versions (sewr-app-owut's).
// url_error: the URLs a download takes; i18n_pattern: LuCI's translations
// for a package; argv: install of several names.
// Prints a line per check, "ok   …" or "FAIL …"; nothing on the router
// changes. On the router or dev container (ucode, sewr.apk installed):
//   ucode apk-unit.uc
import * as apk from 'sewr.apk';

let fails = 0;
function check(what, got, want) {
	const ok = sprintf('%J', got) == sprintf('%J', want);
	if (!ok)
		fails++;
	printf('%s %s%s\n', ok ? 'ok  ' : 'FAIL', what, ok ? '' : sprintf(': %J, not %J', got, want));
}

const R = 'https://downloads.openwrt.org/releases/25.12.6';
const M = 'https://mirror.example.org/openwrt/releases/25.12.6';
const dist = join('\n', [
	'# OpenWrt\'s feeds, on a mirror',
	M + '/targets/ath79/generic/packages/packages.adb',
	'@tag v3 ' + M + '/packages/mips_24kc/base/packages.adb',
	'v2 ' + M + '/packages/mips_24kc/luci/packages.adb',
	'',
	'  ' + M + '/targets/ath79/generic/kmods/6.12.112-1-7f15/packages.adb  ',
	'/local/path/packages.adb',
]);
const official = apk.official_urls(dist);
check('official_urls: the URLs, past a tag, v2/v3 and spaces; no comments or paths', sort(keys(official)), sort([
	M + '/targets/ath79/generic/packages/packages.adb', M + '/packages/mips_24kc/base/packages.adb',
	M + '/packages/mips_24kc/luci/packages.adb', M + '/targets/ath79/generic/kmods/6.12.112-1-7f15/packages.adb',
]));
check('official_urls: no text, none', apk.official_urls(null), {});

const db = 'lib/apk/db/installed';
for (let f in [ 'base', 'luci', 'packages', 'routing', 'telephony', 'video' ])
	check('feed_of: downloads.openwrt.org ' + f, apk.feed_of([ db, R + '/packages/mips_24kc/' + f + '/packages.adb' ], {}), f);
check('feed_of: a mirror distfeeds.list has, by its name', apk.feed_of([ M + '/packages/mips_24kc/luci/packages.adb' ], official), 'luci');
check('feed_of: the target\'s own packages', apk.feed_of([ R + '/targets/ath79/generic/packages/packages.adb' ], {}), 'target');
check('feed_of: the target\'s kernel modules', apk.feed_of([ M + '/targets/ath79/generic/kmods/6.12.112-1-7f15/packages.adb' ], official), 'kmods');
check('feed_of: an official URL of another shape', apk.feed_of([ R + '/odd.adb' ], {}), 'other');
check('feed_of: another feed', apk.feed_of([ 'https://wrt.example.org/packages.adb' ], official), '');
check('feed_of: a mirror distfeeds.list doesn\'t have is another feed', apk.feed_of([ M + '/packages/mips_24kc/routing/packages.adb' ], official), '');
check('feed_of: OpenWrt\'s own wins where both have it', apk.feed_of([ 'https://wrt.example.org/packages.adb', R + '/packages/mips_24kc/base/packages.adb' ], {}), 'base');
check('feed_of: only the installed database, another feed', apk.feed_of([ db ], official), '');
check('feed_of: no list, another feed', apk.feed_of(null, official), '');
check('feed_of: a feed name with a slash or shell text is no name', apk.feed_of([ R + '/packages/mips_24kc/$(x)/packages.adb' ], {}), 'other');

const db = join('\n', [
	'C:Q1abc', 'P:base-files', 'V:1718', 'f:fS', 'F:rom', 'R:note', '',
	'P:sewr', 'V:0.1.3-r1', 'f:S', '',
	'P:hook', 'V:1', 'f:s', '',
	'P:xattr-only', 'V:1', 'f:x', '',
	'P:$(bad)', 'V:1', 'f:f', '',
	'P:plain', 'V:1', '',
]);
check('broken: files (f) or a script (s) that failed; not S or x alone, nor a name that\'s no name', apk.broken(db), [ 'base-files', 'hook' ]);
check('broken: no database, none', apk.broken(null), []);
check('broken: an f: line after a blank line belongs to no package', apk.broken('P:a\n\nf:f\n'), []);
check('error_count: one error', apk.error_count('(1/1) Upgrading x\n1 error; 34.2 MiB in 289 packages\n'), 1);
check('error_count: errors', apk.error_count('ERROR: x\n3 errors; 1 MiB in 2 packages\n'), 3);
check('error_count: OK', apk.error_count('OK: 34.2 MiB in 289 packages\n'), 0);
check('error_count: the last summary counts', apk.error_count('2 errors; a\nOK: b\n'), 0);
check('error_count: no summary', apk.error_count('ERROR: unable to select packages\n'), 0);

const kdb = (k, m, o) => join('\n', [ 'P:kernel', 'V:' + k, '', 'P:kmod-veth', 'V:' + m, '', 'P:other', 'V:' + o, '' ]);
check('kernel_versions: kernel and kmod-*, nothing else', apk.kernel_versions(kdb('6.12.1-1', '6.12.1-1', '1')), { kernel: '6.12.1-1', 'kmod-veth': '6.12.1-1' });
check('kernel_replaced: the kernel at another version', apk.kernel_replaced(kdb('6.12.1-1', '6.12.1-1', '1'), kdb('6.12.2-1', '6.12.1-1', '1')), true);
check('kernel_replaced: a module at another version', apk.kernel_replaced(kdb('1', '1', '1'), kdb('1', '2', '1')), true);
check('kernel_replaced: a module newly installed, not', apk.kernel_replaced('P:kernel\nV:1\n', kdb('1', '1', '1')), false);
check('kernel_replaced: only another package changed', apk.kernel_replaced(kdb('1', '1', '1'), kdb('1', '1', '2')), false);
check('kernel_replaced: a module removed', apk.kernel_replaced(kdb('1', '1', '1'), 'P:kernel\nV:1\n'), false);
check('kernel_replaced: no database', apk.kernel_replaced(null, null), false);
check('kernel_replaced: kmod- alone is no module', apk.kernel_replaced('', 'P:kmod-\nV:1\n'), false);

check('release_cmp: an rc before its release, that before the next', [ apk.release_cmp('25.12.0-rc1', '25.12.0'), apk.release_cmp('25.12.1', '25.12.0'), apk.release_cmp('24.10.8', '24.10.8') ], [ -1, 1, 0 ]);
check('release_cmp: by number, not text', apk.release_cmp('25.12.10', '25.12.9'), 1);
check('release_cmp: not a release, null', [ apk.release_cmp('SNAPSHOT', '25.12.0'), apk.release_cmp('25.12.0', null) ], [ null, null ]);
check('branch_cmp: 24.10 before 25.12', apk.branch_cmp('24.10', '25.12'), -1);
check('RELEASE and VERSION: a release; a snapshot only a version', [ !!match('25.12.0-rc1', apk.RELEASE), !!match('25.12-SNAPSHOT', apk.RELEASE), !!match('25.12-SNAPSHOT', apk.VERSION), !!match('25.12.6; reboot', apk.VERSION) ], [ true, false, true, false ]);

for (let u in [ 'https://downloads.openwrt.org/releases/25.12.5/packages/x86_64/luci/luci-i18n-firewall-de-26.330.28933~0ffd555.apk',
                'https://example.org:8443/a.apk?x=1&y=%20', 'https://[fd00::1]:443/a.apk', 'https://example.org', 'https://example.org/[a]' ])
	check('url_error: taken: ' + u, apk.url_error(u, false), null);
check('url_error: http only with http', [ apk.url_error('http://example.org/a.apk', false), apk.url_error('http://example.org/a.apk', true), apk.url_error('http://example.org/a.apk', 1) ], [ 'http', null, 'http' ]);
check('url_error: a user name or password', [ apk.url_error('https://u:p@example.org/a', true), apk.url_error('https://u@example.org/a', false) ], [ 'credentials', 'credentials' ]);
for (let u in [ null, '', 'ftp://example.org/a', 'file:///etc/passwd', '/tmp/a.apk', '-O/tmp/x', 'HTTPS://example.org/a', 'https://example.org/a b',
                'https://example.org/a#f', 'https://example.org/a"b', "https://example.org/a'b", 'https://example.org/a\\b', 'https://example.org/a`id`',
                'https://example.org/a{b}', 'https://example.org/a<b>', 'https://example.org/a|b', 'https://example.org/a^b', 'https://-x/a', 'https://x-/a',
                'https://example.org:0/a', 'https://example.org:65536/a', 'https://example.org:/a', 'https://ä.example/a', 'https://example.org/\n',
                'https://example.org/' + replace(sprintf('%2040s', ''), ' ', 'a') ])
	check(sprintf('url_error: refused: %J', type(u) == 'string' ? substr(u, 0, 40) : u), apk.url_error(u, true), 'invalid');
check('i18n_pattern: luci-TYPE-BASE, and a base translation', map([ 'luci-app-firewall', 'luci-app-package-manager', 'luci-mod-network', 'luci-i18n-base-pt-br' ], apk.i18n_pattern),
	[ 'luci-i18n-firewall-*', 'luci-i18n-package-manager-*', 'luci-i18n-network-*', 'luci-i18n-*-pt-br' ]);
check('i18n_pattern: none for what is no LuCI package or a translation', map([ 'luci-base', 'luci-i18n-firewall-de', 'luci-i18n-base-', 'whois', '-luci-app-x', 'luci-app-*' ], apk.i18n_pattern),
	[ null, null, null, null, null, null ]);
check('argv: install of several names after --', apk.argv('install', [ 'luci-app-firewall', 'luci-i18n-firewall-de' ], { simulate: true }),
	[ 'add', '--no-interactive', '--no-progress', '--simulate', '--', 'luci-app-firewall', 'luci-i18n-firewall-de' ]);
check('argv: install of one name, as before', apk.argv('install', 'whois', null), [ 'add', '--no-interactive', '--no-progress', '--', 'whois' ]);
check('argv: install of a name twice, or an option among them: none', [ apk.argv('install', [ 'a', 'a' ], null), apk.argv('install', [ 'a', '-v' ], null) ], [ null, null ]);
check('argv: fetch is no apk action', apk.argv('fetch', 'a', null), null);

if (fails)
	exit(1);
