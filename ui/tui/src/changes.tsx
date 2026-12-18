// The pending-changes bar: staged UCI changes (list, revert, apply) and an
// apply under way, with the countdown to the router's rollback, as the
// web's bar has them (core's wording: applyMessage). Applying asks the
// user to keep the changes (y) once they've checked that what they use
// still works; unkept, or if sewr quits or loses the connection first,
// the router puts the old settings back by itself.

import {
	type ApplyNote, APPLY_HELD, applyHeld, secondsLeftText, keepOfferedText, applyMessage, applyNotes, type BarPart, type Changes, type ChangesState, describeChange, DismissApplied,
	FINDINGS_SHOWN, type Finding, findingNote, findingsSummary, type NetworkSite, partsText, preflightFindings, protect, RISK, type Risk, stillWorksText, stoppedText, TERMINAL_CLIENT, type UciChanges, unappliedText,
} from '@sewr/core';
import { Box, useInput } from 'ink';
import { Text, useGlyphs } from './ink-text.tsx';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { noteLines, wrapText } from './cursor.tsx';
import { useConfirmState, useController, useSecondsLeft } from './hooks.ts';
import { asAction, BAR_KEYS as K, chord, type KeyGate, keyHint, confirmKey, keyLine, type Question } from './keys.ts';
import { borderOf, G, SEP } from './glyphs.ts';
import { t } from '@sewr/core';

// what the checks after applying found, in words (the bar's)
const HEALTH_WORDS = { stoppedText, stillWorksText };

// the bar's words: the countdown bold, asides dim
export function BarText({ parts, color }: { parts: BarPart[]; color?: string }) {
	return (
		<Text color={color} wrap="wrap">
			{parts.map((p, i) => (typeof p === 'string' ? p
				: 'seconds' in p ? <Text key={i} bold>{secondsLeftText(p.seconds)}</Text>
				: <Text key={i} dimColor>{p.aside}</Text>))}
		</Text>
	);
}

export interface BarProps {
	changes: Changes;
	state: ChangesState;
	gate: KeyGate;     // whether the shell's keys are the bar's too (nothing else has them)
	captured: boolean; // a field being edited has them (as drawn)
	editing: boolean;  // the page has unsaved edits: Apply waits
	risk?: Risk;       // staged changes may apply to other entries now (or that couldn't be checked)
	readOnly: boolean; // the edit lock isn't this client's
	unchecked: boolean; // what the changes were saved against can't be kept
	site?: NetworkSite; // where sewr reaches the router, for what network changes do (and the checks before applying)
	origin: URL;       // the router's address, as given
	width: number;     // columns it has
	maxRows: number;   // rows it and the page share
	pageRows: number;  // what the page keeps of them (all of them the open list may take, if pageYields)
	pageYields: boolean; // the page may give its rows to the open list (not the sign-in)
	check: () => Promise<boolean>; // before applying: false holds it (the risk shows)
	blocked?: string;  // an outside tool's rollback blocks applying: said instead of offering it
	ask: (q: Question) => void;
}

