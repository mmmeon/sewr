// A package job's output in the terminal (the notice's Output, and
// Packages' line's, Firmware's for owut's upgrade): its title and how
// long, how it ended, then apk's (or owut's) output, its end shown and followed as it comes unless scrolled up;
// ↑/↓, page up/down, home/end scroll; Escape closes it (paused: a
// question has the keys).

import { jobMeta, jobOutcome, jobTitle, jobTone, jobWaiting, logText, NO_OUTPUT, PACKAGE_WORDS, type PackageJob, t } from '@sewr/core';
import { Box, useInput } from 'ink';
import { useState } from 'react';
import { Text } from './ink-text.tsx';
import { wrapText } from './cursor.tsx';
import { G, SEP } from './glyphs.ts';
import { afterKey, chord, keyHint, tidyKeys } from './keys.ts';
import { TONE_COLOR } from './notices.tsx';

export function JobOutputLines({ job, text, width, height, paused = false, onClose }: {
	job?: PackageJob; text: string; width: number; height: number; paused?: boolean; onClose: () => void;
}) {
	// rows up from the end (0: following it)
	const [up, setUp] = useState(0);
	const head = job ? [
		<Text key="t" wrap="truncate"><Text bold color={job.running ? 'cyan' : TONE_COLOR[jobTone(job)]}>{job.running ? `${G.ellipsis} ` : ''}{jobTitle(job)}</Text><Text dimColor>{jobMeta(job)}</Text></Text>,
		...(job.running ? [] : wrapText(jobOutcome(job), width).map((l, k) => <Text key={`o${k}`} color={job.code === 0 ? undefined : TONE_COLOR[jobTone(job)]} dimColor={job.code === 0}>{l || ' '}</Text>)),
	] : [<Text key="n" dimColor>{t('sewr.tui.job-output.no_package_action_yet', 'No package action yet.')}</Text>];
	const out = text ? logText(text).replace(/\n$/, '').split('\n').flatMap(l => wrapText(l, Math.max(1, width - 2))) : [job?.running ? jobWaiting(job) : NO_OUTPUT()];
	// (a row for how many lines are above, when some are)
	const room = Math.max(1, height - head.length - 3 - (out.length > height - head.length - 3 ? 1 : 0));
	const most = Math.max(0, out.length - room);
	const at = Math.min(up, most);
	useInput((input, key) => {
		if (paused || chord(key)) return;
		if (key.escape) afterKey(onClose);
		else if (key.upArrow) setUp(Math.min(most, at + 1));
		else if (key.downArrow) setUp(Math.max(0, at - 1));
		else if (key.pageUp) setUp(Math.min(most, at + room));
		else if (key.pageDown) setUp(Math.max(0, at - room));
		else if (key.home) setUp(most);
		else if (key.end) setUp(0);
	});
	const above = Math.max(0, out.length - room - at);
	const shown = out.slice(above, out.length - at);
	return (
		<Box flexDirection="column">
			{head}
			<Text> </Text>
			{above > 0 && <Text dimColor>  {PACKAGE_WORDS.earlier(above)}</Text>}
			{shown.map((l, k) => <Text key={k} dimColor={!text} wrap="truncate">  {l || ' '}</Text>)}
			<Text> </Text>
			<Text dimColor wrap="truncate">{tidyKeys(`${keyHint(`${G.up}/${G.down}`, t('sewr.tui.keys.hint.scroll', 'scroll'))}${at ? `${SEP}${t('sewr.tui.job-output.more_below', '{count} more below', { count: at })}` : ''}${SEP}${keyHint('esc', t('sewr.tui.keys.hint.back', 'back'))}`)}</Text>
		</Box>
	);
}
