// A form-only page (formView) on its own: a field that makes up its
// value, and a text's suggestions.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FormDef } from '@sewr/core';
import { useState } from 'react';
import { uciRouter } from '../../core/test/router.ts';
import { formView } from '../src/form.tsx';
import { useSettingsForm } from '../src/hooks.ts';
import { usePageInput } from '../src/keys.ts';
import { KEY, terminal } from './terminal.ts';
import { viewProps } from './view.ts';

const def: FormDef = {
	config: 'system',
	sections: [{
		title: 'Names',
		section: '@system[0]',
		fields: [
			{ option: 'hostname', label: 'Host name', type: 'text', suggestions: [['alpha', 'the first'], ['beta', 'beta']] },
			{ option: 'notes', label: 'Notes', type: 'text', generate: { label: 'Generate', value: () => 'made-up' } },
		],
	}],
};

test('formView: G makes up a value; suggestions show while typing, Ctrl-N chooses, Enter takes', async () => {
	const r = uciRouter();
	const ubus = r.ubus;
	const View = formView(def);
	const t = terminal(<View {...viewProps(ubus)} />);
	try {
		await t.until(/Host name\s+OpenWrt/);
		await t.press(KEY.down);
		await t.until('(N generate)');
		await t.press('N');
		await t.until(/Notes\s+made-up/);
		await t.press(KEY.up, KEY.enter, '\x15');
		await t.type('al');
		let f = await t.until('alpha · the first');
		assert.doesNotMatch(f, /beta/);
		await t.press(KEY.backspace, KEY.backspace);
		f = await t.until('beta');
		await t.press('\x0e', '\x0e', KEY.enter); // Ctrl-N twice: beta
		await t.until(/Host name\s+beta/);
		assert.match(t.frame(), /s save/);
	} finally {
		t.unmount();
	}
});

test('keys typed faster than the form is drawn move on from where the one before left the cursor', async () => {
	const flags: FormDef = {
		config: 'system',
		sections: [{
			title: 'Flags', section: '@system[0]',
			fields: ['a', 'b', 'c', 'd', 'e'].map(o => ({ option: o, label: `Flag ${o}`, type: 'flag' as const, default: '0' })),
		}],
	};
	const View = formView(flags);
	const t = terminal(<View {...viewProps(uciRouter().ubus)} />);
	try {
		await t.until(/Flag e/);
		// one chunk: no drawing between the keys
		await t.press(KEY.down + KEY.down + KEY.down + KEY.enter);
		await t.until(/Flag d\s+\[x\]/);
		assert.match(t.frame(), /Flag a\s+\[ \]/);
	} finally {
		t.unmount();
	}
});

test('a key right after the one that opens a field is the field\'s, not the page\'s', async () => {
	let pageKeys = 0;
	const View = formView(def, () => {
		usePageInput(input => {
			if (input === 't') pageKeys++;
		});
		return {};
	});
	const t = terminal(<View {...viewProps(uciRouter().ubus)} />);
	try {
		await t.until(/Host name\s+OpenWrt/);
		// Enter opens the text, and t, before it's drawn, goes into it
		await t.burst(KEY.enter, 't');
		await t.press(KEY.enter);
		await t.until(/Host name\s+OpenWrtt/);
		assert.equal(pageKeys, 0);
	} finally {
		t.unmount();
	}
});

test('keys typed right after n (a new row) go on from its first field', async () => {
	const hosts: FormDef = {
		config: 'dhcp',
		sections: [{
			title: 'Names', type: 'domain', add: { label: 'Add a name' }, remove: true,
			rowTitle: v => (typeof v.name === 'string' && v.name) || 'New name',
			fields: [{ option: 'name', label: 'Name', type: 'text' }, { option: 'ip', label: 'Address', type: 'text' }],
		}],
	};
	const r = uciRouter(Date.now, { dhcp: [{ '.anonymous': true, '.type': 'domain', '.name': 'cfg01', name: 'nas', ip: '192.168.1.2' }] });
	const View = formView(hosts);
	const t = terminal(<View {...viewProps(r.ubus)} />);
	try {
		await t.until(/▸ nas/);
		// n adds a row, the cursor on its name; Enter, before it's drawn, opens that
		await t.burst('n', KEY.enter);
		await t.type('box');
		await t.press(KEY.enter);
		await t.until(/▾ box · new/);
		assert.match(t.frame(), /▸ nas/);
	} finally {
		t.unmount();
	}
});

test('choices turned on and off faster than they\'re drawn: each from the one before', async () => {
	const lists: FormDef = {
		config: 'system',
		sections: [{
			title: 'Lists', section: '@system[0]',
			fields: [{ option: 'modes', label: 'Modes', type: 'list', choices: [['a', 'A'], ['b', 'B']] }],
		}],
	};
	const View = formView(lists);
	const t = terminal(<View {...viewProps(uciRouter().ubus)} />);
	try {
		await t.until(/Modes\s+none/);
		await t.press(KEY.enter);
		await t.until('space on/off');
		// a on, and off again, then b, before any is drawn
		await t.burst(KEY.space, KEY.space, KEY.down, KEY.space);
		await t.press(KEY.enter);
		await t.until(/Modes\s+B$/m);
	} finally {
		t.unmount();
	}
});

