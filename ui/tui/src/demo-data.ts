// The demo's recordings as text (core/src/demo/recorded.json), read only
// by `sewr --demo`. From the source, the file; in the bundle, build.ts puts
// them in the bundle compressed in place of this module, so the bundle
// stays one file and a start without --demo neither reads nor parses them.
import { readFileSync } from 'node:fs';

export const demoText = (): string => readFileSync(new URL('../../core/src/demo/recorded.json', import.meta.url), 'utf8');
