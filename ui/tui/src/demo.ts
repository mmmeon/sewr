// sewr --demo: the terminal client against core's demo router
// (core/src/demo), built from the recordings in the process, signed in at
// once (it takes any password). Imported only with --demo.
import type { Session, Ubus } from '@sewr/core';
import { demoRouter, type Recording } from '@sewr/core/demo';
import { demoText } from './demo-data.ts';

// the address the demo's router has on its LAN (as recorded): what the
// bar's notes reckon the client's connection by; nothing is sent to it
export const DEMO_ORIGIN = 'https://192.168.1.1';

export async function startDemo(user = 'root'): Promise<{ ubus: Ubus; session: Session }> {
	const { ubus } = demoRouter(JSON.parse(demoText()) as Recording);
	return { ubus, session: await ubus.login(user, '') };
}
