// The rest of LuCI's DHCP page (view/network/dhcp.js, 25.12): dnsmasq's
// instances and what it reads besides the servers and static leases
// (relays, tags, matches, vendor and user classes, boot entries), and
// odhcpd's global settings and PXE over IPv6. Values as dnsmasq's init
// script and dnsmasq 2.93 (`dnsmasq --test`), and odhcpd's config reader,
// take them. Which instance listens where, and which serves an
// interface's DHCP, are worked out here for the page's checks and for
// preflight's. The DHCP page's alone (dhcp.ts), out of the first load.

import type { CheckContext, Choice, ChoiceContext, Field, FormErrors, FormSection, FormValues, RowRef, Validator } from './form.ts';
import { isHostname, isPort, NAME, rule } from './form.ts';
import { inSubnet, isIPv4, isIPv6 } from './ip.ts';
import { dhcpOption } from './dhcp-options.ts';
import { uciList, uciText as text } from './client.ts';
import { t } from './i18n.ts';
import { formatList } from './intl.ts';
import { withGroups } from './field-groups.ts';
import type { DhcpContext } from './dhcp.ts';
import { clash, instanceOf, servedTwiceOrNot, wildcardBlocked } from './dhcp-instances.ts';
import { aside, protect } from './locale.ts';

// --- values

// the tags dnsmasq sets itself (LuCI's reserved ones)
const RESERVED = ['known', '!known', 'known-othernet'];

// a tag a section sets (dnsmasq's set:): no spaces (the init script splits
// lists on them), commas (dnsmasq's separator) or ! (set:!x matches
// nothing)
const setTag: Validator = s => {
	if (!/^[^\s,!]+$/.test(s)) return t('sewr.core.dhcp.not_a_tag', 'Not a tag: no spaces, commas or !');
	return RESERVED.includes(s) ? t('sewr.core.dhcp.tag_reserved', 'dnsmasq sets {tag} itself: give another name', { tag: s }) : undefined;
};
// a tag to match (dnsmasq's tag:), ! for those without it
const matchTag = rule(s => /^!?[^\s,!]+$/.test(s), () => t('sewr.core.dhcp.not_a_match_tag', 'Not a tag: no spaces or commas, ! only first (!known)'));

// a DHCP option a tag or boot entry sends: as the servers' (dhcp-options.ts),
// without spaces (the init script splits a tag's options on them)
const tagOption: Validator = s => (/\s/.test(s) ? t('sewr.core.dhcp.option_no_spaces', 'No spaces: the start script splits options there') : dhcpOption(s));

// what a match section matches (dnsmasq's dhcp-match: parse_dhcp_opt, as
// for an option): an option by number or name, and a value to match
// (* for any byte), or vi-encap:<enterprise>
const matchOption: Validator = s => (/^vi-encap:\d+(,.*)?$/.test(s) ? undefined : dhcpOption(s));

// a vendor or user class (any text; dnsmasq refuses none at all)
const classText = rule(s => s.length > 0, () => t('sewr.core.common.required', 'Required'));

// a relay's own address (IPv4: OpenWrt's dnsmasq has no DHCPv6, and
// refuses an IPv6 one)
const relayFrom: Validator = s => (isIPv4(s) ? undefined : isIPv6(s)
	? t('sewr.core.dhcp.relay_no_ipv6', 'IPv4 only: OpenWrt\'s dnsmasq has no DHCPv6, and doesn\'t start with an IPv6 relay')
	: t('sewr.core.dhcp.not_an_ipv4_address', 'Not an IPv4 address (e.g. 192.168.1.1)'));
// the server it relays to, with an optional #port
const relayTo: Validator = s => {
	const [a, port, more] = s.split('#');
	if (isIPv6(a)) return relayFrom(a);
	if (!isIPv4(a) || more !== undefined) return t('sewr.core.dhcp.not_relay_to', 'Not a server: an IPv4 address with an optional #port (e.g. 192.168.10.1#535)');
	return port === undefined || isPort(port) ? undefined : t('sewr.core.dhcp.not_a_port', 'Not a port: {port}', { port });
};

// a boot file name or server name: no commas (dnsmasq's separator)
const bootText = rule(s => !s.includes(','), () => t('sewr.core.dhcp.no_commas', 'No commas'));
// a boot server's address, or the TFTP server's name
const bootServer = rule(s => isIPv4(s) || isHostname(s, true), () => t('sewr.core.dhcp.not_boot_server', 'Not an IPv4 address or host name'));
// the TFTP server's own boot file (dnsmasq's dhcp-boot): file[,server name[,server address]]
const dhcpBoot: Validator = s => {
	const [file, , address, more] = s.split(',');
	if (!file || /\s/.test(s) || more !== undefined) return t('sewr.core.dhcp.not_dhcp_boot', 'Not a boot file: a file name, then optionally the server\'s name and address (e.g. pxelinux.0,nas,192.168.1.2)');
	return address === undefined || bootServer(address) === undefined ? undefined : bootServer(address);
};

