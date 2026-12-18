// One request for a load several parts of a client ask for at once (the
// shell's notices and the Overview, at sign-in), nothing kept past it: a
// load under way that another caller joins. By the ubus asked: another
// session's, or another client's options (Ubus.with), never shares. In
// the web's first load (the Overview's upgrades); the client's merge
// (UbusOptions.merge) puts the same moment's calls in one request.

import type { Ubus } from './client.ts';

const loading = new WeakMap<Ubus, Map<string, Promise<unknown>>>();

// load() unless the same load (by key) is under way on this ubus: then
// its answer. Once it ends the next caller asks again.
export function shared<T>(ubus: Ubus, key: string, load: () => Promise<T>): Promise<T> {
	let m = loading.get(ubus);
	if (!m) loading.set(ubus, m = new Map());
	const under = m.get(key);
	if (under) return under as Promise<T>;
	const p = load().finally(() => m.delete(key));
	m.set(key, p);
	return p;
}
