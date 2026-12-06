// Shared checks for validators: each value passes (ok) or fails (bad).
import assert from 'node:assert/strict';
import { type Validator, type ValidatorName, validators } from '../src/form.ts';

const fn = (v: ValidatorName | Validator) => (typeof v === 'string' ? validators[v] : v);
const name = (v: ValidatorName | Validator) => (typeof v === 'string' ? v : v.name || 'validator');

export const ok = (v: ValidatorName | Validator, ...xs: string[]) =>
	xs.forEach(x => assert.equal(fn(v)(x), undefined, `${name(v)}: ${x}`));
export const bad = (v: ValidatorName | Validator, ...xs: string[]) =>
	xs.forEach(x => assert.notEqual(fn(v)(x), undefined, `${name(v)}: ${x}`));
