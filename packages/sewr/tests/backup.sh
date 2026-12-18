#!/bin/sh
# Checks the sewr-backup rpcd plugin (configuration backup with or without
# the installed packages' list, restore, factory reset, /etc/sysupgrade.conf,
# the packages' list a restore leaves, raw flash partitions) and its ACL over
# uhttpd's /ubus, as the Backup page uses them: a backup is made and
# downloaded in chunks, archives are uploaded in chunks and checked, files
# outside /etc are listed (restored only once confirmed, in the dry run),
# and archives that try to write elsewhere (absolute paths, .., kernel and
# RAM files, links out of /etc, device nodes, setuid files, odd names),
# aren't archives or are too big are refused.
#
#   ROUTER_SH='podman exec sewr-dev sh -c' SEQUENCE=/opt/pkg/sewr/tests/sequence.uc \
#     packages/sewr/tests/backup.sh URL
#
#   URL  e.g. http://127.0.0.1:8188 (a dev container with the packages linked in)
#
# It never restores a backup that would be taken, and never resets the
# router: over /ubus, restore is only called with archives the plugin
# refuses, and factory_reset only with a wrong name (or, where the router
# can't be reset, the right one, which it refuses as not supported).
# It writes /etc/sysupgrade.conf and puts it back at the end.
#
# With ROUTER_SH (a shell command on the router) it also checks the
# files on the router (modes, nothing left behind, nothing written by a
# refused archive), and with SEQUENCE (sequence.uc on the router) it runs
# a dry run: a copy of the plugin whose commands are stand-ins that log
# their arguments (sysupgrade -r extracts into a scratch directory, reboot
# and firstboot do nothing), through upload, check, restore and factory
# reset. Run it against the dev container or a test router only.
#
# Needs curl, jq, python3 (archives.py makes the archives) and base64,
# and the `limited`, `viewer` and `noaccess` logins system.sh describes;
# the root password in PASSWORD, empty by default.

set -eu
URL=${1:?usage: $0 URL}/ubus
PASSWORD=${PASSWORD:-}
ANON=00000000000000000000000000000000
HERE=$(cd "$(dirname "$0")" && pwd)
fails=0

# call SID OBJECT METHOD [JSON]: REPLY holds the reply (@FILE: the JSON
# is in FILE)
call() {
	args=${4:-}
	[ -n "$args" ] || args='{}'
	if [ "${args#@}" != "$args" ]; then
		REPLY=$( (printf '%s' "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"call\",\"params\":[\"$1\",\"$2\",\"$3\","; cat "${args#@}"; printf ']}') |
			curl -s "$URL" -H 'Content-Type: application/json' --data-binary @-)
	else
		REPLY=$(printf '%s' "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"call\",\"params\":[\"$1\",\"$2\",\"$3\",$args]}" |
			curl -s "$URL" -H 'Content-Type: application/json' --data-binary @-)
	fi
	printf '  %-28s %s\n' "$2.$3" "$(printf '%s' "$REPLY" | tr '\n' ' ' | cut -c1-110)" >&2
}

check() {
	if printf '%s' "$REPLY" | jq -e "$2" >/dev/null 2>&1; then
		echo "ok   $1"
	else
		echo "FAIL $1: $(printf '%s' "$REPLY" | cut -c1-300)"
		fails=$((fails + 1))
	fi
}

expect() {
	if eval "$2"; then echo "ok   $1"; else echo "FAIL $1"; fails=$((fails + 1)); fi
}

login() {
	call $ANON session login "$(jq -nc --arg u "$1" --arg p "$PASSWORD" '{username: $u, password: $p}')"
	printf '%s' "$REPLY" | jq -r '.result[1].ubus_rpc_session // "null"'
}

TMP=$(mktemp -d)
# /etc/sysupgrade.conf is kept and put back however the run ends
[ -z "${ROUTER_SH:-}" ] || $ROUTER_SH 'rm -f /tmp/sewr-backup-keep; cp -a /etc/sysupgrade.conf /tmp/sewr-backup-keep 2>/dev/null || true'
cleanup() {
	rm -rf "$TMP"
	[ -z "${ROUTER_SH:-}" ] || $ROUTER_SH 'if [ -e /tmp/sewr-backup-keep ]; then mv /tmp/sewr-backup-keep /etc/sysupgrade.conf; fi; rm -rf /tmp/sewr-dry /tmp/sewr-test-lnd; rm -f /root/sewr-test-ln /root/sewr-test-late'
}
trap 'st=$?; cleanup; exit $st' EXIT
trap 'exit 130' INT TERM HUP
python3 "$HERE/archives.py" "$TMP/archives"
CHUNK=36864

# upload SID FILE: in chunks; UP holds the id (empty if refused), REPLY
# the last reply
upload() {
	size=$(wc -c < "$2")
	off=0 UP=
	while [ $off -lt "$size" ]; do
		data=$(dd if="$2" bs=$CHUNK skip=$((off / CHUNK)) count=1 2>/dev/null | base64 | tr -d '\n')
		if [ $off = 0 ]; then a="{\"offset\":0,\"size\":$size,\"data\":\"$data\"}"; else a="{\"id\":\"$UP\",\"offset\":$off,\"data\":\"$data\"}"; fi
		printf '%s' "$a" > "$TMP/chunk.json"
		call "$1" sewr-backup upload "@$TMP/chunk.json" 2>/dev/null
		UP=$(printf '%s' "$REPLY" | jq -r '.result[1].id // empty')
		[ -n "$UP" ] || return 0
		off=$((off + CHUNK))
	done
	printf '  %-28s %s\n' "upload ${2##*/}" "$(printf '%s' "$REPLY" | cut -c1-110)" >&2
}

S=$(login limited)
S2=$(login limited)
V=$(login viewer)
N=$(login noaccess)
X=$(login secrets)
WT=$(login watcher)
[ "$S" != null ] && [ "$V" != null ] && [ "$N" != null ] && [ "$X" != null ] && [ "$WT" != null ] || { echo "can't log in as limited, viewer, noaccess, secrets and watcher, see plugin.sh" >&2; exit 1; }

W=/var/run/rpcd/sewr-backup

echo "== the ACL: state read, backups private, the rest write"
for m in reset_info upload_info package_list flash_list; do
	call "$V" sewr-backup $m; check "$m: read sewr*: granted" '.result[0] == 0'
	call "$N" sewr-backup $m; check "$m: a login without sewr-backup: denied" '.error.code == -32002'
	call $ANON sewr-backup $m; check "$m: not signed in: denied" '.error.code == -32002'
done
for m in backup keep flash_read; do
	call "$V" sewr-backup $m; check "$m: read sewr* alone: denied (private-sewr-secret-backup)" '.error.code == -32002'
	call "$WT" sewr-backup $m; check "$m: read private-sewr-watch*: denied" '.error.code == -32002'
	call "$N" sewr-backup $m; check "$m: a login without private-sewr-secret-backup: denied" '.error.code == -32002'
	call $ANON sewr-backup $m; check "$m: not signed in: denied" '.error.code == -32002'
done
call "$X" sewr-backup keep; check 'keep: read private-sewr-secret*: granted' '.result[0] == 0'
call "$X" sewr-backup flash_read '{"index":0,"offset":0}'; check 'flash_read: read private-sewr-secret*: granted (no such partition here: NOT_FOUND)' '.result[0] == 0 or .result == [4]'
call "$X" sewr-backup set_keep '{"text":"","version":""}'; check 'set_keep: read private-sewr-secret*: denied' '.error.code == -32002'
call "$X" sewr-backup restore '{"id":"x"}'; check 'restore: read private-sewr-secret*: denied' '.error.code == -32002'
call "$V" sewr-backup upload '{"offset":0,"data":"H4sI"}'; check 'upload: a read-only login: denied' '.error.code == -32002'
call "$V" sewr-backup forget_package_list; check 'forget_package_list: a read-only login: denied (write)' '.error.code == -32002'
call "$X" sewr-backup forget_package_list; check 'forget_package_list: read private-sewr-secret*: denied' '.error.code == -32002'
call "$V" sewr-backup restore '{"id":"x"}'; check 'restore: a read-only login: denied' '.error.code == -32002'
call "$V" sewr-backup factory_reset '{"hostname":"x"}'; check 'factory_reset: a read-only login: denied' '.error.code == -32002'
call "$V" sewr-backup set_keep '{"text":"","version":""}'; check 'set_keep: a read-only login: denied' '.error.code == -32002'
call "$S" file exec '{"command":"/sbin/sysupgrade","params":["-b","/tmp/x"]}'; check 'no file exec for the page' '.error.code == -32002'
call "$S" file read "{\"path\":\"$W/backup.tar.gz\"}"; check 'no file read of the backup' '.error.code == -32002 or .result[0] == 6'
call "$S" sewr-backup reset_info; check 'reset_info: supported and the host name' '.result[0] == 0 and (.result[1].supported | type) == "boolean" and (.result[1].hostname | length) > 0'
SUPPORTED=$(printf '%s' "$REPLY" | jq -r '.result[1].supported')
HOST=$(printf '%s' "$REPLY" | jq -r '.result[1].hostname')

