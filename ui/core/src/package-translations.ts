// LuCI's translations offered with an install, as LuCI 25.12's package
// manager offers them (luci-app-package-manager, handleInstall): a LuCI
// package luci-TYPE-BASE (TYPE not i18n) comes with luci-i18n-BASE-LANG
// for each language there is; a language's base translation
// luci-i18n-base-LANG comes with luci-i18n-BASE-LANG for each LuCI
// package installed. LuCI installs them in the same apk add, the box
// ticked by default (startAction's install of names).
//
// The languages: those whose base translation is installed
// (luci-i18n-base-LANG, as LuCI takes them), and the configured one
// (luci.main.lang, unless auto: its uci name, zh_cn, is the packages'
// zh-cn; luci.mk writes luci.languages.<suffix with _ for ->). That one
// is sewr's addition: LuCI 25.12 uses only the installed base
// translations. LuCI adds en to its list as well; no luci-i18n-*-en package exists (English is
// LuCI's own text), so it isn't one here.
//
// The router (sewr-packages translations) hands over the lists'
// candidates for name (sewr.apk's i18n_pattern: the same split of
// luci-TYPE-BASE, change both), the installed LuCI packages and
// luci.main.lang; the choice is made here.

import { refusal, type Ubus, UbusError } from './client.ts';
import { notBusy, PackageError, packageLists, packageNameError, type PackageLists } from './packages-common.ts';
import { t } from './i18n.ts';

export interface TranslationCandidate {
	name: string;
	version: string;
}

export interface TranslationPackage {
	name: string;
	version: string;
	language: string;   // the package's language suffix: de, pt-br, zh-cn
	installed: boolean; // already there (apk add would leave it)
}

export interface TranslationOffer {
	luci: boolean;                  // name is a LuCI package that can have translations
	languages: string[];            // the languages there are (sorted)
	packages: TranslationPackage[]; // the translations that go with name, by name
	install: string[];              // those not installed yet: what to add to the install
}

// LuCI's split of a package name: luci-TYPE-BASE
const luciParts = (name: string): { type: string; base: string } | undefined => {
	const m = /^luci-([^-]+)-(.+)$/.exec(name);
	return m ? { type: m[1], base: m[2] } : undefined;
};

const BASE = 'luci-i18n-base-';

// whether name can come with translations (luci-TYPE-BASE, or a language's
// base translation): only then is the router asked (loadTranslationOffer)
export function offersTranslations(name: string): boolean {
	const parts = luciParts(name);
	return !!parts && (parts.type !== 'i18n' || (parts.base.startsWith('base-') && parts.base.length > 5));
}

// a uci language name as the packages' suffix: zh_cn is zh-cn
const suffixOf = (lang: string) => lang.toLowerCase().replace(/_/g, '-');

// The languages there are: installed base translations, and luci.main.lang
// unless it's auto or not set.
export function luciLanguages(installed: string[], lang?: string | null): string[] {
	const out = new Set<string>();
	for (const n of installed) if (n.startsWith(BASE) && n.length > BASE.length) out.add(n.slice(BASE.length));
	if (lang && lang !== 'auto' && /^[A-Za-z0-9_-]+$/.test(lang)) out.add(suffixOf(lang));
	return [...out].sort();
}

// The translations that go with installing name, LuCI's way. installed:
// the installed packages' names (luci-* is enough); available: the lists'
// candidates (the router's, or any superset); lang: luci.main.lang.
export function translationOffer(name: string, o: { installed: string[]; available: TranslationCandidate[]; lang?: string | null }): TranslationOffer {
	const languages = luciLanguages(o.installed, o.lang);
	const parts = luciParts(name);
	const none = { luci: false, languages, packages: [], install: [] };
	if (!parts || !offersTranslations(name)) return none;
	const installed = new Set(o.installed);
	const available = new Map<string, string>();
	for (const p of o.available) if (!available.has(p.name)) available.set(p.name, p.version);
	// each wanted name with its language
	const wanted = new Map<string, string>();
	if (parts.type !== 'i18n') {
		for (const l of languages) wanted.set(`luci-i18n-${parts.base}-${l}`, l);
	} else {
		const l = parts.base.slice(5);
		for (const n of installed) {
			const p = luciParts(n);
			if (p && p.type !== 'i18n') wanted.set(`luci-i18n-${p.base}-${l}`, l);
		}
	}
	const packages = [...wanted].filter(([n]) => n !== name && available.has(n))
		.map(([n, language]): TranslationPackage => ({ name: n, version: available.get(n)!, language, installed: installed.has(n) }))
		.sort((a, b) => a.name.localeCompare(b.name));
	return { luci: true, languages, packages, install: packages.filter(p => !p.installed).map(p => p.name) };
}

export interface TranslationsLoaded extends TranslationOffer {
	lists: PackageLists; // no lists: no candidates (update them)
}

// The translations that go with installing name, from the router.
export async function loadTranslationOffer(ubus: Ubus, name: string): Promise<TranslationsLoaded> {
	const bad = packageNameError(name);
	if (bad) throw new PackageError(t('sewr.core.packages.not_a_package_name', 'Not a package name: {bad}', { bad: bad.toLowerCase() }));
	let r: any;
	try {
		r = notBusy(await ubus.call<any>('sewr-packages', 'translations', { name }));
	} catch (e) {
		// a router whose sewr is older than the method: nothing to offer
		if (e instanceof UbusError && e.notFound) return { luci: false, languages: [], packages: [], install: [], lists: {} };
		throw e;
	}
	if (refusal(r)) throw new PackageError(t('sewr.core.common.router_refused_code', 'The router refused it ({code})', { code: refusal(r) }));
	const names = (l: unknown): string[] => (Array.isArray(l) ? l.filter((n): n is string => typeof n === 'string' && !packageNameError(n)) : []);
	const available = (Array.isArray(r?.available) ? r.available : [])
		.filter((p: any) => typeof p?.name === 'string' && !packageNameError(p.name) && typeof p.version === 'string')
		.map((p: any): TranslationCandidate => ({ name: p.name, version: p.version }));
	const offer = r?.luci === true ? translationOffer(name, { installed: names(r.installed), available, lang: typeof r.lang === 'string' ? r.lang : null })
		: { luci: false, languages: [], packages: [], install: [] };
	return { ...offer, lists: packageLists(r) };
}
