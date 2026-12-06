import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { accessKey } from '../src/client.ts';
import { adminAccess } from '../src/admin.ts';
import { backupAccess, cronAccess, driftAccess, firmwareAccess, healthAccess, healthNeeds, historyAccess, monitorAccess, packagesAccess, servicesAccess } from '../src/page-access.ts';
import { fixWithheld, loadHealthPage } from '../src/health-page.ts';
import { configs } from './fixtures/health-default.ts';
import { healthRouter } from './fixtures/health-router.ts';
import { mayRead, mayWrite, navigation, pageChecks, PAGES } from '../src/pages.ts';
import { aclDescription } from '../src/views/logins.ts';

// the package's ACL file
const acl = JSON.parse(readFileSync(new URL('../../../packages/sewr/root/usr/share/rpcd/acl.d/sewr.json', import.meta.url), 'utf8'));

// [group, read|write] of every grant of object.method
function grants(object: string, method: string): string[] {
	return Object.entries<any>(acl).flatMap(([group, g]) => (['read', 'write'] as const)
		.filter(how => g[how]?.ubus?.[object]?.includes(method)).map(how => `${group}:${how}`));
}

// rpcd's glob (fnmatch: * and ?)
const glob = (pattern: string) => new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`);

// What rpcd grants a login of these read and write lists: a group's read
// part when a read or a write entry matches its name (write implies read),
// its write part when a write entry does. Ubus calls are granted by either
// part; uci configs as read or write.
function login(read: string[], write: string[] = []): Map<string, boolean> {
	const granted = new Set<string>();
	const matches = (list: string[], group: string) => list.some(p => glob(p).test(group));
	for (const [group, g] of Object.entries<any>(acl)) {
		for (const how of ['read', 'write'] as const) {
			if (!matches(how === 'read' ? [...read, ...write] : write, group)) continue;
			for (const [object, methods] of Object.entries<string[]>(g[how]?.ubus ?? {})) for (const m of methods) granted.add(`ubus:${object}:${m}`);
			for (const config of g[how]?.uci ?? []) granted.add(`uci:${config}:${how}`);
		}
	}
	const checks = [...pageChecks(PAGES), ...Object.values(backupAccess), ...Object.values(firmwareAccess), ...Object.values(cronAccess),
		...Object.values(servicesAccess), ...Object.values(monitorAccess), ...Object.values(packagesAccess), ...Object.values(adminAccess), ...Object.values(historyAccess), ...Object.values(driftAccess),
		...Object.values(healthAccess), ...healthNeeds.read, ...healthNeeds.write];
	return new Map(checks.map(c => [accessKey(c), granted.has(accessKey(c))]));
}

const page = (path: string) => PAGES.find(p => p.path === path)!;
const may = (s: Map<string, boolean>, c: Parameters<typeof accessKey>[0]) => s.get(accessKey(c)) === true;

test('every group is sewr* or a private one, private-sewr-watch-* or private-sewr-secret-* (never matched by sewr*)', () => {
	for (const group of Object.keys(acl)) assert.match(group, /^(sewr($|-)|private-sewr-(watch|secret)-[a-z]+$)/, group);
});

test('every package\'s group description: a short first sentence, the summary Logins shows', () => {
	const dir = new URL('../../../packages/', import.meta.url);
	const files = readdirSync(dir).flatMap(p => {
		const d = new URL(`${p}/root/usr/share/rpcd/acl.d/`, dir);
		return existsSync(d) ? readdirSync(d).map(f => new URL(f, d)) : [];
	});
	assert.ok(files.length >= 8);
	for (const f of files) for (const [name, g] of Object.entries<any>(JSON.parse(readFileSync(f, 'utf8')))) {
		const { summary } = aclDescription(g.description);
		assert.ok(summary.endsWith('.') && summary.length <= 130, `${name}: ${summary}`);
		// (sewr-logins keeps the first 1000 characters: DESCRIPTION_MAX)
		assert.ok(g.description.length <= 1000, `${name}: ${g.description.length} characters`);
	}
});

test('the status pages\' calls: each in one group; hosts and processes private reads, kill and scan write', () => {
	const want: Record<keyof typeof monitorAccess, string> = {
		stats: 'sewr-monitor:read', routes: 'sewr-monitor:read', policy: 'sewr-monitor:read', tables: 'sewr-monitor:read', helpers: 'sewr-monitor:read', dmesg: 'sewr-monitor:read',
		processes: 'private-sewr-watch-processes:read', kill: 'sewr-kill:write',
		neighbours: 'private-sewr-watch-hosts:read', conntrack: 'private-sewr-watch-hosts:read',
		scan: 'sewr-scan:write',
	};
	for (const [k, c] of Object.entries(monitorAccess)) assert.deepEqual(grants(c.object, c.function), [want[k as keyof typeof want]], k);
	// the plain status group (what `noaccess` has) grants none of them
	assert.equal(acl['sewr'].read.ubus['sewr-monitor'], undefined);
	// a scan only through the plugin (its lock and interval): no group grants rpcd's own
	assert.deepEqual(grants('iwinfo', 'scan'), []);
});

test('rc.local, the crontabs and backups: private secret groups, read to read them, write to change them', () => {
	assert.deepEqual(grants(servicesAccess.rcLocal.object, servicesAccess.rcLocal.function), ['private-sewr-secret-rclocal:read']);
	assert.deepEqual(grants(servicesAccess.setRcLocal.object, servicesAccess.setRcLocal.function), ['private-sewr-secret-rclocal:write']);
	assert.deepEqual(grants('sewr-cron', 'users'), ['private-sewr-secret-cron:read']);
	assert.deepEqual(grants('sewr-cron', 'crontab'), ['private-sewr-secret-cron:read']);
	assert.deepEqual(grants('sewr-cron', 'set_crontab'), ['private-sewr-secret-cron:write']);
	for (const m of ['backup', 'backup_read', 'backup_discard', 'keep']) assert.deepEqual(grants('sewr-backup', m), ['private-sewr-secret-backup:read'], m);
	assert.deepEqual(grants('sewr-backup', 'set_keep'), ['private-sewr-secret-backup:write']);
	// the LEDs (with their colours and the USB ports) stay plain settings reading
	assert.deepEqual(grants('sewr-system', 'leds'), ['sewr-settings:read']);
});

test('the firewall\'s custom rules\' files and fw4\'s check go with the settings: read to read them and check, write for a new file', () => {
	assert.deepEqual(grants('sewr-firewall', 'include'), ['sewr-settings:read']);
	assert.deepEqual(grants('sewr-firewall', 'check'), ['sewr-settings:read']);
	assert.deepEqual(grants('sewr-firewall', 'write_include'), ['sewr-settings:write']);
	// (nft reads what an edited include's text includes, as root)
	assert.deepEqual(grants('sewr-firewall', 'check_include'), ['sewr-settings:write']);
});

test('state reads are read grants of their groups (AUDIT A-15); what acts stays write', () => {
	const reads: [string, string][] = [
		['sewr-diag', 'tools'], ['sewr-backup', 'reset_info'], ['sewr-backup', 'upload_info'],
		['sewr-firmware', 'info'], ['sewr-firmware', 'status'], ['sewr-firmware', 'upload_info'], ['sewr-packages', 'upload_info'],
	];
	for (const [o, m] of reads) assert.deepEqual(grants(o, m), [`${o}:read`], `${o} ${m}`);
	const writes: [string, string][] = [
		['sewr-diag', 'run'], ['sewr-backup', 'upload'], ['sewr-backup', 'restore'], ['sewr-backup', 'factory_reset'],
		['sewr-firmware', 'upload'], ['sewr-firmware', 'check_upload'], ['sewr-firmware', 'upgrade'], ['sewr-firmware', 'discard'],
	];
	for (const [o, m] of writes) assert.deepEqual(grants(o, m), [`${o}:write`], `${o} ${m}`);
});

test('pages, a viewer (read sewr*): firmware, backup and diagnostics state, no acting; no private page', () => {
	const s = login(['sewr*']);
	for (const p of ['/firmware', '/backup', '/diagnostics', '/packages']) {
		assert.equal(mayRead(s, page(p)), true, p);
		assert.equal(mayWrite(s, page(p)), false, p);
	}
	for (const p of ['/graphs', '/routing', '/kernel-log']) assert.equal(mayRead(s, page(p)), true, p);
	assert.deepEqual(navigation(PAGES, s).hidden.map(p => p.path), ['/wireless/scan', '/processes', '/connections', '/cron', '/history']);
	assert.deepEqual(navigation(PAGES, s).hiddenAcls, ['sewr-scan', 'private-sewr-watch-processes', 'private-sewr-watch-hosts', 'private-sewr-secret-cron', 'private-sewr-secret-history']);
	for (const c of [firmwareAccess.status, backupAccess.resetInfo]) assert.equal(may(s, c), true, c.function);
	for (const c of [backupAccess.backup, backupAccess.read, backupAccess.keep, servicesAccess.rcLocal, monitorAccess.neighbours, cronAccess.users]) assert.equal(may(s, c), false, c.function);
});

test('pages, a watching viewer (read sewr*, private-sewr-watch*): processes and connections, no killing, no secrets', () => {
	const s = login(['sewr*', 'private-sewr-watch*']);
	assert.equal(mayRead(s, page('/processes')), true);
	assert.equal(mayWrite(s, page('/processes')), false);
	assert.equal(mayRead(s, page('/connections')), true);
	assert.equal(may(s, monitorAccess.neighbours), true);
	assert.equal(mayRead(s, page('/cron')), false);
	for (const c of [backupAccess.backup, servicesAccess.rcLocal]) assert.equal(may(s, c), false, c.function);
});

test('pages, a secrets reader (read sewr*, private-sewr-secret*): crontabs, rc.local, a backup and its keep list, changing none', () => {
	const s = login(['sewr*', 'private-sewr-secret*']);
	assert.equal(mayRead(s, page('/cron')), true);
	assert.equal(mayWrite(s, page('/cron')), false);
	for (const c of [backupAccess.backup, backupAccess.read, backupAccess.keep, servicesAccess.rcLocal, cronAccess.users]) assert.equal(may(s, c), true, c.function);
	for (const c of [backupAccess.setKeep, servicesAccess.setRcLocal, cronAccess.write, backupAccess.restore]) assert.equal(may(s, c), false, c.function);
	assert.equal(mayRead(s, page('/processes')), false);
});

test('pages, a full admin (write sewr*, private-sewr*) opens and changes every page; read sewr only opens the overview\'s', () => {
	const s = login([], ['sewr*', 'private-sewr*']);
	for (const p of PAGES) assert.equal(mayRead(s, p), true, p.path);
	for (const p of PAGES.filter(p => p.needs?.write)) assert.equal(mayWrite(s, p), true, p.path);
	assert.ok([...s.values()].every(Boolean));
	const plain = login(['sewr']);
	assert.deepEqual(navigation(PAGES, plain).groups.flatMap(g => g.pages.map(p => p.path)), ['/', '/wireless', '/log', '/settings']);
});

test('the feeds: a private secret group; the logins listed as sewr-logins\' read, changed as its write', () => {
	assert.deepEqual(grants('sewr-packages', 'feeds'), ['private-sewr-secret-feeds:read']);
	assert.deepEqual(grants('sewr-packages', 'set_feed'), ['private-sewr-secret-feeds:write']);
	assert.deepEqual(grants('sewr-logins', 'list'), ['sewr-logins:read']);
	for (const m of ['set', 'remove']) assert.deepEqual(grants('sewr-logins', m), ['sewr-logins:write'], m);
	const viewer = login(['sewr*']);
	assert.equal(may(viewer, adminAccess.logins), true);
	for (const c of [adminAccess.setLogin, adminAccess.removeLogin, packagesAccess.feeds, packagesAccess.setFeed]) assert.equal(may(viewer, c), false, c.function);
	const secrets = login(['sewr*', 'private-sewr-secret*']);
	assert.equal(may(secrets, packagesAccess.feeds), true);
	assert.equal(may(secrets, packagesAccess.setFeed), false);
});

test('the Backup page opens with either group\'s read: sewr-backup\'s or private-sewr-secret-backup\'s', () => {
	const backup = page('/backup');
	assert.equal(mayRead(login(['sewr-backup']), backup), true);
	assert.equal(mayRead(login(['private-sewr-secret-backup']), backup), true);
	assert.equal(mayRead(login(['sewr']), backup), false);
	assert.equal(mayRead(undefined, backup), undefined);
	assert.equal(mayWrite(login(['private-sewr-secret-backup']), backup), false);
	assert.deepEqual(navigation(PAGES, login(['sewr'])).hiddenAcls.filter(a => a.includes('backup')), ['sewr-backup or private-sewr-secret-backup']);
});

test('the History page: a private secret group\'s read (the values changed, secrets too); its Undo stages through sewr-settings\' write', () => {
	assert.deepEqual(grants('sewr', 'history'), ['private-sewr-secret-history:read']);
	const history = page('/history');
	assert.equal(history.group, 'System');
	assert.equal(history.acl, 'private-sewr-secret-history');
	assert.equal(mayRead(login(['sewr*']), history), false);
	assert.equal(mayRead(login(['sewr*', 'private-sewr-watch*']), history), false);
	const secrets = login(['sewr*', 'private-sewr-secret*']);
	assert.equal(mayRead(secrets, history), true);
	assert.equal(mayWrite(secrets, history), false);
	assert.equal(mayRead(login(['private-sewr-secret-history']), history), true);
	const admin = login([], ['sewr*', 'private-sewr*']);
	assert.equal(mayWrite(admin, history), true);
	// sewr-settings' write without the history: no page
	assert.equal(mayRead(login([], ['sewr*']), history), false);
});

// the Overview's configs changed outside sewr: names only, so the plain
// status group reads them; Seen moves what the router watches, so it's
// written with the settings
test('drift: the sewr group\'s read (names, no values); Seen sewr-settings\' write', () => {
	assert.deepEqual(grants('sewr', 'drift'), ['sewr:read']);
	assert.deepEqual(grants('sewr', 'drift_seen'), ['sewr-settings:write']);
	const status = login(['sewr']);
	assert.equal(may(status, driftAccess.read), true);
	assert.equal(may(status, driftAccess.seen), false);
	const viewer = login(['sewr*']);
	assert.equal(may(viewer, driftAccess.read), true);
	assert.equal(may(viewer, driftAccess.seen), false);
	assert.equal(may(login([], ['sewr*']), driftAccess.seen), true);
});

// root's SSH password off (the Health page's fix) tells SSH servers from
// sessions by sewr-monitor processes' marks (procd's main pids), so a
// login short of '*' gets it: the processes tier, the log (sewr) and
// dropbear's uci write (sewr-settings). procd's service list, which shows
// every service's command line and environment unmasked, no group grants
test('the Health page\'s SSH fix: offered to a login with the processes tier, the log and dropbear\'s write; no group grants service list', async () => {
	assert.deepEqual(grants('service', 'list'), []);
	assert.deepEqual(grants(healthAccess.processes.object, healthAccess.processes.function), ['private-sewr-watch-processes:read']);
	const s = login(['private-sewr-watch-processes'], ['sewr*']);
	for (const [k, c] of Object.entries(healthAccess)) assert.equal(may(s, c), true, k);
	// on a router whose log shows root's key and whose processes reply marks dropbear's server
	const FP = 'SHA256:FzEpfVDWu995DzFYg1pBkPmldQ3g+y6Hj+yr30N+VPw';
	const r = healthRouter(configs(), {
		'sewr-system.keys': { keys: [{ line: 1, type: 'ssh-ed25519', key: 'AAAAC3NzaC1lZDI1NTE5AAAAINcBHPmNZJBihEym7fY6twr7y4+7kv5Jq6JLOK1agh9M', comment: 'me' }] },
		'log.read': { log: [{ id: 1, priority: 85, time: 0, msg: `dropbear[1340]: Pubkey auth succeeded for 'root' with ssh-ed25519 key ${FP} from 192.0.2.10:50022` }] },
		'sewr-monitor.processes': { processes: [{ pid: 1300, ppid: 1, comm: 'dropbear', cmd: '/usr/sbin/dropbear -F -p 22', start: '1', service: 'dropbear', instance: 'instance1' }], truncated: false, services: true },
	});
	const h = await loadHealthPage(r.ubus, s, { recheckMs: 0 });
	const f = h.findings.find(x => x.id === 'ssh-password:main');
	assert.ok(f?.fix);
	assert.equal(fixWithheld(f, h.facts, h.fixes), undefined);
	assert.ok(!r.requests.flat().includes('service.list'));
	// without the processes tier: not offered, and why
	const plain = login([], ['sewr*']);
	const p = await loadHealthPage(r.ubus, plain, { recheckMs: 0 });
	assert.match(fixWithheld(p.findings.find(x => x.id === 'ssh-password:main')!, p.facts, p.fixes)!, /can't see the router's processes/);
});
