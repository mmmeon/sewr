// Packages: what's installed (with a filter), available upgrades,
// searching the package lists, and installing, removing and upgrading
// packages (several upgrades at once, picked in the list), plus updating the lists (the sewr-packages plugin
// around apk). An action runs on the router as a job, one at a time: the
// session's (the shell's watch, its notice beside); the page says it on a
// line (its title, how it ended), Output opening apk's output in a dialog.
// Removing asks first, strongly for what this page or the router needs.
// What it says, the actions and the search are core's
// (views/packages.ts), as in the terminal.

import {
	filterPackages, type FoundPackage, FIRST_SHOWN, FILTER_PLACEHOLDER, type Installed, INSTALL_NOTE, INSTALL_TITLE,
	INSTALLED_TITLE, type InstalledPackage, loadAfterJob, loadInstalled, NO_INSTALLED_MATCH,
	neededByText, onlyAskedLabel, type PackageAction, packageActionKey, packageActionQuestion, PackageActions, packageButtonLabel, packageActionLabel,
	packageDetail, packageError, PACKAGE_WORDS, packagesAccess, packagesLoadErrorText, pageTitle, refreshErrorText, showAllText,
	packagesSummary, PackageSearch, SEARCH_LABEL, SEARCH_PLACEHOLDER, SEARCH_SHOWN, searchErrorText, searchResultText, searchTermShown,
	type Client, UPDATE_LISTS_FIRST, updateListsLabel, upgradePick, upgradesErrorText, UPGRADES_NOTE, UPGRADES_TITLE, UPGRADE_WORDS,
	NO_UPGRADES, PACKAGES_TABS, packagesTabLabel, dependentsOf, DETAILS_WORDS, PackageDetails, upgradesTogether, upgradeAllAsked, upgradeAllWanted,
	installQuestion, offersTranslations, PackageInstall, TRANSLATIONS_WORDS, listNames, installedAlreadyText,
	FeedsEditor, loadPackageUploadInfo,
} from '@sewr/core';
import { DetailsBlock, FeedsCard, OptionsCard, UploadCard } from './packages-extras.tsx';
import { useEffect, useId, useRef, useState } from 'preact/hooks';
import JobDialog from '../job-dialog.tsx';
import { JobCard, useJob } from '../package-job.tsx';
import { ConfirmBox, useConfirm } from '../confirm.tsx';
import { hashParts, type ScreenProps } from '../pages.ts';
import { PagePending } from '../parts.tsx';
import { useController, useLoad, useStore } from '../hooks.ts';
import { useAccess } from '../screen-hooks.ts';
import { useTabs } from '../tabs.tsx';
import { t } from '@sewr/core';

const CHECKS = Object.values(packagesAccess);
// rows of the installed list shown before "show all"
const SHOWN = 60;
const UPGRADES_SHOWN = 8;

// opened by the upgrades notice's Upgrade all (#/packages?upgrade=all), as the hash says now
function useUpgradeAllWanted(): [boolean, () => void] {
	const read = () => upgradeAllWanted(Object.fromEntries(hashParts().query));
	const [wanted, setWanted] = useState(read);
	useEffect(() => {
		const follow = () => setWanted(read());
		addEventListener('hashchange', follow);
		return () => removeEventListener('hashchange', follow);
	}, []);
	// asked once: the query goes from the address (a reload doesn't ask again)
	const done = () => {
		setWanted(false);
		if (read()) history.replaceState(history.state, '', '#/packages');
	};
	return [wanted, done];
}

