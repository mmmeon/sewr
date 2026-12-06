// sewr-theme-build (tools/sewr-theme-build.ts): a theme's files as sewr's
// own build writes them (web/dev/themes.ts uses it), the bg each listing
// takes from the stylesheet, the warnings about what it selects that the
// contract (api/theme.json) doesn't list, and the command's exit statuses.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { buildTheme, listingWarnings, offContract, readContract } from '../../tools/sewr-theme-build.ts';
import { THEMES } from '../../web/dev/themes.ts';

const repo = new URL('../../../', import.meta.url).pathname;
const tool = join(repo, 'ui/tools/sewr-theme-build.ts');
const referenceCss = join(repo, 'packages/sewr-theme-reference/src/reference.css');
const tmp = mkdtempSync(join(tmpdir(), 'sewr-theme-build-'));
after(() => rmSync(tmp, { recursive: true, force: true }));

const css = (name: string, text: string) => {
	const f = join(tmp, `${name}.css`);
	writeFileSync(f, text);
	return f;
};
const BG = ':root {\n\t--bg: #fafafa;\n}\n:root[data-darkmode="true"] {\n\t--bg: #101010;\n}\n';

test('theme build: the reference theme as sewr\'s own build makes it, and nothing off the contract', () => {
	const own = THEMES.reference();
	const t = buildTheme(referenceCss, 'Reference');
	assert.ok(t.css === own.css);
	assert.deepEqual(t.listing, own.listing);
	assert.deepEqual(t.listing, { label: 'Reference', bg: { light: '#ffffff', dark: '#1a1a1a' } });
	assert.deepEqual(offContract(t.css, readContract()), []);
	assert.deepEqual(listingWarnings('reference', t), []);
});

test('theme build: bg from :root and :root[data-darkmode="true"], or an error naming which', () => {
	assert.deepEqual(buildTheme(css('a', BG), 'A').listing.bg, { light: '#fafafa', dark: '#101010' });
	assert.throws(() => buildTheme(css('b', ':root { --fg: #000; }\n'), 'B', 'src/b.css'), { message: 'src/b.css: no --bg (light)' });
	assert.throws(() => buildTheme(css('c', ':root { --bg: #fff; }\n'), 'C', 'src/c.css'), { message: 'src/c.css: no --bg (dark)' });
});

test('theme build: warns about classes, attributes, states and ids off the contract, once each', () => {
	const sheet = `${BG}
/* .commented { } */
.layout .mine, #brand, a[href="x.y#z"] { color: #123456; }
[data-nav="bar"] .menu, [data-mine], [aria-pressed="true"] { margin: 0 }
.dot[data-state="up"], [data-state~="weird"], .mine { }
@media (max-width: 40rem) { .card .other { padding: 0; } }
@container main (min-width: 30rem) { .card { gap: 1rem } }
.field:not(.extra)::before { content: "."; }
`;
	assert.deepEqual(offContract(sheet, readContract()), ['.mine', '#brand', '[data-mine]', '[aria-pressed]', '[data-state="weird"]', '.other', '.extra']);
});

test('theme build: what sewr-web would make of the name and colours', () => {
	const t = buildTheme(css('d', BG.replace('#fafafa', 'white')), 'D');
	assert.equal(listingWarnings('d', t).length, 1);
	assert.deepEqual(listingWarnings('g', buildTheme(css('g', BG.replace('#fafafa', 'oklch(0.98 0.01 90)').replace('#101010', 'color-mix(in oklch, #000 90%, white)')), 'G')), [], 'colour functions');
	assert.equal(listingWarnings('index', buildTheme(css('e', BG), 'E')).length, 1);
	assert.equal(listingWarnings('My_Theme', buildTheme(css('f', BG), 'F')).length, 1);
});

test('theme build: the command writes NAME.css and NAME.json, warns without failing, and fails only without a bg', () => {
	const run = (...args: string[]) => spawnSync(process.execPath, [tool, ...args], { encoding: 'utf8' });
	const out = join(tmp, 'out');
	const ok = run(css('ocean', `${BG}.mine { }\n`), '--label', 'Ocean', '--out', out);
	assert.equal(ok.status, 0, ok.stderr.slice(0, 200));
	assert.match(ok.stderr, /^warning: .*ocean\.css: \.mine isn't in the theme contract \(api\/theme\.json\)/);
	assert.equal(ok.stderr.trim().split('\n').length, 1);
	assert.equal(readFileSync(join(out, 'ocean.json'), 'utf8'), '{"label":"Ocean","bg":{"light":"#fafafa","dark":"#101010"}}\n');
	assert.ok(readFileSync(join(out, 'ocean.css'), 'utf8').endsWith('.mine { }\n'));
	const none = run(css('plain', '.card { }\n'), '--label', 'Plain', '--out', out);
	assert.equal(none.status, 1);
	assert.match(none.stderr, /plain\.css: no --bg \(light\)/);
	assert.equal(run(css('x', BG), '--out', out).status, 2);
	assert.equal(run('--label', 'X', '--out', out).status, 2);
	assert.equal(run(join(tmp, 'x.txt'), '--label', 'X', '--out', out).status, 2);
});
