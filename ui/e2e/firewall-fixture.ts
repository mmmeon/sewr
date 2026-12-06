// What the Firewall page's checks put on the router (e2e/firewall.ts in
// the browser, tui-forms.ts' firewall scenario in the terminal), and
// putting it back: a custom rule (an nftables include section, TEST_INCLUDE,
// at the end of chain input) committed to the firewall config, its file
// in /etc/sewr/nftables (TEST_FILE, 0600). Before, it keeps what the run
// may change (kept-files.ts): /etc/config/firewall and /etc/sewr/nftables
// (where write_include writes the files the page checks and stages), in
// KEPT on the router; after, both as they were (contents, modes, owners),
// the directory removed if the run made it (and /etc/sewr, if the fixture
// made it and nothing else is in it then). Nothing is applied or left
// staged: the scripts stage into the page's form only, never Save.
//
//   node e2e/firewall-fixture.ts restore|discard   an earlier run's backup put back, or dropped
//   (ROUTER_SH as the scripts take it)

import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { routerShell, shellGate } from './gate.ts';
import { type KeptFiles, keepFiles, putBackFiles } from './kept-files.ts';
import type { RouterShell } from './startup-script.ts';

export const TEST_INCLUDE = 'sewr_e2e';
export const TEST_FILE = '/etc/sewr/nftables/5e3e2e00000000000000000000000001.nft';
export const TEST_TEXT = 'tcp dport 2222 counter accept\n';
const KEPT = '/tmp/sewr-e2e-firewall';
// (in KEPT: the fixture made /etc/sewr)
const MADE = `${KEPT}/made-etc-sewr`;
const KEEP: KeptFiles = {
	kept: KEPT,
	files: ['/etc/config/firewall'],
	dirs: ['/etc/sewr/nftables'],
	restore: 'node e2e/firewall-fixture.ts restore',
	discard: 'node e2e/firewall-fixture.ts discard',
};

let ours = false;

// Refuses to start over a backup an earlier run left (kept-files.ts).
export function putFirewallFixture(router: RouterShell): void {
	keepFiles(router, KEEP);
	ours = true;
	router(`{ [ -d /etc/sewr ] || { mkdir -m 700 /etc/sewr && touch ${MADE}; }; } && { [ -d /etc/sewr/nftables ] || mkdir -m 700 /etc/sewr/nftables; } && cat > ${TEST_FILE} && chmod 600 ${TEST_FILE}`
		+ ` && uci set firewall.${TEST_INCLUDE}=include && uci set firewall.${TEST_INCLUDE}.type=nftables && uci set firewall.${TEST_INCLUDE}.path=${TEST_FILE}`
		+ ` && uci set firewall.${TEST_INCLUDE}.position=chain-append && uci set firewall.${TEST_INCLUDE}.chain=input && uci commit firewall`, TEST_TEXT);
}

// Both as they were; true if anything had to be put back. Nothing unless
// this process put the fixture (or force: the command line's restore).
export function removeFirewallFixture(router: RouterShell, force = false): boolean {
	if (!ours && !force) return false;
	const made = router(`[ -e ${MADE} ] && echo yes || true`).trim() === 'yes';
	const changed = putBackFiles(router, KEEP);
	ours = false;
	if (made && router('rmdir /etc/sewr 2>/dev/null && echo gone || echo kept').trim() === 'kept') console.log('  kept /etc/sewr, which the firewall fixture made: something else is in it now');
	return changed === true || made;
}

// the files in /etc/sewr/nftables now
export const includeFiles = (router: RouterShell) => router('ls /etc/sewr/nftables 2>/dev/null || true').trim().split('\n').filter(Boolean);
// the include's path as committed, and anything staged for the firewall in any session
export const committedPath = (router: RouterShell) => router(`uci -q get firewall.${TEST_INCLUDE}.path || true`).trim();
export const stagedFirewall = (router: RouterShell) => router('cat /var/run/rpcd/uci-*/firewall 2>/dev/null || true').trim();

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const sh = routerShell();
	const wrong = shellGate(sh);
	if (wrong) throw new Error(wrong);
	const router: RouterShell = (cmd, input) => execFileSync(sh[0], [...sh.slice(1), cmd], { encoding: 'utf8', input });
	const what = process.argv[2];
	if (what === 'restore') console.log(removeFirewallFixture(router, true) ? `put back from ${KEPT}` : 'nothing to put back');
	else if (what === 'discard') {
		router(`rm -rf ${KEPT}`);
		console.log(`removed ${KEPT}`);
	} else console.log('node e2e/firewall-fixture.ts restore|discard');
}
