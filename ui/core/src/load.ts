// Pieces every page loader shares: sections that can be missing (the
// calls, replies and timed batches are the client's: client.ts).

import type { UbusError } from './client.ts';
import { demoText, errorText } from './errors.ts';
import { t } from './i18n.ts';

export type Section<T> =
	| { status: 'ok'; data: T }
	| { status: 'loading' } // a later update of the same load fills it in
	| { status: 'unavailable'; reason: string };

export function unavailable(e: UbusError): { status: 'unavailable'; reason: string } {
	return {
		status: 'unavailable',
		reason: demoText(e) ?? (e.forbidden ? t('sewr.core.load.no_permission', 'no permission') : e.notFound ? t('sewr.core.common.not_available', 'not available on this router') : errorText(e)),
	};
}
