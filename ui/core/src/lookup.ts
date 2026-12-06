// Values looked up from another source (an item's lookup, plugin-page.ts):
// a page's or a card's values and table columns, and a page's flow's
// columns, name a value by another source's rows, as Connections names
// addresses from the DHCP leases. The value found goes into the row, in a
// field of its own (lookedField), so a table's filter, sort and groups
// take it as cellText shows it, and a flow's path as its label.

import { sameReply, shownLine } from './format-value.ts';
import { keyValue } from './list-slot.ts';
import type { Looking, Row } from './plugin-page.ts';
import { sameSince } from './rates.ts';

// where a row holds the value its item looks up: never a source's field
// (# isn't in a field's name), one per item's field and lookup
export const lookedField = (i: Looking) =>
	`#${i.field}>${i.lookup?.source}.${i.lookup?.key}.${i.lookup?.value}.${i.lookup?.type ?? ''}`;

// The first row of each key in rows, by what `key` makes of a row (a key,
// or none: skipped); id says which `key` it is, for rows kept as loaded (a
// source's rows are a new array when they change).
const indexes = new WeakMap<Row[], Map<string, Map<string, Row>>>();
export function firstRowBy(rows: Row[], id: string, key: (r: Row) => string | undefined): Map<string, Row> {
	let byId = indexes.get(rows);
	if (!byId) indexes.set(rows, byId = new Map());
	let m = byId.get(id);
	if (m) return m;
	m = new Map();
	for (const r of rows) {
		const k = key(r);
		if (k !== undefined && !m.has(k)) m.set(k, r);
	}
	byId.set(id, m);
	return m;
}

// A source's rows as a lookup: key field → value field, the first row of
// each key (a MAC's case folded, if type says); rows with either empty (or
// of spaces only), or not one plain line, or a name of *, which dnsmasq has
// for none (as leases.ts), skipped.
const lookupMaps = new WeakMap<Row[], Map<string, Map<string, string>>>();
export function lookupMap(rows: Row[], key: string, value: string, type?: 'mac'): Map<string, string> {
	let byFields = lookupMaps.get(rows);
	if (!byFields) lookupMaps.set(rows, byFields = new Map());
	const k = `${key}\n${value}\n${type ?? ''}`;
	let m = byFields.get(k);
	if (m) return m;
	const first = firstRowBy(rows, k, r => {
		const kv = r[key], v = r[value];
		return !kv?.trim() || !v?.trim() || v === '*' || !shownLine(kv) || !shownLine(v) ? undefined : keyValue(type ?? 'value', kv);
	});
	m = new Map([...first].map(([kv, r]) => [kv, r[value]!]));
	byFields.set(k, m);
	return m;
}

// Rows with the values their items look up, each in its lookedField (a
// row whose value isn't found has none); rowsOf: a source's rows as
// loaded, none while it isn't (loading, failed, not the session's). Rows
// without a name found are as they came, and so are the rows when none
// has one; the same rows and sources' rows give the same rows back (kept
// for every block of one source). Rows rated against a poll before
// (rates.ts' ratedSince) are still said to be.
const lookedCache = new WeakMap<Row[], WeakMap<Looking[], { from: (Row[] | undefined)[]; out: Row[] }>>();
export function lookedUp(rows: Row[], items: Looking[], rowsOf: (source: string) => Row[] | undefined): Row[] {
	const looking = items.filter(i => i.lookup);
	if (!looking.length) return rows;
	const from = looking.map(i => rowsOf(i.lookup!.source));
	let byItems = lookedCache.get(rows);
	if (!byItems) lookedCache.set(rows, byItems = new WeakMap());
	const c = byItems.get(items);
	if (c && c.from.every((f, n) => f === from[n])) return c.out;
	const maps = looking.map((i, n) => (from[n] ? lookupMap(from[n], i.lookup!.key, i.lookup!.value, i.lookup!.type) : undefined));
	let any = false;
	const out = rows.map(r => {
		let row: Row | undefined;
		looking.forEach((i, n) => {
			const v = r[i.field], found = v ? maps[n]?.get(keyValue(i.lookup!.type ?? 'value', v)) : undefined;
			if (found === undefined) return;
			row ??= sameReply(Object.assign(Object.create(null) as Row, r), r);
			row[lookedField(i)] = found;
		});
		any ||= !!row;
		return row ?? r;
	});
	const shown = any ? sameSince(out, rows) : rows;
	byItems.set(items, { from, out: shown });
	return shown;
}
