// The terminal keeps no notice dismissals on disk: they're the login's,
// on the router (core's AccountPrefsStore and accountDismissals, which
// the web follows too). On a router whose sewr keeps no preferences (an
// older one) they last as long as sewr runs (core's memoryDismissals).
//
// An earlier terminal kept them in $XDG_STATE_HOME/sewr/dismissed.json
// (else ~/.local/state/sewr): read here once, this router's dismissKeys
// and the kinds turned off, for the account's record where it has none
// of its own yet (seedAccountPrefs). Never written; a file missing or not
// sewr's (or unreadable) is none.

import { parseDismissed } from '@sewr/core';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const legacyDismissalsFile = (env: NodeJS.ProcessEnv) => join(env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'sewr', 'dismissed.json');

export function legacyDismissals(origin: string, path = legacyDismissalsFile(process.env)): { off: string[]; dismissed: string[] } {
	try {
		const f = parseDismissed(JSON.parse(readFileSync(path, 'utf8')));
		return { off: f.off, dismissed: f.routers[origin] ?? [] };
	} catch {
		return { off: [], dismissed: [] };
	}
}