// dnsmasq's log facilities (any case), - for stderr, or a file
const FACILITIES = ['KERN', 'USER', 'MAIL', 'DAEMON', 'AUTH', 'LPR', 'NEWS', 'UUCP', 'CRON', 'AUTHPRIV', 'FTP', 'SECURITY', 'SYSLOG', 'LOCAL0', 'LOCAL1', 'LOCAL2', 'LOCAL3', 'LOCAL4', 'LOCAL5', 'LOCAL6', 'LOCAL7'];
const logFacility = rule(s => s === '-' || FACILITIES.includes(s.toUpperCase()) || /^\/[^\s]*[^/\s]$/.test(s),
	() => t('sewr.core.dhcp.not_a_log_facility', 'Not a log facility (e.g. DAEMON or LOCAL0), - or a file path'));

// a file or directory path the daemons take (absolute, no spaces: the init
// script splits mounts on them)
const path = rule(s => /^\/[^\s]*$/.test(s) && !s.split('/').some(p => p === '..'), () => t('sewr.core.dhcp.not_a_path', 'Not an absolute path without spaces (e.g. /tmp/dhcp.leases)'));

// PXE over IPv6's boot file URL (RFC 5970)
const bootUrl = rule(s => /^[a-z][a-z0-9+.-]*:\/\/\S+$/i.test(s), () => t('sewr.core.dhcp.not_a_boot_url', 'Not a URL (e.g. tftp://[fd00::1]/pxe.efi)'));
// a client architecture (RFC 4578's number, 0 to 65535)
const arch = rule(s => /^(0|[1-9]\d{0,4})$/.test(s) && Number(s) <= 65535, () => t('sewr.core.dhcp.not_an_arch', 'Not an architecture: a number from 0 to 65535'));

export const daemonValidators = { setTag, matchTag, tagOption, matchOption, relayFrom, relayTo, dhcpBoot, logFacility, path, bootUrl, arch };

// --- instances (where each listens: dhcp-instances.ts)

// an instance's name in a sentence or a choice: its own, or unnamed with
// UCI's (what an instance option names)
export const instanceTitle = (name: string, anonymous: boolean) => (anonymous
	? t('sewr.core.dhcp.unnamed_instance', 'Unnamed instance ({name})', { name }) : t('sewr.core.dhcp.instance_named', 'Instance {name}', { name }));

const rowName = (r: RowRef) => r.name ?? text(r.values[NAME]);
// the instances that run (one switched off in LuCI doesn't), as edited
export const runningInstances = (ctx: CheckContext<DhcpContext>) => ctx.section('instances').filter(r => !r.name || !ctx.context?.instancesOff?.includes(r.name));
const rowInstances = (rows: RowRef[]) => rows.map(r => instanceOf(rowName(r), r.values));

// an entry's instance: every instance, or one of the page's
export const instanceChoices = (ctx: ChoiceContext<DhcpContext>): Choice[] => [
	['', t('sewr.core.dhcp.every_instance', 'Every instance')],
	...ctx.section('instances').filter(r => rowName(r)).map((r): Choice => [rowName(r), instanceTitle(rowName(r), !!r.name && !!ctx.context?.anonymous?.includes(r.name))]),
];

// shown where there's more than one instance, or one is set
const severalInstances = ({ before, context }: { before?: FormValues; context?: DhcpContext }) => (context?.instanceCount ?? 1) > 1 || !!text(before?.instance);

export const instanceField = (help: string): Field<DhcpContext> => ({
	option: 'instance', label: t('sewr.core.dhcp.dnsmasq_instance', 'dnsmasq instance'), type: 'select', choices: instanceChoices, default: '', offered: severalInstances, help,
});

// A section name the DHCP settings have already (another type's: UCI
// names are the config's), or another named section of this edit has
// (servers, instances, tags: two new ones with one name would be one UCI
// section), for a new named row
export function nameTaken(name: string, ctx: CheckContext<DhcpContext>): string | undefined {
	const own = ctx.rows[ctx.index];
	const type = ctx.context?.others?.[name]
		?? ([['servers', 'dhcp'], ['instances', 'dnsmasq'], ['tags', 'tag']] as const).find(([id]) => ctx.section(id).some(r => r.values !== own && rowName(r) === name))?.[1];
	return type === undefined ? undefined : protect('error', t('sewr.core.dhcp.name_is_another_section', 'The DHCP settings have a {type} section named {name} already: rename it in LuCI first', { name, type }));
}

// The options that bear on where an instance listens, changed (or new)
const movedIn = (ctx: CheckContext<DhcpContext>, ...o: string[]) => !ctx.changed || o.some(x => x in ctx.changed!);