echo "== a backup"
call "$S" sewr-backup backup
check 'backup: an id, its size and the files in it, all under etc/' '.result[0] == 0 and (.result[1].id | test("^[0-9a-f]{32}$")) and .result[1].size > 0 and (.result[1].files | length) > 3 and all(.result[1].files[]; .path | startswith("etc/"))'
check '... with the configuration in it' '[.result[1].files[].path] | index("etc/config/network") != null'
ID=$(printf '%s' "$REPLY" | jq -r '.result[1].id')
SIZE=$(printf '%s' "$REPLY" | jq -r '.result[1].size')
COUNT=$(printf '%s' "$REPLY" | jq -r '.result[1].files | length')
if [ -n "${ROUTER_SH:-}" ]; then
	expect 'its directory: root only (drwx------)' '[ "$($ROUTER_SH "ls -ld $W" | cut -c1-10)" = drwx------ ]'
	expect 'the file: 0600' '[ "$($ROUTER_SH "ls -l $W/backup.tar.gz" | cut -c1-10)" = -rw------- ]'
fi
call "$S2" sewr-backup backup_read "{\"id\":\"$ID\",\"offset\":0}"; check 'another session: NOT_FOUND' '.result == [4]'
call "$S" sewr-backup backup_read "{\"id\":\"x$ID\",\"offset\":0}"; check 'another id: NOT_FOUND' '.result == [4]'
call "$S" sewr-backup backup_read "{\"id\":\"$ID\",\"offset\":-1}"; check 'a negative offset: INVALID_ARGUMENT' '.result == [2]'
call "$S" sewr-backup backup_read "{\"id\":\"$ID\",\"offset\":\"0\"}"; check 'an offset that is not a number: INVALID_ARGUMENT' '.result == [2]'
call "$S" sewr-backup backup_read "{\"id\":\"$ID\",\"offset\":0,\"path\":\"/etc/shadow\"}"; check 'an argument it does not take: INVALID_ARGUMENT' '.result == [2]'
off=0
: > "$TMP/backup.tar.gz"
while :; do
	call "$S" sewr-backup backup_read "{\"id\":\"$ID\",\"offset\":$off}" 2>/dev/null
	[ "$(printf '%s' "$REPLY" | jq -r '.result[0]')" = 0 ] || break
	printf '%s' "$REPLY" | jq -r '.result[1].data' | base64 -d >> "$TMP/backup.tar.gz"
	[ "$(printf '%s' "$REPLY" | jq -r ".result[1] | .next > $off and .offset == $off and .size == $SIZE and .end == (.next == .size)")" = true ] || { echo "FAIL backup_read at $off: not { data, offset, next, size, end }"; fails=$((fails + 1)); break; }
	off=$(printf '%s' "$REPLY" | jq -r '.result[1].next')
	[ "$(printf '%s' "$REPLY" | jq -r '.result[1].end')" = true ] && break
done
expect "downloaded whole ($SIZE bytes)" '[ "$(wc -c < "$TMP/backup.tar.gz")" -eq "$SIZE" ]'
expect "... a gzip tar of the $COUNT files listed" '[ "$(tar -tzf "$TMP/backup.tar.gz" | wc -l)" -eq "$COUNT" ]'
call "$S" sewr-backup backup_read "{\"id\":\"$ID\",\"offset\":0}"; check 'read to the end: gone from the router' '.result == [4]'
[ -z "${ROUTER_SH:-}" ] || expect '... no backup file left' '! $ROUTER_SH "ls $W/backup.tar.gz" 2>/dev/null'
# a download stopped before its end (here before its first chunk: a
# backup here may be one chunk): its backup removed at once
call "$S" sewr-backup backup; ID=$(printf '%s' "$REPLY" | jq -r '.result[1].id')
check 'another backup' '.result[0] == 0'
call "$S2" sewr-backup backup; check "another session's backup while this one is unread: refused, busy (session)" '.result[1] == {refused: "busy", what: "session"}'
call "$S" sewr-backup backup; check 'the same session: its own replaced' '.result[0] == 0 and .result[1].id != "'"$ID"'"'
ID=$(printf '%s' "$REPLY" | jq -r '.result[1].id')
call "$V" sewr-backup backup_discard "{\"id\":\"$ID\"}"; check 'backup_discard: a read-only login: denied' '.error.code == -32002'
call "$S2" sewr-backup backup_discard "{\"id\":\"$ID\"}"; check 'backup_discard: another session: NOT_FOUND' '.result == [4]'
call "$S" sewr-backup backup_discard "{\"id\":\"x$ID\"}"; check 'backup_discard: another id: NOT_FOUND' '.result == [4]'
call "$S" sewr-backup backup_discard "{\"id\":\"$ID\"}"; check 'backup_discard: its own: discarded' '.result[1] == {discarded: true}'
call "$S" sewr-backup backup_read "{\"id\":\"$ID\",\"offset\":0}"; check '... gone from the router' '.result == [4]'
[ -z "${ROUTER_SH:-}" ] || expect '... no backup file left' '! $ROUTER_SH "ls $W/backup.tar.gz" 2>/dev/null'

echo "== a backup with the installed packages' list (sysupgrade -k)"
call "$S" sewr-backup backup '{"packages":"yes"}'; check 'packages not a boolean: INVALID_ARGUMENT' '.result == [2]'
call "$S" sewr-backup backup '{"packages":true}'
check 'backup with packages: the list in it, under etc/backup' '.result[0] == 0 and ([.result[1].files[].path] | index("etc/backup/installed_packages.txt") != null) and .result[1].outside == []'
ID=$(printf '%s' "$REPLY" | jq -r '.result[1].id')
SIZE=$(printf '%s' "$REPLY" | jq -r '.result[1].size')
off=0
: > "$TMP/backup-k.tar.gz"
while :; do
	call "$S" sewr-backup backup_read "{\"id\":\"$ID\",\"offset\":$off}" 2>/dev/null
	[ "$(printf '%s' "$REPLY" | jq -r '.result[0]')" = 0 ] || break
	printf '%s' "$REPLY" | jq -r '.result[1].data' | base64 -d >> "$TMP/backup-k.tar.gz"
	off=$(printf '%s' "$REPLY" | jq -r '.result[1].next')
	[ "$(printf '%s' "$REPLY" | jq -r '.result[1].end')" = true ] && break
done
expect "... downloaded whole ($SIZE bytes)" '[ "$(wc -c < "$TMP/backup-k.tar.gz")" -eq "$SIZE" ]'
tar -xzOf "$TMP/backup-k.tar.gz" etc/backup/installed_packages.txt > "$TMP/pkgs.txt" 2>/dev/null || :
expect '... a line per package: a name, a tab and rom, overlay or unknown' '[ -s "$TMP/pkgs.txt" ] && ! grep -v -q -E "^[A-Za-z0-9][A-Za-z0-9._+-]*	(rom|overlay|unknown)\$" "$TMP/pkgs.txt"'
[ -z "${ROUTER_SH:-}" ] || expect '... as many as /lib/apk/packages has lists' '[ "$(grep -c . "$TMP/pkgs.txt")" -eq "$($ROUTER_SH "ls /lib/apk/packages | grep -c [.]list\$")" ]'
call "$S" sewr-backup package_list; check 'package_list: none here, or a list' '.result[1].exists == false or (.result[1].packages | type) == "array"'
call "$S" sewr-backup flash_list; check 'flash_list: the partitions (a container has none)' '.result[0] == 0 and (.result[1].partitions | type) == "array"'
PARTS=$(printf '%s' "$REPLY" | jq -r '.result[1].partitions | length')
call "$X" sewr-backup flash_read '{"index":99,"offset":0}'; check 'flash_read: no such partition: NOT_FOUND' '.result == [4]'
call "$X" sewr-backup flash_read '{"index":-1,"offset":0}'; check 'flash_read: a negative index: INVALID_ARGUMENT' '.result == [2]'
call "$X" sewr-backup flash_read '{"index":"/dev/sda","offset":0}'; check 'flash_read: an index that is not a number: INVALID_ARGUMENT' '.result == [2]'
if [ "$PARTS" -gt 0 ]; then
	# a router with raw flash: the first readable partition's first chunk
	I=$(printf '%s' "$REPLY" | jq -r '[.result[1].partitions[] | select(.readable)][0].index // empty')
	[ -z "$I" ] || { call "$X" sewr-backup flash_read "{\"index\":$I,\"offset\":0}"; check "flash_read mtd$I: its first chunk" '.result[0] == 0 and .result[1].offset == 0 and .result[1].next > 0'; }
fi

