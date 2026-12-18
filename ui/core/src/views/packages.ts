// Packages as both clients show them: what the page says (installed,
// upgrades, the lists' age), a package's line, what an action asks first,
// the last job's state, a search (PackageSearch) and the actions
// (PackageActions: one at a time, started on the router as a job that
// core's JobWatch follows).

import { formatBytes, formatDuration, sizeText } from '../format.ts';
import {
	actionOptions, checkPackageUpload, dependencyParts, discardUpload, FEED_MAX, feedErrors, type FeedFile, type FoundPackage, type Installed, type InstalledPackage, loadFeeds, loadPackageInfo, packageActionLabel, packageFileError, type PackageInfo, packageRisk, type PackageUploadInfo, type RiskAbout, upgradeKind, upgradesTogether, saveFeed, searchPackages, type SearchResult, searchTermError, startAction, type UploadCheck, uploadPackage, fetchPackage, httpNote, packageUrlError,
} from '../packages.ts';
import { type ActionOptions, listNames, type PackageAction, packageError, type PackageJob, stopJob, jobTitle, jobOk, urlFileName } from '../package-job.ts';
import { loadTranslationOffer, offersTranslations } from '../package-translations.ts';
import { PageActions, type PageOn } from '../page-actions.ts';
import { isSessionGone, type Readable, type Ubus, UbusError, UbusStatus, UploadCancelled, type UploadState } from '../client.ts';
import { type Client } from './common.ts';
import { earlierText, UPLOAD_CANCELLED, uploadingText } from './earlier-upload.ts';
import type { ImageFile } from './firmware.ts';
import { perLocale, t } from '../i18n.ts';
import { formatDateTime, formatTime } from '../intl.ts';
import { aside, protect } from '../locale.ts';
import { sentences } from '../sentences.ts';

export const OPTIONS_TITLE = () => t('sewr.core.views.packages.options_title', 'Options');
export const OPTIONS_NOTE = () => aside('explain', t('sewr.core.views.packages.explain.options_note', 'For the actions started from this page. Simulating runs apk with --simulate: it says what it would do, and nothing changes.'));
export const OPTION_WORDS = {
	get simulate() { return t('sewr.core.views.packages.option_words.simulate', 'Simulate only (apk --simulate)'); },
	get overwrite() { return t('sewr.core.views.packages.option_words.overwrite', 'Allow overwriting files other packages own (--force-overwrite; installs)'); },
	get dependents() { return t('sewr.core.views.packages.option_words.dependents', 'Remove with what needs it (apk del -r)'); },
};
export const UPGRADES_TITLE = () => t('sewr.core.page-tabs.upgrades', 'Upgrades');
export const UPGRADES_NOTE = () => sentences(aside('explain', t('sewr.core.views.packages.explain.upgrades_note', 'Add-ons, LuCI and OpenWrt\'s application packages upgrade together; system packages one at a time.')), aside('advice', t('sewr.core.views.packages.advice.firmware_keeps_current', 'A firmware upgrade keeps the system current.')));
export const UPGRADE_WORDS = perLocale(() => ({
	selectAll: (n: number) => t('sewr.core.views.packages.all_that_upgrade_together', 'All {count} that upgrade together', { count: n }),
	every: (n: number) => t('sewr.core.views.packages.upgrade_all', 'Upgrade all {count}…', { count: n }),
	pick: t('sewr.core.views.packages.upgrade_some', 'Upgrade some'),
	selected: (n: number) => (n ? t('sewr.core.views.packages.upgrade', '{count, plural, one {Upgrade one…} other {Upgrade #…}}', { count: n }) : t('sewr.core.views.packages.upgrade_selected', 'Upgrade selected')),
	starting: t('sewr.core.views.packages.upgrading', 'Upgrading…'),
}));
export const INSTALL_TITLE = () => t('sewr.core.page-tabs.install', 'Install');
export const INSTALL_NOTE = () => sentences(aside('hint', t('sewr.core.views.packages.hint.install_note', 'Search the package lists by name or description, then install from the router\'s feeds.')), protect('warning', t('sewr.core.views.packages.install_runs_scripts', 'Installing runs the package\'s scripts as root.')));
export const UPDATE_LISTS_FIRST = () => protect('warning', t('sewr.core.views.packages.update_lists_first', 'Update the package lists first (above).'));
export const INSTALLED_TITLE = () => t('sewr.core.page-tabs.installed', 'Installed');
export const NO_INSTALLED_MATCH = () => t('sewr.core.views.packages.no_installed_match', 'No installed package matches.');
export const SEARCH_LABEL = () => t('sewr.core.views.packages.search_label', 'Name or description');
export const SEARCH_PLACEHOLDER = () => aside('example', t('sewr.core.views.packages.example.search_placeholder', 'e.g. tcpdump'));
export const FILTER_PLACEHOLDER = () => t('sewr.core.views.packages.search_label', 'Name or description');
export const WAITING_FOR_APK = () => protect('state', t('sewr.core.views.packages.waiting_for_apk', 'Waiting for apk…'));
export const PACKAGE_WORDS = perLocale(() => ({
	filter: t('sewr.core.common.filter', 'Filter'), search: t('sewr.core.common.search_action', 'Search'), searching: t('sewr.core.views.packages.searching', 'Searching…'), stop: t('sewr.core.views.packages.stop', 'Stop…'), stopping: t('sewr.core.views.packages.stopping', 'Stopping…'), shown: t('sewr.core.views.packages.shown', 'Shown'),
	all: (n: number) => t('sewr.core.views.packages.all_packages', 'All {count} packages', { count: n }), starting: t('sewr.core.views.packages.package_words.starting', 'starting…'), earlier: (n: number) => t('sewr.core.views.packages.package_words.earlier', '{count, plural, one {… # earlier line} other {… # earlier lines}}', { count: n }),
}));
export const SEARCH_SHOWN = 200; // results shown
export const FIRST_SHOWN = () => t('sewr.core.views.packages.first_shown', 'The first {count} are shown: search for something longer.', { count: SEARCH_SHOWN });
export const packagesLoadErrorText = (error: string) => t('sewr.core.views.packages.can_t_list_the_packages', 'Can\'t list the packages: {error}', { error });
export const upgradesErrorText = (error: string) => t('sewr.core.views.packages.can_t_list_the_upgrades', 'Can\'t list the upgrades: {error}', { error });
export const jobErrorText = (error: string) => t('sewr.core.views.packages.can_t_read_the_last', 'Can\'t read the last action: {error}', { error });
export const searchErrorText = (error: string) => t('sewr.core.views.packages.can_t_search', 'Can\'t search: {error}', { error });
export const updateListsLabel = (updating: boolean) => (updating ? t('sewr.core.views.packages.updating_lists', 'Updating lists…') : t('sewr.core.packages.update_lists', 'Update lists'));

