import { locale, onLocale } from '@sewr/core';
import { render } from 'preact';
import { App } from './app.tsx';
import { startAsides } from './asides.ts';
import './base.css';
import './theme-load.ts';

// the kinds of aside shown, before the first render
startAsides();
const root = document.getElementById('app')!;
render(<App />, root);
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
