// What each page that needs more than a UCI config asks rpcd for (its
// calls, by the rpcd ACL group that grants them), and what the session
// must be allowed to open the page (read) and to change what it shows
// (write). Apart from the pages' modules, so the page catalog (pages.ts),
// which the first page load carries, doesn't bring them along.

import { allowed, uciAccess, ubusAccess } from './client.ts';

// the sewr-monitor plugin's calls: the status pages beyond the overview,
// each granted by its own ACL group (sewr-monitor, sewr-scan, sewr-kill, and
// the private private-sewr-watch-processes and private-sewr-watch-hosts)
export const monitorAccess = {
	stats: ubusAccess('sewr-monitor', 'stats'),
	routes: ubusAccess('sewr-monitor', 'routes'),
	policy: ubusAccess('sewr-monitor', 'policy'),
	tables: ubusAccess('sewr-monitor', 'tables'),
	helpers: ubusAccess('sewr-monitor', 'helpers'),
	dmesg: ubusAccess('sewr-monitor', 'dmesg'),
	processes: ubusAccess('sewr-monitor', 'processes'),
	kill: ubusAccess('sewr-monitor', 'kill'),
	neighbours: ubusAccess('sewr-monitor', 'neighbours'),
	conntrack: ubusAccess('sewr-monitor', 'conntrack'),
	scan: ubusAccess('sewr-monitor', 'scan'),
};

export const graphsNeeds = { read: [monitorAccess.stats] };

export const connectionsNeeds = { read: [monitorAccess.conntrack] };

export const kernelLogNeeds = { read: [monitorAccess.dmesg] };

export const scanNeeds = { read: [monitorAccess.scan] };

export const processesNeeds = { read: [monitorAccess.processes], write: [monitorAccess.kill] };

export const routingNeeds = { read: [monitorAccess.routes] };

// the calls the Diagnostics page makes (the sewr-diag ACL group: the tools
// read, running one write)
export const diagNeeds = { read: [ubusAccess('sewr-diag', 'tools')], write: [ubusAccess('sewr-diag', 'run')] };

// rpcd's rc object (the Startup page, the sewr-services ACL group)
export const servicesAccess = {
	list: ubusAccess('rc', 'list'),
	init: ubusAccess('rc', 'init'),
	// /etc/rc.local (the private-sewr-secret-rclocal group: it may hold secrets)
	rcLocal: ubusAccess('sewr-system', 'rc_local'),
	setRcLocal: ubusAccess('sewr-system', 'set_rc_local'),
	// the start order (sewr-services, as rc's)
	order: ubusAccess('sewr-system', 'startup'),
	setOrder: ubusAccess('sewr-system', 'set_order'),
	useNewScript: ubusAccess('sewr-system', 'use_new_script'),
};

export const servicesNeeds = { read: [servicesAccess.list], write: [servicesAccess.init] };

// the Scheduled tasks page (the private-sewr-secret-cron ACL group)
export const cronAccess = {
	read: ubusAccess('sewr-cron', 'crontab'),
	write: ubusAccess('sewr-cron', 'set_crontab'),
	users: ubusAccess('sewr-cron', 'users'),
};

export const cronNeeds = { read: [cronAccess.read], write: [cronAccess.write] };

// the History page: the router's history of applies (the private
// private-sewr-secret-history ACL group: it holds the values changed,
// secrets too); its Undo stages changes (sewr-settings' write, and the
// configs' own uci grants, which rpcd checks per config as it stages)
export const historyAccess = {
	read: ubusAccess('sewr', 'history'),
	committed: ubusAccess('sewr', 'committed'),
	stage: ubusAccess('uci', 'set'),
};

export const historyNeeds = { read: [historyAccess.read], write: [historyAccess.committed, historyAccess.stage] };

// the Overview's line of configs changed outside sewr's apply (sewr
// drift: the sewr group's read, names only) and its Seen (drift_seen:
// sewr-settings' write); asked with the shell's first access checks, so
// the Overview knows before it asks
export const driftAccess = {
	read: ubusAccess('sewr', 'drift'),
	seen: ubusAccess('sewr', 'drift_seen'),
};

export const driftNeeds = [driftAccess.read, driftAccess.seen];

