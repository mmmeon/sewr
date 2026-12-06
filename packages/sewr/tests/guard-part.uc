// A test-only part for guard.sh, loaded by the sewr plugin into its VM
// as /usr/share/sewr/rpcd/sewr-guardtest (never shipped): callbacks that
// throw into uloop and ubus, as a bug in a sewr part would.
//   guardtest tick_throws    a common.repeat() timer of 100 ms whose 1st
//                            and 3rd ticks throw; it stops after 6
//   guardtest always_throws  a common.repeat() timer of 50 ms whose every
//                            tick throws
//   guardtest uloop_throws   a bare uloop timer whose callback throws
//   guardtest ubus_throws    a deferred ubus call whose data callback throws
//   guardtest state          { ticks, always }: the two timers' ticks so far

'use strict';

import * as common from 'sewr.common';

let ticks = 0, always = 0;
let conn = null;

// what the bare timer calls (ucode names a function in the stack trace
// only below the frame it called itself)
function bare_fail() {
	die('guardtest: a bare uloop timer throws');
}

const throwing = common.repeat(100, () => {
	ticks++;
	if (ticks == 1 || ticks == 3)
		die(sprintf('guardtest: tick %d throws', ticks));
	return ticks < 6;
}, 'guardtest (tick)');

const always_throwing = common.repeat(50, () => {
	always++;
	die('guardtest: always throws');
}, 'guardtest (always)');

return {
	guardtest: {
		tick_throws: { call: () => { throwing(); return { armed: true }; } },
		always_throws: { call: () => { always_throwing(); return { armed: true }; } },
		uloop_throws: {
			call: () => {
				require('uloop').timer(100, () => bare_fail());
				return { armed: true };
			},
		},
		ubus_throws: {
			call: () => {
				conn ??= require('ubus').connect();
				const sent = conn.defer('system', 'board', {}, () => null, () => die('guardtest: a ubus data callback throws'));
				return { sent: sent != null };
			},
		},
		state: { call: () => ({ ticks, always }) },
	},
};