export default function PackagesScreen({ ubus, onExpired, client, job: given }: ScreenProps) {
	const access = useAccess(ubus, CHECKS, onExpired);
	const afterJob = useRef(false);
	const installed = useLoad(() => {
		const job = afterJob.current;
		afterJob.current = false;
		return (job ? loadAfterJob : loadInstalled)(ubus);
	}, packageError, onExpired, true, [ubus]);
	const canAct = access.may(packagesAccess.start);
	// the upload's limits and the feeds, asked with the lists (not once they've shown)
	const uploadInfo = useLoad(() => loadPackageUploadInfo(ubus), packageError, onExpired, canAct && access.may(packagesAccess.upload), [ubus]);
	const feeds = useController(() => new FeedsEditor(ubus), [ubus], { expired: onExpired });
	const wantFeeds = access.may(packagesAccess.feeds);
	useEffect(() => void (wantFeeds && feeds.load()), [feeds, wantFeeds]);

	const jobs = useJob(ubus, onExpired, given?.watch, () => {
		afterJob.current = true;
		void installed.reload();
	});
	// the output: the shell's dialog, or the page's own (no shell's job)
	const [ownOutput, setOwnOutput] = useState(false);
	const output = given?.output ?? (() => setOwnOutput(true));
	const actions = useController(() => new PackageActions(ubus, jobs.watch), [jobs.watch], { expired: onExpired });
	const { starting, error: actError, options } = useStore(actions);
	const { job } = jobs;
	const confirm = useConfirm<string>();
	const running = !!job?.running;
	// the list a row's action was started from: its error is said there
	const [actedIn, setActedIn] = useState<string>();
	const details = useController(() => new PackageDetails(ubus), [ubus], { expired: onExpired });
	const { name: detailsFor } = useStore(details);
	const [detailsIn, setDetailsIn] = useState<string>();
	const showDetails = (list: string, name: string) => {
		setDetailsIn(list);
		// the same package's details, now under another list's row: moved, not hidden
		if (detailsFor !== name || detailsIn === list) void details.toggle(name);
	};
	// what an action is asked with: the page's options, and what goes along with a removal
	const about = (action: PackageAction, name: string) => ({
		opts: actions.options(action), dependents: action === 'remove' && installed.data ? dependentsOf(installed.data.packages, name) : undefined,
		pkg: action === 'upgrade' ? installed.data?.packages.find(p => p.name === name) : undefined,
	});

	const act = async (action: PackageAction, name?: string | string[], list?: string) => {
		setActedIn(list);
		await actions.act(action, name);
		document.getElementById('package-job')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
	};
	// a LuCI package's install: asked first, with its translations (core's PackageInstall)
	const installs = useController(() => new PackageInstall(ubus), [ubus], { expired: onExpired });
	const { asking: installAsking } = useStore(installs);
	useEffect(() => {
		if (installAsking && confirm.asking !== rowKey(installAsking.key, 'install', installAsking.name)) installs.cancel();
	}, [confirm.asking]);
	const click = (list: string, action: PackageAction, name: string) => (e: MouseEvent) => {
		if (action === 'install' && offersTranslations(name)) {
			if (confirm.asking === rowKey(list, action, name)) return confirm.cancel();
			installs.open(name, list);
			return confirm.ask(rowKey(list, action, name), e);
		}
		if (packageActionQuestion(action, name, client, about(action, name))) return confirm.ask(rowKey(list, action, name), e);
		confirm.cancel();
		void act(action, name, list);
	};
	const busy = running || !!starting;
	const tabs = PACKAGES_TABS.filter(tv => tv.id !== 'feeds' || access.may(packagesAccess.feeds))
		.map(tv => ({ id: tv.id, label: packagesTabLabel(tv, installed.data?.upgrades.length ?? 0) }));
	const { panel, bar } = useTabs('/packages', tabs, t('sewr.core.pages.title.packages', 'Packages'));

	if (installed.error && !installed.data) return <main class="page"><p class="error" data-state="bad" role="alert">{packagesLoadErrorText(installed.error)} <button class="link" onClick={() => void installed.reload()}>{t('sewr.core.common.retry', 'Retry')}</button></p></main>;
	if (!installed.data || !access.known) return <PagePending title={pageTitle('/packages')} />;
	const data = installed.data;
	const row = {
		client, canAct, busy, starting, confirm, click, act, actError, actedIn, about, dependents: options.dependents,
		install: {
			controller: installs, asking: installAsking, actions,
			// started from list's row: its failure is said there, as act's
			run: async (list: string, names: string[], ab: Parameters<typeof packageActionQuestion>[3]) => {
				setActedIn(list);
				if (await installs.install(actions, client, names, ab)) document.getElementById('package-job')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
			},
		},
		details: access.may(packagesAccess.info) ? { open: (list: string, name: string) => detailsFor === name && detailsIn === list, show: showDetails, controller: details } : undefined,
	};
	const updateKey = packageActionKey('update');

	return (
		<main class="page">
			<section class="card">
				<h2>{pageTitle('/packages')}</h2>
				<p class="muted">{packagesSummary(data)}</p>
				{installed.error && <p class="error" data-state="bad" role="alert">{refreshErrorText(installed.error)}</p>}
				{data.upgradesError && <p class="error" data-state="bad" role="alert">{upgradesErrorText(data.upgradesError)}</p>}
				{canAct && <div class="actions">
					<button type="button" class="secondary" disabled={busy} onClick={() => void act('update')}>
						{updateListsLabel(starting === updateKey || (running && job?.action === 'update'))}
					</button>
				</div>}
				{actError?.key === updateKey && <p class="error" data-state="bad" role="alert">{actError.text}</p>}
			</section>

			{canAct && <OptionsCard actions={actions} busy={busy} />}

			{(job || jobs.error) && <JobCard {...jobs} canStop={access.may(packagesAccess.stop)} actions={actions} output={output} />}
			{ownOutput && <JobDialog watch={jobs.watch} onClose={() => setOwnOutput(false)} />}

			{bar}
			<div {...panel('upgrades')}>
				{data.upgrades.length > 0 && <UpgradesCard upgrades={data.upgrades} row={row} />}
				{data.upgrades.length === 0 && <section class="card"><p class="muted">{NO_UPGRADES()}</p><UpgradeAllNone /></section>}
			</div>
			<div {...panel('install')}>
				<SearchCard {...{ ubus, onExpired, data, ...row }} />
				{canAct && access.may(packagesAccess.upload) && <UploadCard ubus={ubus} onExpired={onExpired} info={uploadInfo} actions={actions} client={client} busy={busy}
					mayUntrusted={access.may(packagesAccess.untrusted)} watch={jobs.watch}
					byName={p => {
						const had = data.packages.find(x => x.name === p.name);
						return had ? <p class="muted">{installedAlreadyText(had.name, had.version)}</p>
							: <ul class="items" aria-label={t('sewr.web.screens.packages.install_by_name', 'Install by name')}><PackageRow p={p} {...row} list="by-name" actions={['install']} /></ul>;
					}} />}
			</div>
			<div {...panel('installed')}><InstalledCard data={data} row={row} /></div>
			{access.may(packagesAccess.feeds) && <div {...panel('feeds')}><FeedsCard e={feeds} canWrite={access.may(packagesAccess.setFeed)} /></div>}
		</main>
	);
}

