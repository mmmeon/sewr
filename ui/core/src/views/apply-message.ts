// What the pending-changes bar says about an apply under way or just
// ended, and what its live region says (views/changes.ts has the rest of
// the bar's words). A module of its own: the web loads it with the notes
// before applying (its apply-notes chunk), which the bar wants once
// something is staged or an apply shows, so the first page load doesn't
// carry these words.

import { type ApplyHealth, type ApplyState } from '../client.ts';
import { type Client } from './common.ts';
import type { HealthWords } from '../health-text.ts';
import { type BarPart, counted, spokenMessage } from './changes.ts';

import { t } from '../i18n.ts';
import { protect } from '../locale.ts';

// What the bar says about an apply under way or just ended (undefined:
// none), the same in both clients but for how the client calls itself
// (client). offered: another session's apply this
// one may keep (the offer shows apart); byUser: the user confirms this
// session's applies (Changes' confirmBy). error: a failure; done: a result
// that stays until dismissed; health: what the checks after applying found
// (health.ts), a line of its own (warn: something stopped working).
export interface ApplyMessage {
	parts: BarPart[];
	error?: true;
	done?: true;
	health?: { text: string; warn?: true };
}

// what the checks after applying found, for the bar (none: nothing to say)
// (words: health-text.ts's, which a client passes once it has them: the
// web loads them with the checks, so the first load doesn't carry them)
function healthLine(h: ApplyHealth | undefined, words: HealthWords | undefined): ApplyMessage['health'] {
	if (!h) return undefined;
	if ('checking' in h) return { text: t('sewr.core.views.changes.checking_that_what_worked_before', 'Checking that what worked before still works…') };
	if (!words) return undefined;
	if (h.stopped.length) return { text: words.stoppedText(h.stopped), warn: true };
	return h.working.length ? { text: words.stillWorksText(h.working) } : undefined;
}

// another sentence after one: a space between
const quiet = (text: string) => ({ aside: ` ${text}` });