// Another instance listening where this one does, or one binding every
// address while there are more: dnsmasq doesn't start the second.
function checkInstance(v: FormValues, ctx: CheckContext<DhcpContext>): FormErrors {
	const errors: FormErrors = {};
	const self = ctx.section('instances')[ctx.index];
	const rows = runningInstances(ctx);
	if (rows.length < 2 || !rows.includes(self)) return errors;
	const me = instanceOf(rowName(self), v);
	const others = rows.filter(x => x !== self).map(r => instanceOf(rowName(r), r.values));
	if (me.wildcard && movedIn(ctx, 'nonwildcard') && wildcardBlocked(me, others, ctx.section('servers').map(r => r.values), ctx.context?.maindhcp))
		errors.nonwildcard = t('sewr.core.dhcp.wildcard_with_others', 'With more than one instance, each binds only its own addresses: off, the second doesn\'t start');
	if (!movedIn(ctx, 'interface', 'listen_address', 'notinterface')) return errors;
	for (const r of rows.filter(x => x !== self)) {
		const c = clash(me, instanceOf(rowName(r), r.values), ctx.context?.subnets);
		if (!c) continue;
		const other = instanceTitle(rowName(r), !!r.name && !!ctx.context?.anonymous?.includes(r.name));
		errors[!me.interfaces.length && me.addresses.length ? 'listen_address' : 'interface'] = c.on === undefined
			? t('sewr.core.dhcp.both_listen_everywhere', '{other} listens on every interface too: dnsmasq doesn\'t start the second. Give each its own interfaces', { other })
			: t('sewr.core.dhcp.both_listen_on', '{other} listens on {on} too: dnsmasq doesn\'t start the second. With interfaces given, dnsmasq adds the loopback unless excluded', { other, on: c.on });
		break;
	}
	return errors;
}

// The interfaces this instance leaves with two DHCP servers or none, a
// lease file another instance writes too or sewr's lease list doesn't
// read, TFTP on without a root
function hintInstance(v: FormValues, ctx: CheckContext<DhcpContext>): FormErrors {
	const hints: FormErrors = {};
	const self = ctx.section('instances')[ctx.index];
	const rows = runningInstances(ctx);
	const all = rowInstances(rows);
	const me = all[rows.indexOf(self)];
	if (me && movedIn(ctx, 'interface', 'listen_address', 'notinterface')) {
		const { twice, none } = servedTwiceOrNot(all, ctx.section('servers').map(r => r.values), ctx.context?.maindhcp, ctx.context?.subnets);
		const mine = twice.filter(([, names]) => names.includes(me.name));
		if (mine.length) hints.interface = t('sewr.core.dhcp.served_twice', 'More than one instance serves DHCP on {interfaces}: set their servers\' instance', { interfaces: formatList(mine.map(([i]) => i)) });
		else if (none.length) hints.interface = t('sewr.core.dhcp.served_by_none', 'No instance listens on {interfaces}, which have DHCP on', { interfaces: formatList(none) });
	}
	const file = text(v.leasefile);
	if (movedIn(ctx, 'leasefile')) {
		if (rows.some(r => r !== self && instanceOf('', r.values).leasefile === (file || '/tmp/dhcp.leases')))
			hints.leasefile = t('sewr.core.dhcp.lease_file_shared', 'Another instance writes this lease file too: each overwrites the other\'s leases');
		else if (file && file !== '/tmp/dhcp.leases')
			hints.leasefile = t('sewr.core.dhcp.lease_file_unread', 'sewr\'s list of active leases reads /tmp/dhcp.leases only');
	}
	if (text(v.enable_tftp) === '1' && !text(v.tftp_root) && movedIn(ctx, 'enable_tftp', 'tftp_root'))
		hints.tftp_root = t('sewr.core.dhcp.tftp_needs_root', 'Without a root, the start script doesn\'t turn TFTP on');
	return hints;
}

// the networks an instance can listen on (loopback too)
const networks = (ctx: ChoiceContext<DhcpContext>): Choice[] => Object.keys(ctx.context?.protos ?? {}).map((n): Choice => [n, n]);

const instancesHelp = () => aside('explain', t('sewr.core.dhcp.explain.instances_help', 'dnsmasq answers DNS and hands out IPv4 addresses. With more than one instance, each listens on its own interfaces, and a DHCP server or static lease can be one instance\'s. The first instance\'s DNS settings are on the DNS page.'));

const instanceSummary = (v: FormValues) => {
	const i = instanceOf('', v);
	return i.interfaces.length || i.addresses.length
		? t('sewr.core.dhcp.listens_on', 'Listens on {list}', { list: formatList([...i.interfaces, ...i.addresses]) })
		: t('sewr.core.dhcp.listens_everywhere', 'Listens on every interface');
};

// --- the sections

