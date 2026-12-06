// Firmware: an image read from a local file a chunk at a time as it's
// uploaded (Cancel upload stops it, and so does leaving the page: the
// router's part is removed) and checked, its hashes (the
// file's, the router's, one pasted from the download page), keeping the
// settings, forcing an image that failed the checks (asked on its own,
// strongly), a backup offered first, and flashing with the router's name
// typed, asked strongly (the router checks the image once more). Then the
// page waits for the router through the reboot. With sewr-app-owut, the
// newer release its check found is offered too, by owut
// (firmware-owut.tsx), into the same wait. Core's controllers and words
// (views/firmware.ts, views/firmware-owut.ts), as on the web.

import {
	BACKUP_ELSEWHERE, backupAccess, lanWatch, loadUpgradeStatus, startedFromStatus, backupFirstText, CANT_KEEP, configButtonText, configCheckedText, configFileHelp, configNotes, DONT_POWER_OFF, earlierConfigText, earlierUploadText,
	FIRMWARE_INTRO, FIRMWARE_READ_ONLY, FIRMWARE_WORDS, firmwareAccess, firmwareChoice, firmwareError, firmwareFacts, type FirmwareInfo, FirmwareUpgrade, flashAsked, flashQuestion, FORCE_OFFER, FORCE_ON,
	forceQuestion, hashNote, imageHelp, imageNameHint, keepHelp, LOADING, loadFirmwareBoard, loadFirmwareInfo, mmss, nameTyped, NO_SYSUPGRADE, noPageAccessText, OTHER_ROUTER_NOTE, otherConfigText,
	otherUploadText, PACKAGES_HELP, pastedNote, type Started, testText, UNCHANGED_HELP, upgradeBack, upgradeNotes, upgradeSeenText, UpgradeWatch, UPGRADING_TITLE, uploadButtonText,
	uploadImageErrorText, USE_CONFIG_HELP, verdictText, waitingText, owutAccess, owutNeeds, OwutUpgrade, packagesAccess, errorText,
} from '@sewr/core';
import { Box } from 'ink';
import { Text, useGlyphs } from './ink-text.tsx';
import { basename } from 'node:path';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { archiveLines, nameLines, useDownloadLines } from './backup.tsx';
import { backupFile, imageFile, localPath } from './files.ts';
import { useAccess, useController, usePageLoad, useReloadWhenLive, useStore, useUnderWay } from './hooks.ts';
import { type Entry, ItemsView } from './items.tsx';
import { askAbout, keyHint, useKeys, usePageInput } from './keys.ts';
import { LoadFailed, toneColor, type ViewProps } from './parts.tsx';
import { G } from './glyphs.ts';
import { useOwutEntries, useOwutWatch } from './firmware-owut.tsx';
import { t } from '@sewr/core';

const CHECKS = [...Object.values(firmwareAccess), backupAccess.backup, backupAccess.read, ...owutNeeds];

