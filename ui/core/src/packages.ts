// Packages: what's installed, available upgrades, searching the package
// lists, and installing, removing and upgrading packages (apk-tools 3),
// through the sewr-packages rpcd plugin (../../../packages/sewr/root/usr/share/
// rpcd/ucode/sewr-packages). An action runs on the router as a job of
// its own (it can take longer than a ubus call may): startAction starts
// it; package-job.ts has the job itself, loadJob polling its output and
// end, stopJob ending it. One runs at a time.
//
// The plugin checks names and terms again; these checks are for saying
// what's wrong before sending. The rules for names and search terms and
// the KEEP list are the plugin's (../../../packages/sewr/root/usr/share/ucode/
// sewr/apk.uc): change both.

import { call, loadUploadInfo, refusal, type Result, sourceSize, Ubus, UbusError, UbusStatus, uploadChunks, type UploadInfo, uploadLimits, type UploadOptions, type UploadSource } from './client.ts';
import { callError } from './errors.ts';
import { busyJob, isNamedPackage, notBusy, PackageError, packageNameError, packageLists, type PackageLists } from './packages-common.ts';
import { atMost, uploadFailed, uploadRefusedText } from './upload.ts';
import type { Client } from './views/common.ts';
import { perLocale, t } from './i18n.ts';
import { fixed, formatList } from './intl.ts';
import { type ActionOptions, listNames, packageNames, type PackageAction, type PackageJob, parseJob, rpcdReloading } from './package-job.ts';
import { aside, protect } from './locale.ts';
import { sentences } from './sentences.ts';

// --- names

export const SEARCH_MIN = 2;
export const SEARCH_MAX = 64;

// What's wrong with a search term (a name's characters, 2 to 64 of them)
export function searchTermError(term: string): string | undefined {
	if (term.length < SEARCH_MIN) return t('sewr.core.packages.at_least_characters', 'At least {search_min} characters', { search_min: SEARCH_MIN });
	if (term.length > SEARCH_MAX) return t('sewr.core.packages.at_most_characters', 'At most {search_max} characters', { search_max: SEARCH_MAX });
	if (!/^[A-Za-z0-9._+-]+$/.test(term)) return t('sewr.core.packages.one_word_letters_digits_and', 'One word: letters, digits, ., _, + and - only');
	if (term.startsWith('-')) return t('sewr.core.common.starts_with_letter_or_digit', 'Starts with a letter or digit');
	return undefined;
}

// --- what's installed

export interface InstalledPackage {
	name: string;
	version: string;
	description: string;
	size?: number;     // bytes installed
	world: boolean;    // asked for (in /etc/apk/world), not only a dependency
	requiredBy: string[]; // installed packages that depend on it
	upgrade?: string;  // the newer version the lists have
	upgradeFeed?: string; // where it comes from: an OpenWrt feed's name (base, luci, packages, …, target, kmods), '' another feed's; none from a router too old to say
}

export interface Installed {
	packages: InstalledPackage[];
	upgrades: InstalledPackage[]; // those with an upgrade
	lists: PackageLists;
	upgradesError?: string;       // upgrades couldn't be listed: why
}

// Installed packages and their upgrades, in one request; asked again
// (retries times, delayMs apart) while rpcd reloads, as it does at the
// end of an upgrade of LuCI packages, when the list is reloaded.
// After a job: its package's post-install may reload rpcd (3 s on, sewr.mk),
// which loses a request under way: a short wait, nothing told of the router
// being away, and tries that last past the reload; the last has the usual
// wait, for a router that takes longer than the short one to list at all.
export function loadAfterJob(ubus: Ubus, delayMs = 2000): Promise<Installed> {
	const short = ubus.with({ timeoutMs: 6000, quiet: true }), usual = ubus.with({ quiet: true });
	return loadInstalled(short, { retries: 3, delayMs, last: usual });
}

export async function loadInstalled(ubus: Ubus, { retries = 3, delayMs = 1000, last = ubus }: { retries?: number; delayMs?: number; last?: Ubus } = {}): Promise<Installed> {
	for (let left = retries; ; left--) {
		try {
			const r = await batchInstalled(left ? ubus : last);
			if (r.l.ok && (r.u.ok || !rpcdReloading(r.u.error))) return installed(r.l, r.u);
			if (!left) return installed(r.l, r.u);
			if (!r.l.ok && !rpcdReloading(r.l.error)) throw r.l.error;
		} catch (e) {
			if (!left || !rpcdReloading(e)) throw e;
		}
		await new Promise(ok => setTimeout(ok, delayMs));
	}
}

const batchInstalled = async (ubus: Ubus) => {
	const [l, u] = await ubus.batch<any>([call('sewr-packages', 'list'), call('sewr-packages', 'upgradable')]);
	return { l, u };
};

function installed(l: Result<any>, u: Result<any>): Installed {
	if (!l.ok) throw l.error;
	notBusy(l.data);
	if (l.data?.too_many === true) throw new Error(t('sewr.core.packages.too_many_to_list', 'More packages than the router can list in one answer'));
	const busy = u.ok && refusal(u.data) === 'busy';
	const newer = new Map<string, { version: string; feed?: string }>();
	if (u.ok) for (const p of Array.isArray(u.data?.packages) ? u.data.packages.filter(isNamedPackage) : [])
		newer.set(p.name, { version: p.version, ...(typeof p.feed === 'string' && /^[A-Za-z0-9._-]{0,32}$/.test(p.feed) ? { feed: p.feed } : {}) });
	const packages = (Array.isArray(l.data?.packages) ? l.data.packages.filter(isNamedPackage) : []).map((p: any): InstalledPackage => ({
		name: p.name, version: p.version, description: typeof p.description === 'string' ? p.description : '',
		...(typeof p.size === 'number' ? { size: p.size } : {}),
		world: p.world === true,
		requiredBy: packageNames(p.required_by),
		...(newer.has(p.name) ? { upgrade: newer.get(p.name)!.version } : {}),
		...(newer.get(p.name)?.feed !== undefined ? { upgradeFeed: newer.get(p.name)!.feed } : {}),
	})).sort((a: InstalledPackage, b: InstalledPackage) => a.name.localeCompare(b.name));
	return {
		packages,
		upgrades: packages.filter((p: InstalledPackage) => p.upgrade !== undefined),
		lists: packageLists(u.ok ? u.data : l.data),
		...(busy ? { upgradesError: t('sewr.core.packages.the_router_is_busy_with', 'the router is busy with other package queries: reload in a moment') } : u.ok ? {} : { upgradesError: callError(u.error) }),
	};
}

