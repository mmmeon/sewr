// The terminal's settings: $XDG_CONFIG_HOME/sewr/tui.toml (else
// ~/.config/sewr/tui.toml), beside keys.toml, when there. TOML, the part
// of it this needs: a setting = "a value" a line, comments (#) and blank
// lines anywhere.
//
//   chart = "area"   # how charts over time are drawn: line, area or bars,
//                    # of the forms each chart allows (as a theme's --chart)
//
// A flag (--chart) goes over the file.

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { SWITCHES } from '@sewr/core';
import { tomlString } from './keymap.ts';

export interface Settings {
	chart?: typeof SWITCHES.chart[number];
}

export const CHART_FORMS: readonly string[] = SWITCHES.chart;

export const defaultSettingsFile = (env: NodeJS.ProcessEnv) => join(env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'sewr', 'tui.toml');

// a chart form: one of CHART_FORMS
export function chartSetting(v: string, where: string): Settings['chart'] {
	if (!CHART_FORMS.includes(v)) throw new Error(`${where}: chart is one of ${CHART_FORMS.join(', ')}, not "${v}"`);
	return v as Settings['chart'];
}

export function parseSettings(text: string): Settings {
	const out: Settings = {};
	text.split(/\r?\n/).forEach((raw, n) => {
		const line = raw.trim();
		if (!line || line.startsWith('#')) return;
		const m = /^([A-Za-z0-9_-]+)\s*=\s*(.*)$/.exec(line);
		if (!m) throw new Error(`line ${n + 1}: not a setting = "value"`);
		const s = tomlString(m[2]);
		if (!s || !/^\s*(#.*)?$/.test(s[1])) throw new Error(`line ${n + 1}: ${m[1]}'s value isn't a string in quotes`);
		if (m[1] === 'chart') out.chart = chartSetting(s[0], `line ${n + 1}`);
		else throw new Error(`line ${n + 1}: no setting "${m[1]}" (there's chart)`);
	});
	return out;
}

// the file's settings (none when it isn't there), then the flags'
export function loadSettings(o: { env: NodeJS.ProcessEnv; chart?: string }): Settings {
	const path = defaultSettingsFile(o.env);
	let text: string | undefined;
	try {
		text = readFileSync(path, 'utf8');
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error(`${path}: ${(e as Error).message}`);
	}
	let file: Settings;
	try {
		file = text === undefined ? {} : parseSettings(text);
	} catch (e) {
		throw new Error(`${path}: ${(e as Error).message}`);
	}
	return { ...file, ...(o.chart !== undefined ? { chart: chartSetting(o.chart, '--chart') } : {}) };
}
