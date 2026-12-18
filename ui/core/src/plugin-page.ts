// Pages other packages add to sewr (a definition's `menu` contributions,
// ext.ts and slots.ts), and the widgets they're made of, which later
// slots share: a definition's inputs, sources and buttons, a page's
// blocks and form, checked here, and what both clients do with them.
//
// A definition is data only, never code: plain text, ubus calls with fixed
// parameters (or one of a fixed set of choices), a few read-only widgets
// (values, a table, a chart over time) fed by those calls, buttons that
// make one fixed call each, and a settings form in the existing form layer
// (one UCI config, applied with rollback as every settings page: named
// sections, or every section of a type as rows to add, remove and reorder,
// their titles and summary lines from options). Nothing in
// it is rendered as HTML or followed as a link, so it can't run script in
// the page, which holds the user's session.
//
// What a page may call is the session's ACL, asked through rpcd's
// `session access` before anything is called: a widget, button or form the
// session can't use isn't shown, and a page with nothing it can show isn't
// offered. For rpcd's file object the path counts too (file read, stat and
// exec are checked per path, as rpcd does). The definition itself can't
// widen anything: rpcd checks every call again. What it is checked for here
// is being well-formed and bounded, and keeping calls with an effect out of
// what runs on its own (on load and on polls): those go only through a
// button. What the client doesn't know (a widget, a format, a key) is
// unknown() (ext-check.ts): it leaves out what uses it.

import { markSecret } from './change-text.ts';
import { type ChartKind, FORMS, MEASURES, measureForms, SHAPES } from './chart-stats.ts';
import { FLOW_TOP, FLOW_TOP_MAX } from './flow.ts';
import { BAR_FORMATS, BAR_ORDERS, BAR_SHAPES, type BarOrder, type BarShape, BARS_TOP, BARS_TOP_MAX } from './bars.ts';
import { type AccessCheck, accessKey, type Json, uciList, ubusAccess, type UciValue } from './client.ts';
import {
	bool, CONFIG, DefError, FIELD, FILE_NAME, ID, int, isObj, keys, list, METHOD, name, noting, OBJECT, oneOf, OPTION, optText, own, type Place, PLACE, RESERVED, SECTION, text, textKey, textValue, TYPE,
	BAD_TEXT, unknown,
} from './ext-check.ts';
import {
	type CheckContext, type Choice, type Depends, type DependValue, type Field, type FieldType, type FormDef, type FormErrors, type FormSection, type FormValues, NAME, shown, validateField, type ValidatorName, validators,
} from './form.ts';
import { PAGE_GROUPS, type PageGroup } from './pages.ts';
import { pluginTabId } from './page-tabs.ts';
import { logJob } from './job-log.ts';
import { bareHost, callWith, closed, fileName, formValuesInCall, notSent, PARAM_TYPES, type ParamTypes, readFill, typedParams } from './reply.ts';
import type { PanelAction } from './views/panels.ts';

// --- limits

const MAX = {
	panelFields: 4, rowTitles: 4, tabs: 8,
	choices: 12, items: 16, series: 6, chartLines: 8, map: 32, then: 8, sections: 8, fields: 32, summary: 4, summaryLabel: 24, listValues: 16, value: 256,
	fieldChoices: 200, depends: 4, refresh: 8, blocks: 24, actions: 8,
	rows: 10000, cell: 1024, paramsBytes: 2048, paramsDepth: 4, paramsArray: 16, paramString: 512,
	label: 64, title: 48, text: 1000, path: 8,
	rowValues: 4, rowActions: 4, checks: 8, units: 16,
	least: 16, // a table's least-severity values
	inputChoices: 64, // an input's choices from a source (views/plugin-page.ts)
	inputText: 256,   // a text input's value, at most (its maxLength's ceiling)
};
// (the definition schema's too: ui/tools/ext-schema.ts)
export { MAX as PAGE_MAX };

// --- the definition, as checked

import { type Format, int32, INT32_TEXT, NOT_PLAIN, shownLine, shownText, stampReply } from './format-value.ts';
import { type Severity, SEVERITIES, severityRank } from './syslog.ts';
import { RATE_BY_MAX, type RateDef } from './rates.ts';
import { t } from './i18n.ts';
import { protect } from './locale.ts';
import { sentences } from './sentences.ts';
export type { Format } from './format-value.ts';
export const FORMATS: Format[] = ['text', 'number', 'bps', 'bytes-rate', 'ms', 'bytes', 'time', 'time-ms', 'ago', 'seconds', 'percent', 'url', 'state', 'signal', 'priority', 'message'];

export interface Input {
	label: string;
	choices: Choice[]; // (a text input: none)
	default: string;   // (a text input: '' without one)
	choicesFrom?: ChoicesFrom; // more choices, after its own: a source's rows (its calls only to the definition's own object)
	text?: TextInput;  // typed, not chosen (its calls only to the definition's own object)
	int?: true;        // a call sends it as an int (its types): only a 32-bit integer is taken (inputChoices)
}

// a typed input: one plain line of at most maxLength characters, sent
// trimmed once it passes its validator (core's, by name) and has settled
export interface TextInput {
	validate: ValidatorName;
	maxLength: number;
	placeholder?: string;
}

// choices from a source's rows: each row's `value` (cut of its suffix,
// where it has one: only rows whose value ends in it), labelled by its
// `label`; typed (a field's): while the source gives none, a text field
export interface ChoicesFrom {
	source: string;
	value: string;
	label?: string;
	suffix?: string;
	typed?: boolean;
}

// a value per row of a table or a section list, from a source called for
// that row ({ "row": … } in its call: a table's row's field, a list's
// row's option as saved, or .name)
export type RowValue = Item & { source: string };

// a check across a section's fields: left op right, each an option's
// value (in the unit another option names; empty: what the daemon takes
// an unset option for) or a number; said at `at` when it doesn't hold
export type Operand = { option: string; unit?: string; empty?: number } | { value: number; unit?: string };
export const COMPARE_OPS = ['>=', '>', '<=', '<', '==', '!='] as const;
export type CompareOp = typeof COMPARE_OPS[number];
export interface FieldCheck {
	at: string;
	left: Operand;
	op: CompareOp;
	right: Operand;
	units?: Record<string, number>;
	when?: Record<string, string[] | { not: string[] }>[];
	level: 'error' | 'hint';
	message: string;
}

// a ubus call; a parameter value may be { input: ID }: the input's choice
export interface CallSpec {
	object: string;
	method: string;
	params?: Json;
	// the params (by name) sent as other than a string: "int", a 32-bit
	// integer (callTypes; reply.ts typedParams, notSent)
	types?: ParamTypes;
}

// The code a built-in definition carries that a definition can't (rule 4):
// set only by built-in-defs.ts, by key beside the JSON, never from a key of
// it (the checker builds each source and call itself).
// what a built-in button's call came to, in words, for a reply or an error
// it knows (undefined: as any button's)
export type OutcomeAdapter = (got: { reply: unknown } | { error: unknown }) => { ok: boolean; message: string } | undefined;
// a source's rows from its reply, in place of its parse (it may throw,
// with what's said of a reply it can't read)
export type RowsAdapter = (reply: unknown) => Row[];
// what a rows adapter throws for something the router hasn't got (a
// router without nf_conntrack: Connections), not an error: the page says
// it once, muted ("Not shown: …"), and draws nothing of the source
export class Unavailable extends Error {}

export type Parse =
	| { as: 'json'; from?: string; path: string[]; columnsAt?: string[] } // the reply (or JSON text at from: a command's stdout), or a value in it; an array is rows, an object one row; * steps into each element
	| { as: 'tsv'; from?: string; columns: string[] }          // text (the reply's `from` value): tab-separated lines, a `#` line names the columns
	| { as: 'job' }                                            // a job and its output from an offset, for a log block (job-log.ts; a row only while it runs)
	| { as: 'file' };                                          // a file: `text` or `data` (base64): never rows, made for a download or a file block

// a source as a screen loads it for a contribution: what rpcd is asked for it
export type SlotSource = Source & { checks: AccessCheck[][] };

export interface Source extends CallSpec {
	parse: Parse;
	optional: boolean; // a failure is no data, not an error (a file that may not be there)
	readonlyExec?: boolean; // a file exec the definition says only reads
	poll?: number;     // seconds between loads while the page is open
	then: string[];    // sources to load again when this one's data changes
	rows?: RowsAdapter; // a built-in's only (built-in-defs.ts): its rows from the reply
	// a built-in's only (built-in-defs.ts): sources whose rows a lookup of
	// this one reads after its own, as if one source's (the first row of a
	// key wins): DHCP leases from odhcpd and from dnsmasq's file
	joined?: string[];
}

// A button's panel field (Buttons that use a reply): asked before its
// call, passed as { field: NAME }. Its default: a value, the row's option
// ({ row }: never a secret's) or the router's address as the client
// reaches it ({ host }).
export interface PanelField {
	name: string;
	label: string;
	type: 'text' | 'list' | 'textarea';
	help?: string;
	placeholder?: string;
	required?: boolean;
	validate?: ValidatorName;
	file?: boolean; // a textarea: a file read into it too
	binary?: boolean; // that file read as bytes, its base64 the text
	default?: string | string[] | { row: string } | { host: true };
}

export interface Action {
	label: string;
	call: CallSpec;                // none of its own for a button that opens a page (NO_CALL)
	open?: string;                 // the page it opens instead, by its path: one of the definition's own
	reply?: 'fill' | 'show' | 'file'; // what its reply does: values put in the form, a text shown, a file to save (a download block)
	fields?: PanelField[];         // asked in a panel before the call
	secret?: boolean;              // a shown text holds a key: said, and never drawn in the terminal
	confirm?: string;              // asked first
	strong?: boolean;              // asked strongly (a built-in's only, built-in-defs.ts)
	outcome?: OutcomeAdapter;      // what it came to, in words (a built-in's only)
	confirmField?: string;         // the row's field its confirm names (a table row's button): the confirming button says it
	needs: string[];               // sources that must have data for it to be offered
	unavailable?: string;          // said when they don't
	// a source whose data means something is running: disabled meanwhile;
	// unless the row's `since` field (epoch seconds) is older than maxSeconds
	// (what started never cleared up: it may have been killed)
	busyWhile?: { source: string; since?: string; maxSeconds?: number };
	exit: Record<string, string>;  // file exec: what an exit status means
	done?: string;                 // said after it went through
	refresh: string[];             // sources to load again after it
}

export type Where = Record<string, string[]>; // field: any of these values

export interface Item {
	label: string;
	field: string;
	format: Format;
	map?: Record<string, string>; // a value as the page says it
	prefix?: string;              // said before the value (e.g. ±)
	sub?: Omit<Item, 'label' | 'sub'>; // a second, smaller line (the only one when the value is empty)
	empty?: string;               // said for a value that's null or missing
	lookup?: Lookup;              // a name for the value from another source's rows (a page's values and table columns; a flow's columns: FlowColumn)
	rate?: RateDef;               // a page's table column: its field holds a counter's growth since the poll before (rates.ts)
}

// A value looked up: the value field of the first row of source whose key
// field is this value, exactly (rows with either empty or not one plain
// line skipped, a name of * too; a MAC's case folded if type says), shown with the value as its second line; none found (the
// source loading, failed or not the session's): the value as it is. Only
// a column of format text without a map.
export interface Lookup {
	source: string;
	key: string;
	value: string;
	type?: 'mac';                 // the key's: compared without case
}

// what a lookup reads of an item: its field and its lookup
export type Looking = Pick<Item, 'field' | 'lookup'>;

// a values, table or flow block's items (a table's columns, a flow's
// views' columns, the same list each time), where a value may be looked up
export type LookingBlock = Extract<Block, { type: 'values' | 'table' | 'flow' }>;
const flowColumns = new WeakMap<object, FlowColumn[]>();
export function lookingItems(b: Extract<Block, { type: 'values' | 'table' }>): Item[];
export function lookingItems(b: LookingBlock): Looking[];
export function lookingItems(b: LookingBlock): Looking[] {
	if (b.type !== 'flow') return b.type === 'values' ? b.items : b.columns;
	let cs = flowColumns.get(b);
	if (!cs) flowColumns.set(b, cs = b.views.flatMap(v => v.columns));
	return cs;
}

export type Block =
	| { type: 'text'; title?: string; text: string }
	| { type: 'input'; input: string }
	| { type: 'values'; title?: string; source: string; row: 'first' | 'last'; where?: Where; items: Item[]; empty?: string }
	// (rateBy: the fields its rows are matched by across polls, for its columns' rates)
	// (slot: sewr's own only, the public LIST.column slot it carries: TableSlot)
	| ({ type: 'table'; title?: string; source: string; where?: Where; latestBy?: string; newestFirst: boolean; limit: number; columns: Item[]; empty?: string; rowValues?: RowValue[]; rowActions?: string[]; state?: RowStateDef; rateBy?: string[]; slot?: TableSlot } & TableChoices)
	| ({ type: 'chart'; title?: string; source: string; x: string; where?: Where; series: ChartSeriesDef[]; splitBy?: string; splitLabels?: Record<string, string>; format: Format; span?: number | { input: string }; keep?: true; note?: string } & ChartKind)
	| { type: 'actions'; title?: string; actions: string[]; note?: string }
	| { type: 'form' }
	| { type: 'tabs'; title?: string; tabs: { label: string; id: string; blocks: Block[] }[] }
	| { type: 'log'; title?: string; source: string; empty?: string }
	// a file made on a click, by a source or a button (one of them)
	| { type: 'download'; title?: string; label: string; source?: string; action?: string; name?: string; note?: string; secret?: boolean }
	| { type: 'qr'; title?: string; source: string; field: string; row: 'first' | 'last'; where?: Where; empty?: string; note?: string }
	| { type: 'file'; title?: string; read: string; write: string; note?: string }
	// a value now, its trend, its state (the Overview's tiles' look)
	| ({ type: 'tile'; title: string; source: string; row: 'first' | 'last'; where?: Where; value: Omit<Item, 'label' | 'sub' | 'empty'>; state?: TileState; trend?: TileTrend } & ChartKind)
	// rows as flows (a sankey) through a view's columns, by a value
	// (rate: the value is a counter's growth since the poll before, its rows matched by rateBy)
	| { type: 'flow'; title?: string; source: string; where?: Where; value: string; format: Format; views: FlowView[]; top: number; note?: string; rate?: RateDef; rateBy?: string[] }
	// a bar per category (a field, not time), its series side by side or
	// stacked (shape parts), the top by value kept and the rest as Other
	| { type: 'bars'; title?: string; source: string; where?: Where; category: string; labels?: Record<string, string>; series: { field: string; label: string }[]; format: Format; shape?: BarShape; order?: BarOrder; top: number; note?: string }
	// a file sent to the definition's own object in chunks and checked
	// there (its four methods: UPLOAD_METHODS), its id what a button's {
	// "upload": true } takes; accept: the file names offered (a hint)
	| { type: 'upload'; title?: string; accept?: string[]; note?: string };

// What a table lets the user choose, each opt-in: a typed filter over
// the text its columns show (placeholder: said in the empty field;
// fields: only the columns' text of those fields, each one a column or a
// column's second line draws; else every column's), a
// sort by a column (field: the column it starts sorted by, else the
// source's order), a least value of a field, its values least first (a
// value not among them counts as the least; default: the one chosen at
// first, else the first; priority: the field is a priority column's, its
// values severity names, compared by syslog's order)
export interface TableChoices {
	filter?: { placeholder?: string; fields?: string[] };
	sort?: { field?: string; descending?: boolean };
	least?: { field: string; label: string; values: Choice[]; default: string; priority?: true };
	groupBy?: GroupBy;
}

// Totals per group, a choice the user turns on (label: what it's called,
// "Per host"; grouped: on at first): the rows shown, one a value of field
// (one of the columns'); sum: columns' fields (of a summed format, SUMMED,
// without a map) shown as their sum; any other column the value they all
// have, else none; count: a column after the table's own, the rows in
// each. At least one of sum and count.
export interface GroupBy {
	field: string;
	label: string;
	sum: string[];
	count?: string;
	grouped: boolean;
}

// formats a group's rows are summed in (a column with a map names
// something, not summed)
export const SUMMED: ReadonlySet<Format> = new Set(['number', 'bytes', 'bps', 'bytes-rate', 'seconds']);
export const summedColumn = (c: Pick<Item, 'format' | 'map'>) => SUMMED.has(c.format) && !c.map;

// a flow block's view: what it's called (a select when there are
// several), its columns (2 or 3), each a field and what it's called, its
// value maybe named from another source's rows (the name is the label,
// in place of the value: rows of one name are one node)
export interface FlowView {
	label: string;
	columns: FlowColumn[];
}
export interface FlowColumn {
	field: string;
	label: string;
	lookup?: Lookup;
	empty?: string; // the step's label for a row without the field
}

// a tile's state: its row's field, a value in problem a problem, in
// warning a warning, and (ok given) any not in ok a warning too; the
// value as text by map
export interface TileState {
	field: string;
	ok?: string[];
	warning?: string[];
	problem?: string[];
	map?: Record<string, string>;
}

// a table row's state: a tile's, by the row's field, without the map (the
// row is drawn in its tone, with a mark: no text of its own); priority:
// the field is a priority column's, its lists severity names, matched by
// the row's severity; atLeast, in place of the lists: a number at least
// problem a problem, at least warning a warning (a rate's threshold:
// Processes' CPU at 50 % or more)
export type RowStateDef = Omit<TileState, 'map'> & { priority?: true; atLeast?: Threshold };
export interface Threshold {
	warning?: number;
	problem?: number;
}
export const THRESHOLD_MAX = 1e15;

// A field a table draws as a priority (a column's or a column's second
// line's): its least and state take severity names, not values as they came
export const priorityField = (columns: readonly Item[], field: string) =>
	columns.some(c => (c.field === field && c.format === 'priority') || (c.sub?.field === field && c.sub.format === 'priority'));
// a least's or a state's values on such a field: severity names (a least's
// least severe first, syslog's order)
function severityNames(values: readonly string[], at: string, ordered: boolean) {
	const bad = values.find(v => !(SEVERITIES as readonly string[]).includes(v));
	if (bad !== undefined) throw new DefError(t('sewr.core.plugin-page.isn_t_a_severity_the', '{at}: “{bad}” isn\'t a severity ({severities}): the field is drawn as a priority', { at, bad, severities: [...SEVERITIES].reverse().join(', ') }));
	if (ordered && values.some((v, i) => i > 0 && severityRank(v as Severity) <= severityRank(values[i - 1] as Severity))) throw new DefError(t('sewr.core.plugin-page.severities_not_least_severe_first', '{at}: severities not least severe first ({severities})', { at, severities: [...SEVERITIES].reverse().join(', ') }));
}

// a tile's state, or (withMap false) a table row's, as checked: lists of
// values, or a table row's atLeast (a threshold of numbers) in their place
function stateDef(v: unknown, at: string, withMap: boolean): TileState & { atLeast?: Threshold } {
	const x = keys(v, at, ['field', 'ok', 'warning', 'problem', ...(withMap ? ['map'] : ['atLeast'])], ['field']);
	const values = (y: unknown, a: string) => list(y, a, MAX.map, (z, b) => textValue(z, b, MAX.value));
	const field = name(x.field, `${at}.field`, FIELD);
	if (own(x, 'atLeast')) {
		const lists = ['ok', 'warning', 'problem'].filter(k => own(x, k));
		if (lists.length) throw new DefError(`${at}.${lists[0]}: a state is matched by values or by atLeast, not both`);
		const tv = keys(x.atLeast, `${at}.atLeast`, ['warning', 'problem']);
		const n = (k: 'warning' | 'problem') => {
			const y = tv[k];
			if (typeof y !== 'number' || !Number.isFinite(y) || Math.abs(y) > THRESHOLD_MAX) throw new DefError(`${at}.atLeast.${k}: not a number (at most ${THRESHOLD_MAX} either way)`);
			return y;
		};
		const atLeast: Threshold = { ...(own(tv, 'warning') ? { warning: n('warning') } : {}), ...(own(tv, 'problem') ? { problem: n('problem') } : {}) };
		if (atLeast.warning === undefined && atLeast.problem === undefined) throw new DefError(`${at}.atLeast: neither warning nor problem`);
		if (atLeast.warning !== undefined && atLeast.problem !== undefined && atLeast.problem < atLeast.warning) throw new DefError(`${at}.atLeast: problem under warning`);
		return { field, atLeast };
	}
	return {
		field,
		...(own(x, 'ok') ? { ok: values(x.ok, `${at}.ok`) } : {}),
		...(own(x, 'warning') ? { warning: values(x.warning, `${at}.warning`) } : {}),
		...(own(x, 'problem') ? { problem: values(x.problem, `${at}.problem`) } : {}),
		...(own(x, 'map') ? { map: strMap(x.map, `${at}.map`) } : {}),
	};
}

// a tile's trend: the value's field (or another) over x, from the tile's
// source or another, over span as a chart's; keep, rate and scale as a
// chart's (with rate, the field is the value's, and the value shown is
// the latest rate)
export interface TileTrend {
	source: string;
	x: string;
	field: string;
	where?: Where;
	span?: number | { input: string };
	keep?: true;
	rate?: true;
	scale?: number;
}

// a chart's line: a field and its label; rate: the field is a counter,
// drawn as its growth per second of x between two rows (none where it
// went back or past a gap), times scale (8: bytes as bits)
export interface ChartSeriesDef {
	field: string;
	label: string;
	rate?: true;
	scale?: number;
}
// a window of polls kept in the client (a chart's or a tile's trend's
// keep): its span at most an hour, ten minutes when it says none; a
// rate's scale at most this
export const KEEP_SPAN_MAX = 3600;
export const KEEP_SPAN = 600;
export const RATE_SCALE_MAX = 1_000_000;

export const BLOCKS = ['text', 'input', 'values', 'table', 'chart', 'actions', 'form', 'tabs', 'log', 'download', 'qr', 'file', 'tile', 'flow', 'bars', 'upload'] as const;

// An upload block's: the methods of the definition's own object (ID-sewr)
// it calls, by these names, as sewr's own uploads (sewr.upload's store:
// api/ubus/procedures.md, Uploads); the block shows only to a session
// that may call all four. An accept's suffixes: at most UPLOAD_ACCEPT.
export const UPLOAD_METHODS = ['upload_info', 'upload', 'check_upload', 'discard'] as const;
export const UPLOAD_ACCEPT = 8;
const SUFFIX = /^\.[A-Za-z0-9][A-Za-z0-9._+-]{0,15}$/;
export const uploadChecks = (id: string): AccessCheck[] => UPLOAD_METHODS.map(m => ubusAccess(`${id}-sewr`, m));

// a page's blocks with those in its tabs, the tabs themselves not
export const allBlocks = (blocks: Block[]): Block[] => blocks.flatMap(b => (b.type === 'tabs' ? b.tabs.flatMap(tv => tv.blocks) : [b]));

// the fields a value draws as an ago: its own and its sub's
export const itemAgo = (i: { field: string; format?: Format; sub?: { field: string; format?: Format } }): string[] =>
	[...(i.format === 'ago' ? [i.field] : []), ...(i.sub?.format === 'ago' ? [i.sub.field] : [])];

