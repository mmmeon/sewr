// What the pending-changes bar and signing out say about staged changes
// and an apply.

import type { ApplyNote } from '../apply-notes.ts';
import { type ApplyHealth, type ApplyState, inFlight, type UciChanges } from '../client.ts';
import { spokenSeconds } from '../announce.ts';
import { type Client } from './common.ts';
import type { HealthWords } from '../health-text.ts';

import { t } from '../i18n.ts';

// A part of what the bar says: text, the countdown (shown strong), or a
// quieter aside (unsaid: shown, but left out of what the live region
// says, which says it all again at each step of the countdown).
export type BarPart = string | { seconds: number } | { aside: string; unsaid?: true };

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

// a sentence with the countdown in it ({seconds}, put in as plain text:
// never inside a plural or a number) as the bar's parts
function counted(sentence: (seconds: string) => string, left: number): BarPart[] {
	const [before, after = ''] = sentence('\0').split('\0');
	return [before, { seconds: left }, after].filter(p => p !== '');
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
			const rollsBack = quiet(t('sewr.core.views.changes.rolls_back_itself', 'If {client, select, web {this page} other {sewr}} quits or loses the connection first, the router rolls back by itself.', { client: client.kind }));
			// rpcd's rollback is in RAM: a restart keeps what was applied
			// (docs/external-tools.md, C)
			const kept = (who: 'you' | 'client') => ({ ...quiet(t('sewr.core.views.changes.kept_if_restarted', 'If the router restarts before {who, select, you {you confirm} other {{client, select, web {this page confirms} other {sewr confirms}}}}, these changes are kept.', { who, client: client.kind })), unsaid: true as const });
			if (health?.warn) return {
				parts: [...c(seconds => t('sewr.core.views.changes.stopped_working', 'Applied, but something stopped working since. Keep the changes only if you meant that: the router puts the old settings back in {seconds} otherwise.', { seconds })),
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

// the bar's words as plain text, the countdown as "N s"
export const partsText = (parts: BarPart[]) => parts.map(p => (typeof p === 'string' ? p : 'seconds' in p ? t('sewr.core.views.changes.countdown', '{seconds} s', { seconds: p.seconds }) : p.aside)).join('');

// Leaving (signing out, quitting) while this client's apply is under way
// (ownApply): the session goes, so nobody confirms it.
export function leaveWarning(a: ApplyState, left: number, leaving: 'sign-out' | 'quit'): BarPart[] {
	return a.phase === 'confirming'
		? counted(seconds => t('sewr.core.views.changes.leaving_unconfirmed', '{leaving, select, quit {Quitting} other {Signing out}} now leaves the applied changes unconfirmed: the router undoes them in {seconds}.', { leaving, seconds }), left)
		: [t('sewr.core.views.changes.leaving_under_way', 'An apply is under way; {leaving, select, quit {quitting} other {signing out}} leaves it to the router, which undoes changes nobody confirms.', { leaving })];
}

// how many changes are staged, as the bar says it
export const unappliedText = (count: number) => t('sewr.core.views.changes.unapplied_changes', '{count, plural, one {# unapplied change} other {# unapplied changes}}', { count });

// What the bar's live region says (screen readers): what the bar shows,
// the countdown in steps (spokenSeconds), not every second as shown.
export function announcement(a: ApplyState, count: number, left: number, opts: { client: Client; offered?: boolean; byUser?: boolean; health?: HealthWords }): string {
	const m = applyMessage(a, count, left, opts);
	if (!m) return count ? unappliedText(count) : '';
	// (what the checks found has a region of its own: said when it changes)
	const text = m.parts.map(p => (typeof p === 'string' ? p : 'seconds' in p ? t('sewr.core.views.changes.spoken_countdown', 'about {seconds} seconds', { seconds: spokenSeconds(p.seconds) }) : p.unsaid ? '' : p.aside)).join('');
	return m.error ? t('sewr.core.views.changes.applying_failed', 'Applying failed: {error}', { error: text }) : text;
}

// What the bar says instead of the notes before applying when the code
// that makes them couldn't be loaded (the web loads it once something is
// staged)
// the list of changes when its code didn't load (opening it again tries again)
export const CHANGE_LIST_UNAVAILABLE = () => t('sewr.core.views.changes.change_list_unavailable', 'The list didn\'t load (part of the page is missing): open it again, or reload the page.');

export const notesUnavailable = (timeout: number): ApplyNote => ({
	text: t('sewr.core.views.changes.what_applying_does_to_this', 'What applying does to this page\'s connection couldn\'t be worked out (part of the page didn\'t load: reload it to see). If applying cuts this page off, the router puts the old settings back after {timeout} s.', { timeout }),
	warn: true,
});

// what the warnings before applying say
export const RISK = {
	get changed() { return t('sewr.core.views.changes.risk.changed', 'Settings changed on the router since you saved. Your saved changes may now apply to different entries — review them or revert before applying.'); },
	get unchecked() { return t('sewr.core.views.changes.risk.unchecked', 'Couldn\'t check that the router\'s settings are still what your saved changes were made against. Check again before applying.'); },
};

// Apply's check (the risk) ran before applying: what Apply was asked for
// (staged: the changes then) isn't what would be applied if meanwhile the
// page got edits (editing: unsaved ones now), a save began, or what's
// staged changed; the apply is held then, and the bar says so (APPLY_HELD)
export const applyHeld = (staged: UciChanges, now: { changes: UciChanges; staging: boolean }, editing: boolean) =>
	editing || now.staging || JSON.stringify(now.changes) !== JSON.stringify(staged);
export const APPLY_HELD = () => t('sewr.core.views.changes.apply_held', 'Not applied: this page\'s edits changed while the changes were checked. Apply again once they\'re saved or reset.');

// this client's apply is under way, or its keeping of another session's
// (another session's apply otherwise is theirs to settle): signing out
// now leaves it unconfirmed
export const ownApply = (a: ApplyState) => inFlight(a) && !(a.phase === 'confirming' && !a.own && a.keep !== 'keeping');

// how long after a click on Apply the offer to keep another session's
// apply (which that click brought up) still counts it as the click that
// showed the offer (ConfirmGuard: not near it)
export const KEEP_CLICK_MS = 10_000;
// how long "click again" shows in the bar
export const BAR_HINT_MS = 2500;
// a good result goes by itself after this
export const APPLIED_SHOWN_MS = 5000;

// What a session's end left of this client's staged changes (applying:
// an apply was under way when it was found gone; ended: one had just
// ended so). An apply under way is the router's to settle (and a login by
// the same user gets its session back), and one just confirmed has
// committed what was staged: nothing lost. One rolled back (or not taken)
// left it staged in this session, which takes it along (lost).
export function sessionEnd(s: { changes: UciChanges; apply: ApplyState }, applying = false, ended?: ApplyState): { waiting: boolean; lost: UciChanges } {
	const waiting = applying || inFlight(s.apply);
	return { waiting, lost: waiting || ended?.phase === 'applied' ? {} : s.changes };
}

// What's said when the session ended (with the sign-in): lost, changes
// were staged, which the client stages again once signed in (restages)
// or are gone; applying, an apply was under way (sessionEnd's waiting);
// offline, the router didn't answer before (it may have restarted).
export function sessionEndedText({ lost = false, restages = false, offline = false, applying = false } = {}): string {
	const ended = offline ? t('sewr.core.views.changes.the_router_was_unreachable_and', 'The router was unreachable and your session ended (it may have restarted).') : t('sewr.core.views.changes.your_session_ended', 'Your session ended.');
	if (applying) return t('sewr.core.views.changes.under_way_kept_if_restarted', '{ended} An apply was under way: the router puts the old settings back unless it\'s confirmed in time (if the router or rpcd restarted meanwhile, the applied changes stay instead). Sign in again.', { ended });
	if (!lost) return t('sewr.core.views.changes.sign_in_again', '{ended} Sign in again.', { ended });
	return restages
		? t('sewr.core.views.changes.the_router_dropped_its_unapplied', '{ended} The router dropped its unapplied changes with it. Sign in again: they\'re staged again if the router\'s settings are as they were.', { ended })
		: t('sewr.core.views.changes.changes_that_weren_t_applied', '{ended} Changes that weren\'t applied are gone with it. Sign in again.', { ended });
}

// signed in again with another session while an apply of the old one
// waited for confirmation, the first pending since showing it still waiting
export const UNCONFIRMED_ROLLS_BACK = () => t('sewr.core.views.changes.new_session_rolls_back', 'The apply wasn\'t confirmed before your session ended, and this is a new session: the router puts the old settings back when its timer runs out (if the router or rpcd restarted meanwhile, the applied changes stay instead).');