// those whose name or description has text (any case)
export function filterPackages<T extends { name: string; description?: string }>(packages: T[], text: string): T[] {
	const tv = text.trim().toLowerCase();
	if (!tv) return packages;
	return packages.filter(p => p.name.toLowerCase().includes(tv) || (p.description ?? '').toLowerCase().includes(tv));
}

// --- searching the lists

export interface FoundPackage {
	name: string;
	version: string;
	description?: string;
}

export interface SearchResult {
	packages: FoundPackage[];
	descriptions: boolean; // false: too many matches to send them along
	tooMany: boolean;      // too many matches to send at all
	listed: boolean;       // there are lists to search (else: update them)
}

export async function searchPackages(ubus: Ubus, term: string): Promise<SearchResult> {
	const tv = term.trim();
	const bad = searchTermError(tv);
	if (bad) throw new PackageError(bad);
	const r = notBusy(await ubus.call<any>('sewr-packages', 'search', { term: tv }));
	return {
		packages: (Array.isArray(r?.packages) ? r.packages.filter(isNamedPackage) : []).map((p: any): FoundPackage => ({
			name: p.name, version: p.version, ...(typeof p.description === 'string' ? { description: p.description } : {}),
		})),
		descriptions: r?.descriptions === true,
		tooMany: r?.too_many === true,
		listed: packageLists(r).updated !== undefined,
	};
}

// --- actions

// which of them each action takes (apk.uc's ACTIONS)
export const ACTION_OPTIONS: Record<PackageAction, (keyof ActionOptions)[]> = {
	update: [], install: ['simulate', 'overwrite'], install_file: ['simulate', 'overwrite', 'untrusted'], remove: ['simulate', 'dependents'],
	upgrade: ['simulate'], upgrade_all: ['simulate'],
};

// the options that are on and that action takes
export function actionOptions(action: PackageAction, o: ActionOptions = {}): ActionOptions {
	const out: ActionOptions = {};
	for (const k of ACTION_OPTIONS[action]) if (o[k]) out[k] = true;
	return out;
}

// Packages the plugin never removes (itself, and apk: without it nothing
// can be installed again short of a firmware upgrade); apk.uc's KEEP.
const KEEP = new Set(['sewr', 'sewr-web', 'apk', 'apk-tools', 'apk-mbedtls', 'apk-openssl', 'apk-wolfssl']);

// names in one upgrade at most (apk.uc's NAMES_MAX)
export const UPGRADE_NAMES_MAX = 256;

const UPLOAD_GONE = () => protect('error', t('sewr.core.packages.upload_gone', 'The uploaded package isn\'t on the router any more (installed, replaced by another upload, or unused for 10 minutes): upload it again'));

