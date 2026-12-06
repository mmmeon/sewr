// Watches rpcd (PID) for up to SECONDS for a descriptor open on LOCK and
// prints the flags line of its fdinfo once seen (nothing if never): what
// external.sh checks for O_CLOEXEC while sewr apply holds the lock. A
// tight loop, since apply holds it for milliseconds. On the router:
//   ucode external-fdflags.uc PID LOCK SECONDS
import { lsdir, readlink, readfile, realpath } from 'fs';

// the kernel names the file by its real path (/var is a link to /tmp)
const pid = ARGV[0], lock = realpath(ARGV[1]) ?? ARGV[1], until = clock(true)[0] + +ARGV[2];
const dir = sprintf('/proc/%s/fd', pid);
while (clock(true)[0] < until) {
	for (let fd in lsdir(dir) ?? []) {
		if (readlink(dir + '/' + fd) != lock)
			continue;
		const m = match(readfile(sprintf('/proc/%s/fdinfo/%s', pid, fd)) ?? '', /(^|\n)flags:[ \t]*([0-7]+)/);
		if (m) {
			print(m[2], '\n');
			exit(0);
		}
	}
}
exit(1);