// what's installed, how many upgrades, how old the lists are
export function packagesSummary(data: Installed): string {
	const head = data.lists.updated !== undefined
		? t('sewr.core.views.packages.installed_upgrades', '{count, plural, one {{installed} installed · one upgrade.} other {{installed} installed · # upgrades.}}', { count: data.upgrades.length, installed: data.packages.length })
		: t('sewr.core.views.packages.installed', '{count} installed.', { count: data.packages.length });
	const lists = data.lists.updated === undefined
		? protect('state', t('sewr.core.views.packages.no_package_lists_yet_they', 'No package lists yet (they\'re kept in RAM, so a restart drops them): update them to see upgrades and search the feeds.'))
		: t('sewr.core.views.packages.package_lists_updated', 'Package lists updated {when}.', { when: data.lists.age !== undefined ? t('sewr.core.views.packages.ago', '{duration} ago', { duration: formatDuration(data.lists.age) }) : formatDateTime(new Date(data.lists.updated * 1000)) });
	return `${head} ${lists}`;
}

// the installed list's "only what was asked for" switch
export const onlyAskedLabel = (data: Installed) =>
	t('sewr.core.views.packages.only_packages_asked_for_of', 'Only packages asked for ({asked} of {count}; the rest are dependencies)', { asked: data.packages.filter(p => p.world).length, count: data.packages.length });

// A package's line after its name: its version (→ the upgrade), size, a
// dependency, installed already (installedAs: the version installed, for
// a search's result)
export function packageDetail(p: InstalledPackage | FoundPackage, installedAs?: string): { version: string; upgrade?: string; rest: string } {
	const own = 'world' in p ? p : undefined;
	return {
		version: p.version,
		...(own?.upgrade ? { upgrade: own.upgrade } : {}),
		rest: [
			own?.size !== undefined ? ` · ${formatBytes(own.size)}` : '',
			own && !own.world ? ` · ${t('sewr.core.views.packages.detail_dependency', 'dependency')}` : '',
			installedAs === undefined ? '' : ` · ${installedAs !== p.version ? t('sewr.core.views.packages.detail_installed_as', 'installed ({version})', { version: installedAs }) : t('sewr.core.views.packages.detail_installed', 'installed')}`,
		].join(''),
	};
}

// why a package can't be removed now (undefined: it can)
export const neededByText = (p: InstalledPackage | FoundPackage) => ('world' in p && p.requiredBy.length ? protect('state', t('sewr.core.views.packages.needed_by', 'Needed by {names}.', { names: listNames(p.requiredBy) })) : undefined);

// what's asked before an action (undefined: it's done at once); refused:
// never done from here (the question says why, with nothing to confirm)
// (o: the options it's started with, and what goes with a removal with
// dependents)
export function packageActionQuestion(action: PackageAction, name: string, client: Client, o: RiskAbout = {}) {
	const risk = packageRisk(action, name, client, o);
	if (!risk.ask) return undefined;
	const label = action === 'upgrade_all' ? protect('confirm', t('sewr.core.views.packages.upgrade_everything', 'Upgrade everything')) : protect('confirm', t('sewr.core.views.packages.action_label', '{action, select, install {Install {name}} install_file {Install {name}} remove {{dependents, select, yes {Remove {name} and what needs it} other {Remove {name}}}} upgrade {Upgrade {name}} upgrade_all {Upgrade all {name}} other {Update lists {name}}}', { action, name, dependents: o.opts?.dependents && o.dependents?.length ? 'yes' : 'no' }));
	return { label, ask: risk.refused ? t('sewr.core.views.packages.stays', '{name} stays.', { name }) : t('sewr.core.common.action_now', '{label} now?', { label }), detail: risk.text ?? '', strong: !!(risk.strong || risk.refused), refused: !!risk.refused };
}

// what's asked before upgrading several at once (always: it's many), with
// what upgrading the risky ones among them means, and what apk brings along
export function upgradeManyQuestion(pkgs: { name: string; upgradeFeed?: string }[], client: Client) {
	const names = pkgs.map(p => p.name);
	const label = protect('confirm', t('sewr.core.views.packages.upgrade_packages', '{count, plural, one {Upgrade # package} other {Upgrade # packages}}', { count: names.length }));
	const risky = names.filter(n => packageRisk('upgrade', n, client).ask);
	const kernel = risky.filter(n => n.startsWith('kmod-') || n === 'kernel');
	const apps = pkgs.filter(p => upgradeKind(p) === 'apps').map(p => p.name);
	return {
		label, ask: t('sewr.core.common.action_now', '{label} now?', { label }), strong: false, refused: false,
		detail: [
			t('sewr.core.views.packages.upgrade_needs', '{names}. apk upgrades what they need too, which can include the system\'s own packages: simulate first to see all it would change.', { names: listNames(names, 6) }),
			apps.length ? t('sewr.core.views.packages.comes_from_openwrt_s_application', '{count, plural, one {{names} comes from OpenWrt\'s application feeds, built for this release: they usually upgrade cleanly.} other {{names} come from OpenWrt\'s application feeds, built for this release: they usually upgrade cleanly.}}', { count: apps.length, names: listNames(apps) }) : '',
			risky.length ? t('sewr.core.views.packages.is_part_of_the_system', '{count, plural, one {{names} is part of the system or of what {client, select, web {this page} other {sewr}} talks to the router through: services may restart, and {client, select, web {this page} other {sewr}} may lose the router for a moment. If it stops answering, only SSH or a restart helps.} other {{names} are part of the system or of what {client, select, web {this page} other {sewr}} talks to the router through: services may restart, and {client, select, web {this page} other {sewr}} may lose the router for a moment. If it stops answering, only SSH or a restart helps.}}', { count: risky.length, names: listNames(risky), client: client.kind }) : '',
			kernel.length ? t('sewr.core.views.packages.kernel_modules_are_built_for', 'Kernel modules are built for one kernel: upgrading them on their own can fail or leave them unloadable.') : '',
		].filter(Boolean).join(' '),
	};
}

