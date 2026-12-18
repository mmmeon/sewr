// The web UI as a page of the project's website: the demo router in the
// page (dev/demo-app.tsx in place of app.tsx), the themes beside it, built
// into ../../site/demo. Not the package's build: no service worker, no
// first-load budgets.
//
//   pnpm -C ui build:demo
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { mergeConfig, type Plugin } from 'vite';
import { writeTheme } from '../tools/sewr-theme-build.ts';
import { THEMES } from './dev/themes.ts';
import base from './vite.config.ts';

// and index.html's frame (shell-boot), which draws the sign-in page the demo never shows
const OFF = new Set(['sewr-first-load-guard', 'sewr-service-worker', 'sewr-shell-boot']);
const outDir = resolve(import.meta.dirname, '../../site/demo');

// themes/NAME.css and themes/index.json, as the themes' packages install them
function demoThemes(): Plugin {
	return {
		name: 'sewr-demo-themes',
		apply: 'build',
		closeBundle() {
			const dir = join(outDir, 'themes');
			mkdirSync(dir, { recursive: true });
			const listing: Record<string, unknown> = {};
			for (const [name, make] of Object.entries(THEMES)) {
				const t = make();
				writeTheme(dir, name, t);
				listing[name] = t.listing;
			}
			writeFileSync(join(dir, 'index.json'), JSON.stringify(listing));
		},
	};
}

export default mergeConfig({
	...base,
	plugins: (base.plugins as Plugin[]).flat().filter(p => !OFF.has(p.name)),
}, {
	plugins: [demoThemes()],
	resolve: { alias: [{ find: /^\.\/app\.tsx$/, replacement: resolve(import.meta.dirname, 'dev/demo-app.tsx') }] },
	// no service worker: it's a demo, and sw.js isn't built
	define: { 'import.meta.env.PROD': 'false' },
	build: { outDir, emptyOutDir: true },
});
