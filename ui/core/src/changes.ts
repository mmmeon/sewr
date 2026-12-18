// The session's staged changes and applying them, as sewr's clients show
// them: the client's StagedChanges (client.ts: the apply, confirm and
// rollback procedure) in sewr's words.

import { type ChangesOptions, type ChangesSay, changesSay, StagedChanges, TOOL_NAME, type Uci, type UciChanges } from './client.ts';
import { errorText } from './errors.ts';
import { t } from './i18n.ts';
import { protect } from './locale.ts';

// what the pending-changes bar needs the session to be allowed: what sync()
// needs (the client's)
export { syncNeeds } from './client.ts';

// What a failed apply and an error say on sewr's pages: the client's
// words (the English of sewr.client.changes.WHAT, its detail as {detail}),
// but for the one that speaks of sewr and its page, and an outside tool's
// rollback (its name, when it's one, said in the sentence: the client's
// words put it in as a fragment)
export const sewrChangesSay: ChangesSay = (what, detail) => (what === 'pending-busy'
	? protect('error', t('sewr.core.changes.pending_busy', 'The router was too busy to answer, so sewr couldn\'t tell whether an apply waits for confirmation. Reload the page in a moment.'))
	: what === 'external'
		? protect('error', t('sewr.core.changes.external', 'Not applied: an outside tool{named, select, yes { ({tool})} other {}} has a rollback of its own pending, which sewr can\'t confirm or undo. Try again once it has ended.', { named: detail && TOOL_NAME.test(detail) ? 'yes' : 'no', tool: detail ?? '' }))
	: t(`sewr.client.changes.${what}`, '{words}', { words: changesSay(what, detail), detail: detail ?? '' }));

// StagedChanges saying sewr's words
export class Changes extends StagedChanges {
	constructor(uci: Uci, opts: ChangesOptions = {}) {
		super(uci, { say: sewrChangesSay, errorText, ...opts });
	}
}

// the name the checks after applying look up on the router (health.ts)
export const HEALTH_DNS_NAME = 'downloads.openwrt.org';

// the configs the checks before applying look at (preflight.ts, loaded
// once something is staged)
export const PREFLIGHT_CONFIGS = ['network', 'dhcp', 'firewall', 'wireless'];

// What's staged in those configs, to load them again on when it changes
// (undefined: nothing staged in them).
export function preflightKey(changes: UciChanges): string | undefined {
	const lists = PREFLIGHT_CONFIGS.map(c => changes[c] ?? []);
	return lists.some(l => l.length) ? JSON.stringify(lists) : undefined;
}
