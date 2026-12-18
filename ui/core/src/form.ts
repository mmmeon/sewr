// Settings forms as data: a screen lists sections of one UCI config and
// their fields; the web UI renders them, this module validates the values
// and turns an edit into what to stage. Values are UCI's own: a string per
// option, an array for a list, '1'/'0' for a flag.
//
// A form section is one UCI section (by name, or '@type[index]'), or every
// section of a type, as rows that can be added, removed and reordered
// (static leases, local host names). A field can depend on other options
// of its row (LuCI's depends): only then is it shown, validated and
// written. Its choices can come from the rest of the form. A section can
// check a row as a whole: rules across fields (a lease needs a MAC address
// or a name), across rows (no MAC address in two leases) or against more
// the form loads (a DHCP range has to fit its interface's subnet).
//
// Only what changed is written, so only what changed has to be valid: a
// value the router already has (a legacy time zone, 'yes' for a flag) never
// blocks saving the rest of the page. A row that changes, or a new one, has
// to pass its section's check; in it, a field the edit brought on screen
// (its value never was in use: a key after an open network got WPA2) has
// to be valid too.
//
// UCI names anonymous sections by their place in the file, so a name the
// form loaded can mean another section once something before it was added,
// deleted or moved (an apply, a revert, another session). Before staging,
// the sections to change are read again and must still be what was
// loaded; a reload carries the edits over to the sections as they are now.

import { NOT_PLAIN, shownChars, shownLine, toFlag } from './format-value.ts';
import { cidr, isIPv4, isIPv6, maskToPrefix } from './ip.ts';
import type { FocusSpec } from './search.ts';
import { call, uciText as text, uciList, type Ubus, UbusError, UbusStatus, type Uci, type UciChange, type UciSection, type UciValue } from './client.ts';
import type { FormState } from './form-state.ts';
import { demoAnswer } from './errors.ts';
import { perLocale, t } from './i18n.ts';
import { protect } from './locale.ts';

// a textarea's text at most (a button's panel's too), in bytes
export const TEXT_MAX = 32768;
// a call's JSON at most (uhttpd takes at most 64 KiB a request)
export const CALL_MAX = 61440;

export type FieldType = 'text' | 'number' | 'select' | 'flag' | 'list' | 'textarea';

export type Choice = [value: string, label: string];

// undefined if the value is fine, else what's wrong
export type Validator = (s: string) => string | undefined;

export type ValidatorName = keyof typeof validators;

// a row of a section, for checks and choices that look at other rows
export interface RowRef {
	key: string;
	name?: string; // the UCI section; undefined for a row added in this edit
	values: FormValues;
}

// what choices that depend on the form get
export interface ChoiceContext<C = unknown> {
	values: FormValues;              // the row's, as edited
	name?: string;                   // the row's UCI section; undefined for a new row
	before?: FormValues;             // the row as loaded; undefined for a new row
	section(id: string): RowRef[];   // a section's rows, without removed ones
	context?: C;                     // what the form's context loaded, if it could
}

// what another option of the row must be for a field to show: a value, any
// of several ('' = unset or empty; flags as '1'/'0'), or a test
export type DependValue = string | string[] | ((v: UciValue) => boolean);
// every option of one set must match; several sets: any of them
export type Depends = Record<string, DependValue> | Record<string, DependValue>[];

export interface Field<C = any> {
	option: string;      // the UCI option
	label: string;
	type: FieldType;
	help?: string;
	required?: boolean;
	validate?: ValidatorName | Validator; // text, and each entry of a list
	min?: number;             // number
	max?: number;
	// select, or a list of some of them; from the form if a function
	choices?: Choice[] | ((ctx: ChoiceContext<C>) => Choice[]);
	// a select whose choices may be none (they come from the router, which
	// didn't give any: not loaded, failed, not allowed): then a text field,
	// any value typed
	typed?: boolean;
	// text: values offered while typing (e.g. the hosts the router knows),
	// any other value is fine too
	suggestions?: Choice[] | ((ctx: ChoiceContext<C>) => Choice[]);
	// a list of choices: those with the same key exclude each other (a
	// bridge VLAN's port is untagged or tagged, not both): ticking one
	// unticks the others, and two of them are an error
	exclusive?: (choice: string) => string;
	default?: string;         // what the service assumes when the option is unset (a list: entries between spaces)
	// a list: what an emptied list is written as, where unset means the
	// default (odhcpd's ra_flags 'none'); loaded as that alone, it shows empty
	emptyAs?: string;
	// said at the field whenever it shows, edited or not, without blocking
	// (e.g. a value the router has that does nothing)
	note?: (v: UciValue) => string | undefined;
	// text: a button that fills in a value (e.g. a random ULA prefix), or
	// options of the row the router makes up (a key pair: values, by
	// option; FormState's generate() asks and sets them). offered: whether
	// the session may (no button otherwise)
	generate?: ({ label: string; value: () => string } | { label: string; values: (ubus: Ubus, row: FormValues) => Promise<FormValues> })
		& { offered?: (context?: C) => boolean };
	// shown read-only, worked out by the router from another option of the
	// row (a WireGuard public key from the private key) once that one is
	// valid; never loaded or written (its option starts with a dot).
	// FormState asks once per value and keeps the answer: the value a row
	// was loaded with at once, an edited one once it has stayed the same
	// for settle ms (0 by default). offered: whether the session may (the
	// field isn't shown otherwise)
	derive?: { from: string; value: (ubus: Ubus, from: string) => Promise<string>; offered?: (context?: C) => boolean; settle?: number };
	placeholder?: string;
	// another option that follows this one's value through a table, e.g.
	// system's timezone (POSIX TZ string) from zonename
	derived?: { option: string; map: Record<string, string> };
	// older names of a choice, shown as the current one (e.g. time zones
	// tzdata renamed); the option keeps the old name until it's changed
	aliases?: Record<string, string>;
	// the same value under a second option, where the readers of a config
	// differ: read from either (this one first), written to both
	alias?: string;
	// shown (and validated, written) only while the row's other options
	// match; while hidden, an edit to it isn't written and the option keeps
	// what the router has
	depends?: Depends;
	// also only while this says so, from what the form knows besides the
	// row (e.g. what the router's build has); not shown, it stays as it is
	offered?: (ctx: Pick<ChoiceContext<C>, 'values' | 'before' | 'context'>) => boolean;
	// an edit that hides the field (it showed as loaded) removes the option,
	// e.g. a Wi-Fi key once the network is open: no stale secret stays
	// behind. Hidden as loaded too, it's left alone.
	clearWhenHidden?: boolean;
	// removes the option once this holds, hidden as loaded too (a value kept
	// under an older name, which nothing showed)
	clearWhen?: (before: FormValues, after: FormValues) => boolean;
	// shown masked until asked (a password)
	secret?: boolean;
	// a textarea: a file read into it too (the web's picker, the terminal's
	// path), as bytes (binary: its base64 the text)
	file?: boolean;
	binary?: boolean;
	// text taken as typed: no trimming when compared, checked or written
	// (spaces count in a Wi-Fi password or network name)
	raw?: boolean;
	// a value the router has that means something else here, as the field
	// shows it (e.g. a WEP key slot number in the key option: '')
	loadAs?: (v: string) => string;
	// loaded for row titles and checks, never shown, and written only for a
	// new row (its section's add values: e.g. the type a filter needs)
	hidden?: boolean;
	// set when a row is added, read-only after (e.g. a device name others
	// refer to in ways the form can't follow)
	fixed?: boolean;
	// a new row writes it while it shows, at its default too (what LuCI
	// writes when it sets a row up, where unset means another thing to
	// another reader); not offered, it still writes what the row was given
	writeOnAdd?: boolean;
	// a reference to another row that follows it when that row is renamed
	// (a firewall rule's zone): written whenever its value changes, also
	// hidden, fixed or locked (the section's onChange is what changes it then)
	tracked?: boolean;
	// shown in a group of the row's fields the clients can fold away (a
	// firewall rule's logging, its rarer matches): field-groups.ts
	group?: FieldGroup;
}

// a group of a row's fields: its id (the same object in each field of it)
// and its label
export interface FieldGroup {
	id: string;
	label: string;
}

// a field as a row shows it: its choices worked out, with a value the row
// has that isn't one of them
export type ShownField = Omit<Field, 'choices' | 'suggestions'> & { choices?: Choice[]; suggestions?: Choice[]; readOnly?: boolean };

