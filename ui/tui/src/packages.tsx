// Packages: what's installed and the lists' age, updating the lists, the
// last action on a line (apk's job: its title, how it ended, Output
// opening its output) and how it ended in a sentence; Stop asked first, the question taken back once the
// job ends), upgrades, a search of the lists to install from, and the
// installed packages (filtered, those asked for or all). A package is a
// row; opened, its description and actions, asked first where core says
// so (strongly for what sewr or the router needs; never for what
// sewr doesn't remove). The job is the session's (the shell's JobWatch,
// its notice beside), as on the web; the words, actions and search are core's (views/packages.ts).

import {
	type Client, filterPackages, FILTER_PLACEHOLDER, FIRST_SHOWN, type FoundPackage, type Installed, INSTALL_NOTE, INSTALL_TITLE, INSTALLED_TITLE,
	type InstalledPackage, loadAfterJob, loadInstalled, NO_INSTALLED_MATCH, neededByText, onlyAskedLabel,
	type PackageAction, packageActionKey, packageActionQuestion, PackageActions, packageButtonLabel, packageDetail, packageError, PACKAGE_WORDS,
	packagesAccess, packagesLoadErrorText, packagesSummary, PackageSearch, refreshErrorText, SEARCH_LABEL, SEARCH_PLACEHOLDER,
	SEARCH_SHOWN, searchErrorText, searchResultText, searchTermShown, showAllText, UPDATE_LISTS_FIRST, updateListsLabel, upgradesErrorText,
	upgradePick, UPGRADES_NOTE, UPGRADES_TITLE, UPGRADE_WORDS, dependentsOf, DETAILS_WORDS, PackageDetails, upgradesTogether, upgradeAllAsked, upgradeAllWanted,
	NO_UPGRADES, PACKAGES_TABS, type PackagesTab, packagesTabLabel, installQuestion, PackageInstall, TRANSLATIONS_WORDS, CANCEL, listNames, installedAlreadyText,
} from '@sewr/core';
import { detailEntries, optionEntries, useFeedEntries, useUploadEntries } from './packages-extras.tsx';
import { Text } from './ink-text.tsx';
import { usePageTabs } from './tabs.tsx';
import { useEffect, useRef, useState } from 'react';
import { useAccess, useController, usePageLoad, useStore } from './hooks.ts';
import { type Entry, ItemsView } from './items.tsx';
import { askAbout, keyHint, type Question, useKeys, usePageInput } from './keys.ts';
import { LoadFailed, Status, type ViewProps } from './parts.tsx';
import { G, SEP } from './glyphs.ts';
import { JobOutputLines } from './job-output.tsx';
import { useJobLines, useJobWatch } from './package-job.tsx';
import { t } from '@sewr/core';

const CHECKS = Object.values(packagesAccess);
const SHOWN = 60;          // installed packages before "show all"
const UPGRADES_SHOWN = 8;

interface Rows {
	client: Client;
	canAct: boolean;
	busy: boolean;
	starting?: string;
	error?: { key: string; text: string };
	actions: PackageActions;
	ask: (q: Question) => () => void;
	installed: InstalledPackage[];
	dependents: boolean; // removing takes what needs it along
	details?: { controller: PackageDetails; state: PackageDetails['state']; open?: string; toggle: (key: string, name: string) => void }; // open: the row's key shown
	install: { controller: PackageInstall; state: PackageInstall['state'] }; // a LuCI package's install, asked with its translations
}

// what an action is asked with: the page's options, and what goes along with a removal
const about = (r: Rows, a: PackageAction, name: string) => ({
	opts: r.actions.options(a), dependents: a === 'remove' ? dependentsOf(r.installed, name) : undefined,
	pkg: a === 'upgrade' ? r.installed.find(p => p.name === name) : undefined,
});

