// What the Backup page's checks put on the router (e2e/backup.ts in the
// browser, tui-forms.ts' backup scenario in the terminal), and putting it
// back: an installed packages' list (/etc/backup/installed_packages.txt,
// what a restore of a backup made with sysupgrade -k leaves) naming
// packages the router doesn't have, so the page offers them (installed
// only ever simulated), and an archive with a file outside /etc nothing
// covers, checked and never restored. Saved when it's put, put back when
// it's removed: the list as it was (none, or its own; the page's Forget
// this list removes it, and a backup made with the list puts one in the
// archive only), the plugin's package job files (the last job, its
// output) and the backup plugin's files (uploads, backups) the run left
// removed.

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RouterShell } from './startup-script.ts';

export const LIST = '/etc/backup/installed_packages.txt';
// the list put there: two added after the image (ticked), one of the image's, one installed
export const LIST_TEXT = 'dropbear\trom\nsewr-e2e-added-a\toverlay\nsewr-e2e-added-b\toverlay\nsewr-e2e-rom\trom\n';
export const OFFERED = ['sewr-e2e-added-a', 'sewr-e2e-added-b'];
const JOBS = '/var/run/rpcd/sewr-packages';
const BACKUPS = '/var/run/rpcd/sewr-backup';
// what the run replaces, kept on the router (so any run's clean-up finds it)
const KEPT = '/tmp/sewr-e2e-backup';
const JOB_FILES = 'job status output pid cut';

export function putBackupFixture(router: RouterShell): void {
	// (its marker written last: a save cut short has none, and is made again)
	router(`[ -e ${KEPT}/.saved ] || { rm -rf ${KEPT} && mkdir -p ${KEPT}/jobs && for f in ${JOB_FILES}; do [ -e ${JOBS}/$f ] && cp -p ${JOBS}/$f ${KEPT}/jobs/; done; `
		+ `ls -A ${BACKUPS} > ${KEPT}/.backups 2>/dev/null; if [ -e ${LIST} ]; then cp -p ${LIST} ${KEPT}/list; fi; [ -d /etc/backup ] && touch ${KEPT}/.dir; touch ${KEPT}/.saved; }; true`);
	router(`mkdir -p /etc/backup && cat > ${LIST}`, LIST_TEXT);
}

// the list as it was (none, or its own), the job files as they were
// (once the run's job ended), the backup plugin's files the run made
// removed; true if the list had to be put back
export function removeBackupFixture(router: RouterShell): boolean {
	const alive = router(`id=$(jsonfilter -i ${JOBS}/job -e @.id 2>/dev/null); for i in $(seq 1 31); do p=$(cat ${JOBS}/pid 2>/dev/null); [ -n "$id" ] && [ -n "$p" ] && { tr '\\0' '\\n' < /proc/$p/cmdline; } 2>/dev/null | grep -qxF "$id" || { echo gone; exit 0; }; [ $i -lt 31 ] && sleep 1; done; echo alive`).trim() === 'alive';
	if (alive) console.log(`warning: the router's package job still runs after 30 s: its files are left as they are (the ones before the run are in ${KEPT})`);
	const changed = router(`[ -e ${KEPT}/.saved ] || { echo none; exit 0; }; `
		+ `if [ -e ${KEPT}/list ]; then cmp -s ${KEPT}/list ${LIST} || { cp -p ${KEPT}/list ${LIST}; echo put; }; else [ -e ${LIST} ] && { rm -f ${LIST}; echo put; }; [ -e ${KEPT}/.dir ] || rmdir /etc/backup 2>/dev/null; fi; `
		+ `for f in $(ls -A ${BACKUPS} 2>/dev/null); do grep -qxF "$f" ${KEPT}/.backups 2>/dev/null || rm -rf "${BACKUPS}/$f"; done; true`).trim();
	if (!alive) router(`[ -e ${KEPT}/.saved ] && { for f in ${JOB_FILES}; do rm -f ${JOBS}/$f; [ -e ${KEPT}/jobs/$f ] && cp -p ${KEPT}/jobs/$f ${JOBS}/; done; rm -rf ${KEPT}; }; true`);
	return changed.includes('put');
}

// the list on the router now ('none' without one)
export const listText = (router: RouterShell) => router(`cat ${LIST} 2>/dev/null || echo none`);
// the backup plugin's files on the router now
export const backupFiles = (router: RouterShell) => router(`ls ${BACKUPS} 2>/dev/null || true`).trim().split('\n').filter(Boolean);

// A backup to check: the router's network config, and a file outside /etc
// nothing covers (not on the router): its path in the archive
export const OUTSIDE_PATH = 'root/sewr-e2e-outside.txt';
export function outsideArchive(dir: string): string {
	const root = mkdtempSync(join(tmpdir(), 'sewr-e2e-archive-'));
	try {
		mkdirSync(join(root, 'etc/config'), { recursive: true });
		mkdirSync(join(root, 'root'), { recursive: true });
		writeFileSync(join(root, 'etc/config/sewr-e2e'), 'config sewr e2e\n');
		writeFileSync(join(root, OUTSIDE_PATH), 'e2e\n');
		const file = join(dir, 'backup-outside.tar.gz');
		execFileSync('tar', ['-czf', file, '-C', root, '--owner=0', '--group=0', 'etc/config/sewr-e2e', OUTSIDE_PATH]);
		return file;
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}
