// Hooks only some screens use (none on the first page), here so they
// load with those screens: what the session may do for a screen's own
// calls (asked again, backing off, until rpcd answers: a failure isn't
// "nothing allowed"), and waiting for the router to restart.

import { accessHook, type AccessCheck, elapsedHook, formReportsHook, restartActionHook, restartHook, ROUTER_BACKOFF, type Ubus } from '@sewr/core';
import { useEffect } from 'preact/hooks';
import { base } from './hooks.ts';

const access = accessHook(base);
export const useAccess = (ubus: Ubus, checks: AccessCheck[], onExpired: () => void) => access(ubus, checks, onExpired, ROUTER_BACKOFF);
export const useRestartWatch = restartHook(base);
export const useRestart = restartActionHook(base);
export const useFormReports = formReportsHook(base);
export const useElapsed = elapsedHook(base);

// what a screen leaves out, on the console too (as the shell says a page's)
export function useNotesOnConsole(notes: string[]) {
	useEffect(() => {
		for (const n of notes) console.warn(`sewr: ${n}`);
	}, [notes.join('\n')]);
}