export function FirmwareView(props: ViewProps) {
	const { ubus, onExpired, width, height } = props;
	const { known, may } = useAccess(ubus, CHECKS, onExpired);
	const mayInfo = known && may(firmwareAccess.info);
	const info = usePageLoad(() => loadFirmwareInfo(ubus), firmwareError, onExpired, [ubus], mayInfo);
	const board = usePageLoad(() => loadFirmwareBoard(ubus), firmwareError, onExpired, [ubus]);
	const f = useController(() => new FirmwareUpgrade(ubus), [ubus], { expired: () => onExpired(), changed: () => info.reload() });
	const s = useStore(f);
	// owut's upgrade: the session's job (or the page's own watch), and what it hands the wait
	const watch = useOwutWatch(ubus, onExpired, props.job?.watch);
	const versionNow = useRef('');
	const o = useController(() => new OwutUpgrade(ubus, watch, () => versionNow.current), [ubus, watch], { expired: () => onExpired() });
	const os = useStore(o);
	// an upgrade this page didn't start (opened while it runs): what the router says of it
	const upgradeStatus = usePageLoad(() => loadUpgradeStatus(ubus), firmwareError, onExpired, [ubus], !!info.data?.upgrading && !s.started && !os.started);
	const { ask } = useKeys();
	const staged = useStore(props.changes);
	const mayOwutUpgrade = known && may(owutAccess.upgrade, firmwareAccess.upgrade, packagesAccess.job);
	const owut = useOwutEntries({
		ubus, onExpired, watch, o, enabled: known && may(owutAccess.status), mayUpgrade: mayOwutUpgrade, mayStop: mayOwutUpgrade && may(packagesAccess.stop),
		staged: staged.count, ask, output: props.job?.output, query: props.query,
	});
	// back from an upgrade (signed in again): what the router has now, loaded again
	const [stale, setStale] = useState(false);
	useReloadWhenLive(() => stale, () => {
		setStale(false);
		void info.reload();
		void board.reload();
	});
	usePageInput(input => {
		if (input === 'r' && info.error) void info.reload();
	});

	const i = info.data;
	const version = board.data?.version ?? '';
	versionNow.current = version;
	// (the list from the start, while it loads too: its keys are taken from the first one)
	if (!i) {
		const status = known && !may(firmwareAccess.info) ? <Text wrap="wrap">{noPageAccessText({ acl: 'sewr-firmware' })}</Text>
			: info.error ? <LoadFailed text={t('sewr.tui.firmware.can_t_load_the_firmware', 'Can\'t load the firmware page: {error}', { error: info.error })} /> : <Text dimColor>{LOADING()}</Text>;
		return <ImageLines {...props} f={f} version={version} facts={[]} mayBackup={false} mayUpgrade={false} status={status} />;
	}
	if (s.started || os.started || i.upgrading) {
		// (the router's word first, where it can be had: what was kept, where it comes back)
		if (!s.started && !os.started && !upgradeStatus.data && !upgradeStatus.error) return <Text dimColor>{LOADING()}</Text>;
		return <Upgrading {...props} started={s.started ?? os.started ?? startedFromStatus(upgradeStatus.data, version)} onFailed={why => (!s.started && os.started ? o.gaveUp(why) : f.upgradeFailed(why))}
			onBack={m => {
				f.restarted();
				o.restarted();
				setStale(true);
				onExpired(m);
			}} />;
	}
	return <ImageLines {...props} f={f} info={i} version={version} facts={firmwareFacts(board.data, i)} refreshError={info.error} owut={owut}
		mayBackup={may(backupAccess.backup, backupAccess.read)} mayUpgrade={may(firmwareAccess.upload, firmwareAccess.check, firmwareAccess.upgrade)} width={width} height={height} />;
}

// --- the image

