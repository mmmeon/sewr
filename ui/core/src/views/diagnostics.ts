// Diagnostics as both clients show it: the tools, what each does and
// takes, and a run (DiagRunner: the tools the router has, one run at a
// time, its output once it's done or why it failed).

import { DIAG_TOOLS, DiagError, type DiagResult, type DiagTool, type DiagTools, loadDiagTools, runDiag, targetError } from '../diagnostics.ts';
import { PageActions, type PageOn } from '../page-actions.ts';
import { type Ubus } from '../client.ts';
import { errorText } from '../errors.ts';
import { t } from '../i18n.ts';
import { fixed } from '../intl.ts';
import { aside, protect } from '../locale.ts';

export const DIAG_NOTE = () => aside('explain', t('sewr.core.views.diagnostics.explain.diag_note', 'Each tool runs on the router with fixed settings and a time limit; only one runs at a time.'));
export const NO_DIAG_TOOLS = () => t('sewr.core.views.diagnostics.no_diag_tools', 'This router has none of the tools (ping, traceroute, nslookup).');
// the session may see the tools but not run one (sewr-diag's read grant only)
export const DIAG_READ_ONLY = () => t('sewr.core.views.diagnostics.diag_read_only', 'Your account may see the tools but not run them (the sewr-diag group\'s write grant).');
export const DIAG_WORDS = { get tool() { return t('sewr.core.views.diagnostics.diag_words.tool', 'Tool'); }, get target() { return t('sewr.core.views.diagnostics.diag_words.target', 'Host name or address'); }, get run() { return t('sewr.core.views.diagnostics.diag_words.run', 'Run'); }, get running() { return t('sewr.core.common.running', 'Running…'); } };
export const diagLoadErrorText = (error: string) => t('sewr.core.views.diagnostics.can_t_load_the_tools', 'Can\'t load the tools: {error}', { error });
export const diagToolLabel = (tv: DiagTool) => DIAG_TOOLS.find(x => x.id === tv)?.label ?? tv;

// what a tool does, with the router's settings
export const diagToolHelp = (tools: DiagTools, tv: DiagTool) => (tv.startsWith('ping') ? aside('explain', t('sewr.core.views.diagnostics.explain.echo_requests_1_s_apart', '{count} echo requests, 1 s apart', { count: tools.count }))
	: tv.startsWith('traceroute') ? aside('explain', t('sewr.core.views.diagnostics.explain.up_to_hops_numeric', 'up to {hops} hops, numeric', { hops: tools.hops })) : aside('explain', t('sewr.core.views.diagnostics.explain.through_the_router_s_resolver', 'through the router\'s resolver')));

export const diagPlaceholder = (tv: DiagTool) =>
	(tv === 'nslookup' ? aside('example', t('sewr.core.views.diagnostics.example.target_example', 'e.g. {name}', { name: 'openwrt.org' }))
		: aside('example', t('sewr.core.views.diagnostics.example.target_example_or', 'e.g. {name} or {address}', { name: 'openwrt.org', address: tv.endsWith('6') ? '2001:db8::1' : '192.168.1.10' })));

// a target's error once it's shown (touched: left, or Run pressed)
export const diagTargetShown = (tool: DiagTool, target: string, touched: boolean) => (touched && target.trim() !== '' ? targetError(tool, target.trim()) : undefined);

// a run under way, and one done
export const diagRunningText = (r: { tool: DiagTool; target: string }, seconds: number) => protect('state', t('sewr.core.views.diagnostics.to_s', '{tool} to {target}… {seconds} s', { tool: diagToolLabel(r.tool), target: r.target, seconds: fixed(seconds, 0) }));
export const diagResultHead = (r: DiagResult) => ({
	title: t('sewr.core.views.diagnostics.to', '{tool} to {target}', { tool: diagToolLabel(r.tool), target: r.target }),
	detail: (r.code === 0 ? t('sewr.core.views.diagnostics.done_in', 'done in {seconds} s', { seconds: fixed(r.ms / 1000, 1) }) : t('sewr.core.views.diagnostics.ended_with_code_in', 'ended with code {code} in {seconds} s', { code: r.code, seconds: fixed(r.ms / 1000, 1) })),
});
export const OUTPUT_CUT = () => protect('state', t('sewr.core.views.diagnostics.output_cut', 'The output was cut short.'));

interface State {
	tools?: DiagTools;
	loadError?: string;
	tool: DiagTool;   // as chosen
	target: string;   // as typed
	touched: boolean; // the target left, or Run pressed: its error shows
	running?: { tool: DiagTool; target: string; started: number }; // started: performance.now()
	result?: DiagResult;
	error?: string;
}

// The tools, the one chosen and its target as typed, and runs one at a time.
export class DiagRunner extends PageActions<State> {
	#now: () => number;

	constructor(ubus: Ubus, on?: PageOn, now = () => performance.now()) {
		super(ubus, { tool: 'ping', target: '', touched: false }, on);
		this.#now = now;
	}

	load = async (): Promise<void> => {
		this.set({ loadError: undefined });
		await this.guard(async () => {
			const tools = await loadDiagTools(this.ubus);
			this.set({ tools, ...(tools.tools.length && !tools.tools.includes(this.state.tool) ? { tool: tools.tools[0] } : {}) });
		}, e => ({ loadError: errorText(e) }));
	};

	setTool = (tool: DiagTool): void => this.set({ tool });
	setTarget = (target: string): void => this.set({ target });
	leave = (): void => this.set({ touched: true });
	// the target's error as shown
	targetError = (): string | undefined => diagTargetShown(this.state.tool, this.state.target, this.state.touched);

	// the chosen tool on the target as they are now
	go = (): Promise<boolean> => {
		this.set({ touched: true });
		return this.run(this.state.tool, this.state.target);
	};

	// false if it didn't start (one runs, or the target is wrong: targetError says)
	async run(tool: DiagTool, target: string): Promise<boolean> {
		const value = target.trim();
		if (this.state.running || targetError(tool, value)) return false;
		this.set({ running: { tool, target: value, started: this.#now() }, result: undefined, error: undefined });
		await this.guard(
			async () => this.set({ running: undefined, result: await runDiag(this.ubus, tool, value, this.#now) }),
			e => ({ running: undefined, error: e instanceof DiagError ? e.message : t('sewr.core.views.diagnostics.failed', '{tool} failed: {error}', { tool: diagToolLabel(tool), error: errorText(e) }) }),
			{ running: undefined },
		);
		return true;
	}
}
