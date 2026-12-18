// Startup: the init scripts in /etc/init.d, from rpcd's rc object (`rc
// list`: start and stop order, enabled, and for procd services whether
// they run), and acting on one at once (`rc init`: start, stop, restart,
// reload, enable, disable). rpcd refuses names with a / and actions other
// than those; the page sends only names the list had. Nothing is staged or
// rolled back, so the page asks first where an action can cut the page off
// or keep the router from working.
//
// The start and stop order through the sewr-system plugin (startup,
// set_order, use_new_script): the number in the script's own START= and
// STOP= lines, its S##/K## links in /etc/rc.d moved where it's enabled
// (LuCI shows the order and doesn't change it). The script's line, not
// only the link: rc.common's enable and enabled, rpcd's rc list, LuCI
// and sysupgrade's backup all read START from the script, so a renamed
// link alone reads as disabled, is disabled by the next sysupgrade or
// restored backup, and an enable adds a second link. Kept through enable
// and disable, and through a package's upgrade, reinstall, or removal and
// install again (apk keeps the edited script and leaves the package's new
// one beside it as NAME.apk-new); lost on a sysupgrade without -c (which
// keeps /etc's changed files, scripts and links included) or a reset (the
// image's script and links). ORDER_KEPT_NOTE says it.
//
// /etc/rc.local (run as root by /etc/init.d/done at the end of every
// boot) through the sewr-system plugin: read, and written back whole only
// if it's still as read, the way LuCI's editor writes it (trimmed, CRLF
// as LF, one line break at the end).

import { type ApplyState, refusal, Ubus, UbusError, UbusStatus } from './client.ts';
import { callError, PageError } from './errors.ts';
import type { Client } from './views/common.ts';
import { applyKeptText } from './views/restart.ts';
import { perLocale, perLocaleList, t } from './i18n.ts';
import { aside, protect } from './locale.ts';
import { sentences } from './sentences.ts';

export interface Service {
	name: string;
	start?: number;   // order at boot (S##)
	stop?: number;    // order at shutdown (K##)
	enabled: boolean;
	running?: boolean; // procd services only: undefined for plain scripts
	held?: string;     // this is NAME.apk-new: the package's new script for held, not in use
	pending?: true;    // NAME.apk-new waits beside it
}

// The core services (checked after applying, health.ts, and on the
// Health page): long-running daemons the router's basic work
// needs (addresses, names, SSH, the web server, the clock, the log), where
// "not running" is a failure. Others aren't: one-shot scripts (firewall,
// boot) never run, and an add-on's crash loop or its own schedule says
// nothing certain about the apply.
export const CORE_SERVICES = ['dnsmasq', 'odhcpd', 'dropbear', 'uhttpd', 'sysntpd', 'log'];

export type ServiceAction = 'start' | 'stop' | 'restart' | 'reload' | 'enable' | 'disable';

// what rpcd takes as a name: /etc/init.d/<name>
export const isServiceName = (s: string) => /^[A-Za-z0-9_.+-]+$/.test(s) && s !== '.' && s !== '..' && s.length <= 64;

export async function loadServices(ubus: Ubus): Promise<Service[]> {
	return parseServices(await ubus.call<Record<string, any>>('rc', 'list'));
}

// what apk calls the package's file beside one it keeps (an edited init
// script is one: /etc is protected)
export const NEW_SCRIPT_SUFFIX = '.apk-new';

// rc list's reply, by name (names rpcd wouldn't take left out). rpcd
// lists NAME.apk-new as a script of its own: it's marked held (the
// package's new script for NAME, not in use), and NAME pending.
export function parseServices(r: unknown): Service[] {
	const entries = Object.entries(r && typeof r === 'object' ? r as Record<string, any> : {}).filter(([name]) => isServiceName(name));
	const names = new Set(entries.map(([name]) => name));
	const heldFor = (name: string) => (name.endsWith(NEW_SCRIPT_SUFFIX) && names.has(name.slice(0, -NEW_SCRIPT_SUFFIX.length)) ? name.slice(0, -NEW_SCRIPT_SUFFIX.length) : undefined);
	return entries.map(([name, s]): Service => {
		const held = heldFor(name);
		return {
			name,
			...(typeof s?.start === 'number' ? { start: s.start } : {}),
			...(typeof s?.stop === 'number' ? { stop: s.stop } : {}),
			enabled: s?.enabled === true,
			...(typeof s?.running === 'boolean' ? { running: s.running } : {}),
			...(held ? { held } : names.has(name + NEW_SCRIPT_SUFFIX) ? { pending: true as const } : {}),
		};
	}).sort((a, b) => a.name.localeCompare(b.name));
}

