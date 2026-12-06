// The Packages page's parts beyond its lists, as entries: apk's options,
// a package's details, an uploaded .apk (a local path, read a chunk at a
// time as for firmware) and the feeds files (each a list of lines). What
// they say and do is core's (views/packages.ts), as on the web.

import {
	type Client, DETAILS_WORDS, detailLines, detailsErrorText, earlierPackageText, FEED_WORDS, feedLabel, FEEDS_INTRO, FEEDS_TITLE, FeedsEditor, feedsLoadErrorText,
	feedLineError, feedTooLongText, feedView, filesNote, loadPackageUploadInfo, OPTION_WORDS, OPTIONS_NOTE, OPTIONS_TITLE, otherText, type PackageActions,
	type PackageDetails, packageActionQuestion, packageError, PackageUpload, packageUploadButtonText, type PageOptions, UPLOAD_INTRO, UPLOAD_TITLE, UPLOAD_WORDS,
	uploadFacts, uploadVerdictText, type Ubus, errorText, type JobWatch, URL_WORDS, packageUrlShown, downloadQuestion, FETCH_KEY, FETCHING_NOTE,
	listedText, afterTranslationsText, AFTER_WORDS, TRANSLATIONS_KEY, listedByName, uploadWaits,
} from '@sewr/core';
import { useEffect, useRef, useState } from 'react';
import { Text } from './ink-text.tsx';
import { imageFile, localPath } from './files.ts';
import { useController, usePageLoad, useStore, useUnderWay } from './hooks.ts';
import type { Entry } from './items.tsx';
import { askAbout, type Question, useTakeBack } from './keys.ts';
import { G } from './glyphs.ts';
import { t } from '@sewr/core';

const FILES_SHOWN = 40;

export function optionEntries(actions: PackageActions, options: PageOptions, busy: boolean): Entry[] {
	return [
		{ key: 'o-h', heading: OPTIONS_TITLE() }, { key: 'o-note', note: { text: OPTIONS_NOTE(), dim: true } },
		...(['simulate', 'overwrite', 'dependents'] as const).map((k): Entry => ({
			key: `o-${k}`, field: {
				field: { option: k, label: OPTION_WORDS[k], type: 'flag' }, value: options[k] ? '1' : '0', readOnly: busy, set: v => actions.setOption(k, v === '1'),
			},
		})),
	];
}

// a package's details as lines under its row (prefix: the row's key)
export function detailEntries(prefix: string, s: PackageDetails['state']): Entry[] {
	if (s.loading) return [{ key: `${prefix}-d-loading`, note: { text: `  ${DETAILS_WORDS.loading}`, dim: true } }];
	if (s.error) return [{ key: `${prefix}-d-error`, note: { text: `  ${detailsErrorText(s.error)}`, color: 'red' } }];
	if (s.info === null) return [{ key: `${prefix}-d-none`, note: { text: `  ${DETAILS_WORDS.notFound}`, dim: true } }];
	const info = s.info;
	if (!info) return [];
	const note = filesNote(info);
	const files = info.files ?? [];
	return [
		...detailLines(info).map((l): Entry => ({
			key: `${prefix}-d-${l.label}`, node: () => <Text wrap="truncate">  <Text dimColor>{l.label.padEnd(22)}</Text>{l.text}</Text>,
		})),
		...(files.length ? [{ key: `${prefix}-d-files`, node: () => <Text dimColor>  {DETAILS_WORDS.files} ({info.filesCount ?? files.length})</Text> } as Entry] : []),
		...files.slice(0, FILES_SHOWN).map((f, i): Entry => ({ key: `${prefix}-d-f${i}`, node: () => <Text wrap="truncate">    {f}</Text> })),
		...(files.length > FILES_SHOWN ? [{ key: `${prefix}-d-fmore`, note: { text: `    ${t('sewr.tui.packages-extras.more', '{ellipsis} {count} more', { ellipsis: G.ellipsis, count: files.length - FILES_SHOWN })}`, dim: true } } as Entry] : []),
		...(note ? [{ key: `${prefix}-d-note`, note: { text: `  ${note}`, dim: true } } as Entry] : []),
	];
}

