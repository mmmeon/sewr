// The theme packages' shell parts: sewr-web's themes-index (run by each
// sewr-theme-* package's install and removal, and by a dev container's
// reload) and sewr.mk's
// file check of a theme package (Sewr/theme-only), run here with sh on
// temporary directories.

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parseStyles } from '../src/styles.ts';

const repo = new URL('../../../', import.meta.url).pathname;
const INDEX = join(repo, 'packages/sewr-web/files/themes-index');

function root() {
	const r = mkdtempSync(join(tmpdir(), 'sewr-themes-'));
	mkdirSync(join(r, 'www/ui/themes'), { recursive: true });
	return r;
}
const put = (r: string, name: string, listing: object, css = true) => {
	writeFileSync(join(r, `www/ui/themes/${name}.json`), JSON.stringify(listing));
	if (css) writeFileSync(join(r, `www/ui/themes/${name}.css`), '');
};
const drop = (r: string, name: string) => {
	rmSync(join(r, `www/ui/themes/${name}.json`));
	rmSync(join(r, `www/ui/themes/${name}.css`));
};
const index = (r: string) => JSON.parse(readFileSync(join(r, 'www/ui/themes/index.json'), 'utf8'));

test('themes index: every theme by name, remade as they come and go, gone with the last', () => {
	const r = root();
	try {
		const run = () => execFileSync('sh', [INDEX], { env: { PATH: process.env.PATH, IPKG_INSTROOT: r } });
		put(r, 'minimal', { label: 'Minimal', bg: { light: '#fff', dark: '#1b1b1b' } });
		put(r, 'sepia', { label: 'Sepia' });
		put(r, 'stray', { label: 'no stylesheet' }, false);
		run();
		assert.deepEqual(index(r), { minimal: { label: 'Minimal', bg: { light: '#fff', dark: '#1b1b1b' } }, sepia: { label: 'Sepia' } });
		assert.deepEqual(parseStyles(index(r)).map(s => s.name), ['minimal', 'sepia']);
		assert.equal(existsSync(join(r, 'www/ui/themes/index.json.new')), false);
		drop(r, 'sepia');
		run();
		assert.deepEqual(Object.keys(index(r)), ['minimal']);
		drop(r, 'minimal');
		rmSync(join(r, 'www/ui/themes/stray.json'));
		run();
		assert.equal(existsSync(join(r, 'www/ui/themes')), false, 'the index and the directory gone');
		run(); // nothing there: nothing to do
	} finally {
		rmSync(r, { recursive: true, force: true });
	}
});

test('themes index: the root as an argument (from a dev container) wins over IPKG_INSTROOT', () => {
	const r = root();
	try {
		put(r, 'minimal', { label: 'Minimal' });
		execFileSync('sh', [INDEX, r], { env: { PATH: process.env.PATH, IPKG_INSTROOT: '/nonexistent' } });
		assert.deepEqual(Object.keys(index(r)), ['minimal']);
	} finally {
		rmSync(r, { recursive: true, force: true });
	}
});

// Sewr/theme-only as the package's install recipe runs it ($$$$: one $ for
// the shell, after make's expansions)
const themeOnly = (() => {
	const mk = readFileSync(join(repo, 'sewr.mk'), 'utf8');
	const body = mk.match(/^define Sewr\/theme-only\n([\s\S]*?)\nendef/m)![1];
	return body.replace(/^@/, '').replace(/\$\$\$\$/g, '$').replace(/\$\(SEWR_THEME\)/g, 'minimal').replace(/\$\(PKG_NAME\)/g, 'sewr-theme-minimal').replace(/\\\n/g, '\n');
})();

test('theme package check: its two files and nothing else', () => {
	const dir = mkdtempSync(join(tmpdir(), 'sewr-theme-pkg-'));
	try {
		const check = () => spawnSync('sh', ['-c', themeOnly], { cwd: dir, encoding: 'utf8' });
		assert.equal(check().status, 1, 'nothing built');
		mkdirSync(join(dir, 'htdocs/ui/themes'), { recursive: true });
		writeFileSync(join(dir, 'htdocs/ui/themes/minimal.css'), '');
		assert.match(check().stderr, /missing/);
		writeFileSync(join(dir, 'htdocs/ui/themes/minimal.json'), '{}');
		assert.equal(check().status, 0);
		writeFileSync(join(dir, 'htdocs/ui/themes/other.css'), '');
		const r = check();
		assert.equal(r.status, 1);
		assert.match(r.stderr, /other\.css/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

// sewr-web's postinst ($$: one $ for the shell): the index whichever
// comes first, sewr-web or a theme
test('sewr-web install: lists the themes installed before it, under IPKG_INSTROOT', () => {
	const mk = readFileSync(join(repo, 'packages/sewr-web/Makefile'), 'utf8');
	const script = mk.match(/^define Package\/sewr-web\/postinst\n([\s\S]*?)\nendef/m)![1].replace(/\$\$/g, '$');
	const r = root();
	try {
		mkdirSync(join(r, 'usr/libexec/sewr-web'), { recursive: true });
		writeFileSync(join(r, 'usr/libexec/sewr-web/themes-index'), readFileSync(INDEX));
		put(r, 'minimal', { label: 'Minimal' });
		execFileSync('sh', ['-c', script], { env: { PATH: process.env.PATH, IPKG_INSTROOT: r } });
		assert.deepEqual(Object.keys(index(r)), ['minimal']);
	} finally {
		rmSync(r, { recursive: true, force: true });
	}
});
