// Stand-ins for procd's `service` object, for monitor.sh's copies of
// sewr-monitor (never procd itself): sewr-test-service answers list with
// pid 500 as dropbear's main process (its command line and environment
// holding secrets, which the plugin must not pass on), pid 600 a stopped
// instance's, and entries that aren't marks (a name with a space, a pid
// as a string, an instance that isn't an object, a service without
// instances); sewr-test-hang never answers. Each list call adds a line
// to LOG (to count the calls). Runs until killed:
//   ucode service-stub.uc LOG
import * as ubus from 'ubus';
import * as uloop from 'uloop';
import { open } from 'fs';

uloop.init();
const c = ubus.connect();
const held = [];
const list = {
	dropbear: { instances: { main: { running: true, pid: 500, command: [ '/usr/sbin/dropbear', '-F', '--cmdsecret' ], env: { TOKEN: 'envsecret' }, data: { x: 'datasecret' } } } },
	stopped: { instances: { instance1: { running: false, pid: 600 } } },
	'bad name': { instances: { instance1: { running: true, pid: 601 } } },
	odd: { instances: { a: 'x', b: { running: true, pid: '600' } } },
	noinst: {},
};
function called(name) {
	const f = open(ARGV[0], 'a');
	f.write(name + '\n');
	f.close();
}
c.publish('sewr-test-service', { list: { args: { name: '', verbose: false }, call: () => { called('service'); return list; } } });
c.publish('sewr-test-hang', { list: { args: { name: '', verbose: false }, call: req => { called('hang'); push(held, req, req.defer()); } } });
uloop.run();
