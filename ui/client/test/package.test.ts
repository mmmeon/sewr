// The package stands alone: its modules import only each other (no Node
// built-ins, nothing of sewr's UI, no dependencies), and the index exports
// every one of them. Its package.json points at what build.ts writes, and
// its version is tied to the contract's (0.API.x, README.md).
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { API, CONTRACT_FORMAT } from '../src/index.ts';

const SRC = new URL('../src/', import.meta.url);
const modules = readdirSync(SRC).filter(f => f.endsWith('.ts'));
const source = (f: string) => readFileSync(new URL(f, SRC), 'utf8');

test('client: modules import only each other', () => {
	assert.ok(modules.length >= 10);
	const outside = modules.flatMap(f => [...source(f).matchAll(/^(?:import|export)\b[^;]*?from '([^']+)'/gms)]
		.map(m => m[1]).filter(spec => !/^\.\/[a-z0-9.-]+\.ts$/.test(spec)).map(spec => `${f}: ${spec}`));
	assert.equal(outside.join(', '), '');
});

test('client: the index exports every module', () => {
	const index = source('index.ts');
	const missing = modules.filter(f => f !== 'index.ts' && !index.includes(`from './${f}'`));
	assert.equal(missing.join(', '), '');
});

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

test('client: no dependencies', () => {
	assert.equal(pkg.dependencies, undefined);
	assert.equal(pkg.peerDependencies, undefined);
	assert.equal(Object.keys(pkg.devDependencies).join(' '), 'esbuild');
	assert.equal(pkg.sideEffects, false);
});

test('client: package.json names what build.ts writes', () => {
	const build = readFileSync(new URL('../build.ts', import.meta.url), 'utf8');
	assert.equal(pkg.type, 'module');
	assert.equal(pkg.exports['.'].default, './dist/index.js');
	assert.equal(pkg.exports['.'].types, './dist/index.d.ts');
	assert.equal(pkg.types, './dist/index.d.ts');
	assert.ok(build.includes("outfile: 'dist/index.js'"));
	assert.ok(build.includes("entryPoints: ['src/index.ts']"));
	assert.equal(pkg.files.join(' '), 'dist src README.md LICENSE');
	assert.ok(readFileSync(new URL('../LICENSE', import.meta.url), 'utf8').startsWith('MIT License'));
	assert.equal(pkg.private, undefined); // published on npm (pnpm pack:check)
	assert.ok(!pkg.dependencies);
});

test('client: the version is 0.API.x, and says the contract it speaks', () => {
	const [major, minor] = pkg.version.split('.').map(Number);
	assert.equal(major, 0);
	assert.equal(minor, API);
	assert.equal(pkg.sewr.api, API);
	assert.equal(pkg.sewr.format, CONTRACT_FORMAT);
});
