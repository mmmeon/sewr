// Diagnostics: ping, traceroute and nslookup from the router, through the
// sewr-diag rpcd plugin (../../../packages/sewr/root/usr/share/rpcd/ucode/
// sewr-diag). The page names a tool and a target, nothing else; the
// plugin checks the target by the same rules as targetError here and runs
// the tool with a fixed argument vector (rpcd's file exec: no shell), so
// the session never needs `file exec` itself.

import { refusal, Ubus, UbusError, UbusStatus } from './client.ts';
import { isIPv4, isIPv6 } from './ip.ts';
import { perLocaleList, t } from './i18n.ts';

export type DiagTool = 'ping' | 'ping6' | 'traceroute' | 'traceroute6' | 'nslookup';

// what each tool does, and which targets it takes (4: IPv4 addresses and
// names, 6: IPv6 ones, 0: any)
export const DIAG_TOOLS: { id: DiagTool; label: string; family: 0 | 4 | 6 }[] = perLocaleList((): { id: DiagTool; label: string; family: 0 | 4 | 6 }[] => ([
	{ id: 'ping', label: t('sewr.core.diagnostics.ping_ipv4', 'Ping (IPv4)'), family: 4 },
	{ id: 'ping6', label: t('sewr.core.diagnostics.ping_ipv6', 'Ping (IPv6)'), family: 6 },
	{ id: 'traceroute', label: t('sewr.core.diagnostics.traceroute_ipv4', 'Traceroute (IPv4)'), family: 4 },
	{ id: 'traceroute6', label: t('sewr.core.diagnostics.traceroute_ipv6', 'Traceroute (IPv6)'), family: 6 },
	{ id: 'nslookup', label: t('sewr.core.diagnostics.dns_lookup_nslookup', 'DNS lookup (nslookup)'), family: 0 },
]));

// RFC 1123 host names, strictly: letters, digits and hyphens, a label
// neither starting nor ending with a hyphen, at most 63 per label and 253 in
// all, a trailing dot allowed. A last label of digits only or 0x and hex
// digits makes it an address to libc (inet_aton reads 2130706433, 0, 127.1
// and 0x7f.0.0.1 as IPv4), not a name.
export function isDiagHostname(s: string): boolean {
	if (s.length === 0 || s.length > 253) return false;
	const name = s.endsWith('.') ? s.slice(0, -1) : s;
	const labels = name.split('.');
	if (!name || /^([0-9]+|0[xX][0-9A-Fa-f]*)$/.test(labels.at(-1)!)) return false;
	return labels.every(l => /^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(l));
}

// What's wrong with a target for a tool; undefined if the plugin takes it.
// Only letters, digits, '.', ':' and '-', never first: nothing a shell or
// an option parser would read. No zone ids (fe80::1%eth0), brackets,
// prefixes or ports.
export function targetError(tool: DiagTool, target: string): string | undefined {
	const family = DIAG_TOOLS.find(tv => tv.id === tool)?.family;
	if (family === undefined) return t('sewr.core.diagnostics.not_a_tool_sewr_has', 'Not a tool sewr has');
	if (target === '') return t('sewr.core.diagnostics.enter_a_host_name_or', 'Enter a host name or address');
	if (target.length > 253) return t('sewr.core.diagnostics.too_long_for_a_host', 'Too long for a host name (at most 253 characters)');
	if (!/^[A-Za-z0-9.:-]+$/.test(target)) {
		if (/%/.test(target) && isIPv6(target.split('%')[0])) return t('sewr.core.diagnostics.zone_ids_aren_t_taken', 'Zone ids (%…) aren\'t taken: use an address without one');
		if (/^\[.*\]$/.test(target)) return t('sewr.core.diagnostics.without_brackets', 'Without brackets');
		return t('sewr.core.diagnostics.only_a_host_name_or', 'Only a host name or an IP address (letters, digits, dots, hyphens; colons in IPv6)');
	}
	if (target.startsWith('-')) return t('sewr.core.diagnostics.can_t_start_with', 'Can\'t start with -');
	if (isDiagHostname(target)) return undefined;
	if (isIPv4(target)) return family === 6 ? t('sewr.core.diagnostics.an_ipv4_address_use_the', 'An IPv4 address: use the IPv4 tool') : undefined;
	if (isIPv6(target)) return family === 4 ? t('sewr.core.diagnostics.an_ipv6_address_use_the', 'An IPv6 address: use the IPv6 tool') : undefined;
	return t('sewr.core.form.not_a_host', 'Not a host name or IP address');
}

