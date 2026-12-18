// The Health page as both clients show it (health-checks.ts and
// health-page.ts): what's wrong, problems first, each saying why it
// matters, the page where it's set (where the session may open it), and
// "Stage fix" where a fix is certainly safe now; where it isn't, why not
// and what it would stage. A login that may not stage gets no fixes, only
// the findings. A fix staged goes to the bar like any change. Only the
// page imports it.

import { allowed as mayCall, inFlight, type Ubus, uciAccess } from '../client.ts';
import type { Changes } from '../changes.ts';
import type { StagedSnapshots } from '../snapshot.ts';
import type { HealthFinding } from '../health-checks.ts';
import { fixWithheld, type HealthLoad, loadHealthPage, stageHealthFix } from '../health-page.ts';
import { PageActions, type PageOn } from '../page-actions.ts';
import { pageTitle } from '../pages.ts';
import { errorText } from '../errors.ts';
import { perLocale, t } from '../i18n.ts';
import { aside, protect } from '../locale.ts';
import { cached, keep } from '../page-cache.ts';

export const HEALTH_NOTE = () => aside('explain', t('sewr.core.views.health-page.explain.health_note', 'What sewr can tell for certain is wrong with the router as it is now. It reads only settings in the forms its own pages write: it may miss a problem, but doesn\'t make one up.'));
// (the Overview's count is the settings' alone)
export const HEALTH_COUNT_NOTE = () => aside('explain', t('sewr.core.views.health-page.explain.health_count_note', 'The Overview\'s count leaves out the services, which only this page checks.'));
export const NO_FINDINGS = () => t('sewr.core.views.health-page.no_findings', 'Nothing wrong that sewr can tell.');
export const STAGE_FIX = () => t('sewr.core.views.health-page.stage_fix', 'Stage fix');
export const STAGING_FIX = () => t('sewr.core.views.health-page.staging_fix', 'Staging…');
export const FIX_STAGED = () => protect('state', t('sewr.core.views.health-page.fix_staged', 'Staged: apply it from the bar.'));
export const NO_FIX = () => t('sewr.core.views.health-page.no_fix', 'No fix offered:');
export const WOULD_STAGE = () => t('sewr.core.views.health-page.would_stage', 'Would stage:');
export const CHECK_AGAIN = () => t('sewr.core.common.check_again', 'Check again');
export const CHECKING = () => t('sewr.core.common.checking', 'Checking…');
export const healthLoadErrorText = (error: string) => t('sewr.core.views.health-page.can_t_check_the_router', 'Can\'t check the router\'s health: {error}', { error });
export const stagesText = (what: string) => t('sewr.core.views.health-page.stages', 'Stages {what}', { what });

// a severity's mark (a finding's, a table row's) and what a screen reader says first
export const SEVERITY_MARK = { problem: '✗', warning: '!' } as const;
export const SEVERITY_SAID = perLocale(() => ({ problem: t('sewr.core.views.health-page.problem', 'Problem:'), warning: t('sewr.core.views.health-page.warning', 'Warning:') } as const));

// a finding as the page shows it
export interface HealthRow {
	id: string;
	problem: boolean;
	mark: string;      // ✗ a problem, ! a warning
	text: string;
	page?: { path: string; title: string }; // where the session may open it
	fix?: string;      // what the fix stages (offered or not)
	offered: boolean;  // Stage fix is offered
	withheld?: string; // why it isn't, where there is a fix, or why there's none
	staged?: true;     // the fix is what's staged in its config now
}

// mayStage: the session may stage in the config; mayOpen: open the page;
// staged: fixes this page just staged (until it reads the router again)
export function healthRow(f: HealthFinding, load: HealthLoad, mayStage: (config: string) => boolean, mayOpen: (path: string) => boolean = () => true, staged = new Set<string>()): HealthRow {
	const base = {
		id: f.id, problem: f.severity === 'problem', mark: SEVERITY_MARK[f.severity], text: f.text,
		...(f.page && mayOpen(f.page) ? { page: { path: f.page, title: pageTitle(f.page) } } : {}),
		...(f.fix ? { fix: f.fix.what } : {}),
	};
	// none at all, and why (to a login that may change its config)
	if (f.noFix) return { ...base, offered: false, ...(f.configs[0] && mayStage(f.configs[0]) ? { withheld: f.noFix } : {}) };
	if (!f.fix || !mayStage(f.fix.config)) return { ...base, offered: false };
	// staged already: said so, rather than why it isn't offered
	const now = JSON.stringify(load.fixes.staged?.[f.fix.config] ?? []);
	if (staged.has(f.id) || now === JSON.stringify(Object.entries(f.fix.set).map(([o, v]) => ['set', f.fix!.section, o, v]))) return { ...base, offered: false, staged: true };
	const withheld = fixWithheld(f, load.facts, load.fixes);
	return { ...base, offered: !withheld, ...(withheld ? { withheld } : {}) };
}