// the fields any block of these draws as an ago, by its source (for a key
// made of the rows' shown times: keyedRows)
export function agoFields(blocks: Block[]): Map<string, Set<string>> {
	const out = new Map<string, Set<string>>();
	for (const b of allBlocks(blocks)) {
		const items = b.type === 'values' || b.type === 'table' ? lookingItems(b) : b.type === 'tile' ? [b.value] : [];
		for (const f of items.flatMap(itemAgo)) addAgo(out, (b as { source: string }).source, [f]);
	}
	return out;
}
export function addAgo(out: Map<string, Set<string>>, source: string, fields: string[]) {
	if (!fields.length) return;
	const set = out.get(source) ?? new Set<string>();
	for (const f of fields) set.add(f);
	out.set(source, set);
}

export interface FormJsonField {
	option: string;   // a computed field's: its name after a dot (never an option)
	label: string;
	type: FieldType | 'computed';
	help?: string;
	required?: boolean;
	validate?: ValidatorName;
	min?: number;
	max?: number;
	choices?: Choice[];
	choicesFrom?: ChoicesFrom;
	default?: string;
	placeholder?: string;
	depends?: Record<string, string[] | { not: string[] }>[];
	clearWhenHidden?: boolean;
	secret?: boolean; // a text field shown masked until asked (a password)
	// a field's calls and checks across rows (Widgets), where its place has
	// them: a button by the field (an action replying with fill), a value
	// worked out by a source from another field ({ row: OPTION } in its
	// call: from), never stored; no other row of the list (a child list:
	// of the parent) has the value; not the parent row's value, or where
	// a row has no parent another field's
	generate?: string;
	computed?: { source: string; value: string; from: string };
	unique?: boolean;
	within?: 'ports';  // a select of the row's ports as edited (a device type's)
	differsFrom?: { parent: string } | { field: string };
	// a textarea's: a file read into it too, as bytes (its base64 the text)
	file?: boolean;
	binary?: boolean;
}

// where a field is: a page's named section or list, a protocol's, a
// protocol's child list's, a built-in section's (section.fields); what the
// definition has for its generate and computed
export interface FieldPlace {
	in: 'page' | 'list' | 'proto' | 'child' | 'section' | 'device';
	actions: Map<string, Action>;
}

// What a list of fields' generate and computed call may take: a stored
// field of the same list, or one of others (a catalogue entry's).
export function fieldCalls(given: FormJsonField[], at: string, actions: Map<string, Action>, others: string[] = []): void {
	const stored = [...given.filter(f => f.type !== 'computed').map(f => f.option), ...others];
	for (const f of given) {
		if (f.computed && !stored.includes(f.computed.from)) throw new DefError(t('sewr.core.plugin-page.is_worked_out_from_which', '{at}: {option} is worked out from {from}, which isn\'t a field here', { at, option: f.option.slice(1), from: f.computed.from }));
		const a = f.generate ? actions.get(f.generate) : undefined;
		for (const r of a ? formValuesIn(a.call.params) : []) {
			if (!('row' in r)) throw new DefError(t('sewr.core.plugin-page.generate_takes_row_values', '{at}: a generate\'s call takes only the row\'s values', { at: `actions.${f.generate}` }));
			if (!stored.includes(r.row)) throw new DefError(t('sewr.core.plugin-page.no_field_in_the_row', '{at}: no field “{field}” in the row', { at: `actions.${f.generate}`, field: r.row }));
		}
	}
}

interface FormJsonBase {
	title: string;
	help?: string;
	readOnlyUnless?: string; // a source: without its data the section is read-only
	readOnlyNote?: string;
	fields: FormJsonField[];
	checks?: FieldCheck[]; // across its fields
}

// every section of a type, as rows (the form layer's RepeatedSection)
export interface FormJsonList {
	type: string;
	// a row's title: the option's value (or the first of options that
	// isn't empty, each cut to max characters with its label before it),
	// else (named sections) the section's name, else the fallback
	rowTitle: { option?: string; options?: { option: string; max?: number; label?: string }[]; fallback: string };
	summary?: { option: string; label?: string }[]; // a closed row's line: these values, each after its label
	add?: { label: string; values?: Record<string, UciValue> }; // what a new row starts with
	named?: { label: string; help?: string; placeholder?: string }; // the sections have names; a new row asks for one
	remove: boolean;
	sortable: boolean;
	empty?: string;
	rowValues?: RowValue[];  // per saved row, from a source called for it
	rowActions?: string[];   // buttons per saved row, each a call taking its values
}

// one named section ('@type[index]' for an anonymous one), or a list
export type FormJsonSection = FormJsonBase & ({ section: string } | FormJsonList);

// A `menu` contribution: a page, with the definition's inputs, sources and
// buttons it uses (directly, or through another: a source's then, a
// button's refresh).
export interface PluginPage {
	id: string;    // the definition's (its file's name, without .json)
	sub?: string;  // one of several pages of the definition
	path: string;  // #/p/ID, or #/p/ID/SUB
	title: string;
	english?: string; // its title's English, where it's worded otherwise (the built-in title clash compares this)
	group: PageGroup; // where the navigation lists it (Plugins unless the definition says)
	order?: number;   // its place among the group's pages (pages.ts)
	intro?: string;
	inputs: Map<string, Input>;
	sources: Map<string, Source>;
	actions: Map<string, Action>;
	blocks: Block[];
	form?: { config: string; sections: FormJsonSection[] };
}

// a definition's shared entries, by name, as checked (one with something
// the client doesn't know is there too, as far as it could be checked)
export interface Shared {
	id?: string; // the definition's
	builtIn?: true; // sewr's own (built-in-defs.ts): checked with BUILT_IN_CALLS
	inputs: Map<string, Input>;
	sources: Map<string, Source>;
	actions: Map<string, Action>;
}

// --- checking

export function choice(v: unknown, at: string): Choice {
	if (!Array.isArray(v) || v.length !== 2) throw new DefError(t('sewr.core.plugin-page.not_a_value_label_pair', '{at}: not a [value, label] pair', { at }));
	if (typeof v[0] !== 'string' || v[0].length > MAX.value || BAD_TEXT.test(v[0]) || v[0].includes('\n')) throw new DefError(t('sewr.core.check.not_a_valid_value', '{at}: not a valid value', { at }));
	return [v[0], text(v[1], `${at}[1]`, MAX.label)];
}

function strMap(v: unknown, at: string, place: Place = PLACE.label): Record<string, string> {
	if (!isObj(v)) throw new DefError(t('sewr.core.check.not_an_object', '{at}: not an object', { at }));
	const entries = Object.entries(v);
	if (entries.length > MAX.map) throw new DefError(t('sewr.core.check.more_than_entries', '{at}: more than {max} entries', { at, max: MAX.map }));
	const out: Record<string, string> = Object.create(null);
	for (const [k, x] of entries) {
		if (k.length > 64 || BAD_TEXT.test(k) || RESERVED.has(k)) throw new DefError(t('sewr.core.plugin-page.not_a_valid_key', '{at}: not a valid key', { at }));
		out[k] = text(x, `${at}.${k}`, MAX.label, false, place);
	}
	return out;
}

const format = (v: unknown, at: string): Format => (v === undefined ? 'text' : oneOf(v, at, FORMATS, 'format', 'text'));
// a format a value is drawn in apart from its row (a chart's numbers, a
// flow's sums, a protocol's status): not ago, which is a row's against its
// reply's time
export const rowlessFormat = (v: unknown, at: string, what: string): Format => {
	const f = format(v, at);
	if (f === 'ago') throw new DefError(t('sewr.core.plugin-page.isn_t_a_row_s', '{at}: {what} isn\'t a row\'s value as its reply came, which ago is drawn against', { at, what }));
	return f;
};

function where(v: unknown, at: string): Where | undefined {
	if (v === undefined) return undefined;
	if (!isObj(v)) throw new DefError(t('sewr.core.check.not_an_object', '{at}: not an object', { at }));
	const out: Where = Object.create(null);
	const entries = Object.entries(v);
	if (entries.length > 4) throw new DefError(t('sewr.core.plugin-page.more_than_4_fields', '{at}: more than 4 fields', { at }));
	for (const [k, x] of entries) {
		name(k, at, FIELD);
		out[k] = typeof x === 'string' ? [x] : list(x, `${at}.${k}`, 16, (s, a) => {
			if (typeof s !== 'string' || s.length > MAX.value) throw new DefError(t('sewr.core.check.not_a_value', '{at}: not a value', { at: a }));
			return s;
		}, 1);
	}
	return out;
}

// a rpcd file path: absolute, no . or .. or empty names (an ACL pattern
// with a * could otherwise match a path that leads elsewhere), no spaces
// (exec's ACL check joins the arguments with spaces)
export function filePath(v: unknown, at: string): string {
	if (typeof v !== 'string' || v.length > 256 || !v.startsWith('/') || /[\s\x00-\x1f\x7f*?[\]]/.test(v)
		|| v.split('/').slice(1).some(p => p === '' || p === '.' || p === '..')) throw new DefError(t('sewr.core.plugin-page.not_an_absolute_path', '{at}: not an absolute path', { at }));
	return v;
}

// objects a page never calls: the session itself, UCI (the form layer
// does that, with rollback), sewr's own plugins and rpcd's system calls
const DENIED_OBJECT = (o: string) => ['session', 'uci', 'rpc-sys'].includes(o) || o === 'sewr' || o.startsWith('sewr-');
// The exemption (rule 6): sewr's own calls a built-in definition may make,
// those the built-in pages it replaces make (System log, Kernel log,
// Processes, Connections): methods that read, from a source or a button,
// and kill, from a button only. Only when the client checks its own
// definitions says so (builtIn: built-in-defs.ts), never a definition.
export const BUILT_IN_CALLS: Readonly<Record<string, Readonly<{ read: readonly string[]; button: readonly string[] }>>> = Object.freeze({
	'sewr-monitor': Object.freeze({ read: Object.freeze(['dmesg', 'processes', 'conntrack']), button: Object.freeze(['kill']) }),
});
const builtInCall = (object: string, method: string) => own(BUILT_IN_CALLS, object)
	&& (BUILT_IN_CALLS[object].read.includes(method) || BUILT_IN_CALLS[object].button.includes(method));
// What a source (made on its own: on load and on polls) may call: methods
// that read, by name. A verb alone or followed by _ or a capital (get,
// get_status, getFeatures), with nothing after it that names an effect
// (get_and_reset, listAndDelete, getDown: an effect word anywhere in the
// rest, so getSettings and getAddress are buttons too, or one of its
// words, split at _, - and capitals, one of EFFECTS); or a read method by
// name on the one object known to have it (iwinfo's lists, dhcp's leases:
// elsewhere the same name can do something, as procd's service state
// starts and stops services). Anything else (a watchdog, a DHCP renew, an
// event, a channel switch) only from a button. rpcd's ACL decides in the
// end.
const READ_VERB = /^(get|list|status|info|dump|show|read|stat|board|query|history|latest|count|lookup)([A-Z_].*)?$/;
const EFFECT_WORD = /set|reset|del|clear|flush|write|start|stop|kill|add|remove/i;
const EFFECTS = new Set(['set', 'reset', 'del', 'delete', 'clear', 'flush', 'write', 'start', 'stop', 'kill', 'add', 'remove', 'reboot', 'down', 'up',
	'renew', 'release', 'event', 'switch', 'watchdog', 'factory', 'init', 'restart', 'reload', 'apply', 'exec', 'run', 'call', 'send', 'kick', 'ban',
	'upgrade', 'install', 'update', 'commit', 'rename', 'create', 'destroy', 'enable', 'disable', 'notify', 'trigger', 'wake', 'scan', 'connect',
	'disconnect', 'deauth', 'cancel', 'abort', 'save', 'import', 'export']);
const effectIn = (rest: string) => EFFECT_WORD.test(rest) || rest.split(/[_-]|(?=[A-Z])/).some(w => EFFECTS.has(w.toLowerCase()));
const READ_METHODS: Record<string, string[]> = {
	iwinfo: ['assoclist', 'freqlist', 'txpowerlist', 'countrylist', 'devices'],
	dhcp: ['ipv4leases', 'ipv6leases'],
};
export function isReadMethod(m: string, object?: string): boolean {
	const v = READ_VERB.exec(m);
	if (v) return !effectIn(v[2] ?? '');
	return object !== undefined && own(READ_METHODS, object) && READ_METHODS[object].includes(m);
}
// Whether a name that isn't a read word names an effect: a read verb with
// an effect after it, an effect word or one of EFFECTS among its words,
// or `state` as the whole name (procd's service state). Such a call from a
// source is a fault; any other name the client doesn't know as a read word
// a newer client may (its read words grow), so that's unknown().
const namesEffect = (m: string) => READ_VERB.test(m) || m === 'state' || effectIn(m);
function sourceMethod(object: string, method: string, at: string): void {
	if (isReadMethod(method, object) || (object === 'file' && method === 'exec')) return;
	if (namesEffect(method) || object === 'file') throw new DefError(t('sewr.core.plugin-page.isn_t_a_method_that', '{at}: {object} {method} isn\'t a method that reads: only a button may call it', { at, object, method }));
	unknown(at, t('sewr.core.plugin-page.isn_t_a_method_this', '{object} {method} isn\'t a method this client knows to only read: only a button may call it', { object, method }));
}

// commands that run another command given as arguments (or a script):
// never a readonlyExec source, whatever their first argument says
export const WRAPPERS = new Set(['env', 'busybox', 'sh', 'ash', 'bash', 'dash', 'zsh', 'xargs', 'timeout', 'nohup', 'nice', 'ionice', 'chrt', 'taskset',
	'setsid', 'chroot', 'su', 'sudo', 'doas', 'start-stop-daemon', 'flock', 'watch', 'time', 'strace', 'ucode', 'lua', 'perl', 'python', 'python3',
	'awk', 'gawk', 'find', 'ubus', 'jsonfilter', 'sed', 'eval', 'exec', 'script', 'run-parts', 'logger', 'procd', 'service']);
// A readonlyExec command's arguments: a read subcommand (history) or one
// of a few output format options (vnstat --json; -c json|csv|tsv for nlbw only), then bare
// words only; after -c json, nlbw's -g (grouping) and -o (order, - for
// descending) with their values. A guardrail against a careless
// definition running something on its own: rpcd's exec ACL, exact command
// lines, is the boundary. A first argument that names an effect (start) is
// a fault; one that's only not a read word the client knows, unknown().
const FORMAT_OPTIONS = [['--json'], ['--xml'], ['-c', 'json'], ['-c', 'csv'], ['-c', 'tsv']];
const BARE = /^[A-Za-z0-9_.:,][A-Za-z0-9_.:,/=+-]*$/;
const NLBW_VALUE: Record<string, RegExp> = { '-g': /^[a-z0-9_]+(,[a-z0-9_]+)*$/, '-o': /^-?[a-z0-9_]+(,-?[a-z0-9_]+)*$/ };
function readsArgs(command: string, args: Json[], inputs: Map<string, Input>, at: string): void {
	const word = (a: Json) => (typeof a === 'string' ? BARE.test(a)
		: isObj(a) && typeof a.input === 'string' && !inputs.get(a.input)?.text && !!inputs.get(a.input)?.choices.every(([c]) => BARE.test(c)));
	const refuse = () => {
		throw new DefError(t('sewr.core.plugin-page.is_not_a_read_subcommand', '{at}: “{subcommand}” is not a read subcommand with plain arguments: only a button may run it', { at, subcommand: String(args[0] ?? '').slice(0, 20) }));
	};
	// -c FORMAT is nlbw's: another command's -c may mean anything
	const opt = FORMAT_OPTIONS.find(o => (o[0] !== '-c' || command.split('/').pop() === 'nlbw') && o.every((x, i) => args[i] === x));
	let rest: Json[];
	if (opt) rest = args.slice(opt.length);
	else if (typeof args[0] === 'string' && isReadMethod(args[0])) rest = args.slice(1);
	else if (typeof args[0] === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(args[0]) && !namesEffect(args[0])) {
		unknown(at, t('sewr.core.plugin-page.not_a_read_subcommand', '“{subcommand}” isn\'t a subcommand this client knows to only read: only a button may run it', { subcommand: args[0] }));
		rest = args.slice(1);
	} else return refuse();
	const nlbw = opt?.[0] === '-c';
	for (let i = 0; i < rest.length; i++) {
		const a = rest[i];
		if (nlbw && typeof a === 'string' && own(NLBW_VALUE, a)) {
			const v = rest[++i];
			if (typeof v !== 'string' || !NLBW_VALUE[a].test(v)) refuse();
		} else if (!word(a)) refuse();
	}
}
// a button that opens a page: nothing to ask rpcd (callChecks), nothing to call
export const NO_CALL: CallSpec = { object: '', method: '' };

const FILE_METHODS = { source: ['read', 'stat', 'list', 'exec'], action: ['exec'] };

// Placeholders a parameter may be: { input: ID }, an input's choice; and
// form values (Form values in calls): { row: OPTION } and { parent:
// OPTION } (a row's or its parent's value, .name its section's name: a
// row action's, a computed field's source), { field: NAME } (a button's
// panel field). What they name is checked where they're used (the slot).
// { host: true } is the router's address as the client reaches it: a panel
// field's default, or a button's parameter. { upload: true } is the id of
// the upload the page's upload block holds, checked: a button's parameter
// (an actions block's, on a page with an upload block), to ID-sewr only.
const FORM_VALUES = ['row', 'parent', 'field'] as const;
export type FormValueRef = { row: string } | { parent: string } | { field: string };
const REF = /^(\.name|[A-Za-z0-9_]{1,64})$/;

// the form values a call's parameters take
export const formValuesIn = (p: Json): FormValueRef[] => formValuesInCall({ params: p });

// whether a call's parameters take the router's address
export const takesHost = (p: Json): boolean => (Array.isArray(p) ? p.some(takesHost)
	: isObj(p) ? (Object.keys(p).length === 1 && p.host === true) || Object.values(p).some(takesHost) : false);

// whether a call's parameters take the upload's id
export const takesUpload = (p: Json): boolean => (Array.isArray(p) ? p.some(takesUpload)
	: isObj(p) ? (Object.keys(p).length === 1 && p.upload === true) || Object.values(p).some(takesUpload) : false);

function params(v: unknown, at: string, inputs: Map<string, Input>, depth = 0): Json {
	if (depth > MAX.paramsDepth) throw new DefError(t('sewr.core.plugin-page.nested_too_deeply', '{at}: nested too deeply', { at }));
	if (typeof v === 'string') {
		if (v.length > MAX.paramString || BAD_TEXT.test(v)) throw new DefError(t('sewr.core.plugin-page.not_a_valid_string', '{at}: not a valid string', { at }));
		return v;
	}
	if (typeof v === 'number' || typeof v === 'boolean') return v;
	if (Array.isArray(v)) return list(v, at, MAX.paramsArray, (x, a) => params(x, a, inputs, depth + 1));
	if (isObj(v)) {
		// (a call's parameters are named: `input`, `row`, … alone at the top is no placeholder)
		if (depth === 0 && (own(v, 'input') || FORM_VALUES.some(p => own(v, p) && Object.keys(v).length === 1))) throw new DefError(`${at}: a placeholder as the whole of them: name the parameter ({ "name": { ... } })`);
		if (own(v, 'input')) {
			keys(v, at, ['input']);
			const id = name(v.input, `${at}.input`, ID);
			if (!inputs.has(id)) throw new DefError(t('sewr.core.plugin-page.no_input', '{at}: no input “{id}”', { at, id }));
			return { input: id };
		}
		const ref = Object.keys(v).length === 1 && FORM_VALUES.find(p => own(v, p));
		if (ref) return { [ref]: name(v[ref], `${at}.${ref}`, ref === 'field' ? FIELD : REF) };
		if (depth > 0 && Object.keys(v).length === 1 && own(v, 'host')) {
			if (v.host !== true) throw new DefError(`${at}.host: not true`);
			return { host: true };
		}
		if (depth > 0 && Object.keys(v).length === 1 && own(v, 'upload')) {
			if (v.upload !== true) throw new DefError(`${at}.upload: not true`);
			return { upload: true };
		}
		const out: Record<string, Json> = {};
		for (const [k, x] of Object.entries(v)) {
			if (!/^[A-Za-z0-9_]{1,64}$/.test(k) || RESERVED.has(k)) throw new DefError(t('sewr.core.plugin-page.not_a_valid_key', '{at}: not a valid key', { at }));
			if (k === 'ubus_rpc_session') throw new DefError(t('sewr.core.plugin-page.ubus_rpc_session_is_the', '{at}: ubus_rpc_session is the caller\'s', { at }));
			out[k] = params(x, `${at}.${k}`, inputs, depth + 1);
		}
		return out;
	}
	throw new DefError(t('sewr.core.check.not_a_value', '{at}: not a value', { at }));
}

const inputsIn = (p: Json): string[] => (Array.isArray(p) ? p.flatMap(inputsIn)
	: isObj(p) ? (typeof p.input === 'string' && Object.keys(p).length === 1 ? [p.input] : Object.values(p).flatMap(inputsIn)) : []);

