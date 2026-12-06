// What each page loads, as the page does it: record.ts runs these against a
// router and keeps its replies (core/src/demo/recorded.json),
// recorded.test.ts runs them again against those replies and checks what
// they parse to.
//
// These copy what the screens in web/src/screens (and settings.tsx's
// FormState) call; nothing ties them together, so a screen that starts
// loading something else drifts from its entry here until both change. The
// screens' own direct calls (graphs: network.interface.dump, firmware:
// system.board, DHCP: the leases, plugin pages: their sources) are the
// likeliest to drift.
import { loadCertificate, loadKeys, sshSettings, webSettings } from '../../src/admin.ts';
import { loadKeep, loadResetInfo } from '../../src/backup.ts';
import { ClientsLoader } from '../../src/clients.ts';
import { loadCrontab } from '../../src/cron.ts';
import { loadHistory } from '../../src/history.ts';
import { loadHealthPage } from '../../src/health-page.ts';
import { healthAccess, healthNeeds } from '../../src/page-access.ts';
import { dhcpSettings, dnsSettings } from '../../src/dhcp.ts';
import { loadDiagTools } from '../../src/diagnostics.ts';
import { firewallSettings } from '../../src/firewall.ts';
import { loadFirmwareInfo, loadUpgradeStatus } from '../../src/firmware.ts';
import { type FormDef, loadFormStaged } from '../../src/form.ts';
import { loadInterfaceStates } from '../../src/interface-state.ts';
import { loadNetworkSite } from '../../src/apply-notes.ts';
import { interfaceSettings } from '../../src/interfaces.ts';
import { dhcpLeaseCalls, parseDhcpLeases } from '../../src/leases6.ts';
import { checkBuiltIns } from '../../src/built-in-defs.ts';
import { StatsLoader } from '../../src/monitor.ts';
import { GraphsHistory } from '../../src/views/graphs.ts';
import { loadRouting } from '../../src/netstate.ts';
import { OverviewLoader } from '../../src/overview.ts';
import { loadInstalled } from '../../src/packages.ts';
import { accessKey, type Ubus, Uci } from '../../src/client.ts';
import { extListNeeds } from '../../src/access.ts';
import { askedGuards, checkExtensions, type GuardAnswers, guardKey, slotContributions } from '../../src/ext.ts';
import { type Block, concreteCall, parseSource, pluginPageChecks, type PluginPage, type Row } from '../../src/plugin-page.ts';
import { PluginPageData, sourceReply } from '../../src/views/plugin-page.ts';
import { loadFollowUp } from '../../src/startup.ts';
import { loadLiveRoutes, routeSettings } from '../../src/routes.ts';
import { loadScanDevices } from '../../src/scan.ts';
import { loadServices } from '../../src/services.ts';
import { systemSettings } from '../../src/system.ts';
import { wirelessSettings } from '../../src/wireless.ts';
import { loadUpgradeCount } from '../../src/packages-common.ts';

// a settings page's load (FormState's): the form's sections and the
// session's staged changes, and its context (a failure: none, as the page
// does without it)
export async function settings<C>(ubus: Ubus, def: FormDef<C>) {
	const uci = new Uci(ubus);
	const loading = loadFormStaged(uci, def);
	const sections = loading.then(f => f.sections);
	sections.catch(() => {});
	const [form, context] = await Promise.all([
		loading,
		def.context?.(uci, sections).catch((e: Error) => ({ failed: e.message })),
	]);
	return { ...form, context };
}

// a result or why it failed, so a recorded failure is checked too
const outcome = async <T>(p: Promise<T>): Promise<{ ok: T } | { error: string }> => {
	try {
		return { ok: await p };
	} catch (e) {
		return { error: (e as Error).message };
	}
};

// what a load takes from where the page runs: host is the router's
// address as the browser has it (location.hostname); now, the clock (ms)
// lease expiry times are counted from: the time of the recording when
// replayed, so nothing in it runs out
export interface LoadOptions {
	host: string;
	now: () => number;
}

