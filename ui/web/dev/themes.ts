// The themes sewr ships as packages of their own (sewr-theme-NAME, in
// ../../../packages/): each one's stylesheet and listing (themes/NAME.css,
// themes/NAME.json, core's Style without its name), from the package's own
// src/NAME.css, as `pnpm build:themes` writes them into the package's
// htdocs/ and `pnpm dev` serves them. The packages' install scripts put
// the listings together into themes/index.json (sewr.mk).
//
//   node web/dev/themes.ts      build every theme's package files
//
// The reference theme: its layout, palette and look are all sewr's, in
// packages/sewr-theme-reference/src/reference.css; the listing's bg (the
// browser's bar) is its --bg, light and dark. The build fails if either
// is missing. Each theme is built as an outside one is, by
// ui/tools/sewr-theme-build.ts.

import { join, resolve } from 'node:path';
import { buildTheme, offContract, readContract, type Theme, writeTheme } from '../../tools/sewr-theme-build.ts';

export type { Theme };

const here = import.meta.dirname;
// the repository's packages/, where each theme's package is
const packages = resolve(here, '../../../packages');

// (as an outside theme is built: ui/tools/sewr-theme-build.ts)
const reference = (): Theme => buildTheme(join(packages, 'sewr-theme-reference/src/reference.css'), 'Reference', 'packages/sewr-theme-reference/src/reference.css');

const tacit = (): Theme => buildTheme(join(packages, 'sewr-theme-tacit/src/tacit.css'), 'Tacit', 'packages/sewr-theme-tacit/src/tacit.css');
const vanilla = (): Theme => buildTheme(join(packages, 'sewr-theme-vanilla/src/vanilla.css'), 'Vanilla', 'packages/sewr-theme-vanilla/src/vanilla.css');
const sacred = (): Theme => buildTheme(join(packages, 'sewr-theme-sacred/src/sacred.css'), 'Sacred', 'packages/sewr-theme-sacred/src/sacred.css');
const astryx = (): Theme => buildTheme(join(packages, 'sewr-theme-astryx/src/astryx.css'), 'Astryx', 'packages/sewr-theme-astryx/src/astryx.css');

// by name: its package is sewr-theme-NAME
export const THEMES: Record<string, () => Theme> = { reference, astryx, sacred, tacit, vanilla };

export function buildThemes() {
	for (const [name, make] of Object.entries(THEMES)) {
		const t = make();
		for (const s of offContract(t.css, readContract())) console.warn(`sewr-theme-${name}: ${s} isn't in the theme contract (api/theme.json)`);
		writeTheme(join(packages, `sewr-theme-${name}/htdocs/ui/themes`), name, t);
		console.log(`sewr-theme-${name}: ${t.css.length} bytes`);
	}
}

// run as a script, not imported (vite.config.ts)
if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) buildThemes();