function callSpec(v: Record<string, unknown>, at: string, inputs: Map<string, Input>, kind: 'source' | 'action', id: string, builtIn = false): CallSpec {
	const object = name(v.object, `${at}.object`, OBJECT);
	const method = name(v.method, `${at}.method`, METHOD);
	// sewr's own call, for a built-in definition (BUILT_IN_CALLS)
	const sewrs = builtIn && builtInCall(object, method);
	if (DENIED_OBJECT(object) && !sewrs) throw new DefError(t('sewr.core.plugin-page.a_page_may_not_call', '{built_in, select, yes {{at}: a page may not call {object} {method}} other {{at}: a page may not call {object}}}', { at, object, built_in: builtIn ? 'yes' : 'no', method }));
	// a built-in has no plugin of its own: ID-sewr would be a package's
	if (builtIn && object === `${id}-sewr`) throw new DefError(t('sewr.core.plugin-page.a_built_in_definition_has', '{at}: a built-in definition has no object of its own ({id}-sewr is a package\'s)', { at, id }));
	if (kind === 'source') {
		if (!sewrs) sourceMethod(object, method, at);
		else if (!BUILT_IN_CALLS[object].read.includes(method)) throw new DefError(t('sewr.core.plugin-page.isn_t_a_method_that', '{at}: {object} {method} isn\'t a method that reads: only a button may call it', { at, object, method }));
	}
	const p = own(v, 'params') ? params(v.params, `${at}.params`, inputs) : undefined;
	// a form's values (a key, a pasted file) go only to the package's own
	// object, which checks them as data: never to file exec or another; a
	// row's values to sewr's own call too, for a built-in (kill's pid)
	if (isObj(p) && Object.keys(p).length === 1 && ([...FORM_VALUES, 'input'].some(k => own(p, k) && typeof p[k] === 'string') || p.host === true || p.upload === true)) throw new DefError(`${at}.params: a placeholder as the whole of them (a call's parameters are named)`);
	// (a built-in has no object of its own: what goes only to it, it never sends)
	const ownOnly = (what: string) => new DefError(builtIn ? t('sewr.core.plugin-page.a_built_in_s_call', '{at}: a built-in\'s call takes only a row\'s values', { at }) : t('sewr.core.plugin-page.goes_only_to_the_definition', '{at}: {what} goes only to the definition\'s own object, {id}-sewr', { at, what, id }));
	const values = formValuesIn(p);
	if (values.length && object !== `${id}-sewr` && !(sewrs && values.every(x => 'row' in x))) {
		if (builtIn && values.every(x => 'row' in x)) throw new DefError(t('sewr.core.plugin-page.a_built_ins_call', '{at}: a built-in\'s call with a row\'s values goes only to sewr\'s own ({object} {method} isn\'t one)', { at, object, method }));
		throw ownOnly('a call with a form\'s values');
	}
	if (kind === 'source' && values.some(x => 'field' in x)) throw new DefError(`${at}.params: a source has no panel fields`);
	if (takesHost(p)) {
		if (object !== `${id}-sewr`) throw ownOnly('a call with the router\'s address');
		// a source's answer would differ by how a client reaches the router
		if (kind === 'source') unknown(at, t('sewr.core.plugin-page.the_router_s_address_in', 'the router\'s address in a source'));
	}
	// the upload's id: a button's, to the object that holds the upload
	if (takesUpload(p)) {
		if (kind === 'source') throw new DefError(t('sewr.core.plugin-page.a_source_takes_no_upload', '{at}: a source takes no upload\'s id: only a button does', { at }));
		if (object !== `${id}-sewr`) throw ownOnly('a call with the upload\'s id');
	}
	if (p !== undefined && !isObj(p)) throw new DefError(`${at}.params: not an object`);
	if (JSON.stringify(p ?? {}).length > MAX.paramsBytes) throw new DefError(`${at}.params: too long`);
	if (inputsIn(p).length > 1) throw new DefError(`${at}.params: at most one input`);
	if (kind === 'action' && inputsIn(p).length) throw new DefError(`${at}.params: a button's call is fixed`);
	// what's typed goes only to the package's own object, which checks it as
	// data: never to file exec (an argument, even without a shell, may be
	// read as an option: -o FILE) or another object's call
	const typed = inputsIn(p).find(i => inputs.get(i)?.text);
	if (typed && object !== `${id}-sewr`) throw ownOnly(`input ${typed} is typed: a call with it`);
	if (object === 'file') {
		if (!FILE_METHODS[kind].includes(method)) throw new DefError(t('sewr.core.plugin-page.file_isn_t_allowed_here', '{at}: file {method} isn\'t allowed here', { at, method }));
		const q = p as Record<string, Json> | undefined;
		if (method === 'exec') {
			keys(q, `${at}.params`, ['command', 'params'], ['command']);
			filePath(q!.command, `${at}.params.command`);
			const args = own(q!, 'params') ? list(q!.params, `${at}.params.params`, MAX.paramsArray, (x, a) => {
				if (isObj(x) && typeof x.input === 'string') return x;
				if (typeof x !== 'string' || /[\x00-\x1f\x7f]/.test(x)) throw new DefError(t('sewr.core.plugin-page.not_a_plain_argument', '{at}: not a plain argument', { at: a }));
				return x;
			}) : [];
			// a command run on its own: marked read-only by the definition,
			// and its first argument a subcommand that reads (history, status)
			if (kind === 'source') {
				if (v.readonlyExec !== true) throw new DefError(t('sewr.core.plugin-page.a_source_runs_a_command', '{at}: a source runs a command only with "readonlyExec": true', { at }));
				if (WRAPPERS.has(String(q!.command).split('/').pop()!)) throw new DefError(t('sewr.core.plugin-page.runs_other_commands_only', '{at}: {command} runs other commands: only a button may run it', { at, command: String(q!.command) }));
				readsArgs(String(q!.command), args, inputs, at);
			}
		} else {
			keys(q, `${at}.params`, ['path'], ['path']);
			filePath(q!.path, `${at}.params.path`);
		}
	}
	const types = own(v, 'types') ? callTypes(v.types, `${at}.types`, p, inputs) : undefined;
	return { object, method, ...(p !== undefined ? { params: p } : {}), ...(types ? { types } : {}) };
}

// A call's "types": a param (at the top, as rpcd types a plugin's
// arguments) sent as other than a string, its value a placeholder (a row's,
// a parent's, a panel field's or an input's value; a fixed value goes as
// written): "int", a 32-bit integer; a type this client doesn't know
// leaves the call out (rule 7). An input it marks int offers only those:
// a select's own choices are, a text input's text must be (inputChoices).
function callTypes(v: unknown, at: string, p: Json | undefined, inputs: Map<string, Input>): ParamTypes {
	if (!isObj(v)) throw new DefError(t('sewr.core.check.not_an_object', '{at}: not an object', { at }));
	const out: ParamTypes = {};
	for (const [k, tv] of Object.entries(v)) {
		const x = isObj(p) && own(p, k) ? p[k] : undefined;
		if (x === undefined) throw new DefError(`${at}.${k.slice(0, 64)}: no parameter “${k.slice(0, 64)}”`);
		const placeholder = isObj(x) && Object.keys(x).length === 1 && [...FORM_VALUES, 'input'].some(r => typeof x[r] === 'string');
		if (!placeholder) throw new DefError(`${at}.${k}: not a row's, a parent's, a field's or an input's value (a fixed one is sent as written)`);
		// a type this client doesn't know is recorded (oneOf), not stored or checked
		if (!(PARAM_TYPES as readonly unknown[]).includes(tv)) { oneOf(tv, `${at}.${k}`, PARAM_TYPES, t('sewr.core.plugin-page.param_type', 'param type'), 'int'); continue; }
		out[k] = tv as ParamTypes[string];
		const i = typeof x.input === 'string' ? inputs.get(x.input) : undefined;
		const bad = i && !i.text ? i.choices.find(([c]) => int32(c) === undefined) : undefined;
		if (bad) throw new DefError(t('sewr.core.plugin-page.input_choice_not_int32', '{at}: input {input}\'s choice “{choice}” isn\'t {int32_text}', { at: `${at}.${k}`, input: String(x.input), choice: bad[0].slice(0, 40), int32_text: INT32_TEXT() }));
	}
	return out;
}

function parseSpec(v: unknown, at: string): Parse {
	const o = keys(v, at, ['as', 'from', 'path', 'columns', 'columnsAt'], ['as']);
	const as = oneOf(o.as, `${at}.as`, ['json', 'tsv', 'job', 'file'], 'parse.as', 'json');
	if (as === 'job' || as === 'file') {
		keys(o, at, ['as']);
		return { as };
	}
	if (as === 'json') {
		if (own(o, 'columns')) throw new DefError(`${at}.columns: json takes from, path and columnsAt, not columns`);
		const path = own(o, 'path') ? list(o.path, `${at}.path`, MAX.path, (x, a) => (x === '*' ? x : name(x, a, FIELD))) : [];
		if (path.filter(x => x === '*').length > 2) throw new DefError(`${at}.path: at most two *`);
		if (own(o, 'columnsAt') && path.includes('*')) throw new DefError(`${at}.columnsAt: not with a * in the path`);
		const columnsAt = own(o, 'columnsAt') ? list(o.columnsAt, `${at}.columnsAt`, MAX.path, (x, a) => name(x, a, FIELD), 1) : undefined;
		return { as: 'json', ...(own(o, 'from') ? { from: name(o.from, `${at}.from`, FIELD) } : {}), path, ...(columnsAt ? { columnsAt } : {}) };
	}
	if (own(o, 'path') || own(o, 'columnsAt')) throw new DefError(`${at}.${own(o, 'path') ? 'path' : 'columnsAt'}: tsv takes from and columns`);
	return {
		as: 'tsv',
		...(own(o, 'from') ? { from: name(o.from, `${at}.from`, FIELD) } : {}),
		columns: own(o, 'columns') ? list(o.columns, `${at}.columns`, 32, (x, a) => name(x, a, FIELD)) : [],
	};
}

// a value
// (sources: a page's or a card's, where a value may be looked up; elsewhere
// lookup is a key this client doesn't know; column: a table's, which may
// be a rate, checked with its table: rateColumns)
export function item(v: unknown, at: string, sub = false, sources?: Map<string, Source>, column = false): Item {
	const o = keys(v, at, sub ? ['field', 'format', 'map', 'prefix'] : ['label', 'field', 'format', 'map', 'prefix', 'empty', 'sub', ...(sources ? ['lookup'] : []), ...(column ? ['rate'] : [])], sub ? ['field'] : ['label', 'field']);
	const prefix = optText(o, 'prefix', at, 8);
	const empty = optText(o, 'empty', at, MAX.label);
	const out: Item = {
		...(empty ? { empty } : {}),
		label: sub ? '' : text(o.label, `${at}.label`, MAX.label),
		field: name(o.field, `${at}.field`, FIELD),
		format: format(o.format, `${at}.format`),
		...(own(o, 'map') ? { map: strMap(o.map, `${at}.map`) } : {}),
		...(prefix ? { prefix } : {}),
		...(own(o, 'sub') ? { sub: item(o.sub, `${at}.sub`, true) } : {}),
	};
	if (sources && own(o, 'lookup')) out.lookup = lookup(o.lookup, `${at}.lookup`, sources, out);
	if (column && own(o, 'rate')) out.rate = rateDef(o.rate, `${at}.rate`, out.field, out, knownFormat(o.format));
	return out;
}

// --- rates across polls (rates.ts): a table column's, a flow's

// the formats a rate is drawn in: amounts (a count, bits or bytes a
// second, a ratio as percent; bytes, only a ratio's: a rate a second in
// bytes is bytes-rate's, with its /s)
export const RATE_FORMATS: readonly Format[] = ['number', 'bps', 'bytes-rate', 'bytes', 'percent'];

// a rate's scale or a chart's (over 0, at most RATE_SCALE_MAX)
function scaleOf(v: unknown, at: string): number {
	if (typeof v !== 'number' || !(v > 0 && v <= RATE_SCALE_MAX)) throw new DefError(t('sewr.core.plugin-page.not_a_rate_scale', '{at}: not a number over 0, at most {rate_scale_max}', { at, rate_scale_max: RATE_SCALE_MAX }));
	return v;
}

// a rate: its counter (of), the whole it's a part of (per), its scale,
// fromZero (a row new since the poll before counted from 0: per second
// only, the whole a part is of isn't the row's); field: where it goes,
// neither of them; drawn (a column's, a flow's value) in an amount's
// format without a map (known: the format is one this client knows; one
// it doesn't has left the contribution out already)
const knownFormat = (f: unknown) => f === undefined || FORMATS.includes(f as Format);
function rateDef(v: unknown, at: string, field: string, drawn: { format: Format; map?: Record<string, string> }, known: boolean): RateDef {
	const o = keys(v, at, ['of', 'per', 'scale', 'fromZero'], ['of']);
	const of = name(o.of, `${at}.of`, FIELD);
	const per = own(o, 'per') ? name(o.per, `${at}.per`, FIELD) : undefined;
	if (per === of) throw new DefError(`${at}.per: the counter itself (${of})`);
	if (field === of || field === per) throw new DefError(t('sewr.core.plugin-page.its_field_is_where_the', '{at}: its field ({field}) is where the rate goes, not a counter it\'s worked out from', { at, field }));
	const scale = own(o, 'scale') ? scaleOf(o.scale, `${at}.scale`) : undefined;
	if (own(o, 'fromZero') && o.fromZero !== true) throw new DefError(`${at}.fromZero: only true`);
	if (o.fromZero && per !== undefined) throw new DefError(`${at}.fromZero: a rate a second's only (a part's whole before isn't the row's)`);
	if (known && !RATE_FORMATS.includes(drawn.format)) throw new DefError(t('sewr.core.plugin-page.a_rate_is_drawn_as', '{at}: a rate is drawn as an amount ({rate_formats}), not {format}', { at, rate_formats: RATE_FORMATS.join(', '), format: drawn.format }));
	if (drawn.format === 'bytes' && per === undefined) throw new DefError(t('sewr.core.plugin-page.a_rate_a_second_in', '{at}: a rate a second in bytes is drawn as bytes-rate (bytes has no /s; only a rate with per is bytes)', { at }));
	if (drawn.map) throw new DefError(t('sewr.core.plugin-page.a_rate_is_a_number', '{at}: a rate is a number, not a mapped text (no map)', { at }));
	return { of, ...(per !== undefined ? { per } : {}), ...(scale !== undefined ? { scale } : {}), ...(o.fromZero ? { fromZero: true as const } : {}) };
}

// A block's rateBy: the fields its rows are matched by across polls, each
// once, none a field a rate goes in; only with a rate, and of a polled source
function rateBy(o: Record<string, unknown>, at: string, rated: string[], source: Source | undefined, src: string): { rateBy?: string[] } {
	if (!own(o, 'rateBy')) {
		if (rated.length) throw new DefError(`${at}.rateBy: a rate needs the fields its rows are matched by across polls`);
		return {};
	}
	const by = list(o.rateBy, `${at}.rateBy`, RATE_BY_MAX, (x, a) => name(x, a, FIELD), 1);
	if (new Set(by).size < by.length) throw new DefError(`${at}.rateBy: a field twice`);
	if (!rated.length) throw new DefError(`${at}.rateBy: no rate to match rows for`);
	const f = by.find(x => rated.includes(x));
	if (f !== undefined) throw new DefError(`${at}.rateBy: “${f}” is where a rate goes`);
	if (!source?.poll) throw new DefError(`${at}.rateBy: source ${src} has no poll (a rate is across polls)`);
	return { rateBy: by };
}

// a table's rate columns' fields, each with one rate: none of them a
// value matched as it is (where, latestBy, the least, the field grouped
// by, a state's lists: a threshold, atLeast, is a rate's)
function rateColumns(columns: Item[], at: string, b: { where?: Where; latestBy?: string; least?: { field: string }; groupBy?: { field: string }; state?: RowStateDef }): string[] {
	const rates = new Map<string, string>();
	for (const c of columns) if (c.rate) {
		const r = JSON.stringify(c.rate);
		if (rates.has(c.field) && rates.get(c.field) !== r) throw new DefError(`${at}.columns: “${c.field}” is two rates`);
		rates.set(c.field, r);
	}
	const fields = [...rates.keys()];
	const matched = (f: string | undefined, where: string) => {
		if (f !== undefined && rates.has(f)) throw new DefError(`${at}.${where}: “${f}” is a rate, never one value as it was`);
	};
	for (const f of Object.keys(b.where ?? {})) matched(f, 'where');
	matched(b.latestBy, 'latestBy');
	matched(b.least?.field, 'least.field');
	matched(b.groupBy?.field, 'groupBy.field');
	if (!b.state?.atLeast) matched(b.state?.field, 'state.field');
	// (a counter that's a rate's field too: worked out from another's)
	for (const c of columns) if (c.rate) for (const f of [c.rate.of, c.rate.per]) if (f !== undefined && rates.has(f)) throw new DefError(`${at}.columns: “${f}” is a rate, and a counter a rate is worked out from`);
	return fields;
}

// a value's lookup: a source of rows, two of its fields; the value one of
// format text without a map (a map names the value already)
function lookup(v: unknown, at: string, sources: Map<string, Source>, i: Pick<Item, 'format' | 'map'>): Lookup {
	const o = keys(v, at, ['source', 'key', 'value', 'type'], ['source', 'key', 'value']);
	const id = rowsSource(name(o.source, `${at}.source`, ID), at, sources, undefined, 'a row\'s or form\'s value');
	if (i.format !== 'text' || i.map) throw new DefError(t('sewr.core.plugin-page.only_a_value_of_format', '{at}: only a value of format text without a map is looked up', { at }));
	return {
		source: id, key: name(o.key, `${at}.key`, FIELD), value: name(o.value, `${at}.value`, FIELD),
		...(own(o, 'type') ? { type: oneOf<'mac'>(o.type, `${at}.type`, ['mac'], 'type', 'mac') } : {}),
	};
}

// A source of the definition's that a block or a lookup reads (as: a job or
// a file, else rows), one that takes no form's value (takes: how a message
// says what it takes)
function rowsSource(id: string, at: string, sources: Map<string, Source>, as?: 'job' | 'file', takes = 'a form\'s value'): string {
	const s = sources.get(id);
	if (!s) throw new DefError(t('sewr.core.check.no_source', '{at}: no source “{id}”', { at, id }));
	if (takesFormValues(s)) throw new DefError(t('sewr.core.plugin-page.source_takes_only_a_computed', '{at}: source {id} takes {takes}: only a computed field uses it', { at, id, takes }));
	if (as ? s.parse.as !== as : s.parse.as === 'job' || s.parse.as === 'file') throw new DefError((as ? t('sewr.core.plugin-page.source_doesnt_read', '{at}: source {id} doesn\'t read a {as}', { at, id, as }) : t('sewr.core.check.source_reads_not_rows', '{at}: source {id} reads a {as}, not rows', { at, id, as: s.parse.as })));
	return id;
}

const VALIDATORS = Object.keys(validators) as ValidatorName[];
export const FIELD_TYPES: FieldType[] = ['text', 'number', 'select', 'flag', 'list', 'textarea'];

// A form field as a definition gives it (place: where it is: unique on any
// list, differsFrom where a row has something else to differ from).
export function formField(v: unknown, at: string, sources: Map<string, Source>, place: FieldPlace): FormJsonField {
	if (isObj(v) && v.type === 'computed') return computedField(v, at, sources);
	const differs = place.in === 'child' ? 'parent' : place.in === 'proto' || place.in === 'section' || place.in === 'device' ? 'field' : undefined;
	const o = keys(v, at, ['option', 'label', 'type', 'help', 'required', 'validate', 'min', 'max', 'choices', 'choicesFrom', 'default',
		'placeholder', 'depends', 'clearWhenHidden', 'secret', 'file', 'binary', 'generate', ...(place.in !== 'page' ? ['unique'] : []), ...(differs ? ['differsFrom'] : []), ...(place.in === 'device' ? ['within'] : [])],
		['option', 'label', 'type']);
	const known = FIELD_TYPES.includes(o.type as FieldType);
	const type = oneOf(o.type, `${at}.type`, FIELD_TYPES, t('sewr.core.plugin-page.field_type', 'field type'), 'text');
	const f: FormJsonField = { option: name(o.option, `${at}.option`, OPTION), label: text(o.label, `${at}.label`, MAX.label), type };
	if (own(o, 'generate')) {
		const id = name(o.generate, `${at}.generate`, ID);
		const a = place.actions.get(id);
		if (!a) throw new DefError(`${at}.generate: no action “${id}”`);
		if (a.reply !== 'fill' || a.fields?.length) throw new DefError(`${at}.generate: ${id} isn't a button that fills the form without a panel`);
		if (known && type !== 'text') throw new DefError(`${at}.generate: only for text fields`);
		pageKeys(a, `actions.${id}`, 'a form\'s Generate');
		if (takesHost(a.call.params)) unknown(`actions.${id}`, t('sewr.core.plugin-page.generate_with_host', 'a form\'s Generate with the router\'s address'));
		if (takesUpload(a.call.params)) unknown(`actions.${id}`, t('sewr.core.plugin-page.generate_with_upload', 'a form\'s Generate with an upload\'s id'));
		f.generate = id;
	}
	if (place.in !== 'page' && own(o, 'unique')) f.unique = bool(o.unique, `${at}.unique`);
	if (differs && own(o, 'differsFrom')) {
		const other = name(keys(o.differsFrom, `${at}.differsFrom`, [differs], [differs])[differs], `${at}.differsFrom.${differs}`, OPTION);
		f.differsFrom = differs === 'parent' ? { parent: other } : { field: other };
	}
	const help = optText(o, 'help', at, 400, false, PLACE.help);
	if (help) f.help = help;
	if (own(o, 'required')) f.required = bool(o.required, `${at}.required`);
	if (own(o, 'validate')) {
		f.validate = oneOf(o.validate, `${at}.validate`, VALIDATORS, 'validator', VALIDATORS[0]);
		if (known && type !== 'text' && type !== 'list') throw new DefError(`${at}.validate: only for text and list fields`);
	}
	for (const k of ['min', 'max'] as const) if (own(o, k)) {
		if (known && type !== 'number') throw new DefError(`${at}.${k}: only for number fields`);
		f[k] = int(o[k], `${at}.${k}`, -1e9, 1e9);
	}
	if (own(o, 'choices')) f.choices = list(o.choices, `${at}.choices`, MAX.fieldChoices, choice);
	if (own(o, 'choicesFrom')) {
		f.choicesFrom = choicesFrom(o.choicesFrom, `${at}.choicesFrom`, true);
		const { source } = f.choicesFrom;
		if (!sources.has(source)) throw new DefError(`${at}.choicesFrom: no source “${source}”`);
		hasRows(sources.get(source)!, source, `${at}.choicesFrom`);
		if (f.choicesFrom.typed && known && type !== 'select') throw new DefError(`${at}.choicesFrom.typed: only for a select`);
	}
	// what depends on the field's type, only for a type the client knows
	if (known && (f.choices || f.choicesFrom) && type !== 'select' && type !== 'list') throw new DefError(t('sewr.core.plugin-page.choices_only_for_select_and', '{at}: choices only for select and list fields', { at }));
	// one of the row's ports, as edited (a device type's: device-slot.ts)
	if (own(o, 'within')) {
		if (o.within === 'ports') f.within = 'ports';
		else unknown(`${at}.within`, t('sewr.core.plugin-page.unknown_within', 'unknown within'));
		if (known && type !== 'select') throw new DefError(`${at}.within: only for a select`);
	}
	if (known && type === 'select' && !f.choices && !f.choicesFrom && !own(o, 'within')) throw new DefError(t('sewr.core.plugin-page.a_select_needs_choices', '{at}: a select needs choices', { at }));
	// a placeholder as words: a text ({ text, key }), an example unless it says
	if (isObj(o.placeholder)) {
		const tv = text(o.placeholder, `${at}.placeholder`, MAX.label, false, PLACE.example);
		if (tv) f.placeholder = tv;
	}
	for (const k of ['default', 'placeholder'] as const) if (own(o, k) && !(k === 'placeholder' && isObj(o[k]))) {
		const s = o[k];
		if (typeof s !== 'string' || s.length > MAX.value || BAD_TEXT.test(s) || s.includes('\n')) throw new DefError(`${at}.${k}: not a valid value`);
		f[k] = s;
	}
	if (own(o, 'depends')) {
		const sets = Array.isArray(o.depends) ? o.depends : [o.depends];
		f.depends = list(sets, `${at}.depends`, MAX.depends, (set, a) => {
			if (!isObj(set) || !Object.keys(set).length) throw new DefError(t('sewr.core.check.not_an_object', '{at}: not an object', { at: a }));
			const out: Record<string, string[] | { not: string[] }> = {};
			for (const [opt, want] of Object.entries(set)) {
				name(opt, a, OPTION);
				const values = (x: unknown, b: string) => (typeof x === 'string' ? [x] : list(x, b, 32, (s, c) => {
					if (typeof s !== 'string' || s.length > MAX.value) throw new DefError(t('sewr.core.check.not_a_value', '{at}: not a value', { at: c }));
					return s;
				}, 1));
				out[opt] = isObj(want) ? { not: values(keys(want, `${a}.${opt}`, ['not'], ['not']).not, `${a}.${opt}.not`) } : values(want, `${a}.${opt}`);
			}
			return out;
		}, 1);
	}
	if (own(o, 'clearWhenHidden')) f.clearWhenHidden = bool(o.clearWhenHidden, `${at}.clearWhenHidden`);
	if (own(o, 'secret')) {
		if (known && type !== 'text') throw new DefError(`${at}.secret: only for text fields`);
		f.secret = bool(o.secret, `${at}.secret`);
	}
	for (const k of ['file', 'binary'] as const) if (own(o, k)) {
		if (known && type !== 'textarea') throw new DefError(`${at}.${k}: only for a textarea`);
		f[k] = bool(o[k], `${at}.${k}`);
	}
	if (f.binary && !f.file) throw new DefError(`${at}.binary: only with file`);
	return f;
}

