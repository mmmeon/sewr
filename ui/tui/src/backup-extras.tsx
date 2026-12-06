// The Backup page's lines beyond making and restoring a backup: the
// packages a restored list (sysupgrade -k) has and the router doesn't,
// installed as a package job (the Software page's, asked first, the
// question's names its confirmation), and the list forgotten (asked
// first); and raw flash where the router has /proc/mtd (each partition
// saved to a local file as it comes, never over a file there unasked,
// stopped from its row). Core's controllers and words, as on the web.

import {
	anotherRuns, type Client, type PackageJob, FLASH_INTRO, FLASH_TITLE, FLASH_WORDS, FlashBackup, flashButtonText, flashFileName, flashLoadErrorText, flashNote, flashProgressText,
	flashRowText, flashSavedText, forgetAfterInstall, forgetQuestion, fromText, OPTION_WORDS, PackageActions, PackageReinstall, REINSTALL_KEY, REINSTALL_TITLE, REINSTALL_WORDS, reinstallIntroOf,
	reinstallLoadErrorText, reinstallQuestion, reinstallRows, t, type Ubus,
} from '@sewr/core';
import { useEffect, useRef, useState } from 'react';
import { Text } from './ink-text.tsx';
import { fileError, fileSink, localPath, pathKind } from './files.ts';
import { useController, useReloadWhenLive, useStore, useUnderWay } from './hooks.ts';
import type { Entry } from './items.tsx';
import { askAbout, type Question } from './keys.ts';
import { useJobLines, useJobWatch } from './package-job.tsx';
import type { ViewProps } from './parts.tsx';
import { SEP } from './glyphs.ts';
import { aside } from '@sewr/core';

// --- the packages a restored list has