// What the page offers for a script: start, stop, restart and reload for
// procd services (a plain script's stop may do anything: umount's
// unmounts the file systems; its reload is rc.common's restart, a stop
// and a start), enable or disable for all. LuCI offers start, restart,
// reload and stop for every script. Nothing for a held script
// (NAME.apk-new): enabled or started, it would run beside NAME.
export function serviceActions(s: Service): ServiceAction[] {
	const out: ServiceAction[] = [];
	if (s.held) return out;
	if (s.running !== undefined) out.push(...(s.running ? ['restart', 'reload', 'stop'] as const : ['start'] as const));
	out.push(s.enabled ? 'disable' : 'enable');
	return out;
}

// the page reaches the router through these
const PAGE = new Set(['uhttpd', 'rpcd']);
// boot scripts the router needs to come up as it should
const ESSENTIAL = new Set(['boot', 'done', 'umount', 'sysfixtime', 'sysctl', 'system', 'urandom_seed', 'urngd', 'log', 'gpio_switch', 'ubus']);
// the services that keep the network and access to it working
const CRITICAL = new Set(['network', 'firewall', 'dnsmasq', 'odhcpd', 'dropbear', 'wpad']);

export interface ActionRisk {
	ask: boolean;      // ask before doing it
	strong?: boolean;  // it can cut the client off, or the router won't work as it should
	text?: string;     // what it means
}

