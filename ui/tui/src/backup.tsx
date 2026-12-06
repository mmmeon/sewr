// Backup: a configuration backup made on the router (with the installed
// packages' list, if asked) and saved to a local file (the path typed: a
// file that's there is replaced only once that's asked), one restored
// from a local file (uploaded and checked first, then restored with the
// router's name typed and asked strongly), the packages a restored list
// has and the router doesn't (backup-extras.tsx), the extra files a
// backup keeps (/etc/sysupgrade.conf: a line each, changed one by one),
// raw flash partitions where the router has them, and factory reset (the
// name typed, asked strongly). Once a restore or reset is under way the
// page waits for the router to restart. Core's controllers and words
// (views/backup.ts), as on the web.

import {
	type ArchiveInfo, BACKUP_READ_ONLY, BACKUP_WORDS, backupAccess, backupError, BackupDownload, backupFileName, BackupRestore, checkButtonText, checkedText,
	confirmNameText, DOWNLOAD_INTRO, downloadButtonText, entryText, filesText, KEEP_INTRO, KeepEditor, keepLineCheck, keepLoadErrorText, keepTooLongText, keepView,
	LOADING, loadResetInfo, makeBackupErrorText, type NameFailed, nameTyped, keptText, downloadNotice, RESET_INTRO, RESET_SIGN_IN, RESET_UNSUPPORTED, ResetAction, resetFollowText, resetInfoErrorText, resetQuestion, resetStateText,
	RESETTING_TEXT, RESTORE_FILE_HELP, RESTORE_INTRO, restartingTitle, restoreAsked, restoreFollowText, restoreQuestion, RESTORED_SIGN_IN, restoringText, savedText, STILL_UP_TEXT,
	type Ubus, errorText, outsideListText, outsideRows, PACKAGE_LIST_NOTE, packageListText, packagesAccess,
} from '@sewr/core';
import { Box } from 'ink';
import { Text, useGlyphs } from './ink-text.tsx';
import { useEffect, useRef, useState } from 'react';
import { backupFile, localPath, pathKind, saveFile } from './files.ts';
import { useAccess, useController, usePageLoad, useReloadWhenLive, useRestartWatch, useStore, useUnderWay } from './hooks.ts';
import { type Entry, ItemsView } from './items.tsx';
import { askAbout, keyHint, useKeys, usePageInput } from './keys.ts';
import type { ViewProps } from './parts.tsx';
import { G } from './glyphs.ts';
import { useFlashLines, useReinstallLines } from './backup-extras.tsx';
import { JobOutputLines } from './job-output.tsx';
import { t } from '@sewr/core';
import { aside } from '@sewr/core';

const CHECKS = [...Object.values(backupAccess), packagesAccess.start, packagesAccess.job, packagesAccess.stop];

// an archive's entries: those refused (each with why), and its files in a row that opens
export function archiveLines(key: string, info: ArchiveInfo): Entry[] {
	return [
		...info.rejected.map((f, k): Entry => ({ key: `${key}-r${k}`, node: () => <Text wrap="truncate">  {f.path} <Text color="red">{f.why}</Text></Text> })),
		...(info.packages ? [{ key: `${key}-packages`, note: { text: packageListText(info), dim: true } }] : []),
		...(info.kept.length ? [{ key: `${key}-kept`, note: { text: keptText(info.kept), color: 'yellow' } }] : []),
		...(info.outside.length ? [
			{ key: `${key}-outside`, note: { text: outsideListText(info.outside.length), color: 'yellow' } },
			...outsideRows(info.outside).map((o): Entry => ({ key: `${key}-o-${o.key}`, node: () => <Text wrap="truncate">  {o.path} <Text dimColor>{o.note}</Text></Text> })),
		] : []),
		...(info.files.length ? [{
			key: `${key}-files`,
			row: {
				line: (on: boolean) => <Text inverse={on}>{filesText(info.files.length)}</Text>,
				lines: info.files.map(f => <Text wrap="truncate">/{f.path} <Text dimColor>{entryText(f)}</Text></Text>),
			},
		}] : []),
	];
}