echo "== uploading: refused chunks"
call "$S" sewr-backup upload '{"offset":0,"size":3,"data":"!!!!"}'; check 'not base64: INVALID_ARGUMENT' '.result == [2]'
call "$S" sewr-backup upload '{"offset":0,"size":3,"data":""}'; check 'empty: INVALID_ARGUMENT' '.result == [2]'
call "$S" sewr-backup upload '{"offset":0,"size":6,"data":"H4sI\nAAAA"}'; check 'a line break in it: INVALID_ARGUMENT' '.result == [2]'
call "$S" sewr-backup upload '{"offset":-1,"size":3,"data":"H4sI"}'; check 'a negative offset: INVALID_ARGUMENT' '.result == [2]'
call "$S" sewr-backup upload '{"offset":0,"data":"H4sI"}'; check 'a first chunk without size: INVALID_ARGUMENT' '.result == [2]'
call "$S" sewr-backup upload '{"offset":0,"size":2,"data":"H4sI"}'; check 'a first chunk past its size: INVALID_ARGUMENT' '.result == [2]'
call "$S" sewr-backup upload '{"offset":0,"size":2097153,"data":"H4sI"}'; check 'a size over 2 MiB: refused at once, too_big' '.result[1] == {refused: "too_big", max: 2097152}'
call "$S" sewr-backup upload_info; check 'upload_info: the limits, no upload' '.result[1] == {max: 2097152, chunk: 36864, idle: 300}'
if [ -n "${ROUTER_SH:-}" ]; then
	# without a session (the ubus command on the router) an upload can't start
	OUT=$($ROUTER_SH 'ubus call sewr-backup upload "{\"offset\":0,\"size\":3,\"data\":\"H4sI\"}" 2>&1 || :')
	expect 'no session (the ubus command): INVALID_ARGUMENT' 'printf "%s" "$OUT" | grep -q "(Invalid argument)"'
fi
head -c $((CHUNK + 3)) /dev/zero | base64 | tr -d '\n' | { printf '{"offset":0,"size":%d,"data":"' $((CHUNK + 3)); cat; printf '"}'; } > "$TMP/chunk.json"
call "$S" sewr-backup upload "@$TMP/chunk.json"
check "a chunk over $CHUNK bytes: INVALID_ARGUMENT" '.result == [2]'
call "$S" sewr-backup upload '{"offset":3,"data":"H4sI"}'; check 'not the start, no upload: NOT_FOUND' '.result == [4]'
call "$S" sewr-backup upload '{"offset":0,"size":3,"data":"H4sI","path":"/etc/shadow"}'; check 'an argument it does not take: INVALID_ARGUMENT' '.result == [2]'
call "$S" sewr-backup upload '{"offset":0,"size":7,"data":"H4sIAA=="}'; check 'a first chunk: an id, 4 received' '.result[1].received == 4 and .result[1].max == 2097152 and (.result[1].id | test("^[0-9a-f]{32}$"))'
U=$(printf '%s' "$REPLY" | jq -r '.result[1].id')
call "$S" sewr-backup upload_info; check "upload_info: the caller's upload, not checked" ".result[1].upload == {id: \"$U\", received: 4, size: 7, checked: false}"
call "$S2" sewr-backup upload_info; check 'upload_info for another session: there is one and its bytes, not its id' '.result[1].other_upload == {received: 4} and (.result[1].upload == null)'
call "$S" sewr-backup check_upload "{\"id\":\"$U\"}"; check 'checking it before it is whole: refused, incomplete' '.result[1] == {refused: "incomplete", received: 4, size: 7}'
call "$S" sewr-backup upload "{\"id\":\"$U\",\"offset\":4,\"data\":\"AAAAAA==\"}"; check 'a chunk past its size: INVALID_ARGUMENT' '.result == [2]'
call "$S" sewr-backup upload "{\"id\":\"$U\",\"offset\":2,\"data\":\"AAAA\"}"; check 'not at its end: INVALID_ARGUMENT' '.result == [2]'
call "$S2" sewr-backup upload "{\"id\":\"$U\",\"offset\":4,\"data\":\"AAA=\"}"; check 'another session adding to it: NOT_FOUND' '.result == [4]'
call "$S2" sewr-backup check_upload "{\"id\":\"$U\"}"; check 'another session checking it: NOT_FOUND' '.result == [4]'
call "$S2" sewr-backup restore "{\"id\":\"$U\",\"hostname\":\"$HOST\"}"; check 'another session restoring it: NOT_FOUND' '.result == [4]'
call "$V" sewr-backup discard "{\"id\":\"$U\"}"; check 'discard: a read-only login: denied' '.error.code == -32002'
call "$S2" sewr-backup discard "{\"id\":\"$U\"}"; check 'another session discarding it: NOT_FOUND' '.result == [4]'
call "$S" sewr-backup discard "{\"id\":\"$U\"}"; check 'discarded by its session (a cancelled upload)' '.result[1] == {discarded: true}'
[ -z "${ROUTER_SH:-}" ] || expect '... no file left' '[ -z "$($ROUTER_SH "ls -A $W")" ]'
call "$S" sewr-backup check_upload "{\"id\":\"$U\"}"; check '... gone' '.result == [4]'
call "$S" sewr-backup check_upload '{"id":"../../etc/shadow"}'; check 'an id that is a path: NOT_FOUND' '.result == [4]'
call "$S" sewr-backup restore '{"id":""}'; check 'restore without an id or a name: INVALID_ARGUMENT' '.result == [2]'

echo "== uploading: too big"
upload "$S" "$TMP/archives/big.tgz"
check 'over 2 MiB: refused, too_big, and gone' '.result[1] == {refused: "too_big", max: 2097152}'
[ -z "${ROUTER_SH:-}" ] || expect '... no file left' '[ -z "$($ROUTER_SH "ls -A $W")" ]'

echo "== checking archives"
upload "$S" "$TMP/archives/valid.tgz"
call "$S" sewr-backup check_upload "{\"id\":\"$UP\"}"
check 'a backup: valid, its entries listed' '.result[1].valid == true and .result[1].rejected == [] and ([.result[1].files[].path] == ["etc/config", "etc/config/sewr-test", "etc/sewr-test.d/script.sh", "etc/sewr-test-link", "etc/sewr-test-dot"])'
check '... a symlink with its target' '.result[1].files[3] == {path: "etc/sewr-test-link", type: "symlink", size: 0, target: "/tmp/sewr-test-target"}'
upload "$S" "$TMP/backup.tar.gz"
call "$S" sewr-backup check_upload "{\"id\":\"$UP\"}"; check 'the backup made above: valid' ".result[1].valid == true and (.result[1].files | length) == $COUNT"

