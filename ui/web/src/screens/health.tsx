// Health: what sewr can tell for certain is wrong with the router as it
// is now, problems first, each saying why it matters, with a link to the
// page it's set on (where the session may open it). "Stage fix" where
// the fix is certainly safe now (the bar applies it, as any change);
// where it isn't, why not and what it would stage. A login that may not
// stage sees the findings only. What came of a fix takes the focus. What
// it says and does are core's (views/health-page.ts), as in the
// terminal; it reads the router again once an apply has ended.

import {
	CHECK_AGAIN, CHECKING, FIX_STAGED, HEALTH_COUNT_NOTE, HEALTH_NOTE, healthLoadErrorText, HealthPage, NO_FINDINGS, NO_FIX, pageTitle, SEVERITY_SAID, STAGE_FIX, stagesText,
	STAGING_FIX, WOULD_STAGE,
} from '@sewr/core';
import { useEffect, useRef } from 'preact/hooks';
import type { ScreenProps } from '../pages.ts';
import { PagePending } from '../parts.tsx';
import { useController, useStore } from '../hooks.ts';
import { t } from '@sewr/core';

export default function HealthScreen({ ubus, onExpired, changes, snapshots, writable, ext, allowed }: ScreenProps) {
	const page = useController(() => new HealthPage(ubus, ext.access, changes, snapshots), [ubus, ext.access, changes, snapshots], { expired: onExpired });
	const { load, loadError, loading, staging, result, stale } = useStore(page);
	// the bar's state: no fix while an apply or a save is under way
	useStore(changes);
	useEffect(() => void page.load(), [page]);
	// what came of a fix takes the focus (its button may be gone)
	const said = useRef<HTMLParagraphElement>(null);
	const acted = useRef(false);
	useEffect(() => {
		if (!acted.current || staging) return;
		acted.current = false;
		said.current?.focus();
	}, [staging]);

	if (loadError && !load) return <main class="page"><p class="error" data-state="bad" role="alert">{healthLoadErrorText(loadError)} <button class="link" onClick={() => void page.load()}>{t('sewr.core.common.retry', 'Retry')}</button></p></main>;
	if (!load) return <PagePending title={pageTitle('/health')} />;
	const rows = page.rows(writable, p => allowed(p, 'read'));
	const said_ = (text: string, ok: boolean) => (
		<p ref={said} tabIndex={-1} class={ok ? 'muted' : 'error'} data-state={ok ? 'ok' : 'bad'} role={ok ? 'status' : 'alert'}>{text}</p>
	);
	return (
		<main class="page" aria-busy={stale || undefined}>
			<section class="card">
				<h2>{pageTitle('/health')}</h2>
				{HEALTH_NOTE() && <p class="muted">{HEALTH_NOTE()}</p>}
				{loadError && <p class="error" data-state="bad" role="alert">{healthLoadErrorText(loadError)}</p>}
				{!rows.length ? <p class="muted" data-state="ok">{NO_FINDINGS()}</p>
					: <ul class="items" aria-label={t('sewr.web.screens.health.findings_problems_first', 'Findings, problems first')}>
						{rows.map(r => (
							<li key={r.id} data-state={r.problem ? 'bad' : 'warn'}>
								<div class="item-head">
									<p><span class={r.problem ? 'error' : 'notice'} aria-hidden="true">{r.mark}</span> <span class="sr-only">{SEVERITY_SAID[r.problem ? 'problem' : 'warning']}</span> {r.text}</p>
									{r.offered && <div class="item-actions">
										<button type="button" class="link" disabled={!page.ready && staging !== r.id} aria-disabled={staging === r.id || undefined}
											aria-describedby={`fix-${r.id}`} onClick={() => {
												acted.current = true;
												void page.stage(r.id);
											}}>{staging === r.id ? STAGING_FIX() : STAGE_FIX()}</button>
									</div>}
								</div>
								{r.offered && r.fix && <p class="muted small" id={`fix-${r.id}`}>{stagesText(r.fix)}</p>}
								{r.staged && result?.id !== r.id && <p class="muted small" data-state="ok">{FIX_STAGED()}</p>}
								{r.withheld && <p class="muted small">{NO_FIX()} {r.withheld}{r.fix && <> {WOULD_STAGE()} {r.fix}</>}</p>}
								{r.page && <p class="small"><a href={`#${r.page.path}`}>{r.page.title}</a></p>}
								{result?.id === r.id && said_(result.text, result.ok)}
							</li>
						))}
					</ul>}
				{result && !rows.some(r => r.id === result.id) && said_(result.text, result.ok)}
				{HEALTH_COUNT_NOTE() && <p class="muted small">{HEALTH_COUNT_NOTE()}</p>}
				<div class="actions">
					{/* (stays focusable while checking: aria-disabled) */}
					<button type="button" class="secondary" aria-disabled={loading || undefined} onClick={() => !loading && void page.load()}>{loading ? CHECKING() : CHECK_AGAIN()}</button>
					<span class="sr-only" role="status">{loading ? CHECKING() : ''}</span>
				</div>
			</section>
		</main>
	);
}
