// A slot's source by its definition's file and its id, and what a form's
// parts have the screen load. A module of its own: what loads sources and
// what decides to load them both take it.

import { type AccessCheck } from '../client.ts';
import type { SlotSource } from '../plugin-page.ts';
import type { Wanted } from './slot-sources.ts';

// a source by its definition's file and its id
export const sourceKey = (file: string, id: string) => `${file}\n${id}`;

// What a form's parts (protocols, a section's parts) have the screen load,
// those the session may call.
export function partSources(parts: { file?: string; sources?: Map<string, SlotSource> }[], may: (alts: AccessCheck[][]) => boolean): Map<string, Wanted> {
	const out = new Map<string, Wanted>();
	for (const p of parts) for (const [id, source] of p.sources ?? []) if (p.file && may(source.checks)) out.set(sourceKey(p.file, id), { file: p.file, source, inputs: {} });
	return out;
}
