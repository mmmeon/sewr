// What the Administration page's checks put on the router (e2e/admin.ts
// in the browser, tui-forms.ts' admin scenario in the terminal), and
// putting it back: a throwaway normal user (TEST_USER, uid 1999, no
// password at first, no login shell) in /etc/passwd, /etc/shadow and
// /etc/group. Before, it keeps what the run may change: those three
// files, root's ~/.ssh, dropbear's authorized_keys, /etc/uhttpd-sewr
// (where HTTP authentication files are written) and /etc/httpd.conf, in
// KEPT on the router (so any run's clean-up finds them); after, it puts
// them back as they were (contents and modes), and removes what the run added.
// root's password is never touched: its shadow line stays as it is.
// Nothing in uhttpd's config is staged by the scripts.
//
//   node e2e/admin-fixture.ts restore|discard   an earlier run's backup put back, or dropped
//   (ROUTER_SH as the scripts take it)

import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { routerShell, shellGate } from './gate.ts';
import type { RouterShell } from './startup-script.ts';
import { type KeptFiles, keepFiles, putBackFiles } from './kept-files.ts';

export const TEST_USER = 'sewr-e2e';
export const TEST_UID = 1999;
const KEPT = '/tmp/sewr-e2e-admin';
const KEEP: KeptFiles = {
	kept: KEPT,
	files: ['/etc/passwd', '/etc/shadow', '/etc/group', '/etc/dropbear/authorized_keys', '/etc/httpd.conf'],
	dirs: ['/root/.ssh', '/etc/uhttpd-sewr'],
	// (root's shadow line as it is now: never the saved one)
	fix: { '/etc/shadow': `r=$(grep '^root:' /etc/shadow); awk -v r="$r" -F: '$1 == "root" && r != "" { print r; next } { print }' $saved > $new && { touch -r $saved $new 2>/dev/null; true; }` },
	restore: 'node e2e/admin-fixture.ts restore',
	discard: 'node e2e/admin-fixture.ts discard',
};

// whether this process put the fixture (only then does removeAdminFixture
// put anything back: a backup left by another run is never reused)
let ours = false;

// Refuses to start over a backup an earlier run left (kept-files.ts).
export function putAdminFixture(router: RouterShell): void {
	keepFiles(router, KEEP);
	ours = true;
	router(`grep -q '^${TEST_USER}:' /etc/passwd || { echo '${TEST_USER}:x:${TEST_UID}:${TEST_UID}:sewr e2e:/var:/bin/false' >> /etc/passwd`
		+ ` && echo '${TEST_USER}:*:0:0:99999:7:::' >> /etc/shadow && echo '${TEST_USER}:x:${TEST_UID}:' >> /etc/group; }; true`);
}

// Everything as it was before the run (root's shadow line as it is now:
// never the saved one); true if anything had to be put back
// (kept-files.ts: atomically, with modes and owners; a failure thrown,
// the backup kept). Nothing unless this process put the fixture (or
// force: the command line's restore).
export function removeAdminFixture(router: RouterShell, force = false): boolean {
	if (!ours && !force) return false;
	const changed = putBackFiles(router, KEEP);
	ours = false;
	return changed === true;
}

// the test user's password field, said as the page would (never the hash)
export function testUserState(router: RouterShell): string {
	const f = router(`grep '^${TEST_USER}:' /etc/shadow | cut -d: -f2`).trim();
	return f === '' ? 'empty' : f.startsWith('!') ? 'locked' : f === '*' || f === 'x' ? 'none' : f.startsWith('$') ? 'set' : 'other';
}
// root's shadow line, compared before and after (never printed)
export const rootShadow = (router: RouterShell) => router('grep \'^root:\' /etc/shadow');
// HTTP authentication files written in the run, and the lines they have for a path (no password)
export const authFiles = (router: RouterShell) => router('ls /etc/uhttpd-sewr 2>/dev/null || true').trim().split('\n').filter(Boolean);
// an entry's user and what its password is ($p$USER as it is, else hash or other: never a hash itself)
export const authEntry = (router: RouterShell, file: string, path: string) => router(`awk -F: -v p='${path}' '$1 == p { print $2 " " ($3 ~ /^[$]p[$]/ ? $3 : $3 ~ /^[$]1[$]/ ? "hash" : "other") }' /etc/uhttpd-sewr/${file}`).trim();

// the command line: an earlier run's backup put back or discarded
if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const sh = routerShell();
	const wrong = shellGate(sh);
	if (wrong) throw new Error(wrong);
	const router: RouterShell = (cmd, input) => execFileSync(sh[0], [...sh.slice(1), cmd], { encoding: 'utf8', input });
	const what = process.argv[2];
	if (what === 'restore') console.log(removeAdminFixture(router, true) ? `put back from ${KEPT}` : 'nothing to put back');
	else if (what === 'discard') {
		router(`rm -rf ${KEPT}`);
		console.log(`removed ${KEPT}`);
	} else console.log('node e2e/admin-fixture.ts restore|discard');
}