// what a section's check gets besides the row's values
export interface CheckContext<C = unknown> {
	rows: FormValues[];  // the section's rows as edited, without removed ones
	index: number;       // this row's, in rows
	before?: FormValues; // the row as loaded; undefined for a new row
	// what Save would stage for the row (an existing one; undefined for a
	// new row, whose values are all new): the options it changes
	changed?: FormValues;
	section(id: string): RowRef[]; // a section's rows, likewise
	context?: C;
}

// A section's rows (CheckContext.rows) by the keys each has (keys: a row's,
// e.g. its MAC addresses): the rows' positions for each key, in order. For a
// check that looks for its own values on other rows: a look-up instead of a
// scan of every row, for each row checked. The rows checkForm gives every
// check are one frozen list: indexed once for all of them.
const rowIndexes = new WeakMap<readonly FormValues[], Map<(v: FormValues) => string[], Map<string, number[]>>>();
export function rowsBy(rows: readonly FormValues[], keys: (v: FormValues) => string[]): Map<string, number[]> {
	const byKeys = Object.isFrozen(rows) ? rowIndexes.get(rows) ?? new Map() : undefined;
	const known = byKeys?.get(keys);
	if (known) return known;
	const out = new Map<string, number[]>();
	rows.forEach((v, j) => {
		for (const k of keys(v)) {
			const at = out.get(k);
			if (!at) out.set(k, [j]);
			else if (at[at.length - 1] !== j) at.push(j);
		}
	});
	if (byKeys) {
		byKeys.set(keys, out);
		rowIndexes.set(rows, byKeys);
	}
	return out;
}

interface SectionBase<C> {
	title: string;
	id?: string;   // for checks and choices of other sections
	help?: string;
	fields: Field<C>[];
	// rules for a row as a whole, with the values as edited: errors by
	// option (shown at that field). Only rows that change are checked.
	check?: (values: FormValues, ctx: CheckContext<C>) => FormErrors;
	// like check, but only said at the field: Save goes ahead (e.g. a value
	// the service takes but that likely doesn't do what was meant)
	hint?: (values: FormValues, ctx: CheckContext<C>) => FormErrors;
	// fields a value of one of the row's options brings (a protocol's own,
	// by an interface's proto): see rowFields and variantSwitch
	variants?: Variants<C>;
}

// A row's fields that come with the value of one of its options, each its
// own, as LuCI's protocols' are: shown only while the row has that value,
// whatever another value's fields name the same option (static's ipaddr is
// a list of addresses, a tunnel's one endpoint). The row's values are
// those of the fields it shows; a field of another value keeps what it had,
// held by (value, option), for a switch back.
export interface Variants<C = unknown> {
	option: string;                  // whose value brings them (proto)
	// the value's key in fields, where it isn't the value itself (a child
	// list's rows by their type's protocol: wireguard_wg0's are wireguard's)
	key?: (value: string) => string;
	// the section's field they're shown after (by value: static's before
	// the routed prefixes, the others' after them, as LuCI's form has them)
	after: (value: string) => string;
	fields: Map<string, Field<C>[]>; // by value, in the order Save stages them
}

export interface SingleSection<C = unknown> extends SectionBase<C> {
	section: string; // a name, or '@type[index]' for an anonymous one
}

// a repeated section's rows in columns: the title's heading, and each
// column's heading and cell (none: empty)
export interface RowColumns<C = unknown> {
	title: string;
	cells: { header: string; cell: (values: FormValues, context?: C, name?: string) => string | undefined }[];
}

// every section of a type, in file order
export interface RepeatedSection<C = unknown> extends SectionBase<C> {
	type: string;
	// rows of every type this takes (WireGuard peers: wireguard_<interface>),
	// not only of type: the row's type is its TYPE value (a hidden field
	// loads it; a new row has it from its add values, or type)
	types?: (type: string) => boolean;
	filter?: (s: UciSection) => boolean; // only some of them
	// rows that belong to a row of another section (a WireGuard
	// interface's peers): a client shows them in that row (open) and not
	// on their own, adds one there with add's values (none: not now, why)
	parent?: {
		section: string;
		of: (values: FormValues, parent: RowRef) => boolean;
		add: (parent: RowRef) => FormValues | string;
		shown?: (parent: RowRef) => boolean; // shown in it at all (as edited)
		// a row its parent, as edited, doesn't show now (parents: the rows not
		// removed): kept for when it does, but neither checked nor staged
		// (a removed row isn't: a delete is staged whatever shows)
		held?: (values: FormValues, parents: RowRef[]) => RowRef | undefined;
		// what's said at the parent's field of a held row with unsaved work
		heldHint?: (values: FormValues) => { option: string; text: string } | undefined;
		// how it's shown in that row, where that differs by parent (a
		// protocol's child list: its title, help, add and remove)
		view?: (parent: RowRef) => Pick<RepeatedSection<C>, 'title' | 'help' | 'empty' | 'add' | 'remove' | 'sortable'>;
	};
	// name: the UCI section, if it has one (not in every message); a new
	// row of a named section has the name it's given in values[NAME];
	// anonymous: the section is (its name is only UCI's cfgXXXXXX)
	rowTitle: (values: FormValues, name?: string, anonymous?: boolean) => string;
	// a closed row's line after its title
	summary?: (values: FormValues, context?: C, name?: string) => string | undefined;
	// the rows as a table, where a client lays them out so (the terminal):
	// the title's heading, then a column a cell, in place of the summary
	columns?: RowColumns<C>;
	// rows can be added; what a new one starts with (from the form's context if a function)
	// (note: why none can be, then, in place of the button)
	add?: { label: string; values?: FormValues | ((context?: C) => FormValues); note?: (context?: C) => string | undefined };
	// new rows are named sections (network interfaces): a new row asks for
	// its name (required, UCI's letters, digits and _, not another row's;
	// validate: more rules), which can't change once it's added
	// (a function: by the row, where rows of several kinds share the section)
	named?: Named<C> | ((values: FormValues) => Named<C> | undefined);
	remove?: boolean;
	// what removing a row, and taking it back, does besides (a firewall
	// zone takes its forwardings along): called by FormState's remove() and
	// restore() instead, whose own remove() and restore() inside are the plain ones
	onRemove?: (form: FormState<C>, row: number) => void;
	onRestore?: (form: FormState<C>, row: number) => void;
	// after FormState's change() of a row's option (was: its value before),
	// e.g. a zone's rename taking the rules that name it along; its own
	// change() calls are the plain ones
	onChange?: (form: FormState<C>, row: number, option: string, was: UciValue | undefined) => void;
	// what a removed row leaves behind (e.g. other configs that refer to
	// it), said while it's marked for removal (values: the row's, as loaded)
	removeNote?: (name: string, context?: C, values?: FormValues) => string | undefined;
	// why a row can't be removed (e.g. an interface still runs on a
	// bridge): said while it's marked for removal, and Save refuses.
	// values: as loaded; ctx: the rows as edited, without removed ones
	checkRemove?: (name: string, values: FormValues, ctx: CheckContext<C>) => string | undefined;
	sortable?: boolean;
	empty?: string; // shown when there are none
	// an existing row with more than the form shows (options as UCI has
	// them): why it's read-only, and the fields that stay editable (e.g.
	// a firewall rule matching ICMP types: only on/off). Its other options
	// are never written.
	locked?: (options: Record<string, UciValue>, name: string) => Lock | undefined;
}

export interface Named<C = unknown> {
	label: string;
	help?: string;
	placeholder?: string;
	validate?: (name: string, ctx: CheckContext<C>) => string | undefined;
	// the names to pick from (a select), where they're known (a DHCP
	// server's: interfaces without one)
	choices?: Field<C>['choices'];
}

// a row's named, if it's one of the section's that have names
export const namedOf = <C,>(s: RepeatedSection<C>, values: FormValues): Named<C> | undefined => (typeof s.named === 'function' ? s.named(values) : s.named);

export interface Lock {
	reason: string;
	editable?: string[]; // options
}

export type FormSection<C = unknown> = SingleSection<C> | RepeatedSection<C>;

export const isRepeated = <C>(s: FormSection<C>): s is RepeatedSection<C> => 'type' in s;

// where a new row of a named section keeps the name it's given (no UCI
// option has a dot)
export const NAME = '.name';
// where a row of a section with types keeps its UCI type
export const TYPE = '.type';

// whether a section (as UCI has it) is one of a repeated section's
const ofType = (s: RepeatedSection<any>, type: string) => (s.types ? s.types(type) : type === s.type);

