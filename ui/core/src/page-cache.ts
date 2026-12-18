// A page's last data this session, kept in memory (never storage), so a
// page opened again shows it at once, as not yet current (stale), until
// its own load answers. One session's at a time: keyed by a loader's key
// under the session's id, all of it gone on sign-out, expiry (clearCache)
// and with data kept for another session (a new sign-in). A key is a
// string a page names its loader by, or an object (a settings form's
// definition; dropped with it); a loader without one isn't kept. In the
// web's first load (controllers.ts).

import { ANONYMOUS_SID } from './client.ts';

// where a loader's data is kept: on session's id (a Ubus: the session it
// is on now), under key
export interface CacheSlot {
	session: { readonly sid: string };
	key: string | object;
}

let sid: string | undefined;
let named = new Map<string, unknown>();
let owned = new WeakMap<object, unknown>();

// what was kept in the slot for its session now, if anything
export function cached<T>(slot: CacheSlot | undefined): T | undefined {
	if (!slot || slot.session.sid !== sid) return undefined;
	return (typeof slot.key === 'string' ? named.get(slot.key) : owned.get(slot.key)) as T | undefined;
}

// keeps what a load that began on session at (its id then) found, unless
// the session has changed since (signed out, or in again)
export function keep(slot: CacheSlot | undefined, at: string, data: unknown): void {
	if (!slot || data === undefined || at === ANONYMOUS_SID || slot.session.sid !== at) return;
	if (sid !== at) clearCache();
	sid = at;
	if (typeof slot.key === 'string') named.set(slot.key, data);
	else owned.set(slot.key, data);
}

export function clearCache(): void {
	sid = undefined;
	named = new Map();
	owned = new WeakMap();
}
