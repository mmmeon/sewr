// Bars by category in the terminal (core/test/fixtures/bars.json): a line
// a category with its bar and value beside it, the largest first or as
// the source has them; several series a legend and a line each, or
// stacked in one; the rest as Other; a card's on the Overview's lines.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Box } from 'ink';
import type { ReactNode } from 'react';
import { accessKey, barsLayout, pluginPageChecks, type PluginPage } from '@sewr/core';
import { menuPage } from '../../core/test/ext-helpers.ts';
import { router } from '../../core/test/router.ts';
import { Keys } from '../src/keys.ts';
import { PluginPageView } from '../src/plugin-page.tsx';
import { barsLines } from '../src/bars.tsx';
import { shareBar } from '../src/flow.tsx';
import { G } from '../src/glyphs.ts';
import { terminal } from './terminal.ts';
import { viewProps } from './view.ts';

const TEXT = readFileSync(new URL('../../core/test/fixtures/bars.json', import.meta.url), 'utf8');

const replies = {
	'bars-sewr.get_mounts': { result: [0, { mounts: [{ mount: '/overlay', used: '40' }, { mount: '/mnt/usb', used: '80' }] }] },
	'bars-sewr.get_channels': { result: [0, { channels: [{ channel: '1', networks: '2' }, { channel: '6', networks: '0' }, { channel: '11', networks: '5' }] }] },
	'bars-sewr.get_traffic': { result: [0, { hosts: [
		{ host: 'laptop', rx: '6000', tx: '1000' }, { host: 'phone', rx: '2000', tx: '500' }, { host: 'tv', rx: '9000', tx: '100' }, { host: 'printer', rx: '10', tx: '20' },
	] }] },
};

function draw(page: PluginPage) {
	const answers = new Map(pluginPageChecks(page).map(c => [accessKey(c), true]));
	return terminal(
		<Keys.Provider value={{ gate: { modal: false, captured: false }, capture: () => {}, ask: () => () => {} }}>
			<PluginPageView {...viewProps(router(replies).ubus, { width: 98, height: 60 })} page={page} answers={answers} />
		</Keys.Provider>,
		{ columns: 100, rows: 62 },
	);
}

test('the page: each category a line with its bar and value; by value, as the source has them, stacked, side by side', async () => {
	const t = draw(menuPage('bars.json', TEXT));
	try {
		await t.until('Traffic per host');
		await t.until('Down and up');
		const frame = t.frame();
		// percents: the largest first
		assert.ok(frame.indexOf('/mnt/usb') < frame.indexOf('/overlay'), frame);
		assert.match(frame, new RegExp(`/mnt/usb\\s+${G.bar}+.*80%`));
		// as the source has them, 0 an empty bar
		const ch = frame.split('\n').filter(l => /^\s*(1|6|11)\s/.test(l)).map(l => l.trim().split(/\s+/)[0]);
		assert.deepEqual(ch.slice(0, 3), ['1', '6', '11']);
		// stacked: the values beside, the rest as Other
		assert.match(frame, /tv\s+\S+.*Down 8\.79 KiB · Up 100 B/);
		assert.match(frame, new RegExp(`Other  ${G.bar}\\s+Down 10 B · Up 20 B`));
		// a legend for several series
		assert.match(frame, new RegExp(`${G.bar} Down  ${G.bar} Up`));
		assert.match(frame, /Networks on each 20 MHz channel\./);
	} finally {
		t.unmount();
	}
});

test('the lines: side by side a line a series, under one label; stacked one line whose parts add up', () => {
	const l = barsLayout([{ key: 'a', label: 'a', values: [4, 2] }, { key: 'b', label: 'b', values: [1, undefined] }], ['In', 'Out'], { summed: true, format: String });
	const text = (n: unknown) => JSON.stringify(n);
	const lines = barsLines(l, 40);
	// legend, a: 2 lines, b: 2 lines (its Out empty)
	assert.equal(lines.length, 5);
	assert.match(text(lines[1]), /In 4/);
	assert.match(text(lines[2]), /Out 2/);
	const stacked = barsLines(barsLayout([{ key: 'a', label: 'a', values: [4, 2] }], ['In', 'Out'], { shape: 'parts', summed: true, format: String }), 40);
	assert.equal(stacked.length, 2);
	assert.match(text(stacked[1]), /In 4 · Out 2/);
});

// a layout's lines as a screen of width columns draws them
function drawn(lines: ReactNode[], columns: number) {
	const t = terminal(<Box flexDirection="column" width={columns}>{lines}</Box>, { columns, rows: 20 });
	const frame = t.frame();
	t.unmount();
	return frame;
}

test('a narrow screen: the label gives way, so both values stay', () => {
	const host = 'a-very-long-hostname.local.lan';
	const l = barsLayout([{ key: host, label: host.slice(0, 24), values: [8999, 100] }], ['Down', 'Up'], { summed: true, format: v => `${v} B` });
	const frame = drawn(barsLines(l, 40), 40);
	assert.match(frame, /Down 8999 B/);
	assert.match(frame, /Up 100 B/);
	assert.match(frame, new RegExp(`${G.ellipsis}`));
	// stacked too: the one line has both
	const stacked = drawn(barsLines(barsLayout([{ key: host, label: host.slice(0, 24), values: [8999, 100] }], ['Down', 'Up'], { shape: 'parts', summed: true, format: v => `${v} B` }), 40), 40);
	assert.match(stacked, /Down 8999 B . Up 100 B/);
});

test('categories left out are said, N more', () => {
	const l = barsLayout([1, 2, 3].map(n => ({ key: `${n}`, label: `${n}`, values: [80] })), ['Used'], { top: 1, summed: false, format: v => `${v} %` });
	assert.match(drawn(barsLines(l, 40), 40), /… 2 more/);
});

test('shareBar: left eighths for the end, a value above 0 at least one eighth, none for 0', () => {
	assert.equal(shareBar(0.5, 4), `${G.bar}${G.bar}  `);
	assert.equal(shareBar(0.5 + 1 / 32, 4), `${G.bar}${G.bar}${G.left1} `);
	assert.equal(shareBar(0.5 + 4 / 32, 4), `${G.bar}${G.bar}${G.left4} `);
	assert.equal(shareBar(1 / 9000, 10), `${G.left1}         `);
	assert.equal(shareBar(0, 4), '    ');
	assert.equal(shareBar(1, 4), G.bar.repeat(4));
});
