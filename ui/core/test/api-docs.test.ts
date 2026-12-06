// The client authors' docs: docs/api-reference.md is made from the
// contract files (api/ubus/*.json) by tools/api-reference.ts and is
// current; every method is in it; and the commands of docs/api.md's
// quick start are in examples/client/quickstart.sh, in order, so running
// that script against the dev container runs the guide's commands.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { contracts, REFERENCE_FILE, referenceText } from '../../tools/api-reference.ts';

const repo = new URL('../../../', import.meta.url).pathname;

test('api reference: docs/api-reference.md is current', () => {
	assert.ok(readFileSync(REFERENCE_FILE, 'utf8') === referenceText(), 'docs/api-reference.md is not current: run node ui/tools/api-reference.ts');
});

test('api reference: every object and method has its heading, every link its anchor', () => {
	const text = referenceText();
	const headings = [...text.matchAll(/^#+ (.+)$/gm)].map(m => m[1].toLowerCase().replace(/[^a-z0-9 _-]/g, '').replace(/ /g, '-'));
	const anchors = new Set(headings);
	assert.equal(anchors.size, headings.length, 'two headings with one anchor');
	for (const c of contracts()) {
		assert.ok(anchors.has(c.object), c.object);
		for (const m of Object.keys(c.methods)) assert.ok(anchors.has(`${c.object}-${m}`), `${c.object} ${m}`);
	}
	for (const [, to] of text.matchAll(/\]\(#([^)]+)\)/g)) assert.ok(anchors.has(to), `a link to #${to}`);
	// no argument uhttpd adds, and nothing left unrendered
	assert.doesNotMatch(text, /`ubus_rpc_session` \|/);
	assert.doesNotMatch(text, /\$ref|undefined|\[object Object\]/);
});

test('api guide: the quick start\'s commands are in examples/client/quickstart.sh, in order', () => {
	const guide = readFileSync(join(repo, 'docs/api.md'), 'utf8');
	const section = guide.match(/^## Quick start[^\n]*\n([\s\S]*?)^## /m)?.[1];
	assert.ok(section, 'docs/api.md has a Quick start section');
	const lines = [...section.matchAll(/^```sh\n([\s\S]*?)^```$/gm)].flatMap(m => m[1].split('\n'))
		// not blank, not a comment showing what it prints, not where the router is or the login
		.filter(l => l.trim() && !l.startsWith('#') && !/^(R|LOGIN)=/.test(l));
	assert.ok(lines.length > 20, `${lines.length} commands`);
	const script = readFileSync(join(repo, 'examples/client/quickstart.sh'), 'utf8').split('\n');
	let at = 0;
	for (const l of lines) {
		const found = script.indexOf(l, at);
		assert.ok(found >= 0, `quickstart.sh lacks, after line ${at}: ${l}`);
		at = found + 1;
	}
});
