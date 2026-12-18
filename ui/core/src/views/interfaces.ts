// The Interfaces page beyond its form, the same in both clients: the
// protocols its form offers (sewr's own and packages', checked again when
// it loads: ext-recheck.ts), each interface's live state next to its
// settings (netifd's, polled, with each package protocol's status), what
// starting, restarting or stopping it does (asked first, and warned about
// when it's the interface the client reaches the router through), and the
// page's notes. A protocol's buttons on rows are proto-actions.ts's.

import { formatDuration } from '../format.ts';
import { type InterfaceState, parseInterfaceStates } from '../interface-state.ts';
import type { ReachableSource, Visibility } from '../controllers.ts';
import type { BaseHooks } from '../hooks.ts';
import { assignZone, NO_ZONE, zoneChoices, type DeviceType, type InterfaceAction, interfaceAction, actionError, builtInDevices, builtInProtocols, interfaceForm, type InterfacesContext, interfaceSettings, type Protocol, protocolsOf, type StatusBlock } from '../interfaces.ts';
import { call, type Call, inFlight, type Json, uciText as text, type Ubus, Uci } from '../client.ts';
import { type Section, unavailable } from '../load.ts';
import { itemText, isObj, shownText, stateOf } from '../format-value.ts';
import type { Item } from '../plugin-page.ts';
import { PageActions } from '../page-actions.ts';
import type { FormState } from '../form-state.ts';
import { type Changes } from '../changes.ts';
import type { StagedSnapshots } from '../snapshot.ts';
import { type SettingsForm, type SettingsFormEnv, settingsFormHook } from '../settings-form.ts';
import type { ListSlots } from './list-extras.ts';
import { slotSourcesHook } from './slot-hook.ts';
import { partSources, sourceKey } from './slot-key.ts';
import type { SlotSources } from './slot-sources.ts';
import type { PanelAction } from './panels.ts';
import type { Client, Tone } from './common.ts';
import type { Guard } from '../ext.ts';
import { type ExtShared, SlotCheck, type SlotList, slotParts } from './ext-recheck.ts';
import type { NotePart } from './form.ts';
import type { ShownField } from '../form.ts';
import { t } from '../i18n.ts';
import { around } from './common.ts';
import { pageTitle } from '../pages.ts';
import { aside, protect } from '../locale.ts';
import { sentences } from '../sentences.ts';

// the form's section of interfaces (the rows that have a live state), and
// of the protocols' child lists (rows in an interface's row)
export const IFACES = interfaceSettings.sections.findIndex(s => s.id === 'interfaces');
export const CHILDREN = interfaceSettings.sections.findIndex(s => s.id === 'children');

// the live state's poll
export const INTERFACE_STATES_POLL_MS = 5000;

// --- the protocols

export const PROTO_SLOT = 'interfaces.proto';
export const DEVICE_SLOT = 'devices.type';
export const INTERFACES_LIST: ListSlots = { column: 'interfaces.column', action: 'interfaces.action' };

// The protocols and kinds of device the form has: sewr's own, then those
// of packages that show (by their guards, a netifdProto one by netifd's
// answer in the form's context, protos), and a line for each left out; key:
// which they are (each by its proto or type, file and the file's key), for
// whether the form needs another definition.
export async function interfaceProtocols(list: SlotList | null | undefined, newer: string, protos?: string[]): Promise<{ protocols: Protocol[]; devices: DeviceType[]; notes: string[]; key: string }> {
	const local = (g: Guard) => (g.kind === 'netifdProto' && protos ? protos.includes(g.value) : undefined);
	const parts = await slotParts<Protocol>(PROTO_SLOT, list, newer, builtInProtocols.map(p => ({ key: p.proto, value: p })), local);
	const kinds = await slotParts<DeviceType>(DEVICE_SLOT, list, newer, builtInDevices.map(tv => ({ key: tv.type, value: tv })), local);
	return {
		protocols: parts.shown.map(x => x.value), devices: kinds.shown.map(x => x.value), notes: [...parts.notes, ...kinds.notes],
		key: partsKey(parts.shown.map(x => [x.value.proto, x.file, x.key]), kinds.shown.map(x => [x.value.type, x.file, x.key])),
	};
}

