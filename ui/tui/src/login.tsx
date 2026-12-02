import { type Session, protect, SignIn, t, Ubus } from '@sewr/core';
import { Box, useInput, usePaste, useWindowSize } from 'ink';
import { keyHint, tidyKeys, useTyping } from './keys.ts';
import { Text } from './ink-text.tsx';
import { useEffect, useRef, useState } from 'react';
import { wrapText } from './cursor.tsx';
import { useController, useStore } from './hooks.ts';
import { pastedLine, typeKey, Typing } from './text.tsx';
import { G, SEP } from './glyphs.ts';

interface Props {
	ubus: Ubus;
	origin: string;
	user: string;
	password?: string; // signed in with at once; refused, it's asked for
	notice?: string;
	paused?: boolean; // a question over it has the keys
	signIn?: SignIn;  // the shell's (it counts the error's rows), else its own
	width?: number;   // the columns it has (else the terminal's)
	height?: number;  // the rows it may take (the shell: the page's place)
	onLogin: (s: Session) => void;
	onQuit: () => void;
}

const empty = { text: '', pos: 0 };

// What the sign-in shows in height rows, and the rows it takes: the
// origin, the notice, a blank line, the user and the password, a blank
// line, the error, the keys. Short of rows, the least needed goes first:
// the blank lines, the user (the shell's header has it), the origin, then
// the notice's last rows and the error's (a … where cut); the password
// and the keys stay. width: the columns it has (its lines: past the padding).
// a label padded to line up with the other, and two spaces after the longer
const pad = (label: string, other: string) => label.padEnd(Math.max(10, label.length + 2, other.length + 2));

export function loginLayout({ notice, error, width, height = Infinity }: { notice?: string; error?: string; width: number; height?: number }) {
	const wrapped = (text?: string) => (text ? wrapText(text, Math.max(1, width - 2)) : []);
	const noticeRows = wrapped(notice), errorRows = wrapped(error);
	let gaps = 2, user = 1, origin = 1, n = noticeRows.length, e = errorRows.length;
	const rows = () => origin + n + gaps + user + 1 + e + 1;
	while (rows() > height) {
		if (gaps) gaps--;
		else if (user) user = 0;
		else if (origin) origin = 0;
		else if (n > 1) n--;
		else if (e > 1) e--;
		else if (n) n = 0;
		else if (e) e = 0;
		else break;
	}
	return { rows: rows(), origin: origin > 0, user: user > 0, gaps, notice: cut(noticeRows, n), error: cut(errorRows, e) };
}

// a text's first rows as wrapped: the last of them the rest of it (drawn truncated, a … at its end)
const cut = (rows: string[], n: number) => (n < rows.length && n ? [...rows.slice(0, n - 1), rows.slice(n - 1).join('')] : rows.slice(0, n))
	.map((r, k) => (k ? r.replace(/^ /, '') : r));

// The password typed as a field's text is (text.tsx: a paste, or one sent
// at once with its newline, is one line), as of the last key.
export function Login({ ubus, origin, user, password: preset, notice, paused = false, signIn: given, width, height, onLogin, onQuit }: Props) {
	const [password, setPasswordState] = useState(() => (preset === undefined ? empty : { text: preset, pos: preset.length }));
	const now = useRef(password);
	const setPassword = (p: typeof empty) => {
		now.current = p;
		setPasswordState(p);
	};
	const signIn = useController(() => given ?? new SignIn(ubus), [ubus, given]);
	const { busy, error } = useStore(signIn);
	const terminal = useWindowSize().columns;
	const columns = width ?? terminal;
	const lines = loginLayout({ notice, error, width: columns, height });
	// the password's room: past the padding and its label
	const room = columns - 12;

	// one under way (Enter twice before it's drawn): the next is ignored, the password kept
	const sending = useRef(false);
	const submit = async () => {
		if (sending.current) return;
		sending.current = true;
		try {
			const session = await signIn.submit(user, now.current.text);
			if (session) onLogin(session);
			else setPassword(empty);
		} finally {
			sending.current = false;
		}
	};

	useEffect(() => {
		if (preset !== undefined) void submit();
	}, []);

	// the user name and password are typed: keys are themselves (keymap.ts)
	useTyping(!paused);
	useInput((input, key) => {
		if (busy || paused) return;
		if (key.escape) onQuit();
		else if (key.return) void submit();
		else {
			const next = typeKey(now.current, input, key);
			if (typeof next === 'object') setPassword(next);
		}
	});
	usePaste(text => {
		if (busy || paused) return;
		const { text: tv, pos } = now.current, line = pastedLine(text);
		setPassword({ text: tv.slice(0, pos) + line + tv.slice(pos), pos: pos + line.length });
	});

	return (
		<Box flexDirection="column" paddingX={1}>
			{lines.origin && <Text bold wrap="truncate-end">{origin}</Text>}
			{lines.notice.map((r, k) => <Text key={`n${k}`} color="yellow" wrap="truncate-end">{r}</Text>)}
			{lines.gaps > 0 && <Text> </Text>}
			{lines.user && <Text wrap="truncate"><Text dimColor>{pad(t('sewr.tui.login.user', 'User'), t('sewr.core.common.password', 'Password'))}</Text>{user}</Text>}
			<Text wrap="truncate"><Text dimColor>{pad(t('sewr.core.common.password', 'Password'), t('sewr.tui.login.user', 'User'))}</Text>{busy ? G.bullet.repeat(password.text.length) : <Typing text={password.text} pos={password.pos} masked width={room} />}</Text>
			{lines.gaps > 1 && <Text> </Text>}
			{lines.error.map((r, k) => <Text key={`e${k}`} color="red" wrap="truncate-end">{r}</Text>)}
			<Text dimColor wrap="truncate">{tidyKeys(`${busy ? protect('state', t('sewr.tui.login.signing_in', 'Signing in{ellipsis}', { ellipsis: G.ellipsis })) : [keyHint('enter', t('sewr.tui.keys.hint.sign_in', 'sign in')), keyHint('esc', t('sewr.tui.keys.hint.quit', 'quit'))].join(SEP)}`)}</Text>
		</Box>
	);
}
