// Pieces every page loader shares: sections that can be missing (the
// calls, replies and timed batches are the client's: client.ts).

import type { Call, UbusError } from './client.ts';
import { demoText, errorText } from './errors.ts';
import { t } from './i18n.ts';
import { protect } from './locale.ts';

export type Section<T> =
	| { status: 'ok'; data: T }
	| { status: 'loading' } // a later update of the same load fills it in
	| { status: 'unavailable'; reason: string };

// The calls a client's merged requests leave apart (the client's
// UbusOptions.merge): uhttpd runs a batch's calls one after the other, so
// one of these would hold up every other load of the moment. The reads
// that take long on a router (rc list runs each init script's status,
// sewr-system startup reads each script's order), and actions that run
// for a while or are the user's own (gaining nothing from company).
const APART = /^(rc\.(list|init)|sewr-system\.startup|file\.exec|[\w-]+\.(scan|upload|check_upload|config_upload|check_config|upgrade|backup|restore|factory_reset)|sewr-diag\.run|sewr\.(apply|confirm|rollback)|system\.reboot|sewr-packages\.(search|start|start_untrusted|fetch))$/;
export const apartCall = (c: Call) => APART.test(`${c.object}.${c.method}`);

// a part whose reply hasn't come: a page laid out before its load answers
export const PENDING: Section<never> = { status: 'loading' };

export function unavailable(e: UbusError): { status: 'unavailable'; reason: string } {
	return {
		status: 'unavailable',
		reason: demoText(e) ?? (e.forbidden ? t('sewr.core.load.no_permission', 'no permission') : e.notFound ? protect('state', t('sewr.core.load.not_available', 'not available on this router')) : errorText(e)),
	};
}
