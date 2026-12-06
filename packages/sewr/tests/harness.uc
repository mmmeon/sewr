// Runs one method of a sewr rpcd plugin (sewr, sewr-diag) outside
// rpcd and prints the reply. rpcd answers a script error with UNKNOWN_ERROR
// and logs nothing; here the error and its line show. As in rpcd, defer()
// after a reply throws "Reply has already been sent". On the router (or
// dev container):
//   ucode harness.uc /usr/share/rpcd/ucode/sewr SID METHOD [JSON-ARGS]
// SID is the caller's session (what uhttpd passes as ubus_rpc_session).
// This is a separate copy of the plugin: it doesn't queue behind calls
// rpcd is running, and rpcd's 30 s request timer doesn't apply.
import * as uloop from 'uloop';

uloop.init();
const objects = loadfile(ARGV[0])();
const plugin = { 'sewr': objects['sewr'] ?? objects[keys(objects)[0]] };
const sid = ARGV[1], method = ARGV[2];
const args = { ...json(ARGV[3] ?? '{}'), ubus_rpc_session: sid };
let replied = false;
const req = {
	args,
	reply: (data, status) => {
		printf('%s status=%d\n', data, status ?? 0);
		replied = true;
		uloop.end();
	},
	defer: () => {
		if (replied)
			die('Reply has already been sent');
		return 'deferred';
	},
};
const res = plugin['sewr'][method].call(req);
// a method that returns an object replies with it (rpcd does the same)
if (!replied && type(res) == 'object')
	req.reply(res);
// some replies come back before the loop runs
if (!replied) {
	uloop.timer(15000, () => { print('no reply\n'); uloop.end(); });
	uloop.run();
}
