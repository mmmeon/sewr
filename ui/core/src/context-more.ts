// What a form's context takes of its screen's slots (SlotCheck: ext-recheck.ts):
// calls that ride on its load, what the session may call, a contribution's
// sources as loaded. A module of its own: Interfaces and Wireless share it.

import { type AccessCheck, type Call, type Json, type Result } from './client.ts';

export interface ContextMore {
	ask(): { calls: Call[]; take(replies: Result<Json>[]): void };
	may?(alts: AccessCheck[][]): boolean;
	sourceRows?(file: string, source: string): Record<string, string>[] | undefined;
}

export const moreContext = (more?: ContextMore) => ({
	...(more?.may ? { may: (c: AccessCheck[][]) => more.may!(c) } : {}),
	...(more?.sourceRows ? { sourceRows: (file: string, source: string) => more.sourceRows!(file, source) } : {}),
});