// The typed name's field (core's words: what to type, or why it can't be
// confirmed; failed: the router's name couldn't be read, r tries again;
// ascii: ASCII mode, where a name past ASCII shows as other characters
// than the ones to type).
export function nameLines(key: string, hostname: string | undefined, typed: string, set: (v: string) => void, o: { failed?: NameFailed; busy?: boolean; ascii?: boolean } = {}): Entry[] {
	const said = confirmNameText(hostname, o.failed);
	const unreadable = o.ascii && hostname && /[^\x20-\x7e]/.test(hostname) ? t('sewr.tui.backup.its_name_has_characters_this', 'Its name has characters this terminal shows as others: start sewr with --unicode to read it.') : '';
	if (said.error) return [{ key: `${key}-error`, note: { text: o.failed && !o.failed.denied ? t('sewr.tui.backup.r_to_retry', '{error} (r to retry)', { error: said.error }) : said.error, color: 'red' } }];
	return [{
		key, field: {
			field: { option: key, label: t('sewr.tui.backup.router_s_name', 'Router\'s name'), type: 'text', placeholder: t('sewr.tui.backup.type_name_placeholder', 'type {name} to confirm', { name: hostname ?? G.ellipsis }), help: [said.label, unreadable].filter(Boolean).join(' ') || undefined }, value: typed, busy: o.busy,
			set: v => set(String(v)), hint: typed && !nameTyped(hostname, typed) ? t('sewr.tui.backup.not_the_router_s_name', 'Not the router\'s name') : undefined,
		},
	}];
}

// Making a backup and saving it to a local file (the Backup page's first
// part, and the Firmware page's offer before an upgrade): the path, the
// button, and what it saved. hostname: the router's, for the file's name
// (host: the address sewr reaches it at, when it gave none).
// (packages: the installed packages' list offered, the Backup page's)
export function useDownloadLines({ ubus, onExpired, hostname, host, title = BACKUP_WORDS.download, intro = DOWNLOAD_INTRO(), packages }: {
	ubus: Ubus; onExpired: (message?: string) => void; hostname: string; host: string; title?: string; intro?: string; packages?: boolean;
}): Entry[] {
	const d = useController(() => new BackupDownload(ubus), [ubus], { expired: () => onExpired() });
	const s = useStore(d);
	const { ask } = useKeys();
	// as typed (undefined: the name LuCI would give it, here)
	const [typed, setTyped] = useState<string>();
	// what's wrong before anything is asked of the router (the path)
	const [problem, setProblem] = useState<string>();
	const path = typed ?? `./${backupFileName(hostname || host)}`;
	const busy = s.phase !== 'idle';
	// quitting asks first, and stops it: one still made or read isn't
	// saved once it's read; one being written is finished first
	const running = useRef<Promise<boolean>>(undefined);
	const quitting = useRef(false);
	useUnderWay(busy ? t('sewr.tui.backup.a_backup_is_being_saved', 'A backup is being saved') : undefined, async () => {
		quitting.current = true;
		const writing = d.state.phase === 'saving';
		d.stop();
		if (writing) await running.current;
	});

	// (text: the path as Enter ended it, before it's drawn)
	const go = async (text = path) => {
		if (busy || !text.trim()) return;
		d.clear();
		setProblem(undefined);
		const to = localPath(text);
		const save = (replace: boolean) => void (running.current = d.run(async bytes => {
			if (quitting.current) throw new Error('Quitting');
			await saveFile(to, bytes, replace);
			return to;
		}));
		let kind;
		try {
			kind = await pathKind(to);
		} catch (e) {
			return setProblem(makeBackupErrorText(errorText(e)));
		}
		if (kind === 'none') return save(false);
		if (kind === 'directory') return setProblem(makeBackupErrorText(t('sewr.tui.common.is_a_directory', '{to} is a directory: add the file\'s name', { to })));
		ask({ text: t('sewr.tui.backup.replace_a_file_of_that', 'Replace {to}? A file of that name is there already: the backup takes its place.', { to }), yes: t('sewr.tui.common.replace_it', 'Replace it'), onYes: () => save(true) });
	};

	const done = s.done;
	const error = problem ?? s.error;
	return [
		{ key: 'dl-head', heading: title },
		{ key: 'dl-intro', note: { text: intro, dim: true } },
		{
			key: 'dl-path', field: {
				field: { option: 'path', label: t('sewr.tui.common.save_to', 'Save to'), type: 'text', help: aside('explain', t('sewr.tui.backup.explain.a_local_path_for_your', 'A local path (~ for your home directory); the file is readable by you only.')) },
				value: path, busy, set: v => {
					setTyped(String(v));
					setProblem(undefined);
				}, submit: tv => void go(tv),
			},
		},
		...(packages ? [{
			key: 'dl-packages', field: {
				field: { option: 'packages', label: BACKUP_WORDS.packages, type: 'flag' as const, help: PACKAGE_LIST_NOTE() }, value: s.packages ? '1' : '0', readOnly: busy,
				set: (v: unknown) => d.setPackages(v === '1'),
			},
		} as Entry] : []),
		{ key: 'dl-run', action: { label: downloadButtonText(s), disabled: busy, run: () => void go() } },
		...(error ? [{ key: 'dl-error', note: { text: error, color: 'red' } }] : []),
		...(done ? [
			{ key: 'dl-done', note: { text: savedText(done.name, done.backup) } },
			...(downloadNotice(done.backup.info) ? [{ key: 'dl-outside', note: { text: downloadNotice(done.backup.info)!, color: 'yellow' } }] : []),
			...archiveLines('dl', done.backup.info),
		] : []),
	];
}