// What doing action to name means, for the confirmation; ask: false for
// what's harmless (starting, enabling, restarting a service nobody
// depends on).
// (apply: the session's view of the apply on the router; rpcd's reload
// and restart end its rollback, keeping its changes, as a reboot does)
export function actionRisk(name: string, action: ServiceAction, { kind }: Client, apply: ApplyState = { phase: 'idle' }): ActionRisk {
	const off = action === 'stop' || action === 'disable';
	const later = action === 'disable' ? 'yes' : 'no';
	if (action === 'reload') {
		// procd's reload: the script's reload_service, or its instances
		// restarted where their command or files changed
		if (name === 'rpcd')
			return { ask: true, strong: true, text: t('sewr.core.services.reloading_rpcd_sighup_re_reads', 'Reloading rpcd (SIGHUP) re-reads its plugins and ACLs: {client, select, web {this page} other {sewr}} loses the router\'s answers for a moment, and each reload leaves rpcd holding more open files until it\'s restarted.', { client: kind }) + applyKeptText(apply) };
		if (PAGE.has(name))
			return { ask: true, strong: true, text: t('sewr.core.services.talks_to_the_router_through', '{client, select, web {This page} other {sewr}} talks to the router through {name}: a reload with changed settings restarts it, and if it doesn\'t come back, only SSH or a power cycle helps.', { client: kind, name }) };
		if (name === 'network')
			return { ask: true, strong: true, text: t('sewr.core.services.reloading_the_network_brings_interfaces', 'Reloading the network brings interfaces whose settings changed down and up: {client, select, web {this page} other {sewr}} may lose the router for a moment, or for good if they don\'t come up as before.', { client: kind }) };
		if (name === 'firewall')
			return { ask: true, strong: true, text: t('sewr.core.services.reloading_the_firewall_applies_its', 'Reloading the firewall applies its rules as saved: a broken rule set can block {client, select, web {this page} other {sewr}}.', { client: kind }) };
		if (CRITICAL.has(name)) return { ask: true, text: protect('confirm', t('sewr.core.services.reloads_its_settings_as_saved', '{name} reloads its settings as saved; what changed takes effect at once.', { name })) };
		return { ask: false };
	}
	if (PAGE.has(name)) {
		if (action === 'restart')
			return { ask: true, strong: true, text: t('sewr.core.services.talks_to_the_router', '{client, select, web {This page} other {sewr}} talks to the router through {name}: it loses the router for a moment and reconnects. If {name} doesn\'t come back, only SSH or a power cycle helps.', { client: kind, name }) + (name === 'rpcd' ? applyKeptText(apply) : '') };
		if (off)
			return { ask: true, strong: true, text: action === 'stop'
				? t('sewr.core.services.talks_to_the_router_through_stopping', '{client, select, web {This page} other {sewr}} talks to the router through {name}: stopping it cuts {client, select, web {this page} other {sewr}} (and LuCI) off at once. Only SSH or restarting the router brings it back.', { client: kind, name })
				: t('sewr.core.services.without_and_luci_don_t', 'Without {name}, {client, select, web {this page} other {sewr}} and LuCI don\'t work after the next restart. Only SSH can turn it back on then.', { name, client: kind }) };
	}
	if (name === 'network' && (off || action === 'restart'))
		return { ask: true, strong: true, text: action === 'restart'
			? t('sewr.core.services.restarting_the_network_takes_every', 'Restarting the network takes every interface down and up: every connection, {client, select, web {this page} other {sewr}}\'s included, drops for a moment, and if the settings don\'t come up as before, {client, select, web {this page} other {sewr}} can\'t reach the router.', { client: kind })
			: action === 'stop' ? t('sewr.core.services.stopping_the_network_takes_every', 'Stopping the network takes every interface down at once: {client, select, web {this page} other {sewr}} loses the router, and only a serial console or a restart helps.', { client: kind })
			: t('sewr.core.services.without_the_network_service_the', 'Without the network service, the router has no network after its next start: {client, select, web {this page} other {sewr}} can\'t reach it, and only a serial console or a reset helps.', { client: kind }) };
	if (name === 'firewall' && (off || action === 'restart'))
		return { ask: true, strong: true, text: action === 'restart'
			? t('sewr.core.services.restarting_the_firewall_reloads_its', 'Restarting the firewall reloads its rules: a broken rule set can block {client, select, web {this page} other {sewr}}.', { client: kind })
			: t('sewr.core.services.without_the_firewall_nat_stops', 'Without the firewall{later, select, yes { when the router next starts} other {}}, NAT stops and the router\'s own services are open to every network, the internet included.', { later }) };
	if (name === 'dropbear' && off)
		return { ask: true, strong: true, text: t('sewr.core.services.without_dropbear_nobody_can_sign', 'Without dropbear{later, select, yes { when the router next starts} other { (at once)}}, nobody can sign in over SSH, the way back if {client, select, web {this page} other {sewr}} stops working.', { later, client: kind }) };
	if (ESSENTIAL.has(name) && off)
		return { ask: true, strong: true, text: action === 'disable'
			? t('sewr.core.services.is_part_of_how_the', '{name} is part of how the router starts: without it, it may not come up properly.', { name })
			: t('sewr.core.services.is_part_of_the_router', '{name} is part of the router\'s own start-up and shutdown: stopping it may leave the router in a broken state.', { name }) };
	if (CRITICAL.has(name) && (off || action === 'restart'))
		return { ask: true, text: name === 'dnsmasq' ? t('sewr.core.services.without_dnsmasq_devices_get_no', 'Without dnsmasq{later, select, yes { when the router next starts} other {}}, devices get no addresses (DHCP) and names don\'t resolve through the router.', { later })
			: name === 'odhcpd' ? t('sewr.core.services.without_odhcpd_devices_get_no', 'Without odhcpd{later, select, yes { when the router next starts} other {}}, devices get no IPv6 addresses or router advertisements.', { later })
			: name === 'wpad' ? t('sewr.core.services.without_wpad_wi_fi_with', 'Without wpad{later, select, yes { when the router next starts} other {}}, Wi-Fi with a password stops working.', { later })
			: protect('confirm', t('sewr.core.services.service_restarts_or_stops', '{action, select, restart {{name} restarts.} other {{later, select, yes {{name} stops when the router next starts.} other {{name} stops.}}}}', { name, action, later })) };
	if (off)
		return { ask: true, text: action === 'stop' ? protect('confirm', t('sewr.core.services.stops_at_once_until_it', '{name} stops at once (until it\'s started again or the router restarts).', { name })) : protect('confirm', t('sewr.core.services.won_t_start_when_the', '{name} won\'t start when the router next starts.', { name })) };
	return { ask: false };
}

