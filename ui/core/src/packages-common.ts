// The upgrades the package lists have, for the overview (one call), and
// what the Packages page shares with it: package names, the lists' age,
// the plugin being busy. Apart from packages.ts, which loads with its page.

import { refusal, type Ubus } from './client.ts';
import { PageError } from './errors.ts';
import { shared } from './shared-load.ts';
import { t } from './i18n.ts';
import { protect } from './locale.ts';

export class PackageError extends PageError {}

// the plugin runs one apk query at a time, and a few more wait
const BUSY = () => protect('error', t('sewr.core.packages-common.busy', 'The router is busy with other package queries (other pages or tabs): try again in a moment'));
// busy with a job (what: job) is left to the caller: it has the job
export const notBusy = (r: any) => {
	if (refusal(r) === 'busy' && r.what !== 'job') throw new PackageError(BUSY());
	return r;
};
export const busyJob = (r: any) => refusal(r) === 'busy' && r.what === 'job';

// --- names

export const PACKAGE_NAME_MAX = 128;

// What's wrong with a package name; undefined if the plugin takes it:
// apk's package name characters (letters, digits, . _ + -), starting with
// a letter or digit, no constraint syntax (= < > ~ @ !), not a .apk or
// .adb file name, at most PACKAGE_NAME_MAX bytes.
export function packageNameError(name: string): string | undefined {
	if (name === '') return t('sewr.core.common.required', 'Required');
	if (name.length > PACKAGE_NAME_MAX) return t('sewr.core.packages-common.at_most_characters', 'At most {package_name_max} characters', { package_name_max: PACKAGE_NAME_MAX });
	if (!/^[A-Za-z0-9._+-]+$/.test(name)) return t('sewr.core.packages-common.only_letters_digits_and', 'Only letters, digits, ., _, + and -');
	if (!/^[A-Za-z0-9]/.test(name)) return t('sewr.core.common.starts_with_letter_or_digit', 'Starts with a letter or digit');
	if (/\.(apk|adb)$/i.test(name)) return t('sewr.core.packages-common.a_package_name_not_a', 'A package name, not a file');
	return undefined;
}

export interface PackageLists {
	updated?: number; // unix seconds the lists were fetched; undefined: none (update them)
	age?: number;     // seconds since, by the router's clock
}

// the lists' age from a reply that has it
export const packageLists = (r: any): PackageLists => (typeof r?.lists?.updated === 'number' ? {
	updated: r.lists.updated, ...(typeof r.lists.now === 'number' ? { age: Math.max(0, r.lists.now - r.lists.updated) } : {}),
} : {});

// a reply's package entry with a name the plugin takes and a version
export const isNamedPackage = (p: any) => typeof p?.name === 'string' && !packageNameError(p.name) && typeof p.version === 'string';

// what the lists' upgrades are, as loaded: how many, whether there are
// lists, how old (s), and each as name and newer version (for a notice's
// dismissal of this set)
export interface UpgradeCount {
	count: number;
	listed: boolean;
	age?: number;
	upgrades: string[]; // "name version"
}

// whoever wants each load (the shell's upgrades notice), by the router asked
type UpgradesHeard = (ubus: Ubus, r: UpgradeCount) => void;
const heard = new Set<UpgradesHeard>();
export function onUpgradeCount(f: UpgradesHeard): () => void {
	heard.add(f);
	return () => void heard.delete(f);
}

// For the overview: how many upgrades the lists have (listed: there are
// lists at all). A caller while a load is under way (the Overview's and
// the shell's notice) gets its answer.
export const loadUpgradeCount = (ubus: Ubus): Promise<UpgradeCount> => shared(ubus, 'upgradable', () => askUpgradeCount(ubus));

async function askUpgradeCount(ubus: Ubus): Promise<UpgradeCount> {
	const r = notBusy(await ubus.call<any>('sewr-packages', 'upgradable'));
	const pkgs = Array.isArray(r?.packages) ? r.packages.filter(isNamedPackage) : [];
	const l = packageLists(r);
	const out: UpgradeCount = {
		count: pkgs.length, listed: l.updated !== undefined, ...(l.age !== undefined ? { age: l.age } : {}),
		upgrades: pkgs.map((p: { name: string; version: string }) => `${p.name} ${p.version}`),
	};
	for (const f of [...heard]) f(ubus, out);
	return out;
}

// the upgrades the overview says (none without lists: upgradesFact says nothing)
export const loadOverviewUpgrades = (ubus: Ubus): Promise<number> => loadUpgradeCount(ubus).then(r => (r.listed ? r.count : 0));
