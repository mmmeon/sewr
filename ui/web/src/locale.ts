// The UI's language in the web (core's setLocale, docs/i18n.md, Step 10
// (e) as built). English is built in. Another language's catalogue (by
// id; its files come with step 10 (f)) needs the build's table of each
// compiled English's id (web/dev/i18n.ts), a chunk of its own that only
// another language loads. Language choice (step 10 (g)) calls this.
import { setLocale } from '@sewr/core';

export async function setLanguage(tag: string, messages: Record<string, string> = {}) {
	const ids = tag === 'en' || !Object.keys(messages).length ? {} : (await import('virtual:sewr-i18n-ids')).default;
	setLocale(tag, messages, ids);
}
