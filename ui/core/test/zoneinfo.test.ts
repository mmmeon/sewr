import assert from 'node:assert/strict';
import { test } from 'node:test';
import { zoneinfo } from '../src/zoneinfo.ts';

// the tzdata the table was last checked against; node with other data
// disagrees wherever a release moved a zone inside the window, older or newer
const CHECKED = '2026c';
const FROM = Date.UTC(2026, 9, 21);
const DAYS = 400;

// seconds east of UTC a POSIX TZ string (std offset [dst [offset],start,end],
// rules as Mm.w.d[/time]) gives at t (ms)
function posixOffset(tz: string, t: number): number {
	const m = tz.match(/^(?:<[^>]+>|[A-Za-z]+)([+-]?[\d:]+)(?:(?:<[^>]+>|[A-Za-z]+)([+-]?[\d:]+)?,([^,]+),([^,]+))?$/);
	if (!m) throw new Error(`not a TZ string this reads: ${tz}`);
	const secs = (s: string) => {
		const [h, mi = 0, se = 0] = s.replace(/^[+-]/, '').split(':').map(Number);
		return (s.startsWith('-') ? -1 : 1) * (h * 3600 + mi * 60 + se);
	};
	const std = -secs(m[1]);
	if (!m[3]) return std;
	const dst = m[2] ? -secs(m[2]) : std + 3600;
	const year = new Date(t + std * 1000).getUTCFullYear();
	// a rule's moment, its time local in the offset before it
	const at = (rule: string, before: number) => {
		const [date, time = '2'] = rule.split('/');
		const r = date.match(/^M(\d+)\.(\d)\.(\d)$/);
		if (!r) throw new Error(`not a rule this reads: ${rule}`);
		const [mo, w, d] = r.slice(1).map(Number);
		const first = new Date(Date.UTC(year, mo - 1, 1)).getUTCDay();
		const last = new Date(Date.UTC(year, mo, 0)).getUTCDate();
		let day = 1 + ((d - first + 7) % 7) + (w - 1) * 7;
		while (day > last) day -= 7;
		return Date.UTC(year, mo - 1, day) + (secs(time) - before) * 1000;
	};
	const start = at(m[3], std), end = at(m[4], dst);
	return (start < end ? t >= start && t < end : t >= start || t < end) ? dst : std;
}

// seconds east of UTC, as Intl (node's tzdata) has it
function intlOffset(f: Intl.DateTimeFormat, t: number): number {
	const name = f.formatToParts(t).find(p => p.type === 'timeZoneName')!.value; // GMT, GMT+05:30
	const m = name.match(/^GMT(?:([+-])(\d\d):(\d\d))?$/);
	if (!m) throw new Error(`an offset this doesn't read: ${name}`);
	return m[1] ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 3600 + Number(m[3]) * 60) : 0;
}

test('posixOffset: rules and offsets as POSIX reads them', () => {
	assert.equal(posixOffset('EST5EDT,M3.2.0,M11.1.0', Date.UTC(2027, 6, 1)), -4 * 3600);
	assert.equal(posixOffset('<+1030>-10:30<+11>-11,M10.1.0,M4.1.0', Date.UTC(2027, 0, 1)), 11 * 3600);
});

// zones whose TZ string disagrees with Intl on some day, with the first such
function differences(): string[] {
	const wrong: string[] = [];
	for (const [zone, tz] of Object.entries(zoneinfo)) {
		const f = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' });
		for (let day = 0; day < DAYS; day++) {
			const t = FROM + day * 86400_000 + 12 * 3600_000;
			const want = intlOffset(f, t);
			if (posixOffset(tz, t) !== want) {
				wrong.push(`${zone} ${tz}: ${want / 3600} h on ${new Date(t).toISOString().slice(0, 10)}`);
				break;
			}
		}
	}
	return wrong;
}

// only against the checked tzdata: another release isn't a change in the repo;
// the skip says where that one differs, for updating the table
const tz = process.versions.tz ?? 'unknown';
const skip = tz !== CHECKED && (() => {
	const wrong = tz === 'unknown' ? [] : differences();
	return `node's tzdata is ${tz}, not ${CHECKED}${wrong.length ? `; it differs at ${wrong.join(', ')}` : ''}`;
})();
test('TZ strings: every zone\'s offset as tzdata has it, a day at a time for 400 days', { skip }, () => {
	assert.deepEqual(differences(), []);
});
