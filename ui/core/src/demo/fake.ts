// A fake router in the process, for the tests and for `sewr --demo`: a
// /ubus endpoint that answers each call from a handler, and rpcd's uci
// object with the sewr plugin's apply, confirm and rollback (its contract:
// api/ubus/sewr.json, procedures.md). Nothing here sends anything.
import { Ubus } from '../client.ts';

// uhttpd's answers for an expired session or an ACL miss, and for a
// missing object
export const denied = { error: { code: -32002, message: 'Access denied' } };
export const notFound = { error: { code: -32000, message: 'Object not found' } };

export interface FakeCall {
	sid: string;
	object: string;
	method: string;
	params: any;
}

// A fake /ubus endpoint: handle() answers each call with a reply ({ result }
// or { error }; undefined: no such object). The link can go down (no
// answer at all), the answer to one call can get lost after the router
// handled it, a request can go unanswered, a call can get another reply,
// and the session can expire. log: false keeps no list of the calls (a
// demo that runs for hours).
export function endpoint(handle: (c: FakeCall) => object | undefined, opts: { reverse?: boolean; log?: boolean } = {}) {
	const log = opts.log ?? true;
	const s = {
		bodies: [] as any[],      // each request body as sent
		requests: [] as string[][], // object.method of each call, per request
		calls: [] as string[],    // object.method of every call
		down: false,
		loseReply: undefined as string | undefined, // e.g. 'uci.confirm', once
		expired: false,
		// a request with a call this matches gets no answer and isn't handled
		drop: undefined as ((c: FakeCall) => boolean) | undefined,
		// a reply instead of the handler's (e.g. a status), when it returns one
		override: undefined as ((c: FakeCall) => object | undefined) | undefined,
		// sees every call after it's handled (e.g. to let time pass)
		onCall: undefined as ((c: FakeCall) => void) | undefined,
	};
	const fetch = async (_url: string, init: RequestInit) => {
		if (s.down) throw new TypeError('fetch failed');
		const body = JSON.parse(init.body as string);
		if (log) s.bodies.push(body);
		const list: any[] = Array.isArray(body) ? body : [body];
		const calls = list.map((r): FakeCall => ({ sid: r.params[0], object: r.params[1], method: r.params[2], params: r.params[3] }));
		if (s.drop && calls.some(s.drop)) throw new TypeError('fetch failed');
		if (log) s.requests.push(list.map(r => `${r.params[1]}.${r.params[2]}`));
		let lost = false;
		const replies = list.map(r => {
			const [sid, object, method, params] = r.params;
			const key = `${object}.${method}`;
			if (log) s.calls.push(key);
			if (key === s.loseReply) {
				s.loseReply = undefined;
				lost = true;
			}
			const c = { sid, object, method, params };
			const reply = s.expired ? denied : s.override?.(c) ?? handle(c) ?? notFound;
			s.onCall?.(c);
			return { jsonrpc: '2.0', id: r.id, ...reply };
		});
		if (lost) throw new TypeError('fetch failed');
		if (opts.reverse) replies.reverse();
		return new Response(JSON.stringify(Array.isArray(body) ? replies : replies[0]));
	};
	return Object.assign(s, { fetch, ubus: new Ubus({ url: '/ubus', fetch }) });
}

// /etc/config/system as rpcd's `uci get` answers (dev container)
export const systemSection = {
	'.anonymous': true, '.type': 'system', '.name': 'cfg01e48a',
	hostname: 'OpenWrt', timezone: 'GMT0', zonename: 'UTC', ttylogin: '0', log_size: '128', urandom_seed: '0',
};
export const ntpSection = {
	'.anonymous': false, '.type': 'timeserver', '.name': 'ntp',
	enabled: '1', enable_server: '0', server: ['0.openwrt.pool.ntp.org', '1.openwrt.pool.ntp.org'],
};

type Change = [string, string, string?, string?];
// a staged change and the config it's in
type Staged = [config: string, ...change: Change];

export type Section = Record<string, unknown>;

// libuci's name for an anonymous section: its place in the file and a hash
// of its type, so names move with the sections before them
const anonymousName = (index: number, type: string) =>
	`cfg${index.toString(16).padStart(2, '0')}${[...type].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 65536, 7).toString(16).padStart(4, '0')}`;