export const actionLabel: Record<ServiceAction, string> = perLocale((): Record<ServiceAction, string> => ({ start: t('sewr.core.common.start', 'Start'), stop: t('sewr.core.common.stop', 'Stop'), restart: t('sewr.core.common.restart', 'Restart'), reload: t('sewr.core.common.reload', 'Reload'), enable: t('sewr.core.services.enable', 'Enable'), disable: t('sewr.core.services.disable', 'Disable') }));

// --- the order

export type ServiceSort = 'name' | 'start';
export const SERVICE_SORTS: [ServiceSort, string][] = perLocaleList((): [ServiceSort, string][] => ([['name', t('sewr.core.services.by_name', 'By name')], ['start', t('sewr.core.services.by_start_order', 'By start order')]]));

// The scripts by name, or as the router starts them (START, then name;
// those without one last, as LuCI leaves them out of its list).
export function sortServices(list: Service[], by: ServiceSort): Service[] {
	if (by === 'name') return [...list].sort((a, b) => a.name.localeCompare(b.name));
	return [...list].sort((a, b) => (a.start ?? 1000) - (b.start ?? 1000) || a.name.localeCompare(b.name));
}

// the order in words: 'start 50 · stop 90' (undefined: neither)
export function serviceOrderText(s: Service): string | undefined {
	const parts = [s.start !== undefined ? t('sewr.core.services.start_order', 'start {order}', { order: String(s.start).padStart(2, '0') }) : '', s.stop !== undefined ? t('sewr.core.services.stop_order', 'stop {order}', { order: String(s.stop).padStart(2, '0') }) : ''].filter(Boolean);
	return parts.length ? parts.join(' · ') : undefined;
}

// --- changing the order

export const ORDER_MIN = 0;
export const ORDER_MAX = 99;

// What's wrong with a start or stop number typed in (undefined: fine):
// a whole number 0-99, as the router writes two digits; not 8 or 9,
// which rpcd and LuCI read back as 0 (08 and 09: a leading 0 is octal
// to them).
export function orderError(v: string): string | undefined {
	const s = v.trim();
	if (!/^[0-9]{1,2}$/.test(s)) return t('sewr.core.services.order_whole_number', 'A whole number from {min} to {max}', { min: ORDER_MIN, max: ORDER_MAX });
	const n = Number(s);
	if (n === 8 || n === 9) return t('sewr.core.services.order_not_8_or_9', 'Not 8 or 9: rpcd and LuCI read 08 and 09 back as 0. Use 7 or 10.');
	return undefined;
}

// What the router says of a script's order (sewr-system startup).
export interface ScriptOrder {
	startLine: boolean;  // its START= can be changed here
	stopLine: boolean;   // its STOP= can
	package?: { start?: number; stop?: number }; // the numbers before the first change here, where they differ now
	pending?: true;      // NAME.apk-new waits beside it
}

export class OrderError extends PageError {}

const orderNumber = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= ORDER_MIN && v <= ORDER_MAX ? v : undefined);

function parsePackage(v: any): ScriptOrder['package'] {
	const start = orderNumber(v?.start), stop = orderNumber(v?.stop);
	return start !== undefined || stop !== undefined ? { ...(start !== undefined ? { start } : {}), ...(stop !== undefined ? { stop } : {}) } : undefined;
}

// startup's reply, by name (names rpcd wouldn't take left out)
export function parseStartupOrder(r: unknown): Record<string, ScriptOrder> {
	const scripts = (r as any)?.scripts;
	const out: Record<string, ScriptOrder> = {};
	if (!scripts || typeof scripts !== 'object') return out;
	for (const [name, e] of Object.entries(scripts as Record<string, any>)) {
		if (!isServiceName(name) || !e || typeof e !== 'object') continue;
		const pkg = parsePackage(e.package);
		out[name] = { startLine: e.start_line === true, stopLine: e.stop_line === true, ...(pkg ? { package: pkg } : {}), ...(e.pending === true ? { pending: true as const } : {}) };
	}
	return out;
}

export async function loadStartupOrder(ubus: Ubus): Promise<Record<string, ScriptOrder>> {
	return parseStartupOrder(await ubus.call<any>('sewr-system', 'startup'));
}

