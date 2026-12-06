// Channel scan: the interface to scan through (picked from a list), Scan
// (s too; never by itself; how it's going above the lines, wherever the
// cursor is), and what the last scan found: each band's
// channels as bars (the radio's own marked), and the networks seen. The
// cursor goes through the bars and the networks, so a long result
// scrolls. Core's controller and words (views/scan.ts), as on the web.

import {
	bandUses, ChannelScan, channelText, NO_NETWORKS, NO_SCAN_DEVICES, networksTitle, SCAN_WORDS, scanColumns, scanErrorText, scanLoadErrorText,
	scannedText, scanNote, scanRows,
} from '@sewr/core';
import { Text } from './ink-text.tsx';
import { useEffect } from 'react';
import { useController, useReloadWhenLive, useStore } from './hooks.ts';
import { type Entry, ItemsView } from './items.tsx';
import { LoadFailed, Status, toneColor, type ViewProps } from './parts.tsx';
import { tableTail } from './table.tsx';
import { G, SEP } from './glyphs.ts';
import { t } from '@sewr/core';
import { keyHint } from './keys.ts';

// a channel's number and the text beside its bar take these columns
const CHANNEL = 5;
const BESIDE = 16;

export function ScanView({ ubus, onExpired, client, width, height }: ViewProps) {
	const scan = useController(() => new ChannelScan(ubus), [ubus], { expired: onExpired });
	const { devices, loadError, scanning, result, error } = useStore(scan);
	useEffect(() => void scan.load(), [scan]);
	useReloadWhenLive(() => !scan.state.devices && !scan.state.loadError, () => void scan.load());

	const entries: Entry[] = [];
	if (devices?.length) {
		entries.push(
			{
				key: 'device', field: {
					field: { option: 'device', label: SCAN_WORDS.device, type: 'select', choices: devices.map(d => [d, d]) },
					value: scan.device, set: d => scan.choose(String(d)), busy: scanning, unset: false,
				},
			},
			{ key: 'scan', action: { label: scanning ? SCAN_WORDS.scanning : SCAN_WORDS.scan, disabled: scanning, run: () => void scan.scan() } },
		);
	}
	const bands = result ? bandUses(result) : [];
	if (result) {
		const bar = Math.max(1, width - 4 - CHANNEL - BESIDE);
		for (const b of bands) {
			entries.push({ key: `h-${b.band}`, heading: b.title }, { key: `n-${b.band}`, note: { text: b.note, dim: true } });
			for (const c of b.use) {
				const own = c.channel === b.own;
				const n = c.networks ? Math.max(1, Math.round((c.networks / b.most) * bar)) : 0;
				entries.push({
					key: `c-${b.band}-${c.channel}`, select: true,
					node: on => (
						<Text wrap="truncate">
							<Text color={on ? 'cyan' : undefined}>{on ? `${G.next} ` : '  '}</Text>
							<Text inverse={on} bold={own}>{String(c.channel).padStart(CHANNEL - 1)}</Text>{own ? <Text color="cyan">*</Text> : ' '}
							<Text color={own ? 'cyan' : 'blue'}>{G.bar.repeat(n)}</Text>{' '.repeat(bar - n + 1)}
							<Text dimColor>{channelText(c)}</Text>
						</Text>
					),
				});
			}
		}
		entries.push({ key: 'h-list', heading: networksTitle(result) }, { key: 'n-list', note: { text: scannedText(result), dim: true } });
		entries.push(...tableTail('r', { status: 'ok', data: scanRows(result.list) }, scanColumns, NO_NETWORKS(), undefined, {
			max: { network: 28 }, mark: r => ({ text: G.on, color: toneColor(r.signal?.tone) }),
		}));
	}
	const status = loadError && !devices ? <LoadFailed text={scanLoadErrorText(loadError)} />
		: !devices ? <Status data={undefined} />
		: !devices.length ? <Text dimColor>{NO_SCAN_DEVICES()}</Text> : undefined;
	const legend = bands.some(b => b.own) ? `${SEP}${t('sewr.tui.scan.own_channel', '{mark} this radio\'s channel', { mark: '*' })}` : '';
	return (
		<ItemsView entries={entries} width={width} height={height} status={status}
			keys={`${keyHint('s', t('sewr.tui.keys.hint.scan', 'scan'))}${legend}`} before={[
				{ text: scanNote(client), dim: true },
				// above the lines, so a scan asked for from far down says how it went
				scanning && { text: `${SCAN_WORDS.scanning} (${scan.device})`, color: 'yellow' },
				!scanning && error && { text: scanErrorText(error), color: 'red' },
			]}
			onKey={input => {
				if (input === 's' && devices?.length) void scan.scan();
				else if (input === 'r' && loadError && !devices) void scan.load();
				else return false;
				return true;
			}} />
	);
}