# refused ARCHIVE JQ: uploaded, checked; restoring it is refused too
refused() {
	upload "$S" "$TMP/archives/$1"
	call "$S" sewr-backup check_upload "{\"id\":\"$UP\"}"
	check "$1: refused ($2)" ".result[0] == 0 and .result[1].valid != true and ($2)"
	# restore only what the check refused: one the plugin would take is
	# never sent to restore here (that would restore it and reboot)
	if printf '%s' "$REPLY" | jq -e '.result[0] == 0 and (.result[1].valid // false) == false' >/dev/null 2>&1; then
		call "$S" sewr-backup restore "{\"id\":\"$UP\",\"hostname\":\"$HOST\"}"
		check "$1: restore refused (unchecked), nothing run" '.result[1] == {refused: "unchecked"}'
	else
		echo "FAIL $1: the check took it; restore not tried"
		fails=$((fails + 1))
	fi
}
refused absolute.tgz '.result[1].rejected[0] == {path: "/…", why: "absolute"}'
refused dotdot.tgz '.result[1].rejected[0] == {path: "../../…", why: "dotdot"}'
refused dotdot-inner.tgz '.result[1].rejected[0].why == "dotdot"'
# listed ARCHIVE JQ: uploaded, checked valid with files outside /etc
# (JQ), and discarded: never restored here (restore with outside: true
# would write them; the dry run below does, into a scratch directory)
listed() {
	upload "$S" "$TMP/archives/$1"
	call "$S" sewr-backup check_upload "{\"id\":\"$UP\"}"
	check "$1: valid, files outside /etc listed ($2)" ".result[0] == 0 and .result[1].valid == true and .result[1].rejected == [] and ($2)"
	call "$S" sewr-backup discard "{\"id\":\"$UP\"}" 2>/dev/null
}
listed outside.tgz '.result[1].outside == [{path: "usr/bin/sewr-test-outside", exists: false}] and .result[1].kept == []'
listed etcfoo.tgz '.result[1].outside == [{path: "etcfoo/x", exists: false}]'
listed outsidepkg.tgz '.result[1].outside == [{path: "lib/functions.sh", exists: true, package: "base-files"}, {path: "root/sewr-test-new", exists: false}]'
refused volatile.tgz '.result[1].rejected == [{path: "tmp/sewr-test-tmp", why: "volatile"}, {path: "proc/sysrq-trigger", why: "volatile"}, {path: "var/run/sewr-test-var", why: "volatile"}, {path: "dev//sewr-test-dev", why: "volatile"}] and .result[1].outside == []'
refused outdir.tgz '.result[1].rejected == [{path: "usr", why: "outside_etc"}]'
refused symlink-samename.tgz '.result[1].rejected == [{path: "etc/sewr-same", why: "under_symlink"}]'
refused symlink-samename-file.tgz '.result[1].rejected == [{path: "etc//sewr-same", why: "under_symlink"}]'
refused symlink-repeat.tgz '.result[1].rejected == [{path: "etc/sewr-same", why: "under_symlink"}]'
refused isdir.tgz '.result[1].rejected == [{path: "etc/config", why: "is_directory"}, {path: "usr/bin", why: "is_directory"}]'
refused symlink-earlier-dir.tgz '.result[1].rejected == [{path: "etc/sewr-a", why: "is_directory"}] and [.result[1].files[].path] == ["etc/sewr-a", "etc/sewr-a/f", "etc/sewr-after"]'
refused file-earlier-dir.tgz '.result[1].rejected == [{path: "etc/sewr-e", why: "is_directory"}] and [.result[1].files[].path] == ["etc/sewr-e"]'
refused symlink-earlier-file.tgz '.result[1].rejected == [{path: "etc/sewr-b", why: "is_directory"}]'
refused file-earlier-parent.tgz '.result[1].rejected == [{path: "etc/sewr-c", why: "is_directory"}] and [.result[1].files[].path] == ["etc/sewr-c/d/f", "etc/sewr-after"]'
refused under-router-file.tgz '.result[1].rejected == [{path: "etc/passwd/sewr-x", why: "not_directory"}] and [.result[1].files[].path] == ["etc/sewr-before", "etc/sewr-after"]'
refused under-earlier-file.tgz '.result[1].rejected == [{path: "etc/sewr-f/g/h", why: "not_directory"}] and [.result[1].files[].path] == ["etc/sewr-f", "etc/sewr-after"]'
refused dir-at-earlier-file.tgz '.result[1].rejected == [{path: "etc/sewr-f", why: "not_directory"}] and [.result[1].files[].path] == ["etc/sewr-f", "etc/sewr-after"]'
# the accounts' files are only checked for a flash (sewr-firmware's check_config)
upload "$S" "$TMP/archives/accounts.tgz"
call "$S" sewr-backup check_upload "{\"id\":\"$UP\"}"; check 'accounts.tgz: a restore takes a symlink at etc/passwd (only a flash refuses it)' '.result[1].valid == true and .result[1].rejected == []'
call "$S" sewr-backup discard "{\"id\":\"$UP\"}" 2>/dev/null
refused leftout.tgz '.result[1].rejected == [{path: "overlay/upper/etc/sewr-x", why: "left_out"}, {path: "lib/apk/db/installed", why: "left_out"}, {path: "lib/apk/packages/sewr-x.list", why: "left_out"}, {path: "usr/lib/opkg/status", why: "left_out"}, {path: "usr/lib/opkg/info/sewr-x.control", why: "left_out"}, {path: "overlay", why: "left_out"}]'
if [ -n "${ROUTER_SH:-}" ]; then
	# the router's own symlink leads /root/sewr-test-ln into /tmp: refused (cleanup removes it)
	$ROUTER_SH 'mkdir -p /tmp/sewr-test-lnd && ln -sfn /tmp/sewr-test-lnd /root/sewr-test-ln'
	refused livelink.tgz '.result[1].rejected == [{path: "root/sewr-test-ln/x", why: "volatile"}]'
	$ROUTER_SH 'rm -f /root/sewr-test-ln; rm -rf /tmp/sewr-test-lnd'
	# a router symlink that leads nowhere: the archive may make the target first
	$ROUTER_SH 'ln -sfn /root/sewr-test-nowhere /root/sewr-test-ln'
	refused livelink.tgz '.result[1].rejected == [{path: "root/sewr-test-ln/x", why: "dead_link"}]'
	$ROUTER_SH 'rm -f /root/sewr-test-ln'
fi
refused symlink-escape.tgz '.result[1].rejected == [{path: "etc/sewr-esc/sewr-test-through-link", why: "under_symlink"}]'
refused symlink-escape-dots.tgz '.result[1].rejected == [{path: "etc//sewr-esc/./sewr-test-through-link", why: "under_symlink"}]'
refused symlink-slash.tgz '.result[1].rejected == [{path: "etc/sewr-esc/sewr-test-through-link", why: "under_symlink"}]'
refused hardlink.tgz '.result[1].rejected[0].why == "hard_link"'
# a name with " -> " in it, paired with tar -t's name, is a name like any
# other: listed, never restored here
upload "$S" "$TMP/archives/arrow.tgz"
call "$S" sewr-backup check_upload "{\"id\":\"$UP\"}"; check 'a name with " -> ": read as the name it is' '[.result[1].files[].path] == ["etc/ok", "etc/a -> b"]'
refused fifo.tgz '.result[1].rejected == [{path: "etc/sewr-fifo", why: "special"}]'
refused device.tgz '.result[1].rejected == [{path: "etc/sewr-dev", why: "special"}]'
refused setuid.tgz '.result[1].rejected == [{path: "etc/sewr-suid", why: "setuid"}]'
refused plain.tar '.result[1].invalid == "not_gzip"'
refused text.gz '.result[1].invalid == "not_tar" and (.result[1].detail | length) > 0'
refused empty.tgz '.result[1].invalid == "empty"'
# tar -tv lines are read against tar -t's names: an owner name with spaces
# can't move where the name starts, a name with a line break can't make up
# lines
listed owner.tgz '.result[1].outside == [{path: "rvwout/evil", exists: false}]'
refused newline.tgz '.result[1].invalid == "unreadable_entry"'
# a hard link whose target ends like a file's line: two readings, refused
refused hardlink-head.tgz '.result[1].invalid == "unreadable_entry"'
# restore takes the router's name (refused archives only: nothing could run)
upload "$S" "$TMP/archives/absolute.tgz"
call "$S" sewr-backup check_upload "{\"id\":\"$UP\"}"
call "$S" sewr-backup restore "{\"id\":\"$UP\"}"; check 'restore without the router'"'"'s name: INVALID_ARGUMENT' '.result == [2]'
call "$S" sewr-backup restore "$(jq -nc --arg i "$UP" --arg h "x$HOST" '{id: $i, hostname: $h}')"; check 'restore with another name: refused, hostname' '.result == [0, {refused: "hostname"}]'
if [ -n "${ROUTER_SH:-}" ]; then
	expect 'nothing of the refused archives was written' '[ "$($ROUTER_SH "ls -d /etc/sewr-* /tmp/sewr-test-* /usr/bin/sewr-test-* /tmp/sewr-esc /root/sewr-test-* /etcfoo /rvwout /var/run/sewr-test-* 2>/dev/null | grep -vx /etc/sewr-dev-unavailable | wc -l")" = 0 ]'
	expect '... nor /lib/functions.sh changed' '! $ROUTER_SH "grep -q \"sewr test\" /lib/functions.sh"'
fi

echo "== factory reset (never run here)"
call "$S" sewr-backup factory_reset '{"hostname":""}'; check 'no name: INVALID_ARGUMENT' '.result == [2]'
call "$S" sewr-backup factory_reset '{"hostname":["x"]}'; check 'not a string: INVALID_ARGUMENT' '.result == [2]'
call "$S" sewr-backup factory_reset "$(jq -nc --arg h "x$HOST" '{hostname: $h}')"; check 'another name: refused, hostname (or NOT_SUPPORTED: no overlay here)' '.result == [0, {refused: "hostname"}] or .result == [8]'
if [ "$SUPPORTED" = false ]; then
	call "$S" sewr-backup factory_reset "$(jq -nc --arg h "$HOST" '{hostname: $h}')"; check 'no overlay here: NOT_SUPPORTED, even with the right name' '.result == [8]'
fi

echo "== /etc/sysupgrade.conf"
call "$S" sewr-backup keep; check 'keep: text, version and max' '.result[0] == 0 and (.result[1].text | type) == "string" and (.result[1].version | test("^[0-9]+-[0-9a-f]{8}$")) and .result[1].max == 16384'
KEEP=$(printf '%s' "$REPLY" | jq -c '.result[1].text')
KV=$(printf '%s' "$REPLY" | jq -r '.result[1].version')
call "$S" sewr-backup set_keep '{"text":"/etc/x\n","version":"0-00000000"}'; check 'an old version: refused, conflict, nothing written' '.result[1] == {refused: "conflict"}'
for l in '"etc/x"' '" /etc/x"' '"/etc/a b"' '"/etc -exec rm -rf / ;"' '"/etc/../root"' '"/etc/x\t"' '"/etc/x\r"' '"-delete"' '"/etc/ok\n/etc/z w"' '"/etc/z w\u0000/etc/ok"' \
	'"/"' '"/*"' '"/*/x"' '"/p*/x"' '"/proc/net"' '"/sys"' '"/dev/null"' '"/tmp/x"' '"/var/run/x"' \
	'"/./proc/kcore"' '"/./tmp"' '"/."' '"/etc//x"' '"/etc/./x"' '"//tmp/x"'; do
	call "$S" sewr-backup set_keep "$(jq -nc --argjson k "$KEEP" --argjson l "$l" --arg v "$KV" '{text: ($k + $l + "\n"), version: $v}')"
	check "line $l: refused" '.result[1].refused == "invalid_line" and .result[1].line > 0'