// by the page's path; each one a load as the page does it
export const loads = {
	'/': async (u: Ubus, o: LoadOptions) => ({ overview: await new OverviewLoader(u, { now: o.now, history: new GraphsHistory() }).load(), upgrades: await loadUpgradeCount(u) }),
	'/graphs': async (u: Ubus) => {
		const l = new StatsLoader(u, new GraphsHistory());
		return { first: await l.load(), second: await l.load(), dump: await u.call('network.interface', 'dump') };
	},
	// this client's own settings: nothing asked of the router
	'/settings': async () => ({}),
	'/wireless': (u: Ubus, o: LoadOptions) => new ClientsLoader(u, { now: o.now }).load(),
	'/wireless/scan': (u: Ubus) => loadScanDevices(u),
	// sewr's own definitions (built-in-defs.ts): their sources' rows as their pages first load them
	'/log': (u: Ubus) => builtInRows(u, '/log'),
	'/kernel-log': (u: Ubus) => builtInRows(u, '/kernel-log'),
	// two polls 5 s apart, the second's rows with their %CPU (the table's rate)
	'/processes': (u: Ubus) => builtInPolls(u, '/processes'),
	'/routing': (u: Ubus, o: LoadOptions) => loadRouting(u, true, { now: o.now }),
	'/connections': (u: Ubus) => builtInRows(u, '/connections'),
	'/interfaces': async (u: Ubus, o: LoadOptions) => ({
		form: await settings(u, interfaceSettings), states: await loadInterfaceStates(u), site: await loadNetworkSite(u, o.host),
	}),
	'/wireless/settings': (u: Ubus) => outcome(settings(u, wirelessSettings)),
	'/routes': async (u: Ubus) => ({ form: await settings(u, routeSettings), live: await loadLiveRoutes(u) }),
	'/firewall': (u: Ubus) => settings(u, firewallSettings),
	'/dhcp': async (u: Ubus, o: LoadOptions) => ({ form: await settings(u, dhcpSettings), leases: parseDhcpLeases(await u.batch(dhcpLeaseCalls()), o.now()) }),
	'/dns': (u: Ubus) => settings(u, dnsSettings),
	'/system': (u: Ubus) => settings(u, systemSettings),
	'/admin': async (u: Ubus) => ({
		ssh: await settings(u, sshSettings), web: await settings(u, webSettings), keys: await loadKeys(u), cert: await loadCertificate(u),
	}),
	'/diagnostics': (u: Ubus) => loadDiagTools(u),
	'/services': (u: Ubus) => loadServices(u),
	'/cron': (u: Ubus) => loadCrontab(u),
	'/history': (u: Ubus) => loadHistory(u),
	// as the page loads it for root (every check allowed; the second read
	// of rc list without the wait)
	'/health': (u: Ubus) => loadHealthPage(u, new Map([...Object.values(healthAccess), ...healthNeeds.read, ...healthNeeds.write].map(c => [accessKey(c), true])), { recheckMs: 0 }),
	'/backup': async (u: Ubus) => ({ keep: await loadKeep(u), reset: await loadResetInfo(u) }),
	'/firmware': async (u: Ubus) => ({ info: await loadFirmwareInfo(u), status: await loadUpgradeStatus(u), board: await u.call('system', 'board') }),
	'/packages': async (u: Ubus) => ({ installed: await loadInstalled(u), upgrades: await loadUpgradeCount(u) }),
	// the extensions' list, their guards and each menu page's sources as
	// it first loads them (every source, inputs at their defaults)
	'/p/': async (u: Ubus) => {
		const listed = (await loadFollowUp(u, new Map([[accessKey(extListNeeds[0]), true]]), new Map())).ext;
		const ext = checkExtensions(listed?.files ?? []);
		const asked = askedGuards(ext);
		const answers: { answers: (boolean | null)[] } = await u.call('sewr-ext', 'guards', { guards: asked });
		const guards: GuardAnswers = new Map(asked.map((g, i) => [guardKey(g), answers.answers[i]]));
		const plugins = { pages: slotContributions<PluginPage>('menu', ext, guards).shown.map(s => s.value), refused: ext.refused };
		const pages = [];
		for (const page of plugins.pages) {
			const inputs = Object.fromEntries([...page.inputs].map(([id, i]) => [id, i.default]));
			const ids = [...page.sources.keys()];
			const replies = await u.batch(ids.map(id => concreteCall(page.sources.get(id)!, inputs)));
			pages.push({
				id: page.id,
				sources: Object.fromEntries(ids.map((id, k) => {
					const r = replies[k], s = page.sources.get(id)!;
					return [id, r.ok ? parseSource(s.parse, r.data) : { error: r.error.message }];
				})),
			});
		}
		return { plugins, pages };
	},
};

// a built-in page's sources, each its rows (or why not) as the page takes them (sourceReply)
async function builtInRows(u: Ubus, path: string): Promise<Record<string, { rows: Row[] } | { error: string }>> {
	const page = checkBuiltIns().find(b => b.info.path === path)!.page;
	const ids = [...page.sources.keys()];
	const replies = await u.batch(ids.map(id => concreteCall(page.sources.get(id)!, {})));
	return Object.fromEntries(ids.map((id, k) => [id, sourceReply(page.sources.get(id)!, replies[k])]));
}

// a built-in page's first table as two of its polls, 5 s apart (on the
// page's clock), give it: its source's rows each time (or why not), the
// second's with the rates across the two (PluginPageData, as the clients)
async function builtInPolls(u: Ubus, path: string): Promise<{ first: { rows: Row[] } | { error: string }; second: Row[] }> {
	const page = checkBuiltIns().find(b => b.info.path === path)!.page;
	const t = page.blocks.find((b): b is Extract<Block, { type: 'table' }> => b.type === 'table')!;
	let now = 1000;
	const d = new PluginPageData(u, page, new Map(pluginPageChecks(page).map(c => [accessKey(c), true])), undefined, { now: () => now });
	const data = () => d.state.data[t.source];
	try {
		await d.load();
		const got = data(), first = got?.error !== undefined ? { error: got.error } : { rows: got?.rows ?? [] };
		now += 5;
		await d.load();
		return { first, second: d.looked(t, d.rows(t.source) ?? []) };
	} finally {
		d.stop();
	}
}

export type Page = keyof typeof loads;

// a page's loads, called the same way for every page
export const runLoad = (path: Page, u: Ubus, o: LoadOptions): Promise<unknown> =>
	(loads[path] as (u: Ubus, o: LoadOptions) => Promise<unknown>)(u, o);
