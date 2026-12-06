// What the session may do, answered from its whole ACL (one `session
// access` without arguments) as rpcd answers each check, and asked check
// by check where the ACL can't answer the same: an rpcd that doesn't hand
// it out, a pattern rpcd matches in ways this doesn't, a few checks.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { ACL_FROM, aclAllows, type AccessCheck, accessKey, aclQuery, checkAccess, parseAcl, Ubus, ubusAccess, uciAccess } from '../src/index.ts';
import { type Answer, fakeFetch, type SentCall } from './fake.ts';

// rpcd's whole ACL and its own answer to each check, for each of the dev
// container's logins, recorded by e2e/acl.ts --record (OpenWrt 25.12.5,
// rpcd 2026.06.04~28faf640): the checks every client asks at sign-in, the
// dev container's definitions' and some of patterns; `aclpatterns` has a
// group of its own (ACL_PATTERNS in e2e/acl.ts) with `*`, `?`, `[…]`, a
// backslash and a letter outside ASCII in its names.
// (allowed: rpcd's answer to each of checks, 1 or 0)
const recorded: { checks: [string, string, string][]; logins: Record<string, { acl: unknown; allowed: string }> } =
	JSON.parse(readFileSync(new URL('./fixtures/acl-rpcd.json', import.meta.url), 'utf8'));

test('aclAllows: never an answer rpcd doesn\'t give, for every login and check recorded', () => {
	const logins = Object.keys(recorded.logins);
	assert.ok(['root', 'limited', 'viewer', 'noaccess', 'wgonly', 'aclpatterns'].every(l => logins.includes(l)), logins.join(' '));
	assert.ok(recorded.checks.length > 150, `${recorded.checks.length} checks`);
	for (const [login, { acl, allowed }] of Object.entries(recorded.logins)) {
		const parsed = parseAcl(acl);
		assert.ok(parsed, `${login}: the ACL as rpcd hands it out`);
		assert.equal(allowed.length, recorded.checks.length, login);
		let open = 0;
		for (const [i, [scope, object, fn]] of recorded.checks.entries()) {
			const rpcd = allowed[i] === '1';
			const local = aclAllows(parsed, { scope, object, function: fn });
			if (local === undefined) open++;
			else assert.equal(local, rpcd, `${login}: ${scope} ${object} ${fn}`);
		}
		// only the patterns this doesn't match as rpcd does leave a check to ask
		if (login !== 'aclpatterns' && login !== 'root') assert.equal(open, 0, login);
	}
});

const acl = (ubus: Record<string, string[]>, more: object = {}) => parseAcl({ ubus: { session: ['access'], ...ubus }, ...more })!;
const allows = (a: ReturnType<typeof parseAcl>, object: string, fn: string, scope = 'ubus') => aclAllows(a!, { scope, object, function: fn });

test('aclAllows: rpcd\'s fnmatch without flags: * and ? across anything, a backslash itself', () => {
	const a = acl({ 't-*': ['get*'], 'a?c': ['x'], 'esc\\*': ['e'], 'mid*le': ['?'] });
	assert.equal(allows(a, 't-', 'get'), true);
	assert.equal(allows(a, 't-x/y.z', 'getall'), true, '* crosses / and .');
	assert.equal(allows(a, 't', 'get'), false);
	assert.equal(allows(a, 't-x', 'set'), false);
	assert.equal(allows(a, 'abc', 'x'), true);
	assert.equal(allows(a, 'ac', 'x'), false);
	assert.equal(allows(a, 'abbc', 'x'), false);
	assert.equal(allows(a, 'esc\\x', 'e'), true, 'FNM_NOESCAPE: the backslash is itself');
	assert.equal(allows(a, 'esc*', 'e'), false);
	assert.equal(allows(a, 'middle', 'a'), true);
	assert.equal(allows(a, 'midle', 'ab'), false, '? is one character');
	assert.equal(allows(a, 'session', 'access'), true);
	assert.equal(allows(a, 'x', 'y', 'uci'), false, 'a scope it hasn\'t');
	const u = acl({}, { uci: { 'cfg?': ['read'], 'w*': ['read'] } });
	assert.equal(allows(u, 'cfg1', 'read', 'uci'), true);
	assert.equal(allows(u, 'wireless', 'write', 'uci'), false);
});