const partsKey = (protocols: unknown[], devices: unknown[]) => JSON.stringify([protocols, devices]);

// the protocols whose child lists' rows go with a removed interface: those
// of every definition that isn't refused, shown or not, as the list says
// now (whatever the form was built with)
export const protoAlong = (list: SlotList | null | undefined) => [...new Set((list?.ext.definitions ?? []).flatMap(d => d.contributions)
	.flatMap(c => (c.slot === PROTO_SLOT && (c.value as Protocol | undefined)?.children ? [(c.value as Protocol).proto] : [])))].sort();

export interface InterfacesForm extends SettingsForm<InterfacesContext> {
	notes: string[];        // packages' protocols left out, with why
	protocols: Protocol[];  // those the form has adopted (a new list waits for its edits)
	slotList: SlotList | null | undefined; // the screen's own check's
	sources?: SlotSources;  // what it loads for the protocols
}

// the sources a button says to load again
export const refreshKeys = (a: Pick<PanelAction, 'file' | 'refresh'>) => a.refresh.map(id => sourceKey(a.file ?? '', id));

// The page's form (as settingsFormHook's), its protocols from the
// extensions: the shell's (ext), checked again with each of the form's
// loads (in its context's request); new protocols are the form's at once,
// or once its edits are saved or dropped (FormState's redefine).
// a sentence with a link to a page in it ({page}), as a note's parts, after a
// space; none while the sentence (an aside) is hidden
function linked(sentence: (page: string) => string, link: string, text: string) {
	const [before, strong, after] = around(sentence, text);
	return strong ? [` ${before}`, { link, text }, after] : [];
}

export function interfacesFormHook(base: BaseHooks) {
	const useSettingsForm = settingsFormHook(base);
	const useSlotSources = slotSourcesHook(base);
	const { useState, useEffect, useRef, useStore } = base;
	return function useInterfacesForm(env: SettingsFormEnv & { ext: ExtShared; quiet?: { visibility?: Visibility; reachable?: ReachableSource } }): InterfacesForm {
		// made once with the form (whose definitions take it), as the form is
		const [{ slots, def, along }] = useState(() => {
			const check = new SlotCheck(env.ubus, [PROTO_SLOT, DEVICE_SLOT, INTERFACES_LIST.column!, INTERFACES_LIST.action!], env.ext);
			const along = () => protoAlong(check.state.list);
			return { slots: check, along, def: interfaceForm(builtInProtocols, check, along) };
		});
		useEffect(() => {
			slots.start();
			return () => slots.stop();
		}, []);
		// (its definition is made anew: cached by name)
		const settings = useSettingsForm(def, { ...env, cacheKey: 'interfaces' });
		const { form } = settings;
		useEffect(() => slots.shell(env.ext), [env.ext]);
		const { list } = useStore(slots);
		const protos = form.context?.protos;
		const [notes, setNotes] = useState<string[]>([]);
		// what the session may call of the protocols changed: their buttons and fields again
		useEffect(() => form.recheck(), [list]);
		// the shell's list changed (first or again): the screen's own answers
		// went with the one before, and only a load asks them
		const shellList = useRef(env.ext.list);
		useEffect(() => {
			if (shellList.current === env.ext.list) return;
			shellList.current = env.ext.list;
			if (env.ext.list) void form.load();
		}, [env.ext.list]);
		// which protocols the form has (interfaceProtocols' key)
		const given = useRef<string | undefined>(undefined);
		useEffect(() => {
			let on = true;
			interfaceProtocols(list, env.ext.newer, protos).then(r => {
				if (!on) return;
				setNotes(r.notes);
				// the built-ins alone, at first: the form's own
				given.current ??= partsKey(builtInProtocols.map(p => [p.proto, null, null]), builtInDevices.map(tv => [tv.type, null, null]));
				if (r.key === given.current) return;
				given.current = r.key;
				form.redefine(interfaceForm(r.protocols, slots, along, r.devices));
			}, e => env.ext.failed?.(e));
			return () => {
				on = false;
			};
		}, [list, protos?.join(' ')]);
		const protocols = protocolsOf(form.def);
		const sources = useSlotSources(env.ubus, partSources(protocols, a => slots.may(a)), env.quiet ?? {}, env.ext.failed, () => form.recheck());
		slots.rowsOf = sources?.rows;
		return { ...settings, notes, protocols, slotList: list, sources };
	};
}

