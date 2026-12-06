// What the terminal knows of sewr, from the tree it's built from: the
// lowest sewr it works with, the floor sewr-web's package requires
// (SEWR_DEPENDS in ../../packages/sewr-web/Makefile, sewr (>=X.Y.Z)), and
// the sewr it was built with (PKG_VERSION in ../../packages/sewr/Makefile). build.ts makes
// them constants of the bundle (__SEWR_FLOOR__, __SEWR_VERSION__), as
// test/register.ts does for the tests; the terminal says when the
// router's sewr is older than the floor, or a later major (minor while
// 0.x) than the sewr it was built with (core's sewrVersionNote).
import { readFileSync } from 'node:fs';

const makefile = (pkg: string) => readFileSync(new URL(`../../packages/${pkg}/Makefile`, import.meta.url), 'utf8');

export function sewrFloor(): string {
	const m = /^SEWR_DEPENDS:=.*\bsewr \(>=(\d+\.\d+\.\d+)\)/m.exec(makefile('sewr-web'));
	if (!m) throw new Error('packages/sewr-web/Makefile: no sewr (>=X.Y.Z) in SEWR_DEPENDS');
	return m[1];
}

export function sewrVersion(): string {
	const m = /^PKG_VERSION:=(\d+\.\d+\.\d+)$/m.exec(makefile('sewr'));
	if (!m) throw new Error('packages/sewr/Makefile: no PKG_VERSION:=X.Y.Z');
	return m[1];
}

// both, as esbuild's define takes them
export const sewrDefines = () => ({ __SEWR_FLOOR__: JSON.stringify(sewrFloor()), __SEWR_VERSION__: JSON.stringify(sewrVersion()) });
