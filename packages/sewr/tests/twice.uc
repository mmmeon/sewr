// Calls methods of a sewr rpcd plugin at once on one copy of it, outside
// rpcd (each call before any has answered), and prints the replies as they
// come, a line each ("<n>: <data> status=<status>", n from 1). On the
// router (or dev container):
//   ucode twice.uc PLUGIN METHOD [JSON-ARGS]       the method twice
//   ucode twice.uc PLUGIN '[[method, {args}], …]'  these calls
import * as uloop from 'uloop';

uloop.init();
const objects = loadfile(ARGV[0])();
const object = objects[keys(objects)[0]];
const calls = substr(ARGV[1], 0, 1) == '[' ? json(ARGV[1]) : [ [ ARGV[1], json(ARGV[2] ?? '{}') ], [ ARGV[1], json(ARGV[2] ?? '{}') ] ];
let left = length(calls);

function call(n, method, args) {
	let replied = false;
	const req = {
		args: { ...(args ?? {}), ubus_rpc_session: 'twice-sid' },
		reply: (data, status) => {
			if (replied)
				die('Reply sent twice');
			replied = true;
			printf('%d: %s status=%d\n', n, data, status ?? 0);
			if (--left == 0)
				uloop.end();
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
}

for (let i, c in calls)
	call(i + 1, c[0], c[1]);
if (left > 0) {
	uloop.timer(15000, () => { print('no reply\n'); uloop.end(); });
	uloop.run();
}
