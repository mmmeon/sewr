// The session's whole ACL (`session access` without arguments), matched
// by the client (client/src/access.ts, aclAllows), against rpcd's own
// answer to each check, for each of the dev container's logins (dev.sh:
// root, limited, viewer, watcher, secrets, noaccess, wgviewer, wgadmin,
// wgonly), with no browser:
//
//   pnpm e2e:acl [--record]
//
// The checks: those every client asks at sign-in (the pages', the
// built-in definitions', the bar's, the notices'), those of the
// definitions the router lists (every contribution's, a menu page's
// whole), and some names the dev container's patterns match or don't
// (speedtest-monitor's `history *`). A local answer rpcd doesn't give
// fails; one it leaves open (rpcd is asked) is counted.
//
// --record also signs in as `aclpatterns`, a login it adds through
// ROUTER_SH (the dev container's by default) with a group of its own
// (ACL_PATTERNS: `*`, `?`, `[…]`, a backslash, a letter outside ASCII,
// patterns alike up to their wildcard in two files), and writes every
// login's ACL and rpcd's answers to client/test/fixtures/acl-rpcd.json,
// which client/test/access.test.ts checks aclAllows against. It removes
// the login and the group's files at the end, passed or failed (rpcd
// reloads twice).
//
// Only the dev container: localhost, and the board name e2e/gate.ts
// checks; there's no --i-know.

import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { type AccessCheck, aclAllows, accessKey, call, type Json, parseAcl, Ubus } from '../core/src/client.ts';
import { PAGES, pageChecks } from '../core/src/pages.ts';
import { BUILT_IN_ACCESS, driftNeeds, healthMore, noticesNeeds, searchFormChecks } from '../core/src/page-access.ts';
import { syncNeeds } from '../core/src/changes.ts';
import { extGuardsNeeds, extListNeeds } from '../core/src/access.ts';
import { checkExtensions } from '../core/src/ext.ts';
import { type PluginPage, pluginPageChecks } from '../core/src/plugin-page.ts';
import { extTexts } from '../core/src/views/ext-list.ts';
import { devGate, routerShell, shellGate } from './gate.ts';

const base = (process.env.SEWR_URL ?? 'http://127.0.0.1:8188').replace(/\/+$/, '');
const record = process.argv.includes('--record');
const LOGINS = ['root', 'limited', 'viewer', 'watcher', 'secrets', 'noaccess', 'wgviewer', 'wgadmin', 'wgonly'];
const FIXTURE = new URL('../client/test/fixtures/acl-rpcd.json', import.meta.url);

// the patterns' group, in two files: rpcd reads them in order, so `dup*`
// is listed on both sides of `dup?`
const ACL_PATTERNS: Record<string, Json> = {
	'zz-sewr-e2e-acl.json': {
		'zz-sewr-e2e-acl': {
			read: {
				ubus: {
					't-*': ['get*'], 'a?c': ['x'], 'b[xy]z': ['q'], 'esc\\*': ['e'], '*dot.': ['*'], 'mid*le': ['?'], 'café': ['?'], '[!m]n': ['r'], 'u[': ['v'],
					'dup*': ['a'], 'dup?': ['b'],
				},
				uci: ['cfg?', 'w*'],
				file: { '/p/*': ['read'], '/q/a?b': ['exec'] },
			},
		},
	},
	'zz-sewr-e2e-acl2.json': { 'zz-sewr-e2e-acl2': { read: { ubus: { 'dup*': ['c'] } } } },
};
const PATTERN_CHECKS: [string, string, string][] = [
	['ubus', 't-', 'get'], ['ubus', 't-x/y.z', 'getall'], ['ubus', 't', 'get'], ['ubus', 'abc', 'x'], ['ubus', 'ac', 'x'], ['ubus', 'abbc', 'x'],
	['ubus', 'bxz', 'q'], ['ubus', 'baz', 'q'], ['ubus', 'esc\\x', 'e'], ['ubus', 'esc*', 'e'], ['ubus', 'escx', 'e'], ['ubus', 'dot.', 'any'],
	['ubus', '.dot.', ''], ['ubus', 'dot', 'a'], ['ubus', 'middle', 'a'], ['ubus', 'midle', 'ab'], ['ubus', 'mid*le', '?'], ['ubus', 'café', 'x'],
	['ubus', 'cafe', 'x'], ['ubus', 'an', 'r'], ['ubus', 'mn', 'r'], ['ubus', 'u[', 'v'], ['ubus', 'u', 'v'],
	['ubus', 'dupx', 'a'], ['ubus', 'dupx', 'b'], ['ubus', 'dupx', 'c'], ['ubus', 'dupxy', 'a'], ['ubus', 'dupxy', 'b'],
	['uci', 'cfg1', 'read'], ['uci', 'cfg', 'read'], ['uci', 'cfg12', 'read'], ['uci', 'wireless', 'read'], ['uci', 'wireless', 'write'],
	['file', '/p/', 'read'], ['file', '/p/a/b', 'read'], ['file', '/q/axb', 'exec'], ['file', '/q/ab', 'exec'],
	['file', '/usr/bin/speedtest-monitor history 30', 'exec'], ['file', '/usr/bin/speedtest-monitor history ', 'exec'],
	['file', '/usr/bin/speedtest-monitor history', 'exec'], ['nosuch', 'x', 'y'],
	['access-group', 'zz-sewr-e2e-acl', 'read'], ['access-group', 'zz-sewr-e2e-acl', 'write'], ['access-group', 'sewr', 'read'],
];

