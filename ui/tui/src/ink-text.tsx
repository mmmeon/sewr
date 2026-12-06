// The terminal's Text, the only one the client draws with: every string
// it's given is held to one line of plain text here, whatever it came from
// (a router's value, a source's, a definition's), so a path added later
// can't miss it. Ink keeps SGR and OSC sequences in what it draws, so an
// SSID holding ESC ] 52 ; ... BEL would write the terminal's clipboard. A
// string with anything but plain text shows as NOT_PLAIN; it's what's
// drawn only, nothing here reaches a value or what's written.
//
// ASCII mode (glyphs.ts) is Glyphs', around everything (main.tsx's): every
// line drawn under it as asciiText() makes it, once Ink has laid it out,
// wrapped and cut it (Ink's own … where it cuts a line too). A stand-in
// takes the columns its character took, so the frame is the one Unicode
// mode draws, character for character: the rows the client counts are
// the rows drawn, whatever the text. Text before Ink lays it out isn't
// where: a wide character's ?? would wrap where the character can't.

import { shownText } from '@sewr/core';
import { Text as InkText, renderToString, type TextProps } from 'ink';
import { cloneElement, createContext, createElement, Fragment, isValidElement, type ReactElement, type ReactNode, use, useMemo } from 'react';
import { asciiText } from './glyphs.ts';

// a text as it's drawn: line by line (the client's own text may have line breaks)
// (a tab as a space: Ink's layout counts it as no column)
export const drawn = (s: unknown): string => (typeof s !== 'string' ? String(s ?? '') : s.split('\n').map(shownText).join('\n').replace(/\t/g, ' '));

function held(c: ReactNode): ReactNode {
	if (typeof c === 'string') return drawn(c);
	if (Array.isArray(c)) return c.map(held);
	if (isValidElement(c) && c.type === Fragment) {
		const f = c as ReactElement<{ children?: ReactNode }>;
		const kids = held(f.props.children);
		return Array.isArray(kids) ? cloneElement(f, undefined, ...kids) : cloneElement(f, undefined, kids);
	}
	return c;
}

export function Text({ children, ...props }: TextProps) {
	const kids = held(children);
	return Array.isArray(kids) ? createElement(InkText, props, ...kids) : createElement(InkText, props, kids);
}

// how the terminal is drawn, for what's drawn otherwise in ASCII (a box's
// border, a QR code): ascii, ASCII mode; styled, whether Ink draws styles
// at all (colours, inverse: not where TERM is dumb, or FORCE_COLOR=0)
export interface GlyphMode {
	ascii: boolean;
	styled: boolean;
}
const Mode = createContext<GlyphMode>({ ascii: false, styled: true });
export const useGlyphs = () => use(Mode);

// whether Ink draws styles here (its chalk's colour level): asked once,
// before the app is drawn
export const stylesShown = () => renderToString(createElement(InkText, { inverse: true }, 'x')).includes('\x1b[');

// a line as Ink draws it in ASCII: its text, not the sequences of its
// styles and links (SGR; OSC ended by BEL, ESC \ or C1's ST: all a line
// can have, a string with any other is NOT_PLAIN)
// eslint-disable-next-line no-control-regex
const STYLE = /(\x1b\[[0-9;:?]*[A-Za-z]|\x1b\][^\x07\x1b\x9c]*(?:\x07|\x1b\\|\x9c))/;
export const asciiLine = (line: string) => (/^[\x00-\x7f]*$/.test(line) ? line : line.split(STYLE).map((p, i) => (i % 2 ? p : asciiText(p))).join(''));
const WHOLE = { flexDirection: 'column', flexGrow: 0, flexShrink: 1, flexWrap: 'nowrap' };

// ascii: everything under it drawn in ASCII, through a box whose transform
// Ink applies to each line of text it draws under it (an Ink box's
// internal transform: Ink's Transform can't hold boxes). Not to what Ink
// draws otherwise: a box's border (borderOf gives classic's, which every
// border here goes through: glyphs.test.tsx), a background (spaces),
// <Static>'s output (drawn apart; the client has none: plain.test.tsx), or
// the text it gives a screen reader (INK_SCREEN_READER: no transforms)
export function Glyphs({ ascii, styled = true, children }: { ascii: boolean; styled?: boolean; children?: ReactNode }) {
	const mode = useMemo(() => ({ ascii, styled }), [ascii, styled]);
	return createElement(Mode, { value: mode }, ascii ? createElement('ink-box', { style: WHOLE, internal_transform: asciiLine }, children) : children);
}
