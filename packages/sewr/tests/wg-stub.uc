#!/usr/bin/ucode
// A stand-in for wireguard-tools' /usr/bin/wg, for wireguard.sh on a
// router or dev container without it (no curve25519 here: a "public key"
// is the private key's 32 bytes reversed, each xored with 0x5a).
// genkey, genpsk: 32 random bytes as base64; pubkey: from stdin;
// show all dump: /tmp/sewr-wg-dump as it is. Each run appends its
// arguments to /tmp/sewr-wg-argv (to check no key is ever on a command
// line). /tmp/sewr-wg-fail makes it fail, /tmp/sewr-wg-bad print junk,
// /tmp/sewr-wg-noread exit without reading its stdin.
import { readfile, open, access, stdin } from 'fs';

const log = open('/tmp/sewr-wg-argv', 'a');
log.write(join(' ', ARGV) + '\n');
log.close();

if (access('/tmp/sewr-wg-fail'))
	exit(1);
// exits at once, its stdin unread (closed: a writer gets EPIPE or SIGPIPE)
if (access('/tmp/sewr-wg-noread')) {
	stdin.close();
	exit(1);
}
if (access('/tmp/sewr-wg-bad')) {
	print('not a key\n');
	exit(0);
}

const key = () => b64enc(readfile('/dev/urandom', 32));
const cmd = join(' ', ARGV);
if (cmd == 'genkey' || cmd == 'genpsk')
	print(key(), '\n');
else if (cmd == 'pubkey') {
	const k = trim(stdin.read('all') ?? '');
	const b = match(k, /^[A-Za-z0-9+\/]{43}=$/) ? b64dec(k) : null;
	if (type(b) != 'string' || length(b) != 32) {
		warn('wg: Key is not the correct length or format\n');
		exit(1);
	}
	let out = '';
	for (let i = 31; i >= 0; i--)
		out += chr(ord(b, i) ^ 0x5a);
	print(b64enc(out), '\n');
}
else if (cmd == 'show all dump')
	print(readfile('/tmp/sewr-wg-dump') ?? '');
else {
	warn('wg stub: ' + cmd + '\n');
	exit(1);
}
