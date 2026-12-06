// MD5-crypt (`$1$`, as FreeBSD's and musl's crypt(3), what `uhttpd -m`
// makes), for the hashes sewr writes where a crypt(3) hash is read: rpcd's
// logins (sewr-logins) and uhttpd's HTTP authentication file
// (sewr-system). The router has no crypt tool that reads a password from
// its standard input (busybox's cryptpw isn't built; uhttpd -m takes it
// on its command line, where ps shows it), so it's computed here. A
// plugin imports it as
//   import { md5, md5crypt, new_salt } from 'sewr.md5crypt';

'use strict';

import { readfile } from 'fs';

// MD5 (RFC 1321)

const M32 = 0xffffffff;
const S = [
	7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
	5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
	4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
	6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];
const K = [
	0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613, 0xfd469501,
	0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193, 0xa679438e, 0x49b40821,
	0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d, 0x02441453, 0xd8a1e681, 0xe7d3fbc8,
	0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed, 0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a,
	0xfffa3942, 0x8771f681, 0x6d9d6122, 0xfde5380c, 0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70,
	0x289b7ec6, 0xeaa127fa, 0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665,
	0xf4292244, 0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
	0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb, 0xeb86d391,
];

function md5(msg) {
	const n = length(msg);
	let m = msg + chr(0x80);
	while (length(m) % 64 != 56)
		m += chr(0);
	const bits = n * 8;
	for (let i = 0; i < 8; i++)
		m += chr((bits >> (8 * i)) & 0xff);
	let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
	for (let off = 0; off < length(m); off += 64) {
		const w = [];
		for (let i = 0; i < 16; i++) {
			const o = off + 4 * i;
			push(w, ord(m, o) | (ord(m, o + 1) << 8) | (ord(m, o + 2) << 16) | (ord(m, o + 3) << 24));
		}
		let a = a0, b = b0, c = c0, d = d0;
		for (let i = 0; i < 64; i++) {
			let f, g;
			if (i < 16) {
				f = (b & c) | ((~b & M32) & d);
				g = i;
			}
			else if (i < 32) {
				f = (d & b) | ((~d & M32) & c);
				g = (5 * i + 1) % 16;
			}
			else if (i < 48) {
				f = b ^ c ^ d;
				g = (3 * i + 5) % 16;
			}
			else {
				f = c ^ (b | (~d & M32));
				g = (7 * i) % 16;
			}
			f = (f + a + K[i] + w[g]) & M32;
			a = d;
			d = c;
			c = b;
			b = (b + (((f << S[i]) | (f >> (32 - S[i]))) & M32)) & M32;
		}
		a0 = (a0 + a) & M32;
		b0 = (b0 + b) & M32;
		c0 = (c0 + c) & M32;
		d0 = (d0 + d) & M32;
	}
	let out = '';
	for (let v in [ a0, b0, c0, d0 ])
		for (let i = 0; i < 4; i++)
			out += chr((v >> (8 * i)) & 0xff);
	return out;
}

const ITOA64 = './0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

function to64(v, n) {
	let s = '';
	while (n-- > 0) {
		s += substr(ITOA64, v & 0x3f, 1);
		v >>= 6;
	}
	return s;
}

// MD5-crypt of pw with salt (1-8 characters of ITOA64)
function md5crypt(pw, salt) {
	const magic = '$1$';
	let ctx = pw + magic + salt;
	let fin = md5(pw + salt + pw);
	for (let pl = length(pw); pl > 0; pl -= 16)
		ctx += substr(fin, 0, pl > 16 ? 16 : pl);
	for (let i = length(pw); i; i >>= 1)
		ctx += (i & 1) ? chr(0) : substr(pw, 0, 1);
	fin = md5(ctx);
	for (let i = 0; i < 1000; i++) {
		let c = (i & 1) ? pw : fin;
		if (i % 3)
			c += salt;
		if (i % 7)
			c += pw;
		c += (i & 1) ? fin : pw;
		fin = md5(c);
	}
	const b = i => ord(fin, i);
	return magic + salt + '$' +
		to64((b(0) << 16) | (b(6) << 8) | b(12), 4) +
		to64((b(1) << 16) | (b(7) << 8) | b(13), 4) +
		to64((b(2) << 16) | (b(8) << 8) | b(14), 4) +
		to64((b(3) << 16) | (b(9) << 8) | b(15), 4) +
		to64((b(4) << 16) | (b(10) << 8) | b(5), 4) +
		to64(b(11), 2);
}

// 8 random salt characters, or null
function new_salt() {
	const r = readfile('/dev/urandom', 8);
	if (type(r) != 'string' || length(r) != 8)
		return null;
	let s = '';
	for (let i = 0; i < 8; i++)
		s += substr(ITOA64, ord(r, i) & 0x3f, 1);
	return s;
}

export { md5, md5crypt, new_salt };
