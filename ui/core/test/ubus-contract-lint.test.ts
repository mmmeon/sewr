// tools/ubus-contract.ts --lint (contractProblems), what app authors run on
// their own object's contract: sewr's ten contracts and the app template's
// pass it with their ACL files and plugins; bad samples fail for what's
// wrong with them.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { contractProblems, pluginMethods } from '../../tools/ubus-contract.ts';

const repo = new URL('../../../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, repo), 'utf8');
const API = 'api/ubus/';
const APP = 'examples/packages/sewr-app-example/';

const sewrSource = (object: string) => read(object === 'sewr' ? 'packages/sewr/root/usr/share/rpcd/ucode/sewr' : `packages/sewr/root/usr/share/sewr/rpcd/${object}`);

test('sewr\'s eleven contracts pass, held to the ACL file and their plugins', () => {
	const acl = JSON.parse(read('packages/sewr/root/usr/share/rpcd/acl.d/sewr.json'));
	const files = readdirSync(new URL(API, repo)).filter(f => f.endsWith('.json') && f !== 'envelope.schema.json');
	assert.equal(files.length, 11);
	for (const f of files) {
		const c = JSON.parse(read(API + f));
		assert.deepEqual(contractProblems(c, { file: API + f, acl, source: sewrSource(c.object) }), [], f);
	}
});

const template = () => JSON.parse(read(`${APP}api/example-sewr.json`));
const appAcl = () => JSON.parse(read(`${APP}root/usr/share/rpcd/acl.d/example-sewr.json`));
const appSource = () => read(`${APP}root/usr/share/rpcd/ucode/example-sewr`);
const lint = (c: any, more: object = {}) => contractProblems(c, { file: 'api/example-sewr.json', acl: appAcl(), source: appSource(), ...more });

test('the app template\'s contract passes', () => {
	assert.deepEqual(lint(template()), []);
	assert.deepEqual(Object.keys(pluginMethods(appSource())).sort(), ['status', 'sync']);
});

test('bad samples fail, each for its fault', () => {
	const has = (problems: string[], re: RegExp) => assert.ok(problems.some(p => re.test(p)), `${re} in ${JSON.stringify(problems)}`);
	let c = template();
	has(lint(c, { file: 'api/ubus/clock.json' }), /named clock\.json, not after its object/);

	c = template();
	c.methods.status.statuses = [{ status: 7, name: 'NOT_FOUND', when: 'x' }];
	has(lint(c), /status 7 is TIMEOUT/);

	c = template();
	c.methods.sync.refused = [{ code: 'no_servers', when: 'x' }];
	has(lint(c), /refused lists \["no_servers"\], its result can answer \["busy","no_servers"\]/);

	c = template();
	c.methods.status.result.properties.now.format = 'x';
	has(lint(c), /keyword the validator doesn't check: .*format/);

	c = template();
	c.$defs.session = { type: 'string' };
	has(lint(c), /ubus_rpc_session isn't marked/);

	c = template();
	c.methods.sync.args.required = ['ubus_rpc_session', 'server'];
	const p = lint(c);
	has(p, /ubus_rpc_session is required/);
	has(p, /requires server, which args doesn't declare/);

	c = template();
	c.methods.status.acl = [{ group: 'example-sewr', access: 'write' }];
	has(lint(c), /acl says example-sewr:write, the ACL file grants example-sewr:read/);

	c = template();
	delete c.methods.sync;
	const q = lint(c);
	has(q, /example-sewr\.sync: the ACL file grants it, the contract hasn't it/);
	has(q, /the plugin declares status, sync, the contract has status/);

	c = template();
	c.methods.status.args.properties.verbose = { type: 'boolean' };
	has(lint(c), /example-sewr\.status: the plugin declares ubus_rpc_session, the contract's args ubus_rpc_session, verbose/);

	// a type the plugin declares otherwise, and the envelope itself
	const src = appSource().replace("status: { args: { ubus_rpc_session: '' }", "status: { args: { ubus_rpc_session: '', n: 0 }");
	c = template();
	c.methods.status.args.properties.n = { type: 'string' };
	has(lint(c, { source: src }), /n is declared integer, the contract says "string"/);
	has(contractProblems({ format: 'sewr-ubus/1', object: 'x-sewr' }), /^envelope: /);
});

test('--source reads any default it can, and names the one it can\'t', () => {
	const src = `const methods = {
	a: { args: { s: 'x, y', d: "q", n: -3, f: 0.5, b: false, l: [ '', 0 ], o: { k: { j: 1 } }, e: [], z: {} }, call: a },
	b: {
		args: { gone: null, name: SOME, ubus_rpc_session: '' },
		call: b
	},
	c: { args: {}, call: c },
};`;
	const t = pluginMethods(src);
	assert.deepEqual(Object.keys(t).sort(), ['a', 'b', 'c']);
	assert.deepEqual(t.a, { s: 'string', d: 'string', n: 'integer', f: 'number', b: 'boolean', l: 'array', o: 'object', e: 'array', z: 'object' });
	assert.deepEqual(t.c, {});
	// in a contract: the unread ones said as such, not a names mismatch
	const c = template();
	c.methods.status.args.properties.gone = { type: 'string' };
	c.methods.status.args.properties.list = { type: 'array' };
	const plugin = appSource().replace("status: { args: { ubus_rpc_session: '' }", "status: { args: { ubus_rpc_session: '', gone: null, list: [ 'a', 'b' ] }");
	const p = lint(c, { source: plugin });
	assert.deepEqual(p, ['can\'t read the default of gone in example-sewr.status (null): declare it by \'\', 0, 0.0, false, [] or {}']);
});