// a package's row (prefix: which list it's in, for its key)
function packageRow(prefix: string, p: InstalledPackage | FoundPackage, acts: PackageAction[], r: Rows, installedAs?: string): Entry[] {
	const d = packageDetail(p, installedAs);
	const needed = neededByText(p);
	const own = 'world' in p;
	const error = acts.map(a => (r.error?.key === packageActionKey(a, p.name) ? r.error.text : undefined)).find(Boolean);
	const key = `${prefix}:${p.name}`;
	const run = (a: PackageAction) => () => {
		r.actions.clear();
		// another row's action takes back a LuCI install asked (as a new question does on the web)
		r.install.controller.cancel();
		// a LuCI package: asked below its row, with its translations ticked
		if (a === 'install' && r.install.controller.open(p.name, key)) return;
		const q = packageActionQuestion(a, p.name, r.client, about(r, a, p.name));
		if (!q) return void r.actions.act(a, p.name);
		// never done from here: said where it was asked for
		if (q.refused) return r.actions.say(packageActionKey(a, p.name), `${q.ask} ${q.detail}`);
		askAbout(r.ask, q, () => void r.actions.act(a, p.name));
	};
	const open = r.details?.open === key && r.details.state.name === p.name;
	return [{
		key,
		row: {
			line: on => (
				<Text>
					<Text inverse={on} bold>{p.name}</Text>
					<Text dimColor> {d.version}</Text>
					{d.upgrade && <Text color="yellow"> {G.right} {d.upgrade}</Text>}
					<Text dimColor>{d.rest}</Text>
					{r.starting && acts.some(a => r.starting === packageActionKey(a, p.name)) && <Text dimColor>{SEP}{PACKAGE_WORDS.starting}</Text>}
				</Text>
			),
			lines: [
				p.description && <Text dimColor wrap="truncate">{p.description}</Text>,
				own && needed && acts.includes('remove') && <Text dimColor wrap="truncate">{needed}</Text>,
				error && <Text color="red" wrap="truncate">{error}</Text>,
			].filter(l => !!l),
			actions: [
				...(r.details ? [{ label: open ? DETAILS_WORDS.hide : DETAILS_WORDS.show, run: () => r.details!.toggle(key, p.name) }] : []),
				...(r.canAct ? acts.map(a => ({
					label: packageButtonLabel(a, p.name, r.client, r.starting === packageActionKey(a, p.name), about(r, a, p.name)),
					disabled: r.busy || (a === 'remove' && !!needed && !r.dependents),
					run: run(a),
				})) : []),
			],
		},
	}, ...(open ? detailEntries(key, r.details!.state) : []), ...installEntries(key, p.name, r)];
}

// a LuCI package's install asked below its row: its translations (ticked),
// what the page's options mean, Install and Cancel
function installEntries(key: string, name: string, r: Rows): Entry[] {
	const a = r.install.state.asking;
	if (a?.key !== key || a.name !== name) return [];
	const ab = about(r, 'install', name);
	const q = installQuestion(a, r.client, ab);
	return [
		{ key: `${key}-ia-ask`, note: q ? { text: `  ${q.ask}${q.detail ? ` ${q.detail}` : ''}`, color: q.strong ? 'red' : 'yellow' } : { text: `  ${TRANSLATIONS_WORDS.loading}`, dim: true } },
		...(a.error ? [{ key: `${key}-ia-error`, note: { text: `  ${a.error}`, color: 'red' } } as Entry] : []),
		...(!a.loading && a.offer?.install.length ? [{
			key: `${key}-ia-flag`, field: {
				field: { option: 'translations', label: TRANSLATIONS_WORDS.flag(a.offer.install.length), type: 'flag' as const }, value: a.translations ? '1' : '0', readOnly: r.busy,
				set: (v: unknown) => r.install.controller.setTranslations(v === '1'), indent: '  ',
			},
		} as Entry, { key: `${key}-ia-names`, note: { text: `    ${listNames(a.offer.install, 6)}`, dim: true } } as Entry] : []),
		...(!a.loading && a.offer && !a.offer.install.length && a.offer.languages.length ? [{ key: `${key}-ia-none`, note: { text: `  ${TRANSLATIONS_WORDS.none}`, dim: true } } as Entry] : []),
		...(q ? [{ key: `${key}-ia-install`, action: { label: q.label, disabled: r.busy || q.refused, run: () => void r.install.controller.install(r.actions, r.client, q.names, ab) } } as Entry] : []),
		{ key: `${key}-ia-cancel`, action: { label: CANCEL(), run: r.install.controller.cancel } },
	];
}

