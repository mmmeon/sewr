import assert from 'node:assert/strict';
import test from 'node:test';
import { keptMenu, shellBootScript, shellBootTemplates } from '../src/shell-boot.ts';

const groups = [{ group: 'Status', label: 'Status', pages: [{ path: '/', title: 'Overview' }, { path: '/p/x', title: 'X' }] }];

test('shell boot: the kept menu is the session\'s and of its shape, else none', () => {
	assert.deepEqual(keptMenu({ sid: 'a', groups }, 'a'), groups);
	assert.deepEqual(keptMenu({ sid: 'a', groups: [] }, 'a'), []);
	assert.equal(keptMenu({ sid: 'b', groups }, 'a'), undefined, 'another session\'s');
	for (const v of [null, undefined, 'x', [], { sid: 'a' }, { sid: 'a', groups: {} },
		{ sid: 'a', groups: [{ group: 'Status', label: 'Status' }] },
		{ sid: 'a', groups: [{ group: 'Status', label: 1, pages: [] }] },
		{ sid: 'a', groups: [{ group: 'Status', label: 'Status', pages: [{ path: '/' }] }] },
		{ sid: 'a', groups: [null] }]) assert.equal(keptMenu(v, 'a'), undefined, JSON.stringify(v));
});

test('shell boot: the frames have no text between elements (the app would remove it), the script parses', () => {
	const html = shellBootTemplates();
	assert.doesNotMatch(html, />\s+</);
	assert.match(html, /^<template id="boot-shell">.*<\/template><template id="boot-login">.*<\/template><template id="boot-tabs">.*<\/template>$/);
	// the app's words (its first render's English)
	for (const w of ['Skip to content', 'Menu', 'Sign out', 'Loading…', 'Sign in']) assert.ok(html.includes(`>${w}<`), w);
	assert.doesNotThrow(() => new Function(shellBootScript()));
});

// the script on a document with no #app's templates: it leaves #app as it was
test('shell boot: anything amiss leaves #app empty and not busy', () => {
	const removed: string[] = [];
	const app = { textContent: 'x', append: () => {}, setAttribute: () => {}, removeAttribute: (n: string) => removed.push(n) };
	const doc = { getElementById: (id: string) => (id === 'app' ? app : null) };
	new Function('document', 'localStorage', shellBootScript())(doc, { getItem: () => null });
	assert.equal(app.textContent, '');
	assert.deepEqual(removed, ['aria-busy']);
});