// Starts an action on the router: { started: true, job }, or { started:
// false, job } (another one runs: that one). An install or an upgrade
// takes a list of names as well (one of them is sent as name; an install:
// a package and its translations, translationOffer); install_file takes the
// upload's id as name. opts: those the action doesn't take are left out;
// untrusted goes through start_untrusted (a grant of its own).
export async function startAction(ubus: Ubus, action: PackageAction, name?: string | string[], options: ActionOptions = {}): Promise<{ started: boolean; job: PackageJob }> {
	const opts = actionOptions(action, options);
	if (action === 'install_file') {
		if (typeof name !== 'string' || !/^[0-9a-f]{32}$/.test(name)) throw new PackageError(t('sewr.core.packages.no_uploaded_package', 'No uploaded package'));
		const { untrusted, ...rest } = opts;
		let r: any;
		try {
			// start_untrusted installs an upload and nothing else: no action
			r = notBusy(await ubus.call<any>('sewr-packages', untrusted ? 'start_untrusted' : 'start', untrusted ? { upload: name, ...rest } : { action, upload: name, ...rest }));
		} catch (e) {
			throw e instanceof UbusError && e.hasStatus(UbusStatus.NOT_FOUND) ? new PackageError(UPLOAD_GONE()) : e;
		}
		const no = busyJob(r) ? undefined : refusal(r);
		if (no === 'unchecked') throw new PackageError(t('sewr.core.packages.the_router_hasn_t_checked', 'The router hasn\'t checked the upload since it changed: check it again'));
		if (no === 'incomplete') throw new PackageError(t('sewr.core.upload.incomplete', 'The upload isn\'t complete: upload it again'));
		if (no === 'invalid') throw new PackageError(t('sewr.core.packages.apk_doesn_t_read_this', 'apk doesn\'t read this file as a package'));
		if (no === 'untrusted') throw new PackageError(t('sewr.core.packages.no_key_this_router_has', 'No key this router has signed it: installing it needs "allow untrusted" (and the grant for it)'));
		if (no) throw new PackageError(t('sewr.core.common.router_refused_code', 'The router refused it ({code})', { code: no }));
		return startedOrRunning(ubus, r);
	}
	if (action === 'upgrade_all') return startedOrRunning(ubus, notBusy(await ubus.call<any>('sewr-packages', 'start', { action, ...opts })));
	if (Array.isArray(name)) {
		if (action !== 'upgrade' && action !== 'install') throw new PackageError(t('sewr.core.packages.only_install_or_upgrade_take', 'Only an install or an upgrade takes several packages'));
		if (!name.length) throw new PackageError(t('sewr.core.packages.no_package_chosen', 'No package chosen'));
		if (name.length > UPGRADE_NAMES_MAX) throw new PackageError(t('sewr.core.packages.at_most_packages_at_once', 'At most {upgrade_names_max} packages at once', { upgrade_names_max: UPGRADE_NAMES_MAX }));
		const bad = name.find(n => packageNameError(n));
		if (bad !== undefined) throw new PackageError(t('sewr.core.packages.not_a_package_name', 'Not a package name: {bad}', { bad }));
		if (new Set(name).size !== name.length) throw new PackageError(t('sewr.core.packages.a_package_is_in_the', 'A package is in the list twice'));
		if (name.length === 1) name = name[0];
	}
	if (Array.isArray(name)) return startedOrRunning(ubus, notBusy(await ubus.call<any>('sewr-packages', 'start', { action, names: name, ...opts })));
	if (action !== 'update') {
		const bad = packageNameError(name ?? '');
		if (bad) throw new PackageError(t('sewr.core.packages.not_a_package_name', 'Not a package name: {bad}', { bad: bad.toLowerCase() }));
		if (action === 'remove' && KEEP.has(name!)) throw new PackageError(t('sewr.core.packages.sewr_never_removes', 'sewr never removes {name}', { name }));
	}
	const r = notBusy(await ubus.call<any>('sewr-packages', 'start', action === 'update' ? { action } : { action, name, ...opts }));
	const no = busyJob(r) ? undefined : refusal(r);
	const kept = packageNames(r?.kept);
	if (no === 'kept' && kept.length) throw new PackageError(t('sewr.core.packages.removing_with_what_needs_it', 'Removing {name} with what needs it would remove {names}, which sewr never removes', { name, names: listNames(kept) }));
	if (no === 'kept') throw new PackageError(t('sewr.core.packages.the_router_refused_to_remove', 'The router refused to remove {name}', { name }));
	if (no === 'not_installed') throw new PackageError(t('sewr.core.packages.isn_t_installed_any_more', '{name} isn\'t installed (any more)', { name }));
	const by = packageNames(r?.required_by);
	if (no === 'required') {
		throw new PackageError(t('sewr.core.packages.is_needed_by_remove_that', '{count, plural, one {{name} is needed by {by}: remove that first} other {{name} is needed by {by}: remove those first}}', { count: by.length, name: name ?? '', by: by.length ? listNames(by) : t('sewr.core.packages.other_packages', 'other packages') }));
	}
	if (no) throw new PackageError(t('sewr.core.common.router_refused_code', 'The router refused it ({code})', { code: no }));
	return startedOrRunning(ubus, r);
}

// start's answer: started (its job; the router may not have it back yet:
// then asked for, AUDIT A-22), or busy with the job that runs
async function startedOrRunning(ubus: Ubus, r: any): Promise<{ started: boolean; job: PackageJob }> {
	const started = r?.started === true;
	let j = parseJob(r?.job, r?.now);
	if (!j && started) {
		const q = await ubus.call<any>('sewr-packages', 'job', {});
		j = parseJob(q?.job, q?.now);
	}
	if (!j) throw new PackageError(t('sewr.core.packages.the_router_didn_t_start', 'The router didn\'t start it'));
	return { started, job: j };
}

// start's answer, from another plugin that starts a job in the same files
// (owut-sewr upgrade): as startAction's
export const jobStarted = (ubus: Ubus, r: any) => startedOrRunning(ubus, notBusy(r));

// --- what to ask first

// the page reaches the router through these, or they make it work
const PAGE = [/^rpcd(-mod-.*)?$/, /^uhttpd(-mod-.*)?$/, /^ucode(-mod-.*)?$/, /^libucode/, /^libubus/, /^ubusd?$/, /^libubox/, /^libblobmsg-json/,
	/^libjson-c/, /^px5g-/, /^libustream-/];
// the router needs these to start, reach the network or be reached
const SYSTEM = [/^dropbear$/, /^firewall4$/, /^nftables/, /^netifd$/, /^base-files$/, /^busybox$/, /^procd/, /^ubox$/, /^uci$/, /^libuci/, /^kernel$/,
	/^kmod-/, /^libc$/, /^libgcc/, /^libpthread$/, /^librt$/, /^fstools$/, /^mtd$/, /^logd$/, /^jshn$/, /^jsonfilter$/, /^openwrt-keyring$/, /^usign$/,
	/^dnsmasq/, /^odhcpd/, /^wpad/, /^hostapd/, /^urandom-seed$/, /^urngd$/, /^fwtool$/, /^getrandom$/];

const isPage = (name: string) => PAGE.some(r => r.test(name));
const isSystem = (name: string) => SYSTEM.some(r => r.test(name));

// How an upgrade is offered, by where it comes from (InstalledPackage's
// upgradeFeed): addon (a feed that isn't OpenWrt's own), luci, apps
// (OpenWrt's packages, routing, telephony and video feeds: built for the
// release, they upgrade cleanly together), system (OpenWrt's base and
// target feeds, one it doesn't know, or a router that doesn't say: what
// OpenWrt advises not to upgrade with apk), firmware (base-files, the
// kernel and its modules, whichever feed: they come with the firmware).
export type UpgradeKind = 'addon' | 'luci' | 'apps' | 'system' | 'firmware';
const APP_FEEDS = new Set(['packages', 'routing', 'telephony', 'video']);
const isFirmware = (name: string) => name === 'base-files' || name === 'kernel' || name.startsWith('kmod-');

