import assert from 'node:assert/strict';
import { test } from 'node:test';
import { passwordFrom } from '../src/password-command.ts';

// (node itself as the command: the same in any shell)
const node = (js: string) => `"${process.execPath}" -e "${js}"`;

test('the password is the first line the command prints, its spaces kept', () => {
	assert.equal(passwordFrom(node(`process.stdout.write(' hunter 2 \\r\\nurl: router\\n')`)), ' hunter 2 ');
	assert.equal(passwordFrom(node(`process.stdout.write('hunter2')`)), 'hunter2');
	assert.equal(passwordFrom(node('')), '');
});

test('a command that fails is an error, whatever it printed', () => {
	assert.throws(() => passwordFrom(node(`process.stdout.write('x'); process.exit(3)`)), /failed \(exit 3\)/);
});
