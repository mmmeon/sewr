// The web UI against core's demo router, for the project's website
// (vite.demo.config.ts builds it in place of src/app.tsx): the recordings'
// replies and a uci in memory in the page, no router, nothing sent, signed
// in at once (the demo takes any login). Not part of the package's build.
import { type Session, type Ubus } from '@sewr/core';
import { useEffect, useState } from 'preact/hooks';
import { Shell } from '../src/shell.tsx';

export function App() {
	const [demo, setDemo] = useState<{ ubus: Ubus; session: Session }>();
	// the recordings load when the page does, not with its first script
	const start = async () => {
		const [{ demoRouter }, { default: recorded }] = await Promise.all([import('@sewr/core/demo'), import('../../core/src/demo/recorded.json')]);
		const { ubus } = demoRouter(recorded as never);
		setDemo({ ubus, session: await ubus.login('root', '') });
	};
	useEffect(() => void start(), []);
	if (!demo) return <p aria-busy="true">Loading the demo…</p>;
	// signing out or an ended session starts the demo again
	return <Shell ubus={demo.ubus} session={demo.session} onLogout={() => { setDemo(undefined); void start(); }} onExpired={() => { setDemo(undefined); void start(); }} />;
}
