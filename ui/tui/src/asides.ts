// The kinds of aside shown (explanations, hints, examples, advice; core's
// setAsides): the login's on the router where it keeps its preferences
// (core's accountAsides, the web following the same), else these, for as
// long as sewr runs (nothing on disk, as the notices' kinds). None until
// turned on (sewr settings, Extra text): main.tsx says so before the
// sign-in screen.
import type { AsideKind } from '@sewr/core';

let kept: AsideKind[] | undefined;
export const memoryAsides = {
	get: () => kept,
	set: (v: AsideKind[]) => void (kept = v),
};
