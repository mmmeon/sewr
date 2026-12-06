// A values block's items on one line, or not (valuesOnOne).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Item, Row } from '@sewr/core';
import { valuesOnOne } from '../src/block-lines.tsx';

const items: Item[] = [{ label: 'Signal', field: 'signal', format: 'text' }, { label: 'Peer', field: 'peer', format: 'text', sub: { field: 'note', format: 'text' } }];
const row = (r: Record<string, string>) => r as unknown as Row;

test('valuesOnOne: one line where they fit; none when too wide, with a second line, or a single item', () => {
	const plain = items.map(i => ({ ...i, sub: undefined }));
	assert.ok(valuesOnOne(plain, row({ signal: '-67', peer: 'ab' }), 40));
	// "Signal -67 · Peer ab" is 20 columns
	assert.ok(valuesOnOne(plain, row({ signal: '-67', peer: 'ab' }), 20));
	assert.equal(valuesOnOne(plain, row({ signal: '-67', peer: 'ab' }), 19), undefined);
	assert.equal(valuesOnOne(plain, row({ signal: '-67', peer: 'x'.repeat(60) }), 40), undefined);
	assert.equal(valuesOnOne(items, row({ signal: '-67', peer: 'ab', note: 'second' }), 80), undefined);
	assert.equal(valuesOnOne(plain.slice(0, 1), row({ signal: '-67' }), 80), undefined);
});