// choices from a source (its rows' value, cut of a suffix), checked as far
// as they can be without the source (field: a form field's, which may be typed)
export function choicesFrom(v: unknown, at: string, field: boolean): ChoicesFrom {
	const c = keys(v, at, ['source', 'value', 'label', 'suffix', ...(field ? ['typed'] : [])], ['source', 'value']);
	const out: ChoicesFrom = { source: name(c.source, `${at}.source`, ID), value: name(c.value, `${at}.value`, FIELD) };
	if (own(c, 'label')) out.label = name(c.label, `${at}.label`, FIELD);
	if (own(c, 'suffix')) {
		if (typeof c.suffix !== 'string' || !/^[A-Za-z0-9_.+-]{1,16}$/.test(c.suffix)) throw new DefError(`${at}.suffix: not 1 to 16 letters, digits or _.+-`);
		out.suffix = c.suffix;
	}
	if (own(c, 'typed') && bool(c.typed, `${at}.typed`)) out.typed = true;
	return out;
}

// A source's rows as choices (value, label), as ChoicesFrom says, at most
// max, none of but's values: a value longer than a value may be isn't one
// (one that isn't plain text is, as it came: it's what's written; its label held).
export function sourceChoices(c: ChoicesFrom, rows: Row[] | undefined, max: number, but: Choice[] = []): Choice[] {
	const out: Choice[] = [];
	for (const r of rows ?? []) {
		let v = r[c.value];
		if (!v) continue;
		if (c.suffix) {
			if (!v.endsWith(c.suffix) || v.length === c.suffix.length) continue;
			v = v.slice(0, -c.suffix.length);
		}
		if (v.length > MAX.value || but.some(([x]) => x === v) || out.some(([x]) => x === v)) continue;
		out.push([v, shownText((c.label && r[c.label]) || v)]);
		if (out.length >= max) break;
	}
	return out;
}

// A computed field: read-only, a name (shown as .NAME, never an option),
// its value the reply's `value` from a source that takes the field it's
// worked out from ({ row: OPTION }, once: what that is the slot checks).
function computedField(v: Record<string, unknown>, at: string, sources: Map<string, Source>): FormJsonField {
	const o = keys(v, at, ['type', 'name', 'label', 'help', 'source', 'value', 'depends'], ['type', 'name', 'label', 'source', 'value']);
	const id = name(o.source, `${at}.source`, ID);
	const src = sources.get(id);
	if (!src) throw new DefError(t('sewr.core.check.no_source', '{at}: no source “{id}”', { at, id }));
	inputInProtocol(src, `${at}: ${id}`);
	const from = formValuesIn(src.params);
	if (from.length !== 1 || !('row' in from[0]) || from[0].row === '.name') throw new DefError(`${at}: ${id} doesn't take one field of the row ({ "row": OPTION })`);
	const f: FormJsonField = {
		option: `.${name(o.name, `${at}.name`, OPTION)}`, label: text(o.label, `${at}.label`, MAX.label), type: 'computed',
		computed: { source: id, value: name(o.value, `${at}.value`, FIELD), from: from[0].row },
	};
	const help = optText(o, 'help', at, 400, false, PLACE.help);
	if (help) f.help = help;
	// (its label not a text of the definition's: not noted)
	if (own(o, 'depends')) f.depends = noting(() => formField({ option: 'x', label: 'x', type: 'text', depends: o.depends }, at, sources, { in: 'page', actions: new Map() })).value.depends;
	return f;
}

function form(v: unknown, at: string, d: Shared): PluginPage['form'] {
	const { sources, actions } = d;
	const o = keys(v, at, ['config', 'sections'], ['config', 'sections']);
	const config = name(o.config, `${at}.config`, CONFIG);
	const sections = list(o.sections, `${at}.sections`, MAX.sections, (s, a) => {
		const x = keys(s, a, ['title', 'section', 'type', 'help', 'readOnlyUnless', 'readOnlyNote', 'fields', 'checks', ...LIST_KEYS, ...ROW_KEYS], ['title', 'fields']);
		if (own(x, 'section') === own(x, 'type')) throw new DefError(`${a}: ${own(x, 'section') ? 'a section or a type, not both' : 'a section or a type is missing'}`);
		const title = text(x.title, `${a}.title`, MAX.title);
		const fields = list(x.fields, `${a}.fields`, MAX.fields, (f, b) => formField(f, b, sources, { in: own(x, 'type') ? 'list' : 'page', actions }), 1);
		fieldCalls(fields, `${a}.fields`, actions);
		let sec: FormJsonSection;
		if (own(x, 'section')) {
			for (const k of [...LIST_KEYS, ...ROW_KEYS]) if (own(x, k)) throw new DefError(`${a}.${k}: only for a type's sections`);
			sec = { title, section: name(x.section, `${a}.section`, SECTION), fields };
		} else {
			const l = formList(x, a, fields);
			// a row's value in a call: one of its stored fields (as saved), or its name
			const stored = fields.filter(f => f.type !== 'computed').map(f => f.option);
			const inRow = (r: string) => stored.includes(r) || (r === '.name' && !!l.named);
			if (own(x, 'rowValues')) l.rowValues = rowValues(x.rowValues, `${a}.rowValues`, d, inRow);
			if (own(x, 'rowActions')) l.rowActions = rowActions(x.rowActions, `${a}.rowActions`, d, inRow, true);
			sec = { title, ...l, fields };
		}
		if (own(x, 'checks')) sec.checks = fieldChecks(x.checks, `${a}.checks`, fields);
		const help = optText(x, 'help', a, 400, false, PLACE.help);
		if (help) sec.help = help;
		if (own(x, 'readOnlyUnless')) {
			const id = name(x.readOnlyUnless, `${a}.readOnlyUnless`, ID);
			if (!sources.has(id)) throw new DefError(`${a}.readOnlyUnless: no source “${id}”`);
			hasRows(sources.get(id)!, id, `${a}.readOnlyUnless`);
			sec.readOnlyUnless = id;
		}
		const note = optText(x, 'readOnlyNote', a, 400, false, PLACE.empty);
		if (note) sec.readOnlyNote = note;
		const options = sec.fields.map(f => f.option);
		if (new Set(options).size !== options.length) throw new DefError(`${a}.fields: an option twice`);
		for (const f of sec.fields) for (const set of f.depends ?? []) for (const opt of Object.keys(set))
			if (!options.includes(opt) || opt.startsWith('.')) throw new DefError(t('sewr.core.plugin-page.depends_on_which_the_section', '{at}: {option} depends on {depends}, which the section doesn\'t have', { at: a, option: f.option, depends: opt }));
		return sec;
	}, 1);
	const names = sections.flatMap(s => ('section' in s ? [s.section] : []));
	if (new Set(names).size !== names.length) throw new DefError(`${at}.sections: a section twice`);
	const types = sections.flatMap(s => ('type' in s ? [s.type] : []));
	if (new Set(types).size !== types.length) throw new DefError(`${at}.sections: a type twice`);
	for (const n of names) {
		const tv = /^@(.+)\[/.exec(n)?.[1];
		if (tv && types.includes(tv)) throw new DefError(`${at}.sections: ${n} is one of the ${tv} sections, which the form lists already`);
	}
	return { config, sections };
}

// a starting value as its field would take it
function addValue(f: FormJsonField, v: UciValue, at: string): UciValue {
	if (Array.isArray(v) && f.type !== 'list') throw new DefError(t('sewr.core.plugin-page.a_list_for_a_field', '{at}: a list, for a {type} field', { at, type: f.type }));
	for (const x of Array.isArray(v) ? v : [v]) {
		if (f.type === 'flag' && x !== '0' && x !== '1') throw new DefError(t('sewr.core.plugin-page.not_0_or_1_a', '{at}: not 0 or 1 (a flag)', { at }));
		if (f.type === 'number' && (!/^-?\d{1,10}$/.test(x) || Number(x) < (f.min ?? -1e9) || Number(x) > (f.max ?? 1e9)))
			throw new DefError(t('sewr.core.check.not_a_whole_number', '{at}: not a whole number from {min} to {max}', { at, min: f.min ?? -1e9, max: f.max ?? 1e9 }));
		if (f.choices && !f.choicesFrom && (f.type === 'select' || f.type === 'list') && !f.choices.some(([c]) => c === x))
			throw new DefError(t('sewr.core.plugin-page.isn_t_one_of_its', '{at}: “{choice}” isn\'t one of its field\'s choices', { at, choice: x.slice(0, 40) }));
		const bad = f.validate ? validators[f.validate](x) : undefined;
		if (bad) throw new DefError(`${at}: ${bad}`);
	}
	return v;
}

const LIST_KEYS = ['rowTitle', 'summary', 'add', 'named', 'remove', 'sortable', 'empty'];
const ROW_KEYS = ['rowValues', 'rowActions'];

// The values a call takes from a row: { row } only, at least one, each
// one the row has (inRow).
function rowCall(params: Json | undefined, at: string, what: string, inRow: (ref: string) => boolean): void {
	const v = formValuesIn(params);
	if (!v.length) throw new DefError(`${at}: ${what} takes nothing of the row ({ "row": … })`);
	for (const x of v) {
		if (!('row' in x)) throw new DefError(`${at}: ${what} takes only the row's values ({ "row": … })`);
		if (!inRow(x.row)) throw new DefError(t('sewr.core.plugin-page.takes_which_the_row_doesn', '{at}: {what} takes “{row}”, which the row doesn\'t have', { at, what, row: x.row }));
	}
}

// a table's or a list's values per row: each a value (an Item) of the
// first row of a source called for the row
function rowValues(v: unknown, at: string, d: Shared, inRow: (ref: string) => boolean): RowValue[] {
	return list(v, at, MAX.rowValues, (x, a) => {
		if (!isObj(x)) throw new DefError(t('sewr.core.check.not_an_object', '{at}: not an object', { at: a }));
		const { source, ...rest } = x;
		const id = name(source, `${a}.source`, ID);
		const s = d.sources.get(id);
		if (!s) throw new DefError(t('sewr.core.check.no_source', '{at}: no source “{id}”', { at: a, id }));
		if (s.parse.as === 'job' || s.parse.as === 'file') throw new DefError(t('sewr.core.check.source_reads_not_rows', '{at}: source {id} reads a {as}, not rows', { at: a, id, as: s.parse.as }));
		rowCall(s.params, a, `source ${id}`, inRow);
		// (one call a row: an input's choice would make it one a row and a choice)
		if (callInput(s)) unknown(a, t('sewr.core.plugin-page.row_source_with_input', 'a row\'s source with an input'));
		return { source: id, ...item(rest, a) };
	}, 1);
}

// a table's or a list's buttons per row: each a call taking the row's values
function rowActions(v: unknown, at: string, d: Shared, inRow: (ref: string) => boolean, onList = false): string[] {
	const ids = list(v, at, MAX.rowActions, (x, a) => {
		const id = name(x, a, ID);
		const act = d.actions.get(id);
		if (!act) throw new DefError(t('sewr.core.check.no_action', '{at}: no action “{id}”', { at: a, id }));
		if (act.open !== undefined) throw new DefError(t('sewr.core.plugin-page.opens_a_page_a_row', '{at}: {id} opens a page: a row\'s button makes a call', { at: a, id }));
		if (act.call !== NO_CALL) rowCall(act.call.params, `actions.${id}.call.params`, `button ${id}`, inRow);
		// no first user: a reply or a panel on a page's row, the router's address
		if (act.reply || act.fields || act.secret) unknown(`actions.${id}`, t('sewr.core.plugin-page.row_button_reply_or_panel', 'a reply or a panel on a button of a page\'s rows'));
		if (takesHost(act.call.params)) unknown(`actions.${id}`, t('sewr.core.plugin-page.the_routers_address_in', 'the router\'s address in a button of a page\'s rows'));
		// no first user: a list row's saved values have no column to draw one as
		if (onList && act.confirmField) unknown(`actions.${id}.confirm`, t('sewr.core.plugin-page.list_row_confirm_field', 'a confirm naming a field on a list\'s row'));
		return id;
	}, 1);
	if (new Set(ids).size !== ids.length) throw new DefError(t('sewr.core.plugin-page.a_button_twice', '{at}: a button twice', { at }));
	return ids;
}

// A section's checks across its fields. An option compared is a number
// field's; one naming its unit, a select of fixed choices, each a unit the
// check has.
function fieldChecks(v: unknown, at: string, fields: FormJsonField[]): FieldCheck[] {
	const field = (opt: unknown, b: string) => {
		const n = name(opt, b, OPTION);
		const f = fields.find(x => x.option === n && x.type !== 'computed');
		if (!f) throw new DefError(t('sewr.core.check.no_field', '{at}: no field “{option}”', { at: b, option: n }));
		return f;
	};
	return list(v, at, MAX.checks, (x, a) => {
		const o = keys(x, a, ['at', 'left', 'op', 'right', 'units', 'when', 'level', 'message'], ['at', 'left', 'op', 'right', 'message']);
		let units: Record<string, number> | undefined;
		if (own(o, 'units')) {
			if (!isObj(o.units) || !Object.keys(o.units).length) throw new DefError(`${a}.units: not an object of units`);
			const e = Object.entries(o.units);
			if (e.length > MAX.units) throw new DefError(`${a}.units: more than ${MAX.units}`);
			units = Object.create(null) as Record<string, number>;
			for (const [k, n] of e) {
				if (!/^[A-Za-z0-9_]{1,32}$/.test(k) || RESERVED.has(k)) throw new DefError(`${a}.units: “${k.slice(0, 20)}” isn't a unit's name`);
				if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0 || n > 1e9) throw new DefError(`${a}.units.${k}: not a number above 0, at most 1e9`);
				units[k] = n;
			}
		}
		const operand = (w: unknown, b: string): Operand => {
			const p = keys(w, b, ['option', 'unit', 'empty', 'value']);
			if (own(p, 'option') === own(p, 'value')) throw new DefError(t('sewr.core.plugin-page.an_option_or_a_value', '{both, select, yes {{at}: an option or a value, not both} other {{at}: an option or a value, one of them}}', { at: b, both: own(p, 'option') ? 'yes' : 'no' }));
			const num = (n: unknown, c: string) => {
				if (typeof n !== 'number' || !Number.isFinite(n) || Math.abs(n) > 1e9) throw new DefError(t('sewr.core.plugin-page.not_a_number_between_1e9', '{at}: not a number between -1e9 and 1e9', { at: c }));
				return n;
			};
			const unitOf = (): string | undefined => {
				if (!own(p, 'unit')) return undefined;
				if (!units) throw new DefError(`${b}.unit: the check has no units`);
				return name(p.unit, `${b}.unit`, own(p, 'option') ? OPTION : /^[A-Za-z0-9_]{1,32}$/);
			};
			if (own(p, 'value')) {
				if (own(p, 'empty')) throw new DefError(`${b}.empty: only for an option`);
				const u = unitOf();
				if (u !== undefined && !own(units!, u)) throw new DefError(`${b}.unit: “${u}” isn't one of the check's units`);
				return { value: num(p.value, `${b}.value`), ...(u !== undefined ? { unit: u } : {}) };
			}
			const f = field(p.option, `${b}.option`);
			if (FIELD_TYPES.includes(f.type as FieldType) && f.type !== 'number') throw new DefError(`${b}.option: ${f.option} isn't a number field`);
			const u = unitOf();
			if (u !== undefined) {
				const uf = field(u, `${b}.unit`);
				if (uf.type !== 'select' || !uf.choices || uf.choicesFrom) throw new DefError(`${b}.unit: ${u} isn't a select of fixed choices`);
				const bad = uf.choices.find(([c]) => !own(units!, c));
				if (bad) throw new DefError(`${b}.unit: ${u}'s choice “${bad[0].slice(0, 20)}” isn't one of the check's units`);
			}
			return { option: f.option, ...(u !== undefined ? { unit: u } : {}), ...(own(p, 'empty') ? { empty: num(p.empty, `${b}.empty`) } : {}) };
		};
		const left = operand(o.left, `${a}.left`), right = operand(o.right, `${a}.right`);
		if ('value' in left && 'value' in right) throw new DefError(t('sewr.core.plugin-page.compares_no_option', '{at}: compares no option', { at: a }));
		const level = own(o, 'level') ? oneOf(o.level, `${a}.level`, ['error', 'hint'] as const, t('sewr.core.plugin-page.check_level', 'check level'), 'hint') : 'error';
		const c: FieldCheck = {
			at: field(o.at, `${a}.at`).option, left, right,
			op: oneOf(o.op, `${a}.op`, COMPARE_OPS, 'comparison', '>='),
			// (a hint is said in the warning's place)
			level, message: text(o.message, `${a}.message`, 200, false, level === 'hint' ? PLACE.warning : PLACE.error),
			...(units ? { units } : {}),
		};
		if (own(o, 'when')) {
			// (its label not a text of the definition's: not noted)
			c.when = noting(() => formField({ option: 'x', label: 'x', type: 'text', depends: o.when }, `${a}.when`, new Map(), { in: 'page', actions: new Map() })).value.depends;
			for (const set of c.when ?? []) for (const opt of Object.keys(set)) field(opt, `${a}.when`);
		}
		return c;
	});
}

// a list's own keys; every option they name is one of its fields (child:
// a protocol's child list, where rowTitle's options are known)
export function formList(x: Record<string, unknown>, a: string, fields: FormJsonField[], child = false): FormJsonList {
	const field = (v: unknown, b: string, show = false) => {
		const opt = name(v, b, OPTION);
		const f = fields.find(x => x.option === opt && x.type !== 'computed');
		if (!f) throw new DefError(t('sewr.core.check.no_field', '{at}: no field “{option}”', { at: b, option: opt }));
		// a title or summary is shown unmasked: never a secret's; it's a line
		if (show && f.secret) throw new DefError(t('sewr.core.check.is_a_secret_field', '{at}: “{option}” is a secret field', { at: b, option: opt }));
		if (show && f.type === 'textarea') throw new DefError(t('sewr.core.plugin-page.has_several_lines', '{at}: “{option}” has several lines', { at: b, option: opt }));
		return opt;
	};
	const one = (v: unknown, b: string) => {
		if (typeof v !== 'string' || v.length > MAX.value || BAD_TEXT.test(v) || v.includes('\n')) throw new DefError(t('sewr.core.check.not_a_value', '{at}: not a value', { at: b }));
		return v;
	};
	const out: FormJsonList = {
		type: name(x.type, `${a}.type`, TYPE),
		rowTitle: { fallback: t('sewr.core.plugin-page.unnamed', 'Unnamed') },
		remove: own(x, 'remove') ? bool(x.remove, `${a}.remove`) : false,
		sortable: own(x, 'sortable') ? bool(x.sortable, `${a}.sortable`) : false,
	};
	if (own(x, 'rowTitle')) {
		const tv = keys(x.rowTitle, `${a}.rowTitle`, ['option', 'fallback', ...(child ? ['options'] : [])]);
		if (own(tv, 'option')) out.rowTitle.option = field(tv.option, `${a}.rowTitle`, true);
		if (own(tv, 'options')) {
			if (own(tv, 'option')) throw new DefError(`${a}.rowTitle: option or options, not both`);
			out.rowTitle.options = list(tv.options, `${a}.rowTitle.options`, MAX.rowTitles, (v, b) => {
				if (typeof v === 'string') return { option: field(v, b, true) };
				const o = keys(v, b, ['option', 'max', 'label'], ['option']);
				const label = optText(o, 'label', b, MAX.summaryLabel);
				return { option: field(o.option, b, true), ...(own(o, 'max') ? { max: int(o.max, `${b}.max`, 1, 64) } : {}), ...(label ? { label } : {}) };
			}, 1);
		}
		if (own(tv, 'fallback')) out.rowTitle.fallback = text(tv.fallback, `${a}.rowTitle.fallback`, MAX.label);
	}
	if (own(x, 'summary')) out.summary = list(x.summary, `${a}.summary`, MAX.summary, (v, b) => {
		if (typeof v === 'string') return { option: field(v, b, true) };
		const o = keys(v, b, ['option', 'label'], ['option']);
		const label = optText(o, 'label', b, MAX.summaryLabel);
		return { option: field(o.option, b, true), ...(label ? { label } : {}) };
	}, 1);
	if (own(x, 'add')) {
		const o = keys(x.add, `${a}.add`, ['label', 'values'], ['label']);
		out.add = { label: text(o.label, `${a}.add.label`, MAX.label) };
		if (own(o, 'values')) {
			if (!isObj(o.values)) throw new DefError(`${a}.add.values: not an object`);
			const values: Record<string, UciValue> = {};
			for (const [k, v] of Object.entries(o.values)) {
				const b = `${a}.add.values.${field(k, `${a}.add.values`)}`;
				values[k] = addValue(fields.find(f => f.option === k)!, Array.isArray(v) ? list(v, b, MAX.listValues, one) : one(v, b), b);
			}
			out.add.values = values;
		}
	}
	if (own(x, 'named')) {
		const o = keys(x.named, `${a}.named`, ['label', 'help', 'placeholder'], ['label']);
		const help = optText(o, 'help', `${a}.named`, 400, false, PLACE.help);
		const placeholder = optText(o, 'placeholder', `${a}.named`, MAX.label, false, PLACE.example);
		out.named = { label: text(o.label, `${a}.named.label`, MAX.label), ...(help ? { help } : {}), ...(placeholder ? { placeholder } : {}) };
	}
	const empty = optText(x, 'empty', a, 200, false, PLACE.empty);
	if (empty) out.empty = empty;
	return out;
}

// a chart's series' or a tile's trend's rate (a counter's growth per
// second) and its scale (only a rate's)
function rateOf(x: Record<string, unknown>, a: string): { rate?: true; scale?: number } {
	const rate = own(x, 'rate') && bool(x.rate, `${a}.rate`);
	if (!own(x, 'scale')) return rate ? { rate: true } : {};
	if (!rate) throw new DefError(`${a}.scale: only a rate is scaled`);
	return { rate: true, scale: scaleOf(x.scale, `${a}.scale`) };
}