// byName: the page's row to install a package by name (the lists have the upload's)
export function useUploadEntries({ ubus, onExpired, actions, client, busy: jobBusy, mayUntrusted, enabled, ask, watch, byName }: {
	ubus: Ubus; onExpired: (m?: string) => void; actions: PackageActions; client: Client; busy: boolean; mayUntrusted: boolean; enabled: boolean;
	ask: (q: Question) => () => void; watch: JobWatch; byName: (p: { name: string; version: string }) => Entry[];
}): Entry[] {
	const info = usePageLoad(() => (enabled ? loadPackageUploadInfo(ubus) : Promise.resolve(undefined)), packageError, onExpired, [ubus, enabled]);
	const up = useController(() => new PackageUpload(ubus, undefined, watch), [ubus, watch], { expired: onExpired, changed: () => void info.reload() });
	const s = useStore(up);
	const { starting, error: actError } = useStore(actions);
	const { job } = useStore(watch);
	const [path, setPath] = useState('');
	const [url, setUrl] = useState('');
	const [urlTouched, setUrlTouched] = useState(false);
	// the http question, taken back once the URL it asked about is edited
	const askDownload = useTakeBack(ask, key => key === url.trim());
	const [problem, setProblem] = useState<string>();
	const shown = useRef(true);
	useEffect(() => () => void (shown.current = false), []);
	const uploading = useRef<Promise<void>>(undefined);
	useUnderWay(s.phase === 'reading' || s.phase === 'uploading' ? t('sewr.tui.packages-extras.a_package_is_being_uploaded', 'A package is being uploaded') : undefined, async () => {
		up.cancel();
		await uploading.current;
	});
	if (!enabled) return [];
	const entries: Entry[] = [{ key: 'upl-h', heading: UPLOAD_TITLE() }, { key: 'upl-intro', note: { text: UPLOAD_INTRO(), dim: true } }];
	const i = info.data;
	if (!i) {
		entries.push({ key: 'upl-loading', note: { text: info.error ? info.error : G.ellipsis, color: info.error ? 'red' : undefined, dim: !info.error } });
		return entries;
	}
	const { phase, uploaded, checked, untrusted, error } = s;
	const busy = phase !== 'idle';
	const send = async (text = path) => {
		if (busy || !text.trim() || uploadWaits(job)) return;
		setProblem(undefined);
		let file;
		try {
			file = await imageFile(localPath(text));
		} catch (e) {
			return shown.current ? setProblem(t('sewr.tui.packages-extras.couldn_t_upload_the_package', 'Couldn\'t upload the package: {error}', { error: errorText(e) })) : undefined;
		}
		if (shown.current) await (uploading.current = up.upload(file, i));
	};
	entries.push({
		key: 'upl-file', field: {
			field: { option: 'package', label: UPLOAD_WORDS.file, type: 'text', placeholder: '~/foo_1.0-r1.apk' }, value: path, busy,
			set: v => {
				setPath(String(v));
				if (!busy && (s.uploaded || s.checked)) up.choose();
				setProblem(undefined);
			}, submit: tv => void send(tv),
		},
	});
	if (i.otherUpload && !uploaded) entries.push({ key: 'upl-other', note: { text: otherText('package', i.otherUploadSize), dim: true } });
	const waits = uploadWaits(job);
	entries.push({ key: 'upl-send', action: { label: packageUploadButtonText(s), disabled: busy || !path.trim() || !!waits, run: () => void send() } });
	if (waits) entries.push({ key: 'upl-waits', note: { text: waits, dim: true } });
	if (phase === 'uploading') entries.push({ key: 'upl-cancel', action: { label: UPLOAD_WORDS.cancel, run: up.cancel } });
	// or from a URL: an http one asked first (only its yes, for that URL, downloads)
	const downloading = !!s.fetching || starting === FETCH_KEY;
	const fetchUrl = (typed = url) => {
		setUrlTouched(true);
		if (packageUrlShown(typed, true) || busy || jobBusy || downloading) return;
		const q = downloadQuestion(typed);
		if (!q) return void up.download(actions, typed);
		askDownload(q.url, q, () => void up.download(actions, typed, q.url));
	};
	entries.push({
		key: 'upl-url', field: {
			field: { option: 'url', label: URL_WORDS.url, type: 'text', placeholder: URL_WORDS.placeholder }, value: url, busy: downloading,
			error: packageUrlShown(url, urlTouched), set: v => setUrl(String(v)), leave: () => setUrlTouched(true), submit: tv => fetchUrl(tv),
		},
	});
	entries.push({
		key: 'upl-download', action: {
			label: downloading ? URL_WORDS.downloading : `${URL_WORDS.download}${downloadQuestion(url) ? G.ellipsis : ''}`,
			disabled: busy || jobBusy || downloading || !url.trim(), run: () => fetchUrl(),
		},
	});
	if (s.fetching) entries.push({ key: 'upl-fetching', note: { text: FETCHING_NOTE(), dim: true } });
	if (actError?.key === FETCH_KEY) entries.push({ key: 'upl-fetch-error', note: { text: actError.text, color: 'red' } });
	if (!uploaded && !busy && i.upload) {
		const earlier = i.upload;
		entries.push(
			{ key: 'upl-earlier', note: { text: earlierPackageText(earlier) } },
			{ key: 'upl-earlier-check', action: { label: UPLOAD_WORDS.checkEarlier, disabled: earlier.received !== earlier.size, run: () => void up.checkEarlier(earlier) } },
			{ key: 'upl-earlier-remove', action: { label: UPLOAD_WORDS.remove, run: () => void up.discard(earlier) } },
		);
	}
	for (const [k, tv] of [['problem', problem], ['error', error]] as const) if (tv) entries.push({ key: `up-${k}`, note: { text: tv, color: 'red' } });
	if (uploaded && checked) {
		const v = uploadVerdictText(checked, uploaded.name);
		entries.push({ key: 'upl-verdict', note: { text: v.text, color: v.tone === 'bad' ? 'red' : v.tone === 'warn' ? 'yellow' : undefined } });
		uploadFacts(checked, uploaded.localHash).forEach(f => entries.push({
			key: `up-f-${f.label}`, node: () => <Text wrap="truncate"><Text dimColor>{f.label.padEnd(14)}</Text><Text color={f.bad ? 'red' : undefined}>{f.text}</Text></Text>,
		}));
		if (checked.valid && !checked.trusted && mayUntrusted) entries.push({
			key: 'upl-untrusted', field: {
				field: { option: 'untrusted', label: UPLOAD_WORDS.untrusted, type: 'flag' }, value: untrusted ? '1' : '0', readOnly: busy || jobBusy,
				set: x => up.allowUntrusted(x === '1'),
			},
		});
		const listed = listedText(checked);
		if (listed) entries.push({ key: 'upl-listed', note: { text: listed, color: 'yellow' } });
		const named = listedByName(checked);
		if (named) entries.push(...byName(named));
		const blocked = up.blocked(mayUntrusted);
		if (blocked) entries.push({ key: 'upl-blocked', note: { text: blocked, dim: true } });
		const opts = actions.options('install_file', up.installOptions());
		entries.push({
			key: 'upl-install', action: {
				label: opts.simulate ? UPLOAD_WORDS.simulate : UPLOAD_WORDS.install, disabled: !!blocked || jobBusy,
				run: () => {
					const q = packageActionQuestion('install_file', checked.package?.name ?? uploaded.name, client, { opts });
					if (!q) return void up.install(actions, mayUntrusted);
					askAbout(ask, q, () => void up.install(actions, mayUntrusted));
				},
			},
		}, { key: 'upl-remove', action: { label: UPLOAD_WORDS.remove, disabled: busy, run: () => void up.discard() } });
	}
	// a LuCI package installed from the file: its translations, a second install
	const after = s.after;
	if (after && !after.job) {
		if (!after.install && !after.error) entries.push({ key: 'upl-after-loading', note: { text: AFTER_WORDS.loading, dim: true } });
		if (after.error) entries.push({ key: 'upl-after-error', note: { text: after.error, color: 'red' } });
		if (after.install) entries.push(
			{ key: 'upl-after', note: { text: afterTranslationsText(after.name, after.install) } },
			{ key: 'upl-after-install', action: { label: AFTER_WORDS.install(after.install.length, !!actions.options('install').simulate), disabled: jobBusy, run: () => void up.installTranslations(actions) } },
		);
		if (after.install || after.error) entries.push({ key: 'upl-after-skip', action: { label: AFTER_WORDS.skip, run: up.skipTranslations } });
		if (actError?.key === TRANSLATIONS_KEY) entries.push({ key: 'upl-after-fail', note: { text: actError.text, color: 'red' } });
	}
	return entries;
}