// netifd's error codes in a few words
const ERRORS: Record<string, string> = {
	get NO_DEVICE() { return t('sewr.core.views.interfaces.errors._n_o__d_e_v_i_c_e', 'its device isn\'t there'); },
	get DEVICE_CLAIM_FAILED() { return t('sewr.core.views.interfaces.errors._d_e_v_i_c_e__c_l_a_i_m__f_a_i_l_e_d', 'its device couldn\'t be set up'); },
	get SETUP_FAILED() { return t('sewr.core.views.interfaces.errors._s_e_t_u_p__f_a_i_l_e_d', 'setting it up failed'); },
	get PROTO_HANDLER_FAILED() { return t('sewr.core.views.interfaces.errors._p_r_o_t_o__h_a_n_d_l_e_r__f_a_i_l_e_d', 'its protocol failed'); },
	get INVALID_ADDRESS() { return t('sewr.core.views.interfaces.errors._i_n_v_a_l_i_d__a_d_d_r_e_s_s', 'an address isn\'t valid'); },
	get NO_TUNNEL_DEVICE() { return t('sewr.core.views.interfaces.errors._n_o__t_u_n_n_e_l__d_e_v_i_c_e', 'no tunnel device'); },
};

// What an interface's row says about it now, its words as shown (a line
// of its state; its IPv6 prefixes; its firewall zones and DHCP server).
// known: the live state was loaded; via: the interface the client
// reaches the router through (if that can be told).
export interface InterfaceStatus {
	dot?: { tone: Tone; label: string }; // before the row's title, once known
	state: string;        // Up, Starting, Down, or why there's no state
	quiet: boolean;       // state is an aside (no state)
	uptime?: string;      // "for 3h 2m"
	stopped?: string;     // "(stopped)": down because it was stopped
	errors?: string;      // what went wrong, in words
	addresses: string[];
	mine?: string;        // "this page's connection"
	ipv6: { label: string; value: string }[]; // the IPv6 prefixes it got, and those assigned here
	facts: string;        // its firewall zones and DHCP server
	dhcp: boolean;        // it has a DHCP server (on or off): its settings can be opened
	actions: InterfaceAction[];  // what can be done to it (with the access to)
}

const NO_LIVE_STATE = () => t('sewr.core.views.interfaces.no_live_state', 'Live state unknown.');
const NOT_RUNNING = () => protect('state', t('sewr.core.views.interfaces.not_running', 'Not running: settings not applied yet, or switched off.'));
export const DHCP_SETTINGS = () => t('sewr.core.views.interfaces.dhcp_settings', 'DHCP settings');
export const liveStateUnavailable = (reason: string) => protect('state', t('sewr.core.views.interfaces.live_state_not_shown', 'Live state not shown: {reason}.', { reason }));

