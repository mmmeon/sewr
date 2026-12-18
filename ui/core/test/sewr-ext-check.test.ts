// sewr-ext-check (tools/sewr-ext-check.ts): sewr's own packages pass; a
// package with faults gets one line for each, with its file and place;
// the ACL rule says what scripts/sewr-acl-groups.py says; the command's
// exit statuses; and the tools need nothing installed (only node: and
// the repository's own files).

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, test } from 'node:test';
import { aclProblems, checkPackages, dotted } from '../../tools/sewr-ext-check.ts';

const repo = new URL('../../../', import.meta.url).pathname;
const tool = join(repo, 'ui/tools/sewr-ext-check.ts');
const packages = readdirSync(join(repo, 'packages')).map(p => join(repo, 'packages', p));

const tmp = mkdtempSync(join(tmpdir(), 'sewr-ext-check-'));
after(() => rmSync(tmp, { recursive: true, force: true }));

// a package directory with these files under root/usr/share (sewr/ext.d/…, rpcd/acl.d/…)
let n = 0;
function pkg(name: string, files: Record<string, unknown>): string {
	const dir = join(tmp, `${n++}`, name);
	for (const [f, v] of Object.entries(files)) {
		const path = join(dir, 'root/usr/share', f);
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, typeof v === 'string' ? v : JSON.stringify(v));
	}
	mkdirSync(dir, { recursive: true });
	return dir;
}
const def = (id: string, contribute: unknown[], more: object = {}) => ({ sewr: 2, id, ...more, contribute });
const page = (title: string, blocks: unknown[] = [{ type: 'text', text: 'Hello' }]) => ({ slot: 'menu', title, blocks });

test('sewr-ext-check: sewr\'s own packages have no problems, and no warnings: every text has a key', () => {
	const r = checkPackages(packages.map(dir => ({ dir })));
	assert.deepEqual(r.problems, []);
	assert.deepEqual(r.warnings, []);
	// the examples a package starts from too
	const examples = readdirSync(join(repo, 'examples/packages')).filter(p => p.startsWith('sewr-')).map(p => ({ dir: join(repo, 'examples/packages', p) }));
	const ex = checkPackages(examples);
	assert.deepEqual([ex.problems, ex.warnings], [[], []]);
	assert.ok(ex.definitions >= 2);
	assert.ok(r.definitions >= 9);
});

test('sewr-ext-check: a line for each problem, with its file and place', () => {
	const dir = pkg('sewr-def-demo', {
		'sewr/ext.d/demo.json': def('demo', [page('Demo', [{ type: 'gauge' }]), { slot: 'interfaces.proto', proto: 'static', label: 'Mine' }]),
		'sewr/ext.d/refused.json': def('refused', [page('')]),
		'sewr/ext.d/broken.json': '{ "sewr": 2,',
		'sewr/ext.d/Upper.json': def('upper', [page('Upper')]),
		'sewr/ext.d/clash.json': def('clash', [{ slot: 'interfaces.proto', proto: 'demo', label: 'Demo' }]),
		'sewr/ext.d/clash2.json': def('clash2', [{ slot: 'interfaces.proto', proto: 'demo', label: 'Demo again' }]),
		'sewr/ext.d/private-sewr-demo.json': def('private-sewr-demo', [page('Private')]),
		'rpcd/acl.d/demo.json': { 'demo-sewr': {}, 'sewr-demo': {}, 'luci-demo-sewr': {}, 'private-sewr-demo-sewr': {} },
	});
	const r = checkPackages([{ dir }]);
	const ext = `${dir}/root/usr/share/sewr/ext.d`;
	const acl = `${dir}/root/usr/share/rpcd/acl.d/demo.json`;
	const lines = r.problems.map(p => p.replace(ext, 'EXT').replace(acl, 'ACL').replace(/(not JSON): .*/, '$1'));
	assert.deepEqual(lines.sort(), [
		'ACL: luci-demo-sewr: an ACL group is named ID-sewr, ID one of the package\'s ext.d ids (not sewr*, private-sewr* or luci-*)',
		'ACL: private-sewr-demo-sewr: an ACL group is named ID-sewr, ID one of the package\'s ext.d ids (not sewr*, private-sewr* or luci-*)',
		'ACL: sewr-demo: an ACL group is named ID-sewr, ID one of the package\'s ext.d ids (not sewr*, private-sewr* or luci-*)',
		'EXT/Upper.json: not a valid file name (lower-case letters, digits and -, then .json)',
		'EXT/broken.json: not JSON',
		'EXT/clash2.json: contribute[0]: clash.json makes the same interfaces.proto addition and comes first: it\'s kept (left out)',
		'EXT/demo.json: contribute[0].blocks[0].type: unknown widget “gauge” (left out: this sewr\'s clients don\'t know it)',
		'EXT/demo.json: contribute[1]: sewr has this interfaces.proto addition built in (left out)',
		'EXT/refused.json: contribute[0].title: empty (refused: none of it shows)',
	]);
	assert.equal(r.definitions, 7);
});

