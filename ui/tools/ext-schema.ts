// The JSON Schema of one ext.d definition file, format 2
// (api/ext/format-2.json), made from the checker's own names, sets and
// limit tables (the MAX of core's ext.ts, plugin-page.ts and the slots),
// so the two can't drift on a vocabulary or a count: a new widget,
// validator or slot, or a limit changed there, changes the schema once
// this is run again. The limits the checker writes where it checks,
// rather than in a table, are INLINE below, each as the checker has it
// (api/ext/README.md lists them too), and the parity samples in
// core/test/ext-schema.test.ts hold them to it; so do the character sets
// of a few strings (a choicesFrom suffix: 1 to 16, a unit's name: 1 to 32).
//
//   node tools/ext-schema.ts           write api/ext/format-2.json
//   node tools/ext-schema.ts --check   exit 1 if the file isn't current
//
// The schema is closed: a definition valid against it is one today's
// clients accept and show all of (guards and other packages' keys aside).
// The checker refuses less, leaving out only the contribution that has
// something it doesn't know, and refuses more, for rules across entries
// a schema can't say (a `when` naming a guard the definition has, a
// source that reads, a `then` that goes round): x-checker-only and
// api/ext/README.md list those. Where the two differ, the checker wins.
// Uses only the keywords tools/json-schema.ts checks (api/README.md).

import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { CATALOGUE, FEATURES } from '../core/src/catalogue.ts';
import { FORMS, MEASURES, measureForms, SHAPES } from '../core/src/chart-stats.ts';
import { FLOW_TOP_MAX } from '../core/src/flow.ts';
import { BAR_FORMATS, BAR_ORDERS, BAR_SHAPES, BARS_TOP_MAX } from '../core/src/bars.ts';
import { DEF_MAX as DEF, GUARD_FILE } from '../core/src/ext.ts';
import {
	BAD_TEXT, CONFIG, FIELD, FILE_NAME, ID, LABEL_KEY, METHOD, MODULE, OBJECT, OPTION, PARTS_MAX, PATH, PROTO, RESERVED, SECTION, SLOT, TEXT_KINDS, TYPE,
} from '../core/src/ext-check.ts';
import { validators } from '../core/src/form.ts';
import { apiJson } from './api-json.ts';
import { LISTS, PAGE_SLOT } from '../core/src/list-slot.ts';
import { PAGE_GROUPS, PAGES } from '../core/src/pages.ts';
import { BLOCKS, COMPARE_OPS, FIELD_TYPES, FORMATS, KEEP_SPAN_MAX, PAGE_MAX as PAGE, RATE_FORMATS, RATE_SCALE_MAX, THRESHOLD_MAX, UPLOAD_ACCEPT, UPLOAD_METHODS, WRAPPERS } from '../core/src/plugin-page.ts';
import { RATE_BY_MAX } from '../core/src/rates.ts';
import { PARAM_TYPES } from '../core/src/reply.ts';
import { PROTO_MAX } from '../core/src/proto-slot.ts';
import { SECTION_MAX } from '../core/src/section-slot.ts';
import { CARD_MAX } from '../core/src/status-slot.ts';
import { LABEL_MAX as DEVICE_LABEL } from '../core/src/device-slot.ts';
import { CHILD_PROTO } from '../core/src/protocols.ts';
import { SLOTS } from '../core/src/slots.ts';

type S = Record<string, unknown>;

// The limits core's checker writes inline (plugin-page.ts unless said),
// not in a MAX table: change one there, change it here.
export const INLINE = {
	help: 400,          // a help, a button's confirm, done and unavailable, a section's readOnlyNote
	empty: 200,         // what a block, a list or a value says for nothing
	note: 600,          // a block's note (lines)
	message: 200,       // a check's message
	prefix: 8,          // a value's prefix
	tsvColumns: 32,     // a tsv source's columns
	mapKey: 64,         // a key of a map of labels
	whereFields: 4,     // where: fields
	whereValues: 16,    // where: values a field
	dependValues: 32,   // depends: values an option
	path: 256,          // a file path
	poll: [3, 3600],    // a source's poll, s
	maxSeconds: [60, 86400], // a busyWhile's maxSeconds
	tableLimit: 500,    // a table's rows
	order: 99,          // a page's or a card's order
	span: [60, 10 * 366 * 86400], // a chart's span, s
	titleMax: 64,       // a child list's rowTitle option's max
	number: 1e9,        // a number field's min and max, a check's numbers
	children: 1,        // a protocol's child lists
} as const;

export const SCHEMA_FILE = resolve(import.meta.dirname, '../../api/ext/format-2.json');