// --- rows

// a row's confirmation, by its list too: a package can be in several
const rowKey = (list: string, action: PackageAction, name: string) => `${list} ${packageActionKey(action, name)}`;

interface RowProps {
	client: Client;
	canAct: boolean;
	busy: boolean;
	starting?: string;
	confirm: ReturnType<typeof useConfirm<string>>;
	click: (list: string, action: PackageAction, name: string) => (e: MouseEvent) => void;
	act: (action: PackageAction, name?: string | string[], list?: string) => Promise<void>;
	actError?: { key: string; text: string };
	actedIn?: string;
	about: (action: PackageAction, name: string) => Parameters<typeof packageActionQuestion>[3];
	dependents: boolean; // removing takes what needs it along
	details?: { open: (list: string, name: string) => boolean; show: (list: string, name: string) => void; controller: PackageDetails };
	install: { controller: PackageInstall; asking: PackageInstall['state']['asking']; actions: PackageActions; run: (list: string, names: string[], about: Parameters<typeof packageActionQuestion>[3]) => Promise<void> };
}

function PackageRow({ p, list, actions, installedAs, pick, client, canAct, busy, starting, confirm, click, act, actError, actedIn, about, dependents, details, install }: RowProps & {
	p: InstalledPackage | FoundPackage; list: string; actions: PackageAction[]; installedAs?: string;
	pick?: { checked: boolean; set: (on: boolean) => void } | 'gap'; // a checkbox to pick it with; gap: none, its space kept (others in the list have one)
}) {
	const rid = useId();
	const asking = actions.find(a => confirm.asking === rowKey(list, a, p.name));
	// a LuCI package's install asked with its translations
	const ia = asking === 'install' && install.asking?.name === p.name && install.asking.key === list ? install.asking : undefined;
	const iq = ia && installQuestion(ia, client, about('install', p.name));
	const q = asking && !ia && packageActionQuestion(asking, p.name, client, about(asking, p.name));
	const open = !!details?.open(list, p.name);
	const own = 'world' in p ? p : undefined;
	const error = actedIn === list ? actions.map(a => (actError?.key === packageActionKey(a, p.name) ? actError.text : undefined)).find(Boolean) : undefined;
	const d = packageDetail(p, installedAs);
	const needed = neededByText(p);
	return (
		<li>
			<div class="item-head">
				{pick === 'gap' ? <span class="package-pick">
					<input type="checkbox" disabled tabIndex={-1} aria-hidden="true" style={{ visibility: 'hidden' }} />
					<strong class="mono">{p.name}</strong>
				</span> : pick ? <label class="package-pick">
					<input type="checkbox" checked={pick.checked} onChange={e => pick.set((e.target as HTMLInputElement).checked)} />
					<strong class="mono">{p.name}</strong>
				</label> : <strong class="mono">{p.name}</strong>}
				<span class="muted small">
					{d.upgrade ? <>{d.version} → <span class="notice" data-state="warn">{d.upgrade}</span></> : d.version}{d.rest}
				</span>
				{(details || (canAct && actions.length > 0)) && <div class="item-actions">
					{details && <button type="button" class="link" aria-expanded={open} aria-label={t('sewr.web.screens.packages.details_of', '{open, select, yes {{hide} of {name}} other {{show} of {name}}}', { open: open ? 'yes' : 'no', hide: DETAILS_WORDS.hide, show: DETAILS_WORDS.show, name: p.name })}
						onClick={() => details.show(list, p.name)}>{open ? DETAILS_WORDS.hide : DETAILS_WORDS.show}</button>}
					{canAct && actions.map(a => {
						const blocked = a === 'remove' && !!needed && !dependents;
						return (
							<button key={a} type="button" class="link" disabled={busy || blocked} title={blocked ? needed : undefined}
								aria-expanded={packageActionQuestion(a, p.name, client, about(a, p.name)) || (a === 'install' && offersTranslations(p.name)) ? asking === a : undefined} aria-label={`${packageActionLabel[a]} ${p.name}`}
								onClick={click(list, a, p.name)}>
								{packageButtonLabel(a, p.name, client, starting === packageActionKey(a, p.name), about(a, p.name))}
							</button>
						);
					})}
				</div>}
			</div>
			{p.description && <p class="muted small package-description">{p.description}</p>}
			{open && details && <DetailsBlock details={details.controller} />}
			{own && needed && actions.includes('remove') && <p class="muted small">{needed}</p>}
			{asking && q && <ConfirmBox label={q.label} strong={q.strong} hint={confirm.hint}
				cancelRef={confirm.cancelRef} onCancel={confirm.cancel} confirm={q.label} disabled={busy || q.refused}
				onConfirm={e => confirm.accept(e) && void act(asking, p.name, list)}>
				<p><strong>{q.ask}</strong> {q.detail}</p>
			</ConfirmBox>}
			{ia && <ConfirmBox label={iq ? iq.label : TRANSLATIONS_WORDS.loading} strong={iq?.strong} danger={!!iq?.strong} hint={confirm.hint} cancelRef={confirm.cancelRef}
				onCancel={confirm.cancel} confirm={iq ? iq.label : packageActionLabel.install} disabled={busy || !iq || iq.refused}
				onConfirm={e => iq && confirm.accept(e) && void install.run(list, iq.names, about('install', p.name))}>
				{iq ? <p><strong>{iq.ask}</strong> {iq.detail}</p> : <p class="muted" role="status">{TRANSLATIONS_WORDS.loading}</p>}
				{ia.error && <p class="error" data-state="bad" role="alert">{ia.error}</p>}
				{!ia.loading && !!ia.offer?.install.length && <div class="field field-flag">
					<label>
						<input type="checkbox" checked={ia.translations} disabled={busy} aria-describedby={`${rid}-names`} onChange={e => install.controller.setTranslations((e.target as HTMLInputElement).checked)} />
						{TRANSLATIONS_WORDS.flag(ia.offer.install.length)}
					</label>
					<p id={`${rid}-names`} class="muted small mono">{listNames(ia.offer.install, 6)}</p>
				</div>}
				{!ia.loading && ia.offer && !ia.offer.install.length && ia.offer.languages.length > 0 && <p class="muted small">{TRANSLATIONS_WORDS.none}</p>}
			</ConfirmBox>}
			{error && <p class="error" data-state="bad" role="alert">{error}</p>}
		</li>
	);
}