export function interfaceStatus(name: string, state: InterfaceState | undefined, known: boolean, client: Client, ctx?: InterfacesContext, via?: string): InterfaceStatus {
	const zones = ctx?.zones[name];
	const dhcp = ctx?.dhcp[name];
	const base = {
		addresses: [], ipv6: [], actions: [], dhcp: dhcp !== undefined,
		facts: t('sewr.core.views.interfaces.firewall_zone_dhcp_server', 'Firewall zone: {zones, select, none {none} other {{zones}}} · DHCP server: {dhcp, select, on {on} off {off} other {none}}', { zones: zones?.length ? zones.join(', ') : 'none', dhcp: dhcp === undefined ? 'none' : dhcp ? 'on' : 'off' }),
	};
	if (!known) return { ...base, state: NO_LIVE_STATE(), quiet: true };
	if (!state) return { ...base, dot: { tone: 'off', label: t('sewr.core.common.not_running', 'not running') }, state: NOT_RUNNING(), quiet: true };
	const dot = state.up ? { tone: 'good' as const, label: t('sewr.core.views.interfaces.dot_up', 'up') }
		: state.errors.length ? { tone: 'bad' as const, label: t('sewr.core.views.interfaces.dot_error', 'error') }
		: state.pending ? { tone: 'warn' as const, label: t('sewr.core.views.interfaces.dot_starting', 'starting') }
		: { tone: 'off' as const, label: t('sewr.core.views.interfaces.dot_down', 'down') };
	return {
		...base,
		dot,
		state: state.up ? t('sewr.core.views.interfaces.up', 'Up') : state.pending ? t('sewr.core.views.interfaces.starting', 'Starting') : t('sewr.core.views.interfaces.down', 'Down'),
		quiet: false,
		uptime: state.up && state.uptime != null ? t('sewr.core.views.interfaces.up_for', 'for {duration}', { duration: formatDuration(state.uptime) }) : undefined,
		stopped: !state.up && !state.autostart ? t('sewr.core.views.interfaces.stopped_note', '(stopped)') : undefined,
		errors: state.errors.length ? state.errors.map(c => ERRORS[c] ?? c).join(', ') : undefined,
		addresses: [...state.ipv4, ...state.ipv6],
		mine: via === name ? t('sewr.core.views.interfaces.s_connection', '{client, select, web {this page} other {sewr}}\'s connection', { client: client.kind }) : undefined,
		ipv6: [
			...(state.ipv6Prefixes.length ? [{ label: t('sewr.core.views.interfaces.ipv6_prefixes_received', 'IPv6 prefixes received'), value: state.ipv6Prefixes.join(', ') }] : []),
			...(state.ipv6Assigned.length ? [{ label: t('sewr.core.views.interfaces.ipv6_prefixes_assigned_here', 'IPv6 prefixes assigned here'), value: state.ipv6Assigned.join(', ') }] : []),
		],
		actions: state.up || state.pending ? ['restart', 'stop'] : ['start'],
	};
}

export const ACTION_VERBS: Record<InterfaceAction, string> = { get start() { return t('sewr.core.common.start', 'Start'); }, get restart() { return t('sewr.core.common.restart', 'Restart'); }, get stop() { return t('sewr.core.common.stop', 'Stop'); } };