// a button's label (starting: it's being started; asks: with an ellipsis)
// (simulating: "Simulate install")
export const packageButtonLabel = (action: PackageAction, name: string, client: Client, starting: boolean, o: RiskAbout = {}) =>
	`${actionOptions(action, o.opts).simulate ? t('sewr.core.views.packages.simulate', '{action, select, install {Simulate install} install_file {Simulate install} remove {Simulate remove} upgrade {Simulate upgrade} upgrade_all {Simulate upgrade all} other {Simulate update lists}}', { action }) : packageActionLabel[action]}${starting || packageRisk(action, name, client, o).ask || (action === 'install' && offersTranslations(name)) ? '…' : ''}`;

// the last job: how long, when it ended
export function jobMeta(j: PackageJob): string {
	return [
		j.elapsed !== undefined ? ` · ${j.running ? formatDuration(j.elapsed) : t('sewr.core.views.packages.job_took', 'took {duration}', { duration: formatDuration(j.elapsed) })}` : '',
		!j.running && j.ended !== undefined ? ` · ${t('sewr.core.views.packages.job_ended', 'ended {time}', { time: formatTime(new Date(j.ended * 1000)) })}` : '',
	].join('');
}

export const START_UNANSWERED = () => protect('error', t('sewr.core.views.packages.start_unanswered', 'The router didn\'t answer properly, so it may have started: the last action shows it if it does (watched for 40 s)'));
export const START_NONE = () => protect('error', t('sewr.core.views.packages.start_none', 'No new action started on the router: nothing was done. Try again.'));

// whose output it is, and what it says before any comes
export const jobOutputLabel = (j: PackageJob | undefined) => (j?.action === 'owut_upgrade' ? t('sewr.core.views.packages.owut_s_output', 'owut\'s output')
	: j?.action === 'fetch' ? t('sewr.core.views.packages.fetch_output', 'uclient-fetch\'s output') : t('sewr.core.packages.apk_output', 'apk\'s output'));
export const jobWaiting = (j: PackageJob | undefined) => (j?.action === 'owut_upgrade' ? protect('state', t('sewr.core.views.packages.waiting_for_owut', 'Waiting for owut…'))
	: j?.action === 'fetch' ? protect('state', t('sewr.core.views.packages.waiting_for_fetch', 'Waiting for uclient-fetch…')) : WAITING_FOR_APK());

// a search's result in words: too many, none, how many
export function searchResultText(r: SearchResult & { term: string }): { text: string; notice?: boolean } {
	if (r.tooMany) return { text: t('sewr.core.views.packages.too_many_packages_match_search', 'Too many packages match "{term}": search for something longer.', { term: r.term }), notice: true };
	if (!r.packages.length) return { text: protect('state', t('sewr.core.views.packages.nothing_matches', 'Nothing matches "{term}".', { term: r.term })) };
	return {
		text: r.descriptions
			? t('sewr.core.views.packages.packages_match', '{count, plural, one {One package matches "{term}".} other {# packages match "{term}".}}', { count: r.packages.length, term: r.term })
			: t('sewr.core.views.packages.too_many_to_show_their', '{count, plural, one {One package matches "{term}" (too many to show their descriptions).} other {# packages match "{term}" (too many to show their descriptions).}}', { count: r.packages.length, term: r.term }),
	};
}

// a search term's error once it's shown (touched: left, or searched)
export const searchTermShown = (term: string, touched: boolean) => (touched && term.trim() !== '' ? searchTermError(term.trim()) : undefined);

// what an action is about, to say a failure where it was asked for
// (several names: one key for all, ':*')
export const packageActionKey = (action: PackageAction, name: string | string[] = '') =>
	`${action}:${Array.isArray(name) ? (name.length === 1 ? name[0] : '*') : name}`;

// Upgrades picked to upgrade together: the names still upgrades that
// upgrade together (upgradesTogether: in the list's order; picked ones
// upgraded meanwhile, or that only upgrade on their own, drop out), the
// action's key, and what to ask first (one: its own question, none if
// harmless; several: always)
export function upgradePick(upgrades: { name: string; upgradeFeed?: string }[], picked: Iterable<string>, client: Client, opts: ActionOptions = {}) {
	const on = new Set(picked);
	const pkgs = upgrades.filter(p => on.has(p.name) && upgradesTogether(p));
	const names = pkgs.map(p => p.name);
	return {
		names,
		key: packageActionKey('upgrade', names),
		question: pkgs.length === 1 ? packageActionQuestion('upgrade', names[0], client, { opts, pkg: pkgs[0] }) : names.length && !opts.simulate ? upgradeManyQuestion(pkgs, client) : undefined,
	};
}

// Upgrade all from the upgrades notice (docs/notifications.md): every
// upgrade that goes together, always asked first (the notice only opened
// the page): its own question, or upgrading many's (a simulation too).
// undefined: none to upgrade
export function upgradeAllAsked(upgrades: { name: string; upgradeFeed?: string }[], client: Client, opts: ActionOptions = {}) {
	const pick = upgradePick(upgrades, upgrades.filter(upgradesTogether).map(p => p.name), client, opts);
	if (!pick.names.length) return undefined;
	return { ...pick, question: pick.question ?? upgradeManyQuestion(upgrades.filter(p => pick.names.includes(p.name)), client) };
}

// the options the page has on (those an action doesn't take are left out
// when it starts)
export interface PageOptions {
	simulate: boolean;
	overwrite: boolean;
	dependents: boolean;
}

interface ActionsState {
	starting?: string;                     // packageActionKey of the one being started
	error?: { key: string; text: string }; // why one didn't start, by its key
	stopping: boolean;
	stopError?: string;
	options: PageOptions;
}

// another job runs on the router: which, and to wait
export const anotherRuns = (job: PackageJob) => protect('error', t('sewr.core.views.packages.another_action_runs_on_the', 'Another action runs on the router: {job}. Wait for it to end.', { job: jobTitle(job) }));

// a download's key (PackageActions' starting and error)
export const FETCH_KEY = 'fetch:';

// what PackageActions needs of the job's watch (core's JobWatch)
export interface JobFollow {
	readonly state: { job?: PackageJob };
	poll: () => Promise<void>;
	expect: (id: string) => void;
	expectNext: (prev?: string, none?: () => void) => void;
}

// Starts an action on the router (a job the watch follows), one at a
// time, and stops the one running.
export class PackageActions extends PageActions<ActionsState> {
	#watch: JobFollow;
	// the id of the last job this started (act, fetch)
	lastJob?: { id: string; started: number };

	constructor(ubus: Ubus, watch: JobFollow, on?: PageOn) {
		super(ubus, { stopping: false, options: { simulate: false, overwrite: false, dependents: false } }, on);
		this.#watch = watch;
	}