// what a match, vendor class or user class sets, and whether its tag's
// options go to devices that don't ask
const setFields = (): Field<DhcpContext>[] => [
	{ option: 'networkid', label: t('sewr.core.dhcp.tag_to_set', 'Tag to set'), type: 'text', validate: setTag, required: true, suggestions: tagSuggestions },
	{ option: 'force', label: t('sewr.core.dhcp.send_options_unasked', 'Send the tag\'s options unasked'), type: 'flag', default: '0', help: aside('explain', t('sewr.core.dhcp.explain.send_options_unasked_help', 'Also to devices that don\'t ask for them')) },
];

// the tags the page has, as suggestions
const tagSuggestions = (ctx: ChoiceContext<DhcpContext>): Choice[] => ctx.section('tags').map(rowName).filter(Boolean).map((n): Choice => [n, n]);

const classSection = (id: 'vendorclasses' | 'userclasses', type: 'vendorclass' | 'userclass', title: string, label: string, help: string, add: string, empty: string): FormSection<DhcpContext> => ({
	id, type, title, help, sortable: true, remove: true, empty,
	rowTitle: v => text(v[type]) || title,
	summary: v => (text(v.networkid) ? t('sewr.core.dhcp.sets_tag', 'Sets {tag}', { tag: text(v.networkid) }) : undefined),
	add: { label: add },
	fields: [{ option: type, label, type: 'text', validate: classText, required: true }, ...setFields()],
});

// The boot entry dnsmasq leaves out: an address without a server name
function checkBoot(v: FormValues): FormErrors {
	return text(v.serveraddress) && !text(v.servername)
		? { servername: t('sewr.core.dhcp.boot_needs_name', 'Give the server\'s name too: without it the start script leaves this entry out') } : {};
}

// a relay's own address one of the router's subnets (else dnsmasq relays
// nothing)
function hintRelay(v: FormValues, ctx: CheckContext<DhcpContext>): FormErrors {
	const from = text(v.local_addr), nets = Object.values(ctx.context?.subnets ?? {});
	return isIPv4(from) && nets.length && !nets.some(n => inSubnet(n, from))
		? { local_addr: t('sewr.core.dhcp.relay_not_router', 'Not in any of the router\'s subnets: dnsmasq relays from an address the router has') } : {};
}

// boot6 entries for the same architecture (or none): odhcpd uses the last
function hintBoot6(v: FormValues, ctx: CheckContext<DhcpContext>): FormErrors {
	const a = text(v.arch);
	return ctx.rows.some((o, j) => j > ctx.index && text(o.arch) === a)
		? { arch: a ? t('sewr.core.dhcp.boot6_arch_twice', 'A later entry has this architecture: odhcpd uses that one') : t('sewr.core.dhcp.boot6_default_twice', 'A later entry has no architecture either: odhcpd uses that one as the default') } : {};
}

// odhcpd as the main DHCPv4 server: refused where it has no DHCPv4
// (odhcpd-ipv6only answers no ipv4leases); dnsmasq stops serving DHCP
function checkOdhcpd(v: FormValues, ctx: CheckContext<DhcpContext>): FormErrors {
	return v.maindhcp === '1' && movedIn(ctx, 'maindhcp') && ctx.context?.odhcpd4 === false
		? { maindhcp: t('sewr.core.dhcp.odhcpd_no_dhcpv4', 'This router\'s odhcpd has no DHCPv4 (odhcpd-ipv6only): with this on, no device gets an IPv4 address') } : {};
}
function hintOdhcpd(v: FormValues, ctx: CheckContext<DhcpContext>): FormErrors {
	const hints: FormErrors = {};
	if (v.maindhcp === '1' && movedIn(ctx, 'maindhcp')) {
		// (servers with DHCP on that odhcpd won't serve: dhcpv4 unset or off)
		const off = ctx.section('servers').map(r => r.values).filter(s => text(s.ignore) !== '1' && text(s.dhcpv4) !== 'server').map(s => text(s.interface)).filter(Boolean);
		hints.maindhcp = off.length
			? t('sewr.core.dhcp.maindhcp_unserved', 'dnsmasq stops serving DHCP, and odhcpd serves only interfaces with DHCPv4 service on: {interfaces} get no IPv4 address then. Set theirs after saving this', { interfaces: formatList(off) })
			: ctx.context?.odhcpd4 ? t('sewr.core.dhcp.maindhcp_on', 'dnsmasq stops serving DHCP; odhcpd serves each interface whose DHCPv4 service is on')
			: t('sewr.core.dhcp.maindhcp_unknown', 'Needs odhcpd with DHCPv4 (the odhcpd package, not odhcpd-ipv6only), which isn\'t running to ask. dnsmasq stops serving DHCP');
	}
	// (odhcpd has no default for either: unset, it writes no hosts and runs
	// no trigger)
	if (text(v.hostsdir) !== '/tmp/hosts' && movedIn(ctx, 'hostsdir'))
		hints.hostsdir = text(v.hostsdir)
			? t('sewr.core.dhcp.hostsdir_elsewhere', 'dnsmasq reads host names from /tmp/hosts: elsewhere, the names of odhcpd\'s devices don\'t resolve')
			: t('sewr.core.dhcp.hostsdir_empty', 'odhcpd has no default: without a directory it writes no host names, and the names of its devices don\'t resolve');
	if (text(v.leasetrigger) !== '/usr/sbin/odhcpd-update' && movedIn(ctx, 'leasetrigger'))
		hints.leasetrigger = text(v.leasetrigger)
			? t('sewr.core.dhcp.leasetrigger_elsewhere', 'odhcpd-update is what tells dnsmasq of new names')
			: t('sewr.core.dhcp.leasetrigger_empty', 'odhcpd has no default: without a script nothing tells dnsmasq of new names');
	return hints;
}