// the shell's notices from the router (sewr notices: the sewr group's
// read), asked with the shell's first access checks
export const noticesAccess = ubusAccess('sewr', 'notices');
// sewr-app-owut: its check (the Firmware page), the opt-in (the setting's
// write) and the upgrade by owut (the new firmware notice's Upgrade)
export const owutAccess = { status: ubusAccess('owut-sewr', 'status'), setCheck: ubusAccess('owut-sewr', 'set_check'), upgrade: ubusAccess('owut-sewr', 'upgrade') };
// what the session may of the upgrade by owut: see the check, start it
// (owut-sewr's write, sewr-firmware's upgrade, which the plugin asks too,
// and the job's read to follow it), stop it (the job's stop)
const owutWith = { flash: ubusAccess('sewr-firmware', 'upgrade'), job: ubusAccess('sewr-packages', 'job'), stop: ubusAccess('sewr-packages', 'stop') };
export const owutNeeds = [owutAccess.status, owutAccess.upgrade, ...Object.values(owutWith)];
export function owutGrant(access: Map<string, boolean> | undefined): { see: boolean; upgrade: boolean; stop: boolean } {
	const see = allowed(access, [owutAccess.status]) === true;
	const upgrade = allowed(access, [owutAccess.upgrade, owutWith.flash, owutWith.job]) === true;
	return { see, upgrade, stop: upgrade && allowed(access, [owutWith.stop]) === true };
}
export const noticesNeeds = [noticesAccess, owutAccess.setCheck, ...owutNeeds];

// the calls of the Backup page: the sewr-backup ACL group (reset_info and
// upload_info read, restoring and resetting write) and the private
// private-sewr-secret-backup (making a backup and the keep list read,
// changing the list write)
export const backupAccess = {
	backup: ubusAccess('sewr-backup', 'backup'),
	read: ubusAccess('sewr-backup', 'backup_read'),
	upload: ubusAccess('sewr-backup', 'upload'),
	discard: ubusAccess('sewr-backup', 'discard'),
	check: ubusAccess('sewr-backup', 'check_upload'),
	restore: ubusAccess('sewr-backup', 'restore'),
	resetInfo: ubusAccess('sewr-backup', 'reset_info'),
	reset: ubusAccess('sewr-backup', 'factory_reset'),
	keep: ubusAccess('sewr-backup', 'keep'),
	setKeep: ubusAccess('sewr-backup', 'set_keep'),
	// the installed packages' list a restore left (sewr-backup's read), and raw flash (the partitions: sewr-backup's read; their contents: private-sewr-secret-backup's)
	packageList: ubusAccess('sewr-backup', 'package_list'),
	forgetList: ubusAccess('sewr-backup', 'forget_package_list'),
	flashList: ubusAccess('sewr-backup', 'flash_list'),
	flashRead: ubusAccess('sewr-backup', 'flash_read'),
};

// opened with either group's read: sewr-backup's (whether the router can
// be reset) or private-sewr-secret-backup's (making a backup, the keep list)
export const backupNeeds = { read: [], anyRead: [backupAccess.resetInfo, backupAccess.backup], write: [backupAccess.upload, backupAccess.check, backupAccess.restore] };

// the calls of the Firmware page (the sewr-firmware ACL group: info and
// status read, uploading and flashing write)
export const firmwareAccess = {
	info: ubusAccess('sewr-firmware', 'info'),
	upload: ubusAccess('sewr-firmware', 'upload'),
	check: ubusAccess('sewr-firmware', 'check_upload'),
	upgrade: ubusAccess('sewr-firmware', 'upgrade'),
	status: ubusAccess('sewr-firmware', 'status'),
	discard: ubusAccess('sewr-firmware', 'discard'),
};

export const firmwareNeeds = { read: [firmwareAccess.info], write: [firmwareAccess.upload, firmwareAccess.check, firmwareAccess.upgrade] };