const lines = (text: string) => text.split('\n').filter(l => l !== '');
const joined = (l: string[]) => (l.length ? `${l.join('\n')}\n` : '');

export function useFeedEntries({ ubus, onExpired, enabled, canWrite }: { ubus: Ubus; onExpired: (m?: string) => void; enabled: boolean; canWrite: boolean }): Entry[] {
	const e = useController(() => new FeedsEditor(ubus), [ubus], { expired: onExpired });
	const s = useStore(e);
	useEffect(() => {
		if (enabled) void e.load();
	}, [e, enabled]);
	if (!enabled) return [];
	const entries: Entry[] = [{ key: 'fd-h', heading: FEEDS_TITLE() }, { key: 'fd-intro', note: { text: FEEDS_INTRO(), dim: true } }];
	if (s.loadError) return [...entries, { key: 'fd-error', note: { text: feedsLoadErrorText(s.loadError), color: 'red' } }];
	if (!s.files) return [...entries, { key: 'fd-loading', note: { text: G.ellipsis, dim: true } }];
	for (const f of s.files) {
		if (f.unreadable) {
			entries.push({ key: `fd-${f.id}`, note: { text: t('sewr.core.common.cant_read_path', 'Can\'t read {path}.', { path: f.path }), color: 'red' } });
			continue;
		}
		const text = e.text(f.id), v = feedView(f, text);
		const had = new Set(f.text.split('\n'));
		entries.push({
			key: `fd-${f.id}`, field: {
				field: { option: f.id, label: feedLabel(f), type: 'list', validate: (l: string) => (had.has(l) ? undefined : feedLineError(l)) },
				value: lines(text), readOnly: !canWrite, busy: s.busy === f.id, set: l => e.edit(f.id, joined(Array.isArray(l) ? l : lines(String(l)))),
			},
		});
		if (v.tooLong) entries.push({ key: `fd-${f.id}-long`, note: { text: feedTooLongText(), color: 'red' } });
		v.errors.slice(0, 5).forEach(x => entries.push({ key: `fd-${f.id}-e${x.line}`, note: { text: t('sewr.core.common.line_error', 'Line {line}: {error}', { line: x.line, error: x.error }), color: 'red' } }));
		if (canWrite) {
			entries.push({
				key: `fd-${f.id}-save`, action: {
					label: `${s.busy === f.id ? FEED_WORDS.saving : FEED_WORDS.save} ${feedLabel(f)}`, disabled: !!s.busy || !v.dirty || !!v.errors.length || v.tooLong,
					run: () => void e.save(f.id),
				},
			});
			if (v.dirty) entries.push({ key: `fd-${f.id}-undo`, action: { label: FEED_WORDS.undo, disabled: !!s.busy, run: () => e.undo(f.id) } });
		}
		const r = s.results[f.id];
		if (r) entries.push({ key: `fd-${f.id}-r`, note: { text: r.text, color: r.ok ? undefined : 'red', dim: r.ok } });
	}
	return entries;
}
