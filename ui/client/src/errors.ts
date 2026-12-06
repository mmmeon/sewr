// The error convention (api/README.md, Errors) as a client reads it, and
// the errors this library throws of its own.
//
// A reply is one of: a ubus status (UbusError, kind 'status'), a refusal
// in an OK reply ({ refused: code, … }: nothing was done), busy (the
// refusal 'busy', with what's in the way as `what`: try again later), an
// uncertain TIMEOUT (isUncertain, api.ts: the router may still carry the
// call out, ask before assuming either way) or a result.

/**
 * What this library itself refuses or finds wrong, with a code to tell
 * it by and the values a message about it needs (never parse the
 * message: it's English, for logs; a client words the code)
 */
export class ClientError extends Error {
	readonly code: string;
	readonly params: Readonly<Record<string, string | number>>;

	constructor(code: string, message: string, params: Record<string, string | number> = {}) {
		super(message);
		this.name = new.target.name;
		this.code = code;
		this.params = params;
	}
}

/**
 * A reply's refusal: `{ refused: code, … }` in an OK reply, nothing done;
 * the code, or undefined for a result. Busy is the refusal 'busy', with
 * what's in the way as `what`.
 */
export const refusal = (r: unknown): string | undefined => {
	const code = r !== null && typeof r === 'object' ? (r as { refused?: unknown }).refused : undefined;
	return typeof code === 'string' ? code : undefined;
};
/** Whether a reply is the refusal 'busy': nothing was done, try again later. */
export const isBusy = (r: unknown) => refusal(r) === 'busy';

/**
 * what a busy reply says is in the way: 'command', 'job', 'session',
 * 'limit', 'queue' (api/README.md, Errors); undefined if it isn't busy
 */
export const busyWhat = (r: unknown): string | undefined => {
	const what = isBusy(r) ? (r as { what?: unknown }).what : undefined;
	return typeof what === 'string' ? what : undefined;
};

/** the codes the library's ClientErrors have (uci.ts, upload.ts) */
export const CLIENT_ERROR_CODES = ['timeout_range', 'timeout_refused', 'busy', 'refused', 'malformed', 'too_big', 'source_changed', 'not_taken'] as const;
