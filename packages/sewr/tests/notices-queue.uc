// Checks that sewr notices isn't queued behind the sewr object's other
// calls: with a call holding the queue (one that never replies, added to
// a copy of the plugin), notices still answers, at once. On the router
// (or dev container), SID a session that may call sewr notices:
//   sed 's/^const methods = {$/&\n\thold: { args: { ubus_rpc_session: "" }, call: req => serial(req, reply => null) },/' \
//     /usr/share/rpcd/ucode/sewr > /tmp/plugin-hold.uc
//   ucode notices-queue.uc /tmp/plugin-hold.uc SID
import * as uloop from 'uloop';

uloop.init();
const plugin = loadfile(ARGV[0])()['sewr'];
const sid = ARGV[1];
let fails = 0;

function req(name, done) {
	let replied = false;
	return {
		args: { ubus_rpc_session: sid },
		reply: (data, status) => {
			replied = true;
			done?.(data, status ?? 0);
		},
		defer: () => {
			if (replied)
				die('Reply has already been sent');
			return 'deferred';
		},
	};
}

if (!plugin.hold) {
	print('FAIL the copy has no hold method\n');
	exit(1);
}
plugin.hold.call(req('hold', () => {
	print('FAIL hold answered\n');
	fails++;
}));
const t0 = clock(true);
plugin.notices.call(req('notices', (data, status) => {
	const ms = (clock(true)[0] - t0[0]) * 1000 + (clock(true)[1] - t0[1]) / 1000000;
	const ok = status == 0 && type(data?.clock_set) == 'bool' && ms < 3000;
	if (!ok)
		fails++;
	printf('%s notices answers while the queue is held (status %d, %d ms)\n', ok ? 'ok  ' : 'FAIL', status, ms);
	uloop.end();
}));
uloop.timer(10000, () => {
	print('FAIL notices didn\'t answer in 10 s while the queue was held\n');
	fails++;
	uloop.end();
});
uloop.run();
exit(fails ? 1 : 0);
