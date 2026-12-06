// Flows (core's flowLayout) as a sankey in SVG: a column of nodes per
// level, bands between them in the colour of the first column's node
// they come from (--series-N), each node's label and value beside it
// (in HTML, so the drawing can stretch and the text doesn't), and the
// flows as a table, most first: its text alternative. Several views: a
// select of them above.

import { type Block, type FlowLayout, pluginFlow, type Row, t } from '@sewr/core';
import { useState } from 'preact/hooks';

const W = 600, NODE = 8;
const ROW = 22; // px a node of the fullest column gets at least

export function FlowChart({ label, layout: l, headers, format, views, view, onView }: {
	label: string; layout: FlowLayout; headers: string[]; format: (v: number) => string;
	views?: string[]; view?: number; onView?: (v: number) => void;
}) {
	const most = Math.max(1, ...headers.map((_, c) => l.nodes.filter(n => n.column === c).length));
	const H = Math.min(360, Math.max(140, most * ROW));
	const x = (c: number) => (l.columns > 1 ? (c * (W - NODE)) / (l.columns - 1) : 0);
	const band = (k: { column: number; sy0: number; sy1: number; ty0: number; ty1: number }) => {
		const x0 = x(k.column) + NODE, x1 = x(k.column + 1), m = (x0 + x1) / 2;
		return `M${x0} ${k.sy0 * H}C${m} ${k.sy0 * H} ${m} ${k.ty0 * H} ${x1} ${k.ty0 * H}V${k.ty1 * H}C${m} ${k.ty1 * H} ${m} ${k.sy1 * H} ${x0} ${k.sy1 * H}Z`;
	};
	return (
		<figure class="flow-chart">
			{views && views.length > 1 && <div class="controls">
				<select aria-label={t('sewr.core.common.view', 'View')} value={view} onChange={e => onView?.(Number((e.target as HTMLSelectElement).value))}>
					{views.map((v, i) => <option key={v} value={i}>{v}</option>)}
				</select>
			</div>}
			<div class="flow-heads muted small" aria-hidden="true">{headers.map(h => <span key={h}>{h}</span>)}</div>
			<div class="flow-plot" style={{ height: `${H}px` }}>
				<svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={`${label}: ${l.flows.slice(0, 3).map(f => `${f.path.join(' → ')} ${format(f.value)}`).join(', ')}`}>
					{l.links.map((k, i) => <path key={i} class="flow-band" d={band(k)} style={{ fill: `var(--series-${k.slot})` }} />)}
					{l.nodes.map(n => <rect key={`${n.column}:${n.label}`} class="flow-node" x={x(n.column)} y={n.y0 * H} width={NODE} height={Math.max(1, (n.y1 - n.y0) * H)}
						style={{ fill: `var(--series-${n.slot})` }} />)}
				</svg>
				{l.nodes.filter(n => (n.y1 - n.y0) * H >= 12).map(n => {
					const last = n.column === l.columns - 1 && l.columns > 1;
					const side = last ? { right: `calc(${(NODE / W) * 100}% + var(--space))` } : { left: `calc(${((x(n.column) + NODE) / W) * 100}% + var(--space))` };
					// (as wide as the gap it's in, less a little either side; the
					// last gap's labels share it with the last column's, half each)
					const shared = l.columns > 1 && n.column >= l.columns - 2;
					const room = (l.columns > 1 ? (W - NODE) / (l.columns - 1) - NODE : W - NODE) / W * 100 / (shared ? 2 : 1);
					return <span key={`${n.column}:${n.label}`} class="flow-label small" data-end={last ? '' : undefined}
						style={{ top: `${((n.y0 + n.y1) / 2) * 100}%`, maxInlineSize: `calc(${room}% - 2 * var(--space))`, ...side }}>
						{n.label} <span class="muted">{format(n.value)}</span>
					</span>;
				})}
			</div>
			<FlowData label={label} layout={l} headers={headers} format={format} />
		</figure>
	);
}

// the flows as a table, most first; made only while open
function FlowData({ label, layout, headers, format }: { label: string; layout: FlowLayout; headers: string[]; format: (v: number) => string }) {
	const [open, setOpen] = useState(false);
	return (
		<details class="chart-data" onToggle={e => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
			<summary>{t('sewr.web.chart.values_table', 'Values')}</summary>
			{open && <table>
				<caption class="sr-only">{label}</caption>
				<thead><tr>{headers.map(h => <th key={h} scope="col">{h}</th>)}<th scope="col">{t('sewr.web.flow.value', 'Value')}</th></tr></thead>
				<tbody>
					{layout.flows.map(f => <tr key={f.path.join('\n')}>{f.path.map((p, i) => <td key={i}>{p}</td>)}<td>{format(f.value)}</td></tr>)}
				</tbody>
			</table>}
		</details>
	);
}

// a package's flow block: its view chosen here (the first at first); rows
// with their rates, if it has one, and its columns' names looked up
// (core's PluginPageData.looked)
export function FlowBlock({ block: b, rows }: { block: Extract<Block, { type: 'flow' }>; rows: Row[] }) {
	const [view, setView] = useState(0);
	const f = pluginFlow(b, rows, view);
	return <>
		{f.flows.length ? <FlowChart label={b.title ?? t('sewr.web.flow.flows', 'Flows')} layout={f} headers={f.headers} format={f.format} views={b.views.map(v => v.label)} view={view} onView={setView} />
			: <p class="muted" data-state="empty">{f.empty}</p>}
		{b.note && <p class="muted small pre-line">{b.note}</p>}
	</>;
}
