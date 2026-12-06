// What the Firmware page's checks put on the router (e2e/firmware.ts in
// the browser, tui-forms.ts' firmware scenario in the terminal), and
// putting it back: owut's last check saying a newer release is blocked by
// a package with no build (owut-sewr status reads /var/run/sewr-owut.json),
// with the daily check on (attendedsysupgrade's
// client.login_check_for_upgrades), so the page offers owut's options;
// a firmware image that fails the router's check (forceable, as any file
// the dev container checks: no boot disk) and another router's settings
// backup, uploaded and checked, never flashed. Saved when it's put, put
// back when it's removed: the check file and the setting as they were,
// the firmware plugin's uploads the run left removed. Nothing here starts
// an upgrade: the scripts stop at the question and answer no.

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RouterShell } from './startup-script.ts';

const CHECK = '/var/run/sewr-owut.json';
const SETTING = 'attendedsysupgrade.client.login_check_for_upgrades';
const UPLOADS = '/var/run/rpcd/sewr-firmware';
// what the run replaces, kept on the router (so any run's clean-up finds it)
const KEPT = '/tmp/sewr-e2e-firmware';

// the release the check offers, the package that blocks it
export const NEWEST = '25.12.99';
export const MISSING = 'sewr-e2e-missing';
// the settings backup's LAN address and its file outside /etc
export const BACKUP_LAN = '192.168.42.1';
export const BACKUP_OUTSIDE = 'root/sewr-e2e-notes.txt';

export function putFirmwareFixture(router: RouterShell): void {
	// (its marker written last: a save cut short has none, and is made again)
	router(`[ -e ${KEPT}/.saved ] || { rm -rf ${KEPT} && mkdir -p ${KEPT} && { [ -e ${CHECK} ] && cp -p ${CHECK} ${KEPT}/check; uci -q get ${SETTING} > ${KEPT}/setting || rm -f ${KEPT}/setting; `
		+ `ls -A ${UPLOADS} > ${KEPT}/.uploads 2>/dev/null; touch ${KEPT}/.saved; }; }; true`);
	const installed = router('. /etc/openwrt_release; echo "$DISTRIB_RELEASE"').trim();
	const check = { ran: Math.floor(Date.now() / 1000), installed, newest: NEWEST, blocked: true, missing: [MISSING], sutype: 'combined', fstype: 'ext4', rootfs_max: 1024 };
	router(`cat > ${CHECK}`, JSON.stringify(check));
	router(`uci -q get attendedsysupgrade.client >/dev/null || uci set attendedsysupgrade.client=client; uci set ${SETTING}=1 && uci commit attendedsysupgrade`);
}

// the check file and the setting as they were (always: the fixture
// changed them), the uploads the run left removed; true only if the run
// left uploads (a passing run removes its own from the page)
export function removeFirmwareFixture(router: RouterShell): boolean {
	const out = router(`[ -e ${KEPT}/.saved ] || { echo none; exit 0; }; `
		+ `if [ -e ${KEPT}/check ]; then cp -p ${KEPT}/check ${CHECK}; else rm -f ${CHECK}; fi; `
		+ `if [ -e ${KEPT}/setting ]; then uci set ${SETTING}="$(cat ${KEPT}/setting)"; else uci -q delete ${SETTING}; fi; uci commit attendedsysupgrade; `
		+ `for f in $(ls -A ${UPLOADS} 2>/dev/null); do grep -qxF "$f" ${KEPT}/.uploads 2>/dev/null || { rm -f "${UPLOADS}/$f"; echo removed; }; done; rm -rf ${KEPT}`).trim();
	return out.includes('removed');
}

// the firmware plugin's uploads on the router now
export const firmwareUploads = (router: RouterShell) => router(`ls ${UPLOADS} 2>/dev/null || true`).trim().split('\n').filter(Boolean);
// nothing flashing: the plugin says no upgrade, and no sysupgrade runs
export const upgrading = (router: RouterShell) => router(`ubus call sewr-firmware status | jsonfilter -e @.upgrading; pgrep -f '[s]ysupgrade' >/dev/null && echo running || true`).trim();

// a file the router's check fails (the dev container fails any: it has no
// boot disk), never valid: random bytes
export function junkImage(dir: string): string {
	const file = join(dir, 'sewr-e2e-sysupgrade.bin');
	writeFileSync(file, Uint8Array.from({ length: 4096 }, (_, i) => (i * 131 + 7) % 256));
	return file;
}

// another router's settings backup: its host name, a LAN address and a
// device this router hasn't, and a file outside /etc nothing covers
export function otherBackup(dir: string): string {
	const root = mkdtempSync(join(tmpdir(), 'sewr-e2e-other-'));
	try {
		mkdirSync(join(root, 'etc/config'), { recursive: true });
		mkdirSync(join(root, 'root'), { recursive: true });
		writeFileSync(join(root, 'etc/config/network'), `config interface 'lan'\n\toption proto 'static'\n\toption ipaddr '${BACKUP_LAN}/24'\n\toption device 'sewr-e2e-eth9'\n`);
		writeFileSync(join(root, 'etc/config/system'), 'config system\n\toption hostname \'sewr-e2e-other\'\n');
		writeFileSync(join(root, BACKUP_OUTSIDE), 'e2e\n');
		const file = join(dir, 'backup-sewr-e2e-other.tar.gz');
		execFileSync('tar', ['-czf', file, '-C', root, '--owner=0', '--group=0', 'etc/config/network', 'etc/config/system', BACKUP_OUTSIDE]);
		return file;
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}
