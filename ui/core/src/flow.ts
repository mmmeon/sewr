import { t } from './i18n.ts';
// Flows (a sankey): rows each a path through up to three columns (host →
// service → destination) and a value, laid out once for both clients: the
// web draws it in SVG, the terminal as a nested list with bars. Each
// column keeps its `top` labels by value, the rest as Other; colours go
// by the first column (its nodes in order, slots 1–8, Other the last), so
// a host keeps its colour through every column. The flows themselves,
// most first, are its text alternative.

export const FLOW_OTHER = () => t('sewr.core.flow.other', 'Other');
export const FLOW_TOP = 5;     // each column's labels kept, by default
export const FLOW_TOP_MAX = 7; // and at most (with Other, the 8 series colours)
export const FLOW_GAP = 0.03;  // between two nodes of a column, of the height

export interface FlowRow {
	path: string[];
	value: number;
}

export interface FlowNode {
	column: number;
	label: string;
	value: number;
	y0: number; // its span on 0…1, top down
	y1: number;
	slot: number; // a first column node's colour; others: the first column's node with most through it
}

// a band from a node to one in the next column, for those of one node of
// the first column (its colour): where it leaves and where it arrives
export interface FlowLink {
	column: number; // the column it leaves
	from: string;
	to: string;
	value: number;
	slot: number;
	sy0: number; sy1: number;
	ty0: number; ty1: number;
}

// the tree the terminal lists: a first column's node, the next's under it…
export interface FlowBranch {
	label: string;
	value: number;
	slot: number;
	children: FlowBranch[];
}

export interface FlowLayout {
	columns: number;
	total: number;
	nodes: FlowNode[];
	links: FlowLink[];
	tree: FlowBranch[];
	flows: FlowRow[]; // folded, most first
}

// each column's labels past the top folded into Other; rows of no value left out
export function foldFlows(all: FlowRow[], top = FLOW_TOP): FlowRow[] {
	const rows = all.filter(r => r.value > 0);
	const columns = Math.max(0, ...rows.map(r => r.path.length));
	const keep = Array.from({ length: columns }, (_, c) => {
		const by = new Map<string, number>();
		for (const r of rows) by.set(r.path[c], (by.get(r.path[c]) ?? 0) + r.value);
		return new Set([...by].filter(([l]) => l !== FLOW_OTHER()).sort((a, b) => b[1] - a[1]).slice(0, top).map(([l]) => l));
	});
	const out = new Map<string, FlowRow>();
	for (const r of rows) {
		const path = r.path.map((l, c) => (keep[c].has(l) ? l : FLOW_OTHER()));
		const k = JSON.stringify(path);
		const was = out.get(k);
		if (was) was.value += r.value;
		else out.set(k, { path, value: r.value });
	}
	return [...out.values()].sort((a, b) => b.value - a.value);
}

const byValue = (m: Map<string, number>) => [...m].sort((a, b) => (a[0] === FLOW_OTHER() ? 1 : b[0] === FLOW_OTHER() ? -1 : b[1] - a[1]));

export function flowLayout(rows: FlowRow[], top = FLOW_TOP): FlowLayout {
	const flows = foldFlows(rows, Math.min(FLOW_TOP_MAX, Math.max(1, top)));
	const columns = Math.max(0, ...flows.map(r => r.path.length));
	const total = flows.reduce((n, r) => n + r.value, 0);
	// each column's nodes, most first (Other last)
	const order = Array.from({ length: columns }, (_, c) => {
		const by = new Map<string, number>();
		for (const r of flows) by.set(r.path[c], (by.get(r.path[c]) ?? 0) + r.value);
		return byValue(by);
	});
	const slotOf = new Map(order[0]?.map(([l], i) => [l, i + 1]) ?? []);
	const most = Math.max(1, ...order.map(o => o.length));
	const scale = total > 0 ? (1 - FLOW_GAP * (most - 1)) / total : 0;
	const nodes: FlowNode[] = [];
	const at = new Map<string, FlowNode>(); // column:label → node
	order.forEach((o, c) => {
		let y = 0;
		for (const [label, value] of o) {
			// a later column's node: the colour of what flows through it most
			const through = new Map<string, number>();
			for (const r of flows) if (r.path[c] === label) through.set(r.path[0], (through.get(r.path[0]) ?? 0) + r.value);
			const first = byValue(through)[0]?.[0];
			const n: FlowNode = { column: c, label, value, y0: y, y1: y + value * scale, slot: slotOf.get(c ? first : label) ?? 8 };
			nodes.push(n);
			at.set(`${c}:${label}`, n);
			y = n.y1 + FLOW_GAP;
		}
	});
	// bands between each column and the next, one for each node of the
	// first column through them: leaving a node by where they go, arriving
	// by where they come from, each in the first column's order
	const links: FlowLink[] = [];
	for (let c = 0; c + 1 < columns; c++) {
		const by = new Map<string, FlowLink>();
		for (const r of flows) {
			const k = JSON.stringify([r.path[0], r.path[c], r.path[c + 1]]);
			const l = by.get(k);
			if (l) l.value += r.value;
			else by.set(k, { column: c, from: r.path[c], to: r.path[c + 1], value: r.value, slot: slotOf.get(r.path[0]) ?? 8, sy0: 0, sy1: 0, ty0: 0, ty1: 0 });
		}
		const list = [...by.values()];
		const rank = (col: number, l: string) => order[col].findIndex(([x]) => x === l);
		const out = new Map<string, number>(), into = new Map<string, number>();
		for (const l of [...list].sort((a, b) => rank(c + 1, a.to) - rank(c + 1, b.to) || a.slot - b.slot)) {
			const y = out.get(l.from) ?? at.get(`${c}:${l.from}`)!.y0;
			[l.sy0, l.sy1] = [y, y + l.value * scale];
			out.set(l.from, l.sy1);
		}
		for (const l of [...list].sort((a, b) => rank(c, a.from) - rank(c, b.from) || a.slot - b.slot)) {
			const y = into.get(l.to) ?? at.get(`${c + 1}:${l.to}`)!.y0;
			[l.ty0, l.ty1] = [y, y + l.value * scale];
			into.set(l.to, l.ty1);
		}
		links.push(...list);
	}
	return { columns, total, nodes, links, tree: branches(flows, 0, slotOf), flows };
}

// the flows as a tree: each column's labels under the one before, most first
function branches(flows: FlowRow[], c: number, slotOf: Map<string, number>, slot?: number): FlowBranch[] {
	const by = new Map<string, FlowRow[]>();
	for (const r of flows) if (c < r.path.length) by.set(r.path[c], [...by.get(r.path[c]) ?? [], r]);
	const totals = new Map([...by].map(([l, rs]) => [l, rs.reduce((n, r) => n + r.value, 0)]));
	return byValue(totals).map(([label, value]) => {
		const s = slot ?? slotOf.get(label) ?? 8;
		return { label, value, slot: s, children: branches(by.get(label)!, c + 1, slotOf, s) };
	});
}
