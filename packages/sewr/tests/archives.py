#!/usr/bin/env python3
# Makes the archives backup.sh uploads: a valid backup, ones with files
# outside /etc (restored only once confirmed), and ones the sewr-backup
# plugin must refuse (absolute paths, .., kernel and RAM files, directories
# outside /etc, links out of the archive, device nodes, setuid files,
# names it can't read unambiguously, not a gzip tar at all, too big).
#
#   python3 archives.py DIR
import gzip
import io
import os
import sys
import tarfile

out = sys.argv[1]
os.makedirs(out, exist_ok=True)


def entry(name, data=b'x\n', kind=tarfile.REGTYPE, mode=0o644, link='', uname=''):
    t = tarfile.TarInfo(name)
    t.type = kind
    t.mode = mode
    t.mtime = 1791000000
    t.linkname = link
    t.uname = uname
    t.size = len(data) if kind == tarfile.REGTYPE else 0
    return t, (io.BytesIO(data) if kind == tarfile.REGTYPE else None)


def make(name, entries, fmt=tarfile.GNU_FORMAT):
    with tarfile.open(os.path.join(out, name), 'w:gz', format=fmt) as tar:
        for e in entries:
            tar.addfile(*e)


make('valid.tgz', [
    entry('etc/config/', kind=tarfile.DIRTYPE, mode=0o755),
    entry('etc/config/sewr-test', b"config test 'x'\n"),
    entry('etc/sewr-test.d/script.sh', b'#!/bin/sh\n', mode=0o755),
    entry('etc/sewr-test-link', kind=tarfile.SYMTYPE, link='/tmp/sewr-test-target'),
    entry('./etc/sewr-test-dot', b'dot\n'),
])
make('absolute.tgz', [entry('etc/ok'), entry('/etc/sewr-test-abs')])
make('dotdot.tgz', [entry('etc/ok'), entry('../../tmp/sewr-test-dotdot')])
make('dotdot-inner.tgz', [entry('etc/ok'), entry('etc/../../tmp/sewr-test-dotdot2')])
make('outside.tgz', [entry('etc/ok'), entry('usr/bin/sewr-test-outside', mode=0o755)])
make('etcfoo.tgz', [entry('etcfoo/x')])
# a LAN address with a leading zero (read as octal by some): not said
make('lan-leading-zero.tgz', [
    entry('etc/config/network', b"config interface 'lan'\n\toption proto 'static'\n\toption ipaddr '192.168.09.1'\n"),
])
# another router's settings (firmware.sh's flash with a settings backup):
# its host name, board, MAC addresses, ports, a VLAN, a swconfig switch, a
# radio's path and LAN address, and a file outside /etc
make('other-router.tgz', [
    entry('etc/config/system', b"config system\n\toption hostname 'sewr-other-ap'\n"),
    entry('etc/config/network', b"""config device
\toption name 'br-lan'
\toption type 'bridge'
\tlist ports 'lan1'
\tlist ports 'lan2'
\toption macaddr 'AA:BB:CC:DD:EE:01'

config interface 'lan'
\toption device 'br-lan'
\toption proto 'static'
\tlist ipaddr '192.168.9.1/24'

config interface 'wan'
\toption device 'eth1.2'
\toption proto 'dhcp'

config interface 'wan6'
\toption device '@wan'
\toption proto 'dhcpv6'

config interface 'vpn'
\toption proto 'pppoe'

config route
\toption interface 'vpn'

config interface 'loopback'
\toption device 'lo'
\toption proto 'static'

config switch
\toption name 'switch0'
\toption reset '1'

config switch_vlan
\toption device 'switch0'
\toption vlan '1'
\toption ports '0t 1 2'
"""),
    entry('etc/config/wireless', b"config wifi-device 'radio0'\n\toption type 'mac80211'\n\toption path 'platform/sewr-test/18000000.wifi'\n"),
    entry('etc/board.json', b'{"model": {"id": "tplink,archer-c7-v2", "name": "TP-Link Archer C7 v2"}}\n'),
    entry('usr/bin/sewr-test-outside', mode=0o755),
])
# paths a restore must never write: kernel and RAM files (writing
# /proc/sysrq-trigger reboots), and one that the router's own symlink
# /root/sewr-test-ln (backup.sh makes it) leads into /tmp
make('volatile.tgz', [entry('etc/ok'), entry('tmp/sewr-test-tmp'), entry('proc/sysrq-trigger', b'b'), entry('var/run/sewr-test-var'), entry('./dev//sewr-test-dev')])
make('livelink.tgz', [entry('etc/ok'), entry('root/sewr-test-ln/x')])
# a directory entry outside /etc (sets a live directory's mode), and a file
# of an installed package (base-files' /lib/functions.sh) beside one the
# router hasn't
make('outdir.tgz', [entry('etc/ok'), entry('usr/', kind=tarfile.DIRTYPE, mode=0o777)])
make('outsidepkg.tgz', [entry('etc/ok'), entry('lib/functions.sh', b'# sewr test\n'), entry('root/sewr-test-new')])
# files outside /etc that the dry run's keep list covers (backup.sh): a
# file, one under a directory, one a glob matches, one from keep.d, one
# from a line with leading blanks; a backup made with "Files kept"
make('kept.tgz', [
    entry('etc/ok'),
    entry('rwm/upper/etc/luks.key', mode=0o600),
    entry('usr/sbin/sewr-test-dir/fw4-reload', mode=0o755),
    entry('usr/lib/lua/prometheus-collectors/hostapd_client_bytes.lua'),
    entry('opt/sewr-kd/x'),
    entry('srv/sewr-sp'),
    entry('opt/sewr-bbx/f'),
])
# covered by the dry run's keep list, yet refused: a directory entry
# outside /etc (sysupgrade -b keeps only files and links there), a file
# under a kept symlink, and a path only a keep.d file cut at its limit
# would cover
make('keepedge.tgz', [
    entry('etc/ok'),
    entry('opt/sewr-kd/sub/', kind=tarfile.DIRTYPE, mode=0o777),
    entry('opt/sewr-kd/ln', kind=tarfile.SYMTYPE, link='/tmp'),
    entry('opt/sewr-kd/ln/x'),
    entry('usr/sewr-big'),
])
# its own sysupgrade.conf lists another path: still refused
make('selfkeep.tgz', [
    entry('etc/sysupgrade.conf', b'/root/sewr-test-self\n'),
    entry('root/sewr-test-self'),
])
# what the dry run's keep list doesn't cover: a commented line, a dot
# file a glob doesn't match, a sibling of a kept file, a parent directory
make('notkept.tgz', [
    entry('etc/ok'),
    entry('root/sewr-test-comment'),
    entry('usr/lib/lua/prometheus-collectors/.hidden.lua'),
    entry('rwm/upper/etc/other.key'),
    entry('usr/sbin/', kind=tarfile.DIRTYPE, mode=0o755),
    entry('opt/sewr-bdx/f'),
])
make('symlink-escape.tgz', [
    entry('etc/sewr-esc', kind=tarfile.SYMTYPE, link='/tmp'),
    entry('etc/sewr-esc/sewr-test-through-link'),
])
# the same place by another spelling of its name
make('symlink-escape-dots.tgz', [
    entry('etc/sewr-esc', kind=tarfile.SYMTYPE, link='/tmp'),
    entry('etc//sewr-esc/./sewr-test-through-link'),
])
make('symlink-slash.tgz', [
    entry('etc//sewr-esc/', kind=tarfile.SYMTYPE, link='/tmp'),
    entry('etc/sewr-esc/sewr-test-through-link'),
])
# a directory, a file or another link with the name of an archive symlink
# (tar would chmod, chown or replace what the link leads to)
make('symlink-samename.tgz', [
    entry('etc/sewr-same', kind=tarfile.SYMTYPE, link='/tmp'),
    entry('etc/sewr-same/', kind=tarfile.DIRTYPE, mode=0o777),
])
make('symlink-samename-file.tgz', [
    entry('etc/sewr-same', kind=tarfile.SYMTYPE, link='/tmp'),
    entry('./etc//sewr-same'),
])
make('symlink-repeat.tgz', [
    entry('etc/sewr-same', kind=tarfile.SYMTYPE, link='/tmp'),
    entry('etc/sewr-same', kind=tarfile.SYMTYPE, link='/var'),
])
# a file and a link where the router has a directory (/etc/config, /usr/bin):
# tar stops half way ("can't remove old file ... Is a directory")
make('isdir.tgz', [
    entry('etc/ok'),
    entry('etc/config', b'x\n'),
    entry('usr/bin', kind=tarfile.SYMTYPE, link='/tmp/sewr-x'),
])
# a link named like a directory or a file the archive made before (busybox
# stops at "can't remove old file etc/sewr-a: Is a directory" after writing
# etc/sewr-a/f), and a file named like the parent of an earlier entry
make('symlink-earlier-dir.tgz', [
    entry('etc/sewr-a/', kind=tarfile.DIRTYPE, mode=0o755),
    entry('etc/sewr-a/f'),
    entry('etc/sewr-a', kind=tarfile.SYMTYPE, link='/tmp/sewr-x'),
    entry('etc/sewr-after'),
])
make('file-earlier-dir.tgz', [
    entry('etc/sewr-e/', kind=tarfile.DIRTYPE, mode=0o755),
    entry('etc/sewr-e', b'x\n'),
])
make('symlink-earlier-file.tgz', [
    entry('etc/sewr-b'),
    entry('etc/sewr-b', kind=tarfile.SYMTYPE, link='/tmp/sewr-x'),
])
make('file-earlier-parent.tgz', [
    entry('etc/sewr-c/d/f'),
    entry('etc/sewr-c', b'x\n'),
    entry('etc/sewr-after'),
])
# a name under a file: the router's (/etc/passwd), and one the archive made
# earlier (tar stops at "Not a directory" half way)
make('under-router-file.tgz', [
    entry('etc/sewr-before'),
    entry('etc/passwd/sewr-x'),
    entry('etc/sewr-after'),
])
make('under-earlier-file.tgz', [
    entry('etc/sewr-f', b'x\n'),
    entry('etc/sewr-f/g/h'),
    entry('etc/sewr-after'),
])
# a directory entry at a name the archive made a file of earlier
make('dir-at-earlier-file.tgz', [
    entry('etc/sewr-f', b'x\n'),
    entry('etc/sewr-f/', kind=tarfile.DIRTYPE, mode=0o755),
    entry('etc/sewr-after'),
])
# a symlink at the accounts' files through a router symlink into /etc
# (firmware.sh makes /etc/sewr-test-etc -> /etc)
make('accounts-via-link.tgz', [
    entry('etc/sewr-test-etc/passwd', kind=tarfile.SYMTYPE, link='/tmp/sewr-x'),
    entry('etc/sewr-test-etc/group', b'root:x:0:\n'),
])
# what the new image's preinit appends to (a flash's settings backup): a
# symlink there is refused, a regular file is not
make('accounts.tgz', [
    entry('etc/passwd', kind=tarfile.SYMTYPE, link='/tmp/sewr-x'),
    entry('etc/group', b'root:x:0:\n'),
    entry('etc/shadow', kind=tarfile.SYMTYPE, link='/tmp/sewr-y'),
])
# what sysupgrade -o -b leaves out of a backup: the overlay's files and
# the package databases
make('leftout.tgz', [
    entry('etc/ok'),
    entry('overlay/upper/etc/sewr-x'),
    entry('lib/apk/db/installed'),
    entry('lib/apk/packages/sewr-x.list'),
    entry('usr/lib/opkg/status'),
    entry('usr/lib/opkg/info/sewr-x.control'),
    entry('./overlay/', kind=tarfile.DIRTYPE, mode=0o755),
])
# a file outside /etc in a directory that isn't a link yet (backup.sh makes
# it one between the check and the restore)
make('late.tgz', [entry('etc/ok'), entry('root/sewr-test-late/x')])
make('hardlink.tgz', [entry('etc/ok'), entry('etc/sewr-hard', kind=tarfile.LNKTYPE, link='etc/shadow')])
make('fifo.tgz', [entry('etc/ok'), entry('etc/sewr-fifo', kind=tarfile.FIFOTYPE)])
make('device.tgz', [entry('etc/ok'), entry('etc/sewr-dev', kind=tarfile.CHRTYPE)])
make('setuid.tgz', [entry('etc/ok'), entry('etc/sewr-suid', mode=0o4755)])
make('newline.tgz', [entry('etc/ok'), entry('etc/a\n-rw-r--r-- 0/0 1 2026-01-01 00:00:00 etc/b')])
make('arrow.tgz', [entry('etc/ok'), entry('etc/a -> b')])
make('empty.tgz', [])
# an owner name that makes tar -tv's line look like a name under etc/:
# "-rw-r--r-- a 0 2000-01-01 00:00:00 etc//root 2 2026-… rvwout/evil"
# a hard link whose target makes its -tv line end like a file's:
# "-rw-r--r-- 0/0 0 2026-… etc/a -> etc/x 0 2026-10-03 04:00:00 etc/a"
make('hardlink-head.tgz', [entry('etc/ok'), entry('etc/a', kind=tarfile.LNKTYPE, link='etc/x 0 2026-10-03 04:00:00 etc/a')])
make('owner.tgz', [entry('etc/ok'), entry('rvwout/evil', uname='a 0 2000-01-01 00:00:00 etc/')])
with open(os.path.join(out, 'plain.tar'), 'wb') as f:
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode='w') as tar:
        tar.addfile(*entry('etc/ok'))
    f.write(buf.getvalue())
with open(os.path.join(out, 'text.gz'), 'wb') as f:
    f.write(gzip.compress(b'not a tar archive\n' * 100))
# over the 2 MiB limit: a gzip header, then noise
with open(os.path.join(out, 'big.tgz'), 'wb') as f:
    f.write(b'\x1f\x8b' + os.urandom(2 * 1024 * 1024 - 1))