export interface DiagTools {
	tools: DiagTool[]; // those the router has
	count: number;     // pings sent
	hops: number;      // traceroute's limit
}

// the tools the router has, in the page's order
export async function loadDiagTools(ubus: Ubus): Promise<DiagTools> {
	const r = await ubus.call<{ tools?: string[]; count?: number; hops?: number }>('sewr-diag', 'tools');
	const have = new Set(r?.tools ?? []);
	return { tools: DIAG_TOOLS.map(tv => tv.id).filter(tv => have.has(tv)), count: r?.count ?? 5, hops: r?.hops ?? 20 };
}

export interface DiagResult {
	tool: DiagTool;
	target: string;
	code: number;     // the tool's exit code
	output: string;   // stdout, then stderr
	truncated: boolean;
	ms: number;       // how long the call took
}

// the router said no; message: for the page
export class DiagError extends Error {
	readonly busy: boolean;

	constructor(message: string, busy = false) {
		super(message);
		this.name = 'DiagError';
		this.busy = busy;
	}
}

// the plugin's runtime is capped well under rpcd's 30 s for a call; the
// request may take a little longer than the default
const TIMEOUT_MS = 45_000;

// Runs a tool against a target on the router: its output once it's done.
// Checks the target first (so does the plugin); throws DiagError for what
// the page says as it is, and the UbusError of a failed call otherwise (an
// expired session: accessDenied).
export async function runDiag(ubus: Ubus, tool: DiagTool, target: string, now = () => performance.now()): Promise<DiagResult> {
	const bad = targetError(tool, target);
	if (bad) throw new DiagError(bad);
	const start = now();
	let r: { refused?: string; what?: string; code?: number; stdout?: string; stderr?: string; truncated?: boolean; target?: string } | undefined;
	try {
		r = await ubus.with({ timeoutMs: TIMEOUT_MS }).call('sewr-diag', 'run', { tool, target });
	} catch (e) {
		if (!(e instanceof UbusError) || e.accessDenied) throw e;
		if (e.hasStatus(UbusStatus.INVALID_ARGUMENT)) throw new DiagError(t('sewr.core.diagnostics.the_router_doesn_t_take', 'The router doesn\'t take this target'));
		if (e.hasStatus(UbusStatus.NOT_SUPPORTED)) throw new DiagError(t('sewr.core.diagnostics.the_router_doesn_t_have', 'The router doesn\'t have {tool}', { tool }));
		if (e.hasStatus(UbusStatus.TIMEOUT)) throw new DiagError(t('sewr.core.diagnostics.took_too_long_and_was', '{tool} took too long and was stopped', { tool }));
		throw e;
	}
	const no = refusal(r);
	if (no === 'busy') throw new DiagError(r?.what === 'limit' ? t('sewr.core.diagnostics.the_router_is_running', 'The router is running other diagnostics: try again in a moment') : t('sewr.core.diagnostics.another_diagnostic_of_this_session', 'Another diagnostic of this session is still running: try again when it\'s done'), true);
	if (no) throw new DiagError(t('sewr.core.common.router_refused_code', 'The router refused it ({code})', { code: no }));
	const output = [r?.stdout ?? '', r?.stderr ?? ''].filter(Boolean).join(r?.stdout?.endsWith('\n') ? '' : '\n');
	return { tool, target: r?.target ?? target, code: r?.code ?? -1, output, truncated: !!r?.truncated, ms: Math.round(now() - start) };
}
