// Checks that sewr apply lets the outside-rollback lock go when the call
// throws after taking it (guard()'s path): with a copy of the plugin whose
// sewr.external scan() dies, apply answers UNKNOWN_ERROR, and by then the
// lock is free (a flock -n from another process gets it). On the router
// (or dev container), SID a session that may call sewr apply, PLUGIN the
// copy (its MODULES pointing at modules with that scan()):
//   ucode external-guard.uc PLUGIN SID LOCK
import * as uloop from 'uloop';

uloop.init();
const plugin = loadfile(ARGV[0])()['sewr'];
const sid = ARGV[1], lock = ARGV[2];
let fails = 0, replied = false;

const req = {
	args: { ubus_rpc_session: sid },
	reply: (data, status) => {
		replied = true;
		const free = system(sprintf('flock -n %s true', lock)) == 0;
		const ok = status == 9 && free;
		if (!ok)
			fails++;
		printf('%s apply throwing after the lock: status %d, the lock %s\n', ok ? 'ok  ' : 'FAIL', status ?? 0, free ? 'free' : 'still held');
		uloop.end();
	},
	defer: () => {
		if (replied)
			die('Reply has already been sent');
		return 'deferred';
	},
};
plugin.apply.call(req);
if (!replied) {
	uloop.timer(10000, () => {
		print('FAIL apply didn\'t answer in 10 s\n');
		fails++;
		uloop.end();
	});
	uloop.run();
}
exit(fails ? 1 : 0);
