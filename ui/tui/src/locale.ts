// The UI's language in the terminal (core's setLocale, docs/i18n.md,
// Step 10 (e) as built), as the web's (web/src/locale.ts). English is
// built in. Another language's catalogue (by id) needs the build's table
// of each compiled English's id (build.ts: virtual:sewr-i18n-ids), which
// only another language imports. Language choice (step 10 (g)) calls this.
import { setLocale } from '@sewr/core';

export async function setLanguage(tag: string, messages: Record<string, string> = {}) {
	const ids = tag === 'en' || !Object.keys(messages).length ? {} : (await import('virtual:sewr-i18n-ids')).default;
	setLocale(tag, messages, ids);
}