// --- upgrades

// the confirmation's key for an upgrade of those picked (no package is
// named *; a row's own are upgrade:NAME)
const UPGRADE_PICKED = packageActionKey('upgrade', ['', '']);

// The upgrades, each picked with a checkbox (or all at once) to upgrade
// together in one job; one picked is that row's own upgrade. Picked ones
// that are no longer upgrades (upgraded, the lists changed) drop out.
function UpgradesCard({ upgrades, row }: { upgrades: InstalledPackage[]; row: RowProps }) {
	const [all, setAll] = useState(false);
	const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
	const shown = all ? upgrades : upgrades.slice(0, UPGRADES_SHOWN);
	const names = upgrades.filter(upgradesTogether).map(p => p.name);
	const { confirm, client, busy, starting, actError } = row;
	const [fromNotice, setFromNotice] = useState(false);
	const { names: chosen, key, question: own } = upgradePick(upgrades, picked, client, row.about('upgrade', '')?.opts);
	const question = own ?? (fromNotice && chosen.length ? upgradeAllAsked(upgrades.filter(p => picked.has(p.name)), client, row.about('upgrade', '')?.opts)?.question : undefined);
	// Upgrade all from the notice: every one picked and asked (always: the notice only opened the page)
	const [wantAll, wantedAll] = useUpgradeAllWanted();
	const opts = row.about('upgrade', '')?.opts;
	useEffect(() => {
		if (!wantAll || !row.canAct || busy) return;
		wantedAll();
		const all = upgradeAllAsked(upgrades, client, opts);
		if (!all) return;
		setPicked(new Set(all.names));
		setFromNotice(true);
		confirm.show(UPGRADE_PICKED, new MouseEvent('click'));
	}, [wantAll, row.canAct, busy]);
	const pickAll = (on: boolean) => {
		setFromNotice(false);
		setPicked(new Set(on ? names : []));
	};
	const pick = (name: string) => (on: boolean) => setPicked(old => {
		const next = new Set(old);
		if (on) next.add(name);
		else next.delete(name);
		setFromNotice(false);
		return next;
	});
	const upgrade = (e: MouseEvent) => {
		if (question) return confirm.ask(UPGRADE_PICKED, e);
		confirm.cancel();
		void row.act('upgrade', chosen, 'upgrades');
	};
	const q = confirm.asking === UPGRADE_PICKED ? question : undefined;
	return (
		<section class="card">
			<h2>{UPGRADES_TITLE()}</h2>
			{UPGRADES_NOTE() && <p class="muted">{UPGRADES_NOTE()}</p>}
			{row.canAct && names.length > 1 && <div class="actions package-picks">
				<label class="package-pick">
					<input type="checkbox" checked={chosen.length === names.length} indeterminate={chosen.length > 0 && chosen.length < names.length}
						onChange={e => pickAll((e.target as HTMLInputElement).checked)} />
					{UPGRADE_WORDS.selectAll(names.length)}
				</label>
				<button type="button" class="secondary" disabled={busy || !chosen.length} aria-expanded={question ? !!q : undefined} onClick={upgrade}>
					{starting === key && chosen.length ? UPGRADE_WORDS.starting : UPGRADE_WORDS.selected(chosen.length)}
				</button>
			</div>}
			{q && <ConfirmBox label={q.label} strong={q.strong} hint={confirm.hint} cancelRef={confirm.cancelRef} onCancel={confirm.cancel} confirm={q.label} disabled={busy}
				onConfirm={e => confirm.accept(e) && void row.act('upgrade', chosen, 'upgrades')}>
				<p><strong>{q.ask}</strong> {q.detail}</p>
			</ConfirmBox>}
			{actError?.key === UPGRADE_PICKED && <p class="error" data-state="bad" role="alert">{actError.text}</p>}
			<ul class="items" aria-label={t('sewr.core.page-tabs.upgrades', 'Upgrades')}>
				{shown.map(p => <PackageRow key={p.name} p={p} {...row} list="upgrades" actions={['upgrade']}
					pick={!row.canAct || names.length < 2 ? undefined : upgradesTogether(p) ? { checked: picked.has(p.name), set: pick(p.name) } : 'gap'} />)}
			</ul>
			{shown.length < upgrades.length && <div class="actions">
				<button type="button" class="secondary" onClick={() => setAll(true)}>{showAllText(upgrades.length)}</button>
			</div>}
		</section>
	);
}

