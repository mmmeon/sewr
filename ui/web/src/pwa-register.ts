// Registering the service worker (sw.ts), which keeps the static files of
// one version, and following its versions (pwa.ts's newVersion). Loaded
// by main.tsx once the page has rendered, so it's not in the first load.
//
// A service worker needs a secure context: https with a certificate the
// browser trusts, or http://localhost / 127.0.0.1. On a router's
// self-signed certificate the registration fails (the browser won't fetch
// the worker's script); the page then works as before, without the offline
// shell or installing: nothing is retried, it's said on the console once.

import { SAME_BUILD } from '@sewr/core';
import { newVersion } from './pwa.ts';

export function registerServiceWorker() {
	followVersions(navigator.serviceWorker);
	navigator.serviceWorker.register('./sw.js', { scope: './' }).catch((e: Error) => {
		// e.g. a self-signed certificate: "An SSL certificate error occurred when fetching the script"
		console.info(`sewr: no service worker (offline shell, installing): ${e.message}`);
	});
}

function followVersions(sw: ServiceWorkerContainer) {
	if (sw.controller) newVersion.served();
	else sw.getRegistration().then(r => r?.active && newVersion.loadedPast(), () => {});
	sw.addEventListener('controllerchange', () => void ownBuild(sw.controller).then(own => newVersion.tookOver(own)));
}

// whether the worker has the page's own files (its scripts and stylesheets,
// named by their hash); undefined if it doesn't say in a moment (a worker
// of a build from before it was asked)
function ownBuild(worker: ServiceWorker | null): Promise<boolean | undefined> {
	if (!worker) return Promise.resolve(undefined);
	// (not the theme's stylesheet: no build's own)
	const urls = [...document.querySelectorAll<HTMLScriptElement | HTMLLinkElement>('script[src], link[rel="stylesheet"]:not(#sewr-style), link[rel="modulepreload"]')]
		.map(e => ('src' in e ? e.src : e.href));
	return new Promise(resolve => {
		const { port1, port2 } = new MessageChannel();
		const timer = setTimeout(() => {
			port1.close();
			resolve(undefined);
		}, 2000);
		port1.onmessage = e => {
			clearTimeout(timer);
			port1.close();
			resolve(typeof e.data === 'boolean' ? e.data : undefined);
		};
		worker.postMessage({ type: SAME_BUILD, urls }, [port2]);
	});
}

