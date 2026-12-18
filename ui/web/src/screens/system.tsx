// System: host name, time zone, time sync, logging and LEDs (one form),
// and restarting the router (at once, asked first).

import {
	LED_SECTION, ledNote, reboot, rebootError, rebootNeeds, RESTART_NOTE, restartErrorText, restartingNowText, restartingText, restartQuestion, STILL_UP_TEXT,
	SYSTEM_LEFT_TO_LUCI, systemSettings,
} from '@sewr/core';
import { ConfirmBox, useConfirm } from '../confirm.tsx';
import type { ScreenProps } from '../pages.ts';
import { SettingsFormView, useSettingsForm } from '../settings.tsx';
import { useStore } from '../hooks.ts';
import { useAccess, useRestart } from '../screen-hooks.ts';
import { t } from '@sewr/core';

export default function SystemScreen(props: ScreenProps) {
	const settings = useSettingsForm(systemSettings, props);
	const { view, form } = settings;
	const leds = view.loaded ? ledNote(form.context?.leds, view.sections[LED_SECTION]?.rows.length ?? 0) : undefined;
	return (
		<main class="page">
			<SettingsFormView settings={settings} writable={props.writable} elsewhere={props.editingElsewhere} deciding={!props.lockKnown} />
			{leds && <p class="muted small" role="note">{leds}</p>}
			<Restart {...props} />
			{SYSTEM_LEFT_TO_LUCI() && <p class="muted small">{SYSTEM_LEFT_TO_LUCI()}</p>}
		</main>
	);
}

// Restarting the router: asked first, with what it means for staged
// changes and an apply waiting (core's restartQuestion); then the page
// waits for the router to go and come back (the shell says it's
// unreachable meanwhile), and the session that went with the restart asks
// for a new login (core's useRestart).
function Restart({ ubus, onExpired, changes, client }: ScreenProps) {
	// offered only once rpcd says so (no answer, the session's end too: not offered)
	const can = useAccess(ubus, rebootNeeds, () => {}).may(...rebootNeeds);
	const confirm = useConfirm<'restart'>();
	const asking = confirm.asking === 'restart';
	const { phase, error, run, stillUp } = useRestart(ubus, () => reboot(ubus), rebootError, onExpired);
	const staged = useStore(changes);

	if (!can) return null;
	const ask = (e: MouseEvent) => confirm.ask('restart', e);
	const go = (e: MouseEvent) => {
		if (confirm.accept(e)) void run();
	};
	const q = restartQuestion(client, staged.count, staged.apply);
	return (
		<section class="card">
			<h2>{t('sewr.web.screens.system.restart_heading', 'Restart')}</h2>
			{phase === 'restarting' ? <p role="status" aria-live="polite">
				<span class="spinner" aria-hidden="true" /> {restartingText(client)}
				{stillUp && <><br /><span class="notice" data-state="warn">{t('sewr.web.common.still_up_reload', '{still_up_text} Reload the page to check.', { still_up_text: STILL_UP_TEXT() })}</span></>}
			</p> : <>
				<p class="muted">{RESTART_NOTE()}</p>
				<div class="actions">
					<button type="button" class="secondary" disabled={phase === 'sending'} aria-expanded={asking} onClick={ask}>
						{phase === 'sending' ? restartingNowText() : t('sewr.web.screens.system.restart_the_router', 'Restart the router…')}
					</button>
				</div>
			</>}
			{error && <p class="error" data-state="bad" role="alert">{restartErrorText(error)}</p>}
			{asking && <ConfirmBox label={t('sewr.web.screens.system.restart_confirm', 'Restart the router')} strong hint={confirm.hint} cancelRef={confirm.cancelRef} onCancel={confirm.cancel}
				onConfirm={go} confirm={t('sewr.core.common.restart_now', 'Restart now')}>
				<p><strong>{q.ask}</strong> {q.detail}</p>
			</ConfirmBox>}
		</section>
	);
}