// rpcd's uci object for some configs (/etc/config/system unless given),
// statuses as the dev container answers over /ubus: staged changes (get
// shows them, sections added, deleted and moved included); session.access;
// and the sewr plugin (packages/sewr/root/usr/share/rpcd/ucode/sewr): apply
// with a rollback when the timeout runs out (now() is the router's clock),
// pending, confirm after the holdoff, rollback, how the last apply ended;
// its refusals as { refused } (api/README.md, Errors).
// This client's session is 'mine' (calls with the anonymous sid); a Ubus
// with another sid on the same fetch plays a client of another session,
// which has nothing staged. otherApply() and luciConfirm() play other
// clients; commit() plays an apply that renames anonymous sections.
// commits: an apply commits what's staged, as rpcd's does, and a rollback
// (or the timeout) puts the files back as they were (the demo); without
// it the files stay as they were until a test commits (commit()).
// log: false keeps no list of the calls (endpoint()).
// On endpoint(), so with its hooks.
export function uciRouter(now: () => number = Date.now, configs: Record<string, Section[]> = { system: [systemSection, ntpSection] },
	opts: { commits?: boolean; log?: boolean } = {}) {
	const copy = (files: Record<string, Section[]>) => Object.fromEntries(Object.entries(files).map(([c, list]) => [c, list.map(x => ({ ...x }))]));
	const base = copy(configs);
	// the files before the apply that waits (commits)
	let before: Record<string, Section[]> | null = null;
	const restore = () => {
		if (!before) return;
		for (const c of Object.keys(base)) delete base[c];
		Object.assign(base, before);
		before = null;
	};
	// a config as staged: the file's sections with the staged changes on top
	const view = (config: string) => {
		const list = (base[config] ?? []).map(x => ({ ...x }));
		for (const [c, op, sec, opt, val] of s.staged) {
			if (c !== config) continue;
			const x = list.find(v => v['.name'] === sec);
			if (op === 'add') list.push({ '.anonymous': !s.named.has(sec), '.type': opt, '.name': sec });
			// a named add: the section's type where a value would be (on an
			// existing section: its new type, options kept)
			else if (op === 'set' && val === undefined) {
				if (x) x['.type'] = opt;
				else list.push({ '.anonymous': false, '.type': opt, '.name': sec });
			} else if (!x) continue;
			else if (op === 'set') x[opt!] = val;
			else if (op === 'remove' && opt) delete x[opt];
			else if (op === 'remove') list.splice(list.indexOf(x), 1);
			else if (op === 'list-add') x[opt!] = [...(Array.isArray(x[opt!]) ? x[opt!] as string[] : []), val];
			else if (op === 'order') list.splice(Number(opt), 0, ...list.splice(list.indexOf(x), 1)); // the index where an option would be
		}
		return list;
	};
	// by name or as '@type[index]'
	const section = (config: string, name: string) => {
		const list = view(config);
		const m = name.match(/^@(.+)\[(-?\d+)\]$/);
		return m ? list.filter(v => v['.type'] === m[1]).at(Number(m[2])) : list.find(v => v['.name'] === name);
	};
	const stage = (config: string, ...changes: Change[]) => s.staged.push(...changes.map((c): Staged => [config, ...c]));
	const stageValues = (config: string, name: string, values: Record<string, unknown>) => {
		for (const [k, v] of Object.entries(values))
			if (Array.isArray(v)) stage(config, ['remove', name, k], ...v.map((x): Change => ['list-add', name, k, x]));
			else if (v === '') stage(config, ['remove', name, k]);
			else stage(config, ['set', name, k, String(v)]);
	};
	const st = (n: number) => ({ result: [n] });
	const ended = (result: string) => {
		const slot = s.slot!;
		s.last = { token: slot.token, session: slot.session, sent: slot.sent, result };
		s.ended[slot.token] = result;
		s.slot = null;
	};
	// rpcd's rollback: the old files back, the changes staged again
	const rollback = (result: string) => {
		restore();
		s.staged = [...s.applied, ...s.staged];
		s.applied = [];
		ended(result);
	};
	const secs = (ms: number) => Math.max(0, Math.ceil(ms / 1000));
	const settle = (method: 'confirm' | 'rollback') => (p: any) => {
		if (p.token in s.ended) return { result: [0, { ended: s.ended[p.token] }] };
		if (!s.slot) return st(5);
		if (p.token !== s.slot.token) return { result: [0, { refused: 'pending' }] };
		if (method === 'rollback') {
			if (s.slot.session !== caller) return { result: [0, { refused: 'not_own' }] };
			rollback('rolled-back');
			return { result: [0, { ended: 'rolled-back' }] };
		}
		if (now() < s.slot.sent + 4000) return { result: [0, { refused: 'holdoff', wait: secs(s.slot.sent + 4000 - now()) }] };
		s.applied = [];
		before = null;
		ended('confirmed');
		return { result: [0, { confirmed: true }] };
	};
	const handlers: Record<string, (p: any) => unknown> = {
		'uci.get': p => {
			if (!(p.config in base)) return st(4);
			if (!p.section) {
				const all = view(p.config).map((v, i): Section => ({ ...v, '.index': i }))
					.filter(v => !p.type || v['.type'] === p.type);
				return { result: [0, { values: Object.fromEntries(all.map(v => [v['.name'], v])) }] };
			}
			const v = section(p.config, p.section);
			return { result: v ? [0, { values: v }] : [0] };
		},
		// values are staged as sets, as rpcd does
		'uci.add': p => {
			// rpcd names an add by its place and type (realNames): after a revert
			// the next add gets the same name; else a counter, easier to read
			const name = p.name ?? (s.realNames ? anonymousName(view(p.config).length, p.type) : `cfg${String(++s.added).padStart(6, '0')}`);
			if (p.name) s.named.add(name);
			// rpcd lists a named add as a set of the section
			stage(p.config, p.name ? ['set', name, p.type] : ['add', name, p.type]);
			stageValues(p.config, name, p.values ?? {});
			return { result: [0, { section: name }] };
		},
		'uci.set': p => {
			const name = section(p.config, p.section)?.['.name'] as string | undefined;
			if (!name) return st(4);
			if (Object.values(p.values).some(v => Array.isArray(v) && !v.length)) return st(2);
			stageValues(p.config, name, p.values);
			return st(0);
		},
		'uci.delete': p => {
			const x = section(p.config, p.section);
			const name = x?.['.name'] as string | undefined;
			if (!name) return st(4);
			// none of the options there: NOT_FOUND, nothing staged
			const options: string[] = p.options ?? (p.option ? [p.option] : []);
			if (options.length && !options.some(o => o in x!)) return st(4);
			if (!p.option && !p.options) stage(p.config, ['remove', name]);
			for (const o of p.options ?? (p.option ? [p.option] : [])) stage(p.config, ['remove', name, o]);
			return st(0);
		},
		// rpcd records the sections whose place changed
		'uci.order': p => {
			for (const name of p.sections) if (!section(p.config, name)) return st(4);
			p.sections.forEach((name: string, i: number) => {
				if (view(p.config).findIndex(v => v['.name'] === name) !== i) stage(p.config, ['order', name, String(i)]);
			});
			return st(0);
		},
		// the plugin's committed configs: the files, nothing staged on them
		'sewr.committed': p => ({
			result: [0, { configs: Object.fromEntries((p.configs as string[]).filter(c => c in base)
				.map(c => [c, Object.fromEntries(base[c].map((v, i): [string, Section] => [v['.name'] as string, { ...v, '.index': i }]))])) }],
		}),
		'uci.changes': () => {
			if (caller !== 'mine') return { result: [0, { changes: {} }] };
			const changes: Record<string, Change[]> = {};
			for (const [c, ...change] of s.staged) (changes[c] ??= []).push(change);
			return { result: [0, { changes }] };
		},
		'uci.revert': p => (s.staged = s.staged.filter(([c]) => c !== p.config), st(0)),
		'sewr.apply': p => {
			// as the plugin: a timeout out of range is refused, not changed
			const t = p.timeout ?? 90;
			if (!Number.isInteger(t) || t < 30 || t > 600) return st(2);
			// (an outside tool holds the lock while it arms; its rollback blocks)
			if (s.externalArming) return { result: [0, { refused: 'busy', what: 'external' }] };
			if (s.slot) return { result: [0, { refused: 'pending' }] };
			if (s.externalBlocks) return { result: [0, { refused: 'pending', external: s.externalBlocks }] };
			if (!s.staged.length) return st(5);
			if (opts.commits) {
				// the configs as staged become the files
				before = copy(base);
				const touched = [...new Set(s.staged.map(([c]) => c))].filter(c => c in base);
				Object.assign(base, Object.fromEntries(touched.map(c => [c, view(c)])));
			}
			s.applied = s.staged;
			s.staged = [];
			s.slot = { token: `token${++s.tokens}`, session: caller, deadline: now() + t * 1000, sent: now() };
			return { result: [0, { token: s.slot.token, remaining: t, holdoff: 4 }] };
		},
		'sewr.pending': () => {
			if (!s.slot) return {
				result: [0, {
					pending: false,
					...(s.last && s.mayConfirm ? { last: { result: s.last.result, own: s.last.session === caller, age: secs(now() - s.last.sent) } } : {}),
					...s.external,
				}],
			};
			return {
				result: [0, {
					pending: true, own: s.slot.session === caller, ...(s.mayConfirm ? { token: s.slot.token } : {}),
					remaining: secs(s.slot.deadline - now()), holdoff: secs(s.slot.sent + 4000 - now()),
					...s.external,
				}],
			};
		},
		'sewr.confirm': settle('confirm'),
		'sewr.rollback': settle('rollback'),
		// the plugin's record of confirmed applies (set by a test)
		'sewr.history': () => ({ result: [0, s.history] }),
		// a check's answer, or (no object) the whole ACL as rpcd hands it out:
		// the grants with session access itself, refused as an older rpcd
		// refuses it (aclRefused)
		'session.access': p => {
			if (p?.object !== undefined) return { result: [0, { access: s.grants.has(`${p.scope}:${p.object}:${p.function}`) }] };
			if (s.aclRefused) return { result: [2] };
			const acl: Record<string, Record<string, string[]>> = { ubus: { session: ['access'] } };
			for (const g of s.grants) {
				const [scope, rest] = [g.slice(0, g.indexOf(':')), g.slice(g.indexOf(':') + 1)];
				const [object, fn] = [rest.slice(0, rest.lastIndexOf(':')), rest.slice(rest.lastIndexOf(':') + 1)];
				((acl[scope] ??= {})[object] ??= []).push(fn);
			}
			return { result: [0, acl] };
		},
	};
	// the session of the call being handled
	let caller = 'mine';
	const s = Object.assign(endpoint(({ sid, object, method, params }) => {
		caller = s.mine(sid) ? 'mine' : sid;
		// rpcd's timer runs out
		if (s.slot && now() >= s.slot.deadline) rollback('timed-out');
		// the plugin's queue: a call that waited too long, unrun
		const k = `${object}.${method}`;
		if (s.queued.has(k)) {
			s.queued.delete(k);
			return { result: [0, { refused: 'busy', what: 'queue' }] };
		}
		return handlers[`${object}.${method}`]?.(params) as object | undefined;
	}, { log: opts.log }), {
		staged: [] as Staged[],
		named: new Set<string>(), // sections added with a name
		applied: [] as Staged[],
		// the apply rpcd waits for (deadline, sent: ms, router's clock)
		slot: null as { token: string; session: string; deadline: number; sent: number } | null,
		last: null as { token: string; session: string; sent: number; result: string } | null,
		ended: {} as Record<string, string>, // how applies ended, by token
		mayConfirm: true, // pending hands out the token
		// outside tools' rollbacks (docs/external-tools.md, A): what pending
		// adds in every variant (external, external_more, …; null: none, as
		// a router whose sewr predates them), the tool whose rollback
		// refuses apply, and whether one holds the lock while it arms
		external: null as Record<string, unknown> | null,
		externalBlocks: null as string | null,
		externalArming: false,
		queued: new Set<string>(), // 'sewr.METHOD': answered busy (the queue) once, unrun
		// whether a session id is this client's (the anonymous one; a test of a
		// new login adds its new id)
		mine: (sid: string) => /^0+$/.test(sid),
		grants: new Set<string>(), // what session.access allows, 'scope:object:function'
		aclRefused: false, // session.access without a check refused (an older rpcd): asked check by check
		history: { records: [] as unknown[], keep: { records: 20, bytes: 65536 } }, // what sewr history answers
		added: 0,
		realNames: false,
		tokens: 0,
		// a config's file as it is now (a copy)
		file(config = Object.keys(base)[0]): Section[] {
			return (base[config] ?? []).map(x => ({ ...x }));
		},
		// the staged changes of one config, as `uci changes` lists them
		changes(config = Object.keys(base)[0]): Change[] {
			return s.staged.filter(([c]) => c === config).map(([, ...change]) => change);
		},
		// this session's changes to a config are applied and confirmed (or
		// another session's, when given as a function of the sections):
		// libuci writes the file, and anonymous sections get names by their
		// new places
		commit(config = Object.keys(base)[0], edit?: (sections: Section[]) => Section[]) {
			const list = edit ? edit(view(config)) : view(config);
			base[config] = list.map((x, i) => (x['.anonymous'] ? { ...x, '.name': anonymousName(i, x['.type'] as string) } : x));
			if (!edit) s.staged = s.staged.filter(([c]) => c !== config);
		},
		// another session (or LuCI) applies; its changes aren't staged here
		otherApply(timeout = 30) {
			s.slot = { token: 'other', session: 'other', deadline: now() + timeout * 1000, sent: now() };
		},
		// LuCI confirms the waiting apply: the slot is cleared, nothing recorded
		luciConfirm() {
			s.slot = null;
			s.applied = [];
			before = null;
		},
		// the apply rolls back and nothing records it (a plain uci rollback,
		// as far as a client can tell)
		unrecordedRollback() {
			restore();
			s.staged = [...s.applied, ...s.staged];
			s.applied = [];
			s.slot = null;
		},
	});
	return s;
}