// a bars block's series: each a field and its label
const seriesOf = (o: Record<string, unknown>, at: string) => list(o.series, `${at}.series`, MAX.series, (s, a) => {
	const x = keys(s, a, ['field', 'label'], ['field', 'label']);
	return { field: name(x.field, `${a}.field`, FIELD), label: text(x.label, `${a}.label`, MAX.label) };
}, 1);

// A built-in list's column slot a table of sewr's own carries (step 8 item
// 8): `name` the public slot (connections.column), `keys` each of the
// list's keys (what a package's column matches by) as the row's field that
// holds it. Checked against the slot when the built-in is
// (built-in-defs.ts checkBuiltIns: the slot a list's columns, exactly its
// keys, each a column's field), where the lists are known. A package's is
// a fault: a slot is sewr's public API, which no package's page provides,
// in this format or a later one.
export interface TableSlot {
	name: string;
	keys: Record<string, string>; // the list's key: the row's field
}
const SLOT_NAME = /^[a-z][a-z0-9.]{0,63}$/;
function tableSlot(v: unknown, at: string, d: Shared): TableSlot {
	if (!d.builtIn) throw new DefError(t('sewr.core.plugin-page.a_table_carries_a_slot', '{at}: a table carries a slot only in sewr\'s own definitions (a slot is sewr\'s)', { at }));
	const o = keys(v, at, ['name', 'keys'], ['name', 'keys']);
	if (!isObj(o.keys)) throw new DefError(`${at}.keys: not an object`);
	return {
		name: name(o.name, `${at}.name`, SLOT_NAME),
		keys: Object.fromEntries(Object.entries(o.keys).map(([k, f]) => [name(k, `${at}.keys`, FIELD), name(f, `${at}.keys.${k}`, FIELD)])),
	};
}

// A tabs block's tabs with their ids (the address's ?tab=, the terminal's
// query): its label's translation key, which no language changes, else
// its place from 1 (pluginTabId); a key of digits only, or one an earlier
// tab has, its place too, so no two are one.
function tabIds<T extends { key?: string }>(tabs: T[]): (Omit<T, 'key'> & { id: string })[] {
	const seen = new Set<string>();
	return tabs.map(({ key, ...tv }, i) => {
		const id = key !== undefined && !/^\d+$/.test(key) && !seen.has(key) ? key : pluginTabId(i);
		seen.add(id);
		return { ...tv, id };
	});
}

// a block, or undefined for a widget the client doesn't know (unknown());
// form: whether the page has one
export function block(v: unknown, at: string, d: Shared, hasForm: boolean, inTab = false): Block | undefined {
	if (!isObj(v)) throw new DefError(t('sewr.core.check.not_an_object', '{at}: not an object', { at }));
	// a source of rows, or of a job or a file (as: only for what reads one)
	const source = (o: Record<string, unknown>, as?: 'job' | 'file', key = 'source') => rowsSource(name(o[key], `${at}.${key}`, ID), at, d.sources, as);
	const button = (o: Record<string, unknown>, key: string) => {
		const id = name(o[key], `${at}.${key}`, ID);
		const a = d.actions.get(id);
		if (!a) throw new DefError(t('sewr.core.check.no_action', '{at}: no action “{id}”', { at, id }));
		return { id, a };
	};
	const title = (o: Record<string, unknown>) => {
		const tv = optText(o, 'title', at, MAX.title);
		return tv ? { title: tv } : {};
	};
	// a chart's span: seconds, or an input's choice of them
	const spanOf = (o: Record<string, unknown>, a: string): number | { input: string } | undefined => {
		if (isObj(o.span)) {
			const s = keys(o.span, `${a}.span`, ['input'], ['input']);
			const id = name(s.input, `${a}.span.input`, ID);
			const input = d.inputs.get(id);
			if (!input) throw new DefError(`${a}.span: no input “${id}”`);
			if (input.choices.some(([c]) => !/^[1-9]\d{0,9}$/.test(c))) throw new DefError(`${a}.span: input ${id} has a choice that isn't a number of seconds`);
			if (input.choicesFrom) throw new DefError(`${a}.span: input ${id}'s choices come from the router, not a number of seconds`);
			if (input.text) throw new DefError(`${a}.span: input ${id} is typed, not a choice of seconds`);
			return { input: id };
		}
		return own(o, 'span') ? int(o.span, `${a}.span`, 60, 10 * 366 * 86400) : undefined;
	};
	// a window of polls kept in the client (keep): only of a polled
	// source, over at most KEEP_SPAN_MAX
	const keepOf = (o: Record<string, unknown>, a: string, src: string, span: number | { input: string } | undefined): { keep?: true } => {
		if (!own(o, 'keep') || !bool(o.keep, `${a}.keep`)) return {};
		if (!d.sources.get(src)?.poll) throw new DefError(`${a}.keep: source ${src} has no poll (only a polled source's rows are kept)`);
		const most = spanMost(span, d.inputs, 0);
		if (most > KEEP_SPAN_MAX) throw new DefError(`${a}.span: a window kept in the client is at most ${KEEP_SPAN_MAX} s`);
		return { keep: true };
	};
	if (!BLOCKS.includes(v.type as Block['type'])) {
		oneOf(v.type, `${at}.type`, BLOCKS, 'widget', 'text');
		return undefined;
	}
	switch (v.type as Block['type']) {
		case 'text': {
			const o = keys(v, at, ['type', 'title', 'text'], ['text']);
			return { type: 'text', ...title(o), text: text(o.text, `${at}.text`, MAX.text, true, PLACE.paragraph) };
		}
		case 'input': {
			const o = keys(v, at, ['type', 'input'], ['input']);
			const id = name(o.input, `${at}.input`, ID);
			if (!d.inputs.has(id)) throw new DefError(t('sewr.core.plugin-page.no_input', '{at}: no input “{id}”', { at, id }));
			return { type: 'input', input: id };
		}
		case 'values': {
			const o = keys(v, at, ['type', 'title', 'source', 'row', 'where', 'items', 'empty'], ['source', 'items']);
			const row = own(o, 'row') ? oneOf(o.row, `${at}.row`, ['first', 'last'] as const, 'row', 'last') : 'last';
			const w = where(o.where, `${at}.where`);
			const empty = optText(o, 'empty', at, 200, false, PLACE.empty);
			return {
				type: 'values', ...title(o), source: source(o), row, ...(w ? { where: w } : {}),
				items: list(o.items, `${at}.items`, MAX.items, (x, a) => item(x, a, false, d.sources), 1), ...(empty ? { empty } : {}),
			};
		}
		case 'table': {
			const o = keys(v, at, ['type', 'title', 'source', 'where', 'latestBy', 'newestFirst', 'limit', 'columns', 'empty', 'state', 'rateBy', 'slot', ...ROW_KEYS, ...TABLE_CHOICES], ['source', 'columns']);
			const w = where(o.where, `${at}.where`);
			const empty = optText(o, 'empty', at, 200, false, PLACE.empty);
			// a row's value in a call: one of its fields (never .name: a source's row has none)
			const inRow = (r: string) => FIELD.test(r);
			const columns = list(o.columns, `${at}.columns`, MAX.items, (x, a) => item(x, a, false, d.sources, true), 1);
			const choices = tableChoices(o, at, columns);
			const state: RowStateDef | undefined = own(o, 'state') ? stateDef(o.state, `${at}.state`, false) : undefined;
			// (a group's row holds a summed field's sum, not a value its rows share)
			if (state && choices.groupBy?.sum.includes(state.field)) throw new DefError(`${at}.state.field: “${state.field}” is summed by the table's groupBy`);
			if (state && priorityField(columns, state.field)) {
				if (state.atLeast) throw new DefError(`${at}.state.atLeast: “${state.field}” is drawn as a priority, matched by severity names`);
				for (const k of ['problem', 'warning', 'ok'] as const) if (state[k]) severityNames(state[k]!, `${at}.state.${k}`, false);
				state.priority = true;
			}
			const src = source(o);
			const latestBy = own(o, 'latestBy') ? name(o.latestBy, `${at}.latestBy`, FIELD) : undefined;
			const rated = rateColumns(columns, at, { ...(w ? { where: w } : {}), latestBy, ...choices, state });
			return {
				type: 'table', ...title(o), source: src, ...(w ? { where: w } : {}), ...rateBy(o, at, rated, d.sources.get(src), src),
				...(own(o, 'rowValues') ? { rowValues: rowValues(o.rowValues, `${at}.rowValues`, d, inRow) } : {}),
				...(own(o, 'rowActions') ? { rowActions: rowActions(o.rowActions, `${at}.rowActions`, d, inRow) } : {}),
				...(latestBy !== undefined ? { latestBy } : {}),
				newestFirst: own(o, 'newestFirst') ? bool(o.newestFirst, `${at}.newestFirst`) : false,
				limit: own(o, 'limit') ? int(o.limit, `${at}.limit`, 1, 500) : 50,
				columns, ...(empty ? { empty } : {}), ...choices,
				...(state ? { state } : {}),
				...(own(o, 'slot') ? { slot: tableSlot(o.slot, `${at}.slot`, d) } : {}),
			};
		}
		case 'chart': {
			const o = keys(v, at, ['type', 'title', 'source', 'x', 'where', 'series', 'splitBy', 'splitLabels', 'format', 'span', 'keep', 'measure', 'shape', 'forms', 'note'], ['source', 'x', 'series']);
			const w = where(o.where, `${at}.where`);
			const span = spanOf(o, at);
			const note = optText(o, 'note', at, 600, true, PLACE.help);
			const src = source(o);
			return {
				type: 'chart', ...title(o), source: src, x: name(o.x, `${at}.x`, FIELD), ...(w ? { where: w } : {}),
				series: list(o.series, `${at}.series`, MAX.series, (s, a) => {
					const x = keys(s, a, ['field', 'label', 'rate', 'scale'], ['field', 'label']);
					return { field: name(x.field, `${a}.field`, FIELD), label: text(x.label, `${a}.label`, MAX.label), ...rateOf(x, a) };
				}, 1),
				...(own(o, 'splitBy') ? { splitBy: name(o.splitBy, `${at}.splitBy`, FIELD) } : {}),
				...(own(o, 'splitLabels') ? { splitLabels: strMap(o.splitLabels, `${at}.splitLabels`) } : {}),
				format: rowlessFormat(o.format, `${at}.format`, 'a chart\'s value'), ...(span !== undefined ? { span } : {}), ...keepOf(o, at, src, span), ...chartKind(o, at), ...(note ? { note } : {}),
			};
		}
		case 'flow': {
			const o = keys(v, at, ['type', 'title', 'source', 'where', 'value', 'format', 'views', 'top', 'note', 'rate', 'rateBy'], ['source', 'value', 'views']);
			const w = where(o.where, `${at}.where`);
			const note = optText(o, 'note', at, 600, true, PLACE.help);
			const src = source(o);
			const value = name(o.value, `${at}.value`, FIELD), fmt = rowlessFormat(o.format, `${at}.format`, 'a flow\'s sum');
			const rate = own(o, 'rate') ? rateDef(o.rate, `${at}.rate`, value, { format: fmt }, knownFormat(o.format)) : undefined;
			if (rate && w && own(w, value)) throw new DefError(`${at}.where: “${value}” is a rate, never one value as it was`);
			return {
				type: 'flow', ...title(o), source: src, ...(w ? { where: w } : {}),
				value, format: fmt, ...(rate ? { rate } : {}), ...rateBy(o, at, rate ? [value] : [], d.sources.get(src), src),
				views: list(o.views, `${at}.views`, 3, (x, a) => {
					const y = keys(x, a, ['label', 'columns'], ['label', 'columns']);
					return {
						label: text(y.label, `${a}.label`, MAX.label),
						columns: list(y.columns, `${a}.columns`, 3, (c, b) => {
							const z = keys(c, b, ['field', 'label', 'lookup', 'empty'], ['field', 'label']);
							const empty = optText(z, 'empty', b, MAX.label);
							// (a path step is text, never mapped: as a column of format text)
							const look = own(z, 'lookup') ? lookup(z.lookup, `${b}.lookup`, d.sources, { format: 'text' }) : undefined;
							if (look && rate && z.field === value) throw new DefError(`${b}.lookup: “${value}” is a rate, and a lookup is of text`);
							return { field: name(z.field, `${b}.field`, FIELD), label: text(z.label, `${b}.label`, MAX.label), ...(look ? { lookup: look } : {}), ...(empty ? { empty } : {}) };
						}, 2),
					};
				}, 1),
				top: own(o, 'top') ? int(o.top, `${at}.top`, 1, FLOW_TOP_MAX) : FLOW_TOP,
				...(note ? { note } : {}),
			};
		}
		case 'bars': {
			const o = keys(v, at, ['type', 'title', 'source', 'where', 'category', 'labels', 'series', 'format', 'shape', 'order', 'top', 'note'], ['source', 'category', 'series']);
			const w = where(o.where, `${at}.where`);
			const note = optText(o, 'note', at, 600, true, PLACE.help);
			const series = seriesOf(o, at);
			if (new Set(series.map(s => s.field)).size < series.length) throw new DefError(`${at}.series: a field twice`);
			const category = name(o.category, `${at}.category`, FIELD);
			if (series.some(s => s.field === category)) throw new DefError(`${at}.series: the category's field ${category} is no series`);
			const fmt = own(o, 'format') ? format(o.format, `${at}.format`) : 'number';
			// a category's bar is from 0: a value it can't be drawn as a length of
			if (FORMATS.includes(o.format as Format) && !(BAR_FORMATS as readonly string[]).includes(fmt)) throw new DefError(`${at}.format: bars are of an amount (${BAR_FORMATS.join(', ')}), not ${fmt}`);
			return {
				type: 'bars', ...title(o), source: source(o), ...(w ? { where: w } : {}), category,
				...(own(o, 'labels') ? { labels: strMap(o.labels, `${at}.labels`) } : {}), series, format: fmt,
				...(own(o, 'shape') ? { shape: oneOf(o.shape, `${at}.shape`, BAR_SHAPES, 'shape', 'separate') } : {}),
				...(own(o, 'order') ? { order: oneOf(o.order, `${at}.order`, BAR_ORDERS, 'order', 'value') } : {}),
				top: own(o, 'top') ? int(o.top, `${at}.top`, 1, BARS_TOP_MAX) : BARS_TOP,
				...(note ? { note } : {}),
			};
		}
		case 'tile': {
			const o = keys(v, at, ['type', 'title', 'source', 'row', 'where', 'value', 'state', 'trend', 'measure', 'forms'], ['title', 'source', 'value']);
			const w = where(o.where, `${at}.where`);
			const state = own(o, 'state') ? stateDef(o.state, `${at}.state`, true) : undefined;
			const value = item(o.value, `${at}.value`, true);
			let trend: TileTrend | undefined;
			if (own(o, 'trend')) {
				const x = keys(o.trend, `${at}.trend`, ['source', 'x', 'field', 'where', 'span', 'keep', 'rate', 'scale'], ['x']);
				const tw = where(x.where, `${at}.trend.where`);
				const span = spanOf(x, `${at}.trend`);
				const src = own(x, 'source') ? source(x) : source(o);
				const rate = rateOf(x, `${at}.trend`);
				const field = own(x, 'field') ? name(x.field, `${at}.trend.field`, FIELD) : value.field;
				// (the value shown is the trend's latest rate: of the value's field)
				if (rate.rate && field !== value.field) throw new DefError(`${at}.trend.rate: a tile's rate is of its value's field (${value.field})`);
				// (and shown as the number it is: a map of its text would find none)
				if (rate.rate && value.map) throw new DefError(`${at}.value.map: a tile whose trend is a rate shows the rate, not a mapped text`);
				// (its trend is drawn in the value's format)
				if (value.format === 'ago') rowlessFormat(value.format, `${at}.value.format`, 'a tile\'s trend');
				trend = {
					source: src, x: name(x.x, `${at}.trend.x`, FIELD), field,
					...(tw ? { where: tw } : {}), ...(span !== undefined ? { span } : {}), ...keepOf(x, `${at}.trend`, src, span), ...rate,
				};
			}
			const kind = chartKind(o, at); // (a tile's trend is one line: no shape)
			return {
				type: 'tile', title: text(o.title, `${at}.title`, MAX.title), source: source(o),
				row: own(o, 'row') ? oneOf(o.row, `${at}.row`, ['first', 'last'] as const, 'row', 'last') : 'last', ...(w ? { where: w } : {}),
				value: { field: value.field, format: value.format, ...(value.map ? { map: value.map } : {}), ...(value.prefix ? { prefix: value.prefix } : {}) },
				...(state ? { state } : {}), ...(trend ? { trend } : {}), ...kind,
			};
		}
		case 'actions': {
			const o = keys(v, at, ['type', 'title', 'actions', 'note'], ['actions']);
			const note = optText(o, 'note', at, 600, true, PLACE.help);
			return {
				type: 'actions', ...title(o), actions: list(o.actions, `${at}.actions`, MAX.actions, (x, a) => {
					const id = name(x, a, ID);
					if (!d.actions.has(id)) throw new DefError(t('sewr.core.check.no_action', '{at}: no action “{id}”', { at: a, id }));
					return id;
				}, 1), ...(note ? { note } : {}),
			};
		}
		case 'form':
			keys(v, at, ['type']);
			if (!hasForm) throw new DefError(t('sewr.core.plugin-page.the_page_has_no_form', '{at}: the page has no form', { at }));
			// in a tab too: the clients keep it (and its edits) while another
			// tab is chosen; its Save and the bar stay the page's
			return { type: 'form' };
		case 'tabs': {
			if (inTab) {
				unknown(at, t('sewr.core.plugin-page.tabs_in_a_tab', 'tabs in a tab'));
				return undefined;
			}
			const o = keys(v, at, ['type', 'title', 'tabs'], ['tabs']);
			return {
				type: 'tabs', ...title(o), tabs: tabIds(list(o.tabs, `${at}.tabs`, MAX.tabs, (tv, a) => {
					const x = keys(tv, a, ['label', 'blocks'], ['label', 'blocks']);
					return {
						label: text(x.label, `${a}.label`, MAX.label), key: textKey(x.label),
						blocks: list(x.blocks, `${a}.blocks`, MAX.blocks, (b, c) => block(b, c, d, hasForm, true), 1).flatMap(b => (b ? [b] : [])),
					};
				}, 1)),
			};
		}
		case 'log': {
			const o = keys(v, at, ['type', 'title', 'source', 'empty'], ['source']);
			const empty = optText(o, 'empty', at, 200, false, PLACE.empty);
			return { type: 'log', ...title(o), source: source(o, 'job'), ...(empty ? { empty } : {}) };
		}
		case 'download': {
			const o = keys(v, at, ['type', 'title', 'label', 'source', 'action', 'name', 'note', 'secret']);
			if (own(o, 'source') === own(o, 'action')) throw new DefError(t('sewr.core.plugin-page.a_source_or_an_action', '{both, select, yes {{at}: a source or an action, not both} other {{at}: a source or an action, one of them}}', { at, both: own(o, 'source') ? 'yes' : 'no' }));
			const made = own(o, 'action') ? button(o, 'action') : undefined;
			if (made && made.a.reply !== 'file') throw new DefError(t('sewr.core.plugin-page.doesn_t_reply_with_a', '{at}: {id} doesn\'t reply with a file (reply: file)', { at, id: made.id }));
			const label = optText(o, 'label', at, MAX.label) ?? made?.a.label ?? t('sewr.core.plugin-page.download', 'Download');
			const note = optText(o, 'note', at, 600, true, PLACE.help);
			if (own(o, 'name') && !fileName(o.name)) throw new DefError(`${at}.name: not a file name`);
			return {
				type: 'download', ...title(o), label, ...(made ? { action: made.id } : { source: source(o, 'file') }),
				...(own(o, 'name') ? { name: o.name as string } : {}), ...(note ? { note } : {}), ...(own(o, 'secret') ? { secret: bool(o.secret, `${at}.secret`) } : {}),
			};
		}
		case 'qr': {
			const o = keys(v, at, ['type', 'title', 'source', 'field', 'row', 'where', 'empty', 'note'], ['source', 'field']);
			const w = where(o.where, `${at}.where`);
			const empty = optText(o, 'empty', at, 200, false, PLACE.empty);
			const note = optText(o, 'note', at, 600, true, PLACE.help);
			return {
				type: 'qr', ...title(o), source: source(o), field: name(o.field, `${at}.field`, FIELD), row: own(o, 'row') ? oneOf(o.row, `${at}.row`, ['first', 'last'] as const, 'row', 'last') : 'last',
				...(w ? { where: w } : {}), ...(empty ? { empty } : {}), ...(note ? { note } : {}),
			};
		}
		case 'file': {
			const o = keys(v, at, ['type', 'title', 'read', 'write', 'note'], ['read', 'write']);
			const { id, a } = button(o, 'write');
			const own_ = `${d.id}-sewr`;
			// the text and its version are the client's to send, never rpcd's file write
			if (a.open !== undefined || (a.call !== NO_CALL && a.call.object !== own_)) throw new DefError(`${at}.write: ${id} goes only to the definition's own object, ${own_}`);
			if (isObj(a.call.params) && ['text', 'version'].some(k => own(a.call.params as object, k))) throw new DefError(`${at}.write: ${id}'s text and version are the client's to send`);
			const note = optText(o, 'note', at, 600, true, PLACE.help);
			const read = source(o, 'file', 'read');
			// edits held across another choice would go to a file they didn't come from
			if (callInput(d.sources.get(read)!)) throw new DefError(`${at}.read: a file block's source takes no input`);
			return { type: 'file', ...title(o), read, write: id, ...(note ? { note } : {}) };
		}
		case 'upload': {
			const o = keys(v, at, ['type', 'title', 'accept', 'note']);
			if (d.builtIn) throw new DefError(t('sewr.core.plugin-page.a_built_in_definition', '{at}: a built-in definition has no object of its own for an upload block', { at }));
			// (the block calls the definition's own object, which a page may not call if it's one of sewr's)
			if (DENIED_OBJECT(`${d.id}-sewr`)) throw new DefError(t('sewr.core.plugin-page.a_page_may_not', '{at}: a page may not call {id}-sewr, which an upload block does', { at, id: d.id }));
			const note = optText(o, 'note', at, 600, true, PLACE.help);
			const accept = own(o, 'accept') ? list(o.accept, `${at}.accept`, UPLOAD_ACCEPT, (x, a) => {
				if (typeof x !== 'string' || !SUFFIX.test(x)) throw new DefError(t('sewr.core.plugin-page.not_a_file_name_s', '{at}: not a file name\'s ending (.db, .tar.gz)', { at: a }));
				return x;
			}, 1) : undefined;
			return { type: 'upload', ...title(o), ...(accept ? { accept } : {}), ...(note ? { note } : {}) };
		}
	}
}

function refs(v: unknown, at: string, ids: Map<string, unknown>, what: string, max: number): string[] {
	return list(v, at, max, (x, a) => {
		const id = name(x, a, ID);
		if (!ids.has(id)) throw new DefError(t('sewr.core.plugin-page.no_such', '{at}: no {kind} “{id}”', { at: a, kind: what, id }));
		return id;
	});
}

