// Building blocks the views share: the layout of what core's view models
// say (views/ there).

import { type AccountPrefsStore, type Changes, type Client, type JobWatch, type ExtShared, loadErrorText, moreText, type Notices, PENDING, type Risk, type Section, sectionNote, type StagedSnapshots, t, type Tone, type Ubus, aside, sentences } from '@sewr/core';
import { Box } from 'ink';
import { Text } from './ink-text.tsx';
import type { ReactNode } from 'react';
import { G } from './glyphs.ts';
import { Loading } from './held.tsx';

// a tone as the terminal's colours
const toneColors: Record<Tone, string> = { good: 'green', warn: 'yellow', bad: 'red', off: 'gray' };
export const toneColor = (t: Tone | undefined) => (t ? toneColors[t] : undefined);

// what the shell hands a page: the shell has checked the session may
// open it (core's catalog), and for a settings page whether it may
// change it (writable) and what the form needs (useSettingsForm)
export interface ViewProps {
	ubus: Ubus;
	intervalMs: number;
	width: number;
	height: number; // rows the view may use
	onExpired: (message?: string) => void; // the session is gone: sign in again (message: why)
	changes: Changes;           // the session's staged changes (the bar)
	snapshots: StagedSnapshots; // what they were made against
	writable: boolean;          // the session may change what the page shows
	onEditing: (editing: boolean) => void; // the page has unsaved edits (Apply waits)
	onRisk: (risk: Risk | undefined) => void;
	host: string;               // the router's address as sewr reaches it
	client: Client;             // how core speaks of this client (TERMINAL_CLIENT)
	// whether the session may open another page (read) or change what it shows (write)
	allowed: (path: string, how: 'read' | 'write') => boolean;
	// opens another page (asked first when this one has unsaved edits);
	// query: what it's opened for, e.g. { interface: 'lan' } on DHCP
	open: (path: string, query?: Record<string, string>) => void;
	query?: Record<string, string>;
	ext: ExtShared;             // the extensions, for the pages with slots (Interfaces, Wireless, the Overview)
	// the page's tabs, on a line of the shell's under its pages (none: the
	// page draws them itself); undefined: none now
	tabs?: (tabs: PageTabs | undefined) => void;
	// the session's package job (the shell's: Packages follows it, Output opens its output)
	job?: SessionJobProps;
	notices: Notices;           // the shell's notices (sewr settings turns kinds off)
	prefs: AccountPrefsStore;   // the login's preferences on the router (status none where it keeps none)
}

export interface SessionJobProps {
	watch: JobWatch;
	output: () => void;
}

// a page's tabs: each tab (on: the one shown; warn: something to see
// there) and the keys that go through them
export interface PageTabs {
	tabs: { label: string; on: boolean; warn?: boolean }[];
	keys: string;
}

// the tabs on their line: as the pages above them, the shown one inverse
export function TabsLine({ tabs }: { tabs: PageTabs }) {
	return (
		<Text wrap="truncate">
			{tabs.tabs.map(t => (
				<Text key={t.label}>
					<Text inverse={t.on} dimColor={!t.on}> {t.label} </Text>
					{t.warn && <Text color="red">{G.warn}</Text>}
				</Text>
			))}
			<Text dimColor>  {tabs.keys}</Text>
		</Text>
	);
}

// (gap: the blank lines before it, one unless said)
export function Heading<T>({ title, section, children, gap = 1 }: { title: string; section: Section<T>; children: (data: T) => ReactNode; gap?: number }) {
	return (
		<Box flexDirection="column" marginTop={gap}>
			<Text bold color="blue">{title}</Text>
			{section.status === 'ok' ? children(section.data) : section.status === 'loading' ? <Loading /> : <Text dimColor>{sectionNote(section)}</Text>}
		</Box>
	);
}

// A page laid out before its first data: its sections' headings, each
// "Loading…" until the page draws them filled
export function Pending({ titles }: { titles: string[] }) {
	return (
		<Box flexDirection="column">
			{titles.map((title, i) => <Heading key={title} title={title} section={PENDING} gap={i ? 1 : 0}>{() => null}</Heading>)}
		</Box>
	);
}

// what the last load took (statsText)
export function Footer({ text }: { text: string }) {
	return <Box marginTop={1}><Text dimColor>{text}</Text></Box>;
}

// before the first data, or a load error over the last data; stale: the
// data is from an earlier visit (core's page-cache.ts) until this one's
// load answers, said as loading
export function Status({ data, error, stale }: { data: unknown; error?: string; stale?: boolean }) {
	if (error) return <Text color="red">{loadErrorText(error)}</Text>;
	return data && !stale ? null : <Loading counts={!data} />;
}

// an error, and r to try again
export const retryText = (error: string) => sentences(error, aside('hint', t('sewr.tui.backup.hint.r_to_retry', '(r to retry)')));

// a page's first load failed: why, and r to try again
export const LoadFailed = ({ text }: { text: string }) => <Text color="red">{retryText(text)}</Text>;

// the rows past what fits
export const More = ({ n }: { n: number }) => (n > 0 ? <Text dimColor>{moreText(n)}</Text> : null);
