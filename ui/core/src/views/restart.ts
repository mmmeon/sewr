// What restarting the router says, before and while it restarts (client:
// the one the user has, how it's spoken of).

import { type ApplyState, inFlight } from '../client.ts';
import { ownApply } from './changes.ts';
import type { Client } from './common.ts';
import { t } from '../i18n.ts';
import { protect } from '../locale.ts';

export const RESTART_NOTE = () => protect('warning', t('sewr.core.views.restart.restart_note', 'Restarts the router at once: every connection through it drops until it\'s back up.'));

// what a restart (the router's, or rpcd's reload or restart) does to an
// apply under way (rpcd's rollback is in RAM: it ends it, keeping the
// changes): this session's to confirm or
// undo first; another session's, which this one can't undo, to wait for
export const applyKeptText = (a: ApplyState) => (!inFlight(a) ? ''
	: ` ${protect('warning', t('sewr.core.views.restart.apply_kept', '{apply, select, applying {The changes being applied will be kept: let the apply finish, then confirm or undo it first.} own {The waiting apply\'s changes will be kept: confirm or undo it first.} other {The waiting apply\'s changes will be kept: wait for it to be confirmed or undone first.}}', { apply: a.phase === 'applying' ? 'applying' : ownApply(a) ? 'own' : 'other' }))}`);

// asked first: the question, and what it means (staged: unapplied
// changes; apply: the session's view of the apply on the router)
export function restartQuestion({ kind }: Client, staged: number, apply: ApplyState): { ask: string; detail: string } {
	return {
		ask: t('sewr.core.views.restart.restart_the_router_now', 'Restart the router now?'),
		detail: [
			t('sewr.core.views.restart.everything_connected_to_it_included', 'Everything connected to it, {client, select, web {this page} other {sewr}} included, loses the connection for a minute or two; signed-in sessions end.', { client: kind }),
			staged > 0 ? ` ${t('sewr.core.views.restart.your_unapplied_changes_are', '{count, plural, one {Your unapplied change is lost: it\'s kept only until the router restarts.} other {Your # unapplied changes are lost: they\'re kept only until the router restarts.}}', { count: staged })}` : '',
			applyKeptText(apply),
		].join(''),
	};
}

export const restartingText = ({ kind }: Client) =>
	protect('state', t('sewr.core.views.restart.the_router_is_restarting_waits', 'The router is restarting. {client, select, web {This page} other {sewr}} waits for it to come back (usually a minute or two) and then asks you to sign in again.', { client: kind }));

// the button's or key's place while the restart is sent (ellipsis: the
// client's, ... where it has no …)
export const restartingNowText = (ellipsis = '…') => protect('state', t('sewr.core.views.restart.restarting', 'Restarting{ellipsis}', { ellipsis }));

export const STILL_UP_TEXT = () => protect('warning', t('sewr.core.views.restart.still_up_text', 'The router still answers after three minutes: the restart may not have happened.'));

export const restartErrorText = (why: string) => t('sewr.core.views.restart.couldn_t_restart_the_router', 'Couldn\'t restart the router: {why}', { why });

// after a restore (the backup's settings) or a factory reset: what's said
// while the router restarts, where the client can't follow it, and once
// it's back (with the sign-in)
export const restoringText = (client: Client) => protect('state', t('sewr.core.views.restart.the_settings_are_restored', 'The settings are restored. {restarting}', { restarting: restartingText(client) }));
export const RESETTING_TEXT = () => protect('state', t('sewr.core.views.restart.resetting_text', 'The router is erasing its settings and restarting. It comes back as new: at OpenWrt\'s default address (usually 192.168.1.1) with no root password, Wi-Fi off.'));
export const restoreFollowText = ({ kind }: Client) =>
	protect('warning', t('sewr.core.views.restart.if_the_backup_has_another', 'If the backup has another LAN address, the router comes back there instead, and {client, select, web {this page} other {sewr}} can\'t follow: {client, select, web {open that address and sign in there} other {start sewr with that address and sign in there}}.', { client: kind }));
// OpenWrt's default address, where a router without its settings comes back
export const DEFAULT_ADDRESS = 'http://192.168.1.1/';
export const resetFollowText = ({ kind }: Client) =>
	protect('warning', t('sewr.core.views.restart.can_t_follow_it_to', '{client, select, web {This page} other {sewr}} can\'t follow it to another address: once your device has an address from the router again, {client, select, web {open {url} and sign in there} other {start sewr with {url} and sign in there}}.', { client: kind, url: DEFAULT_ADDRESS }));
export const RESTORED_SIGN_IN = () => protect('warning', t('sewr.core.views.restart.restored_sign_in', 'The router restarted with the restored settings. Sign in again (with the backup\'s root password).'));
export const RESET_SIGN_IN = () => protect('warning', t('sewr.core.views.restart.reset_sign_in', 'The router restarted with its default settings. Sign in again.'));