// a placeholder for an odhcpd path: what the stock config sets, not a default (odhcpd has none)
const STOCK = (value: string) => t('sewr.core.dhcp.stock_value', 'stock: {value}', { value });

// RFC 4578's architectures LuCI lists (the common ones)
const ARCHES = (): [string, string][] => [
	['0', t('sewr.core.dhcp.arch_x86_bios', 'x86 BIOS')], ['6', t('sewr.core.dhcp.arch_x86_uefi', 'x86 UEFI (IA32)')], ['7', t('sewr.core.dhcp.arch_x64_uefi', 'x64 UEFI')],
	['10', t('sewr.core.dhcp.arch_arm32_uefi', 'ARM 32-bit UEFI')], ['11', t('sewr.core.dhcp.arch_arm64_uefi', 'ARM 64-bit UEFI')], ['15', t('sewr.core.dhcp.arch_x86_http', 'x86 UEFI over HTTP')],
	['16', t('sewr.core.dhcp.arch_x64_http', 'x64 UEFI over HTTP')], ['25', t('sewr.core.dhcp.arch_rv32_uefi', 'RISC-V 32-bit UEFI')], ['27', t('sewr.core.dhcp.arch_rv64_uefi', 'RISC-V 64-bit UEFI')],
	['39', t('sewr.core.dhcp.arch_la64_uefi', 'LoongArch 64-bit UEFI')], ['41', t('sewr.core.dhcp.arch_rpiboot', 'ARM rpiboot')],
];

const LOG_LEVELS = () => [
	t('sewr.core.dhcp.log_emergency', 'Emergency'), t('sewr.core.dhcp.log_alert', 'Alert'), t('sewr.core.dhcp.log_critical', 'Critical'), t('sewr.core.dhcp.log_error', 'Error'),
	t('sewr.core.dhcp.log_warning', 'Warning'), t('sewr.core.dhcp.log_notice', 'Notice'), t('sewr.core.dhcp.log_info', 'Info'), t('sewr.core.dhcp.log_debug', 'Debug'),
].map((l, i): Choice => [String(i), l]);

