// A tile (core's Tile): what it is, its value, its trend, its state; a
// link to its chart where it has one (the Overview's, to Graphs). The
// Overview's tiles and a package's tile blocks alike.

import type { Tile } from '@sewr/core';
import { Sparkline } from './chart.tsx';
import { Dot } from './parts.tsx';

export function TileView({ tile: t }: { tile: Tile }) {
	const body = <>
		<span class="tile-title">{t.title}</span>
		<strong class="tile-value">{t.state && <><Dot tone={t.state.severity === 'problem' ? 'bad' : 'warn'} label={t.state.severity} /> </>}{t.value}</strong>
		{t.chart && <Sparkline chart={t.chart} />}
		{t.state && <span class="tile-state small">{t.state.text}</span>}
	</>;
	return t.path
		? <a class="tile" href={`#${t.path}`} data-state={t.state?.severity}>{body}</a>
		: <div class="tile" data-state={t.state?.severity}>{body}</div>;
}