// A definition's input (inputs.ID): a select of choices (type select, the
// default), or a typed text (type text) with a validator.
// (its choicesFrom's source is checked once the sources are: inputChoices)
export function checkInput(x: unknown, at: string): Input {
	const raw = keys(x, at, ['label', 'type', 'choices', 'default', 'choicesFrom', 'validate', 'maxLength', 'placeholder'], ['label']);
	const type = own(raw, 'type') ? oneOf(raw.type, `${at}.type`, ['select', 'text'] as const, t('sewr.core.plugin-page.input_type', 'input type'), 'select') : 'select';
	const label = text(raw.label, `${at}.label`, MAX.label);
	if (type === 'text') return textInput(raw, at, label);
	// (a type this client doesn't know: what uses it is left out)
	if (own(raw, 'type') && raw.type !== 'select') return { label, choices: [], default: '' };
	for (const k of ['validate', 'maxLength', 'placeholder']) if (own(raw, k)) throw new DefError(`${at}.${k}: only for a text input`);
	if (!own(raw, 'choices')) throw new DefError(t('sewr.core.plugin-page.choices_is_missing', '{at}: “choices” is missing', { at }));
	const choices = list(raw.choices, `${at}.choices`, MAX.choices, choice, 1);
	const def = own(raw, 'default') ? raw.default : choices[0][0];
	if (typeof def !== 'string' || !choices.some(([c]) => c === def)) throw new DefError(`${at}.default: not one of its choices`);
	return { label, choices, default: def, ...(own(raw, 'choicesFrom') ? { choicesFrom: choicesFrom(raw.choicesFrom, `${at}.choicesFrom`, false) } : {}) };
}

// a text input: a validator always (no pattern of the definition's own),
// one plain line, its default (if any) one that passes
function textInput(o: Record<string, unknown>, at: string, label: string): Input {
	for (const k of ['choices', 'choicesFrom']) if (own(o, k)) throw new DefError(`${at}.${k}: a text input is typed, not chosen`);
	if (!own(o, 'validate')) throw new DefError(t('sewr.core.plugin-page.validate_is_missing_a_text', '{at}: “validate” is missing (a text input is checked by one of the validators)', { at }));
	const validate = oneOf(o.validate, `${at}.validate`, VALIDATORS, 'validator', VALIDATORS[0]);
	const maxLength = own(o, 'maxLength') ? int(o.maxLength, `${at}.maxLength`, 1, MAX.inputText) : MAX.inputText;
	const placeholder = optText(o, 'placeholder', at, MAX.label, false, PLACE.example);
	let def = '';
	if (own(o, 'default')) {
		const d = o.default;
		if (typeof d !== 'string' || !d.trim() || d !== d.trim() || d.length > maxLength || !shownLine(d)) throw new DefError(`${at}.default: not one plain line of at most ${maxLength} characters`);
		// (a validator this client doesn't know leaves the input out anyway)
		if ((VALIDATORS as string[]).includes(String(o.validate)) && validators[validate](d)) throw new DefError(`${at}.default: doesn't pass its validator (${validate})`);
		def = d;
	}
	return { label, choices: [], default: def, text: { validate, maxLength, ...(placeholder ? { placeholder } : {}) } };
}

// what's wrong with a text input's text (undefined: nothing, or empty)
export function textInputError(tv: TextInput, v: string, int = false): string | undefined {
	const s = v.trim();
	if (!s) return undefined;
	if (s.length > tv.maxLength) return t('sewr.core.plugin-page.at_most_characters', 'At most {max} characters', { max: tv.maxLength });
	if (!shownLine(s)) return t('sewr.core.plugin-page.not_one_line_of_plain', 'Not one line of plain text');
	return validators[tv.validate](s) ?? (int && int32(s) === undefined ? t('sewr.core.plugin-page.not', 'Not {int32_text}', { int32_text: INT32_TEXT() }) : undefined);
}

// Inputs whose choices come from a source, once the sources are known: the
// source has rows and takes no input or form value; what the router lists
// goes only to the definition's own object (it checks it as data), never
// to file exec or another object's call.
export function inputChoices(d: Shared, id: string): void {
	for (const [k, i] of d.inputs) {
		if (!i.choicesFrom) continue;
		const at = `inputs.${k}.choicesFrom`, sid = i.choicesFrom.source, s = d.sources.get(sid);
		if (!s) throw new DefError(t('sewr.core.check.no_source', '{at}: no source “{id}”', { at, id: sid }));
		hasRows(s, sid, at);
		if (s.parse.as === 'job') throw new DefError(t('sewr.core.plugin-page.reads_a_job_not_rows', '{at}: {sid} reads a job, not rows', { at, sid }));
		if (callInput(s)) throw new DefError(t('sewr.core.plugin-page.takes_an_input_itself', '{at}: {sid} takes an input itself', { at, sid }));
	}
	// an input a source sends as an int (its types; a button takes none):
	// only a 32-bit integer is taken (its text, its choices from a source:
	// views/plugin-page.ts), its default one too
	for (const [k, s] of d.sources) {
		for (const [p, tv] of Object.entries(s.types ?? {})) {
			const x = isObj(s.params) ? s.params[p] : undefined;
			const input = tv === 'int' && isObj(x) && typeof x.input === 'string' ? x.input : undefined, i = input && d.inputs.get(input);
			if (!i) continue;
			if (i.default && int32(i.default) === undefined) throw new DefError(t('sewr.core.plugin-page.input_default_not_int32', '{at}: isn\'t {int32_text}, as {source} sends it', { at: `inputs.${input}.default`, int32_text: INT32_TEXT(), source: `sources.${k}` }));
			i.int = true;
		}
	}
	for (const [k, s] of d.sources) {
		const i = callInput(s);
		if (i && d.inputs.get(i)?.choicesFrom && s.object !== `${id}-sewr`)
			throw new DefError(t('sewr.core.plugin-page.router_choices_own_object', '{at}: input {input}\'s choices come from the router: a call with one goes only to the definition\'s own object, {object}', { at: `sources.${k}`, input: i, object: `${id}-sewr` }));
	}
}

// A definition's source (sources.ID), its then not yet: checkThen, once
// every source is known.
export function checkSource(x: unknown, at: string, inputs: Map<string, Input>, id = '', builtIn = false): Source {
	const o = keys(x, at, ['object', 'method', 'params', 'types', 'parse', 'optional', 'poll', 'then', 'readonlyExec'], ['object', 'method', 'parse']);
	if (own(o, 'readonlyExec')) {
		bool(o.readonlyExec, `${at}.readonlyExec`);
		if (o.object !== 'file' || o.method !== 'exec') throw new DefError(`${at}.readonlyExec: only for file exec`);
	}
	const call = callSpec(o, at, inputs, 'source', id, builtIn);
	// one with a form's value is made only for a computed field, as it changes
	if (formValuesIn(call.params).length && (own(o, 'poll') || own(o, 'then'))) throw new DefError(t('sewr.core.plugin-page.a_source_with_a_form', '{at}: a source with a form\'s value has no poll or then', { at }));
	const parse = parseSpec(o.parse, `${at}.parse`);
	if (parse.as === 'job' || parse.as === 'file') {
		// the client adds to these calls, and only a plugin's method answers them
		if (call.object !== `${id}-sewr`) throw new DefError(t('sewr.core.plugin-page.a_is_read_only_from', '{at}: a {as} is read only from the definition\'s own object, {id}-sewr', { at, as: parse.as, id }));
		if (formValuesIn(call.params).length) throw new DefError(t('sewr.core.plugin-page.a_takes_no_form_s', '{at}: a {as} takes no form\'s value', { at, as: parse.as }));
		if (parse.as === 'file' && (own(o, 'poll') || own(o, 'then'))) throw new DefError(t('sewr.core.plugin-page.a_file_has_no_poll', '{at}: a file has no poll or then', { at }));
		if (inputsIn(call.params).some(i => inputs.get(i)?.text)) throw new DefError(t('sewr.core.plugin-page.a_takes_no_typed_input', '{at}: a {as} takes no typed input', { at, as: parse.as }));
		if (parse.as === 'job' && isObj(call.params) && ['id', 'offset', 'generation'].some(k => own(call.params as object, k))) throw new DefError(`${at}.params: a job's id, offset and generation are the client's to send`);
	}
	return {
		...(o.readonlyExec === true ? { readonlyExec: true } : {}),
		...call,
		parse,
		optional: own(o, 'optional') ? bool(o.optional, `${at}.optional`) : false,
		...(own(o, 'poll') ? { poll: int(o.poll, `${at}.poll`, 3, 3600) } : {}),
		then: [],
	};
}

// a source named for its rows: a file never has any, and one with a form's value isn't loaded
export function hasRows(s: Source, id: string, at: string): void {
	if (s.parse.as === 'file') throw new DefError(t('sewr.core.plugin-page.reads_a_file_a_file', '{at}: {id} reads a file: a file has no rows', { at, id }));
	if (takesFormValues(s)) throw new DefError(t('sewr.core.check.source_takes_form_value', '{at}: source {id} takes a form\'s value: only a computed field uses it', { at, id }));
}

// whether a source takes a form's value (made only for a computed field)
export const takesFormValues = (s: CallSpec | undefined) => !!s && formValuesIn(s.params).length > 0;

// sources named to be loaded again (then, refresh): never one with a form's value
function reloads(v: unknown, at: string, sources: Map<string, Source>, max: number): string[] {
	const ids = refs(v, at, sources, 'source', max);
	const f = ids.find(id => takesFormValues(sources.get(id)));
	if (f) throw new DefError(t('sewr.core.plugin-page.takes_a_form_s_value', '{at}: {field} takes a form\'s value: only a computed field makes it', { at, field: f }));
	return ids;
}

// a source's then: the sources it names
export const checkThen = (x: Record<string, unknown>, at: string, sources: Map<string, Source>): string[] =>
	(own(x, 'then') ? reloads(x.then, `${at}.then`, sources, MAX.then) : []);

// a source that, through then, would load itself again (loads that never end)
export function thenCycle(sources: Map<string, Source>) {
	const state = new Map<string, 'open' | 'done'>();
	const visit = (id: string, path: string[]) => {
		if (state.get(id) === 'done') return;
		if (state.get(id) === 'open') throw new DefError(t('sewr.core.plugin-page.then_cycle', '{at}: then goes round in a cycle ({path})', { at: 'sources', path: [...path, id].join(' → ') }));
		state.set(id, 'open');
		for (const tv of sources.get(id)!.then) visit(tv, [...path, id]);
		state.set(id, 'done');
	};
	for (const id of sources.keys()) visit(id, []);
}

// what a page's button has that a Generate doesn't, yet: unknown there
// (no first user), never dropped
export function pageKeys(a: Action, at: string, what: string): void {
	for (const k of ['needs', 'refresh'] as const) if (a[k].length) unknown(at, t('sewr.core.plugin-page.kind_with', '{kind} with {key}', { kind: what, key: k }));
	for (const k of ['busyWhile', 'confirm', 'done', 'unavailable'] as const) if (a[k] !== undefined) unknown(at, t('sewr.core.plugin-page.kind_with', '{kind} with {key}', { kind: what, key: k }));
	if (Object.keys(a.exit).length) unknown(at, t('sewr.core.plugin-page.kind_with_exit', '{kind} with exit', { kind: what }));
}

// a protocol has no inputs: a source of one that takes one, unknown
export const inputInProtocol = (s: CallSpec, at: string) => {
	if (inputsIn(s.params).length) unknown(at, t('sewr.core.plugin-page.protocol_source_with_input', 'a source with an input in a protocol'));
};

// a button's panel field
function panelField(v: unknown, at: string): PanelField {
	const o = keys(v, at, ['name', 'label', 'type', 'help', 'placeholder', 'required', 'validate', 'file', 'binary', 'default'], ['name', 'label', 'type']);
	const type = oneOf(o.type, `${at}.type`, ['text', 'list', 'textarea'] as const, t('sewr.core.plugin-page.field_type', 'field type'), 'text');
	const f: PanelField = { name: name(o.name, `${at}.name`, FIELD), label: text(o.label, `${at}.label`, MAX.label), type };
	const help = optText(o, 'help', at, 400, false, PLACE.help);
	if (help) f.help = help;
	const placeholder = optText(o, 'placeholder', at, MAX.label, false, PLACE.example);
	if (placeholder) f.placeholder = placeholder;
	if (own(o, 'required')) f.required = bool(o.required, `${at}.required`);
	if (own(o, 'validate')) {
		f.validate = oneOf(o.validate, `${at}.validate`, VALIDATORS, 'validator', VALIDATORS[0]);
		if (type === 'textarea') throw new DefError(`${at}.validate: only for text and list fields`);
	}
	if (own(o, 'file')) {
		f.file = bool(o.file, `${at}.file`);
		if (f.file && type !== 'textarea') throw new DefError(`${at}.file: only for a textarea`);
	}
	if (own(o, 'binary')) {
		f.binary = bool(o.binary, `${at}.binary`);
		if (f.binary && !f.file) throw new DefError(`${at}.binary: only with file`);
	}
	if (own(o, 'default')) {
		const d = o.default;
		const plain = (x: unknown, b: string) => {
			if (typeof x !== 'string' || x.length > MAX.value || BAD_TEXT.test(x) || x.includes('\n')) throw new DefError(t('sewr.core.check.not_a_valid_value', '{at}: not a valid value', { at: b }));
			return x;
		};
		if (isObj(d) && own(d, 'row')) f.default = { row: name(keys(d, `${at}.default`, ['row']).row, `${at}.default.row`, OPTION) };
		else if (isObj(d) && own(d, 'host')) {
			keys(d, `${at}.default`, ['host']);
			if (d.host !== true) throw new DefError(`${at}.default.host: not true`);
			f.default = { host: true };
		} else if (isObj(d)) {
			unknown(`${at}.default`, t('sewr.core.plugin-page.unknown_placeholder', 'unknown placeholder “{placeholder}”', { placeholder: Object.keys(d)[0]?.slice(0, 20) ?? '' }));
		} else if (Array.isArray(d)) {
			if (type !== 'list') throw new DefError(`${at}.default: a list, for a ${type} field`);
			f.default = list(d, `${at}.default`, MAX.listValues, plain);
		} else f.default = plain(d, `${at}.default`);
	}
	return f;
}

// A definition's button (actions.ID).
export function checkAction(x: unknown, at: string, inputs: Map<string, Input>, sources: Map<string, Source>, id = '', builtIn = false): Action {
	const o = keys(x, at, ['label', 'call', 'open', 'confirm', 'needs', 'unavailable', 'busyWhile', 'exit', 'done', 'refresh', 'reply', 'fields', 'secret'], ['label']);
	if (own(o, 'call') && own(o, 'open')) throw new DefError(t('sewr.core.plugin-page.a_call_or_a_page', '{at}: a call or a page to open, not both', { at }));
	// neither: a form of button a newer client may know
	if (!own(o, 'call') && !own(o, 'open')) unknown(at, t('sewr.core.plugin-page.button_no_known_call', 'a button with no call this client knows'));
	if (own(o, 'open')) for (const k of ['reply', 'fields', 'secret', 'exit']) if (own(o, k)) throw new DefError(`${at}.${k}: a button that opens a page makes no call`);
	// (the whole page, without a sub: "")
	const opens = own(o, 'open') ? (o.open === '' ? '' : name(o.open, `${at}.open`, FILE_NAME)) : undefined;
	const c = own(o, 'call') ? keys(o.call, `${at}.call`, ['object', 'method', 'params', 'types'], ['object', 'method']) : undefined;
	const rowsOf = (ids: string[], where: string) => {
		for (const s of ids) hasRows(sources.get(s)!, s, where);
		return ids;
	};
	const a: Action = {
		label: text(o.label, `${at}.label`, MAX.label), call: c ? callSpec(c, `${at}.call`, inputs, 'action', id, builtIn) : NO_CALL,
		...(opens !== undefined ? { open: pagePath(id, opens) } : {}),
		needs: own(o, 'needs') ? rowsOf(reloads(o.needs, `${at}.needs`, sources, MAX.refresh), `${at}.needs`) : [],
		exit: own(o, 'exit') ? strMap(o.exit, `${at}.exit`, PLACE.error) : Object.create(null),
		refresh: own(o, 'refresh') ? reloads(o.refresh, `${at}.refresh`, sources, MAX.refresh) : [],
	};
	if (own(o, 'reply')) a.reply = oneOf(o.reply, `${at}.reply`, ['fill', 'show', 'file'] as const, t('sewr.core.plugin-page.reply_kind', 'reply kind'), 'fill');
	if (own(o, 'secret')) {
		a.secret = bool(o.secret, `${at}.secret`);
		if (a.secret && a.reply !== 'show') throw new DefError(`${at}.secret: only for a button whose reply is shown`);
	}
	if (own(o, 'fields')) {
		a.fields = list(o.fields, `${at}.fields`, MAX.panelFields, panelField, 1);
		const names = a.fields.map(f => f.name);
		if (new Set(names).size !== names.length) throw new DefError(`${at}.fields: a name twice`);
	}
	for (const f of formValuesIn(a.call.params)) if ('field' in f && !a.fields?.some(x => x.name === f.field))
		throw new DefError(`${at}.call.params: no field “${f.field}” in its panel`);
	for (const code of Object.keys(a.exit)) if (!/^[1-9]\d{0,2}$/.test(code)) throw new DefError(`${at}.exit: “${code.slice(0, 20)}” isn't an exit status`);
	for (const k of ['unavailable', 'done'] as const) {
		const tv = optText(o, k, at, 400, false, PLACE.outcome);
		if (tv) a[k] = tv;
	}
	if (isObj(o.confirm) && own(o.confirm, 'field')) {
		// { text, key, field }: the question, its translation key (required, so an older checker reads
		// it as { text, key } with an unknown key: it leaves out the pages using it, not the definition),
		// and the row's field its confirming button names
		const q = keys(o.confirm, `${at}.confirm`, ['text', 'key', 'kind', 'field'], ['text', 'key', 'field']);
		if (typeof q.text !== 'string') throw new DefError(`${at}.confirm.text: not a string`);
		a.confirm = text({ text: q.text, key: q.key, ...(own(q, 'kind') ? { kind: q.kind } : {}) }, `${at}.confirm`, 400, false, PLACE.confirm);
		a.confirmField = name(q.field, `${at}.confirm.field`, FIELD);
		// (where the button is used decides: a row's has one to name, any other is a fault there)
	} else {
		const tv = optText(o, 'confirm', at, 400, false, PLACE.confirm);
		if (tv) a.confirm = tv;
	}
	if (own(o, 'busyWhile')) {
		const b = typeof o.busyWhile === 'string' ? { source: o.busyWhile } : keys(o.busyWhile, `${at}.busyWhile`, ['source', 'since', 'maxSeconds'], ['source']);
		a.busyWhile = {
			source: rowsOf(reloads([b.source], `${at}.busyWhile.source`, sources, 1), `${at}.busyWhile.source`)[0],
			...(own(b, 'since') ? { since: name(b.since, `${at}.busyWhile.since`, FIELD) } : {}),
			...(own(b, 'maxSeconds') ? { maxSeconds: int(b.maxSeconds, `${at}.busyWhile.maxSeconds`, 60, 86400) } : {}),
		};
		if (!!a.busyWhile.since !== !!a.busyWhile.maxSeconds) throw new DefError(`${at}.busyWhile: since and maxSeconds go together`);
	}
	return a;
}

// a button as views/panels.ts takes it
export const panelAction = (id: string, a: Action): PanelAction => ({
	id, label: a.label, secret: !!a.secret, fields: a.fields ?? [], call: a.call, exit: a.exit, refresh: a.refresh,
	...(a.reply && a.reply !== 'file' ? { reply: a.reply } : {}), ...(a.confirm ? { confirm: a.confirm } : {}), ...(a.done ? { done: a.done } : {}), ...(a.open ? { open: a.open } : {}),
});

// a page's address in the clients
const pagePath = (id: string, sub?: string) => `/p/${id}${sub ? `/${sub}` : ''}`;

export const MENU_KEYS = ['slot', 'when', 'sub', 'title', 'intro', 'group', 'order', 'blocks', 'form'];