export function PackagesView(props: ViewProps) {
	const { ubus, onExpired, client, width, height, job: given, query } = props;
	const access = useAccess(ubus, CHECKS, onExpired);
	const afterJob = useRef(false);
	const installed = usePageLoad(() => {
		const job = afterJob.current;
		afterJob.current = false;
		return (job ? loadAfterJob : loadInstalled)(ubus);
	}, packageError, onExpired, [ubus]);
	const reload = () => void installed.reload();
	const ended = () => {
		afterJob.current = true;
		reload();
	};
	const watch = useJobWatch(ubus, onExpired, given);
	const endedNow = useRef(ended);
	endedNow.current = ended;
	useEffect(() => watch.onEnded(() => endedNow.current()), [watch]);
	const { job, text } = useStore(watch);
	// the output: the shell's view (the notices' list), or the page's rows
	const [ownOutput, setOwnOutput] = useState(false);
	const openOutput = given?.output ?? (() => setOwnOutput(true));
	const actions = useController(() => new PackageActions(ubus, watch), [watch], { expired: onExpired });
	const { starting, error: actError, options } = useStore(actions);
	const details = useController(() => new PackageDetails(ubus), [ubus], { expired: onExpired });
	const detailsState = useStore(details);
	const [detailsKey, setDetailsKey] = useState<string>();
	const search = useController(() => new PackageSearch(ubus), [ubus], { expired: onExpired });
	const installs = useController(() => new PackageInstall(ubus), [ubus], { expired: onExpired });
	const installState = useStore(installs);
	// focus into the install's question once its translations are listed, back to its row once it's gone
	const [focus, setFocus] = useState<{ key: string }>();
	const installAsked = useRef<string>(undefined);
	useEffect(() => {
		const a = installState.asking;
		if (a && !a.loading) {
			installAsked.current = a.key;
			setFocus({ key: a.offer?.install.length ? `${a.key}-ia-flag` : `${a.key}-ia-install` });
		} else if (!a && installAsked.current) {
			setFocus({ key: installAsked.current });
			installAsked.current = undefined;
		}
	}, [installState.asking?.key, installState.asking?.loading]);
	const found = useStore(search);
	const { ask } = useKeys();

	const jobLines = useJobLines({ watch, actions, canStop: access.may(packagesAccess.stop), output: openOutput, ask });

	const [term, setTerm] = useState('');
	const [touched, setTouched] = useState(false);
	const [filter, setFilter] = useState('');
	const [only, setOnly] = useState(true);
	const [all, setAll] = useState({ upgrades: false, installed: false });
	const [picked, setPicked] = useState<string[]>([]); // upgrades to upgrade together
	usePageInput(input => {
		if (input === 'r') reload();
	});

	const canAct = access.may(packagesAccess.start);
	const running = !!job?.running;
	const data: Installed | undefined = installed.data;

	// opened by the upgrades notice's Upgrade all: asked here, once per opening (the notice never upgrades)
	const upgradeAllFor = useRef<Record<string, string>>(undefined);
	useEffect(() => {
		if (!data || !canAct || running || starting || !upgradeAllWanted(query) || upgradeAllFor.current === query) return;
		upgradeAllFor.current = query;
		const all = upgradeAllAsked(data.upgrades, client, actions.options('upgrade'));
		if (all) askAbout(ask, all.question, () => void actions.act('upgrade', all.names));
	}, [data, canAct, query]);
	const r: Rows = {
		client, canAct, busy: running || !!starting, starting, error: actError, actions, ask, installed: data?.packages ?? [], dependents: options.dependents,
		install: { controller: installs, state: installState },
		...(access.may(packagesAccess.info) ? {
			details: {
				controller: details, state: detailsState, open: detailsKey,
				toggle: (key: string, name: string) => {
					setDetailsKey(key);
					if (detailsState.name !== name || detailsKey === key) void details.toggle(name);
				},
			},
		} : {}),
	};
	const upload = useUploadEntries({
		ubus, onExpired, actions, client, busy: r.busy, mayUntrusted: access.may(packagesAccess.untrusted), ask, watch,
		byName: p => {
			const had = data?.packages.find(x => x.name === p.name);
			return had ? [{ key: 'n-installed', note: { text: installedAlreadyText(had.name, had.version), dim: true } }] : packageRow('n', p, ['install'], r);
		},
		enabled: !!data && canAct && access.may(packagesAccess.upload),
	});
	const feeds = useFeedEntries({ ubus, onExpired, enabled: !!data && access.may(packagesAccess.feeds), canWrite: access.may(packagesAccess.setFeed) });
	const entries: Entry[] = [];
	// the tabs, as on the web: the lines above them (the lists, the options, the job) on each
	const { tab, line, keys: tabKeys } = usePageTabs(props, PACKAGES_TABS
		.filter(tv => tv.id !== 'feeds' || access.may(packagesAccess.feeds))
		.map(tv => ({ id: tv.id, label: packagesTabLabel(tv, data?.upgrades.length ?? 0) })));
	const from: Partial<Record<PackagesTab | 'end', number>> = {};
	if (data) {
		const updateKey = packageActionKey('update');
		if (canAct) entries.push({ key: 'update', action: { label: updateListsLabel(starting === updateKey || (running && job?.action === 'update')), disabled: r.busy, run: () => void actions.act('update') } });
		if (actError?.key === updateKey) entries.push({ key: 'update-error', note: { text: actError.text, color: 'red' } });
		if (canAct) entries.push(...optionEntries(actions, options, r.busy));

		// the last action
		entries.push(...jobLines);

		// upgrades
		from.upgrades = entries.length;
		if (!data.upgrades.length) entries.push({ key: 'up-none', note: { text: NO_UPGRADES(), dim: true } });
		if (data.upgrades.length) {
			entries.push({ key: 'up-h', heading: UPGRADES_TITLE() }, { key: 'up-note', note: { text: UPGRADES_NOTE(), dim: true } });
			const together = data.upgrades.filter(upgradesTogether);
			if (canAct && together.length > 1) {
				const opts = actions.options('upgrade');
				const every = upgradePick(data.upgrades, together.map(p => p.name), client, opts), some = upgradePick(data.upgrades, picked, client, opts);
				const upgrade = (u: typeof some) => () => {
					actions.clear();
					if (!u.question) return void actions.act('upgrade', u.names);
					askAbout(ask, u.question, () => void actions.act('upgrade', u.names));
				};
				entries.push({ key: 'up-every', action: {
					label: starting === every.key ? UPGRADE_WORDS.starting : UPGRADE_WORDS.every(every.names.length), disabled: r.busy, run: upgrade(every),
				} });
				entries.push({ key: 'up-pick', field: {
					field: { option: 'pick', label: UPGRADE_WORDS.pick, type: 'list', choices: together.map(p => [p.name, `${p.name} ${p.version} ${G.right} ${p.upgrade}`]) },
					value: some.names, set: v => setPicked(Array.isArray(v) ? v : []), readOnly: r.busy,
				} });
				if (some.names.length && some.names.length < every.names.length) entries.push({ key: 'up-picked', action: {
					label: starting === some.key ? UPGRADE_WORDS.starting : UPGRADE_WORDS.selected(some.names.length), disabled: r.busy, run: upgrade(some),
				} });
				if (actError?.key === every.key) entries.push({ key: 'up-every-error', note: { text: actError.text, color: 'red' } });
			}
			const shown = all.upgrades ? data.upgrades : data.upgrades.slice(0, UPGRADES_SHOWN);
			entries.push(...shown.flatMap(p => packageRow('u', p, ['upgrade'], r)));
			if (shown.length < data.upgrades.length) entries.push({ key: 'up-all', action: { label: showAllText(data.upgrades.length), run: () => setAll(a => ({ ...a, upgrades: true })) } });
		}

		// search and install
		from.install = entries.length;
		entries.push({ key: 'in-h', heading: INSTALL_TITLE() }, { key: 'in-note', note: { text: INSTALL_NOTE(), dim: true } });
		if (data.lists.updated === undefined) entries.push({ key: 'in-first', note: { text: UPDATE_LISTS_FIRST(), color: 'yellow' } });
		else {
			entries.push({
				key: 'term', field: {
					field: { option: 'term', label: SEARCH_LABEL(), type: 'text', placeholder: SEARCH_PLACEHOLDER(), help: keyHint('enter', t('sewr.tui.keys.hint.searches', 'searches')) },
					value: term, error: searchTermShown(term, touched), set: v => setTerm(String(v)), leave: () => setTouched(true),
					submit: v => void search.search(v),
				},
			});
			if (found.searching) entries.push({ key: 'searching', note: { text: PACKAGE_WORDS.searching, dim: true } });
			if (found.error) entries.push({ key: 'search-error', note: { text: searchErrorText(found.error), color: 'red' } });
			const res = found.result;
			if (res && !found.searching) {
				const said = searchResultText(res);
				entries.push({ key: 'found', note: { text: said.text, color: said.notice ? 'yellow' : undefined, dim: !said.notice } });
				if (!res.tooMany) {
					const versions = new Map(data.packages.map(p => [p.name, p.version]));
					entries.push(...res.packages.slice(0, SEARCH_SHOWN).flatMap(p => packageRow('s', p, versions.has(p.name) ? [] : ['install'], r, versions.get(p.name))));
					if (res.packages.length > SEARCH_SHOWN) entries.push({ key: 'found-more', note: { text: FIRST_SHOWN(), dim: true } });
				}
			}
		}

		entries.push(...upload);

		// what's installed
		from.installed = entries.length;
		const list = filterPackages(only ? data.packages.filter(p => p.world) : data.packages, filter);
		const shown = all.installed || filter.trim() ? list : list.slice(0, SHOWN);
		entries.push(
			{ key: 'i-h', heading: INSTALLED_TITLE() },
			{ key: 'filter', field: { field: { option: 'filter', label: PACKAGE_WORDS.filter, type: 'text', placeholder: FILTER_PLACEHOLDER() }, value: filter, set: v => setFilter(String(v)) } },
			{
				key: 'only', field: {
					field: { option: 'only', label: PACKAGE_WORDS.shown, type: 'select', choices: [['asked', onlyAskedLabel(data)], ['all', PACKAGE_WORDS.all(data.packages.length)]] },
					value: only ? 'asked' : 'all', set: v => setOnly(v === 'asked'), unset: false,
				},
			},
		);
		if (!list.length) entries.push({ key: 'i-none', note: { text: NO_INSTALLED_MATCH(), dim: true } });
		entries.push(...shown.flatMap(p => packageRow('i', p, [...(p.upgrade ? ['upgrade' as const] : []), 'remove'], r)));
		if (shown.length < list.length) entries.push({ key: 'i-all', action: { label: showAllText(list.length), run: () => setAll(a => ({ ...a, installed: true })) } });
		from.feeds = entries.length;
		entries.push(...feeds);
		from.end = entries.length;
		// the chosen tab's lines only
		const order = ['upgrades', 'install', 'installed', 'feeds', 'end'] as const;
		const start = from[tab]!, stop = from[order[order.indexOf(tab) + 1]]!;
		entries.splice(from.upgrades!, from.end - from.upgrades!, ...entries.slice(start, stop));
	}
	if (ownOutput) return <JobOutputLines job={job} text={text} width={width} height={height} onClose={() => setOwnOutput(false)} />;
	return (
		<ItemsView entries={entries} width={width} height={height} focus={focus} keys={tabKeys ? `${keyHint('r', t('sewr.tui.keys.hint.refresh', 'refresh'))}${SEP}${tabKeys}` : keyHint('r', t('sewr.tui.keys.hint.refresh', 'refresh'))}
			status={!data && (installed.error ? <LoadFailed text={packagesLoadErrorText(installed.error)} /> : <Status data={undefined} />)}
			before={data ? [
				line,
				{ text: packagesSummary(data), dim: true },
				installed.error && { text: refreshErrorText(installed.error), color: 'red' },
				data.upgradesError && { text: upgradesErrorText(data.upgradesError), color: 'red' },
			] : []} />
	);
}
