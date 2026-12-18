// The Overview's tiles, in a chunk of their own (loaded once the page's
// data is in): load, memory, CPU and each interface's traffic as a value,
// its trend and Health's state where Health checks it, each a link to its
// chart on Graphs. The samples are the Overview's polls, into the window
// Graphs keeps too (core's graphsHistory), so going back and forth keeps
// the trend, begun with the samples rpcd kept (seed: the Overview's first
// poll asked for them, screens/overview.tsx' ringSeed). A cached poll
// (fresh false: the Overview's last, from an earlier visit) isn't a sample.

import { GRAPHS_POLL_MS, graphsHistory, type InterfaceInfo, type Json, type LoadStats, OVERVIEW_POLL_MS, overviewTiles, type Result, t, type Ubus, WEB_CLIENT } from '@sewr/core';
import { TileView } from './tile.tsx';

export const tilesHistory = (ubus: Ubus) => graphsHistory(ubus, Math.max(GRAPHS_POLL_MS, OVERVIEW_POLL_MS));

export function Tiles({ ubus, seed, stats, load, interfaces, fresh }: {
	ubus: Ubus; seed: () => Result<Json> | undefined; stats: Json; load: LoadStats; interfaces: InterfaceInfo[]; fresh: boolean;
}) {
	const h = tilesHistory(ubus);
	const ring = seed();
	if (ring) h.seed(ring);
	if (fresh) h.addReply(stats, load);
	const tiles = overviewTiles(h, interfaces, WEB_CLIENT);
	if (!tiles.length) return null;
	return (
		<section class="card">
			<h2>{t('sewr.web.tiles.now', 'Now')}</h2>
			<div class="tiles">
				{tiles.map(tv => <TileView key={tv.key} tile={tv} />)}
			</div>
		</section>
	);
}
