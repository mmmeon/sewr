// api/ubus/*.json, the contract of sewr's ubus objects, against what it
// describes: the rules tools/ubus-contract.ts --lint holds any contract to
// (contractProblems: the envelope, each plugin's method table, the ACL
// file's grants), then what's sewr's own: procedures.md's anchors, the
// API version, the guard kinds and the replies recorded from a dev
// container (core/src/demo/recorded.json). Runs without a router; the
// validator is tools/json-schema.ts (the subset api/README.md lists).
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { unknownKeywords, validate } from '../../tools/json-schema.ts';
import { contractProblems, pluginMethods } from '../../tools/ubus-contract.ts';

const repo = new URL('../../../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, repo), 'utf8');
const API = 'api/ubus/';

const envelope = JSON.parse(read(`${API}envelope.schema.json`));
const files = readdirSync(new URL(API, repo)).filter(f => f.endsWith('.json') && f !== 'envelope.schema.json').sort();
const contracts: Record<string, any> = Object.fromEntries(files.map(f => {
	const c = JSON.parse(read(API + f));
	return [c.object, c];
}));

// --- the plugins' method tables, and the rules every contract is held to

const PLUGINS = [
	'packages/sewr/root/usr/share/rpcd/ucode/sewr',
	...readdirSync(new URL('packages/sewr/root/usr/share/sewr/rpcd/', repo)).filter(f => /^sewr-[a-z]+$/.test(f)).sort()
		.map(f => `packages/sewr/root/usr/share/sewr/rpcd/${f}`),
];

// each plugin's source by the object it registers
const sources: Record<string, string> = Object.fromEntries(PLUGINS.map(path => {
	const src = read(path);
	const object = src.match(/^return \{ '([a-z-]+)': methods \};$/m)?.[1] ?? src.match(/^(?:const )?objects = \{ '([a-z-]+)': methods \};$/m)?.[1];
	assert.ok(object, `${path}: no object name`);
	return [object, src];
}));
const plugins = Object.fromEntries(Object.entries(sources).map(([o, src]) => [o, pluginMethods(src)]));

test('a contract per plugin object, and nothing else', () => {
	assert.deepEqual(Object.keys(contracts).sort(), Object.keys(plugins).sort());
	assert.equal(Object.keys(plugins).length, 11);
	let methods = 0;
	for (const table of Object.values(plugins)) methods += Object.keys(table).length;
	assert.equal(methods, 100);
});

// the rules an app's contract is held to (tools/ubus-contract.ts --lint):
// named after its object, the envelope, the validator's schema subset,
// every $ref and pattern good, statuses named right, refusals exactly
// what the results answer, args closed with the session uhttpd's, the
// ACL file's grants, and the plugin's methods, argument names and types
test('each contract passes the contract rules, held to the ACL file and its plugin', () => {
	assert.deepEqual(unknownKeywords(envelope), []);
	const acl = JSON.parse(read('packages/sewr/root/usr/share/rpcd/acl.d/sewr.json'));
	for (const f of files) {
		const c = JSON.parse(read(API + f));
		assert.deepEqual(contractProblems(c, { file: API + f, acl, source: sources[c.object] ?? '' }), [], f);
	}
});

test('the pages the contracts point to are there', () => {
	const procedures = read(`${API}procedures.md`);
	const anchors = new Set([...procedures.matchAll(/^#+ (.+)$/gm)].map(m => m[1].toLowerCase().replace(/[^a-z0-9 -]/g, '').replace(/ /g, '-')));
	for (const [object, c] of Object.entries(contracts)) {
		const sees = [...(c.see ?? []), ...Object.values<any>(c.methods).flatMap(d => d.see ?? [])];
		for (const s of sees) {
			const [file, anchor] = s.split('#');
			assert.equal(file, 'procedures.md', `${object}: ${s}`);
			assert.ok(anchors.has(anchor), `${object}: no #${anchor} in procedures.md`);
		}
	}
});

test('sewr info: its contract version is the one api/README.md gives, its guard kinds sewr-ext\'s and the clients\'', async () => {
	const api = read('packages/sewr/root/usr/share/rpcd/ucode/sewr').match(/^const API = (\d+);$/m)?.[1];
	assert.ok(api, 'API in the sewr plugin');
	assert.match(read('api/README.md'), new RegExp(`\\\`api\\\` is ${api}\\b`), 'api/README.md says the same version');
	const ext = read('packages/sewr/root/usr/share/ucode/sewr/ext.uc');
	const kinds = [...(ext.match(/GUARD_KINDS = \[([^\]]*)\]/)?.[1] ?? '').matchAll(/'([A-Za-z]+)'/g)].map(m => m[1]);
	const cases = [...read('packages/sewr/root/usr/share/sewr/rpcd/sewr-ext').matchAll(/^\tcase '([A-Za-z]+)':$/gm)].map(m => m[1]);
	assert.deepEqual(kinds, cases, 'sewr-ext answers exactly the kinds sewr.ext lists');
	const { GUARD_KINDS } = await import('../src/ext.ts');
	assert.deepEqual([...kinds].sort(), [...GUARD_KINDS].sort(), 'the clients know the same kinds');
	assert.equal(Number(ext.match(/^export const FORMAT = (\d+);$/m)?.[1]), 2);
});

// --- the recorded replies

const recorded: { pages: Record<string, { object: string; method: string; params: any; reply: { result?: any[]; error?: unknown } }[]> } =
	JSON.parse(read('ui/core/src/demo/recorded.json'));

// Recorded replies the contract says are out of date: exactly the errors
// each is expected to give (anything else fails), and why. Once one is
// re-recorded and passes, the test fails until its entry goes.
const STALE: Record<string, { errors: string[]; why: string }> = {
};
// statuses every method can answer (api/README.md)
const COMMON = new Set([2, 7, 9]);

test('every recorded sewr reply fits its method\'s result schema, and every call its arguments', () => {
	const calls = Object.values(recorded.pages).flat().filter(c => c.object === 'sewr' || c.object.startsWith('sewr-'));
	const failing = new Set<string>();
	let checked = 0;
	for (const call of calls) {
		const name = `${call.object}.${call.method}`;
		const c = contracts[call.object];
		const d = c?.methods[call.method];
		assert.ok(d, `${name}: recorded, but in no contract`);
		const params = validate(d.args, call.params ?? {}, c);
		assert.deepEqual(params, [], `${name}: recorded arguments`);
		const r = call.reply.result;
		if (!Array.isArray(r)) continue;
		if (r[0] !== 0) {
			assert.ok(COMMON.has(r[0]) || d.statuses.some((s: any) => s.status === r[0]), `${name}: status ${r[0]} isn't in its contract`);
			continue;
		}
		checked++;
		const errs = validate(d.result, r[1], c);
		if (errs.length) failing.add(name);
		assert.deepEqual(errs, STALE[name]?.errors ?? [], `${name}: ${STALE[name]?.why ?? 'its reply'}`);
	}
	assert.ok(checked >= 25, `only ${checked} recorded sewr replies`);
	assert.deepEqual([...failing].sort(), Object.keys(STALE).sort(), 'the stale list is what fails: drop what passes now');
});

test('the validator: the subset behaves', () => {
	const s = {
		type: 'object', required: ['a'], additionalProperties: false,
		properties: { a: { anyOf: [{ $ref: '#/$defs/n' }, { type: 'null' }] }, b: { type: 'string', pattern: '^x' } },
		$defs: { n: { type: 'integer', minimum: 1 } },
	};
	assert.equal(validate(s, { a: 1 }).length, 0);
	assert.equal(validate(s, { a: null, b: 'xy' }).length, 0);
	assert.equal(validate(s, { a: 0 }).length, 1);
	assert.equal(validate(s, { a: 1.5 }).length, 1);
	assert.equal(validate(s, {}).length, 1);
	assert.equal(validate(s, { a: 1, b: 'y' }).length, 1);
	assert.equal(validate(s, { a: 1, c: 1 }).length, 1);
	assert.deepEqual(unknownKeywords({ type: 'string', format: 'uri', 'x-a': 1, description: '' }), ['/: format']);
	assert.equal(validate({ if: { properties: { k: { const: 'e' } } }, then: { required: ['n'] } }, { k: 'e' }).length, 1);
});