// What's asked before an action: the question, what it does (mine: the
// client reaches the router through it; via unknown: that can't be told;
// uplink: it carries the router's internet), and whether it's a strong
// one. client: the one the user has.
export function interfaceActionQuestion(name: string, action: InterfaceAction, { state, ctx, via, host, client: { kind } }: {
	state?: InterfaceState; ctx?: InterfacesContext; via?: string; host: string; client: Client;
}): { label: string; ask: string; detail: string; strong: boolean } {
	const mine = via === name;
	// a host name, or an address no interface has (a port forward, a
	// tunnel, a VPN): which interface carries the client isn't known
	const unknown = !via;
	// the internet uplink: its default route, or the WAN zone
	const uplink = !!state?.defaultRoute || !!ctx?.zones[name]?.includes('wan');
	const internet = action === 'stop' ? ` ${protect('warning', t('sewr.core.views.interfaces.it_s_the_router_s', 'It\'s the router\'s internet connection: every device loses the internet until it\'s started again.'))}`
		: action === 'restart' ? ` ${protect('warning', t('sewr.core.views.interfaces.its_the_routers_internet', 'It\'s the router\'s internet connection: every device loses the internet while it restarts.'))}` : '';
	const warning = action === 'stop'
		? mine ? protect('warning', t('sewr.core.views.interfaces.reaches_the_router_through_stopping', '{client, select, web {This page} other {sewr}} reaches the router through {name} ({host}): stopping it cuts {client, select, web {this page} other {sewr}} off, and nothing brings it back by itself — there\'s no rollback. You\'d need another way in (another interface, or restarting the router).', { client: kind, name, host }))
			: protect('warning', t('sewr.core.views.interfaces.its_connections_end_and_it', 'Its connections end, and it stays down until started again (or the router restarts).')) + (unknown ? ` ${protect('warning', t('sewr.core.views.interfaces.which_interface_reaches_the_router', 'Which interface {client, select, web {this page} other {sewr}} reaches the router through ({host}) can\'t be told: if it\'s {name}, stopping it cuts {client, select, web {this page} other {sewr}} off, with no rollback.', { client: kind, host, name }))}` : '')
		: action === 'restart'
		? mine ? protect('warning', t('sewr.core.views.interfaces.reaches_the_router_through_the', '{client, select, web {This page} other {sewr}} reaches the router through {name} ({host}): the connection drops while it restarts, and if it doesn\'t come back up, {client, select, web {this page} other {sewr}} can\'t reach the router any more — there\'s no rollback.', { client: kind, name, host }))
			: protect('warning', t('sewr.core.views.interfaces.its_connections_drop_for_a', 'Its connections drop for a moment.')) + (unknown ? ` ${protect('warning', t('sewr.core.views.interfaces.which_interface_reaches_the', 'Which interface {client, select, web {this page} other {sewr}} reaches the router through ({host}) can\'t be told: if it\'s {name}, {client, select, web {this page} other {sewr}} loses the connection too, and if it doesn\'t come back up, there\'s no rollback.', { client: kind, host, name }))}` : '')
		: protect('warning', t('sewr.core.views.interfaces.it_comes_up_with_the', 'It comes up with the settings as applied.'));
	return {
		label: t('sewr.core.views.interfaces.action_label', '{action, select, start {Start {name}} stop {Stop {name}} other {Restart {name}}}', { action, name }),
		ask: t('sewr.core.views.interfaces.now', '{action, select, start {Start {name} now?} stop {Stop {name} now?} other {Restart {name} now?}}', { action, name }),
		detail: t('sewr.core.views.interfaces.this_happens_at_once_not', 'This happens at once, not when you apply. {warning}', { warning }) + (uplink ? internet : ''),
		strong: (mine || (uplink && action === 'stop')) && action !== 'start',
	};
}

// --- the actions, one per interface at a time, and what each did

export interface InterfaceActionsState {
	busy: string[];                                          // interfaces an action runs on
	results: Record<string, { text: string; error?: true }>; // the last one's, by interface
}

// Starts, restarts or stops interfaces now (not staged, nothing rolls it
// back), and keeps what each did. A controller: stopped (the page gone),
// an action that ends says nothing.
export class InterfaceActions extends PageActions<InterfaceActionsState> {
	constructor(ubus: Ubus) {
		super(ubus, { busy: [], results: {} });
	}

	// what's under way goes on, unseen
	stop(): void {
		if (this.state.busy.length) this.patch({ busy: [] });
		super.stop();
	}

	// what an interface's action said is cleared once another is asked about
	clear(name: string): void {
		if (!(name in this.state.results)) return;
		const { [name]: _, ...results } = this.state.results;
		this.patch({ results });
	}