// sysupgrade.conf as the list field's entries (a line each, blank lines left out) and back
const keepLines = (text: string) => text.split('\n').filter(l => l !== '');
const keepText = (lines: string[]) => (lines.length ? `${lines.join('\n')}\n` : '');

export function BackupView(props: ViewProps) {
	const { ubus, onExpired, width, height, client, changes, host } = props;
	const { known, may } = useAccess(ubus, CHECKS, onExpired);
	const { ask } = useKeys();
	const { ascii } = useGlyphs();
	const staged = useStore(changes);
	// the router's name, for confirming ('' if it gave none), and whether it can be reset
	const info = usePageLoad(() => loadResetInfo(ubus), backupError, onExpired, [ubus], known && may(backupAccess.resetInfo));
	const reset = info.data;
	const failed: NameFailed | undefined = !known || may(backupAccess.resetInfo) ? (!reset && info.error ? { error: info.error } : undefined) : { denied: true };

	const restore = useController(() => new BackupRestore(ubus), [ubus], { expired: () => onExpired() });
	const rs = useStore(restore);
	const [file, setFile] = useState('');
	const [restoreName, setRestoreName] = useState('');
	// quitting asks first, and stops the upload (its part removed) before signing out
	const checking = useRef<Promise<void>>(undefined);
	const check = (text = file) => void (checking.current = restore.check(text.trim() ? backupFile(localPath(text)) : undefined));
	useUnderWay(rs.phase === 'uploading' ? t('sewr.tui.backup.a_backup_to_restore_is', 'A backup to restore is being uploaded') : undefined, async () => {
		restore.stop();
		await checking.current;
	});

	const keep = useController(() => new KeepEditor(ubus), [ubus], { expired: () => onExpired() });
	const ks = useStore(keep);
	const mayKeep = known && may(backupAccess.keep);
	useEffect(() => {
		if (mayKeep) void keep.load();
	}, [keep, mayKeep]);
	useReloadWhenLive(() => mayKeep && !keep.state.list && !keep.state.loadError, () => void keep.load());

	const resetter = useController(() => new ResetAction(ubus), [ubus], { expired: () => onExpired() });
	const xs = useStore(resetter);
	const [resetName, setResetName] = useState('');

	const download = useDownloadLines({ ubus, onExpired, hostname: reset?.hostname ?? '', host, packages: true });
	const reinstall = useReinstallLines({
		ubus, onExpired, client, given: props.job, enabled: known && may(backupAccess.packageList), mayInstall: may(packagesAccess.start, packagesAccess.job), mayStop: may(packagesAccess.stop), mayForget: may(backupAccess.forgetList), ask,
	});
	const flash = useFlashLines({ ubus, onExpired, hostname: reset?.hostname ?? '', host, enabled: known && may(backupAccess.flashList), mayRead: may(backupAccess.flashRead), ask });
	usePageInput(input => {
		if (input !== 'r') return;
		if (failed && !failed.denied) void info.reload();
		if (ks.loadError) void keep.load();
		reinstall.retry();
		flash.retry();
	});

	// once a restore or reset is under way, nothing else on the page runs
	const restarting = rs.restarting ? 'restore' : xs.restarting ? 'reset' : undefined;
	const stillUp = useRestartWatch(ubus, !!restarting, m => {
		restore.done();
		resetter.done();
		onExpired(m);
	}, restarting === 'reset' ? RESET_SIGN_IN() : RESTORED_SIGN_IN());
	if (restarting) {
		return (
			<Box flexDirection="column">
				<Text bold color="blue">{restartingTitle(restarting)}</Text>
				<Text color="yellow" wrap="wrap">{restarting === 'restore' ? restoringText(client) : RESETTING_TEXT()}</Text>
				<Text dimColor wrap="wrap">{restarting === 'restore' ? restoreFollowText(client) : resetFollowText(client)}</Text>
				{stillUp && <Text color="yellow" wrap="wrap">{STILL_UP_TEXT()}</Text>}
			</Box>
		);
	}
	if (!known) return <ItemsView entries={[]} width={width} height={height} status={<Text dimColor>{LOADING()}</Text>} />;

	const entries: Entry[] = [];
	if (may(backupAccess.backup, backupAccess.read)) entries.push(...download);

	if (may(backupAccess.upload, backupAccess.check, backupAccess.restore)) {
		const busy = rs.phase !== 'idle';
		const checked = rs.checked;
		const said = checked && checkedText(checked.name, checked.info);
		const hostname = reset?.hostname;
		entries.push(
			{ key: 'rs-head', heading: BACKUP_WORDS.restore },
			{ key: 'rs-intro', note: { text: RESTORE_INTRO(), dim: true } },
			{
				key: 'rs-file', field: {
					field: { option: 'file', label: BACKUP_WORDS.backupFile, type: 'text', placeholder: '~/backup-router.tar.gz', help: RESTORE_FILE_HELP() },
					value: file, busy, set: v => {
						setFile(String(v));
						restore.clear();
					}, submit: tv => check(tv),
				},
			},
			{ key: 'rs-check', action: { label: checkButtonText(rs), disabled: busy || !file.trim(), run: () => check() } },
			...(rs.error ? [{ key: 'rs-error', note: { text: rs.error, color: 'red' } }] : []),
		);
		if (checked && said) {
			entries.push({ key: 'rs-said', note: { text: said.text, color: said.bad ? 'red' : undefined } }, ...archiveLines('rs', checked.info));
			if (!said.bad) {
				const q = restoreQuestion(checked.name, checked.info.files.length, checked.info.kept, checked.info.outside);
				entries.push(
					...nameLines('rs-name', hostname, restoreName, setRestoreName, { failed, busy, ascii }),
					{
						key: 'rs-go', action: {
							label: rs.phase === 'restoring' ? BACKUP_WORDS.restoring : BACKUP_WORDS.restoreButton, disabled: busy || !nameTyped(hostname, restoreName),
							run: () => {
								// what's asked about: this check, these files outside /etc
								const asked = restoreAsked(checked);
								askAbout(ask, q, () => void restore.restore(restoreName, hostname, asked));
							},
						},
					},
				);
			}
		}
	}

	entries.push(...reinstall.entries);

	if (mayKeep) {
		const canWrite = may(backupAccess.setKeep);
		entries.push({ key: 'k-head', heading: BACKUP_WORDS.keep }, { key: 'k-intro', note: { text: KEEP_INTRO(), dim: true } });
		if (ks.loadError) entries.push({ key: 'k-error', note: { text: t('sewr.tui.backup.r_to_retry', '{error} (r to retry)', { error: keepLoadErrorText(ks.loadError) }), color: 'red' } });
		else if (!ks.list) entries.push({ key: 'k-loading', note: { text: LOADING(), dim: true } });
		else {
			const v = keepView(ks);
			const check = keepLineCheck(ks.list.text);
			entries.push({
				key: 'k-list', field: {
					field: { option: 'keep', label: BACKUP_WORDS.keepFile, type: 'list', validate: check },
					value: keepLines(ks.text), readOnly: !canWrite, busy: ks.busy, set: l => keep.edit(keepText(Array.isArray(l) ? l : keepLines(String(l)))),
				},
			});
			if (v.tooLong) entries.push({ key: 'k-long', note: { text: keepTooLongText(), color: 'red' } });
			v.errors.slice(0, 5).forEach(x => entries.push({ key: `k-e${x.line}`, note: { text: t('sewr.core.common.line_error', 'Line {line}: {error}', { line: x.line, error: x.error }), color: 'red' } }));
			if (canWrite) {
				entries.push({
					key: 'k-save', action: { label: ks.busy ? BACKUP_WORDS.saving : BACKUP_WORDS.saveKeep, disabled: ks.busy || !v.dirty || !!v.errors.length || v.tooLong, run: () => void keep.save() },
				});
				if (v.dirty) entries.push({ key: 'k-undo', action: { label: BACKUP_WORDS.undoKeep, disabled: ks.busy, run: keep.undo } });
			}
		}
		if (ks.result) entries.push({ key: 'k-result', note: { text: ks.result.text, color: ks.result.ok ? undefined : 'red', dim: ks.result.ok } });
	}

	entries.push(...flash.entries);

	if (may(backupAccess.reset)) {
		entries.push({ key: 'x-head', heading: BACKUP_WORDS.reset });
		if (!reset) {
			if (failed) entries.push({ key: 'x-failed', note: { text: failed.denied ? confirmNameText(undefined, failed).error! : t('sewr.tui.backup.r_to_retry', '{error} (r to retry)', { error: resetInfoErrorText(failed.error) }), color: 'red' } });
			else entries.push({ key: 'x-loading', note: { text: LOADING(), dim: true } });
		} else if (!reset.supported) entries.push({ key: 'x-no', note: { text: RESET_UNSUPPORTED(), dim: true } });
		else {
			const q = resetQuestion(staged.count);
			entries.push(
				{ key: 'x-intro', note: { text: RESET_INTRO(), dim: true } },
				...nameLines('x-name', reset.hostname, resetName, setResetName, { busy: xs.busy, ascii }),
				{
					key: 'x-go', action: {
						label: xs.busy ? BACKUP_WORDS.resetting : BACKUP_WORDS.resetButton, disabled: xs.busy || !nameTyped(reset.hostname, resetName),
						run: () => askAbout(ask, q, () => void resetter.run(resetName, reset.hostname)),
					},
				},
			);
		}
		if (xs.error) entries.push({ key: 'x-error', note: { text: xs.error, color: 'red' } });
	} else if (may(backupAccess.resetInfo)) {
		// a session that may only look: whether the router can be reset, and why there's nothing to do
		entries.push({ key: 'x-head', heading: BACKUP_WORDS.reset });
		if (reset) entries.push({ key: 'x-state', note: { text: resetStateText(reset) } });
		if (!may(backupAccess.backup, backupAccess.read) && !may(backupAccess.upload, backupAccess.check, backupAccess.restore)) {
			entries.push({ key: 'x-read-only', note: { text: BACKUP_READ_ONLY(), dim: true } });
		}
	}

	if (reinstall.output) return <JobOutputLines job={reinstall.output.job} text={reinstall.output.text} width={width} height={height} onClose={reinstall.output.close} />;
	return <ItemsView entries={entries} width={width} height={height} keys={failed && !failed.denied || ks.loadError || reinstall.failed || flash.failed ? keyHint('r', t('sewr.tui.keys.hint.refresh', 'refresh')) : undefined} />;
}