export function upgradeKind(p: { name: string; upgradeFeed?: string }): UpgradeKind {
	if (isFirmware(p.name)) return 'firmware';
	if (p.upgradeFeed === '') return 'addon';
	if (p.upgradeFeed === 'luci') return 'luci';
	return p.upgradeFeed !== undefined && APP_FEEDS.has(p.upgradeFeed) ? 'apps' : 'system';
}

// upgraded together (all at once, or picked): add-ons, LuCI and OpenWrt's
// application feeds; the rest one at a time, asked first
export const upgradesTogether = (p: { name: string; upgradeFeed?: string }) => ['addon', 'luci', 'apps'].includes(upgradeKind(p));

const FIRMWARE_WAY = () => aside('advice', t('sewr.core.packages.advice.firmware_way', 'A firmware upgrade (Attended Sysupgrade, owut) is the way to a new release.'));

// what upgrading p on its own means, by where it comes from (system,
// firmware), and what it restarts; undefined: nothing to say
function upgradeText(p: { name: string; upgradeFeed?: string } | undefined, name: string, { kind }: Client): { text: string; strong?: boolean } | undefined {
	const restarts = isPage(name) || name === 'sewr'
		? protect('warning', t('sewr.core.packages.upgrading_restarts_what_talks_to', 'Upgrading {name} restarts what {client, select, web {this page} other {sewr}} talks to the router through: it may lose the router for a moment and reconnect. If it doesn\'t come back, only SSH helps.', { name, client: kind }))
		: isSystem(name) ? protect('warning', t('sewr.core.packages.is_part_of_the_system', '{name} is part of the system: services may restart while it\'s upgraded. If the router stops answering, only SSH or a restart helps.', { name })) : '';
	if (name === 'base-files') return {
		strong: true,
		text: sentences(protect('warning', t('sewr.core.packages.base_files', 'base-files comes with the firmware: apk can\'t write its files under /rom (the upgrade ends with an error), keeps its new /etc defaults beside yours as .apk-new, and /etc/openwrt_release then names a release the router isn\'t running.')), FIRMWARE_WAY()),
	};
	if (isFirmware(name)) return {
		strong: true, text: sentences(protect('warning', t('sewr.core.packages.belongs_to_the_kernel', '{name} belongs to the kernel: OpenWrt builds kernel modules for one kernel, so upgrading one on its own can fail or leave it unloadable.', { name })), FIRMWARE_WAY()),
	};
	if (p && upgradeKind(p) === 'system') {
		const from = p.upgradeFeed === undefined ? t('sewr.core.packages.may_be_one_of_openwrt', '{name} may be one of OpenWrt\'s own system packages (this router doesn\'t say which feed it comes from)', { name })
			: p.upgradeFeed === 'target' || p.upgradeFeed === 'kmods' ? t('sewr.core.packages.comes_from_openwrt_s_feed', '{name} comes from OpenWrt\'s feed for this router\'s target', { name })
			: p.upgradeFeed === 'other' ? t('sewr.core.packages.comes_from_one_of_openwrt', '{name} comes from one of OpenWrt\'s own feeds', { name }) : t('sewr.core.packages.comes_from_openwrts_feed', '{name} comes from OpenWrt\'s {feed} feed', { name, feed: p.upgradeFeed });
		return { text: sentences(protect('warning', t('sewr.core.packages.system_upgrade', '{from}. OpenWrt advises against upgrading the system\'s packages with apk: it doesn\'t check that they still fit the rest of the firmware.', { from })), FIRMWARE_WAY(), restarts) };
	}
	return restarts ? { text: restarts } : undefined;
}

export interface PackageRisk {
	ask: boolean;      // ask before doing it
	strong?: boolean;  // the router or this page may stop working
	refused?: boolean; // never done from this page
	text?: string;
}

// What removing name means, for the confirmation.
export function removalRisk(name: string, { kind }: Client): PackageRisk & { text: string } {
	if (KEEP.has(name)) return {
		ask: true, refused: true, text: name === 'sewr'
			? t('sewr.core.packages.sewr_doesn_t_remove_itself', 'sewr doesn\'t remove itself. Use LuCI or SSH (apk del sewr).')
			: t('sewr.core.packages.is_apk_itself_without_it', '{name} is apk itself: without it, nothing can be installed again short of a firmware upgrade. sewr never removes it.', { name }),
	};
	const also = t('sewr.core.packages.apk_also_removes_the_packages', 'apk also removes the packages only it needed.');
	if (name === 'dropbear') return { ask: true, strong: true, text: t('sewr.core.packages.without_dropbear_nobody_can_sign', 'Without dropbear, nobody can sign in over SSH, the way back if {client, select, web {this page} other {sewr}} stops working. {also}', { client: kind, also }) };
	if (isPage(name)) return {
		ask: true, strong: true,
		text: t('sewr.core.packages.talks_to_the_router_through', '{client, select, web {This page} other {sewr}} talks to the router through {name} (uhttpd, rpcd and ucode run it): removing it can cut {client, select, web {this page} other {sewr}} and LuCI off at once, and only SSH helps then. {also}', { client: kind, name, also }),
	};
	if (isSystem(name)) return {
		ask: true, strong: true,
		text: t('sewr.core.packages.is_part_of_the', '{name} is part of the system: the router may stop starting, routing or being reachable without it, and only SSH, a serial console or a reset helps then. {also}', { name, also }),
	};
	return { ask: true, text: protect('confirm', t('sewr.core.packages.its_files_go_configuration_files', 'Its files go; configuration files you changed stay. {also}', { also })) };
}