// What a new order is and what keeps it, said wherever it can be changed.
export const ORDER_KEPT_NOTE = () => sentences(
	aside('explain', t('sewr.core.services.explain.order_kept_note', 'A new order is written into the script itself (its START= and STOP= lines) and takes effect at the next boot. Enabling and disabling the script keep it, in LuCI too. A package upgrade or reinstall keeps your edited script and puts the package\'s new one beside it ({suffix}), not in use until you put it in place.', { suffix: NEW_SCRIPT_SUFFIX })),
	protect('warning', t('sewr.core.services.order_lost_on_firmware', 'A firmware upgrade and a reset bring back the package\'s order, unless the upgrade keeps all of /etc\'s changed files (sysupgrade -c).')));

// what's said of a script whose new version waits (pending)
export const pendingText = (name: string) => sentences(
	protect('state', t('sewr.core.services.pending_newer_script', 'The package has a newer {name} script, not in use: this one was kept because it was edited (its order, maybe).', { name })),
	aside('explain', t('sewr.core.services.explain.pending_put_in_place', 'Put the new one in place, keeping the order or not. The script it replaces is kept on the router, readable by root only, as a copy (one per script, the next replaces it): any other edit you made by hand is in that copy.')));

// What moving name in the order means, for a confirmation: the boot
// scripts and what the page and the network need are asked strongly.
export function orderRisk(name: string, { kind }: Client): ActionRisk {
	if (ESSENTIAL.has(name) || CRITICAL.has(name) || PAGE.has(name))
		return { ask: true, strong: true, text: t('sewr.core.services.order_risk_core', '{name} is part of how the router starts: at another place in the order it may start before what it needs, or after what needs it, and the router may not come up as it should. {client, select, web {This page} other {sewr}} can\'t undo it if the router doesn\'t come back.', { name, client: kind }) };
	return { ask: false };
}

// What putting the package's new script in place of name means, for a
// confirmation: asked (not strongly) for the boot scripts and what the
// page and the network need, as the script in use is swapped and any edit
// made to it by hand is only in the copy kept.
export function newScriptRisk(name: string, { kind }: Client): ActionRisk {
	if (ESSENTIAL.has(name) || CRITICAL.has(name) || PAGE.has(name))
		return { ask: true, text: t('sewr.core.services.new_script_risk', '{name} is part of how the router starts or how {client, select, web {this page} other {sewr}} reaches it: the package\'s new script takes the place of the one in use, and any edit made to that one by hand is kept only in the copy the router keeps.', { name, client: kind }) };
	return { ask: false };
}

const orderRefusal = (code: string, option: unknown, newScript = false): string => (
	code === 'held' ? t('sewr.core.services.order_refused_held', 'That\'s the package\'s new script, not one in use')
	: code === 'not_script' ? t('sewr.core.services.order_refused_not_script', 'The router changes only a plain script that only root can change')
	: code === 'too_big' ? t('sewr.core.services.order_refused_too_big', 'The script is over 1 MiB: the router doesn\'t read or change one that big')
	: code === 'unsupported' && newScript ? t('sewr.core.services.order_refused_unsupported_new', 'The {option}= line of the script or of the package\'s new one isn\'t a plain line at the top, or is set elsewhere too: the router can\'t carry the order over or move the script\'s link ({option})', { option: option === 'STOP' ? 'STOP' : 'START' })
	: code === 'unsupported' ? t('sewr.core.services.order_refused_unsupported', 'The script has no plain {option}= line at its top, or sets it elsewhere too: it can\'t be changed here', { option: option === 'STOP' ? 'STOP' : 'START' })
	: t('sewr.core.common.router_refused_code', 'The router refused it ({code})', { code }));

const orderCallError = (e: unknown): never => {
	if (e instanceof UbusError && e.hasStatus(UbusStatus.INVALID_ARGUMENT)) throw new OrderError(t('sewr.core.services.order_invalid', 'The router doesn\'t take that number (0 to 99, not 8 or 9)'));
	if (e instanceof UbusError && e.hasStatus(UbusStatus.UNKNOWN_ERROR)) throw new OrderError(t('sewr.core.services.order_write_failed', 'Writing the script or its links failed on the router: check its order in the list'));
	throw e;
};

export interface OrderResult {
	changed: boolean;
	enabled: boolean;
	package?: { start?: number; stop?: number };
}

