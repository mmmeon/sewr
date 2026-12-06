// Downloading a configuration backup (the Backup page's first card, and
// the Firmware page's offer before an upgrade), and the list of files an
// archive holds. Core's controller and words (views/backup.ts); the
// backup is saved as a download.

import {
	type ArchiveInfo, BACKUP_WORDS, BackupDownload, backupFileName, DOWNLOAD_INTRO, downloadButtonText, entryText, filesText, keptText, downloadNotice, outsideListText, outsideRows,
	PACKAGE_LIST_NOTE, packageListText, savedText, type Ubus,
} from '@sewr/core';
import { useId } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { useController, useStore } from './hooks.ts';
import { saveFile } from './save-file.ts';
import { t } from '@sewr/core';

// title: the card's heading; intro: what's said under it (the Backup
// page's text by default); bare: a part of another card, not one itself;
// packages: the installed packages' list offered (the Backup page's)
export function DownloadCard({ ubus, onExpired, hostname, title = BACKUP_WORDS.download, intro, bare, packages }: {
	ubus: Ubus; onExpired: (message?: string) => void; hostname: string; title?: string; intro?: ComponentChildren; bare?: boolean; packages?: boolean;
}) {
	const id = useId();
	const d = useController(() => new BackupDownload(ubus), [ubus], { expired: () => onExpired() });
	const s = useStore(d);
	const Wrap = bare ? 'div' : 'section';
	const run = () => d.run(bytes => {
		const name = backupFileName(hostname || location.hostname);
		saveFile(name, bytes, 'application/gzip');
		return name;
	});

	return (
		<Wrap class={bare ? 'card-part' : 'card'}>
			{bare ? <h3>{title}</h3> : <h2>{title}</h2>}
			{intro ?? <p class="muted">{DOWNLOAD_INTRO()}</p>}
			{packages && <div class="field field-flag">
				<label>
					<input type="checkbox" checked={s.packages} disabled={s.phase !== 'idle'} aria-describedby={`${id}-packages`} onChange={e => d.setPackages((e.target as HTMLInputElement).checked)} />
					{BACKUP_WORDS.packages}
				</label>
				<p id={`${id}-packages`} class="help muted">{PACKAGE_LIST_NOTE()}</p>
			</div>}
			<div class="actions">
				<button type="button" disabled={s.phase !== 'idle'} onClick={() => void run()}>{downloadButtonText(s)}</button>
			</div>
			{s.error && <p class="error" data-state="bad" role="alert">{s.error}</p>}
			{s.done && <div role="status">
				<p>{savedText(s.done.name, s.done.backup)}</p>
				{downloadNotice(s.done.backup.info) && <p class="notice" data-state="warn">{downloadNotice(s.done.backup.info)}</p>}
				<FileList info={s.done.backup.info} />
			</div>}
		</Wrap>
	);
}

export function FileList({ info }: { info: ArchiveInfo }) {
	return <>
		{info.packages && <p class="muted">{packageListText(info)}</p>}
		{info.kept.length > 0 && <p class="notice" data-state="warn">{keptText(info.kept)}</p>}
		{info.outside.length > 0 && <>
			<p class="notice" data-state="warn">{outsideListText(info.outside.length)}</p>
			<ul class="file-list" aria-label={t('sewr.web.backup-download.outside_files', 'Files outside /etc')}>
				{outsideRows(info.outside).map(o => <li key={o.key}><span class="mono">{o.path}</span> <span class="muted small">{o.note}</span></li>)}
			</ul>
		</>}
		{info.rejected.length > 0 && <ul class="file-list" aria-label={t('sewr.web.backup-download.refused_entries', 'Refused entries')}>
			{info.rejected.map(f => <li key={`r-${f.path}`}><span class="mono">{f.path}</span> <span class="error" data-state="bad">{f.why}</span></li>)}
		</ul>}
		{info.files.length > 0 && <details>
			<summary>{filesText(info.files.length)}</summary>
			<ul class="file-list">
				{info.files.map(f => (
					<li key={f.path}>
						<span class="mono">/{f.path}</span>{' '}
						<span class="muted small">{entryText(f)}</span>
					</li>
				))}
			</ul>
		</details>}
	</>;
}