const OVERWRITE_NOTE = () => protect('warning', t('sewr.core.packages.overwrite_note', 'Files other packages own are overwritten where this one has them too (--force-overwrite): those packages may stop working, and removing either later takes the files away.'));

// What doing action to name means; ask: false for what's harmless (a
// simulation is). o: the options it's started with, for a removal with
// dependents what goes with it (dependentsOf), and for an upgrade the
// installed package (where its upgrade comes from: upgradeKind).
export interface RiskAbout {
	opts?: ActionOptions;
	dependents?: string[];
	pkg?: { name: string; upgradeFeed?: string };
}

export function packageRisk(action: PackageAction, name: string | undefined, client: Client, o: RiskAbout = {}): PackageRisk {
	const opts = actionOptions(action, o.opts);
	if (action === 'remove' && KEEP.has(name ?? '')) return removalRisk(name ?? '', client);
	if (opts.simulate) return { ask: false };
	if (action === 'remove' && opts.dependents && o.dependents?.length) {
		const kept = o.dependents.filter(n => KEEP.has(n));
		if (kept.length) return { ask: true, refused: true, text: t('sewr.core.packages.removing_with_what_needs', 'Removing {name} with what needs it would remove {names}, which sewr never removes.', { name, names: listNames(kept) }) };
		const worst = [name ?? '', ...o.dependents].map(n => removalRisk(n, client)).find(r => r.strong);
		return {
			ask: true, strong: !!worst,
			text: t('sewr.core.packages.these_go_with_it_apk', 'These go with it: {names} (apk del -r). {risk}', { names: listNames(o.dependents, 8), risk: worst ? worst.text : t('sewr.core.packages.their_files_go_configuration_files', 'Their files go; configuration files you changed stay.') }),
		};
	}
	if (action === 'remove') return removalRisk(name ?? '', client);
	if (action === 'upgrade_all') return {
		ask: true,
		text: t('sewr.core.packages.apk_upgrades_every_package_the', 'apk upgrades every package the lists have newer, apk itself first, the system\'s own and what {client, select, web {this page} other {sewr}} talks to the router through included: services restart, and {client, select, web {this page} other {sewr}} may lose the router for a moment. Kernel modules built for another kernel can fail to load. A firmware upgrade is the usual way to keep the system current; simulate first to see what would change.', { client: client.kind }),
	};
	if (action === 'install_file') return opts.untrusted
		? { ask: true, strong: true, text: t('sewr.core.packages.no_key_this_router', 'No key this router has signed this package, so nothing says where it comes from or that it\'s unchanged: its scripts run as root. Install it only if you built it or trust whoever did.') }
		: { ask: true, text: protect('confirm', t('sewr.core.packages.the_package_is_signed_by', '{overwrite, select, yes {The package is signed by a key the router has. Its scripts run as root. {overwrite_note}} other {The package is signed by a key the router has. Its scripts run as root.}}', { overwrite: opts.overwrite ? 'yes' : 'no', overwrite_note: OVERWRITE_NOTE() })) };
	if (action === 'install' && opts.overwrite) return { ask: true, text: OVERWRITE_NOTE() };
	const up = action === 'upgrade' && name ? upgradeText(o.pkg, name, client) : undefined;
	return up ? { ask: true, ...up } : { ask: false };
}

export const packageActionLabel: Record<PackageAction, string> = perLocale((): Record<PackageAction, string> => ({
	update: t('sewr.core.packages.update_lists', 'Update lists'), install: t('sewr.core.packages.install', 'Install'), remove: t('sewr.core.common.remove', 'Remove'), upgrade: t('sewr.core.packages.upgrade', 'Upgrade'), upgrade_all: t('sewr.core.common.upgrade_all', 'Upgrade all'), install_file: t('sewr.core.packages.install', 'Install'),
}));

// What removing name with what needs it (del -r) takes along: the
// installed packages that depend on it, and on those, …
export function dependentsOf(packages: { name: string; requiredBy: string[] }[], name: string): string[] {
	const by = new Map(packages.map(p => [p.name, p.requiredBy]));
	const going = new Set<string>(), todo = [name];
	while (todo.length) {
		for (const d of by.get(todo.shift()!) ?? []) {
			if (d === name || going.has(d)) continue;
			going.add(d);
			todo.push(d);
		}
	}
	return [...going].sort();
}

// --- one package

export interface PackageInfo {
	name: string;
	version: string;
	installed: boolean;       // else: the newest the lists have
	description: string;
	license?: string;
	origin?: string;
	maintainer?: string;
	url?: string;
	size?: number;            // bytes installed
	fileSize?: number;        // bytes of the .apk
	depends: string[];        // apk's constraints: "libc", "kmod-veth>=0", "!sewr-web<0.1.0"
	provides: string[];
	installIf: string[];
	requiredBy: string[];     // installed packages that depend on it
	files?: string[];         // installed: its files (the first 2000)
	filesCount?: number;      // more than files has: how many
	filesTooMany?: boolean;   // too many to send at all
}

const strings = (l: unknown, max = 256): string[] =>
	(Array.isArray(l) ? l.filter((s): s is string => typeof s === 'string' && s !== '' && s.length <= 1024).slice(0, max) : []);
const someText = (s: unknown): s is string => typeof s === 'string' && s !== '';

