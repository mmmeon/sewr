// What sewr settings says of the asides (locale.ts's aside(): docs/i18n.md,
// Kinds of text), the web's and the terminal's alike: a switch for each
// kind, all off until turned on, kept as the notices' kinds are (the
// account's where the router keeps its preferences: prefs.ts's
// accountAsides).
import type { AsideKind } from './locale.ts';
import { perLocale, perLocaleList, t } from './i18n.ts';

export const ASIDE_SETTING_WORDS = perLocale(() => ({
	title: t('sewr.core.aside-settings.title', 'Extra text'),
	shown: t('sewr.core.aside-settings.shown', 'Shown'),
	// not an aside itself: said where the switches are, whichever are off
	about: t('sewr.core.aside-settings.about', 'Text you can do without once you know your way around. Warnings, errors, questions and what something is doing are always shown.'),
}));

export const ASIDE_SETTINGS = perLocaleList((): { kind: AsideKind; label: string }[] => [
	{ kind: 'explain', label: t('sewr.core.aside-settings.explanations', 'Explanations') },
	{ kind: 'hint', label: t('sewr.core.aside-settings.hints', 'Hints') },
	{ kind: 'example', label: t('sewr.core.aside-settings.examples', 'Examples') },
	{ kind: 'advice', label: t('sewr.core.aside-settings.advice', 'Advice') },
]);
