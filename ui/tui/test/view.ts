// What the shell hands a page, for a page on its own in a test: a session
// that may do everything, a fresh bar and snapshots, nothing else open,
// no extensions, notices of its own and no preferences read from the
// router (loading: a page tells it as one that keeps none).
import { AccountPrefsStore, Changes, memoryStore, NO_EXTENSIONS, Notices, StagedSnapshots, TERMINAL_CLIENT, Uci, type Ubus } from '@sewr/core';
import type { ViewProps } from '../src/parts.tsx';

export function viewProps(ubus: Ubus, over: Partial<ViewProps> = {}): ViewProps {
	return {
		ubus, intervalMs: 60_000, width: 100, height: 30, onExpired: () => {}, changes: new Changes(new Uci(ubus)),
		snapshots: new StagedSnapshots(memoryStore()), writable: true, onEditing: () => {}, onRisk: () => {},
		host: '192.168.1.1', client: TERMINAL_CLIENT, allowed: () => true, open: () => {}, ext: NO_EXTENSIONS, notices: new Notices(), prefs: new AccountPrefsStore(ubus),
		...over,
	};
}