// A package, installed or in the lists (undefined: neither has it).
export async function loadPackageInfo(ubus: Ubus, name: string): Promise<PackageInfo | undefined> {
	const bad = packageNameError(name);
	if (bad) throw new PackageError(t('sewr.core.packages.not_a_package_name', 'Not a package name: {bad}', { bad: bad.toLowerCase() }));
	const r = notBusy(await ubus.call<any>('sewr-packages', 'info', { name }));
	const p = r?.package;
	if (r?.not_found || !isNamedPackage(p) || p.name !== name) return undefined;
	return {
		name: p.name, version: p.version, installed: p.installed === true, description: typeof p.description === 'string' ? p.description : '',
		...(someText(p.license) ? { license: p.license } : {}), ...(someText(p.origin) ? { origin: p.origin } : {}),
		...(someText(p.maintainer) ? { maintainer: p.maintainer } : {}), ...(someText(p.url) ? { url: p.url } : {}),
		...(typeof p.size === 'number' ? { size: p.size } : {}), ...(typeof p.file_size === 'number' ? { fileSize: p.file_size } : {}),
		depends: strings(p.depends), provides: strings(p.provides), installIf: strings(p.install_if), requiredBy: packageNames(p.required_by),
		...(p.installed === true && Array.isArray(p.files) ? { files: strings(p.files, 2000).filter(f => f.startsWith('/')) } : {}),
		...(p.files_cut === true && typeof p.files_count === 'number' ? { filesCount: p.files_count } : {}),
		...(p.files_too_many === true ? { filesTooMany: true } : {}),
	};
}

// A dependency as apk says it: the name it's on, and the rest
// ("kmod-veth>=0": kmod-veth, ">=0"; "!sewr-web<0.1.0": a conflict)
export function dependencyParts(d: string): { name: string; constraint: string; conflict: boolean } {
	const conflict = d.startsWith('!');
	const m = /^([A-Za-z0-9][A-Za-z0-9._+:-]*?)([<>=~].*)?$/.exec(conflict ? d.slice(1) : d);
	return m ? { name: m[1], constraint: m[2] ?? '', conflict } : { name: d, constraint: '', conflict };
}

// --- the feeds (/etc/apk/repositories.d)

export interface FeedFile {
	id: string;       // customfeeds, distfeeds, repositories
	path: string;
	text: string;
	version: string;  // what the router compares to write it back
	exists: boolean;
	unreadable?: boolean;
}

export const FEED_MAX = 16384;

export async function loadFeeds(ubus: Ubus): Promise<FeedFile[]> {
	const r = await ubus.call<any>('sewr-packages', 'feeds');
	return (Array.isArray(r?.files) ? r.files : []).filter((f: any) => typeof f?.id === 'string' && typeof f.path === 'string').map((f: any): FeedFile => ({
		id: f.id, path: f.path, text: typeof f.text === 'string' ? f.text : '', version: String(f.version ?? ''), exists: f.exists === true,
		...(f.error === 'unreadable' ? { unreadable: true } : {}),
	}));
}

// What's wrong with a feeds line (the plugin's feed_line_ok); undefined:
// a comment, nothing, or [@TAG] [v2|v3] URL [COMPONENT...], the URL
// http(s), ftp or file, or an absolute path.
export function feedLineError(line: string): string | undefined {
	if (new TextEncoder().encode(line).length > 1024) return t('sewr.core.common.too_long', 'Too long');
	if (/[\x00-\x08\x0a-\x1f\x7f]/.test(line)) return t('sewr.core.common.no_control_characters', 'No control characters');
	const tv = line.trim();
	if (tv === '' || tv.startsWith('#')) return undefined;
	const w = tv.split(/[ \t]+/);
	let i = 0;
	if (/^@[A-Za-z0-9._-]+$/.test(w[i])) i++;
	if (w[i] === 'v2' || w[i] === 'v3') i++;
	if (!/^((https?|ftp|file):\/\/\S+|\/\S*)$/.test(w[i] ?? '')) return t('sewr.core.packages.a_feed_s_url_https', 'A feed\'s URL (https://…/packages.adb), maybe after @tag, or a comment starting with #');
	if (w.slice(i + 1).some(c => !/^[A-Za-z0-9._-]+$/.test(c))) return t('sewr.core.packages.after_the_url_only_component', 'After the URL, only component names (letters, digits, . _ -)');
	return undefined;
}

// the lines with errors (from 1); lines the file had are left alone, as the router does
export function feedErrors(text: string, before: string): { line: number; error: string }[] {
	const had = new Set(before.split('\n'));
	return text.split('\n').flatMap((l, i) => {
		const error = had.has(l) ? undefined : feedLineError(l);
		return error ? [{ line: i + 1, error }] : [];
	});
}

// Writes feeds file id if it's still as loaded: its new version.
export async function saveFeed(ubus: Ubus, id: string, text: string, version: string): Promise<string> {
	let r: any;
	try {
		r = await ubus.call<any>('sewr-packages', 'set_feed', { id, text, version });
	} catch (e) {
		if (e instanceof UbusError && e.hasStatus(UbusStatus.NOT_FOUND)) throw new PackageError(t('sewr.core.packages.the_file_isn_t_on', 'The file isn\'t on the router any more: reload'));
		throw e;
	}
	const no = refusal(r);
	if (no === 'conflict') throw new PackageError(t('sewr.core.packages.the_file_changed_on_the', 'The file changed on the router since it was loaded: reload it and make your change again'));
	if (no === 'invalid_line') throw new PackageError(t('sewr.core.common.router_refuses_line', 'The router doesn\'t take line {line}', { line: r.line }));
	if (no) throw new PackageError(t('sewr.core.common.router_refused_code', 'The router refused it ({code})', { code: no }));
	if (typeof r?.version !== 'string') throw new PackageError(t('sewr.core.packages.the_router_didn_t_say', 'The router didn\'t say the file was written'));
	return r.version;
}

// --- an uploaded package

export type PackageUploadInfo = UploadInfo;

