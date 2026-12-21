// What the Firmware page shares with the sewr settings page (its daily
// firmware check): what a failed call says, and what sewr-app-owut's
// last check found (owut-sewr status). Apart from firmware.ts and
// views/firmware-owut.ts, which load with the Firmware page.

import { type Ubus, UbusError, UbusStatus } from './client.ts';
import { callError } from './errors.ts';
import { t } from './i18n.ts';

export const firmwareError = (e: unknown) => (e instanceof UbusError && e.hasStatus(UbusStatus.NOT_SUPPORTED)
	? t('sewr.core.firmware.this_router_can_t_be', 'this router can\'t be upgraded from here (no sysupgrade, or the image isn\'t where sysupgrade can use it)')
	: callError(e));

// --- what owut's last check found

export interface OwutStatus {
	enabled: boolean | null; // LuCI's login_check_for_upgrades; null: never asked
	installed?: string;
	newest?: string;
	snapshot?: boolean;
	blocked?: boolean;
	missing: string[];
	// packages from the router's other feeds the upgrade leaves out of the
	// image (the build server takes no other feed) and reinstalls from
	// them after it, and those feeds' URLs
	reinstall?: string[];
	reinstallFeeds?: string[];
	failed?: string;
	checked?: string; // the last good check's age, in words
	sutype?: string;  // the image type owut picks (combined, sdcard, sysupgrade, …)
	fstype?: string;  // the root file system (squashfs, ext4, …)
	rootfsMax?: number; // the server's largest root size, MB
	// what LuCI's attendedsysupgrade owut section sets, which owut reads first
	configured: { add?: string[]; remove?: string[]; rootfsSize?: string };
}

const str = (v: unknown): v is string => typeof v === 'string';

// undefined: no owut-sewr (sewr-app-owut isn't installed; a session
// granted everything, root's, may call what isn't there): nothing to show
export async function loadOwutStatus(ubus: Ubus): Promise<OwutStatus | undefined> {
	let r: any;
	try {
		r = await ubus.call<any>('owut-sewr', 'status');
	} catch (e) {
		if (e instanceof UbusError && e.notFound) return undefined;
		throw e;
	}
	return {
		enabled: typeof r?.enabled === 'boolean' ? r.enabled : null,
		...(str(r?.installed) ? { installed: r.installed } : {}),
		...(str(r?.newest) ? { newest: r.newest } : {}),
		...(typeof r?.snapshot === 'boolean' ? { snapshot: r.snapshot } : {}),
		...(typeof r?.blocked === 'boolean' ? { blocked: r.blocked } : {}),
		// (status has them as one line, for the Overview's card)
		missing: str(r?.missing) ? r.missing.split(' ').filter(Boolean) : [],
		...(str(r?.reinstall) && r.reinstall.trim() ? { reinstall: r.reinstall.split(' ').filter(Boolean) } : {}),
		...(str(r?.reinstall_feeds) && r.reinstall_feeds.trim() ? { reinstallFeeds: r.reinstall_feeds.split(' ').filter(Boolean) } : {}),
		...(str(r?.failed) ? { failed: r.failed } : {}),
		...(str(r?.checked) ? { checked: r.checked } : {}),
		...(str(r?.sutype) ? { sutype: r.sutype } : {}),
		...(str(r?.fstype) ? { fstype: r.fstype } : {}),
		...(typeof r?.rootfs_max === 'number' && r.rootfs_max > 0 ? { rootfsMax: r.rootfs_max } : {}),
		configured: {
			...(Array.isArray(r?.configured?.add) ? { add: r.configured.add.filter(str) } : {}),
			...(Array.isArray(r?.configured?.remove) ? { remove: r.configured.remove.filter(str) } : {}),
			...(str(r?.configured?.rootfs_size) ? { rootfsSize: r.configured.rootfs_size } : {}),
		},
	};
}
