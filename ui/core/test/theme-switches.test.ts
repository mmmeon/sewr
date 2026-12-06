import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { offSwitches, SWITCHES, switchValue } from '../src/theme-switches.ts';

test('theme switches: a listed value, else the first', () => {
	assert.equal(switchValue('search', ' dialog '), 'dialog');
	assert.equal(switchValue('search', 'nope'), 'dialog');
	assert.equal(switchValue('search', ''), 'dialog');
	assert.equal(switchValue('search', undefined), 'dialog');
});

test('theme switches: a stylesheet\'s values that aren\'t listed, once each; var() and other variables left alone', () => {
	const css = ':root { --search: sheet; --chart: line; --accent: red; }\n@media (width < 40rem) { :root { --search: sheet; --menu: var(--x); } }\n/* --notices: toast; */';
	assert.deepEqual(offSwitches(css), ['--search: sheet']);
	assert.deepEqual(offSwitches(css, { search: ['dialog', 'sheet'] }), []);
});

test('theme switches: base.css declares each with its default', () => {
	const base = readFileSync(new URL('../../web/src/base.css', import.meta.url), 'utf8');
	for (const [name, values] of Object.entries(SWITCHES)) assert.match(base, new RegExp(`--${name}: ${values[0]};`), name);
});