done
call "$S" sewr-backup set_keep "$(jq -nc --argjson k "$KEEP" --arg v "$KV" '{text: ($k + "# sewr test\n/etc/sewr-test-keep\n/etc/*.sewr-test"), version: $v}')"
check 'a comment, a path and a glob: written' '.result[1].changed == true'
KV2=$(printf '%s' "$REPLY" | jq -r '.result[1].version')
call "$S" sewr-backup keep; check '... with a line break added at the end' ".result[1].text == ($KEEP + \"# sewr test\n/etc/sewr-test-keep\n/etc/*.sewr-test\n\") and .result[1].version == \"$KV2\""
if [ -n "${ROUTER_SH:-}" ]; then
	expect '... mode 0644, no temporary file left' '[ "$($ROUTER_SH "ls -l /etc/sysupgrade.conf | cut -c1-10; ls -A /etc | grep -c -x -F .sysupgrade.conf.sewr || true" | tr "\n" " ")" = "-rw-r--r-- 0 " ]'
	# a line the file has already is kept, even one a new line couldn't be
	$ROUTER_SH "printf '%s\n' '/etc/a b' >> /etc/sysupgrade.conf"
	call "$S" sewr-backup keep; KV2=$(printf '%s' "$REPLY" | jq -r '.result[1].version'); T=$(printf '%s' "$REPLY" | jq -c '.result[1].text')
	call "$S" sewr-backup set_keep "$(jq -nc --argjson t "$T" --arg v "$KV2" '{text: ($t + "/etc/more\n"), version: $v}')"
	check 'a line the file had already: kept' '.result[1].changed == true'
	KV2=$(printf '%s' "$REPLY" | jq -r '.result[1].version')
fi
# KEEP_MAX (16 KiB) counts the line break added at the end
FULL=$(jq -nc '[range(256)] | map("#" + ("x" * 62) + "\n") | add')
call "$S" sewr-backup set_keep "$(jq -nc --argjson t "$FULL" --arg v "$KV2" '{text: ($t + "#"), version: $v}')"
check 'over 16 KiB with the line break added: INVALID_ARGUMENT' '.result == [2]'
call "$S" sewr-backup set_keep "$(jq -nc --argjson t "$FULL" --arg v "$KV2" '{text: (($t | rtrimstr("\n")) + "x"), version: $v}')"
check '16 KiB without a line break (one more when written): INVALID_ARGUMENT' '.result == [2]'
call "$S" sewr-backup set_keep "$(jq -nc --argjson t "$FULL" --arg v "$KV2" '{text: ($t | rtrimstr("\n")), version: $v}')"
check '16 KiB with the line break added: written' '.result[1].changed == true'
KV2=$(printf '%s' "$REPLY" | jq -r '.result[1].version')
call "$S" sewr-backup keep; check '... and read back' ".result[1].text == $FULL and .result[1].version == \"$KV2\""
if [ -n "${ROUTER_SH:-}" ]; then
	# a byte over, as an older plugin wrote it: still read, and written over
	$ROUTER_SH "printf '#' >> /etc/sysupgrade.conf"
	call "$S" sewr-backup keep; check 'a file a byte over 16 KiB: still read' '.result[0] == 0 and (.result[1].text | length) == 16385'
	KV2=$(printf '%s' "$REPLY" | jq -r '.result[1].version')
	# two bytes over: refused, not an empty list (and not UNKNOWN_ERROR)
	$ROUTER_SH "cp /etc/sysupgrade.conf /tmp/sewr-keep-over; printf '#' >> /etc/sysupgrade.conf"
	call "$S" sewr-backup keep; check 'a file two bytes over: refused, unreadable, with max' '.result == [0, {"refused": "unreadable", "max": 16384}]'
	$ROUTER_SH "mv /tmp/sewr-keep-over /etc/sysupgrade.conf"
fi
call "$S" sewr-backup set_keep "$(jq -nc --argjson k "$KEEP" --arg v "$KV2" '{text: $k, version: $v}')"; check 'put back as it was' '.result[1].changed == true'
call "$S" sewr-backup keep; check '... and it is' ".result[1].text == $KEEP"
if [ -n "${ROUTER_SH:-}" ]; then
	# the router's own /etc/sysupgrade.conf lets a file outside /etc in
	# (only checked: an archive the check takes is never restored here)
	# put back however the run ends (cleanup restores the whole file too)
	trap 'st=$?; $ROUTER_SH "sed -i /sewr-test-outside/d /etc/sysupgrade.conf"; cleanup; exit $st' EXIT
	$ROUTER_SH "printf '%s\n' /usr/bin/sewr-test-outside >> /etc/sysupgrade.conf"
	upload "$S" "$TMP/archives/outside.tgz"
	call "$S" sewr-backup check_upload "{\"id\":\"$UP\"}"
	check 'outside.tgz with its file in /etc/sysupgrade.conf: valid, listed in kept, not outside' '.result[1].valid == true and .result[1].rejected == [] and .result[1].kept == ["usr/bin/sewr-test-outside"] and .result[1].outside == []'
	call "$S" sewr-backup discard "{\"id\":\"$UP\"}"; check '... discarded, never restored' '.result[1] == {discarded: true}'
	$ROUTER_SH "sed -i '/sewr-test-outside/d' /etc/sysupgrade.conf"
	trap 'st=$?; cleanup; exit $st' EXIT
fi

