import { ANONYMOUS_SID, apartCall, clearCache, endStoredSession, type KeptMenu, MENU_KEY, type Session, SESSION_KEY, sessionEndedText, snapshotKey, Ubus } from '@sewr/core';
import { useState } from 'preact/hooks';
import { Login } from './screens/login.tsx';
import { Shell } from './shell.tsx';
import { localKeys, stored } from './storage.ts';

// The session survives reloads; without storage the user signs in per page
// load. (index.html's frame reads it too: core's shell-boot.ts)
const savedSession = stored<Session>(SESSION_KEY);
// the menu the shell keeps for index.html's frame (shell.tsx)
const savedMenu = stored<KeptMenu>(MENU_KEY);

export function App() {
	const [ubus] = useState(() => new Ubus({ url: '/ubus', sid: savedSession.get()?.sid, merge: { apart: apartCall } }));
	const [session, setSession] = useState(() => savedSession.get() ?? null);
	const [notice, setNotice] = useState<string>();

	// (the pages' data kept for revisits is a session's: core's page-cache.ts)
	const signedIn = (s: Session) => {
		clearCache();
		savedSession.set(s);
		setNotice(undefined);
		setSession(s);
	};
	// this session ended (sign-out, expiry): its stored login, staged-change
	// snapshot and menu go, unless another tab has signed in since
	const signedOut = (message?: string) => {
		ubus.sid = ANONYMOUS_SID;
		clearCache();
		if (session) {
			endStoredSession(savedSession, session.sid);
			localKeys.remove(snapshotKey(session.sid));
			if (savedMenu.get()?.sid === session.sid) savedMenu.set(undefined);
		}
		setNotice(message);
		setSession(null);
	};

	// signing out: the stored login goes and the sign-in page shows at
	// once, not after the router answers (slow, or away: up to the call's
	// timeout); the session ends on the router meanwhile, 5 s at most
	const signOut = () => {
		void ubus.with({ timeoutMs: 5000 }).logout();
		signedOut();
	};

	return session
		? <Shell
			ubus={ubus}
			session={session}
			onLogout={signOut}
			onExpired={message => signedOut(message ?? sessionEndedText())} />
		: <Login ubus={ubus} notice={notice} onLogin={signedIn} />;
}