// Sets name's start and/or stop number on the router.
export async function setServiceOrder(ubus: Ubus, name: string, order: { start?: number; stop?: number }): Promise<OrderResult> {
	if (!isServiceName(name) || name.endsWith(NEW_SCRIPT_SUFFIX)) throw new PageError(t('sewr.core.services.not_a_service_name', 'not a service name'));
	const args: { name: string; start?: number; stop?: number } = { name };
	for (const k of ['start', 'stop'] as const) {
		const v = order[k];
		if (v === undefined) continue;
		const bad = orderError(String(v));
		if (bad) throw new OrderError(bad);
		args[k] = v;
	}
	if (args.start === undefined && args.stop === undefined) throw new OrderError(t('sewr.core.services.order_nothing', 'No number to set'));
	let r: any;
	try {
		r = await ubus.with({ timeoutMs: 30_000 }).call<any>('sewr-system', 'set_order', args);
	} catch (e) {
		return orderCallError(e);
	}
	const no = refusal(r);
	if (no) throw new OrderError(orderRefusal(no, r?.option));
	const pkg = parsePackage(r?.package);
	return { changed: r?.changed === true, enabled: r?.enabled === true, ...(pkg ? { package: pkg } : {}) };
}

export interface NewScriptResult {
	enabled: boolean;
	kept: boolean;   // the old order was written into the new script
	replaced?: string;  // where the router kept the script it replaced (root-only)
	start?: number;
	stop?: number;
}

// Puts NAME.apk-new in place of name, keeping name's order or taking the package's.
export async function useNewScript(ubus: Ubus, name: string, keepOrder: boolean): Promise<NewScriptResult> {
	if (!isServiceName(name) || name.endsWith(NEW_SCRIPT_SUFFIX)) throw new PageError(t('sewr.core.services.not_a_service_name', 'not a service name'));
	let r: any;
	try {
		r = await ubus.with({ timeoutMs: 30_000 }).call<any>('sewr-system', 'use_new_script', { name, keep_order: keepOrder });
	} catch (e) {
		if (e instanceof UbusError && e.hasStatus(UbusStatus.NOT_FOUND)) throw new OrderError(t('sewr.core.services.no_new_script', 'No new script waits for {name} any more', { name }));
		return orderCallError(e);
	}
	const no = refusal(r);
	if (no) throw new OrderError(orderRefusal(no, r?.option, true));
	const start = orderNumber(r?.start), stop = orderNumber(r?.stop);
	return { enabled: r?.enabled === true, kept: r?.kept === true, ...(typeof r?.replaced === 'string' ? { replaced: r.replaced } : {}), ...(start !== undefined ? { start } : {}), ...(stop !== undefined ? { stop } : {}) };
}

const noSuchScript = () => protect('error', t('sewr.core.services.the_router_has_no_such', 'the router has no such script any more'));

// what went wrong with startup, set_order or use_new_script, said
export const startupOrderError = (e: unknown) => (e instanceof UbusError && e.hasStatus(UbusStatus.NOT_FOUND) ? noSuchScript()
	: callError(e, t('sewr.core.services.no_order_call', 'the router\'s sewr can\'t change the start order (an older version)')));

// --- /etc/rc.local

export class RcLocalError extends PageError {}

export interface RcLocal {
	text: string;
	version: string;  // what the router compares to write it back
	exists: boolean;
	max: number;      // bytes at most
	unreadable?: true;
}

export const RC_LOCAL_MAX = 32768;

export async function loadRcLocal(ubus: Ubus): Promise<RcLocal> {
	const r = await ubus.call<any>('sewr-system', 'rc_local');
	if (refusal(r) === 'unreadable') return { text: '', version: '', exists: true, max: RC_LOCAL_MAX, unreadable: true };
	return {
		text: typeof r?.text === 'string' ? r.text : '', version: String(r?.version ?? ''), exists: r?.exists === true,
		max: typeof r?.max === 'number' && r.max > 0 ? r.max : RC_LOCAL_MAX,
	};
}

// the text as LuCI's editor writes it: CRLF as LF, trimmed, a line break at the end
export const rcLocalText = (text: string) => `${text.replace(/\r\n/g, '\n').trim()}\n`;

