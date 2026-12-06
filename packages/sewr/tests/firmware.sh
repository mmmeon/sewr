#!/bin/sh
# Checks the sewr-firmware rpcd plugin (firmware upload, check and
# upgrade) and its ACL over uhttpd's /ubus, as the Firmware page uses
# them: chunks that aren't base64, not at the upload's end, from another
# session or past the size announced are refused, images are checked with
# procd's validate_firmware_image and hashed, and an upgrade is refused
# for another name, an image that failed the checks, and an upload not
# checked since its last chunk. A settings backup (another router's) is
# uploaded beside the image, checked as sewr-backup's restore checks it,
# and what of it is another router's is said; upgrade's options (-k, -u,
# -f) are refused where they can't apply.
#
#   ROUTER_SH='podman exec sewr-dev sh -c' SEQUENCE=/opt/pkg/sewr/tests/sequence.uc \
#     SAME=x86-64-combined.img.gz FOREIGN=archer-a7-sysupgrade.bin \
#     packages/sewr/tests/firmware.sh URL
#
#   URL      e.g. http://127.0.0.1:8188 (a dev container with the packages linked in)
#   SAME     (optional) an image for the router's own target, e.g. the
#            x86-64 combined image of its release for the dev container;
#            uploaded whole and truncated
#   FOREIGN  (optional) an image for another device (fwtool's device check
#            fails)
#
# It never flashes anything. Over /ubus, upgrade is only ever sent with
# another router name (any keep and force), or with the right name, force
# off, for an upload this script made of an image the router's check
# found invalid (or never checked): `refused_upgrade` below aborts the
# script rather than send anything else. A valid image is never uploaded
# here: SAME is refused unless the router finds it invalid (the dev
# container does: it has no boot disk to check it against).
#
# With ROUTER_SH (a shell command on the router) it also checks the
# files on the router (modes, nothing left behind) and that nothing was
# flashed (no "upgrading the firmware" in the log). With SEQUENCE
# (sequence.uc on the router) as well it runs a dry run: a copy of the
# plugin whose sysupgrade is a stand-in that logs its arguments, whose
# validate_firmware_image is a stand-in ubus object answering what the
# test says, and whose /proc/meminfo is a file: keep and force against
# the verdicts, an image changed after its check, a failed sysupgrade,
# the RAM and /tmp checks, idle expiry, a sysupgrade that never hands
# over to procd (with and without its second stage running), an rpcd
# restart during an upgrade, and files an earlier rpcd left; -k and -u
# with keep (refused without a package database or /rom), a settings
# backup's -f (its files outside /etc confirmed, the marker keeping it,
# RAM counted twice). Run it against the dev container or a test router
# only.
#
# Needs curl, jq, base64, sha256sum and python3 (archives.py makes the
# settings backups), and the `limited`, `viewer` and
# `noaccess` logins system.sh describes; the root password in PASSWORD,
# empty by default.

set -eu
URL=${1:?usage: $0 URL}/ubus
PASSWORD=${PASSWORD:-}
ANON=00000000000000000000000000000000
fails=0