test('a field that goes while it\'s typed into takes no more keys, nor does the field the cursor lands on', async () => {
	let hide = () => {};
	const View = formView(def, () => {
		const [extra, setExtra] = useState<string>('');
		const [shown, setShown] = useState(true);
		hide = () => setShown(false);
		return { tail: shown ? [{ key: 'extra', field: { field: { option: 'extra', label: 'Extra', type: 'text' }, value: extra, set: v => setExtra(String(v)) } }] : [] };
	});
	const t = terminal(<View {...viewProps(uciRouter().ubus)} />);
	try {
		await t.until(/Extra/);
		await t.press(KEY.down, KEY.down, KEY.enter, 'a');
		await t.until(/Extra\s+a/);
		hide();
		await t.until(f => !f.includes('Extra'));
		await t.press('x');
		await t.until(/↑\/↓ move/);
		assert.match(t.frame(), /Host name\s+OpenWrt\s*$/m);
	} finally {
		t.unmount();
	}
});

test('a note with a word longer than the width takes the rows it\'s drawn on: the form still fits', async () => {
	const many: FormDef = {
		config: 'system',
		sections: [{
			title: 'Flags', section: '@system[0]',
			fields: Array.from({ length: 30 }, (_, i) => ({ option: `f${i}`, label: `Flag ${i}`, type: 'flag' as const, default: '0' })),
		}],
	};
	const long = `see ${'x'.repeat(130)} and ${'y'.repeat(70)}`;
	const View = formView(many, () => ({ before: [{ text: long }], tail: [{ key: 'n', note: { text: long } }] }));
	const t = terminal(<View {...viewProps(uciRouter().ubus, { width: 60, height: 20 })} />, { columns: 60, rows: 40 });
	const rows = (f: string) => f.replace(/\n+$/, '').split('\n').length;
	try {
		await t.until(/Flag 0/);
		assert.ok(rows(t.frame()) <= 20, `${rows(t.frame())} rows:\n${t.frame()}`);
		// at the end: the note after the form in view, its long word whole
		for (let i = 0; i < 30; i++) await t.press(KEY.down);
		const f = await t.until(/y{10}/);
		assert.ok(rows(f) <= 20, `${rows(f)} rows:\n${f}`);
		assert.equal((f.match(/x/g) ?? []).length, 260);
	} finally {
		t.unmount();
	}
});

test('another form\'s rows the session may not change: no "n new · d remove" there, and n does nothing', async () => {
	const names: FormDef = {
		config: 'dhcp',
		sections: [{
			title: 'Names', type: 'domain', add: { label: 'Add a name' }, remove: true,
			rowTitle: v => (typeof v.name === 'string' && v.name) || 'New name',
			fields: [{ option: 'name', label: 'Name', type: 'text' }],
		}],
	};
	const r = uciRouter(Date.now, { system: [{ '.anonymous': true, '.type': 'system', '.name': 'cfg01', hostname: 'OpenWrt' }], dhcp: [{ '.anonymous': true, '.type': 'domain', '.name': 'cfg01', name: 'nas' }] });
	const View = formView(def, props => {
		const other = useSettingsForm(names, { ...props, writable: false });
		return { tail: [{ key: 'names', form: other, writable: false }] };
	});
	const t = terminal(<View {...viewProps(r.ubus)} />);
	try {
		await t.until(/▸ nas/);
		await t.press(KEY.down, KEY.down);
		const f = await t.until(/› ▸ nas/);
		assert.doesNotMatch(f, /n new/);
		await t.press('n');
		await new Promise(res => setTimeout(res, 50));
		assert.doesNotMatch(t.frame(), /New name/);
	} finally {
		t.unmount();
	}
});

test('the "+ Add" line adds a row with Enter or Space only: Escape, Backspace and ←→ do nothing there (Home goes to the top)', async () => {
	const hosts: FormDef = {
		config: 'dhcp',
		sections: [{
			title: 'Names', type: 'domain', add: { label: 'Add a name' }, remove: true,
			rowTitle: v => (typeof v.name === 'string' && v.name) || 'New name',
			fields: [{ option: 'name', label: 'Name', type: 'text' }],
		}],
	};
	const r = uciRouter(Date.now, { dhcp: [{ '.anonymous': true, '.type': 'domain', '.name': 'cfg01', name: 'nas' }] });
	const View = formView(hosts);
	const t = terminal(<View {...viewProps(r.ubus)} />);
	try {
		await t.until(/▸ nas/);
		await t.press(KEY.down);
		await t.until(/› \+ Add a name/);
		await t.press(KEY.escape, KEY.backspace, KEY.left, KEY.right, '\x1b[3~');
		await new Promise(res => setTimeout(res, 50));
		assert.doesNotMatch(t.frame(), /New name|unsaved edits/);
		await t.press(KEY.space);
		await t.until(/▾ New name · new/);
	} finally {
		t.unmount();
	}
});

// what one read of the terminal brings (a slow link, keys typed ahead, a
// paste without bracketed paste): every key and text in it, in order
test('keys and text in one read: Enter, Ctrl-U, the text and its Enter; a paste of lines; text and Tab', async () => {
	const View = formView(def);
	const t = terminal(<View {...viewProps(uciRouter().ubus)} />);
	try {
		await t.until(/Host name\s+OpenWrt/);
		await t.press(`${KEY.enter}\x15my router${KEY.enter}${KEY.down}`);
		await t.until(/Host name\s+my router/);
		await t.until(/› Notes/);
		// several lines pasted as keys: one line, not taken; an arrow and
		// Enter after it in the same read
		await t.press(`${KEY.enter}\x15a\nb\r${KEY.left}x${KEY.enter}`);
		await t.until(/Notes\s+a xb/);
		// text and Tab in one read: Tab moves on, as typed
		await t.press(`${KEY.up}${KEY.enter}\x15ab${KEY.tab}`);
		await t.until(/Host name\s+ab/);
		await t.until(/› Notes/);
	} finally {
		t.unmount();
	}
});