export interface HealthState {
	load?: HealthLoad;
	loadError?: string;
	loading: boolean;
	// load is this session's last, kept (page-cache.ts), until this page's
	// own answers: shown, no fix staged from it
	stale?: boolean;
	staging?: string; // the finding whose fix is being staged
	result?: { id: string; ok: boolean; text: string };
}

// (the page cache's key: the page's last load)
const KEPT = 'health';

export class HealthPage extends PageActions<HealthState, PageOn> {
	readonly #access: Map<string, boolean> | undefined;
	readonly #changes?: Changes;
	readonly #snapshots?: StagedSnapshots;
	readonly #recheckMs?: number;
	#gen = 0;
	#staged = new Set<string>(); // staged here, until the next read
	#unwatch?: () => void;
	#waiting = false;

	constructor(ubus: Ubus, access: Map<string, boolean> | undefined, changes?: Changes, snapshots?: StagedSnapshots, opts: { recheckMs?: number } = {}) {
		// (the last check's, a revisit's at once: the services' may take
		// RECHECK_MS more)
		const load = cached<HealthLoad>({ session: ubus, key: KEPT });
		super(ubus, { loading: false, ...(load ? { load, stale: true } : {}) });
		this.#access = access;
		this.#changes = changes;
		this.#snapshots = snapshots;
		this.#recheckMs = opts.recheckMs;
	}

	// read again once an apply this client follows has ended
	start(): void {
		super.start();
		const c = this.#changes;
		if (!c || this.#unwatch) return;
		this.#waiting = inFlight(c.state.apply);
		this.#unwatch = c.subscribe(() => {
			const now = inFlight(c.state.apply);
			if (this.#waiting && !now && !this.stopped) void this.load();
			this.#waiting = now;
		});
	}

	stop(): void {
		super.stop();
		this.#unwatch?.();
		this.#unwatch = undefined;
	}

	async load(): Promise<void> {
		const gen = ++this.#gen;
		const sid = this.ubus.sid;
		this.set({ loading: true });
		await this.guard(async () => {
			const load = await loadHealthPage(this.ubus, this.#access, { recheckMs: this.#recheckMs });
			if (gen !== this.#gen) return;
			keep({ session: this.ubus, key: KEPT }, sid, load);
			this.#staged.clear();
			// what came of a fix goes with its finding (applied and kept, it's gone)
			const result = this.state.result && load.findings.some(f => f.id === this.state.result!.id) ? this.state.result : undefined;
			this.set({ load, loadError: undefined, loading: false, stale: false, result });
		}, e => (gen === this.#gen ? { loadError: errorText(e), loading: false } : {}), { loading: false });
	}

	// a config the session may stage in (sewr-settings' write and the
	// config's own; the page's needs have the first)
	mayStage = (config: string) => mayCall(this.#access, [uciAccess(config, 'write')]) === true;

	rows(writable: boolean, mayOpen?: (path: string) => boolean): HealthRow[] {
		const l = this.state.load;
		return l ? l.findings.map(f => healthRow(f, l, c => writable && this.mayStage(c), mayOpen, this.#staged)) : [];
	}

	/** whether a fix can be staged now: none under way, no apply, nothing being saved */
	get ready(): boolean {
		const c = this.#changes?.state;
		return !this.state.staging && !this.state.stale && !(c && (inFlight(c.apply) || c.staging));
	}

	/** stages a finding's fix; true if it did */
	async stage(id: string): Promise<boolean> {
		if (!this.ready || this.#staged.has(id)) return false;
		this.set({ staging: id, result: undefined });
		let out: Awaited<ReturnType<typeof stageHealthFix>> | undefined;
		const ok = await this.guard(async () => {
			const run = async () => {
				try {
					out = await stageHealthFix(this.ubus, this.#access, id, this.#snapshots);
				} finally {
					await this.#changes?.refresh();
				}
			};
			await (this.#changes ? this.#changes.staging(run) : run());
		}, e => ({ staging: undefined, result: { id, ok: false, text: t('sewr.core.views.health-page.couldn_t_stage_it', 'Couldn\'t stage it: {error}.', { error: errorText(e) }) } }), { staging: undefined });
		if (!ok || !out) return false;
		const staged = 'staged' in out;
		if (staged) this.#staged.add(id);
		this.set({ staging: undefined, result: { id, ok: staged, text: staged ? FIX_STAGED() : (out as { refused: string }).refused } });
		return staged;
	}
}
