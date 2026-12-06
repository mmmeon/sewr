import { t } from './i18n.ts';

// Sentences said one after another (an aside and what's always said: a
// field's explanation and its warning), the empty ones (an aside hidden)
// left out; each a whole message, joined as the language joins them
export function sentences(...parts: string[]): string {
	const said = parts.filter(Boolean);
	return said.length ? said.reduce((first, next) => t('sewr.core.common.sentences', '{first} {next}', { first, next })) : '';
}