// The fields a row has: the section's, with those its variants' option's
// value brings after its `after`; one of these for an option the section has
// takes that field's place. Another value brings none.
export function rowFields<C>(s: FormSection<C>, values: Record<string, unknown> | undefined): Field<C>[] {
	const v = s.variants;
	const value = v ? variantKey(v, text(values?.[v.option] as UciValue | undefined)) : '';
	const own = v?.fields.get(value) ?? [];
	if (!own.length) return s.fields;
	const mine = new Set(own.map(f => f.option));
	const at = s.fields.findIndex(f => f.option === v!.after(value)) + 1;
	return [...s.fields.slice(0, at).filter(f => !mine.has(f.option)), ...own, ...s.fields.slice(at).filter(f => !mine.has(f.option))];
}

// the options of every field a section may show, in the order Save
// stages them: each value's fields after their place, in Variants.fields' order
function stageOrder(s: FormSection<any>): string[] {
	const out = s.fields.map(f => f.option);
	const placed = new Map<string, number>(); // fields put after a field so far
	for (const [value, fields] of s.variants?.fields ?? []) {
		const after = s.variants!.after(value);
		const at = out.indexOf(after) + 1 + (placed.get(after) ?? 0);
		out.splice(at, 0, ...fields.map(f => f.option));
		placed.set(after, (placed.get(after) ?? 0) + fields.length);
	}
	return out;
}

// every field a section may show, whatever a row's values
export const allFields = <C>(s: FormSection<C>): Field<C>[] => [...s.fields, ...[...s.variants?.fields.values() ?? []].flat()];

// which of a form's sections a focus names (-1: none; search.ts' parseFocus).
// Sections may share a uci section (System's General and Logging): with an
// option, the one that has it, else the first.
export function focusSection(def: FormDef<any>, f: FocusSpec): number {
	if (def.config !== f.config) return -1;
	const named = (s: FormSection<any>) => (isRepeated(s) ? `@${s.type}` : s.section) === f.section;
	const first = def.sections.findIndex(named);
	if (first < 0 || !f.option) return first;
	const i = def.sections.findIndex(s => named(s) && allFields(s).some(x => x.option === f.option));
	return i >= 0 ? i : first;
}

// a value's key in a section's variants
const variantKey = (v: Variants<any>, value: string) => (v.key ? v.key(value) : value);

// who holds a row's option: the variant value whose own field it is, else
// the section ('')
const holder = (v: Variants<any>, value: string, option: string) => (v.fields.get(variantKey(v, value))?.some(f => f.option === option) ? variantKey(v, value) : '');

export interface FormDef<C = unknown> {
	config: string;
	sections: FormSection<C>[];
	// more for the checks and choices, loaded with the form (e.g. subnets
	// from another config), or once its sections are in (what the radios
	// answer: sections); a failure only leaves them without it
	context?: (uci: Uci, sections: Promise<LoadedSection[]>) => Promise<C>;
	// edits were carried over a load: what they imply of the rows as loaded
	// now (its calls are the plain ones, as in onRemove)
	onCarried?: (form: FormState<C>) => void;
	// what's asked before a Save stages these edits (one that can cut this
	// page off): each section's first row as edited and as loaded. Save
	// goes ahead only given its token back (FormState.save).
	ask?: (rows: (FormValues | undefined)[], before: (FormValues | undefined)[], context: C | undefined) => SaveQuestion | undefined;
}

// a question before a Save (FormDef.ask): the clients' confirmation, and
// the token that says what was asked (the values it's about)
export interface SaveQuestion {
	label: string;
	ask: string;
	detail: string;
	strong: boolean;
	token: string;
}

export type FormValues = Record<string, UciValue>; // by option, one section
export type FormErrors = Record<string, string>;   // by option

// --- validators

// RFC 1123 host names; underscores too, as OpenWrt's own validation allows.
// Like LuCI's, dotted names need a non-digit, so 999.1.1.1 or 1.2.3 (a
// mistyped address) isn't a name. fqdn: a trailing dot is allowed.
export function isHostname(s: string, fqdn = false): boolean {
	if (s.length === 0 || s.length > 253) return false;
	const name = fqdn ? s.replace(/\.$/, '') : s;
	if (name.includes('.') && /^[\d.]+$/.test(name)) return false;
	return name.split('.').every(l => /^[a-zA-Z0-9_]([a-zA-Z0-9_-]{0,61}[a-zA-Z0-9_])?$/.test(l));
}

// no leading zeros: 080 is a typo, not port 80
export const isPort = (s: string) => /^[1-9]\d{0,4}$/.test(s) && Number(s) <= 65535;

export const rule = (ok: (s: string) => boolean, message: string | (() => string)): Validator => s => (ok(s) ? undefined : typeof message === 'function' ? message() : message);