// The list's lines (none where the router has no list, or no such call),
// and whether the page shows its own job output (Output without the
// shell's): then the page shows that instead.
export function useReinstallLines({ ubus, onExpired, client, given, enabled, mayInstall, mayStop, mayForget, ask }: {
	ubus: Ubus; onExpired: () => void; client: Client; given: ViewProps['job']; enabled: boolean; mayInstall: boolean; mayStop: boolean; mayForget: boolean; ask: (q: Question) => () => void;
}): { entries: Entry[]; output?: { job: PackageJob | undefined; text: string; close: () => void }; failed: boolean; retry: () => void } {
	const p = useController(() => new PackageReinstall(ubus), [ubus], { expired: () => onExpired() });
	const s = useStore(p);
	useEffect(() => {
		if (enabled) void p.load();
	}, [p, enabled]);
	useReloadWhenLive(() => enabled && !p.state.list && !p.state.absent && !p.state.loadError, () => void p.load());
	const watch = useJobWatch(ubus, onExpired, given);
	const reload = useRef(() => {});
	reload.current = () => void p.load();
	useEffect(() => watch.onEnded(() => reload.current()), [watch]);
	const actions = useController(() => new PackageActions(ubus, watch), [watch], { expired: onExpired });
	const { starting, error, options } = useStore(actions);
	const { job, text } = useStore(watch);
	const [ownOutput, setOwnOutput] = useState(false);
	const ours = !!job && actions.lastJob?.id === job.id;
	const jobLines = useJobLines({ watch, actions, canStop: mayStop, output: given?.output ?? (() => setOwnOutput(true)), ask, key: 'ri-job', shown: ours });
	const output = ownOutput ? { job, text, close: () => setOwnOutput(false) } : undefined;
	const failed = enabled && !!s.loadError;
	const retry = () => void (failed && p.load());
	const out = (entries: Entry[]) => ({ entries, output, failed, retry });

	if (!enabled || s.absent || (!s.list && !s.loadError) || (s.list && !s.list.exists)) return out([]);
	const entries: Entry[] = [{ key: 'ri-head', heading: REINSTALL_TITLE() }];
	if (s.loadError) entries.push({ key: 'ri-error', note: { text: t('sewr.tui.backup.r_to_retry', '{error} (r to retry)', { error: reinstallLoadErrorText(s.loadError) }), color: 'red' } });
	if (!s.list) return out(entries);
	const list = s.list;
	const rows = reinstallRows(s);
	entries.push({ key: 'ri-intro', note: { text: reinstallIntroOf(s), dim: true } });
	const busy = !!job?.running || !!starting || s.loading || s.forgetting;
	// each package and where it came from (the field below ticks them by name)
	entries.push(...rows.map((r): Entry => ({ key: `ri-p-${r.name}`, node: () => <Text wrap="truncate">  {r.name}<Text dimColor>{SEP}{fromText(r.from)}</Text></Text> })));
	if (rows.length && !mayInstall) entries.push({ key: 'ri-read-only', note: { text: REINSTALL_WORDS.readOnly, dim: true } });
	if (rows.length && mayInstall) {
		const q = reinstallQuestion(s, client, actions.options('install'));
		entries.push(
			{
				key: 'ri-pick', field: {
					field: { option: 'packages', label: t('sewr.tui.backup.packages_to_install', 'Packages to install'), type: 'list', choices: rows.map(r => [r.name, r.name]) },
					value: rows.filter(r => r.picked).map(r => r.name), readOnly: busy,
					set: v => {
						const on = new Set(Array.isArray(v) ? v : []);
						for (const r of rows) if (on.has(r.name) !== r.picked) p.pick(r.name, on.has(r.name));
					},
				},
			},
			{ key: 'ri-simulate', field: { field: { option: 'simulate', label: OPTION_WORDS.simulate, type: 'flag' }, value: options.simulate ? '1' : '0', readOnly: busy, set: v => actions.setOption('simulate', v === '1') } },
			{
				key: 'ri-install', action: {
					label: starting === REINSTALL_KEY ? REINSTALL_WORDS.starting(options.simulate) : REINSTALL_WORDS.install, disabled: busy || !q,
					run: () => {
						if (!q) return;
						actions.clear();
						// never done from here: said where it was asked for
						if (q.refused) return actions.say(REINSTALL_KEY, q.ask);
						const names = q.names;
						askAbout(ask, q, () => void p.install(actions, client, names));
					},
				},
			},
		);
		// another client's job: why Install waits
		if (job?.running && !ours) entries.push({ key: 'ri-other', note: { text: anotherRuns(job), color: 'yellow' } });
		if (error?.key === REINSTALL_KEY) entries.push({ key: 'ri-start-error', note: { text: error.text, color: 'red' } });
	}
	if (mayForget) {
		if (forgetAfterInstall(job, ours)) entries.push({ key: 'ri-after', note: { text: REINSTALL_WORDS.afterInstall } });
		entries.push({
			key: 'ri-forget', action: {
				label: s.forgetting ? REINSTALL_WORDS.forgetting : REINSTALL_WORDS.forget, disabled: busy,
				run: () => {
					const fq = forgetQuestion(list);
					askAbout(ask, fq, () => void p.forget(fq.time));
				},
			},
		});
	}
	if (s.error) entries.push({ key: 'ri-asked-error', note: { text: s.error, color: 'red' } });
	return out([...entries, ...jobLines]);
}

// --- raw flash