export const loadPackageUploadInfo = (ubus: Ubus): Promise<PackageUploadInfo> => loadUploadInfo(ubus, 'sewr-packages');

const mib = (n: number) => `${fixed((n / 1048576), 1)} MiB`;

// What's wrong with a package file of size bytes named name ('' unknown); undefined if it may be one.
export function packageFileError(size: number, name: string, info?: PackageUploadInfo): string | undefined {
	if (!size) return t('sewr.core.common.file_empty', 'The file is empty');
	if (name && !/\.apk$/i.test(name)) return t('sewr.core.packages.not_an_apk_file_apk', 'Not an .apk file (apk-tools 3 packages end in .apk; .ipk is opkg\'s)');
	if (info?.max && size > info.max) return t('sewr.core.packages.too_big_for_a_package', '{max, select, none {Too big for a package upload} other {Too big for a package upload (at most {max})}}', { max: atMost(info.max) });
	const replaced = info?.otherUpload ? info.otherUploadSize : info?.upload?.received ?? 0;
	const free = info?.memAvailable === undefined || replaced === undefined ? undefined : info.memAvailable + replaced;
	if (free !== undefined && free - size < info!.reserve) return t('sewr.core.packages.the_router_doesn_t_have', 'The router doesn\'t have the RAM for it ({mib} fit now)', { mib: mib(Math.max(0, free - info!.reserve)) });
	return undefined;
}

export const DOWNLOAD_RUNNING = () => protect('state', t('sewr.core.packages.a_download_is_running', 'A download is running: wait for it to end, or stop it, then upload'));
// the same, as the router's refusal of an upload
const DOWNLOAD_RUNNING_REFUSED = () => protect('error', t('sewr.core.packages.a_download_is_running_refused', 'A download is running: wait for it to end, or stop it, then upload'));
// why an upload can't begin now: a download runs (the router refuses one meanwhile)
export const uploadWaits = (j: PackageJob | undefined): string | undefined => (j?.running && j.action === 'fetch' ? DOWNLOAD_RUNNING() : undefined);

function uploadRefused(r: any): void {
	if (busyJob(r) && r.job?.action === 'fetch') throw new PackageError(DOWNLOAD_RUNNING_REFUSED());
	if (busyJob(r)) throw new PackageError(t('sewr.core.packages.apk_is_installing_the_upload', 'apk is installing the upload there is: wait for it to end'));
	notBusy(r);
	const said = uploadRefusedText(r, mib);
	if (said) throw new PackageError(said);
	const no = refusal(r);
	if (no && no !== 'busy') throw new PackageError(t('sewr.core.common.router_refused_code', 'The router refused it ({code})', { code: no }));
}

// Uploads a package file in chunks: its id on the router. limits: the
// router's (loadPackageUploadInfo's); not given, they're asked first.
export async function uploadPackage(ubus: Ubus, bytes: UploadSource, o: Pick<UploadOptions, 'progress' | 'signal' | 'onId' | 'limits'> = {}): Promise<string> {
	const size = sourceSize(bytes);
	const bad = packageFileError(size, '');
	if (bad) throw new PackageError(bad);
	return uploadChunks(ubus, 'sewr-packages', 'upload', bytes, {
		...o,
		limits: o.limits ?? await uploadLimits(ubus, 'sewr-packages'),
		failed: uploadFailed(why => new PackageError(why), 'file', true),
		refused: uploadRefused,
	});
}

export interface UploadCheck {
	size: number;
	sha256?: string;
	signature: 'trusted' | 'untrusted' | 'bad'; // apk verify's
	valid: boolean;      // apk reads it as a package
	trusted: boolean;    // signed by a key the router has
	messages: string;    // what apk verify said
	url?: string;        // a download's URL (masked)
	listed?: string[];   // the versions of its name the lists have (undefined: not asked)
	package?: {
		name?: string; version?: string; description?: string; arch?: string; license?: string; origin?: string; size?: number;
		depends: string[]; provides: string[];
	};
}

export async function checkPackageUpload(ubus: Ubus, id: string): Promise<UploadCheck> {
	let r: any;
	try {
		r = await ubus.call<any>('sewr-packages', 'check_upload', { id });
	} catch (e) {
		throw e instanceof UbusError && e.hasStatus(UbusStatus.NOT_FOUND) ? new PackageError(UPLOAD_GONE()) : e;
	}
	uploadRefused(r);
	if (typeof r?.size !== 'number' || typeof r.valid !== 'boolean') throw new PackageError(t('sewr.core.packages.the_router_didn_t_check', 'The router didn\'t check it'));
	const p = r.package;
	const shortText = (k: string) => (someText(p?.[k]) ? { [k]: p[k] as string } : {});
	return {
		size: r.size, ...(typeof r.sha256 === 'string' && /^[0-9a-f]{64}$/.test(r.sha256) ? { sha256: r.sha256 } : {}),
		signature: r.signature === 'trusted' || r.signature === 'untrusted' ? r.signature : 'bad',
		valid: r.valid, trusted: r.trusted === true, messages: typeof r.messages === 'string' ? r.messages : '',
		...(typeof r.url === 'string' ? { url: r.url } : {}),
		...(Array.isArray(r.listed) ? { listed: strings(r.listed, 8) } : {}),
		...(p && typeof p === 'object' ? {
			package: {
				...(typeof p.name === 'string' && !packageNameError(p.name) ? { name: p.name } : {}),
				...shortText('version'), ...shortText('description'), ...shortText('arch'), ...shortText('license'), ...shortText('origin'),
				...(typeof p.size === 'number' ? { size: p.size } : {}),
				depends: strings(p.depends), provides: strings(p.provides),
			},
		} : {}),
	};
}

