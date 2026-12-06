// Checks the sewr plugin's call queue outside rpcd: a call whose reply
// throws (rpcd already answered it with TIMEOUT after 30 s: "Reply has
// already been sent") must not stop the calls after it; and a call that
// replies at once (an apply without a session) must not defer afterwards
// (rpcd throws "Reply has already been sent" then) nor stop the queue. On
// the router (or dev container):
//   ucode queue.uc /usr/share/rpcd/ucode/sewr
import * as uloop from 'uloop';

uloop.init();
const plugin = loadfile(ARGV[0])()['sewr'];
let fails = 0, replies = 0, wanted = 0;

// sid: the caller's session; throws: the reply throws, as when rpcd's timer
// answered it already. defer() after a reply throws, as in rpcd.
function req(name, throws, sid) {
	let replied = false;
	return {
		args: { ubus_rpc_session: sid ?? '00000000000000000000000000000001' },
		reply: (data, status) => {
			if (throws)
				die('Reply has already been sent');
			if (replied) {
				printf('FAIL %s: answered twice\n', name);
				fails++;
			}
			replied = true;
			replies++;
			printf('ok   %s: answered (status %d)\n', name, status ?? 0);
			if (replies == wanted)
				uloop.end();
		},
		defer: () => {
			if (replied)
				die('Reply has already been sent');
			return 'deferred';
		},
	};
}

// call(name, fn): fn() runs a method; an exception from it is a failure
function call(name, fn) {
	try {
		fn();
	}
	catch (e) {
		printf('FAIL %s: %s\n', name, e);
		fails++;
	}
}

function wait() {
	if (replies < wanted) {
		uloop.timer(5000, () => {
			print('FAIL the queue is stuck\n');
			fails++;
			uloop.end();
		});
		uloop.run();
	}
}

// the first call's reply throws, as when rpcd's timer answered it already
wanted = 2;
call('timed out', () => plugin.pending.call(req('the call rpcd timed out', true)));
call('next', () => plugin.pending.call(req('the next call', false)));
call('after', () => plugin.pending.call(req('and the one after', false)));
wait();

// an apply without a session answers INVALID_ARGUMENT at once; the call
// after it is still answered
replies = 0;
wanted = 2;
call('apply without a session: no exception', () => plugin.apply.call(req('apply without a session', false, '')));
call('the call after it', () => plugin.pending.call(req('the call after it', false)));
wait();

exit(fails ? 1 : 0);
