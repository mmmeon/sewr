// Builds the package into dist/: index.js (ESM, every module in one file,
// with its source map) and a .d.ts per module (with declaration maps to
// src/, which the package ships too). Run: pnpm -C ui/client build.
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { build } from 'esbuild';

const dir = import.meta.dirname;
const dist = join(dir, 'dist');
rmSync(dist, { recursive: true, force: true });

await build({
	absWorkingDir: dir,
	entryPoints: ['src/index.ts'],
	outfile: 'dist/index.js',
	bundle: true,
	format: 'esm',
	platform: 'neutral',
	// what a browser of the last few years and Node 22.18 run as they are
	// (class fields and #private included)
	target: 'es2022',
	sourcemap: true,
	legalComments: 'none',
	logLevel: 'warning',
});

execFileSync(process.execPath, [join(dir, '../node_modules/typescript/bin/tsc'), '-p', join(dir, 'tsconfig.build.json')], { stdio: 'inherit' });

// tsc keeps the sources' './x.ts' (in imports, and in import("./x.ts")
// types it writes itself): a .d.ts names the declarations beside it, as
// TypeScript before 5.7 needs
for (const f of readdirSync(dist).filter(f => f.endsWith('.d.ts'))) {
	const p = join(dist, f);
	writeFileSync(p, readFileSync(p, 'utf8')
		.replace(/(from '\.\/[a-z0-9-]+)\.ts'/g, "$1.js'")
		.replace(/(import\(["']\.\/[a-z0-9-]+)\.ts(["']\))/g, '$1.js$2'));
}
