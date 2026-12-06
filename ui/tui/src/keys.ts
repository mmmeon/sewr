// Who has the keys. Ink hands every key to every useInput, so the shell
// says which layer takes them: a question or the sign-in while one is
// open, else the page and the shell's own keys (pages, the bar, quit).
// A field being edited takes them from everything else (capture), so
// typing a q into a host name doesn't quit, nor a b restart the router.
//
// Whose they are is decided when a key comes (gate, set as the shell and
// the form render), not by Ink's isActive: that changes only once React's
// effects have run, and a key typed in between would go to the layer
// before (an s right after Enter, saving, would be lost).

import { type Key, useInput } from 'ink';
import { createContext, useContext, useEffect, useRef } from 'react';
import { asideShown, inSentence, t } from '@sewr/core';
import { G, SEP } from './glyphs.ts';

// asked above the bar: y does it, n or Escape doesn't
export interface Question {
	text: string;
	yes: string;      // what y does, e.g. 'Restart now'
	strong?: boolean; // it can't be undone, or cuts the router off
	onYes: () => void;
}

// core's question about an action (ask, detail, the action's label;
// strong where it can't be undone or cuts the router off) as the
// shell's: what it takes back
export const askAbout = (ask: ShellKeys['ask'], q: { ask: string; detail: string; label: string; strong?: boolean }, onYes: () => void) =>
	ask({ text: `${q.ask} ${q.detail}`, yes: q.label, strong: q.strong, onYes });

// What asks a question about something (a row, a button's key), taking it
// back once that is gone: the question's key checked by there after each
// render. Returns what asks (key, the core's question, what yes does).
export function useTakeBack(ask: ShellKeys['ask'], there: (key: string) => boolean) {
	const asked = useRef<{ key: string; takeBack: () => void } | undefined>(undefined);
	useEffect(() => {
		if (asked.current && !there(asked.current.key)) {
			asked.current.takeBack();
			asked.current = undefined;
		}
	});
	return (key: string, q: Parameters<typeof askAbout>[1], yes: () => void) => {
		asked.current = { key, takeBack: askAbout(ask, q, () => {
			asked.current = undefined;
			yes();
		}) };
	};
}

export interface KeyGate {
	modal: boolean;    // a question, the sign-in or the page list has the keys (the page's own gate: also while the bar's open list hides the page)
	captured: boolean; // a field being edited has them
}

export interface ShellKeys {
	gate: KeyGate;
	capture: (on: boolean) => void; // for what the shell shows (its keys line)
	// returns what takes it back (once what it asks about is gone)
	ask: (q: Question) => () => void;
}

export const Keys = createContext<ShellKeys>({ gate: { modal: false, captured: false }, capture: () => {}, ask: () => () => {} });

export const useKeys = () => useContext(Keys);

// the letters the pending-changes bar and the shell take on every page
// (changes.tsx, shell.tsx): a page's own keys are other ones, or the
// bar's would do two things (keys.test.tsx checks every page's)
export const BAR_KEYS = { apply: 'a', list: 'L', revert: 'x', check: 'c', keep: 'y', undo: 'u', keepOffered: 'K', ok: 'o' } as const;
export const SHELL_KEYS = { quit: 'q', pages: 'g', buttons: 'B', search: '/', notices: '!' } as const;

// a Ctrl or Alt chord, which Ink hands every listener as its letter
// (Ctrl-A as a): a field's key (Ctrl-U clears it), not a page's, the
// bar's or the shell's (Ctrl-C quits, on its own)
export const chord = (key: Key) => key.ctrl || key.meta;

// a page's keys, while the page has them and active, but chords; field:
// the keys of a field being edited, which has them alone, chords too
export function usePageInput(handler: (input: string, key: Key) => void, active = true, field = false) {
	const { gate } = useKeys();
	useInput((input, key) => {
		if (active && !gate.modal && (field || (!gate.captured && !chord(key)))) handler(input, key);
	});
}

// Text being typed somewhere (a field, the sign-in, search): keys are
// themselves then, not what the keymap makes them (keymap.ts, stdin.ts)
let typingNow = 0;
export const typing = () => typingNow > 0;

// while on (as rendered): what has the keys takes text
export function useTyping(on: boolean) {
	const was = useRef(false);
	// counted as rendered, so the key right after the one that opened it is typed
	if (on !== was.current) {
		typingNow += on ? 1 : -1;
		was.current = on;
	}
	useEffect(() => () => {
		if (was.current) typingNow--;
		was.current = false;
	}, []);
}

// A page's go-to (gi: keymap.ts) as it comes from the terminal: to the
// shell, which goes there when it has the keys; nothing before it's up
let gotoHandler: ((path: string) => void) | undefined;
export const setGotoHandler = (fn: ((path: string) => void) | undefined) => {
	gotoHandler = fn;
};
export const goto = (path: string) => gotoHandler?.(path);

// while on (as rendered): the keys are this field's alone
export function useCapture(on: boolean) {
	const { gate, capture } = useKeys();
	useTyping(on);
	gate.captured = on;
	useEffect(() => {
		if (!on) return;
		capture(true);
		return () => {
			capture(false);
			gate.captured = false;
		};
	}, [on]);
}

// after every listener has seen this key: what lets go of the keys (a
// question answered, a field done), so the layer under it doesn't take
// the same key too
export const afterKey = (fn: () => void) => queueMicrotask(fn);

// typed text: not a key with a name, a control or meta chord
export const typed = (input: string, key: Key) =>
	!!input && !key.ctrl && !key.meta && !key.return && !key.escape && !key.tab && !key.backspace && !key.delete && !/[\x00-\x1f\x7f]/.test(input);

// the entry after the one at (a key in lower case) or before it (back:
// its capital, as t and T, d and D), round the list's ends
export const cycle = <T,>(list: readonly T[], at: number, back = false): T => list[(at + (back ? list.length - 1 : 1)) % list.length];

// A key and what it does, "r refresh": the key as it's pressed, then
// the action (worded: t), in the order the UI's language puts them.
// Always said: a confirmation's keys (keep the changes, undo now; the
// question's y and n), which are never hidden.
export const confirmKey = (key: string, action: string) => t('sewr.tui.keys.key_action', '{key} {action}', { key, action });
// A key's hint (an aside: docs/i18n.md, Kinds of text): '' while hints
// are hidden. Its action's id is sewr.tui.keys.hint.<action>; keys()
// joins hints without the empty ones.
export const keyHint = (key: string, action: string) => (asideShown('hint') ? confirmKey(key, action) : '');
// hints and other parts of a keys line, joined, the empty ones left out
export const keyLine = (...parts: (string | false | undefined | null)[]) => parts.filter(Boolean).join(SEP);
// a keys line written whole, the parts a hidden hint left empty taken out
export const tidyKeys = (line: string) => line.split(SEP).filter(p => p.trim()).join(SEP);
// a button's label as a key's action: its first word lower-cased in
// English ("enter restart now"), as it's worded in another language
export const asAction = inSentence;
const move = () => keyHint(`${G.up}/${G.down}`, t('sewr.tui.keys.hint.move', 'move'));
export { move as moveHint };

// the hint's text before and after its key, for a key drawn apart (bold)
export const hintParts = (key: string, action: string): [string, string] => {
	const [before, after = ''] = confirmKey('\0', action).split('\0');
	return [before, after];
};