export async function discardUpload(ubus: Ubus, id: string): Promise<void> {
	let r: any;
	try {
		r = await ubus.call<any>('sewr-packages', 'discard', { id });
	} catch (e) {
		if (e instanceof UbusError && e.hasStatus(UbusStatus.NOT_FOUND)) return;
		throw e;
	}
	uploadRefused(r);
}

// --- a package from a URL

export const URL_MAX = 2048;

// What's wrong with url for a download (the plugin's url_error, sewr.apk);
// undefined: the router takes it. http: an http URL is meant (no TLS).
export function packageUrlError(url: string, o: { http?: boolean } = {}): string | undefined {
	const u = url.trim();
	if (u === '') return t('sewr.core.common.required', 'Required');
	if (new TextEncoder().encode(u).length > URL_MAX) return t('sewr.core.common.too_long', 'Too long');
	if (!/^[!-~]+$/.test(u)) return t('sewr.core.packages.url_characters', 'A URL has no spaces, and only ASCII letters, digits and punctuation');
	const m = /^(https?):\/\/([^/?#]*)([/?][^#]*)?$/.exec(u);
	if (!m) return t('sewr.core.packages.url_form', 'A URL starting with https:// (or http://), without a #fragment');
	if (m[2].includes('@')) return t('sewr.core.packages.url_credentials', 'No user name or password in the URL: the router\'s process list would show it');
	const h = /^([A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)*\.?|\[[0-9A-Fa-f:.]+\])(:([0-9]{1,5}))?$/.exec(m[2]);
	if (!h || (h[6] !== undefined && (+h[6] < 1 || +h[6] > 65535))) return t('sewr.core.packages.url_host', 'Not a host name or address (with an optional port from 1 to 65535)');
	if (m[3] !== undefined && !/^[A-Za-z0-9._~:/?@!$&()*+,;=%[\]-]*$/.test(m[3])) return t('sewr.core.packages.url_path', 'The path has characters a URL doesn\'t (quotes, angle brackets, backslashes, braces): percent-encode them');
	if (m[1] === 'http' && !o.http) return t('sewr.core.packages.url_http', 'An http URL has no TLS: confirm http to download it anyway');
	return undefined;
}

// What downloading over http means, for the confirmation.
export const httpNote = (): string => protect('warning', t('sewr.core.packages.http_note', 'Over http, anyone between the router and the server can see what is downloaded, or swap the file for another. The router still checks the signature: a package no key it has signed needs "allow untrusted" to install, as an upload does.'));

// Starts a download of url into an upload of this session's: { started:
// true, job, upload (its id: checkPackageUpload and startAction's
// install_file take it once jobOk), limit }, or { started: false, job }
// (another job runs: that one). http: an http URL is meant.
export async function fetchPackage(ubus: Ubus, url: string, o: { http?: boolean } = {}): Promise<{ started: boolean; job: PackageJob; upload?: string; limit?: number }> {
	const u = url.trim();
	const bad = packageUrlError(u, o);
	if (bad) throw new PackageError(bad);
	let r: any;
	try {
		r = notBusy(await ubus.call<any>('sewr-packages', 'fetch', { url: u, ...(o.http ? { http: true } : {}) }));
	} catch (e) {
		if (e instanceof UbusError && e.hasStatus(UbusStatus.NOT_SUPPORTED)) throw new PackageError(t('sewr.core.packages.fetch_not_supported', 'This router can\'t download packages from here (no uclient-fetch, ucode or start-stop-daemon)'));
		throw e;
	}
	const no = busyJob(r) ? undefined : refusal(r);
	if (no === 'http') throw new PackageError(t('sewr.core.packages.url_http', 'An http URL has no TLS: confirm http to download it anyway'));
	if (no === 'credentials') throw new PackageError(t('sewr.core.packages.url_credentials', 'No user name or password in the URL: the router\'s process list would show it'));
	if (no === 'no_room') throw new PackageError(t('sewr.core.packages.fetch_no_room', 'The router doesn\'t have the RAM to spare for a download ({mib} available)', { mib: mib(Number(r.available) || 0) }));
	if (no) throw new PackageError(t('sewr.core.common.router_refused_code', 'The router refused it ({code})', { code: no }));
	const started = await startedOrRunning(ubus, r);
	const id = typeof r?.upload?.id === 'string' && /^[0-9a-f]{32}$/.test(r.upload.id) ? r.upload.id as string : undefined;
	return { ...started, ...(started.started && id ? { upload: id } : {}), ...(typeof r?.limit === 'number' ? { limit: r.limit } : {}) };
}

// The package to install by name instead of the upload: one the lists have
// at the upload's version (listedText's first case), else undefined.
export function listedByName(c: UploadCheck): { name: string; version: string } | undefined {
	const p = c.package;
	return !c.trusted && p?.name && p.version !== undefined && c.listed?.includes(p.version) ? { name: p.name, version: p.version } : undefined;
}

// What an upload's check says about installing it by name instead: a
// package the lists have (OpenWrt signs its lists, not each package, so
// its own read as untrusted here); undefined: nothing to say.
export function listedText(c: UploadCheck): string | undefined {
	if (c.trusted || !c.package?.name || !c.listed?.length) return undefined;
	const name = c.package.name;
	return listedByName(c)
		? protect('warning', t('sewr.core.packages.listed_same', 'The router\'s package lists have {name} at this version: install it by name instead, which apk checks against the signed list (OpenWrt signs its lists, not each package).', { name }))
		: protect('warning', t('sewr.core.packages.listed_other', 'The router\'s package lists have {name} at {versions}: installing it by name is checked against the signed list (OpenWrt signs its lists, not each package).', { name, versions: formatList(c.listed) }));
}
