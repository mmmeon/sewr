// A fixture for the page in ui/core/test/fixtures/widgets.json, as a
// package's plugin would be: a job with output read from an offset (as
// sewr-packages' job), a file read and written through a method with a
// version (as sewr-cron's crontab), a file made on a click. A test's only:
// sewr/tests/widgets.sh puts it in /usr/share/rpcd/ucode for its run.

'use strict';

import { access, lstat, open, readfile, stat, writefile } from 'fs';

const DIR = '/tmp/widgets-sewr', NOTES = '/tmp/widgets-notes';
const OUTPUT = `${DIR}/output`, PID = `${DIR}/pid`, CODE = `${DIR}/code`, ID = `${DIR}/id`, CHUNK = 16384;

const version = () => {
	const s = stat(NOTES);
	return s ? `${s.mtime}:${s.size}:${s.inode}` : '';
};
const running = () => {
	const pid = trim(readfile(PID) ?? '');
	return !!(pid != '' && access(`/proc/${pid}`) && !access(CODE));
};

function get_job(req) {
	const offset = req.args.offset ?? 0;
	const id = trim(readfile(ID) ?? '');
	if (id == '')
		return { job: null };
	const run = running(), code = readfile(CODE);
	const size = lstat(OUTPUT)?.size ?? 0;
	const from = req.args.id != '' && req.args.id != id || offset > size ? 0 : offset;
	let output = '';
	if (from < size) {
		const f = open(OUTPUT, 'r');
		f.seek(from);
		output = f.read(CHUNK) ?? '';
		f.close();
	}
	return {
		job: { id, running: run, title: 'The fixture\'s job', ...(code ? { code: +code } : {}) },
		output, offset: from, next: from + length(output), size, generation: 0,
	};
}

function run() {
	if (running())
		return { busy: true };
	system(`mkdir -p ${DIR}; rm -f ${CODE} ${OUTPUT}; date +%s > ${ID}`);
	system(`(sh -c 'echo $$ > ${PID}; for i in 1 2 3 4 5 6; do echo line $i; printf "\\033[31mred\\033[0m $i\\n"; sleep 1; done; echo done' >> ${OUTPUT} 2>&1; echo $? > ${CODE}) >/dev/null 2>&1 &`);
	return { started: true };
}

function stop() {
	const pid = trim(readfile(PID) ?? '');
	if (running())
		system(`kill ${+pid}`);
	return {};
}

function read_notes() {
	// (a test's switch: a read that fails)
	if (access(`${NOTES}.fails`))
		return { error: 'The fixture can\'t read it now' };
	const text = readfile(NOTES) ?? '';
	// a blob string ends at a NUL, so a client would see a part of the file
	// and a Save would cut it: the plugin's to refuse
	if (index(text, '\u0000') >= 0)
		return { error: 'Not a text file' };
	return { text, version: version() };
}

function write_notes(req) {
	if (type(req.args.text) != 'string' || length(req.args.text) > 32768)
		return { error: 'Not a text this takes' };
	if (index(req.args.text, 'refuse') >= 0)
		return { error: 'The fixture refuses that' };
	if ((req.args.version ?? '') != version())
		return { conflict: true };
	writefile(NOTES, req.args.text);
	return { version: version(), notes: ['Written by the fixture.'] };
}

const methods = {
	status: { call: () => ({ signal: -67, join: 'WIFI:T:WPA;S:sewr;P:fixture;;' }) },
	get_job: { args: { id: '', offset: 0, generation: 0 }, call: get_job },
	run: { call: run },
	stop: { call: stop },
	read_notes: { call: read_notes },
	write_notes: { args: { text: '', version: '' }, call: write_notes },
	get_report: { call: () => ({ text: 'exported\ntext\n', name: '../evil.html', notes: ['Made for you.'] }) },
	generate: { call: () => ({ values: { key: 'k-fixture' } }) },
	get_public: { args: { key: '' }, call: req => ({ public: `public-of-${req.args.key}` }) },
	// what a binary file's base64 comes to on the router
	put_binary: { args: { data: '' }, call: req => {
		const bytes = b64dec(req.args.data);
		writefile(`${NOTES}.bin`, bytes);
		return { length: length(bytes), stored: lstat(`${NOTES}.bin`).size };
	} },
	make_backup: { args: { address: '' }, call: req => ({ data: 'AAEC/wA=', name: `backup-${req.args.address}.bin` }) },
};

return { 'widgets-sewr': methods };
