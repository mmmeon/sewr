import { locale, onLocale } from '@sewr/core';
import { render } from 'preact';
import { App } from './app.tsx';
import { startAsides } from './asides.ts';
import { focusMain } from './focus.ts';
import './base.css';
import './theme-load.ts';

// the kinds of aside shown, before the first render
startAsides();
const root = document.getElementById('app')!;
// index.html's frame (core's shell-boot.ts) taken over: render reuses its
// elements, so focus stays where it is, but for the page's main if its
// skip link had sent it there (the attribute that made it focusable isn't
// the app's)
const had = document.activeElement;
render(<App />, root);
root.removeAttribute('aria-busy');
if (had?.localName === 'main' && had.isConnected && document.activeElement !== had) focusMain({ preventScroll: true });
// another language (core's setLocale): the page's lang, everything worded again
onLocale(() => {
	document.documentElement.lang = locale();
	render(<App />, root);
});
// the service worker: its code loads only where there can be one
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
	if (isSecureContext) void import('./pwa-register.ts').then(m => m.registerServiceWorker(), () => {});
	else console.info('sewr: no service worker (offline shell, installing): not a secure context');
}