// opened by Upgrade all with nothing to upgrade any more: the address put back
function UpgradeAllNone() {
	const [wantAll, wantedAll] = useUpgradeAllWanted();
	useEffect(() => void (wantAll && wantedAll()), [wantAll]);
	return null;
}

// --- search and install

function SearchCard({ ubus, onExpired, data, ...row }: RowProps & Pick<ScreenProps, 'ubus' | 'onExpired'> & { data: Installed }) {
	const id = useId();
	const [term, setTerm] = useState('');
	const [touched, setTouched] = useState(false);
	const search = useController(() => new PackageSearch(ubus), [ubus], { expired: onExpired });
	const { searching, result, error } = useStore(search);

	const submit = (e: SubmitEvent) => {
		e.preventDefault();
		setTouched(true);
		void search.search(term);
	};
	const versions = new Map(data.packages.map(p => [p.name, p.version]));
	const shownError = searchTermShown(term, touched);
	const said = result && searchResultText(result);
	return (
		<section class="card">
			<h2>{INSTALL_TITLE()}</h2>
			<p class="muted">{INSTALL_NOTE()}</p>
			{data.lists.updated === undefined ? <p class="notice" data-state="warn">{UPDATE_LISTS_FIRST()}</p> : <>
				<form class="package-search" onSubmit={submit} noValidate role="search">
					<div class="field">
						<label for={`${id}-term`}>{SEARCH_LABEL()}</label>
						<div class="with-action">
							<input id={`${id}-term`} type="search" autoCapitalize="off" autoCorrect="off" spellcheck={false} maxLength={64} placeholder={SEARCH_PLACEHOLDER()}
								value={term} aria-invalid={shownError ? true : undefined} aria-describedby={shownError ? `${id}-term-error` : undefined}
								onInput={e => setTerm((e.target as HTMLInputElement).value)} onBlur={() => setTouched(true)} />
							<button type="submit" disabled={searching}>{searching ? PACKAGE_WORDS.searching : PACKAGE_WORDS.search}</button>
						</div>
						{shownError && <p id={`${id}-term-error`} class="field-error">{shownError}</p>}
					</div>
				</form>
				{error && <p class="error" data-state="bad" role="alert">{searchErrorText(error)}</p>}
				{result && said && <>
					{/* only what was found is said (role="status"), not the whole list */}
					<p class={said.notice ? 'notice' : !result.packages.length || result.tooMany ? 'muted' : 'muted small'} data-state={said.notice ? 'warn' : !result.packages.length ? 'empty' : undefined} role="status">{said.text}</p>
					{result.packages.length > 0 && !result.tooMany && <>
						<ul class="items" aria-label={t('sewr.web.screens.packages.search_results', 'Search results')}>
							{result.packages.slice(0, SEARCH_SHOWN).map(p => <PackageRow key={p.name} p={p} {...row} list="search" installedAs={versions.get(p.name)}
								actions={versions.has(p.name) ? [] : ['install']} />)}
						</ul>
						{result.packages.length > SEARCH_SHOWN && <p class="muted small">{FIRST_SHOWN()}</p>}
					</>}
				</>}
			</>}
		</section>
	);
}