if [ -n "${ROUTER_SH:-}" ] && [ -n "${SEQUENCE:-}" ]; then
	echo "== dry run: restore and reset with stand-in commands"
	D=/tmp/sewr-dry
	VALID=$(base64 < "$TMP/archives/valid.tgz" | tr -d '\n') VALID_SIZE=$(wc -c < "$TMP/archives/valid.tgz")
	ABS=$(base64 < "$TMP/archives/absolute.tgz" | tr -d '\n') ABS_SIZE=$(wc -c < "$TMP/archives/absolute.tgz")
	# the stand-ins: sysupgrade -r extracts into $D/root, reboot fails
	# while $D/reboot-fails is there, a tar that isn't busybox's, and a
	# tar that prints a listing made up for the parser (GNU tar's format,
	# an owner name with spaces)
	cat > "$TMP/setup.sh" <<-EOF
		rm -rf $D; mkdir -p $D/root $D/gnu; mkdir -m 700 $D/run
		printf '%s\n' '#!/bin/sh' 'echo "sysupgrade \$*" >> $D/log' '[ "\$1" != -r ] || tar -C $D/root -xzf "\$2"' > $D/sysupgrade
		printf '%s\n' '#!/bin/sh' 'echo "reboot \$*" >> $D/log' '[ ! -e $D/reboot-fails ]' > $D/reboot
		printf '%s\n' '#!/bin/sh' 'echo "firstboot \$*" >> $D/log' > $D/firstboot
		printf '%s\n' '#!/bin/sh' 'exit 0' > $D/gnu/tar
		# stand-ins for `busybox tar -tvzf|-tzf FILE`: \$2 is the option
		printf '%s\n' '#!/bin/sh' 'case "\$2" in' \
			'-tvzf) printf "%s\n" "-rw-r--r-- root/root 2 2026-10-03 04:00 etc/ok" "-rw-r--r-- a 0 2000-01-01 00:00:00 etc//root 2 2026-10-03 04:00 rvwout/evil" ;;' \
			'-tzf) printf "%s\n" etc/ok rvwout/evil ;;' 'esac' > $D/crafted-tar
		printf '%s\n' '#!/bin/sh' 'case "\$2" in' \
			'-tvzf) printf "%s\n" "-rw-r--r-- root/root 2 2026-10-03 04:00 etc/ok" "-rw-r--r-- root/root 2 2026-10-03 04:00 etc/b" ;;' \
			'-tzf) printf "%s\n" etc/ok ;;' 'esac' > $D/short-tar
		printf '%s\n' '#!/bin/sh' 'case "\$2" in' \
			'-tvzf) printf "%s\n" "-rw-r--r-- 0/0 2 2026-10-03 04:00:00 etc/ok" "-rw-r--r-- 0/0 0 2026-10-03 04:00:00 etc/a -> etc/x 0 2026-10-03 04:00:00 etc/a" ;;' \
			'-tzf) printf "%s\n" etc/ok etc/a ;;' 'esac' > $D/hard-tar
		chmod 755 $D/sysupgrade $D/reboot $D/firstboot $D/gnu/tar $D/crafted-tar $D/short-tar $D/hard-tar
		echo 'overlayfs:/overlay / overlay rw,noatime,lowerdir=/,upperdir=/overlay/upper,workdir=/overlay/work 0 0' > $D/mounts
		sed -e "s|^const RUN_DIR = .*|const RUN_DIR = '$D/run';|" -e "s|^const SYSUPGRADE = .*|const SYSUPGRADE = '$D/sysupgrade';|" \
			-e "s|^const REBOOT = .*|const REBOOT = '$D/reboot';|" -e "s|^const FIRSTBOOT = .*|const FIRSTBOOT = '$D/firstboot';|" \
			-e "s|^const MOUNTS = .*|const MOUNTS = '$D/mounts';|" /usr/share/sewr/rpcd/sewr-backup > $D/plugin.uc
		sed -e "s|^const IDLE_MAX = .*|const IDLE_MAX = 2;|" $D/plugin.uc > $D/idle.uc
		sed -e "s|^const PATH = .*|const PATH = '/nonexistent:$D/gnu';|" $D/plugin.uc > $D/gnu.uc
		sed -e "s|^const LISTER = .*|const LISTER = '$D/crafted-tar';|" $D/plugin.uc > $D/crafted.uc
		sed -e "s|^const LISTER = .*|const LISTER = '$D/short-tar';|" $D/plugin.uc > $D/short.uc
		sed -e "s|^const LISTER = .*|const LISTER = '$D/hard-tar';|" $D/plugin.uc > $D/hard.uc
		sed -e "s|^const KEEP = .*|const KEEP = '$D/sysupgrade.conf';|" -e "s|^const KEEP_D = .*|const KEEP_D = '$D/keep.d';|" $D/plugin.uc > $D/keep.uc
		mkdir $D/keep.d
		printf '%s\n' '/opt/sewr-kd' > $D/keep.d/sewr-test
		printf '%s\n' '/root/sewr-test-comment' > $D/keep.d/.dotfile
		# longer than KEEP_MAX: its first KEEP_MAX + 1 bytes end in /usr
		{ printf '#%.0s' \$(seq 16380); printf '\n/usr/lib/sewr-big.so\n'; } > $D/keep.d/zz-big
		printf '%s\n' '## a comment' '# /root/sewr-test-comment' '' '  ' '/rwm/upper/etc/luks.key' '/usr/sbin/sewr-test-dir/' \
			'/usr/lib/lua/prometheus-*/*.lua' '   /srv/sewr-sp' '/etc/config' '/opt/sewr-b[a-c]x/' > $D/sysupgrade.conf
		cp $D/sysupgrade.conf $D/sysupgrade.conf.all
		sed -e "s|common.exec(conn ?? ubus, |common.exec({ defer: () => null, error: () => 'test' }, |" $D/plugin.uc > $D/nofile.uc
		# the packages' list sysupgrade -k leaves, and a router without a
		# package database
		printf 'sewr-test-gone\toverlay\nbusybox\trom\nbad name\trom\nx\tweird\nbusybox\trom\nsewr-test-img\tunknown\n' > $D/pkglist
		sed -e "s|^const PACKAGE_LIST = .*|const PACKAGE_LIST = '$D/pkglist';|" $D/plugin.uc > $D/pkglist.uc
		sed -e "s|^const APK_PACKAGES = .*|const APK_PACKAGES = '$D/none';|" -e "s|^const OPKG_INFO = .*|const OPKG_INFO = '$D/none';|" $D/plugin.uc > $D/nopkg.uc
		# raw flash: /proc/mtd, its devices (files here; mtdblock3 shorter
		# than /proc/mtd says, as a read that fails), UBI on mtd3, mounts
		mkdir -p $D/mtd $D/ubi/ubi0
		printf '%s\n' 'dev:    size   erasesize  name' 'mtd0: 00040000 00010000 "u-boot"' 'mtd1: 00010000 00010000 "art"' 'mtd2: 00050000 00010000 "rootfs_data"' 'mtd3: 00020000 00010000 "ubi"' 'mtd4: 00010000 00010000 "no device"' 'not a partition line' > $D/proc-mtd
		head -c 262144 /dev/urandom > $D/mtd/mtdblock0; head -c 65536 /dev/urandom > $D/mtd/mtdblock1
		head -c 327680 /dev/urandom > $D/mtd/mtdblock2; head -c 100000 /dev/urandom > $D/mtd/mtdblock3
		echo 3 > $D/ubi/ubi0/mtd_num
		printf '%s\n' '/dev/root / squashfs ro,relatime 0 0' '/dev/mtdblock2 /overlay jffs2 rw,noatime 0 0' 'ubi0:data /mnt ubifs ro,relatime 0 0' 'mtd:art /x jffs2 ro 0 0' > $D/flash-mounts
		sed -e "s|^const PROC_MTD = .*|const PROC_MTD = '$D/proc-mtd';|" -e "s|^const MTD_BLOCK = .*|const MTD_BLOCK = '$D/mtd/mtdblock';|" -e "s|^const MTD_TYPE = .*|const MTD_TYPE = 'file';|" \
			-e "s|^const SYS_UBI = .*|const SYS_UBI = '$D/ubi';|" -e "s|^const MOUNTS = .*|const MOUNTS = '$D/flash-mounts';|" $D/plugin.uc > $D/flash.uc
		# / on /dev/root: which partition it is, by the kernel's root= (31:N
		# is mtdN) or, with none, the one named rootfs
		printf '%s\n' 'dev:    size   erasesize  name' 'mtd0: 00040000 00010000 "kernel"' 'mtd1: 00080000 00010000 "rootfs"' > $D/proc-mtd-root
		printf '%s\n' 'console=ttyS0 root=31:0 rootfstype=squashfs' > $D/cmdline-root
		printf '%s\n' 'console=ttyS0 rootfstype=squashfs' > $D/cmdline-none
		printf '%s\n' '/dev/root / squashfs ro,relatime 0 0' > $D/root-mounts
		for v in root none; do
			sed -e "s|^const PROC_MTD = .*|const PROC_MTD = '$D/proc-mtd-root';|" -e "s|^const MOUNTS = .*|const MOUNTS = '$D/root-mounts';|" -e "s|^const PROC_CMDLINE = .*|const PROC_CMDLINE = '$D/cmdline-\$v';|" $D/plugin.uc > $D/rootfs-\$v.uc
		done
	EOF
	$ROUTER_SH "$(cat "$TMP/setup.sh")"
	expect 'the copy runs only stand-ins' '[ "$($ROUTER_SH "grep -c -e \"^const .* = .$D/\" $D/plugin.uc")" = 5 ]'
	# seq PLUGIN CALLS: OUT holds the replies, a line each
	seq() {
		OUT=$($ROUTER_SH "ucode $SEQUENCE $D/$1 dry-sid '$2' 2>&1")
		printf '%s\n' "$OUT" | cut -c1-150 | sed "s/^/  ${1%.uc}: /" >&2
	}
	nth() { REPLY=$(printf '%s\n' "$OUT" | sed -n "${1}p"); }
	seq plugin.uc "[
		[\"upload\", {\"offset\": 0, \"size\": $ABS_SIZE, \"data\": \"$ABS\"}], [\"check_upload\", {\"id\": \"\$id\"}], [\"restore\", {\"id\": \"\$id\", \"hostname\": \"$HOST\"}],
		[\"upload\", {\"offset\": 0, \"size\": $VALID_SIZE, \"data\": \"$VALID\"}], [\"restore\", {\"id\": \"\$id\", \"hostname\": \"$HOST\"}],
		[\"check_upload\", {\"id\": \"\$id\"}], [\"restore\", {\"id\": \"\$id\", \"hostname\": \"x$HOST\"}], [\"restore\", {\"id\": \"\$id\", \"hostname\": \"$HOST\"}],
		[\"sleep\", 300], [\"backup\", {}], [\"upload\", {\"offset\": 0, \"size\": $VALID_SIZE, \"data\": \"$VALID\"}],
		[\"reset_info\", {}], [\"factory_reset\", {\"hostname\": \"x$HOST\"}], [\"factory_reset\", {\"hostname\": \"$HOST\"}]
	]"
	nth 3; check 'dry: an archive the check refused: not restored (unchecked)' '.data == {refused: "unchecked"}'
	nth 5; check 'dry: an upload not checked yet: not restored (unchecked)' '.data == {refused: "unchecked"}'
	nth 6; check 'dry: the backup checks out' '.data.valid == true'
	nth 7; check 'dry: restore with another name: refused, hostname' '.status == 0 and .data == {refused: "hostname"}'
	nth 8; check 'dry: restored, answered before the reboot' '.data == {restored: true, rebooting: true}'
	nth 9; check 'dry: afterwards nothing runs: restarting' '.data == {refused: "restarting", rebooting: true}'
	nth 10; check '... uploads neither' '.data == {refused: "restarting", rebooting: true}'
	nth 11; check 'dry: reset supported with an overlay' '.data.supported == true'
	nth 12; check 'dry: reset with another name after a restore: restarting, checked first' '.data == {refused: "restarting", rebooting: true}'
	nth 13; check 'dry: reset after a restore: restarting' '.data == {refused: "restarting", rebooting: true}'
	expect 'dry: sysupgrade -r ran once, on the upload, then reboot' '[ "$($ROUTER_SH "cat $D/log")" = "sysupgrade -r $D/run/sewr-backup/upload.tar.gz
reboot " ]'
	expect 'dry: it wrote the archive'"'"'s files, under etc/ only' '[ "$($ROUTER_SH "cd $D/root && find . | sort | tr \"\n\" \" \"")" = ". ./etc ./etc/config ./etc/config/sewr-test ./etc/sewr-test-dot ./etc/sewr-test-link ./etc/sewr-test.d ./etc/sewr-test.d/script.sh " ]'
	echo "== dry run: files outside /etc the live keep list covers"
	b64() { base64 < "$TMP/archives/$1" | tr -d '\n'; }
	sz() { wc -c < "$TMP/archives/$1"; }
	up() { printf '["upload", {"offset": 0, "size": %s, "data": "%s"}], ["check_upload", {"id": "$id"}]' "$(sz "$1")" "$(b64 "$1")"; }
	KEPT='["rwm/upper/etc/luks.key", "usr/sbin/sewr-test-dir/fw4-reload", "usr/lib/lua/prometheus-collectors/hostapd_client_bytes.lua", "opt/sewr-kd/x", "srv/sewr-sp", "opt/sewr-bbx/f"]'
	seq keep.uc "[$(up kept.tgz), $(up selfkeep.tgz), $(up notkept.tgz)]"
	nth 2; check 'dry keep: a file, a directory, a glob, keep.d, a line with leading blanks, a [a-c] class: valid, listed in kept' ".data.valid == true and .data.rejected == [] and .data.kept == $KEPT and (.data.files | length) == 7"
	nth 4; check 'dry keep: a backup whose own sysupgrade.conf lists a path: that path not kept, outside' '.data.valid == true and .data.rejected == [] and .data.kept == [] and [.data.outside[].path] == ["root/sewr-test-self"]'
	nth 6; check 'dry keep: commented, a dot file in keep.d, a dot file under a glob, a sibling, outside a class: outside; a parent directory refused' '.data.valid == false and .data.rejected == [{path: "usr/sbin", why: "outside_etc"}] and [.data.outside[].path] == ["root/sewr-test-comment", "usr/lib/lua/prometheus-collectors/.hidden.lua", "rwm/upper/etc/other.key", "opt/sewr-bdx/f"]'
	seq keep.uc "[$(up keepedge.tgz)]"
	nth 2; check 'dry keep: a directory outside /etc, a file under a kept symlink: refused; a keep.d file over its limit covers nothing (outside)' '.data.valid == false and .data.kept == ["opt/sewr-kd/ln"] and .data.rejected == [{path: "opt/sewr-kd/sub", why: "outside_etc"}, {path: "opt/sewr-kd/ln/x", why: "under_symlink"}] and [.data.outside[].path] == ["usr/sewr-big"]'
	# the keep list loses a line between the check and the restore
	$ROUTER_SH "rm -f $D/log"
	OUT=$($ROUTER_SH "(sleep 2; grep -v luks $D/sysupgrade.conf.all > $D/sysupgrade.conf) & ucode $SEQUENCE $D/keep.uc dry-sid '[$(up kept.tgz), [\"sleep\", 4000], [\"restore\", {\"id\": \"\$id\", \"hostname\": \"$HOST\"}], [\"restore\", {\"id\": \"\$id\", \"hostname\": \"$HOST\"}]]' 2>&1; wait")
	nth 2; check 'dry keep: checked valid' '.data.valid == true'
	nth 3; check 'dry keep: the keep list changed since: restore refused, not_kept, with the path' '.data == {refused: "not_kept", paths: ["rwm/upper/etc/luks.key"]}'
	nth 4; check '... and the upload has to be checked again' '.data == {refused: "unchecked"}'
	expect 'dry keep: nothing ran' '[ -z "$($ROUTER_SH "cat $D/log 2>/dev/null")" ]'
	$ROUTER_SH "cp $D/sysupgrade.conf.all $D/sysupgrade.conf; rm -rf $D/root; mkdir $D/root"
	seq keep.uc "[$(up kept.tgz), [\"restore\", {\"id\": \"\$id\", \"hostname\": \"$HOST\"}]]"
	nth 3; check 'dry keep: still covered: restored' '.data == {restored: true, rebooting: true}'
	expect 'dry keep: the files outside /etc written where they belong' '[ "$($ROUTER_SH "cd $D/root && find . -type f | sort | tr \"\n\" \" \"")" = "./etc/ok ./opt/sewr-bbx/f ./opt/sewr-kd/x ./rwm/upper/etc/luks.key ./srv/sewr-sp ./usr/lib/lua/prometheus-collectors/hostapd_client_bytes.lua ./usr/sbin/sewr-test-dir/fw4-reload " ]'
	$ROUTER_SH "rm -f $D/log; touch $D/reboot-fails"
	seq plugin.uc "[[\"upload\", {\"offset\": 0, \"size\": $VALID_SIZE, \"data\": \"$VALID\"}], [\"check_upload\", {\"id\": \"\$id\"}], [\"restore\", {\"id\": \"\$id\", \"hostname\": \"$HOST\"}], [\"sleep\", 300], [\"restore\", {\"id\": \"\$id\", \"hostname\": \"$HOST\"}], [\"backup\", {}]]"
	nth 3; check 'dry: restored' '.data == {restored: true, rebooting: true}'
	nth 4; check 'dry: the reboot failed: restore says restart the router' '.data == {refused: "restarting", rebooting: false}'
	nth 5; check '... and so does backup' '.data == {refused: "restarting", rebooting: false}'
	$ROUTER_SH "rm -f $D/log $D/reboot-fails"
	seq plugin.uc "[[\"factory_reset\", {\"hostname\": \"$HOST\"}]]"
	nth 1; check 'dry: factory reset with the right name' '.data == {reset: true}'
	expect 'dry: firstboot -r -y ran' '[ "$($ROUTER_SH "cat $D/log")" = "firstboot -r -y" ]'
	echo "== dry run: files outside /etc nothing covers, restored once confirmed"
	$ROUTER_SH "rm -rf $D/log $D/root; mkdir $D/root"
	seq plugin.uc "[$(up outside.tgz), [\"restore\", {\"id\": \"\$id\", \"hostname\": \"$HOST\"}], [\"restore\", {\"id\": \"\$id\", \"hostname\": \"$HOST\", \"outside\": \"yes\"}],
		[\"restore\", {\"id\": \"\$id\", \"hostname\": \"$HOST\", \"outside\": []}], [\"restore\", {\"id\": \"\$id\", \"hostname\": \"$HOST\", \"outside\": [\"usr/bin/sewr-test-other\"]}],
		[\"restore\", {\"id\": \"\$id\", \"hostname\": \"$HOST\", \"outside\": true}], [\"restore\", {\"id\": \"\$id\", \"hostname\": \"$HOST\", \"outside\": [\"usr/bin/sewr-test-outside\", \"usr/bin/sewr-test-other\"]}],
		[\"restore\", {\"id\": \"\$id\", \"hostname\": \"$HOST\", \"outside\": [\"usr/bin/sewr-test-outside\"]}]]"
	nth 2; check 'dry outside: valid, the file listed in outside' '.data.valid == true and .data.outside == [{path: "usr/bin/sewr-test-outside", exists: false}]'
	nth 3; check 'dry outside: restore without outside: refused, outside, with the paths' '.data == {refused: "outside", paths: ["usr/bin/sewr-test-outside"]}'
	nth 4; check 'dry outside: outside not an array: INVALID_ARGUMENT' '.status == 2'
	nth 5; check 'dry outside: outside: []: refused, the check stands' '.data == {refused: "outside", paths: ["usr/bin/sewr-test-outside"]}'
	nth 6; check 'dry outside: another path than the check listed: refused, with the current paths' '.data == {refused: "outside", paths: ["usr/bin/sewr-test-outside"]}'
	nth 7; check 'dry outside: outside: true: INVALID_ARGUMENT' '.status == 2'
	nth 8; check 'dry outside: the listed path and one more: refused' '.data == {refused: "outside", paths: ["usr/bin/sewr-test-outside"]}'
	nth 9; check 'dry outside: exactly the listed paths: restored' '.data == {restored: true, rebooting: true}'
	expect 'dry outside: sysupgrade -r ran once, after the confirmation' '[ "$($ROUTER_SH "grep -c \"^sysupgrade -r\" $D/log")" = 1 ]'
	expect 'dry outside: the file outside /etc written as sysupgrade -r writes it' '[ "$($ROUTER_SH "cd $D/root && find . -type f | sort | tr \"\n\" \" \"")" = "./etc/ok ./usr/bin/sewr-test-outside " ]'
	echo "== dry run: an upload's paths looked at again by restore"
	# a router symlink made between the check and the restore leads a path of the archive into /tmp
	$ROUTER_SH "rm -rf $D/log $D/root /root/sewr-test-late; mkdir $D/root"
	seq plugin.uc "[$(up late.tgz), [\"sh\", \"ln -s /tmp /root/sewr-test-late\"], [\"restore\", {\"id\": \"\$id\", \"hostname\": \"$HOST\", \"outside\": [\"root/sewr-test-late/x\"]}],
		[\"restore\", {\"id\": \"\$id\", \"hostname\": \"$HOST\", \"outside\": [\"root/sewr-test-late/x\"]}], [\"check_upload\", {\"id\": \"\$id\"}]]"
	$ROUTER_SH 'rm -f /root/sewr-test-late'
	nth 2; check 'dry late: the check lets the path in (outside)' '.data.valid == true and [.data.outside[].path] == ["root/sewr-test-late/x"]'
	nth 3; check 'dry late: a symlink now leads it into /tmp: restore refused, unchecked' '.data == {refused: "unchecked"}'
	nth 4; check 'dry late: and stays refused until checked again' '.data == {refused: "unchecked"}'
	nth 5; check 'dry late: checked again, the path is volatile' '.data.valid == false and .data.rejected == [{path: "root/sewr-test-late/x", why: "volatile"}]'
	expect 'dry late: sysupgrade -r did not run' '! $ROUTER_SH "grep -q \"^sysupgrade -r\" $D/log 2>/dev/null"'
	echo "== dry run: the packages' list, no package database"
	seq pkglist.uc '[["package_list", {}], ["sh", "rm /tmp/sewr-dry/pkglist"], ["package_list", {}], ["sh", "mkdir /tmp/sewr-dry/pkglist"], ["package_list", {}]]'
	nth 1; check 'dry list: by name, with what is installed now; lines that are not a package skipped' '.data.exists == true and (.data.time | type) == "number" and [.data.packages[] | [.name, .from]] == [["busybox", "rom"], ["sewr-test-gone", "overlay"], ["sewr-test-img", "unknown"]] and .data.packages[0].installed == true and .data.packages[1].installed == false and .data.skipped == 3'
	nth 2; check 'dry list: none: exists false' '.data == {exists: false}'
	nth 3; check 'dry list: not a file: refused, unreadable' '.data == {refused: "unreadable", max: 262144}'
	seq pkglist.uc '[["sh", "rmdir /tmp/sewr-dry/pkglist; printf \"x\\trom\\n\" > /tmp/sewr-dry/pkglist; chown 65534 /tmp/sewr-dry/pkglist"], ["forget_package_list", {}], ["sh", "chown 0 /tmp/sewr-dry/pkglist"],
		["forget_package_list", {"time": 1}], ["forget_package_list", {"time": "x"}], ["forget_package_list", {}], ["forget_package_list", {}],
		["sh", "mkdir /tmp/sewr-dry/pkglist"], ["forget_package_list", {}], ["sh", "rmdir /tmp/sewr-dry/pkglist; ln -s /etc/passwd /tmp/sewr-dry/pkglist"], ["forget_package_list", {}], ["sh", "rm /tmp/sewr-dry/pkglist"]]'
	nth 1; check 'dry forget: a list root does not own: refused, not_file' '.data == {refused: "not_file"}'
	nth 2; check 'dry forget: another time than the list has: refused, changed, with its time' '.data.refused == "changed" and (.data.time | type) == "number"'
	nth 3; check 'dry forget: a time that is not a number: INVALID_ARGUMENT' '.status == 2'
	nth 4; check 'dry forget: removed' '.data == {removed: true}'
	nth 5; check 'dry forget: none left: removed false' '.data == {removed: false}'
	nth 6; check 'dry forget: a directory: refused, not_file' '.data == {refused: "not_file"}'
	nth 7; check 'dry forget: a symlink: refused, not_file (what it leads to stays)' '.data == {refused: "not_file"}'
	expect 'dry forget: /etc/passwd still there' '$ROUTER_SH "[ -s /etc/passwd ]"'
	seq nopkg.uc '[["backup", {"packages": true}]]'
	nth 1; check 'dry: a backup with the packages list and no package database: refused, no_packages' '.data == {refused: "no_packages"}'
	echo "== dry run: raw flash"
	seq rootfs-root.uc '[["flash_list", {}]]'
	nth 1; check 'dry flash: / on /dev/root, the kernel says root=31:0: mtd0 is mounted' '[.data.partitions[] | [.name, .mounted]] == [["kernel", "ro"], ["rootfs", null]]'
	seq rootfs-none.uc '[["flash_list", {}]]'
	nth 1; check 'dry flash: / on squashfs /dev/root, no root=: the partition named rootfs is mounted' '[.data.partitions[] | [.name, .mounted]] == [["kernel", null], ["rootfs", "ro"]]'
	seq flash.uc '[["flash_list", {}], ["flash_read", {"index": 2, "offset": 0}], ["flash_read", {"index": 2, "offset": 262144}], ["flash_read", {"index": 2, "offset": 327680}],
		["flash_read", {"index": 2, "offset": 327681}], ["flash_read", {"index": 4, "offset": 0}], ["flash_read", {"index": 7, "offset": 0}], ["flash_read", {"index": 3, "offset": 0}]]'
	nth 1; check 'dry flash: every /proc/mtd partition, sizes, readable, mounted as /proc/mounts has them (mtdblockN, mtd:NAME, UBI on mtd3)' '.data.partitions == [
		{index: 0, name: "u-boot", size: 262144, erasesize: 65536, readable: true}, {index: 1, name: "art", size: 65536, erasesize: 65536, readable: true, mounted: "ro"},
		{index: 2, name: "rootfs_data", size: 327680, erasesize: 65536, readable: true, mounted: "rw"}, {index: 3, name: "ubi", size: 131072, erasesize: 65536, readable: true, mounted: "ro"},
		{index: 4, name: "no device", size: 65536, erasesize: 65536, readable: false}]'
	nth 2; check 'dry flash: the first chunk, 256 KiB' '.data.offset == 0 and .data.next == 262144 and .data.size == 327680 and .data.end == false'
	nth 3; check 'dry flash: the last chunk' '.data.offset == 262144 and .data.next == 327680 and .data.end == true'
	expect 'dry flash: the chunks are the partition'"'"'s bytes' '[ "$( (printf "%s\n" "$OUT" | sed -n 2p | jq -r .data.data | base64 -d; printf "%s\n" "$OUT" | sed -n 3p | jq -r .data.data | base64 -d) | sha256sum | cut -c1-64)" = "$($ROUTER_SH "sha256sum $D/mtd/mtdblock2" | cut -c1-64)" ]'
	nth 4; check 'dry flash: at its end: nothing more, end' '.data == {data: "", offset: 327680, next: 327680, size: 327680, end: true}'
	nth 5; check 'dry flash: past its end: NOT_FOUND' '.status == 4'
	nth 6; check 'dry flash: no device for it: NOT_FOUND' '.status == 4'
	nth 7; check 'dry flash: not in /proc/mtd: NOT_FOUND' '.status == 4'
	nth 8; check 'dry flash: a read that comes up short: UNKNOWN_ERROR, not a short chunk' '.status == 9'
	echo "== dry run: idle uploads go, other tars, made-up listings"
	seq idle.uc "[[\"upload\", {\"offset\": 0, \"size\": $VALID_SIZE, \"data\": \"$VALID\"}], [\"sleep\", 3500]]"
	expect 'an upload untouched for IDLE_MAX s: removed by the timer' '[ -z "$($ROUTER_SH "ls -A $D/run/sewr-backup")" ]'
	seq idle.uc "[[\"upload\", {\"offset\": 0, \"size\": $VALID_SIZE, \"data\": \"$VALID\"}], [\"sleep\", 2100], [\"check_upload\", {\"id\": \"\$id\"}]]"
	nth 2; check '... and gone for a call that comes after IDLE_MAX s' '.status == 4'
	seq gnu.uc "[[\"upload\", {\"offset\": 0, \"size\": $VALID_SIZE, \"data\": \"$VALID\"}], [\"check_upload\", {\"id\": \"\$id\"}]]"
	nth 2; check 'a tar in PATH that is not busybox'"'"'s: nothing to restore' '.data.invalid == "not_busybox_tar"'
	seq crafted.uc "[[\"upload\", {\"offset\": 0, \"size\": $VALID_SIZE, \"data\": \"$VALID\"}], [\"check_upload\", {\"id\": \"\$id\"}]]"
	nth 2; check 'GNU-style -tv with an owner name with spaces: the name is the -t name, outside /etc' '.data.outside == [{path: "rvwout/evil", exists: false}] and .data.rejected == []'
	seq short.uc "[[\"upload\", {\"offset\": 0, \"size\": $VALID_SIZE, \"data\": \"$VALID\"}], [\"check_upload\", {\"id\": \"\$id\"}]]"
	nth 2; check '-tv and -t of different lengths: an archive it can'"'"'t read' '.data.invalid == "unreadable_entry"'
	seq hard.uc "[[\"upload\", {\"offset\": 0, \"size\": $VALID_SIZE, \"data\": \"$VALID\"}], [\"check_upload\", {\"id\": \"\$id\"}]]"
	nth 2; check 'a hard link whose target ends like a file'"'"'s line: two readings, an archive it can'"'"'t read' '.data.invalid == "unreadable_entry"'
	# file exec can't be sent: each call answers UNKNOWN_ERROR once, and
	# the next one isn't told it's busy
	seq nofile.uc "[[\"backup\", {}], [\"backup\", {}], [\"upload\", {\"offset\": 0, \"size\": $VALID_SIZE, \"data\": \"$VALID\"}], [\"check_upload\", {\"id\": \"\$id\"}]]"
	expect 'no file exec: UNKNOWN_ERROR each time, never busy, no exception' '[ "$(printf "%s\n" "$OUT" | jq -r ".status" | tr "\n" " ")" = "9 9 0 9 " ]'
	$ROUTER_SH "rm -rf $D"
fi

call "$S" session destroy
call "$S2" session destroy
call "$V" session destroy
call "$N" session destroy
call "$X" session destroy
call "$WT" session destroy
[ $fails -eq 0 ] && echo "all checks passed" || { echo "$fails checks failed"; exit 1; }