// What's wrong with a line of rc.local (the plugin's rc_line_ok): a tab
// is fine, other control characters aren't; the shell reads the rest.
export function rcLocalLineError(line: string): string | undefined {
	if (/[\x00-\x08\x0a-\x1f\x7f]/.test(line)) return t('sewr.core.services.no_control_characters_but_tabs', 'No control characters (but tabs)');
	if (new TextEncoder().encode(line).length > 4096) return t('sewr.core.services.line_too_long', 'Too long (at most 4096 bytes a line)');
	return undefined;
}

// the lines with errors (from 1), as rcLocalText writes the text; lines
// the file had are left alone, as the router does
export function rcLocalErrors(text: string, before: string): { line: number; error: string }[] {
	const had = new Set(before.split('\n'));
	return rcLocalText(text).split('\n').flatMap((l, i) => {
		const error = had.has(l) ? undefined : rcLocalLineError(l);
		return error ? [{ line: i + 1, error }] : [];
	});
}

// Said of a text that's valid: commands after an exit never run (the
// file's comment says to put them before 'exit 0').
export function rcLocalNote(text: string): string | undefined {
	const lines = rcLocalText(text).split('\n').map(l => l.trim());
	const exit = lines.findIndex(l => /^exit(\s+\d+)?\s*(#.*)?$/.test(l));
	if (exit >= 0 && lines.slice(exit + 1).some(l => l !== '' && !l.startsWith('#')))
		return protect('warning', t('sewr.core.services.line_exits_the_commands_after', 'Line {line} exits: the commands after it never run. Put them before \'exit 0\'.', { line: exit + 1 }));
	return undefined;
}

// Writes rc.local if it's still as loaded: its new version and text.
export async function saveRcLocal(ubus: Ubus, before: RcLocal, text: string): Promise<{ version: string; text: string }> {
	const out = rcLocalText(text);
	let r: any;
	try {
		r = await ubus.with({ timeoutMs: 30_000 }).call<any>('sewr-system', 'set_rc_local', { text: out, version: before.version });
	} catch (e) {
		if (e instanceof UbusError && e.hasStatus(UbusStatus.INVALID_ARGUMENT)) throw new RcLocalError(t('sewr.core.services.the_router_doesn_t_take', 'The router doesn\'t take it (at most {kib} KiB)', { kib: before.max / 1024 }));
		if (e instanceof UbusError && e.hasStatus(UbusStatus.UNKNOWN_ERROR)) throw new RcLocalError(t('sewr.core.services.writing_etc_rc_local_failed', 'Writing /etc/rc.local failed on the router; it\'s as it was'));
		throw e;
	}
	const no = refusal(r);
	if (no === 'conflict') throw new RcLocalError(t('sewr.core.services.etc_rc_local_changed_on', '/etc/rc.local changed on the router since it was loaded (another tab, LuCI or the shell): reload it and make your change again'));
	if (no === 'invalid_line') throw new RcLocalError(t('sewr.core.common.router_refuses_line', 'The router doesn\'t take line {line}', { line: r.line }));
	if (no) throw new RcLocalError(t('sewr.core.common.router_refused_code', 'The router refused it ({code})', { code: no }));
	if (typeof r?.version !== 'string') throw new RcLocalError(t('sewr.core.services.the_router_didn_t_say', 'The router didn\'t say /etc/rc.local was written'));
	return { version: r.version, text: out };
}

export const rcLocalError = (e: unknown) => callError(e, t('sewr.core.services.no_rc_local', 'the router\'s sewr has no rc.local call (an older version)'));

// Runs the action on the router at once. A call that gets no answer
// (uhttpd or rpcd restarting under it) counts as done: the list says.
export async function serviceAction(ubus: Ubus, name: string, action: ServiceAction): Promise<'done' | 'no-answer'> {
	if (!isServiceName(name)) throw new PageError(t('sewr.core.services.not_a_service_name', 'not a service name'));
	try {
		await ubus.with({ timeoutMs: 30_000 }).call('rc', 'init', { name, action });
		return 'done';
	} catch (e) {
		if (e instanceof UbusError && (e.unreachable || e.hasStatus(UbusStatus.TIMEOUT))) return 'no-answer';
		throw e;
	}
}

export const serviceError = (e: unknown) => (e instanceof UbusError && e.hasStatus(UbusStatus.NOT_FOUND) ? noSuchScript()
	: callError(e, t('sewr.core.services.no_rc', 'the router doesn\'t have rpcd\'s rc object')));
