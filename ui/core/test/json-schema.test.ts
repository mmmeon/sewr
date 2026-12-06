// The schema validator (tools/json-schema.ts) on the keywords the
// definition schema needs beyond the ubus contracts': tuples, an object's
// most members, bounds that exclude, and names an object has by itself.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { unknownKeywords, validate } from '../../tools/json-schema.ts';

test('json-schema: prefixItems checks the first items, items those after', () => {
	const s = { type: 'array', prefixItems: [{ type: 'string' }, { type: 'integer' }], items: false, minItems: 2 };
	assert.equal(validate(s, ['a', 1]).length, 0);
	assert.equal(validate(s, [1, 1]).length, 1);
	assert.equal(validate(s, ['a', 'b']).length, 1);
	assert.deepEqual(validate(s, ['a', 1, 2]), ['/2: not allowed']);
	assert.equal(validate(s, ['a']).length, 1); // minItems, not prefixItems, asks for the second
	assert.equal(validate({ prefixItems: [{ type: 'string' }] }, ['a', 5]).length, 0);
	assert.deepEqual(unknownKeywords({ prefixItems: [{ type: 'string', bogus: 1 }] }), ['/prefixItems/0: bogus']);
});

test('json-schema: maxProperties, exclusiveMinimum and exclusiveMaximum', () => {
	assert.equal(validate({ maxProperties: 1 }, { a: 1 }).length, 0);
	assert.deepEqual(validate({ maxProperties: 1 }, { a: 1, b: 2 }), ['/: more than 1 members']);
	assert.deepEqual(validate({ exclusiveMinimum: 0 }, 0), ['/: not above 0']);
	assert.equal(validate({ exclusiveMinimum: 0 }, 0.5).length, 0);
	assert.deepEqual(validate({ exclusiveMaximum: 10 }, 10), ['/: not below 10']);
	assert.deepEqual(unknownKeywords({ maxProperties: 1, exclusiveMinimum: 0, exclusiveMaximum: 1 }), []);
});

test('json-schema: a member named as one of Object\'s own is a member like any other', () => {
	const s = { type: 'object', properties: { a: true }, additionalProperties: false, required: ['a'] };
	assert.deepEqual(validate(s, JSON.parse('{"a":1,"toString":1}')), ['/: toString isn\'t allowed']);
	assert.deepEqual(validate(s, JSON.parse('{"constructor":1}')).length, 2);
	assert.deepEqual(validate({ required: ['constructor'] }, {}), ['/: constructor missing']);
});