	setOption = (k: keyof PageOptions, on: boolean): void => this.set({ options: { ...this.state.options, [k]: on } });

	// the page's options as action takes them (more: the action's own, e.g. untrusted)
	options = (action: PackageAction, more: ActionOptions = {}): ActionOptions => actionOptions(action, { ...this.state.options, ...more });

	// a refusal said where it was asked for (nothing sent)
	say(key: string, text: string): void {
		this.set({ error: { key, text } });
	}

	clear(): void {
		if (this.state.error) this.set({ error: undefined });
	}

	// true once the router started it, with the page's options (and more);
	// key: what its failure is said under (packageActionKey's, by default)
	async act(action: PackageAction, name?: string | string[], more: ActionOptions = {}, key = packageActionKey(action, name)): Promise<boolean> {
		if (this.state.starting) return false;
		const opts = this.options(action, more);
		this.set({ starting: key, error: undefined });
		let started = false;
		const prev = this.#watch.state.job?.id;
		await this.guard(async () => {
			let r;
			try {
				r = await startAction(this.ubus, action, name, opts);
			} catch (e) {
				if (!(e instanceof UbusError && (e.unreachable || e.hasStatus(UbusStatus.TIMEOUT)))) throw e;
				// no proper answer (uhttpd or rpcd restarting, as an upgrade of
				// them does), or rpcd's TIMEOUT (uncertain: the job may still
				// start, api/README.md, Errors): follow the next job
				this.set({ error: { key, text: `${START_UNANSWERED()} (${packageError(e)}).` } });
				this.#watch.expectNext(prev, () => {
					if (!this.stopped && this.state.error?.key === key) this.set({ error: { key, text: START_NONE() } });
				});
				return void await this.#watch.poll();
			}
			if (!r.started) this.set({ error: { key, text: anotherRuns(r.job) } });
			else {
				this.lastJob = { id: r.job.id, started: r.job.started };
				this.#watch.expect(r.job.id);
			}
			started = r.started;
			await this.#watch.poll();
		}, e => ({ error: { key, text: packageError(e) } }));
		this.set({ starting: undefined });
		return started;
	}

	// Starts a download of url (http: an http URL, confirmed): the job's
	// and the upload's ids once the router started it, else undefined
	// (why: said under FETCH_KEY).
	async fetch(url: string, http: boolean): Promise<{ job: string; started: number; upload: string } | undefined> {
		if (this.state.starting) return undefined;
		const key = FETCH_KEY;
		this.set({ starting: key, error: undefined });
		let out: { job: string; started: number; upload: string } | undefined;
		await this.guard(async () => {
			const r = await fetchPackage(this.ubus, url, { http });
			if (!r.started) this.set({ error: { key, text: anotherRuns(r.job) } });
			else {
				this.lastJob = { id: r.job.id, started: r.job.started };
				this.#watch.expect(r.job.id);
				if (r.upload) out = { job: r.job.id, started: r.job.started, upload: r.upload };
			}
			await this.#watch.poll();
		}, e => ({ error: { key, text: packageError(e) } }));
		this.set({ starting: undefined });
		return out;
	}

	// Ends the job with this id (apk and what it started), if it's the one
	// running as last seen: the plugin stops whichever runs, which may be
	// another client's by the time a question about this one is answered.
	async stopJob(id: string): Promise<void> {
		if (this.state.stopping) return;
		const job = this.#watch.state.job;
		if (job?.id !== id || !job.running) return this.set({ stopError: t('sewr.core.views.packages.it_had_ended_already_nothing', 'It had ended already: nothing was stopped.') });
		this.set({ stopping: true, stopError: undefined });
		await this.guard(async () => void await stopJob(this.ubus), e => ({ stopError: t('sewr.core.common.couldnt_stop', 'Couldn\'t stop it: {error}', { error: packageError(e) }) }));
		this.set({ stopping: false });
		if (!this.stopped) await this.#watch.poll();
	}
}

// A search of the package lists, one at a time (a later one wins).
export class PackageSearch extends PageActions<{ searching: boolean; result?: SearchResult & { term: string }; error?: string }> {
	#gen = 0;

	constructor(ubus: Ubus, on?: PageOn) {
		super(ubus, { searching: false }, on);
	}

	// a search under way says nothing once it ends
	stop(): void {
		super.stop();
		this.#gen++;
	}