// --- what's installed

function InstalledCard({ data, row }: { data: Installed; row: RowProps }) {
	const id = useId();
	const [filter, setFilter] = useState('');
	const [only, setOnly] = useState(true);
	const [all, setAll] = useState(false);
	const list = filterPackages(only ? data.packages.filter(p => p.world) : data.packages, filter);
	const shown = all || filter.trim() ? list : list.slice(0, SHOWN);
	return (
		<section class="card">
			<h2>{INSTALLED_TITLE()}</h2>
			<div class="flow">
				<div class="field">
					<label for={`${id}-filter`}>{PACKAGE_WORDS.filter}</label>
					<input id={`${id}-filter`} type="search" autoCapitalize="off" autoCorrect="off" spellcheck={false} placeholder={FILTER_PLACEHOLDER()}
						value={filter} onInput={e => setFilter((e.target as HTMLInputElement).value)} />
				</div>
				<div class="field field-flag">
					<label>
						<input type="checkbox" checked={only} onChange={e => setOnly((e.target as HTMLInputElement).checked)} />
						{onlyAskedLabel(data)}
					</label>
				</div>
			</div>
			{!list.length ? <p class="muted" data-state="empty">{NO_INSTALLED_MATCH()}</p> : <>
				<ul class="items" aria-label={t('sewr.web.screens.packages.installed_packages', 'Installed packages')}>
					{shown.map(p => <PackageRow key={p.name} p={p} {...row} list="installed" actions={[...(p.upgrade ? ['upgrade' as const] : []), 'remove']} />)}
				</ul>
				{shown.length < list.length && <div class="actions">
					<button type="button" class="secondary" onClick={() => setAll(true)}>{showAllText(list.length)}</button>
				</div>}
			</>}
		</section>
	);
}
