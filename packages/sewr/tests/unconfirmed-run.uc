// Runs calls on one copy of the sewr plugin outside rpcd, for
// unconfirmed.sh: several may be under way at once (a call that waits in
// the plugin's queue behind another), with the plugin's timers running
// in between. Prints each reply as a line of JSON, in the order they
// came: {"name", "method", "status", "data", "ms"} (ms: from the call to
// its reply). On the router (or dev container):
//   ucode unconfirmed-run.uc PLUGIN SID '[STEP, …]'
// STEP: ["call", NAME, METHOD, {args}] starts a call and goes on at once
// (an argument "$token" is the last token a reply had); ["wait"] waits
// for every call started to reply (30 s at most); ["sleep", ms];
// ["sh", command] runs a shell command (the plugin waits meanwhile);
// ["state"] prints {"state": …}, the copy's _state method's reply (a
// method only test copies have). As in rpcd, defer() after a reply throws
// "Reply has already been sent".
import * as uloop from 'uloop';

uloop.init();
const objects = loadfile(ARGV[0])();
const sewr = objects['sewr'];
const sid = ARGV[1];
const steps = json(ARGV[2]);
let token = null, outstanding = 0, waiting = null;

const ms_since = t0 => {
	const t = clock(true);
	return (t[0] - t0[0]) * 1000 + int((t[1] - t0[1]) / 1000000);
};

function start(name, method, args) {
	args = { ubus_rpc_session: sid, ...(args ?? {}) };
	for (let k, v in args)
		if (v == '$token')
			args[k] = token;
	const t0 = clock(true);
	let replied = false;
	outstanding++;
	const req = {
		args,
		reply: (data, status) => {
			if (replied)
				die('Reply sent twice');
			replied = true;
			outstanding--;
			if (type(data?.token) == 'string')
				token = data.token;
			print(sprintf('%J\n', { name, method, status: status ?? 0, data, ms: ms_since(t0) }));
			if (waiting && !outstanding) {
				const w = waiting;
				waiting = null;
				uloop.timer(0, w);
			}
		},
		defer: () => {
			if (replied)
				die('Reply has already been sent');
			return 'deferred';
		},
	};
	const res = sewr[method].call(req);
	if (!replied && type(res) == 'object')
		req.reply(res);
}

function step(i) {
	if (i >= length(steps))
		return uloop.end();
	const s = steps[i], go = () => step(i + 1);
	switch (s[0]) {
	case 'call':
		start(s[1], s[2], s[3]);
		return uloop.timer(0, go);
	case 'wait':
		if (!outstanding)
			return uloop.timer(0, go);
		waiting = go;
		return uloop.timer(30000, () => {
			if (waiting != go)
				return;
			print(sprintf('%J\n', { name: 'wait', status: -1, data: sprintf('%d calls never replied', outstanding) }));
			uloop.end();
		});
	case 'sleep':
		return uloop.timer(s[1], go);
	case 'sh':
		system(s[1]);
		return uloop.timer(0, go);
	case 'state':
		print(sprintf('%J\n', { state: sewr._state.call({ args: {} }) }));
		return uloop.timer(0, go);
	}
	die(sprintf('unknown step %J', s));
}

uloop.timer(0, () => step(0));
uloop.run();