	// resolves once it's done (then: a fresh look at the live state)
	async run(name: string, action: InterfaceAction): Promise<void> {
		if (this.state.busy.includes(name)) return;
		this.clear(name);
		this.patch({ busy: [...this.state.busy, name] });
		let result: { text: string; error?: true };
		try {
			await interfaceAction(this.ubus, name, action);
			result = { text: action === 'stop' ? protect('state', t('sewr.core.views.interfaces.stopped', 'Stopped.')) : action === 'start' ? protect('state', t('sewr.core.views.interfaces.starting_now', 'Starting…')) : protect('state', t('sewr.core.views.interfaces.restarted', 'Restarted.')) };
		} catch (e) {
			result = { text: t('sewr.core.views.interfaces.couldn_t', '{action, select, start {Couldn\'t start {name}: {error}} stop {Couldn\'t stop {name}: {error}} other {Couldn\'t restart {name}: {error}}}', { action, name, error: actionError(e) }), error: true };
		}
		this.set({ busy: this.state.busy.filter(n => n !== name), results: { ...this.state.results, [name]: result } });
	}
}

// --- an interface's firewall zone, from its row: staged in the firewall
// config at once (the pending changes bar has it; applied with the rest),
// one interface at a time, with the firewall's snapshot as a Save takes it

export interface ZoneAssignState {
	busy?: string;                                           // the interface whose zone is being staged
	results: Record<string, { text: string; error?: true }>; // the last one's, by interface
}

export const ZONE_LABEL = () => t('sewr.core.views.interfaces.zone_label', 'Firewall zone');
export const ZONE_SET = () => t('sewr.core.views.interfaces.zone_set', 'Set zone');

export class ZoneAssign extends PageActions<ZoneAssignState> {
	readonly #changes?: Changes;
	readonly #snapshots?: StagedSnapshots;

	constructor(ubus: Ubus, changes?: Changes, snapshots?: StagedSnapshots) {
		super(ubus, { results: {} });
		this.#changes = changes;
		this.#snapshots = snapshots;
	}

