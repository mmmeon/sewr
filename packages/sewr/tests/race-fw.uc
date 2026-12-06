// A first chunk whose /tmp check (df) is still out when a check starts,
// on one copy of sewr-firmware outside rpcd (firmware.sh's dry run):
//   ucode race-fw.uc PLUGIN
// The copy's df answers after 1 s and its hashing takes 2 s. Uploads
// image A, then starts image B's first chunk and, at once, A's check:
// B's df answers while the check runs. Prints B's reply, then the
// check's, a line of JSON each.
import * as uloop from 'uloop';

uloop.init();
const objects = loadfile(ARGV[0])();
const object = objects[keys(objects)[0]];
const chunk = { offset: 0, size: 8, data: 'AAAAAAAAAAA=' };
const out = [];
let n = 0;

// call method with args: cb(data, status) once
function call(method, args, cb) {
	let replied = false;
	const req = {
		args: { ...args, ubus_rpc_session: 'race-sid' },
		reply: (data, status) => {
			if (replied)
				die('Reply sent twice');
			replied = true;
			cb(data, status ?? 0);
		},
		defer: () => 'deferred',
	};
	const res = object[method].call(req);
	if (!replied && type(res) == 'object')
		req.reply(res);
}

const done = () => {
	if (++n == 2) {
		for (let l in out)
			print(sprintf('%J\n', l));
		uloop.end();
	}
};
call('upload', chunk, a => {
	call('upload', chunk, (data, status) => {
		out[0] = { method: 'upload', status, data };
		done();
	});
	call('check_upload', { id: a.id }, (data, status) => {
		out[1] = { method: 'check_upload', status, data };
		done();
	});
});
uloop.timer(15000, () => {
	print('no reply\n');
	uloop.end();
});
uloop.run();
