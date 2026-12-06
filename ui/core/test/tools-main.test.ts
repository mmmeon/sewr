// The tools run as scripts when reached through a link, as a feed usually
// is (feeds/sewr → the checkout), also under --preserve-symlinks-main,
// and say so: they don't exit 0 having done nothing.

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

const repo = new URL('../../../', import.meta.url).pathname;
const tmp = mkdtempSync(join(tmpdir(), 'sewr-tools-main-'));
after(() => rmSync(tmp, { recursive: true, force: true }));
// the checkout through a link, as an SDK's feeds/sewr; and a link to one tool
const feed = join(tmp, 'feed');
symlinkSync(repo, feed);
symlinkSync(join(repo, 'ui/tools/sewr-ext-check.ts'), join(tmp, 'sewr-ext-check.ts'));
const veth = join(repo, 'packages/sewr-def-veth');
const FLAGS: string[][] = [[], ['--preserve-symlinks-main']];

test('tools through a link: sewr-ext-check runs, plain and with --preserve-symlinks-main', () => {
	for (const flags of FLAGS) {
		const out = execFileSync(process.execPath, [...flags, join(feed, 'ui/tools/sewr-ext-check.ts'), veth], { encoding: 'utf8' });
		assert.match(out, /^sewr-ext-check: 1 definition in 1 package, no problems\n$/, flags.join(' '));
		// and a problem still fails it
		const bad = spawnSync(process.execPath, [...flags, join(feed, 'ui/tools/sewr-ext-check.ts'), join(tmp, 'nowhere')], { encoding: 'utf8' });
		assert.equal(bad.status, 1, flags.join(' '));
		assert.match(bad.stderr, /nowhere: no such directory/);
	}
	// a link to the file itself
	assert.match(execFileSync(process.execPath, [join(tmp, 'sewr-ext-check.ts'), veth], { encoding: 'utf8' }), /no problems/);
});

test('tools through a link: sewr-theme-build runs, plain and with --preserve-symlinks-main', () => {
	const css = join(tmp, 'linked.css');
	writeFileSync(css, ':root {\n\t--bg: #ffffff;\n}\n:root[data-darkmode="true"] {\n\t--bg: #000000;\n}\n');
	for (const [i, flags] of FLAGS.entries()) {
		const out = join(tmp, `out${i}`);
		const said = execFileSync(process.execPath, [...flags, join(feed, 'ui/tools/sewr-theme-build.ts'), css, '--label', 'Linked', '--out', out], { encoding: 'utf8' });
		assert.match(said, /linked\.css: \d+ bytes\n$/, flags.join(' '));
		assert.equal(readFileSync(join(out, 'linked.json'), 'utf8'), '{"label":"Linked","bg":{"light":"#ffffff","dark":"#000000"}}\n');
	}
});

test('tools through a link: the generators\' --check runs and finds the files current', () => {
	for (const flags of FLAGS) for (const t of ['ext-schema.ts', 'theme-contract.ts', 'api-reference.ts']) {
		const r = spawnSync(process.execPath, [...flags, join(feed, 'ui/tools', t), '--check'], { encoding: 'utf8' });
		assert.equal(r.status, 0, `${t} ${flags.join(' ')}: ${r.stderr.slice(0, 200)}`);
	}
});