// info: the router's (none yet: status says why, in the lines' place)
// owut: the upgrade by owut's lines (sewr-app-owut), after the facts
function ImageLines({ ubus, onExpired, changes, host, f, info, version, facts, refreshError, mayBackup, mayUpgrade, width, height, status, owut = [] }: ViewProps & {
	f: FirmwareUpgrade; info?: FirmwareInfo; version: string; facts: ReturnType<typeof firmwareFacts>; refreshError?: string; mayBackup: boolean; mayUpgrade: boolean; status?: ReactNode;
	owut?: Entry[];
}) {
	const s = useStore(f);
	const staged = useStore(changes);
	const { ask } = useKeys();
	const { ascii } = useGlyphs();
	const [path, setPath] = useState('');
	// opening the file chosen (its size), before the controller has it
	const [problem, setProblem] = useState<string>();
	const [typed, setTyped] = useState('');
	// the page still there (it may go while the file is looked at: nothing sent then)
	const shown = useRef(true);
	useEffect(() => () => void (shown.current = false), []);
	const { phase, uploaded, checked, expected, keep, force, packages, unchanged, useConfig, config } = s;
	const [configPath, setConfigPath] = useState('');
	// quitting asks first, and cancels it (the router's part removed) before signing out
	const uploading = useRef<Promise<void>>(undefined);
	useUnderWay(phase === 'reading' || phase === 'uploading' ? t('sewr.tui.firmware.a_firmware_image_is_being', 'A firmware image is being uploaded')
		: config.phase === 'uploading' ? t('sewr.tui.firmware.a_settings_backup_is_being', 'A settings backup is being uploaded') : undefined, async () => {
		f.cancel();
		f.cancelConfig();
		await uploading.current;
	});
	const busy = phase !== 'idle' || config.phase !== 'idle';
	const c = firmwareChoice(s, info);
	const download = useDownloadLines({
		ubus, onExpired, hostname: info?.hostname ?? '', host, ...backupFirstText(c.choice.keep, useConfig && !!c.opts?.config),
	});
	// what the question asks about changed (an edit, a check that ended): it's taken back
	const askedKey = info ? JSON.stringify(flashAsked(s, info) ?? null) : '';
	const takeBack = useRef<() => void>(undefined);
	useEffect(() => {
		takeBack.current?.();
		takeBack.current = undefined;
	}, [askedKey]);
	if (!info) return <ItemsView entries={[]} width={width} height={height} status={status} />;

	// (text: the path as Enter ended it, before it's drawn)
	const send = async (text = path) => {
		if (busy || !text.trim()) return;
		setProblem(undefined);
		setTyped('');
		const to = localPath(text);
		let file;
		try {
			file = await imageFile(to);
		} catch (e) {
			return shown.current ? setProblem(uploadImageErrorText(errorText(e))) : undefined;
		}
		if (shown.current) await (uploading.current = f.upload(file, info));
	};
	const discard = () => {
		setTyped('');
		void f.discard(info.upload);
	};
	const flash = () => {
		const q = flashQuestion(s, info, staged.count, version);
		if (!q) return;
		// the strong warning (another router's settings) is part of what's asked, first
		takeBack.current = askAbout(ask, { ...q, detail: [...q.warn ?? [], q.detail].join(' ') }, () => {
			takeBack.current = undefined;
			void f.flash(typed, info, version, q.asked);
		});
	};
	const sendConfig = (text = configPath) => {
		if (busy || !text.trim()) return;
		void (uploading.current = f.uploadConfig(backupFile(localPath(text)), info));
	};

	// the settings backup flashed instead of keeping the settings: what it
	// does said strongly, then chosen, uploaded and checked (as the Backup
	// page's restore lists a backup), and what of it is another router's
	const configLines = (): Entry[] => {
		const out: Entry[] = [
			{ key: 'cf-head', heading: FIRMWARE_WORDS.configFile },
			{ key: 'cf-warn', note: { text: OTHER_ROUTER_NOTE(), color: 'yellow' } },
			{
				key: 'cf-file', field: {
					field: { option: 'config', label: FIRMWARE_WORDS.configFile, type: 'text', placeholder: '~/backup-router.tar.gz', help: configFileHelp(info) },
					value: configPath, busy, set: v => {
						setConfigPath(String(v));
						if (!busy && (config.uploaded || config.checked || config.error)) f.chooseConfig();
					}, submit: tv => sendConfig(tv),
				},
			},
		];
		if (info.config?.otherUpload && !config.uploaded) out.push({ key: 'cf-other', note: { text: otherConfigText(info.config.otherUploadSize), dim: true } });
		out.push({ key: 'cf-send', action: { label: configButtonText(config), disabled: busy || !configPath.trim(), run: () => sendConfig() } });
		if (config.phase === 'uploading') out.push({ key: 'cf-cancel', action: { label: FIRMWARE_WORDS.cancel, run: f.cancelConfig } });
		const earlier = info.config?.upload;
		if (!config.uploaded && !busy && earlier) {
			out.push(
				{ key: 'cf-earlier', note: { text: earlierConfigText(earlier) } },
				{ key: 'cf-earlier-check', action: { label: FIRMWARE_WORDS.checkEarlier, disabled: earlier.received !== earlier.size, run: () => void f.checkEarlierConfig(earlier) } },
				{ key: 'cf-earlier-remove', action: { label: FIRMWARE_WORDS.removeEarlier, run: () => void f.discardConfig(earlier) } },
			);
		}
		if (config.error) out.push({ key: 'cf-error', note: { text: config.error, color: 'red' } });
		if (config.uploaded && !config.checked && config.phase === 'idle') {
			out.push({ key: 'cf-again', action: { label: FIRMWARE_WORDS.checkAgain, disabled: busy, run: () => void f.checkConfig() } });
		}
		if (config.checked) {
			const said = configCheckedText(config.uploaded?.name ?? '', config.checked);
			out.push(
				{ key: 'cf-said', note: { text: said.text, color: said.bad ? 'red' : undefined } },
				...configNotes(config.checked, info.hostname).map((n, k): Entry => ({ key: `cf-note-${k}`, note: { text: n.text, color: n.warn ? 'yellow' : undefined, dim: !n.warn } })),
				...archiveLines('cf', config.checked),
			);
		}
		if (config.uploaded) out.push({ key: 'cf-remove', action: { label: FIRMWARE_WORDS.removeConfig, disabled: busy, run: () => void f.discardConfig() } });
		return out;
	};

	const entries: Entry[] = [
		...facts.map((x): Entry => ({
			key: `fact-${x.label}`, node: () => <Text wrap="truncate"><Text dimColor>{x.label.padEnd(10)}</Text>{x.value}{x.note && <Text dimColor> ({x.note})</Text>}</Text>,
		})),
		{ key: 'intro', note: { text: FIRMWARE_INTRO(), dim: true } },
	];
	if (refreshError) entries.push({ key: 'refresh', note: { text: t('sewr.tui.firmware.can_t_refresh_the_page', 'Can\'t refresh the page: {error} (r to retry)', { error: refreshError }), color: 'red' } });
	if (s.failure) entries.push({ key: 'failure', note: { text: t('sewr.core.common.upgrade_didnt_happen', 'The upgrade didn\'t happen: {failure}', { failure: s.failure }), color: 'red' } });
	entries.push(...owut);
	if (!info.supported) {
		entries.push({ key: 'unsupported', note: { text: NO_SYSUPGRADE(), color: 'red' } });
		return <ItemsView entries={entries} width={width} height={height} keys={refreshError ? keyHint('r', t('sewr.tui.keys.hint.refresh', 'refresh')) : undefined} />;
	}
	// a session that may only look: the facts, and why there's nothing to do
	if (!mayUpgrade) {
		entries.push({ key: 'read-only', note: { text: FIRMWARE_READ_ONLY(), dim: true } });
		return <ItemsView entries={entries} width={width} height={height} keys={refreshError ? keyHint('r', t('sewr.tui.keys.hint.refresh', 'refresh')) : undefined} />;
	}

	const hint = path.trim() ? imageNameHint(basename(localPath(path))) : undefined;
	entries.push(
		{ key: 'up-head', heading: FIRMWARE_WORDS.heading },
		{
			key: 'up-file', field: {
				field: { option: 'image', label: FIRMWARE_WORDS.image, type: 'text', placeholder: `~/openwrt-${G.ellipsis}-sysupgrade.bin`, help: imageHelp(info.max) },
				value: path, busy, hint, set: v => {
					setPath(String(v));
					// another file: the one checked (and its Upgrade) goes
					if (!busy && (s.uploaded || s.checked)) f.choose();
					setProblem(undefined);
				}, submit: tv => void send(tv),
			},
		},
	);
	if (info.otherUpload && !uploaded) entries.push({ key: 'other', note: { text: otherUploadText(info.otherUploadSize), dim: true } });
	entries.push({ key: 'up-send', action: { label: uploadButtonText(s), disabled: busy || !path.trim(), run: () => void send() } });
	if (phase === 'uploading') entries.push({ key: 'up-cancel', action: { label: FIRMWARE_WORDS.cancel, run: f.cancel } });
	if (!uploaded && !busy && info.upload) {
		const earlier = info.upload;
		entries.push(
			{ key: 'earlier', note: { text: earlierUploadText(earlier) } },
			{ key: 'earlier-check', action: { label: FIRMWARE_WORDS.checkEarlier, disabled: earlier.received !== earlier.size, run: () => void f.checkEarlier(earlier) } },
			{ key: 'earlier-remove', action: { label: FIRMWARE_WORDS.removeEarlier, run: discard } },
		);
	}
	const error = problem ?? s.error;
	// with a check, said by Upgrade (where it was pressed)
	if (error && !checked) entries.push({ key: 'error', note: { text: error, color: 'red' } });
	if (uploaded && !checked && !busy) {
		entries.push(
			{ key: 'again', action: { label: FIRMWARE_WORDS.checkAgain, run: () => void f.check() } },
			{ key: 'remove-unchecked', action: { label: FIRMWARE_WORDS.remove, run: discard } },
		);
	}

	if (uploaded && checked) {
		const verdict = verdictText(uploaded.name, checked);
		const sum = hashNote(uploaded, c.transferBad);
		const pasted = pastedNote(expected, c);
		entries.push(
			{ key: 'verdict', note: { text: verdict.text, color: verdict.bad ? 'red' : 'green' } },
			...checked.tests.map((tv): Entry => ({ key: `test-${tv.name}`, node: () => <Text wrap="truncate" color={tv.passed ? undefined : 'red'}>  {testText(tv)}</Text> })),
		);
		if (checked.messages) {
			entries.push({
				key: 'printed', row: {
					line: on => <Text inverse={on}>{FIRMWARE_WORDS.failedPrinted}</Text>,
					lines: checked.messages.replace(/\n$/, '').split('\n').map(l => <Text wrap="truncate">{l || ' '}</Text>),
					open: !checked.valid || undefined,
				},
			});
		}
		entries.push(
			{ key: 'sha', node: () => <Text wrap="truncate"><Text dimColor>{'SHA-256'.padEnd(10)}</Text>{checked.sha256}</Text> },
			{ key: 'sha-note', note: { text: sum.text, color: toneColor(sum.tone === 'off' ? undefined : sum.tone), dim: sum.tone === 'off' } },
			...(checked.md5 ? [{ key: 'md5', node: () => <Text wrap="truncate"><Text dimColor>{'MD5'.padEnd(10)}</Text>{checked.md5}</Text> }] : []),
			{
				key: 'expected', field: {
					field: { option: 'expected', label: t('sewr.tui.firmware.expected_sha256', 'Download page\'s SHA-256'), type: 'text', placeholder: FIRMWARE_WORDS.expectedPlaceholder, help: FIRMWARE_WORDS.expected },
					value: expected, busy, set: v => f.setExpected(String(v)),
					...(pasted ? pasted.bad ? { error: pasted.text } : { hint: pasted.text } : {}),
				},
			},
		);
		const { opts } = c;
		if (opts?.blocked) {
			if (error) entries.push({ key: 'error', note: { text: error, color: 'red' } });
			entries.push({ key: 'remove-blocked', action: { label: FIRMWARE_WORDS.remove, disabled: busy, run: discard } });
		}
		else {
			const flag = (key: string, label: string, on: boolean, set: (on: boolean) => void, help: string): Entry[] => [
				{ key, field: { field: { option: key, label, type: 'flag' }, value: on ? '1' : '0', busy, set: v => set(v === '1') } },
				{ key: `${key}-help`, note: { text: help, dim: true } },
			];
			if (opts?.keep) {
				entries.push({
					key: 'keep', field: {
						field: { option: 'keep', label: FIRMWARE_WORDS.keep, type: 'flag' }, value: keep ? '1' : '0', busy,
						set: v => f.setKeep(v === '1'),
					},
				});
				if (!useConfig) entries.push({ key: 'keep-help', note: { text: keepHelp(keep), dim: true } });
				if (keep && opts.packages) entries.push(...flag('packages', FIRMWARE_WORDS.packages, packages, f.setPackages, PACKAGES_HELP()));
				if (keep && opts.unchanged) entries.push(...flag('unchanged', FIRMWARE_WORDS.unchanged, unchanged, f.setUnchanged, UNCHANGED_HELP()));
				if (opts.config) entries.push(...flag('use-config', FIRMWARE_WORDS.useConfig, useConfig, f.setUseConfig, USE_CONFIG_HELP()));
			} else entries.push({ key: 'cant-keep', note: { text: CANT_KEEP(), color: 'yellow' } });
			if (opts?.force) {
				if (force) entries.push({ key: 'force-on', note: { text: FORCE_ON(), color: 'yellow' } }, { key: 'force-off', action: { label: FIRMWARE_WORDS.forceOff, run: f.forceOff } });
				else {
					entries.push({ key: 'force-offer', note: { text: FORCE_OFFER(), dim: true } }, {
						key: 'force', action: { label: FIRMWARE_WORDS.force, disabled: busy, run: () => askAbout(ask, forceQuestion(c.failedTests), f.allowForce) },
					});
				}
			}
			if (opts?.config && useConfig) entries.push(...configLines());
			if (mayBackup) entries.push(...download);
			else entries.push({ key: 'no-backup', note: { text: BACKUP_ELSEWHERE().join(''), dim: true } });
			const waiting = waitingText(c);
			if (waiting) entries.push({ key: 'waiting', note: { text: waiting, color: 'yellow' } });
			if (error) entries.push({ key: 'error', note: { text: error, color: 'red' } });
			entries.push(
				{ key: 'up-confirm', heading: FIRMWARE_WORDS.flash },
				...nameLines('up-name', info.hostname, typed, setTyped, { busy, ascii }),
				{
					key: 'upgrade', action: {
						label: phase === 'starting' ? FIRMWARE_WORDS.starting : FIRMWARE_WORDS.upgrade, disabled: busy || c.blocked || !nameTyped(info.hostname, typed), run: flash,
					},
				},
				{ key: 'remove', action: { label: FIRMWARE_WORDS.remove, disabled: busy, run: discard } },
			);
		}
	}
	return <ItemsView entries={entries} width={width} height={height} keys={refreshError ? keyHint('r', t('sewr.tui.keys.hint.refresh', 'refresh')) : undefined} />;
}