// the Packages page (the sewr-packages ACL group; the overview asks
// upgradable too)
export const packagesAccess = {
	list: ubusAccess('sewr-packages', 'list'),
	upgradable: ubusAccess('sewr-packages', 'upgradable'),
	search: ubusAccess('sewr-packages', 'search'),
	job: ubusAccess('sewr-packages', 'job'),
	info: ubusAccess('sewr-packages', 'info'),
	start: ubusAccess('sewr-packages', 'start'),
	stop: ubusAccess('sewr-packages', 'stop'),
	// the feeds' URLs can hold credentials (the private-sewr-secret-feeds group)
	feeds: ubusAccess('sewr-packages', 'feeds'),
	setFeed: ubusAccess('sewr-packages', 'set_feed'),
	upload: ubusAccess('sewr-packages', 'upload'),
	// downloading a package from a URL (write; it then is an upload)
	fetch: ubusAccess('sewr-packages', 'fetch'),
	// LuCI's translations offered with an install (read)
	translations: ubusAccess('sewr-packages', 'translations'),
	// installing an upload no key the router has signed (sewr-packages-untrusted)
	untrusted: ubusAccess('sewr-packages', 'start_untrusted'),
};

export const packagesNeeds = {
	read: [packagesAccess.list, packagesAccess.upgradable, packagesAccess.search, packagesAccess.job],
	write: [packagesAccess.start, packagesAccess.stop],
};

// the Health page (health-checks.ts): the configs as committed (sewr
// committed, sewr-settings' read; each config's own uci read too, which
// the plugin checks), the system's facts (system info: the sewr group);
// with each of these, its check: rc list (sewr-services' read: the
// services, with sewr pending: none while an apply waits), sewr-system
// keys (sewr-admin's read: SSH's password), and for SSH's fix the log
// (the sewr group) and the processes (private-sewr-watch-processes),
// asked with services: its reply then marks procd's services' main pids,
// the SSH servers. procd's own service list isn't asked (no group in
// sewr's own ACL grants it: it shows every service's command line and
// environment unmasked). Its fix stages
// changes (sewr-settings' write, and dropbear's own uci write). So a
// login with write 'sewr*' and read 'private-sewr-watch-processes' gets
// the fix, not only root's '*'. Asked with the shell's first access
// checks (healthNeeds), so the Overview knows before it asks.
export const healthAccess = {
	committed: ubusAccess('sewr', 'committed'),
	services: ubusAccess('rc', 'list'),
	pending: ubusAccess('sewr', 'pending'),
	keys: ubusAccess('sewr-system', 'keys'),
	log: ubusAccess('log', 'read'),
	processes: ubusAccess('sewr-monitor', 'processes'),
	stage: ubusAccess('uci', 'set'),
	changes: ubusAccess('uci', 'changes'),
	dropbear: uciAccess('dropbear', 'write'),
};

export const healthNeeds = { read: [healthAccess.committed, ubusAccess('system', 'info')], write: [healthAccess.stage, healthAccess.changes] };

// what the page reads beyond its needs, for the shell's first access checks
export const healthMore = [healthAccess.services, healthAccess.keys, healthAccess.log, healthAccess.processes, healthAccess.dropbear];

// Forms a page shows only to a session allowed more than the page needs
// (Administration's web server: uhttpd), for the search (search-forms.ts):
// the clients ask for these with the pages' checks, so the search's one
// access check knows them.
export const webSettingsNeeds = { read: [uciAccess('uhttpd', 'read')] };
export const searchFormChecks = [...webSettingsNeeds.read];

// What sewr's own definitions (built-in-defs.ts) call, for the shells'
// first access checks: builtInChecks(checkBuiltIns()) written out, so the
// web asks them at once without loading the checker (its built-ins chunk
// loads only when such a page opens). A test keeps the two equal
// (built-in-defs.test.ts). System log: logd's log read; Kernel log:
// sewr-monitor's dmesg; Processes: its processes, and kill for the buttons;
// Connections: its conntrack, the DHCP leases (odhcpd's, dnsmasq's file:
// leases.ts' leaseCalls) and the interfaces' addresses.
export const BUILT_IN_ACCESS = [
	ubusAccess('log', 'read'), monitorAccess.dmesg, monitorAccess.processes, monitorAccess.kill,
	monitorAccess.conntrack, ubusAccess('dhcp', 'ipv4leases'), ubusAccess('file', 'read'),
	{ scope: 'file', object: '/tmp/dhcp.leases', function: 'read' }, ubusAccess('network.interface', 'dump'),
];