test('sewr-ext-check: two packages with a file of one name, and keys across packages', () => {
	const a = pkg('sewr-def-a', { 'sewr/ext.d/same.json': def('same', [page('A')]) });
	const b = pkg('sewr-def-b', { 'sewr/ext.d/same.json': def('same', [page('B')]), 'sewr/ext.d/b.json': def('b', [{ slot: 'interfaces.proto', proto: 'wireguard', label: 'WG' }]) });
	const r = checkPackages([{ dir: a }, { dir: b }, { dir: join(repo, 'packages/sewr-app-wireguard') }]);
	assert.equal(r.problems.length, 2);
	assert.match(r.problems[0], /sewr-def-b\/root\/usr\/share\/sewr\/ext\.d\/same\.json: .*sewr-def-a.*same\.json has the same name: a router can have only one$/);
	// b.json comes before wireguard.json on a router: WireGuard's own protocol would be the one left out
	assert.match(r.problems[1], /sewr-app-wireguard\/.*\/wireguard\.json: contribute\[0\]: b\.json makes the same interfaces\.proto addition and comes first: it's kept \(left out\)$/);
});

test('sewr-ext-check: a file that can\'t be read is a problem, a dotfile no file, and every problem one line', () => {
	const dir = pkg('sewr-def-odd', {
		'sewr/ext.d/.hidden.json': '{',
		'sewr/ext.d/odd.json': def('odd', [page('Odd')]),
		'rpcd/acl.d/odd.json': '{\n  "odd-sewr": {},\n  oops\n}\n',
	});
	mkdirSync(join(dir, 'root/usr/share/sewr/ext.d/dir.json'));
	const r = checkPackages([{ dir }]);
	assert.equal(r.problems.length, 2);
	assert.match(r.problems[0], /ext\.d\/dir\.json: can't be read: EISDIR$/);
	assert.match(r.problems[1], /acl\.d\/odd\.json: not a JSON ACL file: /);
	assert.ok(r.problems.every(p => !p.includes('\n')));
	assert.equal(r.definitions, 1);
});

test('sewr-ext-check: what only the schema says, as the checker writes a place', () => {
	assert.equal(dotted('/contribute/0/blocks/12/items'), 'contribute[0].blocks[12].items');
	assert.equal(dotted('/'), 'definition');
	assert.equal(dotted('/sources/a'), 'sources.a');
});

test('sewr-ext-check: no problems: a definition the checker shows whole', () => {
	const dir = pkg('sewr-def-ok', {
		'sewr/ext.d/fine.json': def('fine', [page('Fine')], { sources: { s: { object: 'fine-sewr', method: 'status', parse: { as: 'json' } } } }),
		'rpcd/acl.d/fine.json': { 'fine-sewr': { read: { ubus: { 'fine-sewr': ['status'] } } } },
	});
	assert.deepEqual(checkPackages([{ dir }]).problems, []);
	// not a def or app package: the ACL rule isn't its
	const core = pkg('sewr-web', { 'rpcd/acl.d/x.json': { 'sewr-web': {} } });
	assert.deepEqual(checkPackages([{ dir: core }]).problems, []);
	assert.equal(checkPackages([{ dir: core, type: 'app' }]).problems.length, 1);
	assert.equal(checkPackages([{ dir: join(tmp, 'nowhere') }]).problems.length, 1);
});

test('sewr-ext-check: a warning, not a problem, for a text without a key and a key outside the id\'s', () => {
	const dir = pkg('sewr-def-words', {
		'sewr/ext.d/words.json': def('words', [page({ text: 'Words', key: 'words.title' } as never, [
			{ type: 'text', text: 'Plain' },
			{ type: 'text', text: { text: 'Keyed', key: 'other.keyed' } },
			// (no letter: a time, a number, a sign: no warning)
			{ type: 'text', text: '23:00' },
		])]),
	});
	const r = checkPackages([{ dir }]);
	const ext = `${dir}/root/usr/share/sewr/ext.d`;
	assert.deepEqual(r.problems, []);
	assert.deepEqual(r.warnings.map(w => w.replace(ext, 'EXT')), [
		'EXT/words.json: contribute[0].blocks[0].text: text without a translation key (warning: write { "text": …, "key": "words.…" })',
		'EXT/words.json: contribute[0].blocks[1].text: key “other.keyed” doesn\'t begin with “words.” (warning)',
	]);
	// a refused definition: its problem only
	const bad = pkg('sewr-def-bad', { 'sewr/ext.d/bad.json': def('bad', [page('')]) });
	assert.deepEqual(checkPackages([{ dir: bad }]).warnings, []);
	// the command: the lines on stderr, exit 0, the count in its last line
	const run = spawnSync(process.execPath, [tool, dir], { encoding: 'utf8' });
	assert.equal(run.status, 0);
	assert.equal(run.stderr.trim().split('\n').length, 2);
	assert.match(run.stdout, /^sewr-ext-check: 1 definition in 1 package, no problems, 2 warnings\n$/);
});

test('sewr-ext-check: kinds: an unknown one a problem; a warning for a kind its place has, an aside alone where a protected kind is, parts that are one, a key on parts of different kinds', () => {
	const k = (text: string, key: string, kind?: string) => ({ text, key, ...(kind ? { kind } : {}) });
	const stop = { actions: { stop: { label: k('Stop', 'kinds.stop'), call: { object: 'kinds-sewr', method: 'stop' }, confirm: [k('Stop it?', 'kinds.stop_it'), k('Traffic drops.', 'kinds.stop_it', 'warning')] } } };
	const dir = pkg('sewr-def-kinds', {
		'sewr/ext.d/kinds.json': def('kinds', [{ ...page(k('Kinds', 'kinds.title') as never, [
			{ type: 'text', text: k('Body.', 'kinds.body', 'text') },
			{ type: 'actions', actions: ['stop'], note: [k('Only one.', 'kinds.only_one', 'advice')] },
			{ type: 'actions', actions: ['stop'], note: [k('Explains.', 'kinds.explains'), k('Warns.', 'kinds.warns', 'warning')] },
		]), intro: k('Fine.', 'kinds.fine', 'explain') }], stop),
		'sewr/ext.d/empty.json': def('empty', [page(k('Empty', 'empty.title') as never, [
			{ type: 'values', source: 's', items: [{ label: k('A', 'empty.a'), field: 'a' }], empty: [k('Do this.', 'empty.do_this', 'advice'), k('And that.', 'empty.and_that', 'hint')] },
			{ type: 'values', source: 's', items: [{ label: k('A', 'empty.a'), field: 'a' }], empty: k('Just advice.', 'empty.just_advice', 'advice') },
			{ type: 'values', source: 's', items: [{ label: k('A', 'empty.a'), field: 'a' }], empty: [k('Nothing.', 'empty.nothing'), k('Do this.', 'empty.do_this2', 'advice')] },
		])], { sources: { s: { object: 'empty-sewr', method: 'status', parse: { as: 'json' } } } }),
	});
	const r = checkPackages([{ dir }]);
	const ext = `${dir}/root/usr/share/sewr/ext.d`;
	assert.deepEqual(r.problems, []);
	assert.deepEqual(r.warnings.map(w => w.replace(ext, 'EXT')).sort(), [
		'EXT/empty.json: contribute[0].blocks[0].empty: a user may hide all of it (advice, hint), where what\'s said (a state here) is never hidden (warning: give the part that must stay its kind)',
		'EXT/empty.json: contribute[0].blocks[1].empty: a user may hide all of it (advice), where what\'s said (a state here) is never hidden (warning: give the part that must stay its kind)',
		'EXT/kinds.json: actions.stop.confirm[0], actions.stop.confirm[1]: key “kinds.stop_it” on texts of different kinds (confirm, warning) (warning: a key for each)',
		'EXT/kinds.json: contribute[0].blocks[0].text: kind “text” is what it is here anyway (warning: leave it out)',
		'EXT/kinds.json: contribute[0].blocks[1].note: parts that are one (warning: write the text, not a list of one)',
		'EXT/kinds.json: contribute[0].intro: kind “explain” is what it is here anyway (warning: leave it out)',
	]);
	// an unknown kind: the clients leave out what has it
	const odd = pkg('sewr-def-odd', { 'sewr/ext.d/odd.json': def('odd', [page(k('Odd', 'odd.title') as never, [{ type: 'text', text: k('Body.', 'odd.body', 'aside') }])]) });
	const o = checkPackages([{ dir: odd }]);
	assert.equal(o.problems.length, 1);
	assert.match(o.problems[0], /odd\.json: contribute\[0\]\.blocks\[0\]\.text\.kind: unknown kind of text “aside” \(left out: this sewr's clients don't know it\)/);
});

// The Python script sewr.mk runs without Node, on the same packages: both fail or neither, on the same groups
const python = spawnSync('python3', ['--version']).status === 0;
test('sewr-ext-check: the ACL rule says what scripts/sewr-acl-groups.py says', { skip: !python && 'no python3' }, () => {
	const cases: Record<string, Record<string, unknown>> = {
		good: { 'sewr/ext.d/x.json': {}, 'rpcd/acl.d/x.json': { 'x-sewr': {} } },
		other: { 'sewr/ext.d/x.json': {}, 'rpcd/acl.d/x.json': { 'y-sewr': {} } },
		prefix: { 'sewr/ext.d/sewrx.json': {}, 'rpcd/acl.d/x.json': { 'sewrx-sewr': {} } },
		luci: { 'sewr/ext.d/luci-x.json': {}, 'rpcd/acl.d/x.json': { 'luci-x-sewr': {} } },
		private: { 'sewr/ext.d/private-sewr-x.json': {}, 'sewr/ext.d/private.json': {}, 'rpcd/acl.d/x.json': { 'private-sewr-x-sewr': {}, 'private-sewr': {} } },
		bare: { 'sewr/ext.d/x.json': {}, 'rpcd/acl.d/x.json': { x: {} } },
		none: { 'rpcd/acl.d/x.json': { 'x-sewr': {} } },
		noacl: { 'sewr/ext.d/x.json': {} },
		list: { 'sewr/ext.d/x.json': {}, 'rpcd/acl.d/x.json': [] },
		broken: { 'sewr/ext.d/x.json': {}, 'rpcd/acl.d/x.json': '{' },
		two: { 'sewr/ext.d/x.json': {}, 'sewr/ext.d/y.json': {}, 'rpcd/acl.d/a.json': { 'x-sewr': {} }, 'rpcd/acl.d/b.json': { 'y-sewr': {}, 'z-sewr': {} } },
	};
	const differ: string[] = [];
	for (const [what, files] of Object.entries(cases)) {
		const dir = pkg('sewr-def-acl', files);
		const py = spawnSync('python3', [join(repo, 'scripts/sewr-acl-groups.py'), 'sewr-def-acl', join(dir, 'root')], { encoding: 'utf8' });
		const node = aclProblems(dir);
		// the groups each names (the Python's one line: FILE: GROUP, …)
		const pyGroups = [...(py.stderr.split('(not sewr*, private-sewr* or luci-*): ')[1] ?? '').matchAll(/\w+\.json: ([^,\n]+)/g)].map(m => m[1]).sort();
		const nodeGroups = node.flatMap(l => /\.json: ([^:]+): an ACL group/.exec(l)?.[1] ?? []).sort();
		if ((py.status === 0) !== (node.length === 0) || pyGroups.join() !== nodeGroups.join()) differ.push(`${what}: python ${py.status} ${pyGroups}, node ${node.length} ${nodeGroups}`);
	}
	assert.deepEqual(differ, []);
});

test('sewr-ext-check: the command exits 0 with no problems, 1 with some, 2 for a wrong command line', () => {
	const run = (...args: string[]) => spawnSync(process.execPath, [tool, ...args], { encoding: 'utf8' });
	const ok = run(join(repo, 'packages/sewr-def-veth'));
	assert.equal(ok.status, 0, ok.stderr.slice(0, 200));
	assert.match(ok.stdout, /^sewr-ext-check: 1 definition in 1 package, no problems\n$/);
	const bad = run(pkg('sewr-def-bad', { 'sewr/ext.d/bad.json': def('bad', [page('')]) }));
	assert.equal(bad.status, 1);
	assert.equal(bad.stderr.trim().split('\n').length, 1);
	assert.match(bad.stderr, /bad\.json: contribute\[0\]\.title: empty/);
	assert.equal(run().status, 2);
	assert.equal(run('--bogus', 'x').status, 2);
	assert.equal(run('--name', 'a', 'x', 'y').status, 2);
	// --name and --type for one directory not named after its package
	const named = pkg('somewhere', { 'sewr/ext.d/x.json': def('x', [page('X')]), 'rpcd/acl.d/x.json': { 'y-sewr': {} } });
	assert.equal(run(named).status, 0);
	const app = run('--name', 'sewr-app-x', named);
	assert.equal(app.status, 1);
	// with its name, each line says whose it is, as the build's log needs
	assert.match(app.stderr, /^sewr-app-x: .*acl\.d\/x\.json: y-sewr: an ACL group/);
	assert.match(run('--name', 'sewr-def-veth', join(repo, 'packages/sewr-def-veth')).stdout, /^sewr-def-veth: sewr-ext-check: 1 definition/);
	assert.equal(run('--type', 'app', named).status, 1);
});

test('sewr-ext-check: the tools import only node: and the repository\'s own files', () => {
	const seen = new Set<string>();
	const bare: string[] = [];
	const visit = (file: string) => {
		if (seen.has(file)) return;
		seen.add(file);
		const src = readFileSync(file, 'utf8');
		for (const m of src.matchAll(/^\s*(?:import|export)\s[^'"]*?from\s+['"]([^'"]+)['"]/gm)) {
			const spec = m[1];
			if (spec.startsWith('node:')) continue;
			if (!spec.startsWith('.')) bare.push(`${file}: ${spec}`);
			else if (!/^import\s+type\s/.test(m[0].trim())) visit(resolve(dirname(file), spec));
		}
	};
	for (const t of ['sewr-ext-check.ts', 'sewr-theme-build.ts']) visit(join(repo, 'ui/tools', t));
	assert.deepEqual(bare, []);
	assert.ok(seen.size > 10);
});