// --- while the router upgrades

// whether anything answers at url within ms (any HTTP answer counts)
// (a redirect too)
const answers = (url: string, ms: number) => fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(ms) }).then(r => (void r.body?.cancel(), true), () => false);

function Upgrading({ ubus, client, host, started, onFailed, onBack }: ViewProps & { started: Started; onFailed: (why: string) => void; onBack: (message?: string) => void }) {
	// the version before read as it is by then (the board may load after the watch starts)
	const latest = useRef(started);
	latest.current = started;
	// a settings backup's LAN address, where it isn't this one: watched too
	const { at, watched } = lanWatch(started, host);
	const w = useController(() => new UpgradeWatch(ubus, () => latest.current, client, undefined, at && watched ? { elsewhere: { url: at, probe: answers } } : {}), [ubus, at, watched], { expired: onBack, failed: onFailed });
	const s = useStore(w);
	const back = upgradeBack(s.seen);
	return (
		<Box flexDirection="column">
			<Text bold color="blue">{UPGRADING_TITLE()}</Text>
			<Text wrap="wrap">
				{!back && <Text bold color="yellow">{DONT_POWER_OFF()} </Text>}
				{upgradeSeenText(s.seen, client, at)} <Text dimColor>({mmss(s.elapsed)})</Text>
			</Text>
			{upgradeNotes(s, started, client, at, watched).map(n => <Text key={n.text} wrap="wrap" color={n.warn ? 'yellow' : undefined} dimColor={!n.warn}>{n.text}</Text>)}
		</Box>
	);
}