// a pattern as JSON Schema takes it: the regex's source, every character
// past ASCII as \uXXXX so the file shows what the class holds
const pattern = (src: string) => src.replace(/[^\x20-\x7e]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
const re = (r: RegExp) => pattern(r.source);
// BAD_TEXT's class, without its brackets
const BAD = BAD_TEXT.source.slice(1, -1);

const ref = (name: string): S => ({ $ref: `#/$defs/${name}` });
const obj = (properties: S, required: string[] = [], more: S = {}): S => ({
	type: 'object', properties, ...(required.length ? { required } : {}), additionalProperties: false, ...more,
});
const arr = (items: S | boolean, max: number, min = 0): S => ({ type: 'array', items, ...(min ? { minItems: min } : {}), maxItems: max });
const int = (minimum: number, maximum: number): S => ({ type: 'integer', minimum, maximum });
const bool: S = { type: 'boolean' };
const oneOfKeys = (...keys: string[]): S => ({ oneOf: keys.map(k => ({ required: [k] })) });
const notWith = (...keys: string[]): S => ({ not: { anyOf: keys.map(k => ({ required: [k] })) } });
// if the member k is (one of) values, then …
const when = (k: string, is: S, then: S): S => ({ if: { properties: { [k]: is }, required: [k] }, then });
const has = (k: string, then: S): S => ({ if: { required: [k] }, then });

export function extSchema(): S {
	const defs: S = {};
	const def = (name: string, s: S) => {
		defs[name] = s;
		return ref(name);
	};

	// --- names: their character sets, never a name Object has (RESERVED)
	const reserved = { not: { enum: [...RESERVED] } };
	const NAMES: [string, RegExp, string][] = [
		['id', ID, 'a guard, input, source or action: a-z, then a-z 0-9 _, at most 32'],
		['fileName', FILE_NAME, 'a definition\'s id (its file\'s name), a page\'s sub, a card\'s or a column\'s id: a-z, then a-z 0-9 -, at most 32'],
		['field', FIELD, 'a column, or a key in a reply'],
		['option', OPTION, 'a UCI option'],
		['config', CONFIG, 'a UCI config'],
		['section', SECTION, 'a UCI section: a name, or @TYPE[N]'],
		['type', TYPE, 'a UCI section type'],
		['object', OBJECT, 'a ubus object'],
		['method', METHOD, 'a ubus method'],
		['proto', PROTO, 'a netifd protocol, or a device type'],
		['module', MODULE, 'a kernel module, as the kernel names it'],
		['slot', SLOT, 'a slot, or a catalogue entry'],
		['labelKey', LABEL_KEY, 'a label\'s translation key: the definition\'s id, a dot, then its own name (speedtest-monitor.run; sewr\'s own begin sewr.), as sewr-ext-check warns'],
	];
	for (const [name, r, description] of NAMES) def(name, { description, type: 'string', pattern: re(r), ...reserved });

	// --- text: a label, help or message, a string or { text, key, kind }; one
	// line unless lines; not empty or only spaces; no control characters,
	// bidirectional marks or characters that don't show
	// (its string, as a { text, field } confirm's text is: no { text, key } within)
	const textString = (max: number, lines = false): S => ({ type: 'string', maxLength: max, pattern: pattern(`^(?=[\\s\\S]*\\S)[^${BAD}${lines ? '' : '\\n'}]*$`) });
	def('textKind', {
		description: 'What a text is (docs/extensions.md, Kinds of text): explain, hint, example and advice a user may hide, each behind its own switch; warning, error, state and confirm never hidden; text anything else. Without one, its place\'s: help, intro and a block\'s note explain; a block\'s or a list\'s empty and readOnlyNote state; a text block\'s text, a label, a title, a choice, a map\'s value text; confirm confirm; done and unavailable state; exit error; a check\'s message error, or (level hint, said where a warning is) warning; a placeholder example. A label, a title, a choice, a value and a check\'s message are shown whatever their kind. Needs the sewr-web that knows kinds (docs/versioning.md)',
		enum: [...TEXT_KINDS],
	});
	const textDef = (max: number, lines = false): S => {
		const name = `${lines ? 'lines' : 'text'}${max}`;
		if (!defs[name]) {
			def(name, {
				description: `${lines ? 'Text of any number of lines' : 'One line of text'}, at most ${max} characters (UTF-16 code units), or { text, key, kind } with key its translation key and kind what it is (its place's without one)`,
				anyOf: [
					textString(max, lines),
					obj({ text: ref(name), key: ref('labelKey'), kind: ref('textKind') }, ['text', 'key']),
				],
			});
		}
		return ref(name);
	};
	// a text that may be parts of different kinds: a text, or 1 to 4 (a
	// warning for 1) { text, key, kind } said one after another, those
	// hidden left out; at most max characters in all
	const partsDef = (max: number, lines = false): S => {
		const name = `${lines ? 'linesParts' : 'textParts'}${max}`;
		if (!defs[name]) {
			def(name, {
				description: `A text (${lines ? 'lines' : 'one line'}, at most ${max} characters), or its parts of different kinds, said one after another (the hidden ones left out): 1 to ${PARTS_MAX} { text, key, kind }, at most ${max} characters in all with a space between (checker)`,
				anyOf: [
					textDef(max, lines),
					arr(obj({ text: textString(max, lines), key: ref('labelKey'), kind: ref('textKind') }, ['text', 'key']), PARTS_MAX, 1),
				],
			});
		}
		return ref(name);
	};
	// a value: what's written, as a field's default or a choice's value: one line, may be empty
	const value = def('value', { description: `A value as written: one line, at most ${PAGE.value} characters, may be empty`, type: 'string', maxLength: PAGE.value, pattern: pattern(`^[^${BAD}\\n]*$`) });
	const choice = def('choice', { description: '[value, label]: the label a text or { text, key }, as any label (every client takes both)', type: 'array', prefixItems: [value, textDef(PAGE.label)], items: false, minItems: 2 });
	const strMap = def('labels', {
		description: `A value as the page says it: value → label (a text or { text, key }, as any label; every client takes both), at most ${PAGE.map}`,
		type: 'object', maxProperties: PAGE.map, propertyNames: { maxLength: INLINE.mapKey, pattern: pattern(`^[^${BAD}]*$`), ...reserved }, additionalProperties: textDef(PAGE.label),
	});
	const format = def('format', { description: 'How a value is shown; bps: bits a second; bytes-rate: bytes a second (1.20 MiB/s); ago: seconds before the reply its row came in, as a time on the client\'s clock (the time of day if on the local day the reply came, else as time); time-ms: ms since the epoch, the time of day if on the local day its row\'s reply came, else as time; priority: a syslog priority as logread prints it (daemon.info), a table\'s least and state on it by severity name; message: any text, what isn\'t plain each a �, on one line', enum: [...FORMATS] });
	// a value drawn apart from its row (a chart's, a flow's, a protocol's status): not ago
	const rowlessFormat = def('rowlessFormat', { description: 'How a value is shown (not ago: no row\'s reply to draw it against)', enum: FORMATS.filter(f => f !== 'ago') });
	const where = def('where', {
		description: 'Rows whose field is one of these values, at most 4 fields',
		type: 'object', maxProperties: INLINE.whereFields, propertyNames: ref('field'),
		additionalProperties: { anyOf: [{ type: 'string' }, arr({ type: 'string', maxLength: PAGE.value }, INLINE.whereValues, 1)] },
	});
	// a second line, in a format
	const subOf = (f: S) => obj({ field: ref('field'), format: f, map: strMap, prefix: textDef(INLINE.prefix) }, ['field']);
	const subItem = def('subItem', subOf(format));
	const itemProps = { label: textDef(PAGE.label), field: ref('field'), format, map: strMap, prefix: textDef(INLINE.prefix), empty: textDef(PAGE.label), sub: subItem };
	// a protocol's status value: no ago
	const statusItem = def('statusItem', obj({ ...itemProps, format: rowlessFormat, sub: subOf(rowlessFormat) }, ['label', 'field']));
	// a page's or a card's values item or table column: its value may be looked up
	const lookupOf = (shown: string, description: string) => obj({
		source: { ...ref('id'), description: 'A source of rows (checker: not a job or a file, takes no form\'s value), loaded with the page' },
		key: { ...ref('field'), description: 'Its field matched against the value, exactly unless type says (the first row matching wins; empty keys and names, and the name *, are skipped)' },
		type: { enum: ['mac'], description: 'The key\'s type: mac matches without case, as LIST.column does' },
		value: { ...ref('field'), description: shown },
	}, ['source', 'key', 'value'], { description });
	const lookupProp = lookupOf('Its field shown, with the value as the second line; none found: the value as it is', 'The value named from another source\'s rows; only a value of format text without a map');
	// a flow's column: the name is the path step's label, in place of the value (a node per name)
	const flowLookup = lookupOf('Its field shown in place of the value (rows of one name one node, the top kept by name); none found: the value as it is',
		'The value named from another source\'s rows, as the built-in Connections names its flows\' hosts; not on the flow\'s rate field (checker)');
	const lookupFit = has('lookup', { properties: { format: { const: 'text' } }, not: { required: ['map'] } });
	const pageItem = def('pageItem', obj({ ...itemProps, lookup: lookupProp }, ['label', 'field'], lookupFit));
	// a rate across polls: a table column's or a flow's, the field it's in (the column's, the flow's value) not its counter (checker)
	const rateDef = def('rateAcross', obj({
		of: { ...ref('field'), description: 'The counter: its growth since the poll before, of the row with the same rateBy fields' },
		per: { ...ref('field'), description: 'The whole the counter is a part of (another counter of the row, not of): its growth over this one\'s, at most 1, not per second' },
		scale: { type: 'number', exclusiveMinimum: 0, maximum: RATE_SCALE_MAX, description: 'The rate times this (8: bytes as bits; 100: a part as percent)' },
		fromZero: { const: true, description: 'A row whose key the poll before (of the same call) hadn\'t: its counter from 0, all it carried since (a connection that began since); not with per' },
	}, ['of'], { description: 'A counter\'s growth per second (or over per\'s) since the poll before, worked out in the client; none for a row new since (unless fromZero), or whose counter went back', ...has('fromZero', notWith('per')) }));
	// a rate's format: an amount; bytes only a ratio's (per), a rate a second in bytes is bytes-rate
	const bytesPer = { if: { required: ['format', 'rate'], properties: { format: { const: 'bytes' } } }, then: { properties: { rate: { required: ['per'] } } } };
	const rateFit = { required: ['format'], properties: { format: { enum: [...RATE_FORMATS] } }, not: { required: ['map'] } };
	const rateBy = { ...arr(ref('field'), RATE_BY_MAX, 1), description: 'The fields a row is matched by across polls, for its rates: each once, none a field a rate goes in, of a polled source (checker)' };
	// a page's table column: also a rate, drawn as an amount without a map
	const columnItem = def('columnItem', obj({ ...itemProps, lookup: lookupProp, rate: rateDef }, ['label', 'field'], { allOf: [lookupFit, has('rate', rateFit), bytesPer] }));
	const depends = (() => {
		const values = arr({ type: 'string', maxLength: PAGE.value }, INLINE.dependValues, 1);
		const one = { anyOf: [{ type: 'string', maxLength: PAGE.value }, values] };
		const set = def('dependSet', {
			description: 'Shown when every option named has one of the values (or none of `not`)',
			type: 'object', minProperties: 1, propertyNames: ref('option'), additionalProperties: { anyOf: [one, obj({ not: one }, ['not'])] },
		});
		return def('depends', { anyOf: [set, arr(set, PAGE.depends, 1)] });
	})();
	const filePath = def('filePath', {
		description: `An absolute path, at most ${INLINE.path}: no spaces, control characters, * ? [ ], and no empty, . or .. component`,
		type: 'string', maxLength: INLINE.path, pattern: '^/[^\\s\\x00-\\x1f\\x7f*?[\\]]*$', not: { pattern: '//|/\\.\\.?(/|$)|/$' },
	});

	// --- guards
	def('guard', {
		description: 'What must be installed for a contribution naming it in `when` to show: one { kind: value }',
		type: 'object', additionalProperties: false,
		properties: {
			netifdProto: ref('proto'), ubus: ref('object'), uci: ref('config'), module: ref('module'),
			feature: { enum: [...FEATURES] },
			file: { allOf: [filePath, { pattern: re(GUARD_FILE) }], description: 'A path under /usr, /lib, /bin, /sbin or /etc/init.d, of letters, digits and _.+@%:,=~- only' },
		},
		...oneOfKeys('netifdProto', 'ubus', 'file', 'uci', 'module', 'feature'),
	});

	// --- parameters: at most PAGE.paramsDepth levels below the call's params object
	const placeholders = [
		def('inputRef', obj({ input: ref('id') }, ['input'], { description: 'An input\'s value' })),
		def('rowRef', obj({ row: { type: 'string', pattern: '^(\\.name|[A-Za-z0-9_]{1,64})$', ...reserved } }, ['row'], { description: 'A value of the row (.name: its section\'s name)' })),
		def('parentRef', obj({ parent: { type: 'string', pattern: '^(\\.name|[A-Za-z0-9_]{1,64})$', ...reserved } }, ['parent'], { description: 'A value of the row\'s parent' })),
		def('fieldRef', obj({ field: ref('field') }, ['field'], { description: 'A value of the button\'s panel field' })),
		def('hostRef', obj({ host: { const: true } }, ['host'], { description: 'The router\'s address as the client reaches it' })),
		def('uploadRef', obj({ upload: { const: true } }, ['upload'], { description: 'The id of the upload the page\'s upload block holds, once the router\'s check passed: an actions block\'s button, to ID-sewr only (checker)' })),
	];
	// an object with one of these keys is a placeholder, never a nested parameter
	// (at the top level of a call's params, a key `host` or `upload` is a parameter's name: nested only is the placeholder)
	const placeholderKeys = (nested: boolean) => ({ not: { anyOf: [{ required: ['input'] }, ...['row', 'parent', 'field', ...nested ? ['host', 'upload'] : []].map(k => ({ required: [k], maxProperties: 1 })),
		// at the top level, only `true` alone is the placeholder's shape (the checker refuses it as the whole of the params)
		...nested ? [] : ['host', 'upload'].map(k => ({ required: [k], maxProperties: 1, properties: { [k]: { const: true } } }))] } });
	const notPlaceholder = placeholderKeys(true);
	const paramKey = { pattern: '^[A-Za-z0-9_]{1,64}$', not: { enum: [...RESERVED, 'ubus_rpc_session'] } };
	const DEPTH = PAGE.paramsDepth;
	// a source's take no panel field and not the router's address; a button's no input
	const paramsOf = (kind: 'source' | 'action', but: string[]) => {
		const own = placeholders.filter(p => !but.includes(String(p.$ref).replace('#/$defs/', '')));
		for (let d = DEPTH; d >= 1; d--) {
			const next = d === DEPTH ? false : ref(`${kind}Param${d + 1}`);
			def(`${kind}Param${d}`, {
				anyOf: [
					{ type: 'string', maxLength: PAGE.paramString, pattern: pattern(`^[^${BAD}]*$`) },
					{ type: ['number', 'boolean'] },
					arr(next, PAGE.paramsArray),
					...own,
					{ type: 'object', propertyNames: paramKey, additionalProperties: next, ...notPlaceholder },
				],
			});
		}
		return def(`${kind}Params`, {
			description: `A ${kind === 'source' ? 'source\'s' : 'button\'s'} call's parameters: an object, never a placeholder as a whole; at most ${PAGE.paramsBytes} characters as JSON (checker)`,
			type: 'object', propertyNames: paramKey, additionalProperties: ref(`${kind}Param1`), ...placeholderKeys(false),
		});
	};
	const sourceParams = paramsOf('source', ['fieldRef', 'hostRef', 'uploadRef']);
	const actionParams = paramsOf('action', ['inputRef']);
	const paramTypes = def('paramTypes', {
		description: 'Params (by name, at the top) sent as other than a string: int, a 32-bit integer (a value that isn\'t one is never sent: the call isn\'t made, and why is said). Each names a param whose value is a row\'s, a parent\'s, a field\'s or an input\'s (checker); anything else is sent as a string',
		type: 'object', propertyNames: paramKey, additionalProperties: { enum: [...PARAM_TYPES] },
	});
	const ownObject = {
		allOf: [ref('object'), { not: { anyOf: [{ enum: ['session', 'uci', 'rpc-sys', 'sewr'] }, { pattern: '^sewr-' }] } }],
		description: 'Any object but session, uci, rpc-sys and sewr\'s own (sewr, sewr-*). (sewr\'s own definitions, shipped in the client and never in ext.d, may call some of sewr-monitor\'s: no package\'s may.)',
	};
	const wrapper = `/(${[...WRAPPERS].join('|')})$`;
	const execParams = (args: S): S => obj({ command: filePath, params: arr(args, PAGE.paramsArray) }, ['command']);
	const plainArg = { type: 'string', pattern: '^[^\\x00-\\x1f\\x7f]*$' };

	// --- shared entries
	def('input', {
		description: 'A select of choices (type select, the default), or a typed text (type text)',
		oneOf: [
			obj({
				label: textDef(PAGE.label), type: { const: 'select' }, choices: arr(choice, PAGE.choices, 1), default: { type: 'string', description: 'One of its choices\' values (checker); the first by default' },
				choicesFrom: def('inputChoicesFrom', obj({ source: ref('id'), value: ref('field'), label: ref('field'), suffix: { type: 'string', pattern: '^[A-Za-z0-9_.+-]{1,16}$' } }, ['source', 'value'])),
			}, ['label', 'choices']),
			obj({
				label: textDef(PAGE.label), type: { const: 'text' },
				validate: { enum: Object.keys(validators), description: 'What the text must pass before a call takes it' },
				maxLength: { ...int(1, PAGE.inputText), description: `Characters at most (${PAGE.inputText} by default)` },
				placeholder: textDef(PAGE.label),
				default: { type: 'string', minLength: 1, maxLength: PAGE.inputText, pattern: pattern(`^[^${BAD}\\n]*$`), description: 'One plain line, trimmed, that passes its validator and fits maxLength (checker)' },
			}, ['label', 'type', 'validate'], { description: 'Typed: one plain line, its calls asked once it passes its validator and has stayed unchanged 500 ms' }),
		],
	});
	const parse = def('parse', {
		...obj({
			as: { enum: ['json', 'tsv', 'job', 'file'] }, from: ref('field'),
			path: arr({ anyOf: [{ const: '*' }, ref('field')] }, PAGE.path), columns: arr(ref('field'), INLINE.tsvColumns), columnsAt: arr(ref('field'), PAGE.path, 1),
		}, ['as']),
		allOf: [
			when('as', { enum: ['job', 'file'] }, { maxProperties: 1 }),
			when('as', { const: 'json' }, notWith('columns')),
			when('as', { const: 'tsv' }, notWith('path', 'columnsAt')),
		],
	});
	def('source', {
		description: 'A call made on its own (on load and on polls): a method that reads, by name (checker)',
		...obj({
			object: ownObject, method: ref('method'), params: sourceParams, types: paramTypes, parse, optional: bool, poll: int(...INLINE.poll), then: arr(ref('id'), PAGE.then), readonlyExec: bool,
		}, ['object', 'method', 'parse']),
		allOf: [
			when('object', { const: 'file' }, {
				properties: { method: { enum: ['read', 'stat', 'list', 'exec'] } },
				if: { properties: { method: { const: 'exec' } } },
				then: {
					required: ['params', 'readonlyExec'],
					properties: { readonlyExec: { const: true }, params: execParams({ anyOf: [plainArg, ref('inputRef')] }) },
				},
				else: { required: ['params'], properties: { params: obj({ path: filePath }, ['path']) } },
			}),
			{
				if: { properties: { object: { const: 'file' }, method: { const: 'exec' } }, required: ['object', 'method'] },
				then: { properties: { params: { properties: { command: { not: { pattern: wrapper } } } } } },
			},
			has('readonlyExec', { properties: { object: { const: 'file' }, method: { const: 'exec' } } }),
			{ if: { properties: { parse: { properties: { as: { const: 'file' } } } } }, then: notWith('poll', 'then') },
		],
	});
	const panelField = def('panelField', {
		...obj({
			name: ref('field'), label: textDef(PAGE.label), type: { enum: ['text', 'list', 'textarea'] }, help: partsDef(INLINE.help), placeholder: textDef(PAGE.label),
			required: bool, validate: { enum: Object.keys(validators) }, file: bool, binary: bool,
			default: { anyOf: [value, arr(value, PAGE.listValues), ref('rowRef'), ref('hostRef')] },
		}, ['name', 'label', 'type']),
		allOf: [
			has('validate', { properties: { type: { enum: ['text', 'list'] } } }),
			when('file', { const: true }, { properties: { type: { const: 'textarea' } } }),
			when('binary', { const: true }, { required: ['file'], properties: { file: { const: true } } }),
			when('default', { type: 'array' }, { properties: { type: { const: 'list' } } }),
		],
	});
	def('action', {
		description: 'A button: a call, or a page of the definition to open',
		...obj({
			label: textDef(PAGE.label),
			call: {
				...obj({ object: ownObject, method: ref('method'), params: actionParams, types: paramTypes }, ['object', 'method']),
				allOf: [when('object', { const: 'file' }, { required: ['params'], properties: { method: { const: 'exec' }, params: execParams(plainArg) } })],
			},
			open: { anyOf: [{ const: '' }, ref('fileName')], description: 'A page of the definition: its sub, or "" for the one without' },
			confirm: {
				description: 'Asked first: a text (or its parts), or { text, key, kind, field } on a table row\'s button, its confirming button saying the row\'s field after its label',
				anyOf: [partsDef(INLINE.help), obj({ text: textString(INLINE.help), key: ref('labelKey'), kind: ref('textKind'), field: ref('field') }, ['text', 'key', 'field'])],
			},
			unavailable: textDef(INLINE.help), done: textDef(INLINE.help),
			needs: arr(ref('id'), PAGE.refresh), refresh: arr(ref('id'), PAGE.refresh),
			busyWhile: {
				anyOf: [ref('id'), {
					...obj({ source: ref('id'), since: ref('field'), maxSeconds: int(...INLINE.maxSeconds) }, ['source']),
					allOf: [has('since', { required: ['maxSeconds'] }), has('maxSeconds', { required: ['since'] })],
				}],
			},
			exit: { type: 'object', maxProperties: PAGE.map, propertyNames: { pattern: '^[1-9]\\d{0,2}$' }, additionalProperties: textDef(PAGE.label), description: 'What an exit status means' },
			reply: { enum: ['fill', 'show', 'file'] },
			fields: arr(panelField, PAGE.panelFields, 1),
			secret: bool,
		}, ['label']),
		...oneOfKeys('call', 'open'),
		allOf: [
			has('open', notWith('reply', 'fields', 'secret', 'exit')),
			when('secret', { const: true }, { required: ['reply'], properties: { reply: { const: 'show' } } }),
		],
	});

	// --- form fields, by where they are: what they may have differs
	type Place = 'page' | 'list' | 'proto' | 'child' | 'section' | 'device';
	const computed = def('computedField', obj({
		type: { const: 'computed' }, name: ref('option'), label: textDef(PAGE.label), help: partsDef(INLINE.help), source: ref('id'), value: ref('field'), depends,
	}, ['type', 'name', 'label', 'source', 'value'], { description: 'Read-only, worked out by a source that takes one field of the row ({ "row": OPTION })' }));
	const field = (place: Place): S => {
		const slot = place !== 'page' && place !== 'list';
		const types = slot ? FIELD_TYPES.filter(t => t !== 'textarea') : FIELD_TYPES;
		const differs = place === 'child' ? 'parent' : slot ? 'field' : undefined;
		const props: S = {
			option: ref('option'), label: textDef(PAGE.label), type: { enum: types }, help: partsDef(INLINE.help), required: bool,
			validate: { enum: Object.keys(validators) }, min: int(-INLINE.number, INLINE.number), max: int(-INLINE.number, INLINE.number),
			choices: arr(choice, slot ? PROTO_MAX.choices : PAGE.fieldChoices),
			...(place !== 'device' ? {
				choicesFrom: obj({ source: ref('id'), value: ref('field'), label: ref('field'), suffix: { type: 'string', pattern: '^[A-Za-z0-9_.+-]{1,16}$' }, typed: bool }, ['source', 'value']),
				generate: ref('id'),
			} : {}),
			default: value, placeholder: { anyOf: [value, obj({ text: textString(PAGE.label), key: ref('labelKey'), kind: ref('textKind') }, ['text', 'key'])], description: 'A value as written (an example of one), or words: { text, key, kind }, an example unless it says (a client that knows kinds)' }, depends, clearWhenHidden: bool, secret: bool, file: bool, binary: bool,
			...(place !== 'page' ? { unique: bool } : {}),
			...(differs ? { differsFrom: obj({ [differs]: ref('option') }, [differs]) } : {}),
			...(place === 'device' ? { within: { const: 'ports' } } : {}),
		};
		const typeIs = (...t: string[]) => ({ properties: { type: { enum: t } } });
		const regular = def(`${place}Field`, {
			...obj(props, ['option', 'label', 'type']),
			allOf: [
				has('generate', typeIs('text')),
				has('validate', typeIs('text', 'list')),
				has('min', typeIs('number')), has('max', typeIs('number')),
				has('choices', typeIs('select', 'list')), has('choicesFrom', typeIs('select', 'list')),
				{ if: { properties: { choicesFrom: { properties: { typed: { const: true } }, required: ['typed'] } }, required: ['choicesFrom'] }, then: typeIs('select') },
				has('within', typeIs('select')),
				when('type', { const: 'select' }, { anyOf: [{ required: ['choices'] }, { required: ['choicesFrom'] }, { required: ['within'] }] }),
				has('secret', typeIs('text')),
				has('file', typeIs('textarea')), has('binary', typeIs('textarea')),
				when('binary', { const: true }, { required: ['file'], properties: { file: { const: true } } }),
			],
		});
		if (place === 'device') return regular;
		return def(`${place}FieldOrComputed`, { if: { properties: { type: { const: 'computed' } }, required: ['type'] }, then: computed, else: regular });
	};
	const fields: Record<Place, S> = { page: field('page'), list: field('list'), proto: field('proto'), child: field('child'), section: field('section'), device: field('device') };

	// --- lists of rows (a form's type section, a protocol's child list)
	const summary = def('summary', arr({ anyOf: [ref('option'), obj({ option: ref('option'), label: textDef(PAGE.summaryLabel) }, ['option'])] }, PAGE.summary, 1));
	const add = def('add', obj({ label: textDef(PAGE.label), values: { type: 'object', propertyNames: ref('option'), additionalProperties: { anyOf: [value, arr(value, PAGE.listValues)] } } }, ['label']));
	const named = def('named', obj({ label: textDef(PAGE.label), help: partsDef(INLINE.help), placeholder: textDef(PAGE.label) }, ['label']));
	const listProps = (rowTitle: S): S => ({ rowTitle, summary, add, named, remove: bool, sortable: bool, empty: partsDef(INLINE.empty) });
	const rowValues = def('rowValues', arr(obj({ source: ref('id'), ...itemProps }, ['source', 'label', 'field']), PAGE.rowValues, 1));
	const rowActions = def('rowActions', arr(ref('id'), PAGE.rowActions, 1));
	const operandNumber = { type: 'number', minimum: -INLINE.number, maximum: INLINE.number };
	const operand = def('operand', {
		...obj({ option: ref('option'), value: operandNumber, empty: operandNumber, unit: { type: 'string' } }),
		...oneOfKeys('option', 'value'),
		allOf: [
			has('value', { ...notWith('empty'), properties: { unit: { pattern: '^[A-Za-z0-9_]{1,32}$', ...reserved } } }),
			has('option', { properties: { unit: ref('option') } }),
		],
	});
	const check = def('check', obj({
		at: ref('option'), left: operand, op: { enum: [...COMPARE_OPS] }, right: operand,
		units: { type: 'object', minProperties: 1, maxProperties: PAGE.units, propertyNames: { pattern: '^[A-Za-z0-9_]{1,32}$', ...reserved }, additionalProperties: { type: 'number', exclusiveMinimum: 0, maximum: INLINE.number } },
		when: depends, level: { enum: ['error', 'hint'] }, message: textDef(INLINE.message),
	}, ['at', 'left', 'op', 'right', 'message'], { not: { properties: { left: { required: ['value'] }, right: { required: ['value'] } } }, description: 'A check across a section\'s fields (it compares at least one option)' }));
	const sectionBase = { title: textDef(PAGE.title), help: partsDef(INLINE.help), readOnlyUnless: ref('id'), readOnlyNote: partsDef(INLINE.help), checks: arr(check, PAGE.checks) };
	const formSection = def('formSection', {
		if: { required: ['section'] },
		then: obj({ ...sectionBase, section: ref('section'), fields: arr(fields.page, PAGE.fields, 1) }, ['title', 'section', 'fields']),
		else: obj({
			...sectionBase, type: ref('type'), fields: arr(fields.list, PAGE.fields, 1),
			...listProps(obj({ option: ref('option'), fallback: textDef(PAGE.label) })), rowValues, rowActions,
		}, ['title', 'type', 'fields']),
	});
	const form = def('form', obj({ config: ref('config'), sections: arr(formSection, PAGE.sections, 1) }, ['config', 'sections']));

	// --- blocks
	const title = textDef(PAGE.title);
	const note = partsDef(INLINE.note, true);
	const empty = partsDef(INLINE.empty);
	const row = { enum: ['first', 'last'] };
	const measure = { description: 'What the values are: level, a value sampled (the default); total, an amount per bucket; event, separate runs', enum: [...MEASURES] };
	const shape = { description: 'How the lines relate: separate (the default), parts of one whole, a pair (in and out)', enum: [...SHAPES] };
	// a form its measure doesn't fit is left out (the checker warns)
	const formsOf = (fit: readonly string[]): S => ({ properties: { forms: { items: { enum: [...fit] } } } });
	const keep = { ...bool, description: `A window of polls kept in the client: each poll's rows added, stamped with x where they have a number there, else with when the answer came; over its span (at most ${KEEP_SPAN_MAX} s, 600 by default); only of a polled source (checker)` };
	const rate = { ...bool, description: 'The field is a counter: drawn as its growth per second between a row and the one before (of its line), none where it went back or across a gap' };
	const scale = { type: 'number', exclusiveMinimum: 0, maximum: RATE_SCALE_MAX, description: 'A rate times this (8: bytes as bits); only with rate' };
	const rateScale: S = has('scale', { required: ['rate'], properties: { rate: { const: true } } });
	const chartFit: S[] = [
		when('shape', { const: 'pair' }, { properties: { series: { minItems: 2, maxItems: 2 } } }),
		when('measure', { const: 'event' }, formsOf(measureForms('event'))),
		{ if: { properties: { measure: { const: 'level' } } }, then: formsOf(measureForms('level')) },
		{
			if: { properties: { measure: { const: 'total' }, shape: { const: 'parts' } }, required: ['measure', 'shape'] }, then: formsOf(measureForms('total', 'parts')),
			else: when('measure', { const: 'total' }, formsOf(measureForms('total'))),
		},
	];
	// a tile's state and a table row's: a field, and the values that make it each
	const stateKeys = { field: ref('field'), ...Object.fromEntries(['ok', 'warning', 'problem'].map(k => [k, arr(textDef(PAGE.value), PAGE.map)])) };
	const threshold = { type: 'number', minimum: -THRESHOLD_MAX, maximum: THRESHOLD_MAX };
	const atLeast = obj({ warning: threshold, problem: threshold }, [], { minProperties: 1, description: 'In place of the lists: a number at least problem a problem, at least warning a warning (problem not under warning, checker); anything else in none' });
	// some column of the table is a rate
	const someRate: S = { required: ['columns'], not: { properties: { columns: { items: { not: { required: ['rate'] } } } } } };
	const blockDefs: Record<string, S> = {
		text: obj({ type: {}, title, text: partsDef(PAGE.text, true) }, ['text']),
		input: obj({ type: {}, input: ref('id') }, ['input']),
		values: obj({ type: {}, title, source: ref('id'), row, where, items: arr(pageItem, PAGE.items, 1), empty }, ['source', 'items']),
		table: obj({
			type: {}, title, source: ref('id'), where, latestBy: ref('field'), newestFirst: bool, limit: int(1, INLINE.tableLimit), columns: arr(columnItem, PAGE.items, 1), empty, rowValues, rowActions, rateBy,
			state: obj({ ...stateKeys, atLeast }, ['field'], { description: 'A row\'s state, by its field, as a tile\'s (no map): a value in problem drawn in the problem tone, in warning (or, with ok, not in ok) the warning tone, the terminal\'s colour with a mark; on a priority column\'s field, its lists severity names (checker), matched by the row\'s severity; or atLeast, a threshold, in place of the lists (not on a priority, checker)', ...has('atLeast', notWith('ok', 'warning', 'problem')) }),
			filter: {
				description: 'A typed filter over the text the columns show; fields: only those fields\' text as drawn (each a column\'s field or a column\'s second line\'s, checker), else every column\'s',
				anyOf: [bool, obj({ placeholder: textDef(PAGE.label), fields: { ...arr(ref('field'), PAGE.items, 1), description: 'The fields whose drawn text the filter matches: each one a column draws as its value or second line, each once (checker); a package\'s slot columns are never matched' } })],
			},
			sort: {
				description: 'Sorted by a column the user chooses; field: the column it starts sorted by (one of the columns\' fields, checker), else as the source has the rows',
				anyOf: [bool, { ...obj({ field: ref('field'), descending: bool }), ...has('descending', { required: ['field'] }) }],
			},
			least: obj({
				field: ref('field'), label: textDef(PAGE.label),
				values: { ...arr(choice, PAGE.least, 2), description: 'The field\'s values, least first, each once (checker); a value not among them counts as the least; on a priority column\'s field, severity names least severe first (checker), compared by syslog\'s order' },
				default: { type: 'string', description: 'One of its values (checker); the first by default' },
			}, ['field', 'label', 'values'], { description: 'A select of the least value of a field shown (a least severity)' }),
			groupBy: obj({
				field: { ...ref('field'), description: 'One of the columns\' fields (checker): a row each of its values' },
				label: { ...textDef(PAGE.label), description: 'What the choice is called ("Per host")' },
				sum: { ...arr(ref('field'), PAGE.items, 1), description: 'Columns\' fields shown as their sum: each a column of a summed format (number, bytes, bps, bytes-rate, seconds; no map), not the field grouped by, each once (checker)' },
				count: { ...textDef(PAGE.label), description: 'A column after the table\'s own: the rows in each group' },
				grouped: { ...bool, description: 'Grouped at first' },
			}, ['field', 'label'], { description: 'Totals per group, a choice: the rows shown, a row per value of a field; the sum\'s columns their sum, any other the value they all have; sum, count or both', anyOf: [{ required: ['sum'] }, { required: ['count'] }] }),
		}, ['source', 'columns'], { if: someRate, then: { required: ['rateBy'] }, else: { not: { required: ['rateBy'] } } }),
		chart: obj({
			type: {}, title, source: ref('id'), x: ref('field'), where, series: arr(obj({ field: ref('field'), label: textDef(PAGE.label), rate, scale }, ['field', 'label'], rateScale), PAGE.series, 1),
			splitBy: ref('field'), splitLabels: strMap, format: rowlessFormat, span: { anyOf: [int(...INLINE.span), ref('inputRef')] }, keep, measure, shape,
			forms: { ...arr({ enum: [...FORMS] }, FORMS.length, 1), description: 'The forms it may be drawn as, of those its measure fits (the first the default); a theme or the terminal picks among them' }, note,
		}, ['source', 'x', 'series'], { allOf: chartFit }),
		actions: obj({ type: {}, title, actions: arr(ref('id'), PAGE.actions, 1), note }, ['actions']),
		form: obj({ type: {} }),
		tabs: obj({ type: {}, title, tabs: arr(obj({ label: { ...textDef(PAGE.label), description: 'The tab\'s name; its key, if it has one, is its id in the address (?tab=), else its place from 1 (a key of digits only, or one an earlier tab has, too)' }, blocks: arr(ref('tabBlock'), PAGE.blocks, 1) }, ['label', 'blocks']), PAGE.tabs, 1) }, ['tabs']),
		log: obj({ type: {}, title, source: ref('id'), empty }, ['source']),
		download: {
			...obj({
				type: {}, title, label: textDef(PAGE.label), source: ref('id'), action: ref('id'), note, secret: bool,
				name: { type: 'string', pattern: '^[A-Za-z0-9_]([A-Za-z0-9._ -]{0,62}[A-Za-z0-9._-])?$', description: 'The file\'s name' },
			}),
			...oneOfKeys('source', 'action'),
		},
		qr: obj({ type: {}, title, source: ref('id'), field: ref('field'), row, where, empty, note }, ['source', 'field']),
		file: obj({ type: {}, title, read: ref('id'), write: ref('id'), note }, ['read', 'write']),
		upload: obj({
			type: {}, title, note,
			accept: { ...arr({ type: 'string', pattern: '^\\.[A-Za-z0-9][A-Za-z0-9._+-]{0,15}$' }, UPLOAD_ACCEPT, 1), description: 'The endings of the file names offered (.db, .tar.gz): a hint to the picker, the plugin\'s check decides' },
		}, [], { description: `A file sent to the definition's own object (ID-sewr) in chunks and checked there, by its methods ${UPLOAD_METHODS.join(', ')} (sewr.upload's); at most one on a page, not on a card` }),
		flow: obj({
			type: {}, title, source: ref('id'), where, value: ref('field'), format: rowlessFormat, note,
			views: arr(obj({ label: textDef(PAGE.label), columns: arr(obj({ field: ref('field'), label: textDef(PAGE.label), lookup: flowLookup, empty: textDef(PAGE.label) }, ['field', 'label']), 3, 2) }, ['label', 'columns']), 3, 1),
			top: int(1, FLOW_TOP_MAX), rate: rateDef, rateBy,
		}, ['source', 'value', 'views'], { allOf: [has('rate', { required: ['format', 'rateBy'], properties: { format: { enum: [...RATE_FORMATS] } } }), has('rateBy', { required: ['rate'] }), bytesPer] }),
		bars: obj({
			type: {}, title, source: ref('id'), where,
			category: { ...ref('field'), description: 'Each row\'s category, a bar each (rows of one summed); not one of the series' },
			labels: { ...strMap, description: 'A category\'s name, by its value' },
			series: { ...arr(obj({ field: ref('field'), label: textDef(PAGE.label) }, ['field', 'label']), PAGE.series, 1), description: 'Each a part of a bar: a field of numbers of 0 or more, each once (checker)' },
			format: { enum: [...BAR_FORMATS], description: 'An amount (number by default); percent bars are of 100 while none is over' },
			shape: { enum: [...BAR_SHAPES], description: 'separate: a bar a series, one under another (the default); parts: stacked, of one whole' },
			order: { enum: [...BAR_ORDERS], description: 'value: the largest first (the default); source: as the rows first give each category' },
			top: { ...int(1, BARS_TOP_MAX), description: 'Categories kept, the largest (10 by default); the rest one bar, Other, last' },
			note,
		}, ['source', 'category', 'series']),
		tile: obj({
			type: {}, title: textDef(PAGE.title), source: ref('id'), row, where, value: subItem, measure,
			forms: { ...arr({ enum: [...FORMS] }, FORMS.length, 1), description: 'The forms its trend may be drawn as, of those its measure fits' },
			state: obj({ ...stateKeys, map: strMap }, ['field']),
			trend: obj({ source: ref('id'), x: ref('field'), field: ref('field'), where, span: { anyOf: [int(...INLINE.span), ref('inputRef')] }, keep, rate: { ...rate, description: `${rate.description}; the value shown is the rate at the last row, and the field is the value's (checker)` }, scale }, ['x'], rateScale),
		}, ['title', 'source', 'value'], { allOf: [...chartFit.slice(1), has('trend', { properties: { value: { properties: { format: { not: { const: 'ago' } } } } } })] }),
	};
	for (const [k, s] of Object.entries(blockDefs)) def(`${k}Block`, s);
	const blockOf = (name: string, types: readonly string[], tableDef = 'tableBlock') => def(name, {
		type: 'object', required: ['type'], properties: { type: { enum: [...types] } },
		allOf: types.map(t => when('type', { const: t }, ref(t === 'table' ? tableDef : `${t}Block`))),
	});
	const pageBlock = blockOf('block', BLOCKS);
	// a tab holds no tabs and no form
	blockOf('tabBlock', BLOCKS.filter(t => t !== 'tabs'));
	// a card: text, values, a table without values or buttons per row and without a filter, sort or totals per group (false: the same), a chart, a tile, bars
	// (filter and sort may be false: the same as left out)
	def('cardTableBlock', {
		...blockDefs.table,
		properties: {
			...Object.fromEntries(Object.entries(blockDefs.table.properties as S).filter(([k]) => !['rowValues', 'rowActions', 'filter', 'sort', 'least', 'groupBy', 'rateBy'].includes(k))),
			// (no rates on a card)
			columns: arr(pageItem, PAGE.items, 1),
			filter: { const: false },
			sort: { const: false },
		},
	});
	const cardBlock = blockOf('cardBlock', ['text', 'values', 'table', 'chart', 'tile', 'bars'], 'cardTableBlock');

	// --- slots
	const whenList = arr(ref('id'), DEF.guards);
	const guarded = arr(ref('id'), DEF.guards, 1);
	const slotDefs: Record<string, S> = {};
	const slotKeys = (slot: string) => ({ slot: { const: slot } });
	slotDefs.menu = obj({
		...slotKeys('menu'), when: whenList, sub: ref('fileName'), title: textDef(PAGE.title), intro: partsDef(PAGE.text, true), group: { enum: [...PAGE_GROUPS] }, order: int(0, INLINE.order),
		blocks: arr(pageBlock, PAGE.blocks, 1), form,
	}, ['slot', 'title', 'blocks'], { description: 'A page, at #/p/ID or #/p/ID/SUB' });
	const child = def('childList', obj({
		title: textDef(PROTO_MAX.title), help: partsDef(INLINE.help), fields: arr(fields.child, PROTO_MAX.fields, 1),
		...listProps({
			...obj({
				option: ref('option'), fallback: textDef(PAGE.label),
				options: arr({ anyOf: [ref('option'), obj({ option: ref('option'), max: int(1, INLINE.titleMax), label: textDef(PAGE.summaryLabel) }, ['option'])] }, PAGE.rowTitles, 1),
			}),
			not: { required: ['option', 'options'] },
		}),
	}, ['title', 'fields']));
	const statusBlock = def('statusBlock', {
		type: 'object', required: ['type'], properties: { type: { enum: ['values', 'table'] } },
		allOf: [
			when('type', { const: 'values' }, obj({ type: {}, title, items: arr(statusItem, PROTO_MAX.items, 1) }, ['items'])),
			when('type', { const: 'table' }, obj({ type: {}, title, rows: ref('field'), columns: arr(statusItem, PROTO_MAX.items, 1), empty }, ['rows', 'columns'])),
		],
	});
	slotDefs['interfaces.proto'] = {
		...obj({
			...slotKeys('interfaces.proto'), when: whenList, proto: ref('proto'), label: textDef(PROTO_MAX.label), device: { enum: ['needs', 'own'] }, peer: bool, prefixes: bool,
			fields: arr(fields.proto, PROTO_MAX.fields), summary, children: arr(child, INLINE.children),
			status: obj({ source: ref('id'), rows: ref('field'), match: ref('field'), blocks: arr(statusBlock, PROTO_MAX.statusBlocks, 1) }, ['source', 'rows', 'match', 'blocks']),
			rowActions: arr(obj({ action: ref('id'), on: { enum: ['children', 'rows', 'all'] } }, ['action', 'on']), PROTO_MAX.rowActions),
		}, ['slot', 'proto', 'label'], { description: 'A protocol on Interfaces' }),
		allOf: [has('children', { properties: { proto: { pattern: re(CHILD_PROTO), not: { const: 'switch' } } } })],
	};
	slotDefs['section.fields'] = {
		...obj({
			...slotKeys('section.fields'), when: guarded, screen: { enum: Object.keys(CATALOGUE) }, after: ref('option'),
			choices: { type: 'object', propertyNames: ref('option') },
			fields: arr(fields.section, SECTION_MAX.fields),
		}, ['slot', 'when', 'screen'], { description: 'Fields and choices on a section a built-in screen edits (a catalogue entry)' }),
		allOf: Object.entries(CATALOGUE).map(([screen, e]) => when('screen', { const: screen }, {
			properties: {
				after: { enum: e.fields },
				choices: {
					propertyNames: { enum: e.takesChoices },
					additionalProperties: arr({ type: 'array', prefixItems: [value, textDef(PAGE.label), textDef(SECTION_MAX.short)], items: false, minItems: 2, description: '[value, label, short form]' }, SECTION_MAX.choices),
				},
				fields: { items: { properties: { option: { not: { enum: e.raw } } } } },
			},
		})),
	};
	slotDefs['status.card'] = obj({
		...slotKeys('status.card'), when: whenList, id: ref('fileName'), title: textDef(CARD_MAX.title), order: int(0, INLINE.order), blocks: arr(cardBlock, CARD_MAX.blocks, 1),
	}, ['slot', 'id', 'title', 'blocks'], { description: 'A card on the Overview' });
	for (const [list, l] of Object.entries(LISTS)) {
		slotDefs[`${list}.column`] = obj({
			...slotKeys(`${list}.column`), when: whenList, id: ref('fileName'), source: ref('id'), match: { enum: Object.keys(l.keys) }, by: ref('field'), ...itemProps,
		}, ['slot', 'id', 'source', 'match', 'label', 'field'], { description: `A column on ${list}` });
		if (l.actions) slotDefs[`${list}.action`] = obj({ ...slotKeys(`${list}.action`), when: whenList, action: ref('id') }, ['slot', 'action'], { description: `A button on each row of ${list}` });
	}
	slotDefs[PAGE_SLOT] = obj({
		...slotKeys(PAGE_SLOT), when: whenList, page: { allOf: [{ type: 'string', pattern: re(PATH) }, { enum: PAGES.map(p => p.path) }] }, action: ref('id'),
	}, ['slot', 'page', 'action'], { description: 'A button above a built-in page' });
	slotDefs['devices.type'] = obj({
		...slotKeys('devices.type'), when: guarded, type: ref('proto'), label: textDef(DEVICE_LABEL), on: { enum: ['none', 'base', 'ports'] }, peer: ref('option'),
		fields: arr(fields.device, PROTO_MAX.fields), summary,
	}, ['slot', 'when', 'type', 'label'], { description: 'A kind of network device on Interfaces' });
	const slots = Object.keys(SLOTS);
	for (const s of slots) if (!slotDefs[s]) throw new Error(`ext-schema: no schema for the slot ${s}`);
	for (const s of slots) def(`slot:${s}`, slotDefs[s]);
	const contribution = def('contribution', {
		type: 'object', required: ['slot'], properties: { slot: { enum: slots } },
		allOf: slots.map(s => when('slot', { const: s }, ref(`slot:${s}`))),
	});

	const map = (entry: string, max: number) => ({ type: 'object', maxProperties: max, propertyNames: ref('id'), additionalProperties: ref(entry) });
	return {
		$schema: 'https://json-schema.org/draft/2020-12/schema',
		$id: 'https://sewr.invalid/api/ext/format-2.json',
		title: 'A sewr definition, format 2',
		description: 'One /usr/share/sewr/ext.d/NAME.json (docs/extensions.md), at most 64 KiB. Generated by ui/tools/ext-schema.ts from the checker (core\'s ext.ts). Closed: valid means today\'s clients show all of it; the checker leaves out only a contribution with something it doesn\'t know, and refuses for the rules in x-checker-only. Where the two differ, the checker wins (api/ext/README.md).',
		'x-checker-only': CHECKER_ONLY,
		type: 'object',
		required: ['sewr', 'id', 'contribute'],
		additionalProperties: false,
		properties: {
			sewr: { const: 2 },
			id: { allOf: [ref('fileName'), { not: { pattern: '^sewr' } }], description: 'The file\'s name without .json (checker); never beginning sewr, as sewr\'s own definitions, shipped in the client, do' },
			guards: map('guard', DEF.guards),
			inputs: map('input', DEF.inputs),
			sources: map('source', DEF.sources),
			actions: map('action', DEF.actions),
			contribute: arr(contribution, DEF.contributions, 1),
		},
		$defs: defs,
	};
}

// What the checker refuses that the schema doesn't say (rules across
// entries, or about values a pattern can't reach). api/ext/README.md has
// the same list in prose.
export const CHECKER_ONLY = [
	'the file: at most 64 KiB, named ID.json, its id the file\'s name',
	'names: every guard, input, source and action named (when, then, refresh, needs, busyWhile, choicesFrom, readOnlyUnless, a block\'s source or action, a generate, a computed field\'s source, a row\'s values and buttons, an { input }) is one the definition has',
	'sources: a method that reads by name (get…, list…, status…; iwinfo\'s and dhcp\'s lists): one that names an effect is refused, another the client doesn\'t know as a read is left out; a readonlyExec command\'s arguments: a read subcommand or an output option, then plain words',
	'sources: then never goes round; job and file are read only from the definition\'s own object, ID-sewr; a source with a form\'s value has no poll or then, is used only by a computed field or a row\'s value, and is named in no then, refresh or needs',
	`calls: at most one { input }; a form\'s values and { host } only to ID-sewr; { field } only a panel field of the button; { row } and { parent } only what the row has; params at most ${PAGE.paramsBytes} characters as JSON; types names a param (at the top) whose value is a row\'s, a parent\'s, a field\'s or an input\'s; an input a source sends as int has whole numbers (int32) as its choices and default`,
	'inputs: default is one of the choices; a choicesFrom source has rows, reads no job and takes no input; a call with such an input goes only to ID-sewr; a text input\'s default passes its validator, and a call with it goes only to ID-sewr (never file exec), reads no job or file, and isn\'t a chart\'s span or a card\'s',
	'forms: an option once per section or list, a section or a type once per form; depends, unique, differsFrom, rowTitle, summary, add.values and a check name fields that are there, and a check\'s unit one of its units; add.values fit their fields; a title or summary is never a secret or a textarea; a generate is a fill button with no panel',
	`pages: a form block only with a form, at most once; a source that takes a text input with no default needs an input block for it on the page; at most ${PAGE.blocks} blocks with those in tabs; a page\'s button opened by open is one of the definition\'s pages; a row\'s button is only that; a fill button needs a named section; a confirm naming a field is a fault on a button of an actions block, a download or a file block (no row to name), and left out on a form\'s generate, a list\'s, a protocol\'s or a built-in list\'s row`,
	'blocks: a block\'s source reads rows (not a job or a file) unless the block reads one (log: a job; download, file: a file); a download\'s action replies with a file; a file block writes through ID-sewr; a chart\'s span input has whole seconds as choices; a table\'s sort field is one of its columns\' fields, its filter\'s fields each one a column (or its second line) draws and each once, its least values each once and its default one of them; on a field a column (or its second line) draws as a priority, its least values severity names least severe first and its state\'s lists severity names (debug, info, notice, warn, err, crit, alert, emerg); its groupBy field and sum fields its columns\', its sum\'s columns (and any second line of the field) of a summed format and not the field grouped by, each once, and a sum or a count, and a table\'s state field not one of its sum\'s; a bars block\'s series fields each once, none of them its category; a chart or a tile\'s trend that keeps a window reads a source with a poll, over a span (or an input\'s largest choice) of at most 3600 s; a tile\'s rate is of its value\'s field, and a tile with one has no value.map; a value looked up is from a source of rows (not a job or a file) that takes no form\'s value',
	'rates: a table column\'s or a flow\'s rate goes in a field that isn\'t its of or per, and per isn\'t of; its block\'s source has a poll; its rateBy fields each once, none a field a rate goes in; a table\'s field is one rate (two columns of it the same), not the of or per of another, and not matched as one value (where, latestBy, least, groupBy.field, a state\'s lists: a state on it has atLeast); a flow\'s where doesn\'t name its value, nor is a column of it looked up; a state\'s atLeast problem not under its warning, and atLeast not on a field drawn as a priority',
	'uploads: at most one upload block on a page; { upload } only in the call of a button in an actions block of a page with an upload block, to ID-sewr',
	'contributions: no two of one key in a definition; section.fields\' choices and options not the screen\'s own; a protocol\'s rowActions on all fill the row and on children need a child list; a devices.type with an ifname field is on base; peer is one of its text fields',
];

const json = () => apiJson(extSchema()) + '\n';

// run as a script (by any path: a feed is often a link), not imported
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(import.meta.filename)) {
	if (process.argv.includes('--check')) {
		let now = '';
		try {
			now = readFileSync(SCHEMA_FILE, 'utf8');
		} catch { /* missing: not current */ }
		if (now !== json()) {
			console.error('api/ext/format-2.json is not current: run node ui/tools/ext-schema.ts');
			process.exit(1);
		}
	} else writeFileSync(SCHEMA_FILE, json());
}

export const schemaText = json;
