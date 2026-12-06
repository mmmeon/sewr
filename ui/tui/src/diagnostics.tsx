// Diagnostics: ping, traceroute and nslookup from the router, one at a
// time: the tool (picked from a list), the target (typed or pasted; Enter
// runs it), Run, and the output once the tool is done, under it. Core's
// words and runs (views/diagnostics.ts: the tool and target too), as on
// the web.

import {
	DIAG_NOTE, DIAG_READ_ONLY, DIAG_WORDS, type DiagTool, diagLoadErrorText, diagPlaceholder, diagResultHead, DiagRunner, diagRunningText, diagToolHelp, diagToolLabel,
	NO_DIAG_TOOLS, NO_OUTPUT, OUTPUT_CUT,
} from '@sewr/core';
import { Text } from './ink-text.tsx';
import { useEffect } from 'react';
import { useController, useElapsed, useReloadWhenLive, useStore } from './hooks.ts';
import { type Entry, ItemsView } from './items.tsx';
import { usePageInput } from './keys.ts';
import { LoadFailed, Status, type ViewProps } from './parts.tsx';
import { SEP } from './glyphs.ts';

export function DiagnosticsView({ ubus, onExpired, width, height, writable }: ViewProps) {
	const runner = useController(() => new DiagRunner(ubus), [ubus], { expired: onExpired });
	const { tools, loadError, tool, target, running, result, error } = useStore(runner);
	useEffect(() => void runner.load(), [runner]);
	useReloadWhenLive(() => !runner.state.tools && !runner.state.loadError, () => void runner.load());
	const elapsed = useElapsed(running?.started);
	usePageInput(input => {
		if (input === 'r' && loadError) void runner.load();
	});

	const entries: Entry[] = [];
	if (tools?.tools.length) {
		const head = result && diagResultHead(result);
		entries.push(
			{
				key: 'tool', field: {
					field: { option: 'tool', label: DIAG_WORDS.tool, type: 'select', choices: tools.tools.map(t => [t, diagToolLabel(t)]), help: diagToolHelp(tools, tool) },
					value: tool, set: t => runner.setTool(t as DiagTool), busy: !!running, unset: false,
				},
			},
			{
				key: 'target', field: {
					field: { option: 'target', label: DIAG_WORDS.target, type: 'text', placeholder: diagPlaceholder(tool) },
					value: target, error: runner.targetError(), busy: !!running,
					set: v => runner.setTarget(String(v)), leave: runner.leave, submit: () => void (writable && runner.go()),
				},
			},
			{ key: 'run', action: { label: running ? DIAG_WORDS.running : DIAG_WORDS.run, disabled: !writable || !!running, run: () => void runner.go() } },
		);
		if (!writable) entries.push({ key: 'read-only', note: { text: DIAG_READ_ONLY(), dim: true } });
		if (running) entries.push({ key: 'running', note: { text: diagRunningText(running, elapsed) } });
		else if (error) entries.push({ key: 'error', note: { text: error, color: 'red' } });
		else if (result && head) {
			entries.push({ key: 'gap', node: () => <Text> </Text> }, { key: 'head-line', node: () => <Text wrap="truncate"><Text bold>{head.title}</Text><Text dimColor>{SEP}{head.detail}</Text></Text> });
			(result.output || NO_OUTPUT()).replace(/\n$/, '').split('\n').forEach((l, k) => entries.push({ key: `out${k}`, node: () => <Text wrap="truncate">{l || ' '}</Text> }));
			if (result.truncated) entries.push({ key: 'cut', note: { text: OUTPUT_CUT(), dim: true } });
		}
		entries.push({ key: 'note', note: { text: DIAG_NOTE(), dim: true } });
	}
	const status = loadError ? <LoadFailed text={diagLoadErrorText(loadError)} />
		: !tools ? <Status data={undefined} />
		: !tools.tools.length ? <Text dimColor>{NO_DIAG_TOOLS()}</Text> : undefined;
	return <ItemsView entries={entries} width={width} height={height} status={status} />;
}
