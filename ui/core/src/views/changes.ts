// What the pending-changes bar and signing out say about staged changes
// and an apply (what the bar says about an apply under way or just
// ended: apply-message.ts).

import type { ApplyNote } from '../apply-notes.ts';
import { type ApplyState, inFlight, type UciChanges } from '../client.ts';
import { spokenSeconds } from '../announce.ts';
import type { ApplyMessage } from './apply-message.ts';
import { type Client } from './common.ts';

import { t } from '../i18n.ts';
import { protect } from '../locale.ts';

// A part of what the bar says: text, the countdown (shown strong), or a
// quieter aside (unsaid: shown, but left out of what the live region
// says, which says it all again at each step of the countdown).
export type BarPart = string | { seconds: number } | { aside: string; unsaid?: true };

// a sentence with the countdown in it ({seconds}, put in as plain text:
// never inside a plural or a number) as the bar's parts
export function counted(sentence: (seconds: string) => string, left: number): BarPart[] {
	const [before, after = ''] = sentence('\0').split('\0');
	return [before, { seconds: left }, after].filter(p => p !== '');
}

// the countdown, "N s": the clients draw it strong (kept on one line)
export const secondsLeftText = (seconds: number) => t('sewr.core.views.changes.countdown', '{seconds} s', { seconds });
// the bar's words as plain text, the countdown as secondsLeftText says it
export const partsText = (parts: BarPart[]) => parts.map(p => (typeof p === 'string' ? p : 'seconds' in p ? secondsLeftText(p.seconds) : p.aside)).join('');

// Leaving (signing out, quitting) while this client's apply is under way
// (ownApply): the session goes, so nobody confirms it.
export function leaveWarning(a: ApplyState, left: number, leaving: 'sign-out' | 'quit'): BarPart[] {
	return a.phase === 'confirming'
		? counted(seconds => protect('warning', t('sewr.core.views.changes.leaving_unconfirmed', '{leaving, select, quit {Quitting} other {Signing out}} now leaves the applied changes unconfirmed: the router undoes them in {seconds}.', { leaving, seconds })), left)
		: [protect('warning', t('sewr.core.views.changes.leaving_under_way', 'An apply is under way; {leaving, select, quit {quitting} other {signing out}} leaves it to the router, which undoes changes nobody confirms.', { leaving }))];
}

// how many changes are staged, as the bar says it
export const unappliedText = (count: number) => t('sewr.core.views.changes.unapplied_changes', '{count, plural, one {# unapplied change} other {# unapplied changes}}', { count });

// What the bar's live region says (screen readers) of what the bar shows
// (m: apply-message.ts's applyMessage; none: what's staged), the countdown
// in steps (spokenSeconds), not every second as shown.
export function spokenMessage(m: ApplyMessage | undefined, count: number): string {
	if (!m) return count ? unappliedText(count) : '';
	// (what the checks found has a region of its own: said when it changes)
	const text = m.parts.map(p => (typeof p === 'string' ? p : 'seconds' in p ? t('sewr.core.views.changes.spoken_countdown', 'about {seconds} seconds', { seconds: spokenSeconds(p.seconds) }) : p.unsaid ? '' : p.aside)).join('');
	return m.error ? protect('error', t('sewr.core.views.changes.applying_failed', 'Applying failed: {error}', { error: text })) : text;
}

// What the bar says instead of the notes before applying when the code
// that makes them couldn't be loaded (the web loads it once something is
// staged)
// the list of changes when its code didn't load (opening it again tries again)
export const CHANGE_LIST_UNAVAILABLE = () => protect('error', t('sewr.core.views.changes.change_list_unavailable', 'The list didn\'t load (part of the page is missing): open it again, or reload the page.'));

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
// the question to keep another session's apply: the web says it with its
// countdown (drawn strong, around()), the terminal asks it in a dialog
export const keepOfferedText = (client: Client, seconds = '') => protect('confirm', t('sewr.core.views.changes.keep_from_another_session', '{client, select, web {Changes applied from another session are waiting for confirmation; the router undoes them in {seconds} unless confirmed. Keep them if this page works as expected.} other {Changes applied from another session are waiting for confirmation. Keep them, if what you use works as expected?}}', { client: client.kind, seconds }));
export const APPLY_HELD = () => protect('warning', t('sewr.core.views.changes.apply_held', 'Not applied: this page\'s edits changed while the changes were checked. Apply again once they\'re saved or reset.'));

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
	const ended = offline ? protect('warning', t('sewr.core.views.changes.the_router_was_unreachable_and', 'The router was unreachable and your session ended (it may have restarted).')) : protect('warning', t('sewr.core.views.changes.your_session_ended', 'Your session ended.'));
	if (applying) return protect('warning', t('sewr.core.views.changes.under_way_kept_if_restarted', '{ended} An apply was under way: the router puts the old settings back unless it\'s confirmed in time (if the router or rpcd restarted meanwhile, the applied changes stay instead). Sign in again.', { ended }));
	if (!lost) return protect('warning', t('sewr.core.views.changes.sign_in_again', '{ended} Sign in again.', { ended }));
	return restages
		? protect('warning', t('sewr.core.views.changes.the_router_dropped_its_unapplied', '{ended} The router dropped its unapplied changes with it. Sign in again: they\'re staged again if the router\'s settings are as they were.', { ended }))
		: protect('warning', t('sewr.core.views.changes.changes_that_weren_t_applied', '{ended} Changes that weren\'t applied are gone with it. Sign in again.', { ended }));
}

// signed in again with another session while an apply of the old one
// waited for confirmation, the first pending since showing it still waiting
export const UNCONFIRMED_ROLLS_BACK = () => protect('warning', t('sewr.core.views.changes.new_session_rolls_back', 'The apply wasn\'t confirmed before your session ended, and this is a new session: the router puts the old settings back when its timer runs out (if the router or rpcd restarted meanwhile, the applied changes stay instead).'));
