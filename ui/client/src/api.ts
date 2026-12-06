// sewr's objects, typed from the contract (contract.ts, generated from
// api/ubus/*.json): sewrApi(ubus).monitor.stats() calls sewr-monitor stats
// with its arguments' and result's types; sewrCall makes the same call for
// a batch. A method answers what Ubus.call does: its result, or a
// UbusError thrown. A refusal is a result ({ refused: code }, a branch of
// the result's type, so `'refused' in r` narrows it to the method's codes);
// a newer router may send a code this version doesn't list, which a
// client shows as a refusal (refusal() in errors.ts reads any).

import { type Contract, METHODS, OBJECTS, UNCERTAIN } from './contract.ts';
import { type Call, UbusError, UbusStatus, type Ubus } from './ubus.ts';

/** The contract this version speaks: API (sewr info's api) and CONTRACT_FORMAT; Contract, every object's methods. */
export { API, CONTRACT_FORMAT, type Contract } from './contract.ts';

/** a sewr object by its ubus name, and its methods */
export type SewrObject = keyof Contract;
/** A method of a sewr object, by its ubus name. */
export type SewrMethod<O extends SewrObject> = keyof Contract[O] & string;

type Entry<O extends SewrObject, M extends SewrMethod<O>> = Contract[O][M] extends { args: infer A; result: infer R; refused: infer F }
	? { args: A; result: R; refused: F } : never;

/** what a method takes (without what uhttpd adds), answers, and refuses with */
export type Args<O extends SewrObject, M extends SewrMethod<O>> = Entry<O, M>['args'];
/**
 * What a method answers: its result's data, refusals included (`{ refused:
 * code, … }` branches).
 */
export type Reply<O extends SewrObject, M extends SewrMethod<O>> = Entry<O, M>['result'];
/** A method's refusal codes, as this version of the contract lists them. */
export type Refusal<O extends SewrObject, M extends SewrMethod<O>> = Entry<O, M>['refused'];

// a method, with its arguments optional when none is required
type Method<E> = E extends { args: infer A; result: infer R }
	? {} extends A ? (args?: A) => Promise<R> : (args: A) => Promise<R>
	: never;

/** an object's methods, called on one Ubus (its session) */
export type ObjectApi<O extends SewrObject> = { [M in keyof Contract[O]]: Method<Contract[O][M]> };

/**
 * every object, by its short name: sewr, backup, cron, diag, ext, firmware,
 * logins, monitor, packages, system
 */
export type SewrApi = { readonly [K in keyof typeof OBJECTS]: ObjectApi<(typeof OBJECTS)[K]> };

/**
 * The typed objects over ubus. Each call is ubus.call(object, method,
 * args): it goes in a request of its own (sewrCall and Ubus.batch put
 * several in one).
 */
export function sewrApi(ubus: Ubus): SewrApi {
	const api: Record<string, Record<string, (args?: Record<string, unknown>) => Promise<unknown>>> = {};
	for (const [name, object] of Object.entries(OBJECTS))
		api[name] = Object.fromEntries(METHODS[object].map(m => [m, (args?: Record<string, unknown>) => ubus.call(object, m, args ?? {})]));
	return api as unknown as SewrApi;
}

/**
 * A call of a sewr method, for Ubus.batch, with its arguments typed; the
 * batch's replies are Result<Reply<O, M>> in the same order.
 */
export function sewrCall<O extends SewrObject, M extends SewrMethod<O>>(object: O, method: M, ...args: {} extends Args<O, M> ? [args?: Args<O, M>] : [args: Args<O, M>]): Call {
	return { object, method, params: (args[0] ?? {}) as Record<string, unknown> };
}

/**
 * A TIMEOUT after which the router may still carry the call out (api/
 * README.md, Errors: uncertain): ask before assuming either way (each
 * method's schema says what to ask). False for any other error, and for a
 * TIMEOUT of a read or a check, which ended with the call.
 */
export const isUncertain = (e: unknown): boolean =>
	e instanceof UbusError && e.hasStatus(UbusStatus.TIMEOUT) && UNCERTAIN.includes(`${e.object}.${e.method}`);
