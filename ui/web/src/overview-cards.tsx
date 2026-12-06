// Packages' cards on the Overview (core's StatusCards: the status.card
// slot), in a chunk of their own: nothing here loads without a card. Each
// says what its source says: loading, what failed over the rows last
// loaded. A card the session may use nothing of isn't there; what's left
// out is a line under the cards and on the console.

import { type CardBlockView, type CardView, pluginTile, type ReachableSource, StatusCards, type Ubus } from '@sewr/core';
import { useEffect } from 'preact/hooks';
import { ChartView, SourceRows, TableView, ValuesView } from './blocks.tsx';
import { TileView } from './tile.tsx';
import { BarsBlock } from './bars.tsx';
import { documentVisibility } from './hooks.ts';

export const makeCards = (ubus: Ubus, reachable: ReachableSource | undefined) => new StatusCards(ubus, { visibility: documentVisibility, reachable });

function BlockPart({ b, card }: { b: CardBlockView; card: CardView }) {
	const { block } = b;
	switch (block.type) {
		case 'text': return <p class="pre-line">{block.text}</p>;
		case 'values': return <SourceRows state={b.state}>{rows => <ValuesView block={block} rows={rows} />}</SourceRows>;
		case 'table': return <SourceRows state={b.state}>{rows => <TableView block={block} rows={rows} />}</SourceRows>;
		case 'chart': return <SourceRows state={b.state}>{rows => <ChartView block={block} rows={rows} inputs={card.inputs} kept={b.kept} />}</SourceRows>;
		case 'bars': return <SourceRows state={b.state}>{rows => <BarsBlock block={block} rows={rows} cardTitle={card.title} />}</SourceRows>;
		case 'tile': return <SourceRows state={b.state}>{rows => <TileView tile={pluginTile(block, rows, (block.trend ? b.trend : b.state)?.rows ?? [], card.inputs, undefined, b.kept)} />}</SourceRows>;
	}
}

// a card's blocks as its parts: tiles side by side in one, each other block one of its own
function parts(blocks: CardBlockView[]): { at: number; blocks: CardBlockView[] }[] {
	const out: { at: number; blocks: CardBlockView[] }[] = [];
	blocks.forEach((b, at) => {
		const last = out.at(-1);
		if (last && b.block.type === 'tile' && last.blocks[0].block.type === 'tile') last.blocks.push(b);
		else out.push({ at, blocks: [b] });
	});
	return out;
}

export function Cards({ cards, at }: { cards: StatusCards; at: 'before' | 'after' }) {
	const { notes } = cards.state;
	useEffect(() => {
		if (at === 'after') for (const n of notes) console.warn(`sewr: ${n}`);
	}, [at, notes.join('\n')]);
	return <>
		{cards.view(at).map(c => (
			<section class="card" key={c.key}>
				<h2>{c.title}</h2>
				{parts(c.blocks).map(({ at, blocks }) => (
					<div key={at} class={[at ? 'card-part' : '', blocks[0].block.type === 'tile' ? 'tiles' : ''].join(' ').trim() || undefined}>
						{blocks[0].block.type !== 'tile' && blocks[0].block.title && <h3>{blocks[0].block.title}</h3>}
						{blocks.map((b, i) => <BlockPart key={i} b={b} card={c} />)}
					</div>
				))}
			</section>
		))}
		{at === 'after' && notes.map((n, i) => <p key={i} class="muted small">{n}</p>)}
	</>;
}
