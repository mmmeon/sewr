// Runs several calls, one after the other, on one copy of a sewr rpcd
// plugin outside rpcd, so state the plugin keeps between calls (an
// upload, a backup) carries over as in rpcd; prints each reply as a line
// of JSON: {"method", "status", "data"}. On the router (or dev container):
//   ucode sequence.uc PLUGIN SID '[["method", {args}], …]'
// An argument that is the string "$id" becomes the id of the last reply
// that had one, "$id:N" the id of the Nth (from 1); ["sleep", ms] waits, with the plugin's timers running;
// ["file", path, text] writes text to path, ["sh", command] runs a shell
// command (a change between two calls).
// Deferred replies wait (15 s at most each). As in rpcd,
// defer() after a reply throws "Reply has already been sent".
import * as uloop from 'uloop';
import { writefile } from 'fs';

uloop.init();
const objects = loadfile(ARGV[0])();
const object = objects[keys(objects)[0]];
const sid = ARGV[1];
const calls = json(ARGV[2]);
let last_id = null;
const ids = [];

function step(i) {
	if (i >= length(calls)) {
		uloop.end();
		return;
	}
	const method = calls[i][0];
	// ["sleep", ms]: wait (the plugin's own timers run meanwhile)
	if (method == 'sleep') {
		uloop.timer(calls[i][1], () => step(i + 1));
		return;
	}
	if (method == 'file' || method == 'sh') {
		if (method == 'file')
			writefile(calls[i][1], calls[i][2]);
		else
			system(calls[i][1]);
		uloop.timer(0, () => step(i + 1));
		return;
	}
	const args = { ...(calls[i][1] ?? {}), ubus_rpc_session: sid };
	for (let k, v in args)
		if (v == '$id')
			args[k] = last_id;
		else if (type(v) == 'string' && match(v, /^\$id:[0-9]+$/))
			args[k] = ids[+substr(v, 4) - 1];
	let replied = false;
	let timer = null;
	const req = {
		args,
		reply: (data, status) => {
			if (replied)
				die('Reply sent twice');
			replied = true;
			if (timer)
				timer.cancel();
			if (type(data?.id) == 'string') {
				last_id = data.id;
				push(ids, data.id);
			}
			print(sprintf('%J\n', { method, status: status ?? 0, data }));
			uloop.timer(0, () => step(i + 1));
		},
		defer: () => {
			if (replied)
				die('Reply has already been sent');
			return 'deferred';
		},
	};
	const res = object[method].call(req);
	if (!replied && type(res) == 'object')
		req.reply(res);
	else if (!replied)
		timer = uloop.timer(15000, () => {
			print(sprintf('%J\n', { method, status: -1, data: 'no reply' }));
			uloop.end();
		});
}

uloop.timer(0, () => step(0));
uloop.run();