test('aclAllows: a pattern with [ or a name outside ASCII left to rpcd, unless what comes before the pattern rules it out', () => {
	const a = acl({ 'b[xy]z': ['q'], 'café': ['?'], 'u[': ['v'], 'sewr': ['info'] });
	assert.equal(allows(a, 'bxz', 'q'), undefined);
	assert.equal(allows(a, 'baz', 'q'), undefined);
	assert.equal(allows(a, 'abc', 'q'), false, 'not b…: no [ pattern can match');
	assert.equal(allows(a, 'café', 'x'), undefined);
	assert.equal(allows(a, 'u[', 'v'), undefined);
	assert.equal(allows(a, 'sewr', 'info'), true, 'allowed by another entry: whatever the others say');
	assert.equal(allows(a, 'sewr', 'notices'), false);
	assert.equal(allows(acl({ 'x*': ['[ab]'] }), 'xy', 'a'), undefined);
	assert.equal(allows(acl({ 'x*': ['[ab]'] }), 'yx', 'a'), false, 'the object rules it out');
});

test('aclAllows: patterns alike up to their first wildcard may have lost functions to JSON\'s last key: not denied from the ACL', () => {
	// rpcd's `"dup*": ["a"], "dup?": ["b"], "dup*": ["c"]`, as JSON.parse keeps it
	const a = acl({ 'dup*': ['c'], 'dup?': ['b'], 'other': ['x'] });
	assert.equal(allows(a, 'dupx', 'c'), true);
	assert.equal(allows(a, 'dupx', 'a'), undefined, 'rpcd allows it');
	assert.equal(allows(a, 'other', 'y'), false);
	assert.equal(allows(acl({ 'dup': ['a'], 'dup*': ['b'] }), 'dupe', 'c'), undefined);
	assert.equal(allows(acl({ 'dup': ['a'], 'dux*': ['b'] }), 'dupe', 'c'), false);
});

test('parseAcl: only rpcd\'s whole ACL, one that has session access (it was just called)', () => {
	assert.ok(parseAcl({ ubus: { session: ['access'] } }));
	assert.ok(parseAcl({ ubus: { 'sess*': ['acc?ss'] } }));
	assert.equal(parseAcl({ access: false }), undefined, 'a check\'s answer');
	assert.equal(parseAcl({}), undefined);
	assert.equal(parseAcl({ ubus: { sewr: ['info'] } }), undefined, 'without session access');
	assert.equal(parseAcl({ ubus: { session: 'access' } }), undefined);
	assert.equal(parseAcl({ ubus: { session: ['access', 1] } }), undefined);
	assert.equal(parseAcl({ ubus: [] }), undefined);
	assert.equal(parseAcl(null), undefined);
	assert.equal(parseAcl([]), undefined);
});

// a router whose rpcd answers session access from grants (scope, object,
// function patterns), handing out the whole ACL as rpcd does unless told
// otherwise
function rpcd(grants: Record<string, Record<string, string[]>>, whole: (c: SentCall) => Answer | undefined = () => undefined) {
	const allowed = (p: Record<string, unknown>) => {
		const re = (s: string) => new RegExp(`^${s.replace(/[.+^${}()|\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`);
		return Object.entries(grants[String(p.scope ?? 'ubus')] ?? {}).some(([o, fs]) => re(o).test(String(p.object)) && fs.some(f => re(f).test(String(p.function))));
	};
	const f = fakeFetch(c => {
		if (c.object !== 'session' || c.method !== 'access') return { result: [3] };
		if (c.params.object === undefined) return whole(c) ?? { result: [0, grants] };
		return { result: [0, { access: allowed(c.params) }] };
	});
	return { ...f, ubus: new Ubus({ url: '/ubus', fetch: f.fetch, sid: 'abc' }) };
}

