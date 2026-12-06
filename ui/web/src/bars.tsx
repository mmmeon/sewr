// Bars by category (core's barsLayout), as the channel scan's busy
// channels are drawn: a row per category with its label, its bars (a
// series each in --series-N, one under another, or stacked in one line
// with data-kind="parts") and its values as text beside them (separate: a
// series' beside its own bar); each row a list item whose hidden text says
// it all for screen readers. A legend over it when there are several
// series; the categories left out said last. Plain HTML: the bars are lengths.

import { type Block, type BarsLayout, moreText, NOTHING_TO_SHOW, pluginBars, type Row } from '@sewr/core';
import { LegendItem } from './chart.tsx';

export function BarChart({ label, layout: l }: { label: string; layout: BarsLayout }) {
	const separate = l.series.length > 1 && !l.stacked;
	return (
		<figure class="bar-chart" data-kind={l.stacked ? 'parts' : undefined}>
			{l.series.length > 1 && <figcaption class="chart-legend" aria-hidden="true">
				{l.series.map(s => <LegendItem key={s.slot} slot={s.slot} label={s.label} />)}
			</figcaption>}
			<div role="list" aria-label={label}>
				{l.bars.map((b, k) => (
					<div role="listitem" key={k}>
						<span aria-hidden="true">{b.label}</span>
						<span aria-hidden="true">
							{b.values.map((v, i) => <span key={i} class="bar" data-state={v ? undefined : 'empty'}
								style={{ '--value': `${Math.min(1, (v ?? 0) / l.most) * 100}%`, background: `var(--series-${i + 1})` }} />)}
						</span>
						<span class="muted" aria-hidden="true">{separate
							? l.series.map((x, i) => <span key={i}>{b.texts[i] === undefined ? '' : `${x.label} ${b.texts[i]}`}</span>)
							: b.text}</span>
						<span class="sr-only">{b.said}</span>
					</div>
				))}
			</div>
			{l.more > 0 && <p class="muted small">{moreText(l.more)}</p>}
		</figure>
	);
}

// a package's bars block (cardTitle: the card's, which names an untitled one)
export function BarsBlock({ block: b, rows, cardTitle }: { block: Extract<Block, { type: 'bars' }>; rows: Row[]; cardTitle?: string }) {
	const l = pluginBars(b, rows);
	return <>
		{l.bars.length ? <BarChart label={b.title ?? cardTitle ?? b.series.map(s => s.label).join(', ')} layout={l} /> : <p class="muted" data-state="empty">{NOTHING_TO_SHOW()}</p>}
		{b.note && <p class="muted small pre-line">{b.note}</p>}
	</>;
}
