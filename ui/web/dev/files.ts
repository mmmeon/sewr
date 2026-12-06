// Build-time helpers shared by vite.config.ts and dev/size.ts (not in the
// page, nor in core).

import { readdirSync } from 'node:fs';
import { join, posix, relative } from 'node:path';

// every file under dir, relative to it, with / between parts
export const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true, recursive: true })
	.filter(e => e.isFile())
	.map(e => relative(dir, join(e.parentPath, e.name)).split('\\').join('/'));

// What the admin Overview loads right after sign-in, with no extensions:
// the chunks these web/src modules start (the shell's session job, the
// Overview's tiles, Health count and drift card, the theme, the service
// worker's registration) and their static imports, less the first load.
// Each is found among the first load's dynamic imports by its name
// (assets/NAME-HASH.js: a chunk is named after its module, or after its
// group in vite.config.ts); missing: a name that isn't there. first: the
// first load's scripts; read: a built file's text.
export const AFTER_SIGN_IN = ['session-job', 'tiles', 'health-count', 'drift', 'theme', 'pwa-register'];

export function afterSignInFiles(first: Iterable<string>, read: (file: string) => string): { files: Set<string>; missing: string[] } {
	const firstSet = new Set(first);
	// a script's imports, static or dynamic, as paths from the build's root
	const imports = (f: string, re: RegExp) => [...read(f).matchAll(re)].map(m => posix.join(posix.dirname(f), m[1]));
	const dynamic = [...firstSet].flatMap(f => imports(f, /\bimport\(\s*["'`](\.\/[^"'`]+\.js)["'`]\s*\)/g));
	const roots = AFTER_SIGN_IN.map(name => dynamic.find(f => new RegExp(`(^|/)${name}-[\\w-]{8}\\.js$`).test(f)));
	const files = new Set<string>();
	const todo = roots.filter(f => f !== undefined);
	while (todo.length) {
		const f = todo.pop()!;
		if (files.has(f) || firstSet.has(f)) continue;
		files.add(f);
		todo.push(...imports(f, /(?:\bfrom|\bimport)\s*["'](\.\/[^"']+\.js)["']/g));
	}
	return { files, missing: AFTER_SIGN_IN.filter((_, i) => !roots[i]) };
}