	// false if the term is wrong (searchTermError says)
	async search(term: string): Promise<boolean> {
		const tv = term.trim();
		if (searchTermError(tv)) return false;
		const gen = ++this.#gen;
		this.set({ searching: true, error: undefined });
		await this.guard(async () => {
			const result = await searchPackages(this.ubus, tv);
			if (gen === this.#gen) this.set({ searching: false, result: { ...result, term: tv } });
		}, e => (gen === this.#gen ? { searching: false, error: packageError(e) } : {}), { searching: false });
		return true;
	}
}

// --- a package's details: dependencies, what needs it, files

export const DETAILS_WORDS = {
	get show() { return t('sewr.core.views.packages.details_words.show', 'Details'); }, get hide() { return t('sewr.core.views.packages.details_words.hide', 'Hide details'); }, get loading() { return t('sewr.core.views.packages.details_words.loading', 'Loading details…'); }, get files() { return t('sewr.core.views.packages.details_words.files', 'Files'); }, get depends() { return t('sewr.core.views.packages.depends_on', 'Depends on'); }, get provides() { return t('sewr.core.views.packages.details_words.provides', 'Provides'); },
	get installIf() { return t('sewr.core.views.packages.details_words.install_if', 'Installed along with'); }, get requiredBy() { return t('sewr.core.views.packages.details_words.required_by', 'Needed by'); }, get none() { return t('sewr.core.views.packages.details_words.none', 'nothing'); }, get notFound() { return protect('state', t('sewr.core.views.packages.details_words.not_found', 'Neither installed nor in the package lists (any more).')); },
};
export const detailsErrorText = (error: string) => t('sewr.core.views.packages.can_t_load_the_details', 'Can\'t load the details: {error}', { error });

// a package's details as lines: label and text (the files apart, as a list)
export function detailLines(p: PackageInfo): { label: string; text: string; mono?: boolean }[] {
	const deps = (l: string[]) => (l.length ? l.map(d => {
		const x = dependencyParts(d);
		return x.conflict ? t('sewr.core.views.packages.dependency_conflict', 'not {dependency}', { dependency: `${x.name}${x.constraint}` }) : `${x.name}${x.constraint}`;
	}).join(', ') : DETAILS_WORDS.none);
	return [
		{ label: t('sewr.core.views.packages.version', 'Version'), text: p.installed ? t('sewr.core.views.packages.version_installed', '{version} (installed)', { version: p.version }) : t('sewr.core.views.packages.version_listed', '{version} (in the lists, not installed)', { version: p.version }) },
		...(p.size !== undefined ? [{ label: t('sewr.core.views.packages.size', 'Size'), text: t('sewr.core.views.packages.installed_size', '{download, select, none {{size} installed} other {{size} installed, {download} to download}}', { size: sizeText(p.size), download: p.fileSize !== undefined ? sizeText(p.fileSize) : 'none' }) }] : []),
		...(p.license ? [{ label: t('sewr.core.views.packages.licence', 'Licence'), text: p.license }] : []),
		...(p.maintainer ? [{ label: t('sewr.core.views.packages.maintainer', 'Maintainer'), text: p.maintainer }] : []),
		...(p.url ? [{ label: t('sewr.core.views.packages.project', 'Project'), text: p.url, mono: true }] : []),
		...(p.origin ? [{ label: t('sewr.core.views.packages.package_source', 'Source'), text: p.origin, mono: true }] : []),
		{ label: DETAILS_WORDS.depends, text: deps(p.depends), mono: p.depends.length > 0 },
		...(p.provides.length ? [{ label: DETAILS_WORDS.provides, text: p.provides.join(', '), mono: true }] : []),
		...(p.installIf.length ? [{ label: DETAILS_WORDS.installIf, text: p.installIf.join(', '), mono: true }] : []),
		...(p.installed ? [{ label: DETAILS_WORDS.requiredBy, text: p.requiredBy.length ? p.requiredBy.join(', ') : DETAILS_WORDS.none, mono: p.requiredBy.length > 0 }] : []),
	];
}

// what's said of the files after the list (undefined: nothing to say)
export function filesNote(p: PackageInfo): string | undefined {
	if (!p.installed) return protect('state', t('sewr.core.views.packages.its_files_are_known_once', 'Its files are known once it\'s installed.'));
	if (p.filesTooMany) return t('sewr.core.views.packages.too_many_files_to_list', 'Too many files to list here (apk info -L over SSH lists them).');
	if (p.filesCount !== undefined) return t('sewr.core.views.packages.the_first_of_files', 'The first {shown} of {count} files.', { shown: p.files?.length ?? 0, count: p.filesCount });
	if (!p.files?.length) return protect('state', t('sewr.core.views.packages.no_files', 'No files.'));
	return undefined;
}

// One package's details at a time: shown for a name (again: hidden), loaded
// then. A later one wins.
export class PackageDetails extends PageActions<{ name?: string; loading: boolean; info?: PackageInfo | null; error?: string }> {
	#gen = 0;

	constructor(ubus: Ubus, on?: PageOn) {
		super(ubus, { loading: false }, on);
	}

	toggle = async (name: string): Promise<void> => {
		const gen = ++this.#gen;
		if (this.state.name === name) return this.set({ name: undefined, info: undefined, error: undefined, loading: false });
		this.set({ name, info: undefined, error: undefined, loading: true });
		await this.guard(async () => {
			const info = await loadPackageInfo(this.ubus, name);
			if (gen === this.#gen) this.set({ info: info ?? null, loading: false });
		}, e => (gen === this.#gen ? { error: packageError(e), loading: false } : {}), { loading: false });
	};

	hide = (): void => {
		this.#gen++;
		this.set({ name: undefined, info: undefined, error: undefined, loading: false });
	};
}

// --- the feeds

export const FEEDS_TITLE = () => t('sewr.core.page-tabs.feeds', 'Feeds');
export const FEEDS_INTRO = () => sentences(aside('explain', t('sewr.core.views.packages.explain.feeds_intro', 'Where apk gets packages: one repository per line (its packages.adb URL, maybe after @tag), # for a comment. customfeeds.list is for your own; distfeeds.list is OpenWrt\'s, written by the firmware.')), protect('warning', t('sewr.core.views.packages.distfeeds_not_kept', 'A sysupgrade usually doesn\'t keep changes to distfeeds.list.')), aside('advice', t('sewr.core.views.packages.advice.update_after_change', 'Update the lists after a change.')));
export const FEED_WORDS = { get save() { return t('sewr.core.common.save', 'Save'); }, get saving() { return t('sewr.core.common.saving', 'Saving…'); }, get undo() { return t('sewr.core.common.undo_changes', 'Undo changes'); }, get saved() { return protect('state', t('sewr.core.views.packages.feed_words.saved', 'Saved. Update the lists to use it.')); }, get unchanged() { return protect('state', t('sewr.core.common.no_change', 'No change.')); } };
export const feedsLoadErrorText = (error: string) => t('sewr.core.views.packages.can_t_read_the_feeds', 'Can\'t read the feeds: {error}', { error });
export const feedTooLongText = () => protect('error', t('sewr.core.common.file_too_long_kib', 'Too long: at most {kib} KiB', { kib: FEED_MAX / 1024 }));
// a file's name, short
export const feedLabel = (f: FeedFile) => f.path.replace(/^.*\//, '');

interface FeedsState {
	files?: FeedFile[];
	texts: Record<string, string>;  // as edited, by id
	loadError?: string;
	busy?: string;                  // the id being saved
	results: Record<string, { ok: boolean; text: string }>;
}

// what's wrong with a file as edited, and whether it's changed (a
// trailing newline more or less isn't a change)
export function feedView(f: FeedFile, text: string) {
	return {
		errors: feedErrors(text, f.text),
		tooLong: new TextEncoder().encode(text).length + (text && !text.endsWith('\n') ? 1 : 0) > FEED_MAX,
		dirty: text !== f.text && text !== `${f.text}\n` && `${text}\n` !== f.text,
	};
}

// The feeds files: loaded, edited and saved each on its own (only if
// it's still as loaded).
export class FeedsEditor extends PageActions<FeedsState> {
	constructor(ubus: Ubus, on?: PageOn) {
		super(ubus, { texts: {}, results: {} }, on);
	}

	load = async (): Promise<void> => {
		await this.guard(async () => {
			const files = await loadFeeds(this.ubus);
			this.set({ files, texts: Object.fromEntries(files.map(f => [f.id, f.text])), loadError: undefined, results: {} });
		}, e => ({ loadError: packageError(e) }));
	};

	text = (id: string): string => this.state.texts[id] ?? this.state.files?.find(f => f.id === id)?.text ?? '';
	edit = (id: string, text: string): void => {
		const { [id]: _said, ...results } = this.state.results;
		this.set({ texts: { ...this.state.texts, [id]: text }, results });
	};
	undo = (id: string): void => this.edit(id, this.state.files?.find(f => f.id === id)?.text ?? '');

	save = async (id: string): Promise<void> => {
		const f = this.state.files?.find(x => x.id === id);
		const text = this.text(id);
		if (!f || this.state.busy || f.unreadable) return;
		const v = feedView(f, text);
		if (v.errors.length || v.tooLong) return;
		if (!v.dirty) return this.set({ results: { ...this.state.results, [id]: { ok: true, text: FEED_WORDS.unchanged } } });
		this.set({ busy: id });
		await this.guard(async () => {
			const version = await saveFeed(this.ubus, id, text, f.version);
			const saved = text && !text.endsWith('\n') ? `${text}\n` : text;
			this.set({
				files: this.state.files?.map(x => (x.id === id ? { ...x, text: saved, version, exists: true } : x)),
				texts: { ...this.state.texts, [id]: saved }, busy: undefined, results: { ...this.state.results, [id]: { ok: true, text: FEED_WORDS.saved } },
			});
		}, e => ({ busy: undefined, results: { ...this.state.results, [id]: { ok: false, text: t('sewr.core.common.couldnt_save', 'Couldn\'t save: {error}', { error: packageError(e) }) } } }), { busy: undefined });
	};
}

// --- an uploaded package

export const UPLOAD_TITLE = () => t('sewr.core.views.packages.package_file_title', 'Install a package file');
export const UPLOAD_INTRO = () => aside('explain', t('sewr.core.views.packages.explain.package_file_intro', 'An .apk file from your computer, or one the router downloads from a URL: the router checks its signature first. One signed by no key the router has (/etc/apk/keys) installs only with "allow untrusted", which is a grant of its own.'));
export const URL_WORDS = {
	get url() { return t('sewr.core.views.packages.url_words.url', 'Or its URL'); },
	get placeholder() { return aside('example', t('sewr.core.views.packages.url_words.example.placeholder', 'https://example.org/name_1.0-r1.apk')); },
	get download() { return t('sewr.core.views.packages.url_words.download', 'Download and check'); },
	get downloading() { return t('sewr.core.views.packages.url_words.downloading', 'Downloading…'); },
};
export const FETCHING_NOTE = () => aside('explain', t('sewr.core.views.packages.explain.fetching_note', 'The router downloads it as the action above shows, then checks it.'));
// a URL's error once it's shown (touched: left, or sent); http is asked
// about when it's sent (downloadQuestion), not said as an error
export const packageUrlShown = (url: string, touched: boolean) => (touched && url.trim() !== '' ? packageUrlError(url, { http: true }) : undefined);
// what's asked before downloading url: an http URL only (the question's
// url: what download takes as its confirmation)
export function downloadQuestion(url: string): { label: string; ask: string; detail: string; strong: boolean; url: string } | undefined {
	const u = url.trim();
	if (!/^http:\/\//.test(u)) return undefined;
	const label = protect('confirm', t('sewr.core.views.packages.download_over_http', 'Download over http'));
	return { label, ask: t('sewr.core.common.action_now', '{label} now?', { label }), detail: httpNote(), strong: false, url: u };
}
// a LuCI package installed from a file: its translations, offered as a second install
export const afterTranslationsText = (name: string, install: string[]) => t('sewr.core.views.packages.after_translations', '{count, plural, one {LuCI has a translation of {name} for the languages here: {names}.} other {LuCI has translations of {name} for the languages here: {names}.}}', { count: install.length, name, names: listNames(install, 6) });
export const AFTER_WORDS = {
	install: (n: number, simulate = false) => t('sewr.core.views.packages.after_words.install_or_simulate', '{simulate, select, yes {{count, plural, one {Simulate installing the translation} other {Simulate installing the translations}}} other {{count, plural, one {Install the translation} other {Install the translations}}}}', { count: n, simulate: simulate ? 'yes' : 'no' }),
	get skip() { return t('sewr.core.views.packages.after_words.skip', 'Not now'); },
	get loading() { return t('sewr.core.views.packages.after_words.loading', 'Looking for its translations…'); },
};
// the package to install by name instead of the upload, installed already
export const installedAlreadyText = (name: string, version: string) => t('sewr.core.views.packages.installed_already', '{name} {version} is installed already.', { name, version });
export const translationsErrorText = (error: string) => t('sewr.core.views.packages.can_t_list_its_translations', 'Can\'t list its translations: {error}', { error });
// the second install's key (PackageActions' starting and error)
export const TRANSLATIONS_KEY = 'translations:';
export const UPLOAD_WORDS = {
	get file() { return t('sewr.core.views.packages.upload_words.file', 'Package file (.apk)'); }, get upload() { return t('sewr.core.common.upload_and_check', 'Upload and check'); }, get reading() { return t('sewr.core.common.reading', 'Reading…'); }, get checking() { return t('sewr.core.common.checking', 'Checking…'); }, get cancel() { return t('sewr.core.common.cancel_upload', 'Cancel upload'); },
	get remove() { return t('sewr.core.views.packages.upload_words.remove', 'Remove the upload'); }, get checkEarlier() { return t('sewr.core.views.packages.check_package', 'Check it'); }, get untrusted() { return t('sewr.core.views.packages.upload_words.untrusted', 'Allow untrusted (apk --allow-untrusted)'); }, get install() { return t('sewr.core.views.packages.upload_words.install', 'Install…'); }, get simulate() { return t('sewr.core.views.packages.upload_words.simulate', 'Simulate install'); },
};
export const earlierPackageText = (u: UploadState) => earlierText('package', u);
export const NO_UNTRUSTED_GRANT = () => t('sewr.core.views.packages.no_untrusted_grant', 'No key this router has signed it, and this login may not install such packages (sewr-packages-untrusted).');

// the router's verdict in words: { text, tone }
export function uploadVerdictText(c: UploadCheck, fileName: string): { text: string; tone: 'ok' | 'warn' | 'bad' } {
	const p = c.package;
	const what = p?.name ? `${p.name} ${p.version ?? ''}`.trim() : fileName || t('sewr.core.views.packages.the_upload', 'The upload');
	if (!c.valid) return { text: (c.messages ? t('sewr.core.views.packages.apk_doesnt_read_it_messages', '{what}: apk doesn\'t read it as a package ({messages}).', { what, messages: c.messages }) : t('sewr.core.views.packages.apk_doesn_t_read_it', '{what}: apk doesn\'t read it as a package.', { what })), tone: 'bad' };
	if (!c.trusted) return { text: t('sewr.core.views.packages.no_key_this_router_has', '{what}: no key this router has signed it (UNTRUSTED signature).', { what }), tone: 'warn' };
	return { text: t('sewr.core.views.packages.signed_by_a_key_this', '{what}: signed by a key this router has.', { what }), tone: 'ok' };
}

// the verdict's other lines
export function uploadFacts(c: UploadCheck, localHash?: string): { label: string; text: string; mono?: boolean; bad?: boolean }[] {
	const p = c.package;
	return [
		{ label: t('sewr.core.views.packages.size', 'Size'), text: p?.size !== undefined ? t('sewr.core.views.packages.upload_size_installed', '{size}, {installed} installed', { size: sizeText(c.size), installed: sizeText(p.size) }) : sizeText(c.size) },
		...(p?.arch ? [{ label: t('sewr.core.views.packages.architecture', 'Architecture'), text: p.arch, mono: true }] : []),
		...(p?.license ? [{ label: t('sewr.core.views.packages.licence', 'Licence'), text: p.license }] : []),
		...(p?.description ? [{ label: t('sewr.core.views.packages.description', 'Description'), text: p.description }] : []),
		...(p ? [{ label: t('sewr.core.views.packages.depends_on', 'Depends on'), text: p.depends.length ? p.depends.join(', ') : DETAILS_WORDS.none, mono: p.depends.length > 0 }] : []),
		...(c.url ? [{ label: t('sewr.core.views.packages.downloaded_from', 'Downloaded from'), text: c.url, mono: true }] : []),
		...(c.sha256 ? [{ label: 'SHA-256', text: c.sha256, mono: true }] : []),
		...(c.sha256 && localHash && localHash !== c.sha256 ? [{ label: t('sewr.core.common.upload', 'Upload'), text: t('sewr.core.common.upload_damaged', 'Differs from the file you chose: the upload was damaged. Upload it again.'), bad: true }] : []),
	];
}

export type PackageUploadPhase = 'idle' | 'reading' | 'uploading' | 'checking';

export interface PackageUploadState {
	phase: PackageUploadPhase;
	progress: number;
	total: number;
	uploaded?: { id: string; name: string; size: number; localHash?: string; url?: string };
	checked?: UploadCheck;
	untrusted: boolean; // allowed (asked for)
	error?: string;
	fetching?: { job: string; started: number; upload: string; url: string }; // a download under way: its job (and when it started), the upload it becomes
	// a LuCI package installed from the file: its translations (job: the
	// install, until it ended; install: those to offer; error: not listed)
	after?: { name: string; job?: { id: string; started: number }; install?: string[]; error?: string };
}

// a job started at or after another (unix seconds; 0 or none: not known, so not later)
const later = (started: number | undefined, than: number | undefined) => !!started && !!than && started >= than;

// An uploaded package: uploaded (from memory or a chunk at a time), or
// downloaded by the router from a URL (a job the watch follows; once it
// ended whole, it's this session's upload), checked by the router,
// installed through PackageActions (the page's options, untrusted when
// allowed), removed. A real install leaves no upload behind (the router
// removes it once apk is done); a LuCI package's install that went well
// offers its translations, a second install.
export class PackageUpload extends PageActions<PackageUploadState, PageOn & { changed: () => void }> {
	#abort?: AbortController;
	#watch?: Readable<{ job?: PackageJob }>;
	#unwatch?: () => void;

	constructor(ubus: Ubus, on?: PageOn & { changed: () => void }, watch?: Readable<{ job?: PackageJob }>) {
		super(ubus, { phase: 'idle', progress: 0, total: 0, untrusted: false }, on ?? { expired: () => {}, changed: () => {} });
		this.#watch = watch;
	}

	override start(): void {
		super.start();
		if (this.#watch && !this.#unwatch) this.#unwatch = this.#watch.subscribe(s => this.#seen(s.job));
	}

	override stop(): void {
		this.#abort?.abort();
		this.#unwatch?.();
		this.#unwatch = undefined;
		super.stop();
	}

	// the watch's job: a download or an install of this one's that ended
	#seen(job: PackageJob | undefined): void {
		if (!job) return;
		const f = this.state.fetching;
		// another job since the download (its end unseen: the router made it
		// the upload, or not): no longer followed, the upload info asked again
		if (f && job.id !== f.job && later(job.started, f.started)) {
			this.set({ fetching: undefined, after: undefined });
			return this.#changed();
		}
		const a0 = this.state.after;
		if (a0?.job && job.id !== a0.job.id && later(job.started, a0.job.started)) this.set({ after: undefined });
		if (job.running) return;
		if (f && job.id === f.job) {
			this.set({ fetching: undefined });
			if (jobOk(job)) {
				this.set({ uploaded: { id: f.upload, name: urlFileName(f.url), size: job.size ?? 0, url: f.url } });
				void this.check();
			}
			this.#changed();
		}
		const a = this.state.after;
		if (a?.job && job.id === a.job.id) {
			if (!jobOk(job)) return this.set({ after: undefined });
			this.set({ after: { name: a.name } });
			void this.#offer(a.name);
		}
	}

	async #offer(name: string): Promise<void> {
		try {
			const o = await loadTranslationOffer(this.ubus, name);
			if (this.state.after?.name === name) this.set({ after: o.install.length ? { name, install: o.install } : undefined });
		} catch (e) {
			if (isSessionGone(e)) return this.expired();
			if (this.state.after?.name === name) this.set({ after: { name, error: translationsErrorText(packageError(e)) } });
		}
	}

	#reset() {
		this.set({ uploaded: undefined, checked: undefined, untrusted: false, error: undefined });
	}

	#failed(e: unknown, said: (why: string) => string) {
		if (isSessionGone(e)) return this.expired();
		this.set({ error: e instanceof UploadCancelled ? UPLOAD_CANCELLED() : said(packageError(e)) });
	}

	#changed() {
		if (!this.stopped) this.on.changed();
	}

	async #drop(id = this.state.uploaded?.id): Promise<void> {
		if (id) await discardUpload(this.ubus, id).catch(() => undefined);
	}

	// another file chosen: the one uploaded before goes
	choose = (): void => {
		if (this.state.phase !== 'idle') return;
		const id = this.state.uploaded?.id;
		this.#reset();
		this.set({ after: undefined });
		if (id) void this.#drop(id).then(() => this.#changed());
	};

	upload = async (file: ImageFile | undefined, info: PackageUploadInfo): Promise<void> => {
		if (this.stopped || this.state.phase !== 'idle') return;
		if (!file) return this.set({ error: t('sewr.core.views.packages.choose_a_package_file_first', 'Choose a package file first') });
		this.set({ phase: 'reading', progress: 0 });
		const ctl = new AbortController();
		this.#abort = ctl;
		let id = '';
		let close: (() => Promise<void>) | undefined;
		try {
			await this.#drop();
			this.#reset();
			const bad = packageFileError(file.size, file.name, info);
			if (bad) return this.set({ phase: 'idle', error: bad });
			const opened = await file.open();
			close = opened.close;
			if (ctl.signal.aborted) throw new UploadCancelled();
			this.set({ phase: 'uploading', progress: 0, total: file.size });
			await uploadPackage(this.ubus, opened.data, { progress: progress => this.set({ progress }), signal: ctl.signal, onId: i => (id = i), ...(info ? { limits: info } : {}) });
			if (ctl.signal.aborted) throw new UploadCancelled();
			const u = { id, name: file.name, size: file.size, localHash: await opened.hash() };
			if (ctl.signal.aborted) throw new UploadCancelled();
			this.set({ uploaded: u });
			id = '';
			await this.check();
		} catch (e) {
			if (id) await this.#drop(id);
			this.#failed(e, why => t('sewr.core.views.packages.couldn_t_upload_the_package', 'Couldn\'t upload the package: {why}', { why }));
			this.set({ phase: 'idle' });
		} finally {
			await close?.().catch(() => undefined);
			if (this.#abort === ctl) this.#abort = undefined;
			this.#changed();
		}
	};

	cancel = (): void => this.#abort?.abort();

	// Has the router download url (a job of its own, followed by the watch;
	// checked once it ended whole). An http URL is asked first: confirmed
	// is the URL the question asked about (downloadQuestion's url), and
	// must be url still. False if it didn't start (a wrong URL: the field
	// says; else PackageActions' error under FETCH_KEY).
	download = async (actions: PackageActions, url: string, confirmed?: string): Promise<boolean> => {
		const u = url.trim();
		if (this.stopped || this.state.phase !== 'idle' || this.state.fetching) return false;
		if (packageUrlError(u, { http: true })) return false;
		const q = downloadQuestion(u);
		if (q && confirmed !== q.url) return false;
		const r = await actions.fetch(u, !!q);
		if (!r) return false;
		// the router's download replaces the upload there was
		this.#reset();
		this.set({ after: undefined, fetching: { ...r, url: u } });
		this.#seen(this.#watch?.getState().job);
		this.#changed();
		return true;
	};

	check = async (): Promise<void> => {
		const u = this.state.uploaded;
		if (!u) return;
		this.set({ phase: 'checking', error: undefined, checked: undefined });
		try {
			this.set({ checked: await checkPackageUpload(this.ubus, u.id), untrusted: false });
		} catch (e) {
			this.#failed(e, why => t('sewr.core.views.packages.couldn_t_check_the_package', 'Couldn\'t check the package: {why}', { why }));
		} finally {
			this.set({ phase: 'idle' });
		}
	};

	// this session's upload from an earlier visit (info.upload), checked
	checkEarlier = (earlier: NonNullable<PackageUploadInfo['upload']>): Promise<void> => {
		if (this.state.phase !== 'idle' || earlier.received !== earlier.size) return Promise.resolve();
		this.set({ uploaded: { id: earlier.id, name: '', size: earlier.size } });
		return this.check();
	};

	discard = async (earlier?: PackageUploadInfo['upload']): Promise<void> => {
		await this.#drop(this.state.uploaded?.id ?? earlier?.id);
		this.#reset();
		this.#changed();
	};

	allowUntrusted = (on: boolean): void => this.set({ untrusted: on });

	// what installing it waits for (undefined: nothing); mayUntrusted: the
	// login's grant
	blocked = (mayUntrusted: boolean): string | undefined => {
		const { uploaded, checked, untrusted, phase } = this.state;
		if (!uploaded || !checked || phase !== 'idle') return protect('state', t('sewr.core.views.packages.upload_and_check_a_package', 'Upload and check a package first'));
		if (!checked.valid) return protect('state', t('sewr.core.views.packages.apk_doesnt_read_it', 'apk doesn\'t read it as a package'));
		if (checked.sha256 && uploaded.localHash && uploaded.localHash !== checked.sha256) return protect('state', t('sewr.core.views.packages.the_upload_was_damaged_upload', 'The upload was damaged: upload it again'));
		if (!checked.trusted && !mayUntrusted) return NO_UNTRUSTED_GRANT();
		if (!checked.trusted && !untrusted) return protect('state', t('sewr.core.views.packages.allow_untrusted_to_install_it', 'Allow untrusted to install it'));
		return undefined;
	};

	// the options it installs with: untrusted only when it needs it and it's allowed
	installOptions = (): ActionOptions => (this.state.checked && !this.state.checked.trusted && this.state.untrusted ? { untrusted: true } : {});

	// Installs it through actions (the page's options apply: simulate,
	// overwrite); a real install that started leaves nothing to install
	// again (the router removes the upload once apk is done).
	install = async (actions: PackageActions, mayUntrusted: boolean): Promise<boolean> => {
		const u = this.state.uploaded;
		if (!u || this.blocked(mayUntrusted)) return false;
		const opts = actions.options('install_file', this.installOptions());
		const name = this.state.checked?.package?.name;
		const started = await actions.act('install_file', u.id, this.installOptions());
		if (started && !opts.simulate) {
			this.#reset();
			this.set({ after: name && offersTranslations(name) ? { name, job: actions.lastJob } : undefined });
			this.#seen(this.#watch?.getState().job);
			this.#changed();
		}
		return started;
	};

	// the translations offered after an install, installed (the page's
	// options apply), or not
	installTranslations = async (actions: PackageActions): Promise<boolean> => {
		const a = this.state.after;
		if (!a?.install?.length) return false;
		const started = await actions.act('install', a.install, {}, TRANSLATIONS_KEY);
		if (started && this.state.after === a) this.set({ after: undefined });
		return started;
	};

	skipTranslations = (): void => this.set({ after: undefined });
}

export const packageUploadButtonText = (s: PackageUploadState) => (s.phase === 'reading' ? UPLOAD_WORDS.reading
	: s.phase === 'uploading' ? uploadingText(s.progress, s.total) : s.phase === 'checking' ? UPLOAD_WORDS.checking : UPLOAD_WORDS.upload);
