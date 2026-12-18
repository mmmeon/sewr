// The UI's language and its catalogue (i18n.ts's t words by them): set
// by setLocale, which (step 10 (g)'s) language choice calls; those
// listening (onLocale) show and check again what's worded. Apart from
// i18n.ts, which reads this state (both are in the web's first load).

export const wording = {
	lang: 'en',
	// the language's catalogue by id
	byId: {} as Record<string, string>,
	// by English, for the web's compiled calls
	byEnglish: new Map<string, string>(),
	rules: new Intl.PluralRules('en'),
	// one more each setLocale (and setAsides): what was worded before is
	// worded again
	version: 0,
	// the kinds of aside shown (aside(), below)
	asides: new Set<AsideKind>(['explain', 'hint', 'example', 'advice']),
};
const listeners = new Set<() => void>();

// the UI's language, a BCP 47 tag ('en')
export const locale = () => wording.lang;

// A label (a title, a button's) put into a sentence: its first letter
// lower-cased in English ("Peers" in "its peers"), as it is in any other
// language, whose translator writes the sentence around it
// (only a plain capitalised word: LuCI, OpenWrt, WireGuard and Wi-Fi stay
// as they are)
export const isEnglish = () => /^en(-|$)/.test(locale());
export const inSentence = (label: string) => (isEnglish() && /^[A-Z][a-z]+(?=$|[\s,.;:!?)])/.test(label) ? label[0].toLowerCase() + label.slice(1) : label);

// Sets the UI's language: catalogue, its messages by id (none: English);
// ids, each compiled English's id (the web's build table, web/dev/i18n.ts),
// so its compiled calls find their translation. Then tells those
// listening.
export function setLocale(tag: string, catalogue: Record<string, string> = {}, ids: Record<string, string> = {}) {
	// first: a tag Intl refuses throws here, before anything changed
	const rules = new Intl.PluralRules(tag);
	wording.lang = tag;
	wording.byId = catalogue;
	wording.byEnglish = new Map(Object.entries(ids).filter(([, id]) => Object.hasOwn(catalogue, id)).map(([en, id]) => [en, catalogue[id]]));
	wording.rules = rules;
	wording.version++;
	for (const f of listeners) f();
}

// f is called after each setLocale; the returned function stops that
export function onLocale(f: () => void) {
	listeners.add(f);
	return () => void listeners.delete(f);
}

// Asides (docs/i18n.md, Kinds of text): text a user may hide, each kind
// behind its own setting. explain: a sentence that says what something is
// or does; hint: how to use the UI (a key, a placeholder, "press Enter
// to"); example: a sample value; advice: what one may want to do. Their
// ids have the kind as the segment before the last
// (sewr.web.screens.backup.explain.restore_keeps). Warnings, errors, state
// and confirmations are never asides.
export const ASIDE_KINDS = ['explain', 'hint', 'example', 'advice'] as const;
export type AsideKind = typeof ASIDE_KINDS[number];
export const isAsideKind = (k: unknown): k is AsideKind => (ASIDE_KINDS as readonly unknown[]).includes(k);

// text, or '' while its kind is hidden. Core shows every kind until a
// client says otherwise (setAsides, from the user's preference).
export const aside = (kind: AsideKind, text: string): string => (wording.asides.has(kind) ? text : '');
export const asideShown = (kind: AsideKind) => wording.asides.has(kind);

// The protected kinds: never hidden. Most are found from where a text is
// said (web/dev/i18n.ts, kindAt's rules); protect(kind, t(…)) marks one
// whose place says nothing (a helper's plain argument, a function's
// returned note, the protected half of sentences(aside(…), t(…))). It
// gives text back as it is: the web's and the terminal's builds write
// just the text in its place, so it costs nothing at run time. Never
// around an aside (the extractor fails for that, and for another kind).
export type ProtectedKind = 'warning' | 'error' | 'state' | 'confirm';
export const protect = (_kind: ProtectedKind, text: string): string => text;

// The kinds of aside shown; what's worded is worded again (as after
// setLocale), so a hidden aside goes and a shown one comes
export function setAsides(kinds: Iterable<AsideKind>) {
	const next = new Set([...kinds].filter(isAsideKind));
	if (next.size === wording.asides.size && [...next].every(k => wording.asides.has(k))) return;
	wording.asides = next;
	wording.version++;
	for (const f of listeners) f();
}