// A `menu` contribution (o: its element, its keys checked by the slot):
// the page, with the definition's entries it uses.
export function checkPage(o: Record<string, unknown>, at: string, id: string, d: Shared): PluginPage {
	const sub = own(o, 'sub') ? name(o.sub, `${at}.sub`, FILE_NAME) : undefined;
	const page: PluginPage = {
		id, ...(sub ? { sub } : {}), path: pagePath(id, sub), title: text(o.title, `${at}.title`, MAX.title), group: 'Plugins',
		inputs: new Map(), sources: new Map(), actions: new Map(), blocks: [],
	};
	const english = textValue(o.title, `${at}.title`, MAX.title);
	if (english !== page.title) page.english = english;
	if (own(o, 'group')) page.group = oneOf(o.group, `${at}.group`, PAGE_GROUPS, 'group', 'Plugins');
	if (own(o, 'order')) page.order = int(o.order, `${at}.order`, 0, 99);
	const intro = optText(o, 'intro', at, MAX.text, true, PLACE.help);
	if (intro) page.intro = intro;
	if (own(o, 'form')) page.form = form(o.form, `${at}.form`, { ...d, id });
	page.blocks = list(o.blocks, `${at}.blocks`, MAX.blocks, (b, a) => block(b, a, { ...d, id }, !!page.form), 1).flatMap(b => (b ? [b] : []));
	const flat = allBlocks(page.blocks);
	if (flat.length > MAX.blocks) throw new DefError(`${at}.blocks: more than ${MAX.blocks}, those in its tabs counted`);
	if (flat.filter(b => b.type === 'form').length > 1) throw new DefError(`${at}.blocks: the form twice`);
	// (the object holds one upload at a time)
	const uploads = flat.filter(b => b.type === 'upload').length;
	if (uploads > 1) throw new DefError(`${at}.blocks: an upload block twice (the object holds one upload at a time)`);
	if (page.form && !flat.some(b => b.type === 'form')) page.blocks.push({ type: 'form' });
	// the entries it uses, and those they use in turn
	const used = pageUses(page, d);
	// a text input with no default starts empty: a source taking it waits for a text, so the page must have a field to type it in
	const fielded = new Set(flat.flatMap(b => (b.type === 'input' ? [b.input] : [])));
	for (const sid of used.sources) {
		const i = callInput(d.sources.get(sid)!);
		const x = i ? d.inputs.get(i) : undefined;
		if (i && x?.text && !x.default && !fielded.has(i)) throw new DefError(t('sewr.core.plugin-page.page_source_takes_text_input', '{at}: page {id}: source {source} takes text input {input}, which has no default, and the page has no input block for it', { at, id, source: sid, input: i }));
	}
	// a source with a form's value is only a computed field's; a panel is a
	// button's in an actions block, a download's and a file's write being
	// their own; a fill goes to the form's named sections
	const formFields = page.form?.sections.flatMap(s => s.fields) ?? [];
	const rowed = rowParts(page);
	const worked = new Set([...formFields.flatMap(f => (f.computed ? [f.computed.source] : [])), ...rowed.sources]);
	const generates = new Set(formFields.flatMap(f => (f.generate ? [f.generate] : [])));
	for (const id of used.sources) if (takesFormValues(d.sources.get(id)) && !worked.has(id)) throw new DefError(t('sewr.core.plugin-page.source_takes_a_forms', '{at}: source {id} takes a form\'s value: only a computed field or a row\'s value uses it', { at, id }));
	const pressed = new Set(flat.flatMap(b => (b.type === 'actions' ? b.actions : [])));
	const writes = new Set(flat.flatMap(b => (b.type === 'file' ? [b.write] : [])));
	for (const id of used.actions) {
		const a = d.actions.get(id);
		if (!a) continue;
		// the upload's id: a button pressed beside the upload block that holds it
		if (takesUpload(a.call.params)) {
			if (!uploads) throw new DefError(t('sewr.core.plugin-page.button_takes_the_upload_s', '{at}: button {id} takes the upload\'s id, and the page has no upload block', { at, id }));
			if (!pressed.has(id) || rowed.actions.has(id) || generates.has(id) || writes.has(id) || flat.some(b => b.type === 'download' && b.action === id))
				throw new DefError(t('sewr.core.plugin-page.button_takes_the_uploads', '{at}: button {id} takes the upload\'s id: only an actions block\'s button does', { at, id }));
		}
		// a row's button is only that: its call takes the row it's on
		if (rowed.actions.has(id) && (pressed.has(id) || generates.has(id) || writes.has(id))) throw new DefError(t('sewr.core.plugin-page.button_is_a_row_s', '{at}: button {id} is a row\'s, and also elsewhere on the page', { at, id }));
		if (formValuesIn(a.call.params).some(x => !('field' in x)) && (pressed.has(id) || (!generates.has(id) && !rowed.actions.has(id)))) throw new DefError(t('sewr.core.plugin-page.button_takes_a_row_s', '{at}: button {id} takes a row\'s value, and a page has no rows but its tables\' and lists\'', { at, id }));
		// a confirm naming a field: only a row's button has a row to name (a form's generate with any confirm is left out already: pageKeys)
		if (a.confirmField && !formValuesIn(a.call.params).some(v => 'row' in v) && (pressed.has(id) || writes.has(id) || flat.some(b => b.type === 'download' && b.action === id)))
			throw new DefError(`${at}: button ${id}'s confirm.field: only a row's button names its row (it takes no { "row": … })`);
		if (writes.has(id) && pressed.has(id)) throw new DefError(t('sewr.core.plugin-page.button_writes_a_file_block', '{at}: button {id} writes a file block\'s text: only that block\'s Save makes it', { at, id }));
		if ((a.fields || a.secret) && !pressed.has(id)) unknown(`actions.${id}`, t('sewr.core.plugin-page.panel_outside_actions', 'a panel on a button outside an actions block'));
		if (pressed.has(id) && a.reply === 'file') unknown(`actions.${id}`, t('sewr.core.plugin-page.file_outside_download', 'a button that makes a file outside a download block'));
		if (writes.has(id) && a.reply) unknown(`actions.${id}`, t('sewr.core.plugin-page.file_save_with_reply', 'a file block\'s Save that uses a reply'));
		if (pressed.has(id) && a.reply === 'fill' && !page.form?.sections.some(s => 'section' in s)) throw new DefError(t('sewr.core.plugin-page.button_fills_a_form_and', '{at}: button {id} fills a form, and the page\'s has no named section', { at, id }));
		for (const f of a.fields ?? []) if (isObj(f.default) && 'row' in f.default) throw new DefError(t('sewr.core.plugin-page.field_default_no_rows', '{at}: {field}\'s default: a page has no rows', { at: `actions.${id}.fields`, field: f.name }));
	}
	page.inputs = new Map([...d.inputs].filter(([k]) => used.inputs.has(k)));
	page.sources = new Map([...d.sources].filter(([k]) => used.sources.has(k)));
	page.actions = new Map([...d.actions].filter(([k]) => used.actions.has(k)));
	return page;
}

export interface Uses {
	inputs: Set<string>;
	sources: Set<string>;
	actions: Set<string>;
}

// the sources and buttons a page's tables and lists have per row
export function rowParts(page: Pick<PluginPage, 'blocks' | 'form'>): { sources: Set<string>; actions: Set<string> } {
	const all: { rowValues?: RowValue[]; rowActions?: string[] }[] = [
		...allBlocks(page.blocks).flatMap(b => (b.type === 'table' ? [b] : [])),
		...page.form?.sections.map(s => s as Partial<FormJsonList>) ?? [],
	];
	return {
		sources: new Set(all.flatMap(x => x.rowValues?.map(r => r.source) ?? [])),
		actions: new Set(all.flatMap(x => x.rowActions ?? [])),
	};
}

// what a page's (or a card's) blocks and form name, and through those (a source's then
// and input, an input's choices, a button's needs, busyWhile and refresh) the rest
export function pageUses(page: Pick<PluginPage, 'blocks' | 'form'>, d: Shared): Uses {
	const u = noUses();
	const rowed = rowParts(page);
	rowed.sources.forEach(s => u.sources.add(s));
	rowed.actions.forEach(a => u.actions.add(a));
	for (const b of allBlocks(page.blocks)) {
		if (b.type === 'input') u.inputs.add(b.input);
		else if (b.type === 'actions') b.actions.forEach(a => u.actions.add(a));
		else if (b.type === 'download') {
			if (b.action) u.actions.add(b.action);
			else u.sources.add(b.source!);
		} else if (b.type === 'file') {
			u.sources.add(b.read);
			u.actions.add(b.write);
		} else if (b.type !== 'text' && b.type !== 'form' && b.type !== 'tabs' && b.type !== 'upload') u.sources.add(b.source);
		if (b.type === 'chart' && typeof b.span === 'object') u.inputs.add(b.span.input);
		// (a value looked up: its source loads with the page)
		if (b.type === 'values' || b.type === 'table' || b.type === 'flow') for (const i of lookingItems(b)) if (i.lookup) u.sources.add(i.lookup.source);
		if (b.type === 'tile' && b.trend) {
			u.sources.add(b.trend.source);
			if (typeof b.trend.span === 'object') u.inputs.add(b.trend.span.input);
		}
	}
	for (const s of page.form?.sections ?? []) {
		if (s.readOnlyUnless) u.sources.add(s.readOnlyUnless);
		for (const f of s.fields) {
			if (f.choicesFrom) u.sources.add(f.choicesFrom.source);
			if (f.computed) u.sources.add(f.computed.source);
			if (f.generate) u.actions.add(f.generate);
		}
	}
	return usesClosure(u, d);
}

// u with what its entries use in turn
export function usesClosure(u: Uses, d: Shared): Uses {
	for (const a of u.actions) {
		const x = d.actions.get(a);
		for (const s of [...x?.needs ?? [], ...x?.refresh ?? [], ...x?.busyWhile ? [x.busyWhile.source] : []]) u.sources.add(s);
	}
	const todo = [...u.sources];
	const more = (tv: string) => {
		if (u.sources.has(tv)) return;
		u.sources.add(tv);
		todo.push(tv);
	};
	for (const i of u.inputs) if (d.inputs.get(i)?.choicesFrom) more(d.inputs.get(i)!.choicesFrom!.source);
	for (let s = todo.pop(); s !== undefined; s = todo.pop()) {
		const x = d.sources.get(s);
		for (const i of inputsIn(x?.params)) {
			u.inputs.add(i);
			// an input's choices from a source: that one too
			const c = d.inputs.get(i)?.choicesFrom;
			if (c) more(c.source);
		}
		for (const tv of x?.then ?? []) more(tv);
	}
	return u;
}

// the changes list masks a page's secret fields before its form is opened
export function markPageSecrets(page: PluginPage): void {
	for (const sec of page.form?.sections ?? []) for (const x of sec.fields) if (x.secret) markSecret(page.form!.config, x.option);
}

// --- calls and what they need

export type InputValues = Record<string, string>;

// the call with the inputs' choices put in (and the router's address, the
// upload's id), its types applied (an input it marks int holds only one:
// callTypes, inputChoices)
export function concreteCall(spec: CallSpec, inputs: InputValues, host = '', upload = ''): { object: string; method: string; params?: Record<string, unknown> } {
	const put = (p: Json): Json => (Array.isArray(p) ? p.map(put)
		: isObj(p) ? (Object.keys(p).length === 1 && typeof p.input === 'string' ? inputs[p.input] ?? ''
			: Object.keys(p).length === 1 && p.host === true ? bareHost(host)
			: Object.keys(p).length === 1 && p.upload === true ? upload
			: Object.fromEntries(Object.entries(p).map(([k, x]) => [k, put(x)])))
		: p);
	return { object: spec.object, method: spec.method, ...(spec.params !== undefined ? { params: typedParams(put(spec.params) as Record<string, unknown>, spec.types) } : {}) };
}

// the input a call takes, if any
export const callInput = (spec: CallSpec): string | undefined => inputsIn(spec.params)[0];

// What rpcd checks for a call, as alternatives (any one set allowed will
// do): the ubus method, and for its file object the path as rpcd checks
// it: read for read, list for stat and list, exec for the command alone or
// for the command with its arguments joined by spaces.
export function callChecks(c: { object: string; method: string; params?: Record<string, unknown> }): AccessCheck[][] {
	if (!c.object) return [[]];
	const base = ubusAccess(c.object, c.method);
	if (c.object !== 'file') return [[base]];
	const p = c.params ?? {};
	const file = (object: string, fn: string): AccessCheck => ({ scope: 'file', object, function: fn });
	if (c.method === 'read') return [[base, file(String(p.path), 'read')]];
	if (c.method === 'stat' || c.method === 'list') return [[base, file(String(p.path), 'list')]];
	if (c.method === 'exec') {
		const cmd = String(p.command);
		const args = Array.isArray(p.params) ? p.params.map(String) : [];
		return [[base, file(cmd, 'exec')], ...(args.length ? [[base, file([cmd, ...args].join(' '), 'exec')]] : [])];
	}
	return [[base]];
}

// what to ask rpcd for the calls of shared entries (a contribution's, as
// it uses them: every choice of a source's input)
export function usesChecks(u: Uses, d: Shared): AccessCheck[] {
	const out: AccessCheck[] = [];
	for (const id of u.sources) {
		const s = d.sources.get(id);
		const input = s && callInput(s);
		for (const v of input ? inputValues(d.inputs.get(input)) : s ? [''] : [])
			out.push(...callChecks(concreteCall(s!, input ? { [input]: v } : {})).flat());
	}
	for (const id of u.actions) {
		const a = d.actions.get(id);
		if (a) out.push(...callChecks(concreteCall(a.call, {})).flat());
	}
	return out;
}

export const anyAllowed = (access: Map<string, boolean> | undefined, alts: AccessCheck[][]) =>
	!!access && alts.some(set => set.every(c => access.get(accessKey(c)) === true));

// the values a call with an input is asked about: each choice; a text
// input's go only to the definition's own object, whose access doesn't
// depend on them: one, empty
const inputValues = (i: Input | undefined): string[] => (i?.text ? [''] : i?.choices.map(([c]) => c) ?? []);

// every concrete call of a source: one per choice of its input
export function sourceVariants(page: PluginPage, spec: CallSpec): { value?: string; call: ReturnType<typeof concreteCall> }[] {
	const input = callInput(spec);
	if (!input) return [{ call: concreteCall(spec, {}) }];
	return inputValues(page.inputs.get(input)).map(value => ({ value, call: concreteCall(spec, { [input]: value }) }));
}

// what to ask rpcd about the page, all at once
export function pluginPageChecks(page: PluginPage): AccessCheck[] {
	const out: AccessCheck[] = [];
	for (const s of page.sources.values()) for (const v of sourceVariants(page, s)) out.push(...callChecks(v.call).flat());
	for (const a of page.actions.values()) out.push(...callChecks(concreteCall(a.call, {})).flat());
	if (page.form) out.push(...formChecks(page.form.config).read, ...formChecks(page.form.config).write);
	if (allBlocks(page.blocks).some(b => b.type === 'upload')) out.push(...uploadChecks(page.id));
	return out;
}

// the uci calls a page's form makes (as uciNeeds, without importing the
// pages' list)
export function formChecks(config: string) {
	return {
		read: [ubusAccess('uci', 'get'), ubusAccess('uci', 'changes'), ubusAccess('sewr', 'pending'), { scope: 'uci', object: config, function: 'read' }],
		write: [
			ubusAccess('uci', 'set'), ubusAccess('uci', 'add'), ubusAccess('uci', 'delete'), ubusAccess('uci', 'order'), ubusAccess('uci', 'revert'),
			ubusAccess('sewr', 'apply'), ubusAccess('sewr', 'confirm'), ubusAccess('sewr', 'rollback'),
			{ scope: 'uci', object: config, function: 'write' },
		],
	};
}

// What the session may use of a page: sources (for an input, the choices
// it may call), actions, the form.
export interface PageAccess {
	sources: Set<string>;              // with at least one allowed call
	choices: Map<string, Set<string>>; // input: its allowed choices
	actions: Set<string>;
	formRead: boolean;
	formWrite: boolean;
	upload: boolean;                   // an upload block's four methods, all
}

export function pageAccess(page: PluginPage, access: Map<string, boolean> | undefined): PageAccess {
	const out: PageAccess = { sources: new Set(), choices: new Map(), actions: new Set(), formRead: false, formWrite: false, upload: false };
	for (const [id, s] of page.sources) {
		const input = callInput(s);
		for (const v of sourceVariants(page, s)) {
			if (!anyAllowed(access, callChecks(v.call))) continue;
			out.sources.add(id);
			if (input) out.choices.set(input, (out.choices.get(input) ?? new Set()).add(v.value!));
		}
	}
	for (const [id, a] of page.actions) if (anyAllowed(access, callChecks(concreteCall(a.call, {})))) out.actions.add(id);
	if (page.form) {
		const f = formChecks(page.form.config);
		out.formRead = anyAllowed(access, [f.read]);
		out.formWrite = out.formRead && anyAllowed(access, [f.write]);
	}
	// what fills a form it can't save isn't offered
	for (const [id, a] of page.actions) if (a.reply === 'fill' && !out.formWrite) out.actions.delete(id);
	if (allBlocks(page.blocks).some(b => b.type === 'upload')) out.upload = anyAllowed(access, [uploadChecks(page.id)]);
	// nor a button that takes an upload the session can't make
	for (const [id, a] of page.actions) if (takesUpload(a.call.params) && !out.upload) out.actions.delete(id);
	return out;
}

// whether a block shows anything for the session
export function blockShown(page: PluginPage, b: Block, a: PageAccess): boolean {
	switch (b.type) {
		case 'text': return true;
		case 'input': return [...page.sources.values()].some(s => callInput(s) === b.input) && !!a.choices.get(b.input)?.size;
		case 'actions': return b.actions.some(id => a.actions.has(id));
		case 'form': return a.formRead;
		case 'tabs': return b.tabs.some(tv => tv.blocks.some(x => blockShown(page, x, a)));
		case 'download': return b.action ? a.actions.has(b.action) : a.sources.has(b.source!);
		case 'file': return a.sources.has(b.read);
		case 'upload': return a.upload;
		default: return a.sources.has(b.source);
	}
}

// offered at all: something besides text to show
// (a button that only opens another page gives this one nothing to use)
export const pageShown = (page: PluginPage, a: PageAccess) => allBlocks(page.blocks).some(b => b.type !== 'text' && b.type !== 'input' && blockShown(page, b, a)
	&& !(b.type === 'actions' && b.actions.every(id => !a.actions.has(id) || page.actions.get(id)?.open !== undefined)));

// --- replies as rows

export type Row = Record<string, string>;

const newRow = (): Row => Object.create(null);
export const CELL_MAX = MAX.cell;
const cell = (v: string) => (v.length > MAX.cell ? v.slice(0, MAX.cell) : v);

function scalar(v: unknown): string | undefined {
	if (typeof v === 'string') return cell(v);
	if (typeof v === 'number' && Number.isFinite(v)) return String(v);
	if (typeof v === 'boolean') return v ? '1' : '0';
	return undefined;
}

// a row with what it doesn't have of up's values
function inherit(up: Row | undefined, r: Row): Row {
	if (up) for (const [k, x] of Object.entries(up)) if (!own(r, k)) r[k] = x;
	return r;
}

// an array of scalars as text, space-separated (a message's arguments)
const scalarOrList = (x: unknown) => (Array.isArray(x) && x.length <= 64 && x.every(y => scalar(y) !== undefined)
	? cell(x.map(scalar).join(' ')) : scalar(x));

function jsonRow(v: unknown, cols?: (string | null)[]): Row {
	const r = newRow();
	if (cols && Array.isArray(v)) {
		cols.forEach((c, i) => {
			const s = c ? scalar(v[i]) : undefined;
			if (c && s !== undefined) r[c] = s;
		});
	} else if (isObj(v)) {
		for (const [k, x] of Object.entries(v)) {
			const s = scalarOrList(x);
			if (s !== undefined && FIELD.test(k)) r[k] = s;
		}
	} else {
		const s = scalar(v);
		if (s !== undefined) r.value = s;
	}
	return r;
}

// tab-separated text: a line starting with # names the columns (spaces
// between names) unless the source fixes them; the rest are rows, the
// last MAX.rows of them
export function parseTsv(textIn: string, columns: string[] = []): Row[] {
	// a name it can't take is skipped where it is, so the next keep their place
	let cols: (string | null)[] = columns;
	const rows: Row[] = [];
	for (const line of textIn.split('\n')) {
		if (line.startsWith('#')) {
			if (!columns.length) cols = line.slice(1).trim().split(/\s+/).map(c => (FIELD.test(c) && !RESERVED.has(c) ? c : null));
			continue;
		}
		if (!line.trim()) continue;
		const f = line.replace(/\r$/, '').split('\t');
		const r = newRow();
		cols.forEach((c, i) => {
			if (c) r[c] = cell(f[i] ?? '');
		});
		rows.push(r);
		if (rows.length > MAX.rows) rows.shift();
	}
	return rows;
}

// A source's reply as rows. JSON: the value at path; an array is a row per
// element (an object's scalar values by key, anything else as `value`),
// an object one row. TSV: the text of the reply's `from` value (stdout for
// file exec, data for file read).
export function parseSource(parse: Parse, reply: unknown): Row[] {
	if (parse.as === 'file') return [];
	if (parse.as === 'job') return logJob(reply)?.running ? [jsonRow((reply as { job: unknown }).job)] : [];
	if (parse.as === 'json') {
		if (parse.from) {
			const tv = isObj(reply) ? reply[parse.from] : undefined;
			if (typeof tv !== 'string') throw new Error(t('sewr.core.plugin-page.reply_has_no', 'the reply has no {key}', { key: parse.from }));
			try {
				reply = JSON.parse(tv);
			} catch {
				throw new Error(t('sewr.core.plugin-page.reply_key_not_json', 'the reply\'s {key} isn\'t JSON', { key: parse.from }));
			}
		}
		// column names for rows that are arrays (nlbw's { columns, data })
		let names: unknown = reply;
		for (const k of parse.columnsAt ?? []) names = isObj(names) && own(names, k) ? names[k] : undefined;
		const cols = parse.columnsAt && Array.isArray(names) ? names.map(c => (typeof c === 'string' && FIELD.test(c) && !RESERVED.has(c) ? c : null)) : undefined;
		// each value the path leads to, with the scalar values of the
		// elements a * passed through (vnstat's interface name on its days)
		let at: [unknown, Row | undefined][] = [[reply, undefined]];
		for (const k of parse.path) {
			if (k === '*') {
				at = at.flatMap(([v, up]) => (Array.isArray(v) ? v : isObj(v) ? Object.values(v) : []).slice(-MAX.rows).map(x => [x, inherit(up, jsonRow(x))] as [unknown, Row])).slice(-MAX.rows);
			} else at = at.map(([v, up]) => [isObj(v) && own(v, k) ? v[k] : undefined, up]);
		}
		// the newest MAX.rows, never more than twice that held
		let rows: Row[] = [];
		for (const [v, up] of at) {
			for (const x of Array.isArray(v) ? v.slice(-MAX.rows) : v === undefined || v === null ? [] : [v]) rows.push(inherit(up, jsonRow(x, cols)));
			if (rows.length > 2 * MAX.rows) rows = rows.slice(-MAX.rows);
		}
		return rows.slice(-MAX.rows);
	}
	const tv = parse.from ? (isObj(reply) ? reply[parse.from] : undefined) : reply;
	return typeof tv === 'string' ? parseTsv(tv, parse.columns) : [];
}

// A source's reply as rows: a built-in's adapter's (built-in-defs.ts),
// held to what a parse gives (string values, MAX.rows of them, each cut
// at MAX.cell), or its parse's; each stamped with at, when the reply came
// (ms on this client's clock: now, as a reply is made rows when it comes),
// which an ago is drawn against.
export function replyRows(s: Pick<Source, 'parse' | 'rows'>, reply: unknown, at: number = Date.now()): Row[] {
	if (!s.rows) return stampReply(parseSource(s.parse, reply), at);
	return stampReply(s.rows(reply).slice(-MAX.rows).map(r => {
		const out = newRow();
		for (const [k, v] of Object.entries(r)) if (typeof v === 'string' && FIELD.test(k)) out[k] = cell(v);
		return out;
	}), at);
}

export function matchesWhere(r: Row, w?: Where): boolean {
	return !w || Object.entries(w).every(([k, vals]) => vals.includes(r[k] ?? ''));
}

// a table's rows: filtered, the newest per value of latestBy (rows come
// oldest first, as files grow), newest first if asked, at most limit
export function tableRows(rows: Row[], b: { where?: Where; latestBy?: string; newestFirst?: boolean }, limit = Infinity): Row[] {
	let out = rows.filter(r => matchesWhere(r, b.where));
	if (b.latestBy) {
		const last = new Map<string, Row>();
		for (const r of out) last.set(r[b.latestBy] ?? '', r);
		out = [...last.values()];
	}
	if (b.newestFirst) out = [...out].reverse();
	return out.slice(0, limit);
}

// --- values as text: format-value.ts (Interfaces' protocol status uses it
// without the checker)

export { formatValue, stateOf } from './format-value.ts';

const num = (v: string) => (v.trim() === '' ? NaN : Number(v));

// --- a table's choices

const TABLE_CHOICES = ['filter', 'sort', 'least', 'groupBy'];

