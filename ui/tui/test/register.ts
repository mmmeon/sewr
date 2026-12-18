// node --import ./tui/test/register.ts: lets the tests import .tsx,
// compiled with esbuild (the build already uses it); everything else as
// Node loads it; __SEWR_FLOOR__ and __SEWR_VERSION__ as the build has them.
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerHooks } from 'node:module';
import { transformSync } from 'esbuild';
import { sewrDefines } from '../sewr-floor.ts';

// an earlier terminal's dismissals file (dismissals.ts reads it) kept apart from the user's
process.env.XDG_STATE_HOME = mkdtempSync(join(tmpdir(), 'sewr-test-state-'));

// every kind of aside shown, as the tests were written (their default,
// none, is the user's: asides.test.tsx)
const { memoryAsides } = await import('../src/asides.ts');
memoryAsides.set(['explain', 'hint', 'example', 'advice']);

registerHooks({
	load(url, context, next) {
		if (!url.startsWith('file:') || !url.endsWith('.tsx')) return next(url, context);
		const source = readFileSync(new URL(url), 'utf8');
		const out = transformSync(source, {
			loader: 'tsx', jsx: 'automatic', format: 'esm', sourcefile: url, sourcemap: 'inline', define: sewrDefines(),
		});
		return { format: 'module', source: out.code, shortCircuit: true };
	},
});

// a page at once, and its "Loading…", as the tests were written (held.tsx;
// its own tests set them)
const { pace } = await import('../src/held.tsx');
pace.holdMs = 0;
pace.loadingMs = 0;
