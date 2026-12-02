import { type Session, Ubus } from '@sewr/core';
import { useApp, useInput, useWindowSize } from 'ink';
import { useState } from 'react';
import { frame } from './frame.ts';
import { Login } from './login.tsx';
import { Shell } from './shell.tsx';

// how long quitting waits for the router to end the session
const SIGN_OUT_MS = 3000;

interface Props {
	ubus: Ubus;
	origin: string;
	user: string;
	password?: string; // given (--password-command): the first sign-in is made with it
	intervalMs: number;
	session?: Session; // signed in already (the demo's)
	demo?: boolean;    // the demo's router (core/src/demo): the header says so
}

// Signs in (unless given a session), then the shell; a session that ends
// later is the shell's to sign in again (it keeps the page and what was
// staged).
export function App({ ubus, origin, user, password, intervalMs, session: given, demo = false }: Props) {
	const { exit } = useApp();
	const [session, setSession] = useState<Session | null>(given ?? null);
	// the sign-in fits the terminal (frame.ts: a row to spare outside fullscreen)
	const { rows } = useWindowSize();

	// don't leave a session behind on the router, nor wait long for one
	// that doesn't answer (now: not at all)
	const quit = async (now = false) => {
		if (!now) await ubus.with({ timeoutMs: SIGN_OUT_MS }).logout();
		exit();
	};
	// Ctrl-C before signing in (Ink's own is off: once signed in, it's the shell's to ask)
	useInput((input, key) => {
		if (!session && key.ctrl && input === 'c') exit();
	});

	return session
		? <Shell ubus={ubus} origin={origin} session={session} intervalMs={intervalMs} demo={demo} onQuit={now => void quit(now)} />
		: <Login ubus={ubus} origin={origin} user={user} password={password} height={Math.max(1, rows - frame.spare)} onLogin={setSession} onQuit={exit} />;
}
