// History: the applies the router recorded (made and kept through sewr),
// newest first, each with when, who and from where, and its changes
// (secret values as ••••) under a disclosure. "Undo this apply" stages its
// reverse at once, for the bar to apply as any change; where it can't be
// put back exactly it's refused, with what's in the way listed, and one
// that can never be undone says why instead of offering it. Values wait
// for the extensions' list, which marks a package's secret fields. What it
// says and does are core's (views/history.ts), as in the terminal.

import { CANT_UNDO, HISTORY_MASKED, HISTORY_NOTE, historyKeepText, historyLoadErrorText, HistoryPage, NO_HISTORY, pageTitle, t, UNDO, UNDO_HELP, UNDOING } from '@sewr/core';
import { useEffect } from 'preact/hooks';
import type { ScreenProps } from '../pages.ts';
import { PagePending } from '../parts.tsx';
import { useController, useStore } from '../hooks.ts';

export default function HistoryScreen({ ubus, onExpired, changes, snapshots, writable, ext }: ScreenProps) {
	const page = useController(() => new HistoryPage(ubus, changes, snapshots), [ubus, changes, snapshots], { expired: onExpired });
	const { history, loadError, loading, undoing, result, secrets } = useStore(page);
	// the bar's state: no undo while an apply or a save is under way
	useStore(changes);
	useEffect(() => void page.load(), [page]);
	useEffect(() => void page.settleSecrets(ext.list, ext.files), [page, ext.list]);

	if (loadError && !history) return <main class="page"><p class="error" data-state="bad" role="alert">{historyLoadErrorText(loadError)} <button class="link" onClick={() => void page.load()}>{t('sewr.core.common.retry', 'Retry')}</button></p></main>;
	// the extensions' list marks their secret fields: no values before it
	// (unknown: every value masked)
	if (!history || secrets === 'waiting') return <PagePending title={pageTitle('/history')} />;
	const rows = page.rows();
	return (
		<main class="page">
			<section class="card">
				<h2>{pageTitle('/history')}</h2>
				{HISTORY_NOTE() && <p class="muted">{HISTORY_NOTE()}</p>}
				{secrets === 'masked' && <p class="notice" data-state="warn">{HISTORY_MASKED()}</p>}
				{loadError && <p class="error" data-state="bad" role="alert">{historyLoadErrorText(loadError)}</p>}
				{!rows.length ? <p class="muted" data-state="empty">{NO_HISTORY()}</p>
					: <ul class="items" aria-label={t('sewr.web.screens.history.applies_newest_first', 'Applies, newest first')}>
						{rows.map(r => (
							<li key={r.id} data-state={r.unreadable ? 'bad' : undefined}>
								<div class="item-head">
									<strong class={r.unreadable ? 'error' : undefined}>{r.unreadable ? `✗ ${r.heading}` : r.heading}</strong>
									{writable && !r.unreadable && !r.blocked && <div class="item-actions">
										{/* the one staging stays enabled (aria-disabled), so focus stays on it */}
										<button type="button" class="link" disabled={!page.ready && undoing !== r.id} aria-disabled={undoing === r.id || undefined}
											title={UNDO_HELP()} aria-label={undoing === r.id ? t('sewr.web.screens.history.the_apply_of', '{undoing} (the apply of {heading})', { undoing: UNDOING(), heading: r.heading }) : t('sewr.web.screens.history.of', '{undo} (of {heading})', { undo: UNDO(), heading: r.heading })}
											onClick={() => void page.undo(r.id)}>{undoing === r.id ? UNDOING() : UNDO()}</button>
									</div>}
								</div>
								{r.summary && (r.lines.length
									? <details>
										<summary class="muted small">{r.summary}</summary>
										<ul class="mono small history-lines">{r.lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
									</details>
									: <span class="muted small">{r.summary}</span>)}
								{r.blocked && <p class="muted small">{CANT_UNDO()} {r.blocked}</p>}
								{result?.id === r.id && <div class={result.ok ? 'muted' : 'error'} data-state={result.ok ? 'ok' : 'bad'} role={result.ok ? 'status' : 'alert'}>
									<p>{result.text}</p>
									{result.lines && <ul class="small">{result.lines.map((l, i) => <li key={i}>{l}</li>)}</ul>}
								</div>}
							</li>
						))}
					</ul>}
				<p class="muted small">{historyKeepText(history.keep)}</p>
				<div class="actions">
					<button type="button" class="secondary" disabled={loading} onClick={() => void page.load()}>{t('sewr.core.common.reload', 'Reload')}</button>
				</div>
			</section>
		</main>
	);
}