	// whether one can be staged now: none under way, no apply
	get ready(): boolean {
		return !this.state.busy && !(this.#changes && inFlight(this.#changes.state.apply));
	}

	async assign(iface: string, zone: string): Promise<boolean> {
		if (!this.ready) return false;
		this.patch({ busy: iface });
		const uci = new Uci(this.ubus);
		let refused: string | undefined;
		const stage = async () => {
			refused = await assignZone(uci, iface, zone);
		};
		const ok = await this.guard(async () => {
			const run = async () => {
				try {
					await (this.#snapshots ? this.#snapshots.around(uci, 'firewall', stage) : stage());
				} finally {
					await this.#changes?.refresh();
				}
			};
			await (this.#changes ? this.#changes.staging(run) : run());
		}, e => ({ busy: undefined, results: { ...this.state.results, [iface]: { text: t('sewr.core.views.interfaces.couldn_t_set_the_zone', 'Couldn\'t set the zone: {error}', { error: actionError(e) }), error: true } } }), { busy: undefined });
		if (!ok) return false;
		const result = refused ? { text: refused, error: true as const } : { text: zone === NO_ZONE ? protect('state', t('sewr.core.views.interfaces.in_no_zone_once_applied', 'In no zone once applied.')) : protect('state', t('sewr.core.views.interfaces.in_zone_once_applied', 'In zone {zone} once applied.', { zone })) };
		this.set({ busy: undefined, results: { ...this.state.results, [iface]: result } });
		return !refused;
	}
}

// the zone the interface is in as loaded (the first, if several)
export const zoneOf = (ctx: InterfacesContext | undefined, iface: string): string => ctx?.zones[iface]?.[0] ?? NO_ZONE;

// whether a row offers it: the session may change the page and the
// firewall, and the zones could be read
export const zoneOffered = (ctx: InterfacesContext | undefined, writable: boolean, mayFirewall: boolean) => writable && mayFirewall && !!ctx?.zoneList;

// the zone's field in an interface's row (not one of its options: Set
// zone stages it), its choices and help; several zones as loaded: said
export function zoneField(ctx: InterfacesContext | undefined, iface: string): ShownField {
	const several = (ctx?.zones[iface]?.length ?? 0) > 1;
	return {
		option: '.zone', label: ZONE_LABEL(), type: 'select', choices: zoneChoices(ctx),
		help: sentences(aside('explain', t('sewr.core.views.interfaces.explain.what_the_firewall_lets_in', 'What the firewall lets in and out of it. Set zone stages it at once, apart from Save; it takes it out of any other zone.')), several ? protect('state', t('sewr.core.views.interfaces.in_zones_now', 'It\'s in {zones} now.', { zones: ctx?.zones[iface]?.join(', ') ?? '' })) : ''),
	};
}

// below the form: what's left to LuCI, and where the rest is (may: the
// session may open that page)
export function interfacesNote(may: (path: string) => boolean): NotePart[] {
	return [
		aside('explain', t('sewr.core.views.interfaces.explain.left_to_luci_protocols_vrf', 'Left to LuCI: other protocols (VPNs, mobile) unless a package adds them here, and VRF devices.')),
		...(may('/dhcp') ? linked(page => aside('explain', t('sewr.core.views.interfaces.explain.ra_on_dhcp_page', 'Router advertisements and DHCPv6 for an interface are set on the {page} page.', { page })), '/dhcp', pageTitle('/dhcp')) : []),
		...(may('/firewall') ? linked(page => aside('explain', t('sewr.core.views.interfaces.explain.zone_on_firewall_page', 'A zone\'s own settings are on the {page} page.', { page })), '/firewall', pageTitle('/firewall')) : []),
	];
}

// --- the live state's poll: netifd's interfaces, and each package
// protocol's status where a row (as edited) has the protocol and the
// session may make its call (one request either way)

export interface InterfacesLive {
	states: Section<InterfaceState[]>;
	status: Record<string, Section<Json>>; // by protocol, those asked
}

export interface StatusCall {
	proto: string;
	call: Call;
}

// the protocols' status calls the poll makes now
export function statusCalls(form: FormState<InterfacesContext>, protocols: Protocol[]): StatusCall[] {
	const rows = form.state.sections[IFACES]?.rows.filter(r => !r.removed) ?? [];
	return protocols.flatMap(p => (p.status && rows.some(r => text(r.values.proto) === p.proto) && form.context?.may?.(p.status.checks)
		? [{ proto: p.proto, call: call(p.status.call.object, p.status.call.method, p.status.call.params as Record<string, unknown> | undefined) }] : []));
}

// throws when the session is gone
export async function loadInterfacesLive(ubus: Ubus, wanted: () => StatusCall[] = () => []): Promise<InterfacesLive> {
	const w = wanted();
	const [r, ...rest] = await ubus.batch<Json>([call('network.interface', 'dump'), ...w.map(x => x.call)]);
	if (!r.ok && r.error.accessDenied) throw r.error;
	const states: Section<InterfaceState[]> = r.ok ? { status: 'ok', data: parseInterfaceStates(r.data) } : unavailable(r.error);
	const status: Record<string, Section<Json>> = {};
	w.forEach((x, i) => {
		const a = rest[i];
		status[x.proto] = a.ok ? { status: 'ok', data: a.data } : unavailable(a.error);
	});
	return { states, status };
}

// A value as a status shows it: formatted, its empty text for one that's
// missing or null; state: yes or no, for the mark a client draws.
export interface StatusValue {
	text: string;
	state?: boolean;
	empty?: true;
}

export type StatusBlockView =
	| { type: 'values'; title?: string; items: { label: string; value: StatusValue }[] }
	| { type: 'table'; title?: string; columns: string[]; rows: StatusValue[][]; empty?: string };

// A protocol's state as an interface's row shows it: its blocks, or a
// note (not running, not applied yet, or why it couldn't be asked).
// undefined: the protocol has no status, or it isn't asked for.
export interface StatusView {
	note?: string;
	blocks: StatusBlockView[];
}

const TABLE_MAX = 256;

// a reply's value as text: scalars, a list of them joined; one line of
// plain text, as the clients draw it as it is (a terminal would obey an
// escape sequence in a peer's description)
function scalar(v: unknown): string | undefined {
	if (typeof v === 'string') return shownText(v).slice(0, 1024);
	if (typeof v === 'number' && Number.isFinite(v)) return String(v);
	if (typeof v === 'boolean') return v ? '1' : '0';
	if (Array.isArray(v) && v.length <= 64 && v.every(x => scalar(x) !== undefined)) return v.map(scalar).join(', ').slice(0, 1024);
	return undefined;
}

// a value as a format takes it: a message's text whatever came (it draws
// what isn't plain as �), a list of them joined as a table cell has them
// and cut to 1024; any other's as scalar has it
const valueFor = (i: { format?: Item['format'] }, x: unknown) => {
	if (i.format !== 'message') return scalar(x);
	if (typeof x === 'string') return x.slice(0, 1024);
	if (Array.isArray(x) && x.length <= 64 && x.every(e => typeof e === 'string' || scalar(e) !== undefined)) return x.map(e => (typeof e === 'string' ? e : scalar(e))).join(', ').slice(0, 1024);
	return scalar(x);
};

function valueOf(item: Item, el: Record<string, unknown>): StatusValue {
	const v = valueFor(item, el[item.field]);
	const below = item.sub && valueFor(item.sub, el[item.sub.field]);
	const sub = below ? itemText(item.sub!, below) : undefined;
	if (v === undefined || v === '') return sub ? { text: sub } : { text: item.empty ?? '–', empty: true };
	const state = item.format === 'state' ? stateOf(v) : undefined;
	return { text: `${itemText(item, v)}${sub ? ` · ${sub}` : ''}`, ...(state !== undefined ? { state } : {}) };
}

function blockView(b: StatusBlock, el: Record<string, unknown>): StatusBlockView {
	if (b.type === 'values') return { type: 'values', ...(b.title ? { title: b.title } : {}), items: b.items.map(i => ({ label: i.label, value: valueOf(i, el) })) };
	const rows = (Array.isArray(el[b.rows]) ? el[b.rows] as unknown[] : []).filter(isObj).slice(0, TABLE_MAX);
	return {
		type: 'table', ...(b.title ? { title: b.title } : {}), columns: b.columns.map(c => c.label), rows: rows.map(r => b.columns.map(c => valueOf(c, r))),
		...(b.empty ? { empty: b.empty } : {}),
	};
}

export function protoStatusView(p: Protocol | undefined, name: string, live?: Section<Json>): StatusView | undefined {
	if (!p?.status || !live) return undefined;
	if (live.status !== 'ok') return { blocks: [], note: protect('state', t('sewr.core.views.interfaces.state_not_shown', '{status, select, loading {{label}: state not shown: loading.} other {{label}: state not shown: {reason}.}}', { label: p.label, status: live.status === 'unavailable' ? 'unavailable' : 'loading', reason: live.status === 'unavailable' ? live.reason : '' })) };
	const list = isObj(live.data) ? live.data[p.status.rows] : undefined;
	const el = Array.isArray(list) ? list.find(e => isObj(e) && scalar(e[p.status!.match]) === name) : undefined;
	if (!isObj(el)) return { blocks: [], note: protect('state', t('sewr.core.views.interfaces.no_state_for_it_now', 'No {label} state for it now: not running, or settings not applied yet.', { label: p.label })) };
	return { blocks: p.status.blocks.map(b => blockView(b, el)) };
}