// The DHCP page's sections after the servers and static leases
export const daemonSections = (): FormSection<DhcpContext>[] => [
	{
		id: 'instances', type: 'dnsmasq', title: t('sewr.core.dhcp.dnsmasq_instances', 'dnsmasq instances'), help: instancesHelp(),
		rowTitle: (v, name, anonymous) => instanceTitle(name ?? text(v[NAME]), !!anonymous),
		summary: instanceSummary,
		add: { label: t('sewr.core.dhcp.add_an_instance', 'Add a dnsmasq instance') },
		named: { label: t('sewr.core.common.name', 'Name'), validate: nameTaken, help: aside('explain', t('sewr.core.dhcp.explain.instance_name_help', 'What a server, static lease or boot entry names to be this instance\'s')) },
		remove: true,
		checkRemove: (_name, _values, ctx) => (ctx.rows.length ? undefined : t('sewr.core.dhcp.last_instance', 'The router needs one dnsmasq instance for DNS and DHCP')),
		removeNote: () => t('sewr.core.dhcp.instance_remove_note', 'What names this instance applies to none then: its servers, static leases and boot entries.'),
		check: checkInstance,
		hint: hintInstance,
		fields: withGroups([
			// (its DNS port: the DNS page's, loaded for the checks)
			{ option: 'port', label: t('sewr.core.dhcp.dns_port', 'DNS port'), type: 'text', hidden: true },
			{ option: 'authoritative', label: t('sewr.core.dhcp.authoritative', 'The only DHCP server on its networks'), type: 'flag', default: '0', help: aside('explain', t('sewr.core.dhcp.explain.authoritative_help', 'Authoritative: answers devices with leases from elsewhere at once, rather than letting them time out')) },
			{ option: 'sequential_ip', label: t('sewr.core.dhcp.sequential_ip', 'Hand out addresses in order'), type: 'flag', default: '0', help: aside('explain', t('sewr.core.dhcp.explain.sequential_ip_help', 'From the lowest free one, rather than by the device\'s MAC address')) },
			{ option: 'dhcpleasemax', label: t('sewr.core.dhcp.lease_limit', 'Most leases at once'), type: 'number', min: 0, placeholder: '1000' },
			{ option: 'address_as_local', label: t('sewr.core.dhcp.address_as_local', 'Answer address names only locally'), type: 'flag', default: '0', help: aside('explain', t('sewr.core.dhcp.explain.address_as_local_help', 'Names given fixed answers (dnsmasq\'s address option) are never asked upstream')) },
			{ option: 'nonwildcard', label: t('sewr.core.dhcp.nonwildcard', 'Bind only its interfaces\' addresses'), type: 'flag', default: '1', help: aside('explain', t('sewr.core.dhcp.explain.nonwildcard_help', 'Off: binds every address at once, and no other instance can run')) },
			{ option: 'interface', label: t('sewr.core.dhcp.listen_interfaces', 'Listen on interfaces'), type: 'list', choices: networks, help: aside('explain', t('sewr.core.dhcp.explain.listen_interfaces_help', 'None: every interface. Given: these and the loopback')) },
			{ option: 'listen_address', label: t('sewr.core.dhcp.listen_addresses', 'Listen on addresses'), type: 'list', validate: 'ipaddr', placeholder: '192.168.1.1' },
			{ option: 'notinterface', label: t('sewr.core.dhcp.except_interfaces', 'Not on interfaces'), type: 'list', choices: networks },
			{ option: 'logdhcp', label: t('sewr.core.dhcp.logdhcp', 'Log each DHCP answer in full'), type: 'flag', default: '0', help: aside('explain', t('sewr.core.dhcp.explain.logdhcp_help', 'The options sent and the tags that chose them')) },
			{ option: 'quietdhcp', label: t('sewr.core.dhcp.quietdhcp', 'Don\'t log routine DHCP'), type: 'flag', default: '0', depends: { logdhcp: '0' } },
			{ option: 'logfacility', label: t('sewr.core.dhcp.log_facility', 'Log facility'), type: 'text', validate: logFacility, placeholder: 'DAEMON', suggestions: [...FACILITIES.map((f): Choice => [f, f]), ['-', t('sewr.core.dhcp.stderr', 'Standard error')]] },
			{ option: 'readethers', label: t('sewr.core.dhcp.readethers', 'Static leases from /etc/ethers too'), type: 'flag', default: '0' },
			{ option: 'leasefile', label: t('sewr.core.dhcp.lease_file', 'Lease file'), type: 'text', validate: path, placeholder: '/tmp/dhcp.leases' },
			{ option: 'enable_tftp', label: t('sewr.core.dhcp.enable_tftp', 'TFTP server'), type: 'flag', default: '0', help: aside('explain', t('sewr.core.dhcp.explain.enable_tftp_help', 'For network boot: serves the files under its root')) },
			{ option: 'tftp_root', label: t('sewr.core.dhcp.tftp_root', 'TFTP root'), type: 'text', validate: path, placeholder: '/srv/tftp', depends: { enable_tftp: '1' } },
			{ option: 'dhcp_boot', label: t('sewr.core.dhcp.dhcp_boot', 'Boot file sent to devices'), type: 'text', validate: dhcpBoot, placeholder: 'pxelinux.0', depends: { enable_tftp: '1' }, help: aside('explain', t('sewr.core.dhcp.explain.dhcp_boot_help', 'A file under the root; then optionally another server\'s name and address: pxelinux.0,nas,192.168.1.2')) },
		], [
			[{ id: 'log', label: t('sewr.core.dhcp.group_logging', 'Logging') }, ['logdhcp', 'quietdhcp', 'logfacility']],
			[{ id: 'tftp', label: t('sewr.core.dhcp.group_tftp', 'Network boot (TFTP)') }, ['enable_tftp', 'tftp_root', 'dhcp_boot']],
		]),
	},
	{
		id: 'relays', type: 'relay', title: t('sewr.core.dhcp.dhcp_relays', 'DHCP relays'), sortable: true, remove: true,
		help: aside('explain', t('sewr.core.dhcp.explain.relays_help', 'Passes DHCP requests arriving at one of the router\'s addresses on to another server (IPv4).')),
		rowTitle: v => (text(v.local_addr) && text(v.server_addr) ? `${text(v.local_addr)} → ${text(v.server_addr)}` : t('sewr.core.dhcp.new_relay', 'New relay')),
		add: { label: t('sewr.core.dhcp.add_a_relay', 'Add a relay') },
		empty: t('sewr.core.dhcp.no_relays', 'No relays.'),
		hint: hintRelay,
		fields: [
			{ option: 'local_addr', label: t('sewr.core.dhcp.relay_from', 'Relay from (the router\'s address)'), type: 'text', validate: relayFrom, required: true, placeholder: '192.168.1.1' },
			{ option: 'server_addr', label: t('sewr.core.dhcp.relay_to', 'To the server'), type: 'text', validate: relayTo, required: true, placeholder: '192.168.10.1#535' },
			{ option: 'interface', label: t('sewr.core.dhcp.relay_interface', 'Answers only through'), type: 'select', choices: ctx => [['', t('sewr.core.dhcp.any_interface', 'Any interface')], ...networks(ctx)], default: '', help: aside('explain', t('sewr.core.dhcp.explain.relay_interface_help', 'An interface without a device leaves the relay out')) },
		],
	},
	{
		id: 'tags', type: 'tag', title: t('sewr.core.dhcp.tags', 'Tags'), sortable: true, remove: true,
		help: aside('explain', t('sewr.core.dhcp.explain.tags_help', 'DHCP options for the devices with a tag. Static leases, matches and classes set tags; an interface\'s name is a tag its devices have.')),
		rowTitle: (v, name) => name ?? (text(v[NAME]) || t('sewr.core.dhcp.new_tag', 'New tag')),
		summary: v => uciList(v.dhcp_option).join(', ') || undefined,
		add: { label: t('sewr.core.dhcp.add_a_tag', 'Add a tag') },
		named: {
			label: t('sewr.core.dhcp.tag_name', 'Tag'), help: aside('explain', t('sewr.core.dhcp.explain.tag_name_help', 'Its name is the tag')),
			validate: (name, ctx) => (RESERVED.includes(name) ? t('sewr.core.dhcp.tag_reserved', 'dnsmasq sets {tag} itself: give another name', { tag: name }) : nameTaken(name, ctx)),
		},
		empty: t('sewr.core.dhcp.no_tags', 'No tags.'),
		fields: [
			{ option: 'dhcp_option', label: t('sewr.core.dhcp.dhcp_options', 'DHCP options'), type: 'list', validate: tagOption, placeholder: '3,192.168.10.1', help: aside('explain', t('sewr.core.dhcp.explain.tag_options_help', 'As a server\'s: a number or option:name, then values; no spaces')) },
			{ option: 'force', label: t('sewr.core.dhcp.send_unasked', 'Send them unasked'), type: 'flag', default: '0' },
		],
	},
	{
		id: 'matches', type: 'match', title: t('sewr.core.dhcp.matches', 'Matches'), sortable: true, remove: true,
		help: aside('explain', t('sewr.core.dhcp.explain.matches_help', 'Sets a tag on devices that send a DHCP option, or an option with a value (* matches any byte).')),
		rowTitle: v => text(v.match) || t('sewr.core.dhcp.new_match', 'New match'),
		summary: v => (text(v.networkid) ? t('sewr.core.dhcp.sets_tag', 'Sets {tag}', { tag: text(v.networkid) }) : undefined),
		add: { label: t('sewr.core.dhcp.add_a_match', 'Add a match') },
		empty: t('sewr.core.dhcp.no_matches', 'No matches.'),
		fields: [
			{ option: 'match', label: t('sewr.core.dhcp.match_option', 'Option (and value) to match'), type: 'text', validate: matchOption, required: true, placeholder: 'option:client-arch,7' },
			...setFields(),
		],
	},
	classSection('vendorclasses', 'vendorclass', t('sewr.core.dhcp.vendor_classes', 'Vendor classes'), t('sewr.core.dhcp.vendor_class', 'Vendor class to match'),
		aside('explain', t('sewr.core.dhcp.explain.vendor_classes_help', 'Sets a tag on devices whose vendor class (option 60) has this text.')), t('sewr.core.dhcp.add_a_vendor_class', 'Add a vendor class'), protect('state', t('sewr.core.dhcp.no_vendor_classes', 'No vendor classes.'))),
	classSection('userclasses', 'userclass', t('sewr.core.dhcp.user_classes', 'User classes'), t('sewr.core.dhcp.user_class', 'User class to match'),
		aside('explain', t('sewr.core.dhcp.explain.user_classes_help', 'Sets a tag on devices whose user class (option 77) has this text.')), t('sewr.core.dhcp.add_a_user_class', 'Add a user class'), protect('state', t('sewr.core.dhcp.no_user_classes', 'No user classes.'))),
	{
		id: 'boots', type: 'boot', title: t('sewr.core.dhcp.boot_entries', 'Network boot (PXE)'), sortable: true, remove: true,
		help: aside('explain', t('sewr.core.dhcp.explain.boot_help', 'The boot file and server dnsmasq sends to devices, all of them or those with a tag.')),
		rowTitle: v => text(v.filename) || t('sewr.core.dhcp.new_boot_entry', 'New boot entry'),
		summary: v => [text(v.servername), text(v.serveraddress), text(v.networkid) && t('sewr.core.dhcp.for_tag', 'For {tag}', { tag: text(v.networkid) })].filter(Boolean).join(' · ') || undefined,
		add: { label: t('sewr.core.dhcp.add_a_boot_entry', 'Add a boot entry') },
		empty: t('sewr.core.dhcp.no_boot_entries', 'No boot entries.'),
		check: checkBoot,
		fields: [
			{ option: 'filename', label: t('sewr.core.dhcp.boot_file', 'Boot file'), type: 'text', validate: bootText, required: true, placeholder: 'pxelinux.0' },
			{ option: 'servername', label: t('sewr.core.dhcp.boot_server_name', 'Server name'), type: 'text', validate: bootText, placeholder: 'nas' },
			{ option: 'serveraddress', label: t('sewr.core.dhcp.boot_server_address', 'Server address'), type: 'text', validate: bootServer, placeholder: '192.168.1.2' },
			{ option: 'dhcp_option', label: t('sewr.core.dhcp.dhcp_options', 'DHCP options'), type: 'list', validate: tagOption, placeholder: 'option:root-path,192.168.1.2:/srv/root' },
			{ option: 'networkid', label: t('sewr.core.dhcp.for_devices_tagged', 'For devices tagged'), type: 'text', validate: matchTag, suggestions: tagSuggestions, help: aside('explain', t('sewr.core.dhcp.explain.for_devices_tagged_help', 'Empty: every device')) },
			{ option: 'force', label: t('sewr.core.dhcp.send_options_unasked', 'Send the tag\'s options unasked'), type: 'flag', default: '0' },
			instanceField(aside('explain', t('sewr.core.dhcp.explain.boot_instance_help', 'The instance that sends it'))),
		],
	},
	{
		id: 'odhcpd', section: 'odhcpd', title: t('sewr.core.dhcp.odhcpd_title', 'odhcpd'),
		help: aside('explain', t('sewr.core.dhcp.explain.odhcpd_help', 'odhcpd serves router advertisements and DHCPv6, and DHCPv4 too where it\'s the main DHCP server.')),
		check: checkOdhcpd, hint: hintOdhcpd,
		fields: [
			{ option: 'maindhcp', label: t('sewr.core.dhcp.maindhcp', 'odhcpd serves DHCPv4 (not dnsmasq)'), type: 'flag', default: '0', help: aside('explain', t('sewr.core.dhcp.explain.maindhcp_help', 'Each interface\'s DHCPv4 service then says where')) },
			{ option: 'leasefile', label: t('sewr.core.dhcp.lease_file', 'Lease file'), type: 'text', validate: path, placeholder: STOCK('/tmp/odhcpd.leases') },
			{ option: 'leasetrigger', label: t('sewr.core.dhcp.lease_trigger', 'Script run on lease changes'), type: 'text', validate: path, placeholder: STOCK('/usr/sbin/odhcpd-update') },
			{ option: 'hostsdir', label: t('sewr.core.dhcp.hosts_dir', 'Host names directory'), type: 'text', validate: path, placeholder: STOCK('/tmp/hosts') },
			{ option: 'piodir', label: t('sewr.core.dhcp.pio_dir', 'Prefix state directory'), type: 'text', validate: path, placeholder: STOCK('/tmp/odhcpd-piodir'), help: aside('explain', t('sewr.core.dhcp.explain.pio_dir_help', 'Where odhcpd keeps the prefixes it announced, to retire stale ones after a restart')) },
			{ option: 'loglevel', label: t('sewr.core.dhcp.log_level', 'Log level'), type: 'select', choices: LOG_LEVELS(), default: '4' },
		],
	},
	{
		id: 'boot6', type: 'boot6', title: t('sewr.core.dhcp.boot6', 'Network boot over IPv6'), sortable: true, remove: true,
		help: aside('explain', t('sewr.core.dhcp.explain.boot6_help', 'The boot file URL odhcpd sends by DHCPv6, by the device\'s architecture; one without is for any other.')),
		rowTitle: v => text(v.url) || t('sewr.core.dhcp.new_boot_entry', 'New boot entry'),
		summary: v => (text(v.arch) ? ARCHES().find(([a]) => a === text(v.arch))?.[1] ?? t('sewr.core.dhcp.arch_n', 'Architecture {arch}', { arch: text(v.arch) }) : t('sewr.core.dhcp.any_arch', 'Any architecture')),
		add: { label: t('sewr.core.dhcp.add_a_boot_entry', 'Add a boot entry') },
		empty: t('sewr.core.dhcp.no_boot_entries', 'No boot entries.'),
		hint: hintBoot6,
		fields: [
			{ option: 'url', label: t('sewr.core.dhcp.boot_url', 'URL'), type: 'text', validate: bootUrl, required: true, placeholder: 'tftp://[fd00::1]/pxe.efi' },
			{ option: 'arch', label: t('sewr.core.dhcp.arch', 'Architecture'), type: 'text', validate: arch, placeholder: t('sewr.core.dhcp.any', 'any'), suggestions: ARCHES().map(([a, l]): Choice => [a, t('sewr.core.dhcp-daemons.arch_choice', '{arch}: {label}', { arch: a, label: l })]) },
		],
	},
];
