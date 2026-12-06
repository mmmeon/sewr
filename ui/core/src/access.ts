// What sewr's pages ask rpcd for, in session access checks (the checks
// themselves are the client's: client.ts's AccessCheck, checkAccess).

import { type AccessCheck, uciAccess, ubusAccess } from './client.ts';

// listing the definitions other packages add (extensions), and answering
// the guards they name (sewr-ext): here, in the main bundle, as the shell
// asks them before ext.ts loads
export const extListNeeds = [ubusAccess('sewr-ext', 'list')];
export const extGuardsNeeds = [ubusAccess('sewr-ext', 'guards')];

// the uci calls a settings page makes on a config, to read it or to change
// and apply it
export function uciNeeds(config: string): { read: AccessCheck[]; write: AccessCheck[] } {
	return {
		read: [ubusAccess('uci', 'get'), ubusAccess('uci', 'changes'), ubusAccess('sewr', 'pending'), uciAccess(config, 'read')],
		write: [
			ubusAccess('uci', 'set'), ubusAccess('uci', 'add'), ubusAccess('uci', 'delete'), ubusAccess('uci', 'order'), ubusAccess('uci', 'revert'),
			ubusAccess('sewr', 'apply'), ubusAccess('sewr', 'confirm'), ubusAccess('sewr', 'rollback'),
			uciAccess(config, 'write'),
		],
	};
}