export function applyMessage(a: ApplyState, count: number, left: number,
	{ client, offered, byUser, health: words }: { client: Client; offered?: boolean; byUser?: boolean; health?: HealthWords }): ApplyMessage | undefined {
	const c = (sentence: (seconds: string) => string) => counted(sentence, left);
	const waits = count > 0 ? [quiet(t('sewr.core.views.changes.staged_waits', 'Anything staged here waits until that\'s done.'))] : [];
	switch (a.phase) {
		case 'applying': return { parts: [t('sewr.core.views.changes.applying', '{count, plural, one {Applying # change…} other {Applying # changes…}}', { count })] };
		case 'confirming': {
			if (!a.own && a.keep === 'keeping')
				return { parts: c(seconds => t('sewr.core.views.changes.keeping_the_changes_applied', 'Keeping the changes applied from another session: confirming once the router allows it (it undoes them in {seconds} otherwise)…', { seconds })) };
			if (offered) return { parts: [...c(seconds => t('sewr.core.views.changes.offered', 'Changes applied from another session: the router undoes them in {seconds} unless they\'re kept.', { seconds })), ...waits] };
			if (!a.own) return {
				parts: c(seconds => t('sewr.core.views.changes.other_changes_from_another', 'Other changes (from another tab or session) are being applied: unless they\'re confirmed there, the router undoes them in {seconds}. Anything staged here waits until that\'s done.', { seconds })),
			};
			// the checks after applying (health.ts): what stopped working is
			// asked about; the terminal says what they found beside its
			// question
			const h = a.unreachable ? undefined : a.health;
			const health = healthLine(h, words);
			const rollsBack = quiet(protect('warning', t('sewr.core.views.changes.rolls_back_itself', 'If {client, select, web {this page} other {sewr}} quits or loses the connection first, the router rolls back by itself.', { client: client.kind })));
			// rpcd's rollback is in RAM: a restart keeps what was applied
			// (docs/external-tools.md, C)
			const kept = (who: 'you' | 'client') => ({ ...quiet(protect('warning', t('sewr.core.views.changes.kept_if_restarted', 'If the router restarts before {who, select, you {you confirm} other {{client, select, web {this page confirms} other {sewr confirms}}}}, these changes are kept.', { who, client: client.kind }))), unsaid: true as const });
			if (health?.warn) return {
				parts: [...c(seconds => protect('warning', t('sewr.core.views.changes.stopped_working', 'Applied, but something stopped working since. Keep the changes only if you meant that: the router puts the old settings back in {seconds} otherwise.', { seconds }))),
					...(byUser ? [rollsBack] : []), kept('you')],
				health,
			};
			if (a.asking) return a.unreachable
				? { parts: [...c(seconds => t('sewr.core.views.changes.no_answer_asking', 'Applied, and the router doesn\'t answer now. Unless the changes are confirmed in time, it puts the old settings back in {seconds}.', { seconds })), kept('you')] }
				: { parts: [...c(seconds => t('sewr.core.views.changes.check_then_keep', 'Applied. Check that everything works, then keep the changes: the router puts the old settings back in {seconds} unless you do.', { seconds })), ...(byUser ? [rollsBack] : []), kept('you')], ...(health ? { health } : {}) };
			return {
				parts: a.unreachable
					? [...c(seconds => t('sewr.core.views.changes.no_answer_yet', 'No answer from the router yet. If {client, select, web {this page} other {sewr}} can\'t reach it, the router puts the old settings back in {seconds}.', { client: client.kind, seconds })), kept('client')]
					: h && 'checking' in h
						? [...c(seconds => t('sewr.core.views.changes.checking_what_worked', 'Applied. Checking that what worked before still works; the router puts the old settings back in {seconds} unless {client, select, web {this page} other {sewr}} confirms.', { seconds, client: client.kind })), kept('client')]
						: [...c(seconds => t('sewr.core.views.changes.checking_answers', 'Applied. Checking that the router still answers; it puts the old settings back in {seconds} unless {client, select, web {this page} other {sewr}} confirms.', { seconds, client: client.kind })), kept('client')],
			};
		}
		case 'checking': return { parts: [t('sewr.core.views.changes.checking_how_it_ended', 'The router answered; checking how the apply ended…')] };
		case 'waiting': return { parts: [t('sewr.core.views.changes.waiting_kept_if_restarted', 'The router didn\'t answer in time, so it puts the old settings back, unless it restarted meanwhile: then the applied changes stay. Waiting for it to answer again…')] };
		case 'applied': return { parts: [t('sewr.core.views.changes.applied', 'Changes applied.')], done: true };
		case 'rolled-back': return {
			parts: [a.other
				? a.reason === 'timeout'
					? t('sewr.core.views.changes.the_other_sessions_changes', 'The other session\'s changes weren\'t confirmed in time, so the router put the old settings back.')
					: t('sewr.core.views.changes.the_other_session_undid', 'The other session undid its changes; the old settings are back.')
				: a.reason === 'timeout'
					? byUser || a.asked ? t('sewr.core.views.changes.not_kept', 'The changes weren\'t kept in time, so the router put the old settings back.')
					: t('sewr.core.views.changes.not_confirmed', 'The changes weren\'t confirmed in time ({client, select, web {this page} other {sewr}} couldn\'t reach the router after applying them), so the router put the old settings back.', { client: client.kind })
					: t('sewr.core.views.changes.settings_back', 'The old settings are back.'),
			...(count > 0 && !a.other ? [` ${t('sewr.core.views.changes.still_staged', 'The changes are still staged: fix them and apply again, or revert them.')}`] : [])],
			done: true,
		};
		case 'failed': return { parts: [a.message], error: true, done: true };
		default: return undefined;
	}
}

// What the bar's live region says (screen readers): what the bar shows
// (views/changes.ts spokenMessage).
export const announcement = (a: ApplyState, count: number, left: number, opts: { client: Client; offered?: boolean; byUser?: boolean; health?: HealthWords }): string =>
	spokenMessage(applyMessage(a, count, left, opts), count);