call() {
	args=${4:-}
	[ -n "$args" ] || args='{}'
	if [ "${args#@}" != "$args" ]; then
		REPLY=$( (printf '%s' "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"call\",\"params\":[\"$1\",\"$2\",\"$3\","; cat "${args#@}"; printf ']}') |
			curl -s -m 60 "$URL" -H 'Content-Type: application/json' --data-binary @-)
	else
		REPLY=$(printf '%s' "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"call\",\"params\":[\"$1\",\"$2\",\"$3\",$args]}" |
			curl -s -m 60 "$URL" -H 'Content-Type: application/json' --data-binary @-)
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
trap 'st=$?; rm -rf "$TMP"; [ -z "${ROUTER_SH:-}" ] || $ROUTER_SH "rm -rf /tmp/sewr-dry-fw; kill \$(cat /tmp/sewr-dry-fw.pid 2>/dev/null) 2>/dev/null; rm -f /tmp/sewr-dry-fw.pid"; exit $st' EXIT
trap 'exit 130' INT TERM HUP
CHUNK=36864

# upload SID FILE [METHOD]: in chunks (METHOD: upload, or config_upload),
# the first with the whole size; UP holds the id (empty if refused), REPLY
# the last reply
upload() {
	size=$(wc -c < "$2")
	off=0 UP=
	while [ $off -lt "$size" ]; do
		data=$(dd if="$2" bs=$CHUNK skip=$((off / CHUNK)) count=1 2>/dev/null | base64 | tr -d '\n')
		if [ $off = 0 ]; then a="{\"offset\":0,\"size\":$size,\"data\":\"$data\"}"; else a="{\"id\":\"$UP\",\"offset\":$off,\"data\":\"$data\"}"; fi
		printf '%s' "$a" > "$TMP/chunk.json"
		call "$1" sewr-firmware "${3:-upload}" "@$TMP/chunk.json" 2>/dev/null
		UP=$(printf '%s' "$REPLY" | jq -r '.result[1].id // empty')
		[ -n "$UP" ] || return 0
		off=$((off + CHUNK))
	done
	printf '  %-28s %s\n' "upload ${2##*/}" "$(printf '%s' "$REPLY" | cut -c1-110)" >&2
}

# fwcheck SID ID: the check's reply in REPLY; INVALID_UP is the id when the
# router found that upload invalid
INVALID_UP=
fwcheck() {
	call "$1" sewr-firmware check_upload "{\"id\":\"$2\"}"
	if printf '%s' "$REPLY" | jq -e '.result[0] == 0 and .result[1].valid == false' >/dev/null 2>&1; then INVALID_UP=$2; else INVALID_UP=; fi
}

# refused_upgrade LABEL SID ID NAME KEEP FORCE JQ: an upgrade the plugin
# must refuse, and only one it can't take: with NAME "right" (the
# router's name) only force false, and only for an upload checked
# invalid (INVALID_UP) or never checked (UNCHECKED_UP, which this script
# made of bytes that are no image); anything else aborts the script.
UNCHECKED_UP=
refused_upgrade() {
	if [ "$4" = right ]; then
		if [ "$6" != false ] || { [ "$3" != "$INVALID_UP" ] && [ "$3" != "$UNCHECKED_UP" ]; } || [ -z "$3" ]; then
			echo "ABORT: refused_upgrade $1 would send the router's name with force $6 for an upload not known invalid" >&2
			exit 2
		fi
		name=$HOST
	else
		name=x$HOST
	fi
	call "$2" sewr-firmware upgrade "$(jq -nc --arg i "$3" --arg h "$name" --argjson k "$5" --argjson f "$6" '{id: $i, hostname: $h, keep: $k, force: $f}')"
	check "$1" "$7"
}

S=$(login limited)
S2=$(login limited)
V=$(login viewer)
N=$(login noaccess)
[ "$S" != null ] && [ "$V" != null ] && [ "$N" != null ] || { echo "can't log in as limited, viewer and noaccess, see system.sh" >&2; exit 1; }

W=/var/run/rpcd/sewr-firmware

echo "== the ACL: state read, the rest write, no raw sysupgrade"
for m in info status upload_info; do
	call "$V" sewr-firmware $m; check "$m: a read-only login: granted" '.result[0] == 0'
	call "$N" sewr-firmware $m; check "$m: a login without sewr-firmware: denied" '.error.code == -32002'
	call $ANON sewr-firmware $m; check "$m: not signed in: denied" '.error.code == -32002'
done
for who in "$V" "$N" $ANON; do
	call "$who" sewr-firmware upload '{"offset":0,"size":3,"data":"AAAA"}'; check 'upload: denied without write' '.error.code == -32002'
	call "$who" sewr-firmware check_upload '{"id":"x"}'; check 'check: denied without write' '.error.code == -32002'
	call "$who" sewr-firmware upgrade '{"id":"x","hostname":"x","keep":false,"force":false}'; check 'upgrade: denied without write' '.error.code == -32002'
	call "$who" sewr-firmware discard '{"id":"x"}'; check 'discard: denied without write' '.error.code == -32002'
	call "$who" sewr-firmware config_upload '{"offset":0,"size":3,"data":"AAAA"}'; check 'config_upload: denied without write' '.error.code == -32002'
	call "$who" sewr-firmware check_config '{"id":"x"}'; check 'check_config: denied without write' '.error.code == -32002'
	call "$who" sewr-firmware discard_config '{"id":"x"}'; check 'discard_config: denied without write' '.error.code == -32002'
done
# the page's login has the plugin only: no system sysupgrade, no file exec
call "$S" system sysupgrade '{"path":"/tmp/x","prefix":"/tmp/x","command":"/bin/true"}'; check 'no system sysupgrade for the page' '.error.code == -32002'
call "$S" system validate_firmware_image '{"path":"/tmp/x"}'; check 'no raw validate_firmware_image either' '.error.code == -32002'
call "$S" file exec '{"command":"/sbin/sysupgrade","params":["-T","/tmp/x"]}'; check 'no file exec for the page' '.error.code == -32002'
call "$S" file write "{\"path\":\"$W/firmware.bin\",\"data\":\"x\"}"; check 'no file write of the image' '.error.code == -32002'

call "$S" sewr-firmware info
check 'info: the host name, sysupgrade there, not upgrading, the router'"'"'s clock, what -k and -u need' '.result[0] == 0 and (.result[1].hostname | length) > 0 and .result[1].supported == true and .result[1].upgrading == false and (.result[1].now | type) == "number" and (.result[1].packages | type) == "boolean" and (.result[1].rom | type) == "boolean"'
HOST=$(printf '%s' "$REPLY" | jq -r '.result[1].hostname')
call "$S" sewr-firmware upload_info
check 'upload_info: RAM, limits, the settings backup'"'"'s' '.result[0] == 0 and .result[1].mem_available > 0 and .result[1].max == 134217728 and .result[1].chunk == 36864 and .result[1].idle == 600 and .result[1].reserve > 0 and .result[1].config == {max: 2097152}'
call "$S" sewr-firmware status; check "status: not upgrading, the router's time said" '(.result[1].now | type) == "number" and (.result[1] | del(.now)) == {upgrading: false}'

echo "== uploading: refused chunks"
call "$S" sewr-firmware upload '{"offset":0,"size":3,"data":"!!!!"}'; check 'not base64: INVALID_ARGUMENT' '.result == [2]'
call "$S" sewr-firmware upload '{"offset":0,"size":3,"data":""}'; check 'empty: INVALID_ARGUMENT' '.result == [2]'
call "$S" sewr-firmware upload '{"offset":0,"size":6,"data":"AAAA\nAAAA"}'; check 'a line break in it: INVALID_ARGUMENT' '.result == [2]'
call "$S" sewr-firmware upload '{"offset":-1,"size":3,"data":"AAAA"}'; check 'a negative offset: INVALID_ARGUMENT' '.result == [2]'
call "$S" sewr-firmware upload '{"offset":0,"data":"AAAA"}'; check 'a first chunk without the size: INVALID_ARGUMENT' '.result == [2]'
call "$S" sewr-firmware upload '{"offset":0,"size":2,"data":"AAAA"}'; check 'a first chunk bigger than the size: INVALID_ARGUMENT' '.result == [2]'
call "$S" sewr-firmware upload '{"offset":0,"size":"3","data":"AAAA"}'; check 'a size that is not a number: INVALID_ARGUMENT' '.result == [2]'
head -c $((CHUNK + 3)) /dev/zero | base64 | tr -d '\n' | { printf '{"offset":0,"size":99999,"data":"'; cat; printf '"}'; } > "$TMP/chunk.json"
call "$S" sewr-firmware upload "@$TMP/chunk.json"; check "a chunk over $CHUNK bytes: INVALID_ARGUMENT" '.result == [2]'
call "$S" sewr-firmware upload '{"offset":0,"size":3,"data":"AAAA","path":"/tmp/x"}'; check 'an argument it does not take: INVALID_ARGUMENT' '.result == [2]'
call "$S" sewr-firmware upload '{"offset":3,"data":"AAAA"}'; check 'not the start, no upload: NOT_FOUND' '.result == [4]'
call "$S" sewr-firmware upload '{"offset":0,"size":134217729,"data":"AAAA"}'; check 'an image over 128 MiB: too big before anything is stored' '.result[1] == {refused: "too_big", max: 134217728}'
[ -z "${ROUTER_SH:-}" ] || expect '... no file' '[ -z "$($ROUTER_SH "ls -A $W 2>/dev/null")" ]'
call "$S" sewr-firmware upload '{"offset":0,"size":9,"data":"AAAA"}'; check 'a first chunk: an id' '.result[1].received == 3 and (.result[1].id | test("^[0-9a-f]{32}$"))'
U=$(printf '%s' "$REPLY" | jq -r '.result[1].id')
if [ -n "${ROUTER_SH:-}" ]; then
	expect 'its directory: root only (drwx------)' '[ "$($ROUTER_SH "ls -ld $W" | cut -c1-10)" = drwx------ ]'
	expect 'the image: 0600, a random name' '[ "$($ROUTER_SH "ls -l $W/fw-*.bin" | cut -c1-10)" = -rw------- ] && $ROUTER_SH "ls $W" | grep -Eqx "fw-[0-9a-f]{32}\.bin"'
	NAME1=$($ROUTER_SH "ls $W" | grep '^fw-')
fi
call "$S" sewr-firmware upload "{\"id\":\"$U\",\"offset\":2,\"data\":\"AAAA\"}"; check 'not at its end: INVALID_ARGUMENT' '.result == [2]'
call "$S2" sewr-firmware upload "{\"id\":\"$U\",\"offset\":3,\"data\":\"AAAA\"}"; check 'another session adding to it: NOT_FOUND' '.result == [4]'
call "$S" sewr-firmware check_upload "{\"id\":\"$U\"}"; check 'checking it before it is whole: refused, incomplete' '.result[1] == {refused: "incomplete", received: 3, size: 9}'
call "$S" sewr-firmware upload "{\"id\":\"$U\",\"offset\":3,\"data\":\"AAAAAAAA\"}"; check 'a chunk to the size: taken' '.result[1].received == 9'
call "$S" sewr-firmware upload "{\"id\":\"$U\",\"offset\":9,\"data\":\"AAAA\"}"; check 'a chunk past the size announced: INVALID_ARGUMENT' '.result == [2]'
call "$S2" sewr-firmware check_upload "{\"id\":\"$U\"}"; check 'another session checking it: NOT_FOUND' '.result == [4]'
call "$S" sewr-firmware check_upload '{"id":"../../etc/shadow"}'; check 'an id that is a path: NOT_FOUND' '.result == [4]'
call "$S2" sewr-firmware upload_info; check 'upload_info for another session: there is an upload and its bytes, not its id' '.result[1].other_upload == {received: 9} and (.result[1].upload == null)'
call "$S" sewr-firmware upload_info; check 'upload_info for the session: its upload' ".result[1].upload == {id: \"$U\", received: 9, size: 9, checked: false}"

echo "== upgrade: refused before anything runs"
UNCHECKED_UP=$U
refused_upgrade 'another name: refused, hostname' "$S" "$U" wrong true false '.result == [0, {refused: "hostname"}]'
refused_upgrade 'another name, force: refused, hostname' "$S" "$U" wrong false true '.result == [0, {refused: "hostname"}]'
refused_upgrade 'another session: NOT_FOUND' "$S2" "$U" wrong false false '.result == [4]'
refused_upgrade 'not checked since its last chunk: unchecked' "$S" "$U" right false false '.result[1] == {refused: "unchecked"}'
call "$S" sewr-firmware upgrade "$(jq -nc --arg i "$U" '{id: $i, hostname: "", keep: false, force: false}')"; check 'no name: INVALID_ARGUMENT' '.result == [2]'
call "$S" sewr-firmware upgrade "$(jq -nc --arg i "$U" '{id: $i, hostname: "x", keep: false}')"; check 'without force said (false): past the arguments, refused, hostname' '.result == [0, {refused: "hostname"}]'
call "$S" sewr-firmware upgrade "$(jq -nc --arg i "$U" '{id: $i, hostname: "x", force: false}')"; check 'without keep said: INVALID_ARGUMENT (absent would erase the settings)' '.result == [2]'
call "$S" sewr-firmware upgrade "$(jq -nc --arg i "$U" '{hostname: "x", keep: false, force: false}')"; check 'without an id: INVALID_ARGUMENT' '.result == [2]'
call "$S" sewr-firmware upgrade "$(jq -nc --arg i "$U" '{id: $i, hostname: "x", keep: "yes", force: false}')"; check 'keep not a boolean: INVALID_ARGUMENT' '.result == [2]'
call "$S" sewr-firmware upgrade "$(jq -nc --arg i "$U" '{id: $i, hostname: "x", keep: false, force: false, path: "/tmp/x"}')"; check 'an argument it does not take: INVALID_ARGUMENT' '.result == [2]'
# the options that act on the backup the script makes: with keep only; a
# settings backup without keep; outside only with one
for a in '{packages: true, keep: false}' '{unchanged: true, keep: false}' '{config: "0123", keep: true}' '{config: "0123", keep: false, packages: true}' \
	'{outside: [], keep: false}' '{config: "0123", keep: false, outside: "x"}' '{packages: "yes", keep: true}' '{config: 1, keep: false}'; do
	call "$S" sewr-firmware upgrade "$(jq -nc --arg i "$U" "{id: \$i, hostname: \"x\", force: false} + $a")"; check "$a: INVALID_ARGUMENT" '.result == [2]'
done
call "$S" sewr-firmware upgrade "$(jq -nc --arg i "$U" '{id: $i, hostname: "x", keep: true, force: false, packages: true, unchanged: true}')"; check 'keep with -k and -u: past the arguments, refused, hostname' '.result == [0, {refused: "hostname"}]'
UNCHECKED_UP=

echo "== checking images"
fwcheck "$S" "$U"
check 'nine zero bytes: invalid, with hashes' '.result[1].valid == false and .result[1].size == 9 and .result[1].sha256 == "'"$(head -c 9 /dev/zero | sha256sum | cut -c1-64)"'" and .result[1].md5 == "'"$(head -c 9 /dev/zero | md5sum | cut -c1-32)"'" and (.result[1].tests | type) == "array" and all(.result[1].tests[]; (.name | type) == "string" and (.passed | type) == "boolean")'
refused_upgrade 'invalid, no force, the right name: refused as invalid' "$S" "$U" right false false '.result[1].refused == "invalid" and (.result[1].forceable | type) == "boolean"'
refused_upgrade 'invalid, keep, no force, the right name: refused' "$S" "$U" right true false '.result[1].refused == "invalid" and (.result[1].forceable | type) == "boolean"'

# image FILE LABEL: uploaded whole, checked: REPLY the check, its hashes
# compared with the file's
image() {
	FILE=$1 BYTES=$(wc -c < "$1")
	upload "$S" "$FILE"
	expect "$2: uploaded whole ($BYTES bytes)" '[ -n "$UP" ] && [ "$(printf "%s" "$REPLY" | jq -r ".result[1].received")" = "$BYTES" ]'
	fwcheck "$S" "$UP"
	check "$2: the sha256 and md5 of the file" ".result[1].sha256 == \"$(sha256sum < "$FILE" | cut -c1-64)\" and .result[1].md5 == \"$(md5sum < "$FILE" | cut -c1-32)\""
}
head -c 200000 /dev/urandom > "$TMP/garbage.bin"
image "$TMP/garbage.bin" 'random bytes'
[ -z "${ROUTER_SH:-}" ] || expect '... in a file of a new name' '[ -n "$NAME1" ] && [ "$($ROUTER_SH "ls $W" | grep "^fw-")" != "$NAME1" ]'
check '... invalid' '.result[1].valid == false'
refused_upgrade 'random bytes, the right name, no force: refused' "$S" "$UP" right false false '.result[1].refused == "invalid"'
if [ -n "${SAME:-}" ]; then
	head -c 3000000 "$SAME" > "$TMP/truncated.img.gz"
	image "$TMP/truncated.img.gz" 'a truncated image'
	check '... invalid' '.result[1].valid == false'
	image "$SAME" 'an image for this target'
	if printf '%s' "$REPLY" | jq -e '.result[1].valid == false' >/dev/null; then
		check '... invalid here (no boot disk to check it against), forceable, fwtool content' '.result[1].forceable == true and (.result[1].tests | map(select(.name == "fwtool_device_match"))[0].passed) == true'
		refused_upgrade '... the right name, no force: refused' "$S" "$UP" right false false '.result[1].refused == "invalid"'
	else
		echo "skip an image the router finds valid: not sent to upgrade here"
	fi
fi
if [ -n "${FOREIGN:-}" ]; then
	image "$FOREIGN" 'an image for another device'
	check '... invalid: fwtool says it is not for this device' '.result[1].valid == false and (.result[1].tests | map(select(.name == "fwtool_device_match"))[0].passed) == false'
	refused_upgrade '... the right name, no force: refused' "$S" "$UP" right false false '.result[1].refused == "invalid"'
fi

echo "== a settings backup beside the image"
UP_IMG=$UP
python3 "${0%/*}/archives.py" "$TMP/archives"
call "$S" sewr-firmware config_upload '{"offset":0,"size":2097153,"data":"H4sI"}'; check 'over 2 MiB: too_big' '.result[1] == {refused: "too_big", max: 2097152}'
upload "$S" "$TMP/archives/other-router.tgz" config_upload
CFG=$UP
check 'uploaded beside the image' '.result[1].received > 0'
call "$S" sewr-firmware upload_info; check 'upload_info: the image and the settings backup, each its own' ".result[1].upload.id == \"$UP_IMG\" and .result[1].config.upload.id == \"$CFG\" and .result[1].config.upload.checked == false"
call "$S2" sewr-firmware check_config "{\"id\":\"$CFG\"}"; check 'another session checking it: NOT_FOUND' '.result == [4]'
call "$S" sewr-firmware check_config "{\"id\":\"$CFG\"}"
check 'checked as a restore: valid, its file outside /etc listed' '.result[1].valid == true and .result[1].outside == [{path: "usr/bin/sewr-test-outside", exists: false}]'
check 'another router'"'"'s: its host name, board, LAN address' '.result[1].settings.hostname == "sewr-other-ap" and .result[1].settings.board == "tplink,archer-c7-v2" and .result[1].settings.lan == "192.168.9.1"'
check '... a MAC address of its own, not this router'"'"'s' ' [.result[1].settings.macs[] | del(.section)] == [{mac: "aa:bb:cc:dd:ee:01", here: false}]'
check '... the ports and VLAN base this router hasn'"'"'t (not its bridge, @wan, lo or pppoe)' '.result[1].settings.devices == ["lan1", "lan2", "eth1.2"]'
check '... a swconfig switch; a radio whose path is not here' '.result[1].settings.switch == true and (.result[1].settings.router_switch | type) == "boolean" and .result[1].settings.radios == [{section: "radio0", path: "platform/sewr-test/18000000.wifi", here: false}]'
[ -z "${ROUTER_SH:-}" ] || expect '... nothing extracted left behind, the backup 0600' '[ "$($ROUTER_SH "ls $W" | grep -c "\.d$" || true)" = 0 ] && [ "$($ROUTER_SH "ls -l $W/cfg-*.tar.gz" | cut -c1-10)" = -rw------- ]'
call "$S" sewr-firmware upload_info; check '... checked now' '.result[1].config.upload.checked == true'
call "$S" sewr-firmware upgrade "$(jq -nc --arg i "$UP_IMG" --arg c "$CFG" '{id: $i, hostname: "x", keep: false, force: false, config: $c, outside: ["usr/bin/sewr-test-outside"]}')"; check 'flashing with it, another name: refused, hostname' '.result == [0, {refused: "hostname"}]'
upload "$S" "$TMP/archives/lan-leading-zero.tgz" config_upload
call "$S" sewr-firmware check_config "{\"id\":\"$UP\"}"; check 'a LAN address with a leading zero: valid, no LAN address said' '.result[1].valid == true and .result[1].settings.lan == null'
upload "$S" "$TMP/archives/absolute.tgz" config_upload
call "$S" sewr-firmware check_config "{\"id\":\"$UP\"}"; check 'an archive a restore refuses: refused here, no settings read' '.result[1].valid == false and .result[1].rejected[0].why == "absolute" and .result[1].settings == null'
# what a flash's check refuses beyond a restore's: the accounts' files that aren't regular files; and a name under a file
upload "$S" "$TMP/archives/accounts.tgz" config_upload
call "$S" sewr-firmware check_config "{\"id\":\"$UP\"}"; check 'etc/passwd and etc/shadow symlinks: refused, not_regular (etc/group, a file, is not)' '.result[1].valid == false and .result[1].rejected == [{path: "etc/passwd", why: "not_regular"}, {path: "etc/shadow", why: "not_regular"}] and [.result[1].files[].path] == ["etc/group"]'
if [ -n "${ROUTER_SH:-}" ]; then
	trap 'st=$?; rm -rf "$TMP"; $ROUTER_SH "rm -f /etc/sewr-test-etc; rm -rf /tmp/sewr-dry-fw; kill \$(cat /tmp/sewr-dry-fw.pid 2>/dev/null) 2>/dev/null; rm -f /tmp/sewr-dry-fw.pid"; exit $st' EXIT
	$ROUTER_SH "ln -s /etc /etc/sewr-test-etc"
	upload "$S" "$TMP/archives/accounts-via-link.tgz" config_upload
	call "$S" sewr-firmware check_config "{\"id\":\"$UP\"}"; check 'a symlink at etc/passwd through a router symlink into /etc: refused, not_regular' '.result[1].valid == false and .result[1].rejected == [{path: "etc/sewr-test-etc/passwd", why: "not_regular"}] and [.result[1].files[].path] == ["etc/sewr-test-etc/group"]'
	$ROUTER_SH "rm -f /etc/sewr-test-etc"
	call "$S" sewr-firmware discard_config "{\"id\":\"$UP\"}" >/dev/null
	# an upload whose file went (removed by hand): no upload, for its session or another's
	upload "$S" "$TMP/archives/other-router.tgz" config_upload
	$ROUTER_SH "rm -f $W/cfg-*.tar.gz"
	call "$S2" sewr-firmware upload_info; check 'a settings backup whose file is gone: not another session'"'"'s upload' '.result[1].config.other_upload == null'
	call "$S" sewr-firmware upload_info; check '... nor its own' '.result[1].config.upload == null'
fi
upload "$S" "$TMP/archives/under-router-file.tgz" config_upload
call "$S" sewr-firmware check_config "{\"id\":\"$UP\"}"; check 'a name under a file of the router: refused, not_directory' '.result[1].valid == false and .result[1].rejected == [{path: "etc/passwd/sewr-x", why: "not_directory"}]'
upload "$S" "$TMP/archives/under-earlier-file.tgz" config_upload
call "$S" sewr-firmware check_config "{\"id\":\"$UP\"}"; check 'a name under a file the archive made: refused, not_directory' '.result[1].valid == false and .result[1].rejected == [{path: "etc/sewr-f/g/h", why: "not_directory"}]'
call "$S2" sewr-firmware discard_config "{\"id\":\"$UP\"}"; check 'another session: NOT_FOUND' '.result == [4]'
call "$S" sewr-firmware discard_config "{\"id\":\"$UP\"}"; check 'its own: discarded' '.result[1] == {discarded: true}'
call "$S" sewr-firmware upload_info; check '... the image stays' ".result[1].upload.id == \"$UP_IMG\" and .result[1].config == {max: 2097152}"
UP=$UP_IMG

echo "== discard"
call "$S2" sewr-firmware discard "{\"id\":\"$UP\"}"; check 'another session: NOT_FOUND' '.result == [4]'
call "$S" sewr-firmware discard "{\"id\":\"$UP\"}"; check 'its own: discarded' '.result[1] == {discarded: true}'
call "$S" sewr-firmware check_upload "{\"id\":\"$UP\"}"; check '... gone' '.result == [4]'
[ -z "${ROUTER_SH:-}" ] || expect '... no file left' '[ -z "$($ROUTER_SH "ls -A $W")" ]'
call "$S" sewr-firmware status; check 'nothing upgrading' '(.result[1] | del(.now)) == {upgrading: false}'
if [ -n "${ROUTER_SH:-}" ]; then
	expect 'nothing was flashed: no upgrade with /sbin/sysupgrade in the log' '[ "$($ROUTER_SH "logread | grep -c \"sewr-firmware: upgrading the firmware.*: /sbin/sysupgrade\" || true")" = 0 ]'
fi

if [ -n "${ROUTER_SH:-}" ] && [ -n "${SEQUENCE:-}" ]; then
	echo "== dry run: upgrades with a stand-in sysupgrade and validation"
	D=/tmp/sewr-dry-fw
	F=$D/run/sewr-firmware
	# an image's path (a new random name for each upload)
	IMG="$F/fw-[0-9a-f]{32}\\.bin"
	# the stand-ins: sysupgrade logs its arguments, then fails (fail),
	# hangs a while (hang) or ends at once; validate_firmware_image is a
	# ubus object answering $D/verdict.json; /proc/meminfo is $D/meminfo;
	# df says /tmp has $D/dfavail KiB; procd's second stage is a process
	# with $D/stage2 as an argument
	cat > "$TMP/setup.sh" <<-EOF
		rm -rf $D; mkdir -p $D; mkdir -m 700 $D/run
		printf '%s\n' '#!/bin/sh' 'echo "sysupgrade \$*" >> $D/log' 'case "\$(cat $D/mode 2>/dev/null)" in' \
			'fail) echo "Image check failed." >&2; exit 1 ;;' 'hang) sleep 3 ;;' 'esac' > $D/sysupgrade
		chmod 755 $D/sysupgrade
		printf '%s\n' "import * as ubus from 'ubus'; import * as uloop from 'uloop'; import { readfile } from 'fs';" \
			"uloop.init(); const c = ubus.connect();" \
			"const o = c.publish('sewr-test-system', { validate_firmware_image: { args: { path: '' }, call: req => { if (readfile('$D/slow') != null) system('sleep 3'); return json(readfile('$D/verdict.json')); } } });" \
			"uloop.run();" > $D/fakesys.uc
		start-stop-daemon -S -b -m -p /tmp/sewr-dry-fw.pid -x /usr/bin/ucode -- $D/fakesys.uc
		printf 'MemTotal: 2000000 kB\nMemAvailable: 1000000 kB\n' > $D/meminfo
		echo 1000000 > $D/dfavail
		printf '%s\n' '#!/bin/sh' 'echo "Filesystem 1024-blocks Used Available Capacity Mounted on"' "echo \"tmpfs 2000000 0 \\\$(cat $D/dfavail) 0% /tmp\"" > $D/df
		chmod 755 $D/df
		sed -e "s|^const RUN_DIR = .*|const RUN_DIR = '$D/run';|" -e "s|^const SYSUPGRADE = .*|const SYSUPGRADE = '$D/sysupgrade';|" \
			-e "s|^const MEMINFO = .*|const MEMINFO = '$D/meminfo';|" -e "s|^const SYSTEM = .*|const SYSTEM = 'sewr-test-system';|" \
			-e "s|^const DF = .*|const DF = '$D/df';|" -e "s|^const STAGE2 = .*|const STAGE2 = [ '$D/stage2' ];|" \
			/usr/share/sewr/rpcd/sewr-firmware > $D/plugin.uc
		sed -e "s|^const IDLE_MAX = .*|const IDLE_MAX = 2;|" $D/plugin.uc > $D/idle.uc
		sed -e "s|^const HANDOVER_WAIT = .*|const HANDOVER_WAIT = 2;|" $D/plugin.uc > $D/handover.uc
		sed -e "s|^const P = common.plugin(TAG);|const P = common.plugin(TAG, 1);|" $D/plugin.uc > $D/impatient.uc
		sed -e "s|const run = P.exec;|const run = (reply, cmd, params, cb, conn) => common.exec({ defer: () => null, error: () => 'test' }, cmd, params, cb, TAG, reply);|" $D/plugin.uc > $D/nofile.uc
		sed -e "s|v.valid = r.valid;|die('a throw in the validation callback');|" $D/plugin.uc > $D/throwing.uc
		sleep 1
	EOF
	$ROUTER_SH "$(cat "$TMP/setup.sh")"
	# the dry run sends the router's name with keep and force: it goes on
	# only with a copy whose sysupgrade and validation are proven stand-ins
	COPIES="$D/plugin.uc $D/idle.uc $D/nofile.uc $D/handover.uc $D/impatient.uc $D/throwing.uc"
	if [ "$($ROUTER_SH "grep -v \"^[[:space:]]*//\" $COPIES | grep -c -e /sbin/sysupgrade -e \"= .system.;\" || true")" = 0 ] &&
		[ "$($ROUTER_SH "cat $COPIES | grep -c -e \"^const SYSUPGRADE = .$D/sysupgrade.;\" -e \"^const SYSTEM = .sewr-test-system.;\"")" = 12 ] &&
		[ "$($ROUTER_SH "grep -c \"^const P = common.plugin(TAG, 1);\" $D/impatient.uc")" = 1 ]; then
		echo "ok   the copies run only stand-ins: no /sbin/sysupgrade, no system object"
	else
		echo "ABORT: the dry-run copies of the plugin aren't proven to run only stand-ins" >&2
		exit 2
	fi
	expect 'the stand-in validation answers' '$ROUTER_SH "ubus list sewr-test-system" >/dev/null'

	# seq PLUGIN CALLS: OUT holds the replies, a line each
	seq() {
		OUT=$($ROUTER_SH "ucode $SEQUENCE $D/$1 dry-sid '$2' 2>&1")
		printf '%s\n' "$OUT" | cut -c1-150 | sed "s/^/  ${1%.uc}: /" >&2
	}
	nth() { REPLY=$(printf '%s\n' "$OUT" | sed -n "${1}p"); }
	verdict() { printf '{"tests":{"fwtool_signature":true,"fwtool_device_match":%s},"valid":%s,"forceable":%s,"allow_backup":%s}' "$1" "$1" "$2" "$3"; }
	setv() { $ROUTER_SH "printf '%s' '$1' > $D/verdict.json; rm -f $D/log $D/slow; rm -rf $F; printf '%s' '${2:-}' > $D/mode"; }
	# what the stand-in sysupgrade was run with, lines joined by ;
	log() { $ROUTER_SH "cat $D/log 2>/dev/null" | tr '\n' ';'; }
	# The upgrade's reply comes before the stand-in runs: the plugin asks
	# rpcd's file exec for it and answers at once, and a sequence that
	# ends there exits before rpcd has forked it. Under load that took
	# more than the 2 s this once waited, so: tries with a backoff (0.1 s
	# doubling to 2 s), about 20 s at most.
	logis() {
		t=0.1 n=0
		until log | grep -Eqx "$1"; do
			n=$((n + 1))
			[ $n -le 14 ] || return 1
			sleep $t
			case $t in 0.1) t=0.2 ;; 0.2) t=0.5 ;; 0.5) t=1 ;; *) t=2 ;; esac
		done
	}
	# an 8-byte image, uploaded and checked
	UPCHK='["upload", {"offset": 0, "size": 8, "data": "AAAAAAAAAAA="}], ["check_upload", {"id": "$id"}]'
	go() { printf '["upgrade", {"id": "$id", "hostname": "%s", "keep": %s, "force": %s}]' "$1" "$2" "$3"; }

	setv "$(verdict true true true)"
	seq plugin.uc "[$UPCHK, $(go "x$HOST" true false), $(go "$HOST" true false), [\"status\", {}], [\"upload\", {\"offset\": 0, \"size\": 8, \"data\": \"AAAAAAAAAAA=\"}], [\"check_upload\", {\"id\": \"\$id\"}], [\"discard\", {\"id\": \"\$id\"}], [\"sleep\", 300], $(go "$HOST" true false)]"
	nth 2; check 'dry: a valid image: checked valid' '.data.valid == true and .data.allow_backup == true and .data.size == 8'
	nth 3; check 'dry: another name: refused, hostname' '.status == 0 and .data == {refused: "hostname"}'
	nth 4; check 'dry: keep: started, answered at once, with when' '(.data | del(.since, .now)) == {started: true, keep: true, force: false, config: false} and (.data.since | type) == "number"'
	SINCE=$(printf '%s' "$REPLY" | jq '.data.since')
	nth 5; check 'dry: status: upgrading, keeping the settings, since then' ".data.upgrading == true and .data.keep == true and .data.since == $SINCE and .data.now >= $SINCE"
	nth 6; check 'dry: afterwards: no upload' '.data == {refused: "upgrading"}'
	nth 7; check '... no check' '.data == {refused: "upgrading"}'
	nth 8; check '... no discard' '.data == {refused: "upgrading"}'
	nth 9; check '... no second upgrade' '.data == {refused: "upgrading"}'
	expect 'dry: sysupgrade ran once, on the image under /tmp, settings kept (no -n)' 'logis "sysupgrade $IMG;"'

	setv "$(verdict true true true)"
	# keep left out: refused (it would erase the settings); force left out: false
	seq plugin.uc "[$UPCHK, [\"upgrade\", {\"id\": \"\$id\", \"hostname\": \"$HOST\"}], [\"upgrade\", {\"id\": \"\$id\", \"hostname\": \"$HOST\", \"keep\": false}]]"
	nth 3; check 'dry: keep not sent: INVALID_ARGUMENT, nothing started' '.status == 2'
	nth 4; check 'dry: keep false, force not sent: started without them, the router'"'"'s now with since' '(.data | del(.since, .now)) == {started: true, keep: false, force: false, config: false} and .data.now == .data.since'
	expect 'dry: sysupgrade -n' 'logis "sysupgrade -n $IMG;"'

	echo "== dry run: the revalidation times out"
	setv "$(verdict true true true)"
	seq impatient.uc "[$UPCHK, [\"file\", \"$D/slow\", \"1\"], $(go "$HOST" false false), [\"status\", {}]]"
	nth 2; check 'dry: checked' '.data.valid == true'
	nth 3; check 'dry: validation answers late at the upgrade: refused, timeout (not a TIMEOUT status: nothing was flashed)' '.status == 0 and .data == {refused: "timeout"}'
	nth 4; check '... not upgrading' '.data.upgrading == false'
	expect '... sysupgrade never ran' '[ -z "$(log)" ]'

	setv "$(verdict false true true)"
	seq plugin.uc "[$UPCHK, $(go "$HOST" false false), $(go "$HOST" true true)]"
	nth 2; check 'dry: an image that fails a check: invalid, forceable, the test named' '.data.valid == false and .data.forceable == true and .data.tests == [{name: "fwtool_signature", passed: true}, {name: "fwtool_device_match", passed: false}]'
	nth 3; check 'dry: invalid without force: refused' '.data == {refused: "invalid", forceable: true}'
	nth 4; check 'dry: invalid, forceable, force: started' '(.data | del(.since, .now)) == {started: true, keep: true, force: true, config: false}'
	expect 'dry: sysupgrade --force, once' 'logis "sysupgrade --force $IMG;"'

	setv "$(verdict false false true)"
	seq plugin.uc "[$UPCHK, $(go "$HOST" false true), $(go "$HOST" false false)]"
	nth 3; check 'dry: force for an image that is not forceable: refused' '.data == {refused: "force_refused"}'
	nth 4; check 'dry: ... nor without force' '.data == {refused: "invalid", forceable: false}'
	setv "$(verdict true true true)"
	seq plugin.uc "[$UPCHK, $(go "$HOST" false true)]"
	nth 3; check 'dry: force for a valid image: refused' '.data == {refused: "force_refused"}'
	setv "$(verdict true true false)"
	seq plugin.uc "[$UPCHK, $(go "$HOST" true false), $(go "$HOST" false false)]"
	nth 2; check 'dry: an image that allows no backup' '.data.allow_backup == false'
	nth 3; check 'dry: keep refused when not allowed' '.data == {refused: "no_backup"}'
	nth 4; check 'dry: without keep: started' '.data.started == true'
	expect 'dry: only the upgrade without keep ran' 'logis "sysupgrade -n $IMG;"'

	echo "== dry run: the image or its verdict changed since the check"
	setv "$(verdict true true true)"
	seq plugin.uc "[$UPCHK, [\"sh\", \"printf BBBBBBBB | tee $F/fw-*.bin >/dev/null\"], $(go "$HOST" true false), [\"check_upload\", {\"id\": \"\$id\"}], $(go "$HOST" true false)]"
	nth 3; check 'dry: the same size, other bytes: refused as changed' '.data == {refused: "image_changed"}'
	nth 4; check '... checked again: the new sha256' '.data.sha256 == "'"$(printf BBBBBBBB | sha256sum | cut -c1-64)"'"'
	nth 5; check '... and then started' '.data.started == true'
	expect 'dry: sysupgrade ran only after the second check' 'logis "sysupgrade $IMG;"'
	setv "$(verdict true true true)"
	seq plugin.uc "[$UPCHK, [\"file\", \"$D/verdict.json\", $(verdict false true true | jq -Rs .)], $(go "$HOST" true false), $(go "$HOST" true false)]"
	nth 3; check 'dry: the verdict changed (now invalid): refused as changed' '.data == {refused: "image_changed"}'
	nth 4; check '... and unchecked after that' '.data == {refused: "unchecked"}'
	setv "$(verdict true true true)"
	seq plugin.uc "[$UPCHK, [\"sh\", \"printf AAAAAAAAAAAAAAAA | tee $F/fw-*.bin >/dev/null\"], $(go "$HOST" true false)]"
	nth 3; check 'dry: the file grew: not its upload any more' '.status == 4'
	seq plugin.uc "[[\"upload\", {\"offset\": 0, \"size\": 16, \"data\": \"AAAAAAAAAAA=\"}], [\"check_upload\", {\"id\": \"\$id\"}], $(go "$HOST" true false)]"
	nth 2; check 'dry: half an image: incomplete' '.data == {refused: "incomplete", received: 8, size: 16}'
	nth 3; check '... and not upgraded' '.data == {refused: "unchecked"}'
	expect 'dry: none of these ran sysupgrade' '[ -z "$(log)" ]'

	echo "== dry run: sysupgrade fails"
	setv "$(verdict true true true)" fail
	seq plugin.uc "[$UPCHK, $(go "$HOST" true false), [\"sleep\", 500], [\"status\", {}], $(go "$HOST" true false), [\"check_upload\", {\"id\": \"\$id\"}], $(go "$HOST" true false)]"
	nth 3; check 'dry: started' '.data.started == true'
	SINCE=$(printf '%s' "$REPLY" | jq '.data.since')
	nth 4; check 'dry: status: not upgrading, how that attempt failed' "(.data | del(.now)) == {upgrading: false, failed: {code: 1, output: \"Image check failed.\", since: $SINCE}}"
	nth 5; check 'dry: the image needs checking again' '.data == {refused: "unchecked"}'
	nth 7; check 'dry: then it can be tried again' '.data.started == true'
	setv "$(verdict true true true)"
	seq nofile.uc "[$UPCHK, [\"check_upload\", {\"id\": \"\$id\"}]]"
	nth 2; check 'dry: no file exec: UNKNOWN_ERROR' '.status == 9'
	nth 3; check '... and the next check is not told busy' '.status == 9'
	# a throw in the callback of procd's validation (ucode drops it unlogged)
	expect 'the throwing copy throws in the validation callback' "$ROUTER_SH 'grep -q \"die(.a throw in the validation callback.);\" $D/throwing.uc'"
	seq throwing.uc "[$UPCHK, [\"check_upload\", {\"id\": \"\$id\"}]]"
	nth 2; check 'dry: a throw in the validation callback: UNKNOWN_ERROR, not left waiting' '.status == 9'
	nth 3; check '... and the next check is not told busy' '.status == 9'

	echo "== dry run: RAM"
	# 13 MiB available, 12 MiB kept: an image of 2 MiB doesn't fit, 512 KiB does
	$ROUTER_SH "printf 'MemAvailable: 13312 kB\n' > $D/meminfo"
	seq plugin.uc '[["upload", {"offset": 0, "size": 2097152, "data": "AAAAAAAAAAA="}], ["upload", {"offset": 0, "size": 524288, "data": "AAAAAAAAAAA="}],
		["file", "'$D'/meminfo", "MemAvailable: 12600 kB\n"], ["upload", {"id": "$id", "offset": 8, "data": "AAAAAAAAAAA="}], ["check_upload", {"id": "$id"}]]'
	nth 1; check 'dry: before the upload: more than the RAM free, refused' '.data == {refused: "no_room", needed: 2097152, available: 13631488, reserve: 12582912}'
	nth 2; check 'dry: a smaller image: taken' '.data.received == 8'
	nth 3; check 'dry: RAM gone during the upload: refused' '.data.refused == "no_room" and .data.needed == 524280'
	nth 4; check '... and the upload is gone' '.status == 4'
	expect '... file and all' '[ -z "$($ROUTER_SH "ls -A $D/run/sewr-firmware")" ]'
	# a settings backup of 512 KiB reserves the rest and its full size (sysupgrade's copy), not twice the rest
	$ROUTER_SH "printf 'MemAvailable: 13312 kB\n' > $D/meminfo"
	seq plugin.uc '[["config_upload", {"offset": 0, "size": 524288, "data": "AAAAAAAAAAA="}],
		["file", "'$D'/meminfo", "MemAvailable: 12600 kB\n"], ["config_upload", {"id": "$id", "offset": 8, "data": "AAAAAAAAAAA="}]]'
	nth 1; check 'dry: a settings backup: taken, its rest and copy fit' '.data.received == 8'
	nth 2; check 'dry: RAM gone during it: refused, the rest plus the full size' '.data.refused == "no_room" and .data.needed == 1048568'
	$ROUTER_SH "printf 'MemAvailable: 1000000 kB\n' > $D/meminfo"

	echo "== dry run: the packages' list (-k) and unchanged files (-u)"
	# the image's id is the first a sequence gets ($id:1), a settings backup's the last
	gok() { printf '["upgrade", {"id": "$id:1", "hostname": "%s", "keep": true, "force": false, "packages": %s, "unchanged": %s}]' "$HOST" "$1" "$2"; }
	setv "$(verdict true true true)"
	seq plugin.uc "[$UPCHK, $(gok true true)]"
	nth 3; check 'dry: keep with packages and unchanged: started' '(.data | del(.since, .now)) == {started: true, keep: true, force: false, config: false}'
	expect 'dry: sysupgrade -k -u' 'logis "sysupgrade -k -u $IMG;"'
	setv "$(verdict true true true)"
	seq plugin.uc "[$UPCHK, $(gok true false)]"
	expect 'dry: sysupgrade -k alone' 'logis "sysupgrade -k $IMG;"'
	# a router without a package database or /rom (a copy whose paths lead nowhere)
	$ROUTER_SH "sed -e \"s|^const APK_PACKAGES = .*|const APK_PACKAGES = '$D/none';|\" -e \"s|^const OPKG_INFO = .*|const OPKG_INFO = '$D/none';|\" -e \"s|^const ROM = .*|const ROM = '$D/none';|\" $D/plugin.uc > $D/bare.uc"
	[ "$($ROUTER_SH "grep -c -e \"^const SYSUPGRADE = .$D/sysupgrade.;\" -e \"^const SYSTEM = .sewr-test-system.;\" -e \"^const ROM = .$D/none.;\" $D/bare.uc")" = 3 ] || { echo "ABORT: the bare copy isn't proven to run only stand-ins" >&2; exit 2; }
	setv "$(verdict true true true)"
	seq bare.uc "[$UPCHK, $(gok true false), $(gok false true), [\"info\", {}]]"
	nth 3; check 'dry: -k without a package database: refused, no_packages' '.data == {refused: "no_packages"}'
	nth 4; check 'dry: -u without /rom: refused, no_rom' '.data == {refused: "no_rom"}'
	nth 5; check '... info says neither is there' '.data.packages == false and .data.rom == false'
	expect '... sysupgrade never ran' '[ -z "$(log)" ]'

	echo "== dry run: flashing with a settings backup (-f)"
	CFGUP="[\"config_upload\", {\"offset\": 0, \"size\": $(wc -c < "$TMP/archives/other-router.tgz"), \"data\": \"$(base64 < "$TMP/archives/other-router.tgz" | tr -d '\n')\"}]"
	CFGFILE="$F/cfg-[0-9a-f]{32}\\.tar\\.gz"
	gcf() { printf '["upgrade", {"id": "$id:1", "hostname": "%s", "keep": false, "force": false, "config": "%s"%s}]' "$HOST" "$1" "${2:+, \"outside\": $2}"; }
	OUTS='["usr/bin/sewr-test-outside"]'
	setv "$(verdict true true true)"
	seq plugin.uc "[$UPCHK, $CFGUP, $(gcf '$id' "$OUTS")]"
	nth 4; check 'dry: a settings backup not checked: refused, config_unchecked' '.data == {refused: "config_unchecked"}'
	setv "$(verdict true true false)"
	seq plugin.uc "[$UPCHK, $CFGUP, [\"check_config\", {\"id\": \"\$id\"}], $(gcf '$id' "$OUTS")]"
	nth 5; check 'dry: an image that allows no backup: no settings backup either, no_backup' '.data == {refused: "no_backup"}'
	setv "$(verdict true true true)"
	seq plugin.uc "[$UPCHK, $CFGUP, [\"check_config\", {\"id\": \"\$id\"}], $(gcf '$id'), $(gcf '$id' '[]'), $(gcf 0123 "$OUTS"), $(gcf '$id' "$OUTS"), [\"status\", {}]]"
	nth 4; check 'dry: checked: valid, another router'"'"'s' '.data.valid == true and .data.settings.hostname == "sewr-other-ap"'
	nth 5; check 'dry: its file outside /etc not confirmed: refused, outside, with the path' ".data == {refused: \"outside\", paths: $OUTS}"
	nth 6; check '... nor with outside: []' ".data == {refused: \"outside\", paths: $OUTS}"
	nth 7; check 'dry: an id that is not its settings backup: refused, config_gone' '.data == {refused: "config_gone"}'
	nth 8; check 'dry: confirmed: started, with the settings backup' '(.data | del(.since, .now)) == {started: true, keep: false, force: false, config: true}'
	nth 9; check 'dry: status: upgrading with a settings backup, not keeping these settings, where it comes back' '.data.upgrading == true and .data.keep == false and .data.config == true and .data.lan == "192.168.9.1"'
	expect 'dry: sysupgrade -f with the backup, no -n' 'logis "sysupgrade -f $CFGFILE $IMG;"'
	expect '... the marker names it, and its LAN address' '[ "$($ROUTER_SH "cat $F/upgrading" | jq -r .config)" = "$($ROUTER_SH "ls $F" | grep "^cfg-")" ] && [ "$($ROUTER_SH "cat $F/upgrading" | jq -r .lan)" = 192.168.9.1 ]'
	seq plugin.uc '[["status", {}], ["config_upload", {"offset": 0, "size": 8, "data": "AAAAAAAAAAA="}]]'
	nth 1; check 'dry: a new plugin with the marker: upgrading, with the settings backup and its LAN address' '.data.upgrading == true and .data.config == true and .data.lan == "192.168.9.1"'
	nth 2; check '... no new settings backup' '.data == {refused: "upgrading"}'
	expect '... the image, the settings backup and the marker stay' '[ "$($ROUTER_SH "ls $F" | grep -Ec "^(fw-|cfg-|upgrading$)")" = 3 ]'
	# RAM: a settings backup counts twice (sysupgrade copies it to /tmp)
	setv "$(verdict true true true)"
	$ROUTER_SH "printf 'MemAvailable: 13312 kB\n' > $D/meminfo"
	seq plugin.uc '[["config_upload", {"offset": 0, "size": 614400, "data": "AAAAAAAAAAA="}], ["config_upload", {"offset": 0, "size": 100000, "data": "AAAAAAAAAAA="}]]'
	nth 1; check 'dry: a 600 KiB settings backup with 13 MiB available: refused, counted twice' '.data == {refused: "no_room", needed: 1228800, available: 13631488, reserve: 12582912}'
	nth 2; check 'dry: a smaller one: taken' '.data.received == 8'
	$ROUTER_SH "printf 'MemAvailable: 1000000 kB\n' > $D/meminfo"

	echo "== dry run: idle uploads go, not while upgrading; an earlier rpcd's"
	seq idle.uc '[["upload", {"offset": 0, "size": 8, "data": "AAAAAAAAAAA="}], ["sleep", 3500]]'
	expect 'an upload untouched for IDLE_MAX s: removed by the timer' '[ -z "$($ROUTER_SH "ls -A $D/run/sewr-firmware")" ]'
	seq idle.uc '[["upload", {"offset": 0, "size": 8, "data": "AAAAAAAAAAA="}], ["sleep", 2100], ["check_upload", {"id": "$id"}]]'
	nth 2; check '... and gone for a call that comes after IDLE_MAX s' '.status == 4'
	setv "$(verdict true true true)" hang
	seq idle.uc "[$UPCHK, $(go "$HOST" true false), [\"sleep\", 3500], [\"status\", {}]]"
	nth 3; check 'dry: started' '.data.started == true'
	expect '... the image stays while upgrading' '[ "$($ROUTER_SH "ls $F" | grep -c "^fw-")" = 1 ]'

	echo "== dry run: /tmp's room"
	# 5000 KiB free in /tmp, 4 MiB kept: an image of 2 MiB doesn't fit, 512 KiB does
	setv "$(verdict true true true)"
	$ROUTER_SH "echo 5000 > $D/dfavail"
	seq plugin.uc '[["upload", {"offset": 0, "size": 2097152, "data": "AAAAAAAAAAA="}], ["upload", {"offset": 0, "size": 524288, "data": "AAAAAAAAAAA="}]]'
	nth 1; check 'dry: more than /tmp has room for: refused before anything is stored' '.data == {refused: "no_room", tmp: true, needed: 2097152, available: 5120000, reserve: 4194304}'
	nth 2; check 'dry: a smaller image: taken' '.data.received == 8'
	# the upload a new one replaces counts as free: 4100 KiB free and an
	# 8-byte upload there take a new 8-byte image only with its room
	$ROUTER_SH "echo 4100 > $D/dfavail"
	seq plugin.uc '[["upload", {"offset": 0, "size": 8, "data": "AAAAAAAAAAA="}], ["sh", "echo 4096 > '$D'/dfavail"], ["upload", {"offset": 0, "size": 8, "data": "AAAAAAAAAAA="}], ["upload", {"offset": 0, "size": 9, "data": "AAAAAAAAAAA="}]]'
	nth 1; check 'dry: 4100 KiB free: an 8-byte image fits' '.data.received == 8'
	nth 2; check 'dry: 4096 KiB free plus the 8 bytes it replaces: fits' '.data.received == 8'
	nth 3; check 'dry: ... a 9-byte one doesn'"'"'t' '.data == {refused: "no_room", tmp: true, needed: 9, available: 4194312, reserve: 4194304}'
	# a check that starts while df runs: the new upload waits (busy), the
	# one being checked stays
	# (a copy whose df answers after 1 s and whose hashing takes 2 s)
	setv "$(verdict true true true)"
	$ROUTER_SH "echo 1000000 > $D/dfavail; printf '%s\n' '#!/bin/sh' 'sleep 1' 'exec $D/df' > $D/slowdf; printf '%s\n' '#!/bin/sh' 'sleep 2' 'exec /bin/busybox \"\$@\"' > $D/slowbb; chmod 755 $D/slowdf $D/slowbb"
	$ROUTER_SH "sed -e \"s|^const DF = .*|const DF = '$D/slowdf';|\" -e \"s|^const BUSYBOX = .*|const BUSYBOX = '$D/slowbb';|\" $D/plugin.uc > $D/race.uc"
	[ "$($ROUTER_SH "grep -c -e \"^const SYSUPGRADE = .$D/sysupgrade.;\" -e \"^const SYSTEM = .sewr-test-system.;\" $D/race.uc")" = 2 ] || { echo "ABORT: the race copy isn't proven to run only stand-ins" >&2; exit 2; }
	OUT=$($ROUTER_SH "ucode ${SEQUENCE%/*}/race-fw.uc $D/race.uc 2>&1")
	printf '%s\n' "$OUT" | cut -c1-150 | sed "s/^/  race: /" >&2
	nth 1; check 'dry: a first chunk while a check runs: busy' '.data == {refused: "busy", what: "command"}'
	nth 2; check '... the checked upload stays' '.data.valid == true'

	echo "== dry run: sysupgrade that doesn't hand over to procd"
	# the stand-in ends at once without an error, as when rpcd killed it
	setv "$(verdict true true true)"
	seq handover.uc "[$UPCHK, $(go "$HOST" true false), [\"status\", {}], [\"sleep\", 3500], [\"status\", {}], [\"check_upload\", {\"id\": \"\$id\"}]]"
	nth 3; check 'dry: started' '.data.started == true'
	nth 4; check 'dry: upgrading while procd may still take over' '.data.upgrading == true'
	nth 5; check 'dry: HANDOVER_WAIT later, no second stage: not upgrading, and why' '.data.upgrading == false and .data.failed.code == -1 and (.data.failed.output | test("hand over"))'
	nth 6; check '... the image can be checked again' '.data.valid == true'
	expect '... the marker is gone' '! $ROUTER_SH "test -e $F/upgrading"'
	setv "$(verdict true true true)"
	$ROUTER_SH "ucode -e 'sleep(7000)' $D/stage2 >/dev/null 2>&1 & sleep 1"
	seq handover.uc "[$UPCHK, $(go "$HOST" true false), [\"sleep\", 3500], [\"status\", {}]]"
	nth 4; check 'dry: with procd'"'"'s second stage running: still upgrading' '.data.upgrading == true'
	# sysupgrade ends with an error while procd's second stage runs (its
	# call to procd failed as procd took over): still upgrading
	setv "$(verdict true true true)" fail
	$ROUTER_SH "ucode -e 'sleep(4000)' $D/stage2 >/dev/null 2>&1 & sleep 1"
	seq plugin.uc "[$UPCHK, $(go "$HOST" true false), [\"sleep\", 800], [\"status\", {}]]"
	nth 3; check 'dry: started' '.data.started == true'
	nth 4; check 'dry: sysupgrade failed with a second stage running: still upgrading, no failure said' '.data.upgrading == true and .data.failed == null'
	$ROUTER_SH "sleep 3"
	setv "$(verdict true true true)"
	$ROUTER_SH "ucode -e 'sleep(7000)' $D/stage2 >/dev/null 2>&1 & sleep 1"
	seq handover.uc "[$UPCHK, $(go "$HOST" true false), [\"sleep\", 3500], [\"status\", {}]]"
	expect '... the marker names the image' '[ "$($ROUTER_SH "cat $F/upgrading" | jq -r .image)" = "$($ROUTER_SH "ls $F" | grep "^fw-")" ]'

	echo "== dry run: rpcd restarts during an upgrade"
	$ROUTER_SH "printf x > $F/fw-0123456789abcdef0123456789abcdef.bin; printf y > $F/stray"
	seq plugin.uc '[["status", {}], ["upload", {"offset": 0, "size": 8, "data": "AAAAAAAAAAA="}], ["info", {}]]'
	nth 1; check 'dry: a new plugin with the marker: upgrading' '.data.upgrading == true and .data.keep == true'
	nth 2; check '... no new upload' '.data == {refused: "upgrading"}'
	nth 3; check '... info says so' '.data.upgrading == true'
	expect '... only the marker and its image are left' '[ "$($ROUTER_SH "ls $F" | tr "\n" " ")" = "$($ROUTER_SH "cat $F/upgrading" | jq -r .image) upgrading " ]'
	$ROUTER_SH "sleep 4"
	seq handover.uc '[["status", {}]]'
	nth 1; check 'dry: restarted after the deadline, no second stage: not upgrading, and why' '.data.upgrading == false and .data.failed.code == -1'
	expect '... marker and image gone' '[ -z "$($ROUTER_SH "ls -A $F")" ]'
	$ROUTER_SH "printf '%s' '{\"image\":\"fw-00000000000000000000000000000000.bin\",\"since\":1}' > $F/upgrading"
	seq plugin.uc '[["status", {}]]'
	nth 1; check 'dry: a marker without its image: not upgrading, and why' '(.data | del(.now)) == {upgrading: false, failed: {code: -1, output: "an upgrade marker without its image", since: 1}}'
	expect '... the marker is gone' '[ -z "$($ROUTER_SH "ls -A $F")" ]'
	$ROUTER_SH "printf x > $F/fw-0123456789abcdef0123456789abcdef.bin"
	seq plugin.uc '[["status", {}]]'
	expect 'an image an earlier rpcd left, no marker: removed when the plugin loads' '[ -z "$($ROUTER_SH "ls -A $F")" ]'
	$ROUTER_SH "kill \$(cat /tmp/sewr-dry-fw.pid) 2>/dev/null; rm -f /tmp/sewr-dry-fw.pid; sleep 4; rm -rf $D"
fi

call "$S" session destroy
call "$S2" session destroy
call "$V" session destroy
call "$N" session destroy
[ $fails -eq 0 ] && echo "all checks passed" || { echo "$fails checks failed"; exit 1; }