export const validators = perLocale(() => ({
	ipv4: rule(isIPv4, t('sewr.core.form.not_an_ipv4_address_e', 'Not an IPv4 address (e.g. 192.168.1.1)')),
	ipv6: rule(isIPv6, t('sewr.core.form.not_an_ipv6_address_e', 'Not an IPv6 address (e.g. fd00::1)')),
	ipaddr: rule(s => isIPv4(s) || isIPv6(s), t('sewr.core.form.not_an_ip_address', 'Not an IP address')),
	cidr4: rule(s => cidr(s, isIPv4, 32), t('sewr.core.form.not_an_ipv4_network_e', 'Not an IPv4 network (e.g. 192.168.1.0/24)')),
	cidr6: rule(s => cidr(s, isIPv6, 128), t('sewr.core.form.not_an_ipv6_prefix_e', 'Not an IPv6 prefix (e.g. fd00::/64)')),
	cidr: rule(s => cidr(s, isIPv4, 32) || cidr(s, isIPv6, 128), t('sewr.core.form.not_a_network_in_cidr', 'Not a network in CIDR notation (e.g. 192.168.1.0/24)')),
	netmask: rule(s => maskToPrefix(s) !== undefined, t('sewr.core.form.not_a_netmask_e_g', 'Not a netmask (e.g. 255.255.255.0)')),
	// a Linux network device's name (a veth's peer)
	netdev: rule(s => /^[^\s/:]{1,15}$/.test(s), t('sewr.core.form.at_most_15_characters_without', 'At most 15 characters, without spaces, / or :')),
	mac: rule(s => /^[0-9a-fA-F]{2}(:[0-9a-fA-F]{2}){5}$/.test(s), t('sewr.core.form.not_a_mac_address_e', 'Not a MAC address (e.g. 00:11:22:33:44:55)')),
	port: rule(isPort, t('sewr.core.form.not_a_port', 'Not a port (1–65535)')),
	portrange: rule(s => {
		const m = s.match(/^(\d+)(?:[-:](\d+))?$/);
		return !!m && isPort(m[1]) && (m[2] === undefined || (isPort(m[2]) && Number(m[1]) <= Number(m[2])));
	}, t('sewr.core.form.not_a_port_or_port', 'Not a port or port range (e.g. 80 or 8000-8080)')),
	hostname: rule(isHostname, t('sewr.core.form.not_a_valid_host_name', 'Not a valid host name (letters, digits, hyphens; dots between labels)')),
	host: rule(s => isHostname(s, true) || isIPv4(s) || isIPv6(s), t('sewr.core.form.not_a_host', 'Not a host name or IP address')),
	// a UCI section name
	uciname: rule(s => /^[A-Za-z0-9_]+$/.test(s), t('sewr.core.form.only_letters_digits_and', 'Only letters, digits and _')),
	// an http(s) URL with a host, no spaces
	url: rule(s => /^https?:\/\/[^\s\/?#]+([\/?#]\S*)?$/.test(s), t('sewr.core.form.not_a_http_s_url', 'Not a http(s) URL (e.g. https://example.net/path)')),
	// an absolute file path, not a directory (no / at the end)
	abspath: rule(s => /^\/[^\t\n]*[^\/\t\n]$/.test(s) && !s.split('/').some(p => p === '..'), t('sewr.core.form.not_an_absolute_file_path', 'Not an absolute file path (e.g. /var/lib/name)')),
	// an address or a network, IPv4 or IPv6 (a tunnel's addresses, its allowed IPs)
	ipprefix: rule(s => isIPv4(s) || isIPv6(s) || cidr(s, isIPv4, 32) || cidr(s, isIPv6, 128), t('sewr.core.form.not_an_address_or_prefix', 'Not an address or prefix (e.g. 10.0.0.1/24)')),
	// a firewall mark: 0x and up to 8 hex digits
	mark: rule(s => /^0x[0-9a-fA-F]{1,8}$/.test(s), t('sewr.core.form.a_hexadecimal_mark_e_g', 'A hexadecimal mark, e.g. 0x1f')),
	// 32 bytes as base64 (a WireGuard key): 44 characters ending in =, the
	// one before it of the 16 that leave the padding bits zero
	key32: rule(s => /^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/.test(s), t('sewr.core.form.not_a_key_44_characters', 'Not a key (44 characters of base64, ending in =)')),
} satisfies Record<string, Validator>));

// --- values and fields

function matches(v: UciValue | undefined, want: DependValue): boolean {
	if (typeof want === 'function') return want(v ?? '');
	const s = Array.isArray(v) ? v.join(' ') : (v ?? '').trim();
	return (Array.isArray(want) ? want : [want]).includes(s);
}

// whether a field is on screen for a row with these values
export function shown(f: Field, values: FormValues): boolean {
	if (f.hidden) return false;
	if (!f.depends) return true;
	const sets = Array.isArray(f.depends) ? f.depends : [f.depends];
	return sets.some(set => Object.entries(set).every(([o, want]) => matches(values[o], want)));
}

const validatorOf = (f: Pick<Field, 'validate'>): Validator | undefined =>
	typeof f.validate === 'string' ? validators[f.validate] : f.validate;

// one entry of a list as it's checked and written: trimmed (a list is
// never raw); an empty one is dropped
export const normalizeEntry = (item: string) => item.trim();

// one entry of a list, trimmed and not empty
export const validateItem = (f: Pick<Field, 'validate'>, item: string) => validatorOf(f)?.(item);

// before: the value as loaded. A select or flag value the router has that
// isn't one of the choices is only wrong once the user picks something else
// that isn't either. Choices given as a function aren't checked here: see
// shownFields.
export function validateField(f: Field | ShownField, v: UciValue | undefined, before?: UciValue): string | undefined {
	const choices = Array.isArray(f.choices) ? f.choices : undefined;
	if (f.type === 'list') {
		// empty entries are dropped when staged
		const items = uciList(v).map(normalizeEntry).filter(Boolean);
		if (f.required && items.length === 0) return t('sewr.core.common.add_an_entry', 'Add at least one entry');
		const had = uciList(before);
		if (f.exclusive) {
			const by = new Map<string, string>();
			for (const item of items) {
				const k = f.exclusive(item), other = by.get(k);
				if (other !== undefined) return t('sewr.core.form.only_one_of', '“{first}” and “{second}”: only one of them', { first: other, second: item });
				by.set(k, item);
			}
		}
		for (const item of items) {
			if (choices && !had.includes(item) && !choices.some(([c]) => c === item)) return t('sewr.core.form.not_a_choice', '“{item}”: Not one of the choices', { item });
			const err = validateItem(f, item);
			if (err) return `“${item}”: ${err}`;
		}
		return undefined;
	}
	const trim = (x: string) => (f.raw ? x : x.trim());
	const s = typeof v === 'string' ? trim(v) : '';
	if (s === '') return f.required && f.type !== 'flag' ? t('sewr.core.common.required', 'Required') : undefined;
	const unchanged = typeof before === 'string' && s === trim(before);
	switch (f.type) {
		case 'number': {
			// no leading zeros: the init scripts' shell arithmetic reads 0100 as octal
			if (!/^-?(0|[1-9]\d*)$/.test(s)) return t('sewr.core.form.not_a_whole_number', 'Not a whole number');
			const n = Number(s);
			if (f.min !== undefined && n < f.min) return t('sewr.core.form.at_least', 'At least {min}', { min: f.min });
			if (f.max !== undefined && n > f.max) return t('sewr.core.form.at_most', 'At most {max}', { max: f.max });
			return undefined;
		}
		case 'select':
			// none to offer: typed (Field.typed), as text
			if (f.typed && !choices?.length) return validatorOf(f)?.(s);
			return choices && !unchanged && !choices.some(([c]) => c === s) ? t('sewr.core.form.not_one_of_the_choices', 'Not one of the choices') : undefined;
		case 'flag':
			return s === '0' || s === '1' || unchanged ? undefined : t('sewr.core.form.not_on_or_off', 'Not on or off');
		case 'textarea':
			if (unchanged) return undefined;
			if (new TextEncoder().encode(s).length > TEXT_MAX) return t('sewr.core.common.longer_than_kib', 'Longer than {kib} KiB', { kib: TEXT_MAX / 1024 });
			return shownChars(s) ? undefined : t('sewr.core.common.not_plain_text', 'Not plain text (it has control characters)');
		default:
			return validatorOf(f)?.(s);
	}
}

// The fields a row shows, with their choices worked out. A value the row
// has (as loaded or as edited) that isn't a choice is one too, so it shows
// as it is; it's only valid while unchanged.
export function shownFields<C>(fields: Field<C>[], values: FormValues, before: FormValues | undefined, ctx: Omit<ChoiceContext<C>, 'values' | 'before'>): {
	fields: ShownField[]; // for the screen
	check: ShownField[];  // for validation: the choices as given
} {
	const out: ShownField[] = [], check: ShownField[] = [];
	for (const f0 of fields) {
		if (!shown(f0, values) || (f0.derive?.offered && !f0.derive.offered(ctx.context)) || (f0.offered && !f0.offered({ ...ctx, values, before }))) continue;
		// a generate the session may not ask for isn't offered
		const f = f0.generate?.offered && !f0.generate.offered(ctx.context) ? { ...f0, generate: undefined } : f0;
		const choices = typeof f.choices === 'function' ? f.choices({ ...ctx, values, before }) : f.choices;
		const suggestions = typeof f.suggestions === 'function' ? f.suggestions({ ...ctx, values, before }) : f.suggestions;
		// a select with no choices to offer, typed in instead (Field.typed)
		const field = f.typed && f.type === 'select' && !choices?.length ? { ...f, type: 'text' as const, choices: undefined, suggestions }
			: typeof f.choices !== 'function' && typeof f.suggestions !== 'function' ? fixedShown(f) : { ...f, choices, suggestions };
		check.push(field);
		const offered = field.choices;
		if (!offered) {
			out.push(field);
			continue;
		}
		const extra = [...uciList(before?.[f.option]), ...uciList(values[f.option])]
			.map(x => x.trim()).filter((x, i, all) => x && all.indexOf(x) === i && !offered.some(([c]) => c === x));
		// what the router has, drawn as it is
		out.push({ ...field, choices: [...offered, ...extra.map((x): Choice => [x, shownLine(x) ? x : NOT_PLAIN()])] });
	}
	return { fields: out, check };
}

// A field whose choices and suggestions are given as they are, as a row
// shows it: the same for every row, so made once a field rather than
// once a row and keystroke (nothing changes a shown field after).
const shownOnce = new WeakMap<Field<any>, ShownField>();
function fixedShown(f: Field<any>): ShownField {
	let s = shownOnce.get(f);
	if (!s) shownOnce.set(f, s = { ...f, choices: f.choices as Choice[] | undefined, suggestions: f.suggestions as Choice[] | undefined });
	return s;
}

// the form's values for a section as loaded: lists as arrays, flags as
// '1'/'0', old names of choices as the current ones, unset options as
// their default (or empty). No section: a new row's values.
export function sectionValues(fields: Field[], s: Record<string, unknown> | undefined): FormValues {
	const out: FormValues = {};
	for (const f of fields) {
		const v = (s?.[f.option] ?? (f.alias ? s?.[f.alias] : undefined)) as UciValue | undefined;
		if (f.type === 'list') {
			const items = typeof v === 'string' || Array.isArray(v) ? uciList(v) : uciList(f.default);
			out[f.option] = f.emptyAs !== undefined && items.length === 1 && items[0] === f.emptyAs ? [] : items;
			continue;
		}
		let str = typeof v === 'string' ? v : Array.isArray(v) ? v.join(' ') : f.default ?? (f.type === 'flag' ? '0' : '');
		if (f.type === 'flag') str = toFlag(str);
		if (f.loadAs) str = f.loadAs(str);
		out[f.option] = f.aliases?.[str] ?? str;
	}
	return out;
}

// raw: a string as it is (Field.raw)
function normalize(v: UciValue | undefined, raw = false): UciValue {
	if (Array.isArray(v)) return v.map(normalizeEntry).filter(Boolean);
	return raw ? v ?? '' : (v ?? '').trim();
}

function sameValue(a: UciValue, b: UciValue): boolean {
	if (Array.isArray(a) || Array.isArray(b)) {
		const x = uciList(a), y = uciList(b);
		return x.length === y.length && x.every((v, i) => v === y[i]);
	}
	return a === b;
}

const same = (a: UciValue | undefined, b: UciValue | undefined, raw = false) => sameValue(normalize(a, raw), normalize(b, raw));
const sameRow = (fields: Field[], a: FormValues, b: FormValues) => fields.every(f => same(a[f.option], b[f.option], f.raw));

// The options to stage: those of the fields on screen whose value differs
// from the loaded one, trimmed (unless raw), empty ones as '' (Uci.set removes them). A
// value equal to the default that was unset before stays unset. A field
// to clear when hidden that the edit hid: '' if the option had a value
// (not the default an unset one shows: rpcd refuses to delete what isn't
// there).
export function changedValues(fields: Field[], before: FormValues, after: FormValues): FormValues {
	const out: FormValues = {};
	for (const f of fields) {
		if (!shown(f, after) && !f.tracked) {
			if (((f.clearWhenHidden && shown(f, before)) || f.clearWhen?.(before, after)) && uciList(normalize(before[f.option])).length
				&& !same(before[f.option], sectionValues([f], undefined)[f.option], f.raw)) {
				out[f.option] = '';
				if (f.alias) out[f.alias] = '';
			}
			continue;
		}
		const a = normalize(after[f.option], f.raw);
		if (sameValue(normalize(before[f.option], f.raw), a)) continue;
		out[f.option] = f.emptyAs !== undefined && Array.isArray(a) && !a.length ? [f.emptyAs] : a;
		if (f.alias) out[f.alias] = a;
		if (f.derived && typeof a === 'string') out[f.derived.option] = f.derived.map[a] ?? '';
	}
	return out;
}

// what `uci add` gets for a new row: what differs from an unset option,
// its hidden values (from the section's add values) and those it writes
// on add (writeOnAdd) as they show, without empty ones
function addedValues(fields: Field[], values: FormValues): FormValues {
	const out = changedValues(fields, sectionValues(fields, undefined), values);
	const unset = sectionValues(fields, undefined);
	for (const f of fields) {
		if ((f.hidden && !same(values[f.option], unset[f.option], f.raw)) || (f.writeOnAdd && shown(f, values) && !(f.option in out)))
			out[f.option] = normalize(values[f.option], f.raw);
	}
	return Object.fromEntries(Object.entries(out).filter(([, v]) => uciList(v).length > 0));
}

// --- loading, editing and staging a form

export interface LoadedRow {
	name: string; // the UCI section
	values: FormValues;
	raw: RawSection;
}

// a section as UCI has it, to tell this session's own changes from others'
export interface RawSection {
	name: string;
	type: string;
	anonymous: boolean;
	options: Record<string, UciValue>;
}

export const rawOf = (u: UciSection): RawSection => ({
	name: u['.name'], type: u['.type'], anonymous: u['.anonymous'],
	options: Object.fromEntries(Object.entries(u).filter(([k]) => !k.startsWith('.'))) as Record<string, UciValue>,
});

// a section's rows as loaded: one section has one, or none if it doesn't
// exist; missing: the config itself isn't there (no /etc/config/NAME), or
// 'demo': sewr --demo has no recording of it
export interface LoadedSection {
	rows: LoadedRow[];
	missing?: true | 'demo';
}

// a row being edited
export interface EditRow {
	key: string;       // stays with the row while editing (and across a rebase): at first the section's name, or new:N
	name?: string;     // the UCI section; undefined: added in this edit
	values: FormValues;
	removed?: boolean; // an existing section to delete on Save
	anonymous?: true;  // an existing section without a name of its own
	// the values of fields of other variant values (Variants), by value
	// ('': the section's own a variant's field took the place of)
	held?: Map<string, FormValues>;
}

// A row switched to another value of its section's variants option (a
// protocol switch). The fields it showed keep their values, held by
// (value, option); each field it shows now takes the value its option had
// (not an empty one) when it's of the same type and passes as a new value
// would (passes: no pass for being the value loaded; never a secret's
// into a field that isn't one), else what it held from before, else
// what the file has (file: the section's options as loaded) when no
// field of a value the row had in this edit showed the option (each value
// it left, the loaded one too, holds its fields'), else its default. A section's field stays as it is, unless a variant's took
// its place before or does now (then it's held by '' likewise).
export function variantSwitch<C>(s: FormSection<C>, r: EditRow, value: UciValue, passes: (f: Field<C>, v: UciValue) => boolean,
	file?: Record<string, UciValue>): EditRow {
	const v = s.variants!;
	const from = text(r.values[v.option]), to = text(value);
	const values: FormValues = { ...r.values, [v.option]: value };
	if (from === to) return { ...r, values };
	const was = rowFields(s, r.values), now = rowFields(s, values);
	const held = new Map(r.held);
	for (const o of new Set([...was, ...now].map(f => f.option))) {
		const a = was.find(f => f.option === o), b = now.find(f => f.option === o);
		const ha = holder(v, from, o), hb = holder(v, to, o);
		if (o === v.option || (a && b && !ha && !hb)) continue;
		if (a && o in r.values) held.set(ha, { ...held.get(ha), [o]: r.values[o] });
		if (!b) delete values[o];
		else values[o] = a && a.type === b.type && (!a.secret || !!b.secret) && uciList(r.values[o]).some(x => x.trim()) && passes(b, r.values[o]) ? r.values[o]
			: held.get(hb)?.[o] ?? sectionValues([b], !a && file && o in file && ![...held.values()].some(h => o in h) ? file : undefined)[o];
	}
	return { ...r, values, held };
}

export const editRows = (loaded: LoadedSection[]): EditRow[][] =>
	loaded.map(s => s.rows.map(r => ({ key: r.name, name: r.name, values: { ...r.values }, ...(r.raw.anonymous ? { anonymous: true as const } : {}) })));

const byIndex = (a: UciSection, b: UciSection) => (a['.index'] ?? 0) - (b['.index'] ?? 0);

// some sections of the form, staged changes included, in one request; with
// changes, also this session's staged changes to the config (none if the
// session may not list them)
async function fetchSections(uci: Uci, def: FormDef<any>, which: number[], changes = false): Promise<{ sections: LoadedSection[]; staged: UciChange[] }> {
	const replies = await uci.ubus.batch<any>([
		...which.map(i => {
			const s = def.sections[i];
			return call('uci', 'get', isRepeated(s) ? { config: def.config, ...(s.types ? {} : { type: s.type }) } : { config: def.config, section: s.section });
		}),
		...(changes ? [call('uci', 'changes')] : []),
	]);
	const sections = which.map((i, j): LoadedSection => {
		const r = replies[j];
		// rpcd answers NOT_FOUND only for a config that isn't there (a missing
		// section is an empty answer): none of its sections, e.g. no
		// /etc/config/wireless on a router without Wi-Fi
		if (!r.ok && r.error.hasStatus(UbusStatus.NOT_FOUND)) return { rows: [], missing: true };
		if (!r.ok && demoAnswer(r.error) === 'missing') return { rows: [], missing: 'demo' };
		if (!r.ok) throw r.error;
		const s = def.sections[i];
		const values: UciSection | Record<string, UciSection> | undefined = r.data?.values;
		const found = !values ? []
			: isRepeated(s) ? Object.values(values as Record<string, UciSection>).sort(byIndex).filter(u => ofType(s, u['.type']) && (!s.filter || s.filter(u)))
			: [values as UciSection];
		return { rows: found.map(u => ({ name: u['.name'], values: sectionValues(rowFields(s, u), u), raw: rawOf(u) })) };
	});
	const c = replies[which.length];
	return { sections, staged: changes && c.ok ? c.data?.changes?.[def.config] ?? [] : [] };
}

// every section of the form, in one request
export const loadForm = async (uci: Uci, def: FormDef<any>) => (await fetchSections(uci, def, def.sections.map((_, i) => i))).sections;

// every section of the form and this session's staged changes to its
// config, in one request
export const loadFormStaged = (uci: Uci, def: FormDef<any>) => fetchSections(uci, def, def.sections.map((_, i) => i), true);

// what Save stages for one form section
export interface SectionChanges {
	set: { name: string; values: FormValues }[]; // changed options of existing sections
	add: { key: string; values: FormValues; name?: string; type?: string }[];  // new sections, in their order (name: a named one's; type: of a section with types)
	remove: string[];                            // sections to delete
	order?: string[];                            // the rows (names; keys of new ones), if they were moved
}

// an existing row's lock (see RepeatedSection.locked)
export function lockOf(s: FormSection<any>, row: LoadedRow | undefined): Lock | undefined {
	return row && isRepeated(s) ? s.locked?.(row.raw.options, row.name) : undefined;
}

// options that are never written: the row's type, what the router works out
const stored = (f: Field) => !f.option.startsWith('.') && !f.derive;

// the fields Save may write for an existing row: not fixed, not locked
// (a tracked one whatever: only a rename changes it there)
const writable = (fields: Field[], lock?: Lock) => fields.filter(f => stored(f) && (f.tracked || (!f.fixed && (!lock || !!lock.editable?.includes(f.option)))));

// a section's rows as loaded, by name (the first of a name, as find has it):
// looked up once a row, so a form of many rows isn't a scan for each
function loadedByName(s: LoadedSection): Map<string, LoadedRow> {
	const out = new Map<string, LoadedRow>();
	for (const r of s.rows) if (!out.has(r.name)) out.set(r.name, r);
	return out;
}

export const noChanges = (c: SectionChanges) => !c.set.length && !c.add.length && !c.remove.length && !c.order;

// whether a row's variants value isn't the one it was loaded with
const switched = (s: FormSection<any>, row: LoadedRow, r: EditRow) => !!s.variants && text(r.values[s.variants.option]) !== text(row.values[s.variants.option]);

// What Save stages for an existing row (row: as loaded): the changed
// options of the fields it shows. Switched to another variant value (a
// protocol), against what the file has, read through the fields it shows
// now; and the options only the loaded value's fields had are removed
// where the file has them, as LuCI removes a protocol's options. In the
// order the variants' fields come (Variants.fields).
function rowChanges(s: FormSection<any>, row: LoadedRow | undefined, r: EditRow): FormValues {
	const fields = rowFields(s, r.values);
	const other = !!row && switched(s, row, r);
	const values = changedValues(writable(fields, lockOf(s, row)), !row ? {} : other ? sectionValues(fields, row.raw.options) : row.values, r.values);
	if (!other) return values;
	const now = new Set(fields.map(f => f.option));
	for (const f of rowFields(s, row!.values)) if (stored(f) && !now.has(f.option) && f.option in row!.raw.options) values[f.option] = '';
	const order = stageOrder(s);
	const at = (o: string) => order.indexOf(o) >>> 0;
	return Object.fromEntries(Object.entries(values).sort(([a], [b]) => at(a) - at(b)));
}

// A row's values as they count: a field not offered keeps what it has as
// loaded, whatever an edit from before says (the answers came since), so
// its edit isn't written and the fields depending on it go by that value.
// A new row's field written on add (writeOnAdd) keeps what the row was
// given, offered or not: what a setup writes for another reader (odhcpd's
// dhcpv4, which the page shows only where odhcpd serves DHCPv4).
export function offeredValues<C>(fields: Field<C>[], values: FormValues, before: FormValues | undefined, context?: C): FormValues {
	const off = fields.filter(f => f.offered && !(before === undefined && f.writeOnAdd) && !f.offered({ values, before, context }));
	return off.length ? { ...values, ...Object.fromEntries(off.map(f => [f.option, before?.[f.option] ?? sectionValues([f], undefined)[f.option]])) } : values;
}

// which parent holds a row of a section, if one does (RepeatedSection.parent.held)
function heldRows<C>(def: FormDef<C>, s: FormSection<C>, edited: EditRow[][]): (r: EditRow) => RowRef | undefined {
	const p = isRepeated(s) ? s.parent : undefined;
	if (!p?.held) return () => undefined;
	// (one section on its own, for its order: no parent to go by)
	const rows = edited[def.sections.findIndex(x => x.id === p.section)];
	if (!rows) return () => undefined;
	const parents = rows.filter(r => !r.removed).map(r => ({ key: r.key, name: r.name, values: r.values }));
	return r => (r.removed ? undefined : p.held!(r.values, parents));
}

// The section whose values wouldn't fit one call as Save sends them (by
// its title), if any: two textareas at their limit would pass each field's
// check, and JSON makes a quote or a line end two bytes.
export function tooLongToSend(def: FormDef<any>, changes: SectionChanges[]): string | undefined {
	const size = (values: unknown) => new TextEncoder().encode(JSON.stringify({ config: def.config, section: '', type: '', values })).length;
	return changes.flatMap((c, i) => ([...c.set, ...c.add].some(x => size(x.values) > CALL_MAX) ? [def.sections[i].title] : []))[0];
}

export function formChanges<C>(def: FormDef<C>, loaded: LoadedSection[], edited: EditRow[][], context?: C): SectionChanges[] {
	return def.sections.map((s, i) => {
		const out: SectionChanges = { set: [], add: [], remove: [] };
		const held = heldRows(def, s, edited);
		const rows = edited[i].filter(r => !held(r));
		const byName = loadedByName(loaded[i]);
		for (const e of rows) {
			const row = e.name === undefined ? undefined : byName.get(e.name);
			const r = { ...e, values: offeredValues(rowFields(s, e.values), e.values, row?.values, context) };
			if (r.name === undefined) {
				if (!r.removed) out.add.push({
					key: r.key, values: addedValues(rowFields(s, r.values).filter(stored), r.values), ...(isRepeated(s) && namedOf(s, r.values) ? { name: text(r.values[NAME]) } : {}),
					...(isRepeated(s) && s.types ? { type: text(r.values[TYPE]) || s.type } : {}),
				});
			} else if (r.removed) out.remove.push(r.name);
			else {
				const values = rowChanges(s, row, r);
				// a list the file has as an option stays one while it has one value
				const raw = row?.raw.options;
				for (const f of rowFields(s, r.values)) {
					const v = values[f.option];
					if (f.type === 'list' && typeof raw?.[f.option] === 'string' && Array.isArray(v) && v.length === 1) values[f.option] = v[0];
				}
				// cleared where the file has nothing (the field showed the
				// default): stays unset, since rpcd refuses to delete what isn't there
				if (raw) for (const [k, v] of Object.entries(values)) if (!uciList(v).length && !(k in raw)) delete values[k];
				if (Object.keys(values).length) out.set.push({ name: r.name, values });
			}
		}
		// moved: not in the order of the file, with new rows after it in the
		// order they were added. A row is its section's name, a new one its key.
		const live = rows.filter(r => !r.removed);
		const ids = live.map(r => r.name ?? r.key);
		const present = new Set(ids);
		const unmoved = [
			...loaded[i].rows.map(r => r.name).filter(n => present.has(n)),
			...live.filter(r => r.name === undefined).map(r => r.key).sort((a, b) => Number(a.slice(4)) - Number(b.slice(4))),
		];
		if (ids.some((k, j) => k !== unmoved[j])) out.order = ids;
		return out;
	});
}

// the rows of every section for checks and choices: those not removed
function rowRefs(def: FormDef<any>, edited: EditRow[][]) {
	const live = edited.map(rows => rows.filter(r => !r.removed).map((r): RowRef => ({ key: r.key, name: r.name, values: r.values })));
	return { live, section: (id: string) => live[def.sections.findIndex(s => s.id === id)] ?? [] };
}

// a row's errors, the fields it shows, and whether Save would write
// something wrong: an error in a new row, in a changed option, or from the
// check of a changed row
export interface RowCheck {
	errors: FormErrors;
	blocking: boolean;
	fields: ShownField[];
	hints: FormErrors;  // said at the field, not blocking
	removal?: string;   // a removed row that can't be (blocking)
	locked?: string;    // why most of the row is read-only (RepeatedSection.locked)
}

export function checkForm<C>(def: FormDef<C>, loaded: LoadedSection[], edited: EditRow[][], context?: C,
	changes = formChanges(def, loaded, edited, context)): RowCheck[][] {
	const { live, section } = rowRefs(def, edited);
	const checks = def.sections.map((s, i) => {
		const before = new Map(loaded[i].rows.map(r => [r.name, r.values]));
		const rowsByName = new Map(loaded[i].rows.map(r => [r.name, r]));
		const set = new Map(changes[i].set.map(c => [c.name, c.values]));
		const held = heldRows(def, s, edited);
		// every row's check gets the same rows (made once: a copy a row would
		// make the form's checks grow with the square of its rows)
		const rows = Object.freeze(live[i].map(x => x.values)) as FormValues[];
		let index = 0;
		return edited[i].map((e): RowCheck => {
			const isNew = e.name === undefined;
			const prev = isNew ? undefined : before.get(e.name!);
			const r = { ...e, values: offeredValues(rowFields(s, e.values), e.values, prev, context) };
			// a new row of a named section: its name first
			const named = isNew && isRepeated(s) ? namedOf(s, e.values) : undefined;
			const lock = isNew ? undefined : lockOf(s, rowsByName.get(r.name!));
			const mine = rowFields(s, r.values);
			// fields a switch of the variant value brought (another field than
			// the loaded row's for that option): their values are new ones
			const was = prev && s.variants ? new Map(rowFields(s, prev).map(f => [f.option, f])) : undefined;
			const brought = new Set(was ? mine.filter(f => was.get(f.option) !== f).map(f => f.option) : []);
			const old = prev && brought.size ? Object.fromEntries(Object.entries(prev).filter(([o]) => !brought.has(o))) : prev;
			const all = (named ? [nameField(named), ...mine] : mine)
				.map(f => (f.derive || (!isNew && (f.fixed || (lock && !lock.editable?.includes(f.option)))) ? { ...f, readOnly: true } : f));
			const { fields, check } = shownFields(all, r.values, old, { name: r.name, section, context });
			const changed = isNew ? undefined : set.get(r.name!);
			if (held(e)) {
				index++;
				return { errors: {}, blocking: false, fields, hints: {} };
			}
			if (r.removed) {
				const removal = isRepeated(s) && s.checkRemove && !isNew
					? s.checkRemove(r.name!, prev!, { rows, index: -1, before: prev, section, context }) : undefined;
				return { errors: {}, blocking: !!removal, fields, hints: {}, ...(removal ? { removal } : {}), ...(lock ? { locked: lock.reason } : {}) };
			}
			const errors: FormErrors = {};
			let blocking = false;
			for (const f of check) {
				const value = r.values[f.option];
				const err = validateField(f, value, old?.[f.option]);
				if (!err) continue;
				errors[f.option] = err;
				// in a changed row also: a field the edit brought on screen (its
				// value never was in use)
				if (isNew || (changed && (f.option in changed || brought.has(f.option) || !shown(f, prev!))))
					blocking = true;
			}
			const ctx: CheckContext<C> = { rows, index, before: prev, changed, section, context };
			if (named && !errors[NAME]) {
				const name = text(r.values[NAME]);
				const err = live[i].some(x => x.key !== r.key && (x.name ?? text(x.values[NAME])) === name)
					? t('sewr.core.form.is_already_taken', '{name} is already taken', { name }) : named.validate?.(name, ctx);
				if (err) {
					errors[NAME] = err;
					blocking = true;
				}
			}
			if ((isNew || changed) && s.check) {
				const found = s.check(r.values, ctx);
				for (const [o, err] of Object.entries(found)) {
					// a field its depends hides now shows no error: it can't block unsaid
					if (mine.some(f => f.option === o) && !check.some(f => f.option === o)) continue;
					errors[o] ??= err; // a field's own error first
					blocking = true;
				}
			}
			const hints = (isNew || changed) && s.hint ? s.hint(r.values, ctx) : {};
		for (const f of check) {
			const note = f.note?.(r.values[f.option] ?? '');
			if (note) hints[f.option] ??= note;
		}
			index++;
			return { errors, blocking, fields, hints, ...(lock ? { locked: lock.reason } : {}) };
		});
	});
	// held rows with something Save won't stage: said at their parent
	def.sections.forEach((s, i) => {
		const p = isRepeated(s) ? s.parent : undefined;
		if (!p?.heldHint) return;
		const j = def.sections.findIndex(x => x.id === p.section);
		const heldBy = heldRows(def, s, edited);
		const byName = loadedByName(loaded[i]);
		const at = new Map<string, number>();
		edited[j]?.forEach((r, k) => at.has(r.key) || at.set(r.key, k));
		for (const e of edited[i]) {
			const by = heldBy(e);
			if (!by || (e.name !== undefined && !Object.keys(rowChanges(s, byName.get(e.name), e)).length)) continue;
			const k = at.get(by.key) ?? -1;
			const hint = p.heldHint(e.values);
			if (hint && checks[j][k]) checks[j][k].hints[hint.option] ??= hint.text;
		}
	});
	return checks;
}

// the field that asks a new row of a named section for its name
const nameField = (n: Named<any>): Field => ({
	option: NAME, label: n.label, type: n.choices ? 'select' : 'text', required: true, validate: 'uciname', help: n.help, placeholder: n.placeholder,
	...(n.choices ? { choices: n.choices } : {}),
});

// the sections to change aren't what the form loaded any more
export class StaleError extends Error {
	constructor() {
		super(protect('error', t('sewr.core.form.these_settings_changed_on_the', 'These settings changed on the router since they were loaded (an apply, a revert or another session)')));
		this.name = 'StaleError';
	}
}

// The sections Save would change, read again: each must still be what was
// loaded, under the same names in the same order (also for adds: another
// session's committed add could take the name this session's add gets).
async function verifyLoaded(uci: Uci, def: FormDef<any>, loaded: LoadedSection[], changes: SectionChanges[]): Promise<void> {
	const which = changes.flatMap((c, i) => (noChanges(c) ? [] : [i]));
	if (!which.length) return;
	const fresh = (await fetchSections(uci, def, which)).sections;
	which.forEach((i, j) => {
		const was = loaded[i].rows, now = fresh[j].rows;
		if (was.length !== now.length || was.some((r, k) => r.name !== now[k].name || !sameRow(rowFields(def.sections[i], r.values), r.values, now[k].values)))
			throw new StaleError();
	});
}

// --- loading again while editing
//
// UCI names anonymous sections by their place and type, so a name says
// nothing about which entry it is once anything was committed: a deleted
// host's name goes to the next host, a host added after it gets the old
// name. So edits are carried over to a reload only when this session's own
// actions explain everything that changed: its Saves (the staged changes
// grew), its revert, its apply. Anything else (another session, LuCI,
// someone on the shell) and the edits are dropped, never guessed onto a
// section.

// staged changes replayed onto sections, as rpcd shows them; an order
// changes no section, and rows are compared by name or content
export function replay(sections: RawSection[], changes: UciChange[]): RawSection[] {
	const list = sections.map(x => ({ ...x, options: { ...x.options } }));
	for (const [op, name, option, value] of changes) {
		if (op === 'add') {
			list.push({ name, type: String(option), anonymous: /^cfg[0-9a-f]{6}$/.test(name), options: {} });
			continue;
		}
		const x = list.find(v => v.name === name);
		// a named section added (`uci add` with a name): its type where a
		// value would be; on an existing one, its new type
		if (op === 'set' && value === undefined && typeof option === 'string') {
			if (x) x.type = option;
			else list.push({ name, type: option, anonymous: false, options: {} });
			continue;
		}
		if (!x || op === 'order') continue;
		const o = x.options;
		if (op === 'remove' && option === undefined) list.splice(list.indexOf(x), 1);
		else if (op === 'rename' && value === undefined) x.name = String(option);
		else if (typeof option !== 'string') continue;
		else if (op === 'remove') delete o[option];
		else if (op === 'set') o[option] = value ?? '';
		else if (op === 'list-add') o[option] = [...uciList(o[option]), value ?? ''];
		else if (op === 'list-del') o[option] = uciList(o[option]).filter(v => v !== value);
		else if (op === 'rename' && value !== undefined) {
			o[value] = o[option];
			delete o[option];
		}
	}
	return list;
}

// all the form's sections as loaded, each once
export const rawSections = (loaded: LoadedSection[]) => [...new Map(loaded.flatMap(s => s.rows.map(r => [r.name, r.raw]))).values()];

const keyOf = (x: RawSection, names: boolean) =>
	JSON.stringify([names || !x.anonymous ? x.name : '', x.type, Object.entries(x.options).sort(([a], [b]) => a.localeCompare(b))]);

// Whether sections (as loaded before, with changes replayed) are what was
// loaded now, form section by form section: by name, or after a commit by
// content (anonymous sections have new names then).
export function explains(def: FormDef<any>, before: LoadedSection[], expected: RawSection[], fresh: LoadedSection[], by: 'names' | 'content'): boolean {
	return def.sections.every((s, i) => {
		const single = before[i].rows[0]?.name;
		const mine = isRepeated(s)
			? expected.filter(x => ofType(s, x.type) && (!s.filter || s.filter({ ...x.options, '.name': x.name, '.type': x.type, '.anonymous': x.anonymous })))
			: expected.filter(x => x.name === single);
		const a = mine.map(x => keyOf(x, by === 'names')).sort();
		const b = fresh[i].rows.map(r => keyOf(r.raw, by === 'names')).sort();
		return a.length === b.length && a.every((k, j) => k === b[j]);
	});
}

// Edits carried over to a reload this session's own actions explain:
// rows found by name (by: 'names': staging and reverting never rename), or
// after an apply by their content where that's unique (a commit renames
// anonymous sections). A new row becomes the section this form's own Save
// added for it (added: by row key; a Save that stopped part way), and only
// that one: other tabs share the session and its staged adds. An edit's own
// options win; the rest is the router's. undefined: an edit can't surely be
// placed. lost: edited rows whose section went (an add that was reverted).
// reverted: sections whose add was reverted since; another add can have
// their names now, so their rows' edits aren't carried (lost).
export function carry(def: FormDef<any>, before: LoadedSection[], edited: EditRow[][], fresh: LoadedSection[],
	by: 'names' | 'content', added = new Map<string, string>(), reverted = new Set<string>()): { rows: EditRow[][]; lost: string[] } | undefined {
	const lost: string[] = [];
	const rows: EditRow[][] = [];
	for (const [i, s] of def.sections.entries()) {
		const now = fresh[i].rows;
		const was = new Map(before[i].rows.map(r => [r.name, r]));
		const moved = !!formChanges({ ...def, sections: [s] }, [before[i]], [edited[i]])[0].order;
		const match = new Map<EditRow, number>();
		const changed = (r: EditRow) => r.name !== undefined && Object.keys(rowChanges(s, was.get(r.name)!, r)).length > 0;
		for (const r of edited[i]) {
			if (r.name === undefined) continue;
			let j = -1;
			if (reverted.has(r.name) && (r.removed || changed(r))) j = -1;
			else if (by === 'names') j = now.findIndex(x => x.name === r.name);
			else {
				const key = keyOf(was.get(r.name)!.raw, false);
				const unique = (list: LoadedRow[]) => list.filter(x => keyOf(x.raw, false) === key).length === 1;
				if (unique(before[i].rows) && unique(now)) j = now.findIndex(x => keyOf(x.raw, false) === key);
				else if (r.removed || changed(r) || moved) return undefined;
			}
			if (j >= 0) match.set(r, j);
			else if (r.removed ? reverted.has(r.name) : changed(r)) lost.push(`“${isRepeated(s) ? s.rowTitle(r.values, r.name, r.anonymous) : s.title}”`);
		}
		// new rows: the section this form added for each, if it's there (by
		// name: only while nothing was committed since)
		for (const r of edited[i].filter(r => r.name === undefined && !r.removed && added.has(r.key))) {
			if (by === 'content') return undefined;
			const name = added.get(r.key)!;
			const j = was.has(name) ? -1 : now.findIndex(x => x.name === name);
			if (j >= 0) match.set(r, j);
		}

		const rowFor = (r: EditRow): EditRow => {
			const x = now[match.get(r)!];
			const loaded = r.name === undefined ? x.values : was.get(r.name)!.values;
			// the edit's own options, the router's for the rest (of the
			// fields the edit shows: a switched variant value's own)
			const values = Object.fromEntries(Object.entries(r.values).map(([o, v]) =>
				[o, o in x.values && same(v, loaded[o], allFields(s).find(f => f.option === o)?.raw) ? x.values[o] : v]));
			return {
				key: r.key, name: x.name, values, ...(r.removed ? { removed: true } : {}), ...(x.raw.anonymous ? { anonymous: true as const } : {}),
				...(r.held ? { held: r.held } : {}),
			};
		};
		// a section that wasn't loaded: keyed by its name, unless a row has that key
		const keys = new Set(edited[i].map(r => r.key));
		const plain = (x: LoadedRow): EditRow => {
			let key = x.name;
			for (let n = 1; keys.has(key); n++) key = `${x.name}@${n}`;
			keys.add(key);
			return { key, name: x.name, values: { ...x.values }, ...(x.raw.anonymous ? { anonymous: true as const } : {}) };
		};
		const used = new Map([...match].map(([r, j]) => [j, r]));
		const left = edited[i].filter(r => r.name === undefined && !match.has(r));
		if (!moved) rows.push([...now.map((x, j) => (used.has(j) ? rowFor(used.get(j)!) : plain(x))), ...left]);
		else {
			const out = edited[i].flatMap(r => (match.has(r) ? [rowFor(r)] : r.name === undefined ? [r] : []));
			now.forEach((x, j) => used.has(j) || out.splice(Math.min(j, out.length), 0, plain(x)));
			rows.push(out);
		}
	}
	return { rows, lost };
}

// the titles of a form's edited, removed and new rows, for saying what was dropped
export function editedTitles(def: FormDef<any>, loaded: LoadedSection[], edited: EditRow[][]): string[] {
	return def.sections.flatMap((s, i) => {
		const was = new Map(loaded[i].rows.map(r => [r.name, r]));
		return edited[i].filter(r => r.name === undefined || r.removed || Object.keys(rowChanges(s, was.get(r.name), r)).length)
			.map(r => `“${isRepeated(s) ? s.rowTitle(r.values, r.name, r.anonymous) : s.title}”`);
	});
}

// rpcd's `uci order` puts the sections it's given first, in that order: so
// it gets every section of the config, those of the rows in their new
// order in the places they had
async function reorder(uci: Uci, config: string, order: string[]): Promise<void> {
	const rows = new Set(order);
	const rest = [...order];
	const names = (await uci.sections(config)).map(s => (rows.has(s['.name']) ? rest.shift()! : s['.name']));
	await uci.order(config, names);
}

const gone = (e: unknown) => e instanceof UbusError && e.hasStatus(UbusStatus.NOT_FOUND);

// Stages each section's changes: changed options, deleted sections, new
// ones (`uci add` names them: onAdd gets the row's key before, and with
// the name after; a later edit of one before applying is a set on that
// name), then the new order.
// Returns the number of changes staged.
// Throws if something to write is invalid (the form shows the errors
// first), StaleError if the sections changed since they were loaded, or
// when a call fails: what came before it is staged by then.
export async function stageForm<C>(uci: Uci, def: FormDef<C>, loaded: LoadedSection[], edited: EditRow[][], context?: C,
	onAdd?: (key: string, name?: string) => void): Promise<number> {
	const changes = formChanges(def, loaded, edited, context);
	const checks = checkForm(def, loaded, edited, context, changes);
	const bad = checks.findIndex(rows => rows.some(r => r.blocking));
	if (bad >= 0) throw new Error(`${def.sections[bad].title}: some values are invalid`);
	await verifyLoaded(uci, def, loaded, changes);
	// rpcd's add with a name a section has gives that section the new type
	// and keeps its options: every name is checked before anything is staged
	for (const c of changes) for (const { name } of c.add)
		if (name && await uci.section(def.config, name)) throw new Error(`${name} is taken by another section of ${def.config} now`);
	let n = 0;
	const drop = async (names: string[]) => {
		for (const name of names) {
			// already gone: a Save before stopped after deleting it
			await uci.delete(def.config, name).catch(e => {
				if (!gone(e)) throw e;
			});
			n++;
		}
	};
	// rows shown in a parent's row go first: a Save stopped part way never
	// leaves them without it
	const nested = (i: number) => {
		const s = def.sections[i];
		return isRepeated(s) && !!s.parent;
	};
	for (const [i, c] of changes.entries()) if (nested(i)) await drop(c.remove);
	for (const [i, c] of changes.entries()) {
		const s = def.sections[i];
		for (const { name, values } of c.set) {
			await uci.set(def.config, name, values);
			n += Object.keys(values).length;
		}
		if (!nested(i)) await drop(c.remove);
		if (!isRepeated(s)) continue;
		const names = new Map<string, string>();
		for (const { key, values, name: wanted, type } of c.add) {
			// a named add's name is known before: a lost answer leaves no doubt
			onAdd?.(key, wanted);
			const name = await uci.add(def.config, type ?? s.type, values, wanted);
			names.set(key, name);
			onAdd?.(key, name);
			n++;
		}
		if (c.order) {
			await reorder(uci, def.config, c.order.map(k => names.get(k) ?? k));
			n++;
		}
	}
	return n;
}
