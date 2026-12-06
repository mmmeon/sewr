// The page as an app: a new version of it (its service worker, sw.ts,
// registered by pwa-register.ts), and what to do when a chunk of the page
// is gone (the web files were rebuilt or upgraded while the tab was open).

import { chunkProbe, chunkReloadDecision, chunkUrl, isChunkLoadError, NewVersion, type ReloadRecord, t } from '@sewr/core';
import { useStore } from './hooks.ts';
import { stored } from './storage.ts';

// A new version of the page took over (its worker activated while this tab
// was open): offer a reload, never do it unasked (the page may have edits).
// The first worker taking over a page no worker served (the first visit)
// isn't a new version; one after it is (core's NewVersion). A page loaded
// past an active worker (Shift-reload) may be newer than that worker: one
// that installs then and has the page's files isn't new either. Followed
// from the page's start, so one that took over on the sign-in page is
// offered once signed in.
export const newVersion = new NewVersion();

export const useNewVersion = (): boolean => useStore(newVersion);

// --- a chunk that's gone

// automatic reloads in this tab (sessionStorage)
const reloads = stored<ReloadRecord>('sewr.chunk-reload', () => sessionStorage);

// the router's answer for the file now, past every cache (the service
// worker passes HEAD requests on)
async function probe(url: string) {
	try {
		const r = await fetch(url, { method: 'HEAD', cache: 'no-store' });
		return chunkProbe({ status: r.status });
	} catch {
		return chunkProbe({ error: true });
	}
}

// What to do about a chunk that failed to load. Reload only if the router
// says now that it's gone (404: the web files changed), once in a while,
// after a delay; if it doesn't answer (it's down, or this device is
// offline), or the file is there after all, or the browser didn't say
// which file it was, ask (the shell tries again once the router answers).
// Without sessionStorage nothing is reloaded automatically: it couldn't be
// counted.
// 'unreachable': asked, because the router didn't answer (the shell then
// finds out it's down, and tries again once it answers).
export async function onChunkError(e: unknown): Promise<'reloading' | 'ask' | 'unreachable' | 'other'> {
	if (!isChunkLoadError(e)) return 'other';
	const url = chunkUrl(e);
	if (!navigator.onLine) return 'unreachable';
	if (!url) return 'ask';
	const found = await probe(url);
	if (found !== 'missing') return found === 'unreachable' ? 'unreachable' : 'ask';
	return reloadOnce(t('sewr.web.pwa.gone', '{url} is gone from the router', { url }));
}

// Reload (after a delay) if this tab hasn't lately: the counted, delayed
// reload of a missing chunk, and of a page that failed while the router
// was away, once it answers again. A browser keeps a module that failed
// to load as failed (import() again doesn't fetch it), so a reload is how
// the page tries again.
export function reloadOnce(why: string): 'reloading' | 'ask' {
	const d = chunkReloadDecision(reloads.get(), Date.now(), { online: navigator.onLine });
	if (!d.reload || !reloads.set(d.record)) return 'ask';
	console.info(`sewr: ${why}; reloading in ${d.delayMs / 1000} s`);
	setTimeout(() => location.reload(), d.delayMs);
	return 'reloading';
}
// (vite's preloading of a chunk's imports throws its error into the
// import's promise unless vite:preloadError is cancelled, which would make
// the import resolve to nothing: left as it is, the import fails with it)

// An import of a chunk to try again after it failed: the browser keeps a
// module that failed to load as failed, so the next try asks for it under
// another address (?again=…). (A chunk it imports that failed too stays
// failed until a reload: the first-load code covers that case.) Once it
// has loaded, that module is the one from then on, and a try under way is
// shared: one copy of the module, never fetched again.
export function retryable<T>(load: () => Promise<T>): () => Promise<T> {
	let url: string | undefined;
	let loaded: Promise<T> | undefined;
	let trying: Promise<T> | undefined;
	return () => loaded ?? trying ?? (trying = (url ? import(/* @vite-ignore */ `${url}?again=${Date.now()}`) as Promise<T> : load()).then(m => {
		loaded = Promise.resolve(m);
		return m;
	}, (e: unknown) => {
		url = chunkUrl(e) ?? url;
		throw e;
	}).finally(() => {
		trying = undefined;
	}));
}
