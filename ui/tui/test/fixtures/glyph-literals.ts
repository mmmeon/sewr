// What glyphs.test.tsx's scan of the code finds: a literal, an escaped
// one, one in a template; a comment's ↑ isn't code
export const literal = 'Loading…'; /* nor ↓ here */
export const escaped = '\u2192';
export const template = `a ${literal} · b`;
