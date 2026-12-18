// What a page says when a call fails: its own message for what it knows
// (a PageError), or the same words for an ACL refusal and a missing
// object or method everywhere. (The error convention itself, refusal and
// isBusy, is the client's: client.ts.)

import { ClientError, UbusError, ubusErrorWords, UbusStatus } from './client.ts';
import { t } from './i18n.ts';
import { protect } from './locale.ts';

// the router said no; message: for the page, as it is
export class PageError extends Error {
	constructor(message: string) {
		super(message);
		this.name = new.target.name;
	}
}

// sewr --demo's answers (core/src/demo): a call it refuses (a JSON-RPC
// error uhttpd never sends) and a read it has no recording of (uhttpd's
// "Object not found", so the code takes it as a missing object, its
// message NOT_IN_DEMO). The two messages are the demo router's English,
// as a router's are; demoText words them.
export const DEMO_REFUSED_CODE = -32099;
export const DEMO_NOT_DONE = 'not done, this is the demo: there\'s no router';
export const NOT_IN_DEMO = 'not in the demo';
const OBJECT_NOT_FOUND = -32000;

// which of the demo's answers e is: refused, missing; undefined for anything else
export const demoAnswer = (e: unknown): 'refused' | 'missing' | undefined => (!(e instanceof UbusError) || e.kind !== 'rpc' ? undefined
	: e.code === DEMO_REFUSED_CODE ? 'refused'
	: e.code === OBJECT_NOT_FOUND && e.message.endsWith(`: ${NOT_IN_DEMO}`) ? 'missing'
	: undefined);

// what to say for one of the demo's answers; undefined for anything else
export const demoText = (e: unknown): string | undefined => {
	const a = demoAnswer(e);
	return a === 'refused' ? protect('error', t('sewr.core.errors.demo_not_done', 'not done, this is the demo: there\'s no router'))
		: a && protect('error', t('sewr.core.errors.not_in_demo', 'not in the demo'));
};

// Any error in words: a page's own, the demo's, another's message. The
// client library's, UbusError and ClientError, are its default words for
// their codes (kind, code, reason, detail, params; ubusErrorWords), so
// they're the English of ids by code: sewr.client.ubus.REASON (detail),
// sewr.client.ubus.status_CODE, sewr.client.CODE (its params), each the
// library's own words without a translation. Other words for those codes
// go here, nowhere else, as sewr's for an apply's failures go in
// sewrChangesSay.
export const errorText = (e: unknown): string => {
	const d = demoText(e);
	if (d !== undefined) return d;
	if (e instanceof ClientError) return t(`sewr.client.${e.code}`, '{words}', { words: e.message, ...e.params });
	if (!(e instanceof Error)) return String(e);
	const words = e instanceof UbusError ? ubusErrorWords(e) : undefined;
	if (words === undefined) return e.message;
	const { reason, kind, code, object, method, detail = '' } = e as UbusError;
	const w = reason || kind === 'status' ? t(`sewr.client.ubus.${reason ?? `status_${code}`}`, '{words}', { words, detail }) : words;
	return object ? t('sewr.core.errors.call', '{call}: {reason}', { call: `${object}.${method}`, reason: w }) : w;
};

// The router has no such object or method (an older sewr, a package not
// installed, the demo's missing call). A plugin's NOT_FOUND status means
// something of its own, so only the rpc error and METHOD_NOT_FOUND count.
export const methodMissing = (e: unknown): boolean => (e instanceof UbusError && e.notFound && !e.hasStatus(UbusStatus.NOT_FOUND)) || demoAnswer(e) === 'missing';

// missing: what to say for an object or method the router doesn't have
// (a plugin's NOT_FOUND status means something of its own, so only the
// rpc error and METHOD_NOT_FOUND count)
export const callError = (e: unknown, missing?: string) => (
	e instanceof PageError ? e.message
	: demoText(e) ?? (e instanceof UbusError && e.forbidden ? t('sewr.core.common.not_allowed', 'not allowed for this account')
	: methodMissing(e) ? missing ?? t('sewr.core.errors.older_package', 'the router doesn\'t have this (its sewr package is older than this sewr)')
	: errorText(e)));