// filter and sort: true, false (none) or an object of their keys (a key
// an older client doesn't know, as filter's fields: left out, not refused);
// least:
// a field's values in order, least first
function tableChoices(o: Record<string, unknown>, at: string, columns: Item[]): TableChoices {
	const out: TableChoices = {};
	const onOrKeys = (k: string, allowed: string[]) => {
		const v = o[k];
		if (typeof v === 'boolean') return v ? {} : undefined;
		if (!isObj(v)) throw new DefError(`${at}.${k}: neither true, false nor an object`);
		return keys(v, `${at}.${k}`, allowed);
	};
	if (own(o, 'filter')) {
		const f = onOrKeys('filter', ['placeholder', 'fields']);
		if (f) {
			const placeholder = optText(f, 'placeholder', `${at}.filter`, MAX.label, false, PLACE.example);
			// (a field a column draws, as its value or its second line; a
			// package's slot columns are never filtered by, so not theirs)
			const fields = own(f, 'fields') ? list(f.fields, `${at}.filter.fields`, MAX.items, (x, a) => {
				const field = name(x, a, FIELD);
				if (!columns.some(c => c.field === field || c.sub?.field === field)) throw new DefError(t('sewr.core.plugin-page.isn_t_drawn_by_any', '{at}: “{field}” isn\'t drawn by any of the table\'s columns (nor a column\'s second line), so there\'s no text of it to match', { at: a, field }));
				return field;
			}, 1) : undefined;
			if (fields && new Set(fields).size < fields.length) throw new DefError(`${at}.filter.fields: a field twice`);
			out.filter = { ...(placeholder ? { placeholder } : {}), ...(fields ? { fields } : {}) };
		}
	}
	if (own(o, 'sort')) {
		const s = onOrKeys('sort', ['field', 'descending']);
		if (s) {
			if (own(s, 'descending') && !own(s, 'field')) throw new DefError(`${at}.sort: descending without a field`);
			const field = own(s, 'field') ? name(s.field, `${at}.sort.field`, FIELD) : undefined;
			if (field !== undefined && !columns.some(c => c.field === field)) throw new DefError(`${at}.sort.field: “${field}” isn't one of the table's columns`);
			out.sort = field === undefined ? {} : { field, ...(own(s, 'descending') && bool(s.descending, `${at}.sort.descending`) ? { descending: true } : {}) };
		}
	}
	if (own(o, 'least')) {
		const a = `${at}.least`;
		const l = keys(o.least, a, ['field', 'label', 'values', 'default'], ['field', 'label', 'values']);
		const values = list(l.values, `${a}.values`, MAX.least, choice, 2);
		if (new Set(values.map(([v]) => v)).size < values.length) throw new DefError(`${a}.values: a value twice`);
		const def = own(l, 'default') ? l.default : values[0][0];
		if (typeof def !== 'string' || !values.some(([v]) => v === def)) throw new DefError(`${a}.default: not one of its values`);
		const field = name(l.field, `${a}.field`, FIELD);
		const priority = priorityField(columns, field);
		if (priority) severityNames(values.map(([v]) => v), `${a}.values`, true);
		out.least = { field, label: text(l.label, `${a}.label`, MAX.label), values, default: def, ...(priority ? { priority: true as const } : {}) };
	}
	if (own(o, 'groupBy')) {
		const a = `${at}.groupBy`;
		const g = keys(o.groupBy, a, ['field', 'label', 'sum', 'count', 'grouped'], ['field', 'label']);
		const field = name(g.field, `${a}.field`, FIELD);
		if (!columns.some(c => c.field === field)) throw new DefError(`${a}.field: “${field}” isn't one of the table's columns`);
		const sum = own(g, 'sum') ? list(g.sum, `${a}.sum`, MAX.items, (x, at) => {
			const f = name(x, at, FIELD);
			const cs = columns.filter(c => c.field === f);
			if (!cs.length) throw new DefError(t('sewr.core.plugin-page.isn_t_one_of_the', '{at}: “{field}” isn\'t one of the table\'s columns', { at, field: f }));
			if (f === field) throw new DefError(t('sewr.core.plugin-page.is_the_field_grouped_by', '{at}: “{field}” is the field grouped by', { at, field: f }));
			if (!cs.every(summedColumn)) throw new DefError(t('sewr.core.plugin-page.is_a_column_of_a', '{at}: “{field}” is a column of a format not summed ({formats}; no map)', { at, field: f, formats: [...SUMMED].join(', ') }));
			// (a second line of a field summed is summed too)
			if (columns.some(x => x.sub?.field === f && !summedColumn(x.sub))) throw new DefError(t('sewr.core.plugin-page.is_also_a_column_s', '{at}: “{field}” is also a column\'s second line of a format not summed ({formats}; no map)', { at, field: f, formats: [...SUMMED].join(', ') }));
			return f;
		}, 1) : [];
		if (new Set(sum).size < sum.length) throw new DefError(`${a}.sum: a field twice`);
		const count = optText(g, 'count', a, MAX.label);
		if (count === undefined && !sum.length) throw new DefError(t('sewr.core.plugin-page.nothing_to_total_neither_sum', '{at}: nothing to total (neither sum nor count)', { at: a }));
		out.groupBy = {
			field, label: text(g.label, `${a}.label`, MAX.label), sum, ...(count !== undefined ? { count } : {}),
			grouped: own(g, 'grouped') ? bool(g.grouped, `${a}.grouped`) : false,
		};
	}
	return out;
}

// --- charts

// a chart's measure, shape and forms; a form its measure and shape don't
// fit is one this client doesn't know drawn so (a newer one may)
function chartKind(o: Record<string, unknown>, at: string): ChartKind {
	const measure = own(o, 'measure') ? oneOf(o.measure, `${at}.measure`, MEASURES, 'measure', 'level') : undefined;
	const shape = own(o, 'shape') ? oneOf(o.shape, `${at}.shape`, SHAPES, 'shape', 'separate') : undefined;
	const fit = measureForms(measure, shape);
	const forms = own(o, 'forms') ? [...new Set(list(o.forms, `${at}.forms`, FORMS.length, (f, a) => {
		const form = oneOf(f, a, FORMS, 'form', fit[0]);
		if (!fit.includes(form)) unknown(a, t('sewr.core.plugin-page.form_doesnt_fit', '“{form}” doesn\'t fit its measure and shape ({forms} do)', { form, forms: fit.join(', ') }));
		return form;
	}, 1))] : undefined;
	if (shape === 'pair' && Array.isArray(o.series) && o.series.length !== 2) throw new DefError(`${at}.shape: a pair has two series, in and out`);
	return { ...(measure ? { measure } : {}), ...(shape ? { shape } : {}), ...(forms ? { forms } : {}) };
}

export interface PluginSeries {
	key: string;
	label: string;
	points: [number, number][]; // [x seconds, value], oldest first
	out?: boolean;              // a pair's second series
}

// A span's largest value: its own, or its input's largest choice (and at
// least floor), or `none` where it says none.
export function spanMost(span: number | { input: string } | undefined, inputs: Map<string, { choices: [string, string][] }>, none: number, floor = 0): number {
	if (typeof span === 'number') return span;
	return span ? Math.max(...(inputs.get(span.input)?.choices ?? []).map(([c]) => Number(c)), floor) : none;
}

// a chart's lines: each series, per value of splitBy (in the order they
// first show up), at most MAX.chartLines; rows without a number skipped.
// A rate's points are its counter's growth per second between one row
// and the one before (of its split, by x), times its scale: none for the
// first, where it went back (a reset, a wrap) or across more than gap s.
export function chartSeries(b: Extract<Block, { type: 'chart' }>, rows: Row[], gap = Infinity): PluginSeries[] {
	const kept = rows.filter(r => matchesWhere(r, b.where));
	const splits = b.splitBy ? [...new Set(kept.map(r => r[b.splitBy!] ?? ''))] : [undefined];
	const out: PluginSeries[] = [];
	for (const split of splits) for (const s of b.series) {
		if (out.length >= MAX.chartLines) break;
		const points: [number, number][] = [];
		for (const r of kept) {
			if (split !== undefined && (r[b.splitBy!] ?? '') !== split) continue;
			const x = num(r[b.x] ?? ''), y = num(r[s.field] ?? '');
			if (Number.isFinite(x) && Number.isFinite(y)) points.push([x, y]);
		}
		points.sort((p, q) => p[0] - q[0]);
		if (s.rate) points.splice(0, points.length, ...ratePoints(points, gap, s.scale ?? 1));
		if (!points.length) continue;
		const tag = split === undefined ? '' : ` (${b.splitLabels?.[split] ?? (shownLine(split) ? split || '–' : NOT_PLAIN())})`;
		out.push({ key: `${s.field}:${split ?? ''}`, label: `${s.label}${tag}`, points, ...(b.shape === 'pair' && s === b.series[1] ? { out: true } : {}) });
	}
	return out;
}

// a counter's points (by x) as its growth per second, times scale
export function ratePoints(points: [number, number][], gap: number, scale = 1): [number, number][] {
	const out: [number, number][] = [];
	for (let i = 1; i < points.length; i++) {
		const [t0, v0] = points[i - 1], [tv, v] = points[i], dt = tv - t0;
		if (dt > 0 && dt <= gap && v >= v0) out.push([tv, ((v - v0) / dt) * scale]);
	}
	return out;
}

// --- the form

// The page's form in the form layer's terms: one UCI section per form
// section, or every section of a type (titles and summaries made from the
// options the definition names). A section whose readOnlyUnless source has
// no data is read-only (e.g. its client isn't installed: its settings stay
// as they are; a list's rows can't be added, removed or moved). Choices
// from a source are read whenever the form needs them (rows()), so they
// follow the source as it loads again.
export function pluginFormDef(f: NonNullable<PluginPage['form']>, rows: SourceRows, readOnly: (source: string) => boolean, calls?: FieldCalls): FormDef {
	return {
		config: f.config,
		sections: f.sections.map((s): FormSection => {
			// a list leaves out a section the form has on its own (by name)
			const singles = new Set(f.sections.flatMap(x => ('section' in x ? [x.section] : [])));
			const fixed = !!s.readOnlyUnless && readOnly(s.readOnlyUnless);
			// (its help may be hidden, never that it's read-only: a state)
			const help = sentences(fixed ? closed(s.help ?? '') : s.help ?? '', fixed ? s.readOnlyNote ?? '' : '');
			const fields: Field[] = [];
			fields.push(...s.fields.map(j => withCalls(formFieldDef(j, rows, fixed), j, calls, () => fields)));
			const across = acrossFields(s, fields);
			const common = { title: s.title, ...(help ? { help } : {}), fields, ...(across.hint ? { hint: across.hint } : {}) };
			if ('section' in s) return { ...common, section: s.section, ...(across.check ? { check: across.check } : {}) };
			const unique = listCheck(s).check;
			const check = unique && across.check ? (v: FormValues, ctx: CheckContext) => ({ ...across.check!(v), ...unique(v, ctx) }) : unique ?? across.check;
			return { ...common, ...listDef(s, fixed, singles), ...(check ? { check } : {}) };
		}),
	};
}

// A row's title from its options (shown: a value as the row says it):
// the first that isn't empty, cut to its max characters (… after), with
// its label before it ("Peer abcd1234…"); '' if none.
export function rowTitleOf(tv: FormJsonList['rowTitle'], shown: (option: string, v: UciValue | undefined) => string): (v: FormValues) => string {
	const options = tv.options ?? (tv.option ? [{ option: tv.option }] : []);
	return v => {
		for (const { option, max, label } of options) {
			const x = shown(option, v[option]);
			if (!x) continue;
			const cut = max !== undefined && x.length > max ? `${x.slice(0, max)}…` : x;
			return label ? `${label} ${cut}` : cut;
		}
		return '';
	};
}

// a value as a closed row says it: a choice by its label, a flag that's on by its field's
export function rowValue(f: Pick<FormJsonField, 'type' | 'label' | 'choices'> | undefined, v: UciValue | undefined, between = ' '): string {
	const tv = Array.isArray(v) ? v.join(between) : (v ?? '').trim();
	if (f?.type === 'flag') return tv === '1' ? f.label : '';
	return f?.choices?.find(([c]) => c === tv)?.[1] ?? tv;
}

// What a list's unique and differsFrom say of a row: its siblings (the
// other rows it's held against), and the parent row's values if it has one;
// taken: what's said of a value a sibling has, same: of one it may not be.
export function acrossRows(given: FormJsonField[], taken: string, same: (other: string) => string) {
	const unique = given.filter(f => f.unique), differs = given.filter(f => f.differsFrom);
	if (!unique.length && !differs.length) return undefined;
	return (values: FormValues, siblings: FormValues[], up?: FormValues): FormErrors => {
		const errors: FormErrors = {};
		const whole = (v: UciValue | undefined) => uciList(v).join(' ');
		for (const f of unique) {
			const mine = whole(values[f.option]);
			if (mine && siblings.some(s => whole(s[f.option]) === mine)) errors[f.option] = taken;
		}
		for (const f of differs) {
			const d = f.differsFrom!, other = 'parent' in d ? d.parent : d.field;
			const mine = whole(values[f.option]);
			if (mine && mine === whole(('parent' in d ? up : values)?.[other])) errors[f.option] ??= same(other);
		}
		return errors;
	};
}

// An operand's number: an option's value (empty: what it stands for, else
// its field's default), times its unit's; undefined when it isn't a number
// or its unit isn't one the check has (the field's own check says why).
function operandValue(o: Operand, c: FieldCheck, v: FormValues, fields: Map<string, Field>): number | undefined {
	const tv = (x: UciValue | undefined) => (Array.isArray(x) ? x.join(' ') : x ?? '').trim();
	let n: number, unit: string | undefined;
	if ('value' in o) {
		n = o.value;
		unit = o.unit;
	} else {
		let s = tv(v[o.option]);
		if (s === '') s = o.empty !== undefined ? String(o.empty) : fields.get(o.option)?.default ?? '';
		if (!/^-?\d{1,10}(\.\d{1,6})?$/.test(s)) return undefined;
		n = Number(s);
		if (o.unit) unit = tv(v[o.unit]) || fields.get(o.unit)?.default || '';
	}
	if (unit === undefined) return n;
	return c.units && own(c.units, unit) ? n * c.units[unit] : undefined;
}

const HOLDS: Record<CompareOp, (a: number, b: number) => boolean> = {
	'>=': (a, b) => a >= b, '>': (a, b) => a > b, '<=': (a, b) => a <= b, '<': (a, b) => a < b, '==': (a, b) => a === b, '!=': (a, b) => a !== b,
};

// what a check says of a row as edited: undefined while it holds, or
// doesn't apply (its `when`, its field hidden, a value that isn't a number)
export function fieldCheckFails(c: FieldCheck, v: FormValues, fields: Map<string, Field>): boolean {
	const at = fields.get(c.at);
	if (at && !shown(at, v)) return false;
	if (c.when && !shown({ option: '', label: '', type: 'text', depends: dependsOf(c.when) }, v)) return false;
	const l = operandValue(c.left, c, v, fields), r = operandValue(c.right, c, v, fields);
	return l !== undefined && r !== undefined && !HOLDS[c.op](l, r);
}

// A section's checks across its fields as the form layer's check (errors:
// Save refuses a changed row) and hint (said only), each the first at its field.
function acrossFields(s: FormJsonSection, given: Field[]): { check?: (v: FormValues) => FormErrors; hint?: (v: FormValues) => FormErrors } {
	if (!s.checks?.length) return {};
	const fields = new Map(given.map(f => [f.option, f]));
	const of = (level: FieldCheck['level']) => {
		const mine = s.checks!.filter(c => c.level === level);
		if (!mine.length) return undefined;
		return (v: FormValues): FormErrors => {
			const out: FormErrors = {};
			for (const c of mine) if (!out[c.at] && fieldCheckFails(c, v, fields)) out[c.at] = c.message;
			return out;
		};
	};
	const check = of('error'), hint = of('hint');
	return { ...(check ? { check } : {}), ...(hint ? { hint } : {}) };
}

// a page's list: unique among its rows
function listCheck(s: FormJsonSection) {
	const check = acrossRows(s.fields, t('sewr.core.common.already_in_another_row', 'Already in another row of this list'), o => o);
	return check ? { check: (v: FormValues, ctx: CheckContext) => check(v, ctx.rows.filter((_, k) => k !== ctx.index)) } : {};
}

// a list's row title and summary line, as functions of the row's values
function listDef(s: FormJsonList & { fields: FormJsonField[] }, fixed: boolean, singles: Set<string>) {
	const shown = (option: string, v: UciValue | undefined) => rowValue(s.fields.find(x => x.option === option), v);
	// a section's own name (never UCI's cfgXXXXXX for an anonymous one); a
	// new named row's as typed
	const named = (v: FormValues, name?: string, anonymous?: boolean) => (name !== undefined ? (anonymous ? '' : name)
		: s.named && typeof v[NAME] === 'string' ? v[NAME].trim() : '');
	const { fallback } = s.rowTitle;
	const title = rowTitleOf(s.rowTitle, shown);
	return {
		type: s.type,
		...(singles.size ? { filter: (u: { '.name': string }) => !singles.has(u['.name']) } : {}),
		rowTitle: (v: FormValues, name?: string, anonymous?: boolean) => shownText(title(v) || named(v, name, anonymous) || fallback),
		...(s.summary ? {
			summary: (v: FormValues) => s.summary!.map(({ option: o, label }) => {
				const tv = shownText(shown(o, v[o]));
				return tv && label ? `${label} ${tv}` : tv;
			}).filter(Boolean).join(' · ') || undefined,
		} : {}),
		...(s.named && !fixed ? { named: s.named } : {}),
		...(s.add && !fixed ? { add: s.add } : {}),
		...(s.remove && !fixed ? { remove: true } : {}),
		...(s.sortable && !fixed ? { sortable: true } : {}),
		...(s.empty ? { empty: s.empty } : {}),
	};
}

// what a field's generate and computed calls come from: the definition's
// entries, and whether the session may make them (given the context)
export interface FieldCalls {
	actions: Map<string, Action>;
	sources: Map<string, Source>;
	may: (kind: 'action' | 'source', id: string, context: any) => boolean;
}

// a computed field's source: made once its field has stayed the same this long
const COMPUTED_SETTLE_MS = 500;

// A field with a generate's and a computed field's calls made on its
// behalf (rowFields: those its reply may fill).
export function withCalls(f: Field, j: FormJsonField, calls: FieldCalls | undefined, rowFields: () => Field[]): Field {
	if (!calls) return f;
	if (j.generate) {
		const a = calls.actions.get(j.generate)!;
		f.generate = {
			label: a.label,
			values: async (ubus, row) => {
				const c = callWith(a.call, { row });
				const why = notSent(a.call, c);
				if (why) throw new Error(why);
				const got = readFill(await ubus.call(c.object, c.method, c.params), rowFields());
				if (!got.ok) throw new Error(got.lines.join(' '));
				return got.fill.values;
			},
			offered: ctx => calls.may('action', j.generate!, ctx),
		};
	}
	if (j.computed) {
		const { source, value, from } = j.computed;
		const s = calls.sources.get(source)!;
		f.derive = {
			from,
			value: async (ubus, v) => {
				const c = callWith(s, { row: { [from]: v } });
				const why = notSent(s, c);
				if (why) throw new Error(why);
				const x = replyRows(s, await ubus.call(c.object, c.method, c.params))[0]?.[value];
				if (!x) throw new Error(t('sewr.core.plugin-page.answer_has_no_value', 'the router\'s answer has no value'));
				// a value of the kind it's worked out from (a key's: a key), one line of plain text
				const of = rowFields().find(y => y.option === from);
				const bad = !shownLine(x) ? protect('error', t('sewr.core.plugin-page.not_plain_text', 'not plain text')) : of?.validate && validateField({ option: of.option, label: of.label, type: 'text', validate: of.validate }, x);
				if (bad) throw new Error(t('sewr.core.plugin-page.answer_refused', 'the router\'s answer: {problem}', { problem: bad }));
				return x;
			},
			offered: ctx => calls.may('source', source, ctx),
			settle: COMPUTED_SETTLE_MS,
		};
	}
	return f;
}

// what a form's choices from a source read: the source's rows as loaded
// (context: the form's, on a screen with slots)
export type SourceRows = (source: string, context?: any) => Row[] | undefined;

// nothing of a definition's shared entries
export const noUses = (): Uses => ({ inputs: new Set(), sources: new Set(), actions: new Set() });

// A field of a slot's as the form takes it, its calls made on its behalf
// and their entries noted (u); its choices from a source read through the
// form's context (rowFields: those a generate's reply may fill).
export function slotField(j: FormJsonField, d: { file: string; shared: Shared }, u: Uses, rowFields: () => Field[]): Field {
	if (j.generate) u.actions.add(j.generate);
	if (j.computed) u.sources.add(j.computed.source);
	if (j.choicesFrom) u.sources.add(j.choicesFrom.source);
	const { actions, sources } = d.shared;
	const checks = (c: CallSpec) => callChecks(concreteCall(c, {}));
	return withCalls(formFieldDef(j, (id, ctx) => ctx?.sourceRows?.(d.file, id), false), j, {
		actions, sources, may: (kind, id, ctx) => !!ctx?.may?.(checks(kind === 'action' ? actions.get(id)!.call : sources.get(id)!)),
	}, rowFields);
}

// the sources a screen loads for a contribution's sake (needs, busyWhile
// and refresh of its buttons, choices from a source): those u names that
// have rows, a computed field's and a status not among them, with their then
export function loadedSources(u: Uses, d: Shared, without: string[] = []): Map<string, SlotSource> {
	const all = usesClosure(u, d);
	return new Map([...d.sources].filter(([id, s]) => all.sources.has(id) && !without.includes(id) && !takesFormValues(s) && s.parse.as !== 'file')
		.map(([id, s]) => [id, { ...s, checks: callChecks(concreteCall(s, {})) }]));
}

// a checked field as the form layer takes it
export function formFieldDef(j: FormJsonField, rows: SourceRows, fixed: boolean): Field {
	// a computed field shows as text, read-only (its derive: the slot's)
	const f: Field = { option: j.option, label: j.label, type: j.type === 'computed' ? 'text' : j.type };
	for (const k of ['help', 'required', 'validate', 'min', 'max', 'default', 'placeholder', 'clearWhenHidden', 'secret', 'file', 'binary'] as const)
		if (j[k] !== undefined) (f as any)[k] = j[k];
	// several lines: as typed, a last line's end included
	if (j.type === 'textarea') f.raw = true;
	if (fixed) f.fixed = true;
	if (j.choicesFrom) {
		const c = j.choicesFrom;
		const fixedChoices = j.choices ?? [];
		f.choices = ctx => {
			const got = sourceChoices(c, rows(c.source, ctx?.context), MAX.fieldChoices, fixedChoices);
			// none from the router (not loaded, failed, not allowed), typed: none at all, so a text field (Field.typed)
			return c.typed && !got.length ? [] : [...fixedChoices, ...got];
		};
		// none from the router (not loaded, failed, not allowed): typed in
		if (c.typed) f.typed = true;
	} else if (j.choices) f.choices = j.choices;
	if (j.depends) f.depends = dependsOf(j.depends);
	return f;
}

// a definition's depends as the form layer's
export const dependsOf = (sets: NonNullable<FormJsonField['depends']>): Depends => sets.map(set => Object.fromEntries(Object.entries(set).map(([o, want]): [string, DependValue] =>
	[o, Array.isArray(want) ? want : (v => !want.not.includes(Array.isArray(v) ? v.join(' ') : v.trim()))])));