const GRANTS = { ubus: { session: ['access'], 'sewr-*': ['list', 'info'], uci: ['get'] }, uci: { dhcp: ['read'] } };
const many = (n: number): AccessCheck[] => [...Array(n).keys()].map(i => ubusAccess(`sewr-${i % 2 ? 'x' : 'y'}${i}`, i % 3 ? 'list' : 'set'));
const asked = (sent: SentCall[]) => sent.map(c => (c.params.object === undefined ? 'acl' : `${c.params.object}.${c.params.function}`));

test(`checkAccess: ${ACL_FROM} checks or more from the whole ACL, in one call; the same answers as check by check`, async () => {
	const checks = [...many(ACL_FROM - 2), uciAccess('dhcp', 'read'), uciAccess('dhcp', 'write')];
	const { ubus, sent } = rpcd(GRANTS);
	const answers = await checkAccess(ubus, checks);
	assert.deepEqual(asked(sent), ['acl']);
	const one = rpcd(GRANTS, () => ({ result: [2] }));
	const each = await checkAccess(one.ubus, checks);
	assert.equal(one.sent.length, 1 + checks.length, 'refused: asked check by check');
	assert.deepEqual(answers, each);
	assert.equal(answers.get(accessKey(uciAccess('dhcp', 'read'))), true);
	assert.equal(answers.get(accessKey(uciAccess('dhcp', 'write'))), false);
	assert.equal(answers.size, checks.length);
});

test('checkAccess: fewer checks asked one by one, as before', async () => {
	const { ubus, sent } = rpcd(GRANTS);
	const answers = await checkAccess(ubus, many(ACL_FROM - 1));
	assert.equal(sent.length, ACL_FROM - 1);
	assert.ok(!asked(sent).includes('acl'));
	assert.equal(answers.size, ACL_FROM - 1);
});

test('checkAccess: an rpcd that doesn\'t hand out the ACL, or a check it leaves open, asked one by one in a second request', async () => {
	const checks = many(ACL_FROM);
	for (const whole of [{ result: [2] }, { result: [0, { access: false }] }, { result: [0, {}] }] as Answer[]) {
		const { ubus, sent } = rpcd(GRANTS, () => whole);
		const answers = await checkAccess(ubus, checks);
		assert.deepEqual(asked(sent), ['acl', ...checks.map(c => `${c.object}.${c.function}`)], JSON.stringify(whole));
		assert.equal(answers.get(accessKey(checks[1])), true);
	}
	// a pattern with [: only the checks it may match are asked
	const { ubus, sent } = rpcd(GRANTS, () => ({ result: [0, { ...GRANTS, ubus: { ...GRANTS.ubus, 'sewr-x[13]': ['set'] } }] }));
	const answers = await checkAccess(ubus, checks);
	const open = checks.filter(c => c.object.startsWith('sewr-x') && c.function === 'set');
	assert.ok(open.length > 0);
	assert.deepEqual(asked(sent), ['acl', ...open.map(c => `${c.object}.${c.function}`)]);
	assert.equal(answers.size, checks.length);
});

test('checkAccess: a session gone throws, whole ACL or not; nothing asked again', async () => {
	const gone = { error: { code: -32002, message: 'Access denied' } };
	const { ubus, sent } = rpcd(GRANTS, () => gone);
	await assert.rejects(checkAccess(ubus, many(ACL_FROM)), (e: any) => e.accessDenied);
	assert.equal(sent.length, 1);
});

test('aclQuery: its calls go with others in a request; the answers from their replies', async () => {
	const checks = many(ACL_FROM);
	const q = aclQuery(checks);
	assert.equal(q.calls.length, 1);
	const { ubus } = rpcd(GRANTS);
	const replies = await ubus.batch([{ object: 'system', method: 'board' }, ...q.calls]);
	const answers = q.answers(replies.slice(1));
	assert.equal(answers.size, checks.length);
	assert.equal(aclQuery(many(3)).calls.length, 3);
});