// The partitions' lines (none where the router has no /proc/mtd, or no
// such call): a directory to save in, and each partition a row whose
// Download saves it there under LuCI's name (a file there replaced only
// once asked), and whose Stop, while it downloads, stops it. Quitting or
// leaving the page while one downloads asks first, and stops it.
export function useFlashLines({ ubus, onExpired, hostname, host, enabled, mayRead, ask }: {
	ubus: Ubus; onExpired: () => void; hostname: string; host: string; enabled: boolean; mayRead: boolean; ask: (q: { text: string; yes: string; onYes: () => void }) => void;
}): { entries: Entry[]; failed: boolean; retry: () => void } {
	const f = useController(() => new FlashBackup(ubus), [ubus], { expired: () => onExpired() });
	const s = useStore(f);
	useEffect(() => {
		if (enabled) void f.load();
	}, [f, enabled]);
	useReloadWhenLive(() => enabled && !f.state.partitions && !f.state.absent && !f.state.loadError, () => void f.load());
	const [dir, setDir] = useState('.');
	// what's wrong before anything is asked of the router (the path)
	const [problem, setProblem] = useState<{ index: number; text: string }>();
	const running = useRef<Promise<boolean>>(undefined);
	const busy = s.running !== undefined;
	useUnderWay(busy ? t('sewr.tui.backup.a_partition_is_being_saved', 'A flash partition is being saved') : undefined, async () => {
		f.stop();
		await running.current;
	});

	const go = async (index: number) => {
		const p = s.partitions?.find(x => x.index === index);
		if (busy || !p) return;
		f.clear();
		setProblem(undefined);
		const to = localPath(`${dir.trim() || '.'}/${flashFileName(hostname || host, p)}`);
		const start = (replace: boolean) => {
			// (another started while it was asked: this one doesn't)
			if (f.state.running !== undefined) return;
			running.current = f.run(index, async () => {
				const sink = await fileSink(to, replace);
				return { write: sink.write, close: async () => (await sink.close(), to), discard: sink.discard };
			});
		};
		let kind;
		try {
			kind = await pathKind(to);
		} catch (e) {
			return setProblem({ index, text: fileError(e, to) });
		}
		if (kind === 'none') return start(false);
		if (kind === 'directory') return setProblem({ index, text: t('sewr.tui.common.is_a_directory', '{to} is a directory: add the file\'s name', { to }) });
		ask({ text: t('sewr.tui.backup.replace_partition_file', 'Replace {to}? A file of that name is there already: the partition\'s contents take its place.', { to }), yes: t('sewr.tui.common.replace_it', 'Replace it'), onYes: () => start(true) });
	};

	const failed = enabled && !!s.loadError;
	const out = (entries: Entry[]) => ({ entries, failed, retry: () => void (failed && f.load()) });
	if (!enabled || s.absent || (s.partitions && !s.partitions.length) || (!s.partitions && !s.loadError)) return out([]);
	const entries: Entry[] = [{ key: 'fl-head', heading: FLASH_TITLE() }, { key: 'fl-intro', note: { text: FLASH_INTRO(), dim: true } }];
	if (s.loadError) entries.push({ key: 'fl-error', note: { text: t('sewr.tui.backup.r_to_retry', '{error} (r to retry)', { error: flashLoadErrorText(s.loadError) }), color: 'red' } });
	if (!s.partitions) return out(entries);
	if (mayRead) entries.push({
		key: 'fl-dir', field: {
			field: { option: 'dir', label: t('sewr.tui.backup.save_in', 'Save in'), type: 'text', help: aside('explain', t('sewr.tui.backup.explain.flash_dir_help', 'A local directory (~ for your home directory); each file is named as LuCI names it and readable by you only.')) },
			value: dir, busy, set: v => {
				setDir(String(v));
				setProblem(undefined);
			},
		},
	});
	else entries.push({ key: 'fl-no-read', note: { text: FLASH_WORDS.noRead, dim: true } });
	for (const p of s.partitions) {
		const row = flashRowText(p);
		const note = flashNote(p);
		const progress = flashProgressText(s, p.index);
		const error = problem?.index === p.index ? problem.text : s.error?.index === p.index ? s.error.text : undefined;
		const mine = s.running === p.index;
		entries.push({
			key: `fl-${p.index}`,
			row: {
				line: on => (
					<Text>
						<Text inverse={on} bold>{row.name}</Text>
						<Text dimColor> {row.detail}</Text>
						{!p.readable && <Text dimColor>{SEP}{FLASH_WORDS.unreadable}</Text>}
						{progress && <Text color="cyan">{SEP}{progress}</Text>}
					</Text>
				),
				lines: [note && <Text color={p.readable ? 'yellow' : undefined} dimColor={!p.readable} wrap="wrap">{note}</Text>].filter(l => !!l),
				actions: mayRead && p.readable ? [{ label: flashButtonText(s, p.index), disabled: busy && !mine, run: () => (mine ? f.cancel() : void go(p.index)) }] : [],
			},
		});
		if (error) entries.push({ key: `fl-${p.index}-error`, note: { text: error, color: 'red' } });
		if (s.done?.index === p.index) entries.push({ key: `fl-${p.index}-done`, note: { text: flashSavedText(s.done.name, s.done.size) } });
	}
	return out(entries);
}