// The bar as the shell draws it, and the rows it takes (so the page gets
// the rest; takesPage: its open list takes rows the page keeps otherwise,
// so the page hides); its keys are taken here.
export function useChangesBar({ changes, state, gate, captured, editing, risk, readOnly, unchecked, site, origin, width, maxRows, pageRows, pageYields, check, ask, blocked }: BarProps): { rows: number; node: ReactNode; takesPage?: boolean; showList: () => void } {
	const [list, setList] = useState(false);
	const { ascii } = useGlyphs();
	const a = state.apply;
	const left = useSecondsLeft(a.phase === 'confirming' ? a.deadline : undefined);
	// a good result needs no key
	useController(() => new DismissApplied(changes), [changes]);
	const hidden = a.phase === 'idle' && state.count === 0 && !state.error;
	useEffect(() => {
		if (hidden || a.phase !== 'idle') setList(false);
	}, [hidden, a.phase]);
	// edits made or saved while Apply's check ran: not applied, and said so
	// until the next apply, or the bar goes
	const [held, setHeld] = useState(false);
	useEffect(() => setHeld(false), [hidden, a.phase]);
	const editingNow = useRef(editing);
	editingNow.current = editing;
	// another session's apply this one may keep
	const offer = a.phase === 'confirming' && a.keep === 'offered' && !readOnly ? a.token : undefined;
	const idle = a.phase === 'idle' && state.count > 0;
	const canApply = idle && !readOnly && !editing && !state.staging && !blocked;
	// not while a Save stages (also one an s just before started: the key
	// checks it as of now), which reverting would drop too
	const canRevert = idle && !readOnly && !state.staging;
	// y keeps the changes once the bar has asked for a moment (core's Confirm,
	// as a question's y: one held down, or typed ahead, doesn't)
	const keeping = a.phase === 'confirming' && a.own && !!a.asking;
	const [keep, { hint }] = useConfirmState<true>();
	useEffect(() => (keeping ? keep.show(true) : keep.cancel()), [keeping]);

	// what's staged when it's answered, as the question said (else asked again)
	const askRevert = () => {
		const n = changes.state.count;
		ask({
			text: t('sewr.tui.changes.unapplied_change_they_re_dropped', '{count, plural, one {Revert # unapplied change? They\'re dropped from the session; the router\'s settings stay as they are.} other {Revert # unapplied changes? They\'re dropped from the session; the router\'s settings stay as they are.}}', { count: n }),
			yes: t('sewr.tui.changes.revert_yes', 'Revert'), onYes: () => {
				const now = changes.state;
				if (now.staging || now.count !== n) askRevert();
				else void changes.revert();
			},
		});
	};

	// what was staged as Apply was asked (staged), once its check (or the
	// question) is done: not if that's no longer what would be applied
	const applyAsked = (staged: UciChanges) => {
		if (applyHeld(staged, changes.state, editingNow.current)) setHeld(true);
		else void changes.apply();
	};

	useInput((input, key) => {
		if (hidden || gate.modal || gate.captured || chord(key)) return;
		if (idle && input === K.list) setList(l => !l);
		else if (input === K.revert && canRevert && !changes.state.staging) askRevert();
		else if (input === K.apply && canApply) {
			const staged = changes.state.changes;
			setHeld(false);
			// the warning's way forward is the list; applying anyway is asked
			if (risk) ask({ text: t('sewr.core.common.apply_them_anyway', 'Apply them anyway? Some may change other entries than you meant.'), yes: t('sewr.core.common.apply_anyway', 'Apply anyway'), strong: true, onYes: () => applyAsked(staged) });
			else void check().then(go => {
				if (go) applyAsked(staged);
			});
		} else if (input === K.check && idle && risk === 'unchecked') void check();
		else if (input === K.keep && keeping) {
			if (!keep.accept()) return;
			// asked again, should keeping not go through
			keep.show(true);
			void changes.confirm();
		}
		else if (input === K.undo && a.phase === 'confirming' && a.own && !readOnly) void changes.rollback();
		else if (input === K.keepOffered && offer) ask({
			text: keepOfferedText(TERMINAL_CLIENT),
			yes: t('sewr.core.common.keep_changes', 'Keep these changes'), onYes: () => void changes.keep(offer),
		});
		else if (input === K.ok && (a.phase === 'applied' || a.phase === 'rolled-back' || a.phase === 'failed')) changes.dismiss();
	});

	// the count of what the bar doesn't show: findings, and apply notes that gave way
	const withNotes = (more: Finding[], gave: number): ApplyNote => findingsSummary(more, TERMINAL_CLIENT, gave);

	// the list opened from elsewhere (a notice's Changes): as L would, while there are changes
	const showList = () => {
		if (changes.state.count > 0) setList(true);
	};
	if (hidden) return { rows: 0, node: null, showList };
	const said = applyMessage(a, state.count, left, { client: TERMINAL_CLIENT, offered: !!offer, byUser: true, health: HEALTH_WORDS });
	const keys: string[] = [];
	const notes: ApplyNote[] = [];
	if (idle) {
		// (the findings among them apart: below)
		notes.push(...applyNotes(state.changes, changes.timeout, site, { protocol: origin.protocol, host: origin.hostname, pathname: '' }, TERMINAL_CLIENT).filter(n => !n.id));
		if (risk) notes.push({ text: RISK[risk], warn: true });
		if (held) notes.push({ text: APPLY_HELD(), warn: true });
		if (unchecked) notes.push({ text: t('sewr.core.views.changes.unchecked_apply', 'What the changes were saved against couldn\'t be kept, so applying can\'t check that nothing changed since.'), warn: true });
		if (blocked && !readOnly) notes.push({ text: blocked, warn: true });
		if (readOnly) keys.push(keyHint(K.list, t('sewr.tui.keys.hint.list', 'list')));
		else {
			keys.push(...(blocked ? [] : [risk ? confirmKey(K.apply, `${asAction(t('sewr.core.common.apply_anyway', 'Apply anyway'))}${G.ellipsis}`) : keyHint(K.apply, t('sewr.tui.keys.hint.apply', 'apply'))]), ...(canRevert ? [keyHint(K.revert, t('sewr.tui.keys.hint.revert', 'revert{ellipsis}', { ellipsis: G.ellipsis }))] : []), keyHint(K.list, list ? t('sewr.tui.changes.hint.hide_the_list', 'hide the list') : t('sewr.tui.keys.hint.list', 'list')));
			if (risk === 'unchecked') keys.push(keyHint(K.check, t('sewr.tui.keys.hint.check_again', 'check again')));
		}
	}
	if (a.phase === 'confirming' && a.own) keys.push(...(keeping ? [confirmKey(K.keep, hint ? t('sewr.tui.keys.keep_changes_again', 'keep the changes (press {key} again)', { key: K.keep }) : asAction(t('sewr.core.views.changes.keep_the_changes', 'Keep the changes')))] : []), ...(readOnly ? [] : [confirmKey(K.undo, asAction(t('sewr.core.views.changes.undo_now', 'Undo now')))]));
	if (offer) keys.push(confirmKey(K.keepOffered, t('sewr.tui.changes.keep_them', 'keep them{ellipsis}', { ellipsis: G.ellipsis })));
	if (said?.done) keys.push(keyHint(K.ok, t('sewr.tui.keys.hint.ok', 'OK')));
	const findings = idle ? preflightFindings(state.changes, site?.preflight) : [];
	const changed = Object.entries(state.changes).flatMap(([config, l]) => l.map(c => describeChange(config, c)));

	// the rows each part takes (wrapped as Ink wraps it); the findings and
	// what the checks after applying found get what's left past the page's
	// rows, the open list the page's too
	const keysText = captured ? protect('state', t('sewr.tui.changes.leave_the_field_first', 'leave the field first: {keys}', { keys: keyLine(...keys) })) : keyLine(...keys);
	const idleText = `${unappliedText(state.count)}${editing ? `${SEP}${protect('state', t('sewr.core.common.save_or_reset', 'save or reset this page\'s edits to apply'))}` : ''}${readOnly ? `${SEP}${protect('state', t('sewr.tui.changes.edited_elsewhere', 'settings are edited elsewhere'))}` : ''}`;
	const wrapped = (text: string) => (text ? wrapText(text, width).length : 0);
	// apply-notes' own take a row each, cut at the width
	const fixedOf = (parts: BarPart[], noteRows = notes.length) => 1 + wrapped(state.error ?? '') + wrapped(idle ? idleText : partsText(parts)) + noteRows + (keys.length ? wrapped(keysText) : 0);
	const barRoom = maxRows - (list && idle && pageYields ? 0 : pageRows);
	// What the checks after applying found (core's health.ts): a line of
	// its own, wrapped where the rows allow, else cut to one row, else left
	// out; short of rows, the message's aside goes first if the line is a
	// warning (what stopped working), else the line does.
	const healthText = said?.health?.text ?? '';
	let parts = said?.parts ?? [];
	// (what a restart would keep, an unsaid aside, goes first where the
	// message, with a warning line, takes more than the bar's rows; then,
	// still short for the warning, the other asides)
	const warnRows = healthText && said?.health?.warn ? wrapped(healthText) : 0;
	if (fixedOf(parts) + warnRows > barRoom) parts = parts.filter(p => typeof p !== 'object' || !('unsaid' in p));
	if (warnRows && fixedOf(parts) + warnRows > barRoom) parts = parts.filter(p => typeof p !== 'object' || !('aside' in p));
	// Short of rows for even the findings' one-line count, the apply notes
	// give way, the last first (the list has them then, and the count
	// counts them): findings never go unsaid. With room, all of them stay.
	let keptNotes = notes.length;
	if (findings.length) while (keptNotes > 0 && barRoom - fixedOf(parts, keptNotes) < 1) keptNotes--;
	const shownNotes = notes.slice(0, keptNotes), gaveWay = notes.slice(keptNotes);
	const fixed = fixedOf(parts, keptNotes);
	const spare = Math.max(0, barRoom - fixed);
	const healthRows = !healthText ? 0 : wrapped(healthText) <= spare ? wrapped(healthText) : Math.min(1, spare);
	// The bar's findings (none while the list is open: it has them): as
	// many of the first few as fit, each wrapped, then a row saying how
	// many more and where they're listed; nothing if not even that fits.
	let shownFindings = 0;
	const findingRows = (k: number) => findings.slice(0, k).reduce((r, f) => r + wrapped(f.text), 0) + (k < findings.length || gaveWay.length ? 1 : 0);
	if (!list && findings.length) {
		shownFindings = Math.min(FINDINGS_SHOWN, findings.length);
		while (shownFindings >= 0 && findingRows(shownFindings) > spare) shownFindings--;
	}
	// (shownFindings -1: no row even with every note given way; the notes
	// that gave way are then only in the L list, and counted nowhere)
	const summary = !list && shownFindings >= 0 && (shownFindings < findings.length || gaveWay.length > 0)
		? withNotes(findings.slice(Math.max(0, shownFindings)), gaveWay.length) : undefined;
	const barFindings = findings.slice(0, Math.max(0, shownFindings));
	const findingsUsed = !list && shownFindings >= 0 && findings.length ? findingRows(shownFindings) : 0;
	// The list (it may take the page's rows): the changes, a row each, then
	// every finding, wrapped and indented, as far as the rows go, a row
	// kept for how many more there are if not all fit.
	const indent = (text: string) => wrapText(text, Math.max(1, width - 2)).map((tv, k) => `  ${k ? tv.replace(/^ /, '') : tv}`);
	const items: { lines: string[]; warn?: boolean; finding?: boolean }[] = [
		...changed.map(c => ({ lines: [`  ${c}`] })),
		...findings.map(f => ({ lines: indent(f.text), warn: f.severity === 'problem', finding: true })),
		...gaveWay.map(n => ({ lines: indent(n.text), warn: n.warn, finding: true })),
	];
	const room = list && idle ? spare : 0;
	const all = items.reduce((r, x) => r + x.lines.length, 0);
	let used = 0, shown = 0;
	if (all <= room) [used, shown] = [all, items.length];
	else while (shown < items.length && used + items[shown].lines.length <= room - 1) used += items[shown++].lines.length;
	const more = room ? items.length - shown : 0;
	const rows = fixed + healthRows + findingsUsed + used + (more > 0 ? 1 : 0);
	const noteNode = (n: ApplyNote, key: string) => <Box key={key} flexDirection="column">{noteLines({ text: n.text, color: n.warn ? 'yellow' : undefined, dim: !n.warn }, width).map((l, k) => <Box key={k}>{l}</Box>)}</Box>;

	return {
		rows,
		takesPage: list && idle && pageYields && rows > maxRows - pageRows,
		showList,
		node: (
			<Box flexDirection="column" height={rows} overflowY="hidden" borderStyle={borderOf('single', ascii)} borderLeft={false} borderRight={false} borderBottom={false}
				borderColor={a.phase === 'confirming' && a.own ? 'yellow' : a.phase === 'failed' ? 'red' : 'gray'}>
				{state.error && <Text color="red">{state.error}</Text>}
				{idle ? <Text>
					<Text bold>{unappliedText(state.count)}</Text>
					{editing && <Text dimColor>{`${SEP}${protect('state', t('sewr.core.common.save_or_reset', 'save or reset this page\'s edits to apply'))}`}</Text>}
					{readOnly && <Text dimColor>{`${SEP}${protect('state', t('sewr.tui.changes.edited_elsewhere', 'settings are edited elsewhere'))}`}</Text>}
				</Text> : said && <BarText parts={parts} color={said.error ? 'red' : undefined} />}
				{healthRows > 0 && <Text color={said?.health?.warn ? 'yellow' : undefined} dimColor={!said?.health?.warn}
					wrap={healthRows < wrapped(healthText) ? 'truncate-end' : 'wrap'}>{healthText}</Text>}
				{shownNotes.map(n => <Text key={n.text} color={n.warn ? 'yellow' : undefined} dimColor={!n.warn} wrap="truncate-end">{n.text}</Text>)}
				{barFindings.map(f => noteNode(findingNote(f), f.id))}
				{summary && <Text key={summary.id} color={summary.warn ? 'yellow' : undefined} dimColor={!summary.warn} wrap="truncate-end">{summary.text}</Text>}
				{items.slice(0, shown).map((x, i) => (x.finding
					? <Box key={i} flexDirection="column">{x.lines.map((l, k) => <Text key={k} color={x.warn ? 'yellow' : undefined} dimColor={!x.warn} wrap="truncate">{l}</Text>)}</Box>
					: <Text key={i} wrap="truncate">{x.lines[0]}</Text>))}
				{more > 0 && <Text dimColor>{`  ${t('sewr.tui.changes.more', '{ellipsis} {more} more', { ellipsis: G.ellipsis, more })}`}</Text>}
				{keys.length > 0 && <Text dimColor>{keysText}</Text>}
			</Box>
		),
	};
}