let failures = 0;
const ok = (what: string, pass: boolean, more = '') => {
	console.log(`${pass ? 'ok  ' : 'FAIL'} ${what}${more ? ` (${more})` : ''}`);
	if (!pass) failures++;
};

const signIn = async (user: string) => {
	const ubus = new Ubus({ url: `${base}/ubus` });
	await ubus.login(user, process.env.SEWR_PASSWORD ?? '');
	return ubus;
};
const root = await signIn('root');
const gate = await devGate(base, false, async () => root);
const routerSh = routerShell();
const refuse = gate.refuse ?? (record ? shellGate(routerSh, gate.board?.hostname) : undefined);
if (refuse) {
	console.error(`refused: ${refuse}`);
	await root.logout();
	process.exit(2);
}
const router = (cmd: string, input?: string) => execFileSync(routerSh[0], [...routerSh.slice(1), cmd], { encoding: 'utf8', input }).trim();

// the checks every client asks at sign-in, and the listed definitions'
const startup = [...pageChecks(PAGES), ...BUILT_IN_ACCESS, ...searchFormChecks, ...syncNeeds, ...extListNeeds, ...extGuardsNeeds, ...driftNeeds, ...healthMore, ...noticesNeeds];
const list = await root.call<Json>('sewr-ext', 'list', { have: [] });
const ext = checkExtensions(extTexts(list, new Map()));
const extChecks = ext.definitions.flatMap(d => d.contributions).flatMap(c => [...c.checks, ...(c.slot === 'menu' ? pluginPageChecks(c.value as PluginPage) : [])]);
const checks = [...new Map([...startup, ...extChecks, ...PATTERN_CHECKS.map(([scope, object, fn]) => ({ scope, object, function: fn }))]
	.map(c => [accessKey(c), c])).values()];
console.log(`${checks.length} checks: ${new Set(startup.map(accessKey)).size} at sign-in, ${new Set(extChecks.map(accessKey)).size} of ${ext.definitions.length} definitions`);

// the login's ACL and rpcd's answer to each check
async function compare(user: string): Promise<{ acl: Json; answers: [string, string, string, boolean][] }> {
	const ubus = await signIn(user);
	try {
		const acl = await ubus.call<Json>('session', 'access', {});
		const parsed = parseAcl(acl);
		ok(`${user}: the whole ACL`, !!parsed, `${JSON.stringify(acl).length} bytes`);
		const replies = await ubus.batch<Json>(checks.map((c: AccessCheck) => call('session', 'access', { ...c })));
		const answers = checks.map((c, i): [string, string, string, boolean] => [c.scope, c.object, c.function, replies[i].ok && replies[i].data?.access === true]);
		const wrong: string[] = [];
		let open = 0;
		for (const [scope, object, fn, rpcd] of answers) {
			const local = parsed ? aclAllows(parsed, { scope, object, function: fn }) : undefined;
			if (local === undefined) open++;
			else if (local !== rpcd) wrong.push(`${scope} ${object} ${fn}: ${local}, rpcd ${rpcd}`);
		}
		ok(`${user}: every answer from the ACL is rpcd's`, wrong.length === 0, `${answers.filter(a => a[3]).length} of ${answers.length} allowed, ${open} left to rpcd${wrong.length ? `; ${wrong.join('; ')}` : ''}`);
		return { acl, answers };
	} finally {
		await ubus.logout().catch(() => {});
	}
}

const logins: Record<string, { acl: Json; answers: [string, string, string, boolean][] }> = {};
const files = Object.keys(ACL_PATTERNS).map(f => `/usr/share/rpcd/acl.d/${f}`);
try {
	if (record) {
		for (const [f, body] of Object.entries(ACL_PATTERNS)) router(`cat > /usr/share/rpcd/acl.d/${f}`, JSON.stringify(body));
		router('uci -q delete rpcd.aclpatterns; uci set rpcd.aclpatterns=login; uci set rpcd.aclpatterns.username=aclpatterns; '
			+ 'uci set rpcd.aclpatterns.password=\'$p$root\'; for g in sewr zz-sewr-e2e-acl zz-sewr-e2e-acl2; do uci add_list rpcd.aclpatterns.read=$g; done; '
			+ 'uci commit rpcd; /etc/init.d/rpcd reload');
		await new Promise(r => setTimeout(r, 2000));
	}
	for (const user of [...LOGINS, ...(record ? ['aclpatterns'] : [])]) logins[user] = await compare(user);
} finally {
	await root.logout().catch(() => {});
	if (record) router(`rm -f ${files.join(' ')}; uci -q delete rpcd.aclpatterns; uci commit rpcd; /etc/init.d/rpcd reload`);
}
if (record && failures === 0) {
	// the checks once, each login's answers as a string of 1 (allowed) and 0
	const recorded = Object.fromEntries(Object.entries(logins).map(([u, l]) => [u, { acl: l.acl, allowed: l.answers.map(a => (a[3] ? '1' : '0')).join('') }]));
	writeFileSync(FIXTURE, `${JSON.stringify({ checks: checks.map(c => [c.scope, c.object, c.function]), logins: recorded })}\n`);
	console.log(`wrote ${FIXTURE.pathname}`);
}
console.log(failures ? `${failures} failed` : 'passed');
process.exit(failures ? 1 : 0);
