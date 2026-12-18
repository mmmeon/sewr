// Installing a package by name with LuCI's translations, as LuCI 25.12's
// package manager offers them: a LuCI package (offersTranslations) is
// asked about first, its translations for the languages here listed and
// ticked by default, then installed in one apk add with it
// (startAction's install of names). Other packages install as before
// (PackageActions.act, asked first where packageActionQuestion says).

import { type TranslationsLoaded, loadTranslationOffer, offersTranslations } from '../package-translations.ts';
import { actionOptions, type RiskAbout } from '../packages.ts';
import { packageError } from '../package-job.ts';
import { PageActions, type PageOn } from '../page-actions.ts';
import { isSessionGone, type Ubus } from '../client.ts';
import type { Client } from './common.ts';
import { AFTER_WORDS, packageActionKey, packageActionQuestion, type PackageActions, translationsErrorText } from './packages.ts';
import { t } from '../i18n.ts';
import { protect } from '../locale.ts';

export interface InstallAsk {
	name: string;
	key: string;                 // where it was asked (a list's row)
	loading: boolean;
	offer?: TranslationsLoaded;
	error?: string;              // the translations couldn't be listed: why
	translations: boolean;       // ticked: they go with it
}

export const TRANSLATIONS_WORDS = {
	get loading() { return AFTER_WORDS.loading; },
	// the box's flag; the names go below it (a terminal cuts a long label short)
	flag: (n: number) => t('sewr.core.views.package-install.flag', '{count, plural, one {With its translation} other {With its translations}}', { count: n }),
	get none() { return protect('state', t('sewr.core.views.package-install.none', 'No translation of it for the languages here.')); },
};

// What's asked before installing ask.name: its translations (the box's
// tick), what the page's options mean (packageActionQuestion's, the
// overwrite note), and the names it installs (what install takes as its
// confirmation); undefined while they're being listed.
export function installQuestion(a: InstallAsk, client: Client, about: RiskAbout = {}) {
	if (a.loading) return undefined;
	const names = [a.name, ...(a.translations ? a.offer?.install ?? [] : [])];
	const risk = packageActionQuestion('install', a.name, client, about);
	const simulate = actionOptions('install', about.opts).simulate ? 'yes' : 'no';
	const label = protect('confirm', t('sewr.core.views.package-install.install_label', '{simulate, select, yes {{count, plural, =0 {Simulate installing {name}} one {Simulate installing {name} and its translation} other {Simulate installing {name} and its translations}}} other {{count, plural, =0 {Install {name}} one {Install {name} and its translation} other {Install {name} and its translations}}}}', { simulate, count: names.length - 1, name: a.name }));
	return {
		label, names, ask: t('sewr.core.common.action_now', '{label} now?', { label }), detail: risk?.detail ?? '', strong: !!risk?.strong, refused: !!risk?.refused,
	};
}

// One install asked about at a time (a later one takes its place).
export class PackageInstall extends PageActions<{ asking?: InstallAsk }> {
	#gen = 0;

	constructor(ubus: Ubus, on?: PageOn) {
		super(ubus, {}, on);
	}

	override stop(): void {
		super.stop();
		this.#gen++;
	}

	// Whether installing name is asked here first (a LuCI package): then
	// its translations are listed, the box's state in asking.
	open = (name: string, key: string): boolean => {
		if (!offersTranslations(name)) return false;
		const gen = ++this.#gen;
		this.set({ asking: { name, key, loading: true, translations: true } });
		void (async () => {
			try {
				const offer = await loadTranslationOffer(this.ubus, name);
				if (gen === this.#gen) this.set({ asking: { ...this.state.asking!, loading: false, offer } });
			} catch (e) {
				if (isSessionGone(e)) return this.expired();
				if (gen === this.#gen) this.set({ asking: { ...this.state.asking!, loading: false, error: translationsErrorText(packageError(e)) } });
			}
		})();
		return true;
	};

	cancel = (): void => {
		this.#gen++;
		if (this.state.asking) this.set({ asking: undefined });
	};

	setTranslations = (on: boolean): void => {
		const a = this.state.asking;
		if (a) this.set({ asking: { ...a, translations: on } });
	};

	// Installs what was asked about: confirmed is the names the question
	// listed (installQuestion's names), and must be what the box says
	// still (else nothing is sent). The failure is said under the
	// package's own install key.
	install = async (actions: PackageActions, client: Client, confirmed: string[], about: RiskAbout = {}): Promise<boolean> => {
		const a = this.state.asking;
		const q = a && installQuestion(a, client, about);
		if (!a || !q || q.refused || q.names.length !== confirmed.length || q.names.some((n, i) => n !== confirmed[i])) return false;
		const started = await actions.act('install', q.names.length === 1 ? q.names[0] : q.names, {}, packageActionKey('install', a.name));
		if (started && this.state.asking === a) this.set({ asking: undefined });
		return started;
	};
}
