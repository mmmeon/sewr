// A stand-in for uhttpd's /ubus: a fetch that answers each JSON-RPC call
// of a request with what answer() gives for it, and keeps the calls.

export interface SentCall {
	sid: string;
	object: string;
	method: string;
	params: Record<string, unknown>;
}

// answer: a JSON-RPC reply's result ([status] or [0, data]) or error
export type Answer = { result: unknown[] } | { error: { code: number; message: string } };

export function fakeFetch(answer: (c: SentCall) => Answer) {
	const sent: SentCall[] = [];
	const fetch = async (_url: string, init: RequestInit): Promise<Response> => {
		const body = JSON.parse(String(init.body)) as { id: number; params: [string, string, string, Record<string, unknown>] }[];
		const replies = body.map(({ id, params: [sid, object, method, params] }) => {
			const c = { sid, object, method, params };
			sent.push(c);
			return { jsonrpc: '2.0', id, ...answer(c) };
		});
		return new Response(JSON.stringify(replies), { status: 200, headers: { 'content-type': 'application/json' } });
	};
	return { fetch, sent };
}
