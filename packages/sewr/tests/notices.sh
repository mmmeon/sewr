#!/bin/sh
# Checks sewr notices (the checks behind the clients' notices;
# docs/notifications.md, "What the router is asked") over uhttpd's /ubus,
# and on the router: the ACL (the sewr group's read; a session without it
# is refused); each part only for a session with its grant, left out (not
# false) without it: root_password for sewr-admin's write, initramfs for
# sewr-firmware's read, job for sewr-packages' read, clock_set and
# reboot_pending for everyone; nothing of /etc/shadow but yes or no;
# initramfs, the clock and the reboot marker read as they are; and the
# package job's runner writing the marker when apk replaced the kernel or
# a module (kernel, kmod-*), not for another package nor a simulation.
#
#   ROUTER_SH='podman exec -i sewr-dev sh -c' HARNESS=/opt/pkg/sewr/tests/harness.uc \
#     packages/sewr/tests/notices.sh URL
#
#   URL  e.g. http://127.0.0.1:8188 (a dev container with the packages linked in)
#
# With ROUTER_SH (a shell command on the router) it also adds a login of
# its own for a while (sewr-notices-test: no sewr group; removed at the
# end), puts the reboot marker in place (/tmp/sewr/reboot-needed, put back
# as it was, and /tmp/sewr's mode, or no /tmp/sewr) and runs a copy of the job runner in a directory of its own
# with a stand-in for apk that rewrites a copy of the installed database
# (nothing is installed, the real database is never written). With
# HARNESS (harness.uc on the router) as well, copies of the plugin read a
# shadow file, a mounts table and a clock of the test's, and one with a
# call holding the queue answers notices at once (notices-queue.uc, next
# to HARNESS).
#
# Needs curl and jq, and the `limited`, `viewer` and `noaccess` logins
# plugin.sh describes (dev.sh up adds them); the root password in
# PASSWORD, empty by default.

set -eu
URL=${1:?usage: $0 URL}/ubus
PASSWORD=${PASSWORD:-}
ANON=00000000000000000000000000000000
fails=0

call() {
	args=${4:-}
	[ -n "$args" ] || args='{}'
	REPLY=$(printf '%s' "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"call\",\"params\":[\"$1\",\"$2\",\"$3\",$args]}" |
		curl -s "$URL" -H 'Content-Type: application/json' --data-binary @-)
	printf '  %-26s %s\n' "$2.$3" "$(printf '%s' "$REPLY" | tr '\n' ' ' | cut -c1-110)" >&2
}

check() {
	if printf '%s' "$REPLY" | jq -e "$2" >/dev/null 2>&1; then
		echo "ok   $1"
	else
		echo "FAIL $1: $(printf '%s' "$REPLY" | cut -c1-400)"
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

S=$(login limited)
V=$(login viewer)
N=$(login noaccess)
[ "$S" != null ] && [ "$V" != null ] && [ "$N" != null ] || { echo "can't log in as limited, viewer and noaccess, see plugin.sh" >&2; exit 1; }

R='.result[0] == 0 and (.result[1] | (.clock_set | type) == "boolean" and (.now | type) == "number" and (.reboot_pending | type) == "boolean")'
call "$S" sewr notices
check 'limited (sewr-admin write, firmware and packages read): every part' "$R and (.result[1] | has(\"root_password\") and has(\"initramfs\") and has(\"job\"))"
check 'root_password is yes or no only' '(.result[1].root_password | type) == "boolean"'
check 'job is null or { id, running, ended? }' '.result[1].job == null or (.result[1].job | (keys - ["ended","id","running"]) == [] and (.running | type) == "boolean")'
check 'nothing of /etc/shadow ($ or a hash) in the reply' '(tostring | test("\\$[0-9a-z]+\\$|root:") | not)'
call "$V" sewr notices
check 'viewer (no sewr-admin write): no root_password; initramfs and job' "$R and (.result[1] | (has(\"root_password\") | not) and has(\"initramfs\") and has(\"job\"))"
call "$N" sewr notices
check 'noaccess (sewr only): the clock, reboot and boot id only' "$R and (.result[1] | keys == [\"boot_id\",\"clock_set\",\"now\",\"reboot_pending\"])"
call "$ANON" sewr notices
check 'the anonymous session: refused (ACL)' '.result[0] == 6 or .error.code != null'

if [ -z "${ROUTER_SH:-}" ]; then
	[ "$fails" -eq 0 ] && echo 'all ok (ROUTER_SH unset: the router side skipped)' || echo "$fails failed"
	[ "$fails" -eq 0 ]
	exit
fi

T=/tmp/sewr-notices-test
MARK=/tmp/sewr/reboot-needed
$ROUTER_SH "[ ! -e $T ] || { echo '$T is there: a run that was stopped? put $T/mark back as $MARK (if there) and remove $T' >&2; exit 1; }
	mkdir -p $T; [ ! -e $MARK ] || mv $MARK $T/mark
	if [ -d /tmp/sewr ]; then ucode -e 'import { lstat } from \"fs\"; printf(\"%o\\n\", lstat(\"/tmp/sewr\").mode & 07777)' > $T/mode; fi
	uci -q delete rpcd.sewr_notices_test; uci set rpcd.sewr_notices_test=login
	uci set rpcd.sewr_notices_test.username=sewr-notices-test; uci set rpcd.sewr_notices_test.password='\$p\$root'
	uci add_list rpcd.sewr_notices_test.read=sewr-settings; uci commit rpcd"
restore() {
	trap - EXIT INT TERM HUP
	$ROUTER_SH "rm -f $MARK; [ ! -e $T/mark ] || mv $T/mark $MARK
		if [ -f $T/mode ]; then chmod \$(cat $T/mode) /tmp/sewr; else rmdir /tmp/sewr 2>/dev/null; fi; rm -rf $T
		uci -q delete rpcd.sewr_notices_test; uci commit rpcd" || true
}
trap restore EXIT INT TERM HUP

X=$(login sewr-notices-test)
call "$X" sewr notices
check 'a session without the sewr group: refused' '.result[0] == 6 or .error.code != null'

# the reboot marker, as the job writes it
call "$N" sewr notices
check 'no marker: reboot_pending false' '.result[1].reboot_pending == false'
$ROUTER_SH "mkdir -p -m 700 /tmp/sewr; chmod 700 /tmp/sewr; echo '{}' > $MARK"
call "$N" sewr notices
check 'the marker: reboot_pending true' '.result[1].reboot_pending == true'
$ROUTER_SH "chmod 777 /tmp/sewr"
call "$N" sewr notices
check 'the marker in a /tmp/sewr others may write: not believed' '.result[1].reboot_pending == false'
$ROUTER_SH "chmod 700 /tmp/sewr"
$ROUTER_SH "rm -f $MARK"

# the job runner: a copy, its sewr.apk's files in T, apk a stand-in that
# writes what the database is after the run
J=0123456789abcdef0123456789abcdef
$ROUTER_SH "set -e; mkdir -p $T/lib/sewr $T/run/sewr-packages; chmod 700 $T/run $T/run/sewr-packages
	cp /usr/share/ucode/sewr/common.uc $T/lib/sewr/
	sed -e \"s|'/usr/bin/apk'|'$T/apk'|\" -e \"s|'/lib/apk/db/installed'|'$T/installed'|\" -e \"s|'/var/run/rpcd'|'$T/run'|\" \
		/usr/share/ucode/sewr/apk.uc > $T/lib/sewr/apk.uc
	sed -e \"s|'/tmp/sewr'|'$T/rb'|\" /usr/libexec/sewr/apk-job > $T/apk-job
	printf '#!/bin/sh\ncat $T/after > $T/installed\n' > $T/apk; chmod 755 $T/apk"
# run ACTION OPTS BEFORE AFTER [keep]: the runner's (keep: T/rb as it is) job with the database before and after apk
run() {
	$ROUTER_SH "set -e; cd $T; [ -n '${5:-}' ] || rm -rf $T/rb; rm -f $T/run/sewr-packages/status
		printf '$3' > installed; printf '$4' > after
		printf '{\"id\":\"$J\",\"action\":\"$1\",\"names\":[\"kmod-veth\"],\"opts\":$2,\"started\":%s}\n' \$(date +%s) > run/sewr-packages/job
		ucode -L '$T/lib/*.uc' $T/apk-job $J $1 \$( [ $1 = upgrade ] && echo kmod-veth ) >/dev/null 2>&1 || true"
}
marked() { $ROUTER_SH "[ -f $T/rb/reboot-needed ]"; }
K1='P:kernel\nV:6.12.1-1\n\nP:kmod-veth\nV:6.12.1-1\n\nP:other\nV:1\n'
K2='P:kernel\nV:6.12.2-1\n\nP:kmod-veth\nV:6.12.2-1\n\nP:other\nV:1\n'
M2='P:kernel\nV:6.12.1-1\n\nP:kmod-veth\nV:6.12.1-2\n\nP:other\nV:1\n'
O2='P:kernel\nV:6.12.1-1\n\nP:kmod-veth\nV:6.12.1-1\n\nP:other\nV:2\n'
run upgrade '{}' "$K1" "$K2"
expect 'job: the kernel replaced, the marker written' marked
expect 'job: its status written as before' "$ROUTER_SH \"grep -q '\\\"id\\\": *\\\"$J\\\"' $T/run/sewr-packages/status\""
run upgrade '{}' "$K1" "$M2"
expect 'job: a module replaced, the marker written' marked
# /tmp/sewr made by another user first (here: open to all): no marker
run_foreign() {
	$ROUTER_SH "rm -rf $T/rb; mkdir -m 777 $T/rb"
	run upgrade '{}' "$K1" "$K2" keep
}
run_foreign
expect 'job: a marker directory others may write, no marker' '! marked'
run upgrade '{}' "$K1" "$O2"
expect 'job: only another package, no marker' '! marked'
run upgrade '{"simulate":true}' "$K1" "$K2"
expect 'job: a simulation, no marker' '! marked'
run update '{}' "$K1" "$K1"
expect 'job: nothing changed, no marker' '! marked'

if [ -n "${HARNESS:-}" ]; then
	# a copy of the plugin reading the test's shadow, mounts and clock
	# notices FILE: its reply for the limited session
	notices() {
		REPLY=$($ROUTER_SH "ucode $HARNESS $1 $S notices 2>&1" | tail -n 1)
		printf '  %-26s %s\n' "harness notices" "$(printf '%s' "$REPLY" | cut -c1-110)" >&2
		REPLY=$(printf '%s' "$REPLY" | sed 's/ status=[0-9]*$//')
	}
	$ROUTER_SH "set -e
		printf 'root:\$5\$saltsalt\$SECRETHASHSECRETHASH:19000:0:99999:7:::\ndaemon:*:0:0:99999:7:::\n' > $T/shadow-set
		printf 'root::19000:0:99999:7:::\n' > $T/shadow-none
		printf 'none / rootfs rw 0 0\nproc /proc proc rw 0 0\n' > $T/mounts-initramfs
		printf '/dev/root /rom squashfs ro 0 0\noverlayfs:/overlay / overlay rw 0 0\n' > $T/mounts-overlay
		for v in set:shadow-set:mounts-overlay:1609459200 none:shadow-none:mounts-initramfs:4102444800; do
			n=\${v%%:*}; r=\${v#*:}; sh=\${r%%:*}; r=\${r#*:}; mt=\${r%%:*}; c=\${r#*:}
			sed -e \"s|'/etc/shadow'|'$T/\$sh'|\" -e \"s|'/proc/self/mounts'|'$T/\$mt'|\" -e \"s|^const CLOCK_SET = [0-9]*;|const CLOCK_SET = \$c;|\" \
				/usr/share/rpcd/ucode/sewr > $T/plugin-\$n.uc
		done"
	notices $T/plugin-set.uc
	check 'harness: a password: root_password true, nothing of it' '.root_password == true and (tostring | test("SECRET|saltsalt|\\$5\\$") | not)'
	check 'harness: an overlay root: initramfs false' '.initramfs == false'
	check 'harness: past 2020: clock_set true' '.clock_set == true'
	# not queued: answered while another call holds the sewr object's queue
	OUT=$($ROUTER_SH "sed 's/^const methods = {\$/&\n\thold: { args: { ubus_rpc_session: \"\" }, call: req => serial(req, reply => null) },/' \
		/usr/share/rpcd/ucode/sewr > $T/plugin-hold.uc; ucode ${HARNESS%/*}/notices-queue.uc $T/plugin-hold.uc $S 2>&1" || true)
	printf '%s\n' "$OUT" | grep -E '^(ok|FAIL) ' || echo 'FAIL notices-queue.uc said nothing'
	printf '%s\n' "$OUT" | grep -q '^FAIL\|^ok' && ! printf '%s\n' "$OUT" | grep -q '^FAIL' || fails=$((fails + 1))
	notices $T/plugin-none.uc
	check 'harness: an empty field: root_password false' '.root_password == false'
	check 'harness: rootfs on /: initramfs true' '.initramfs == true'
	check 'harness: the clock before the threshold: clock_set false' '.clock_set == false'
fi

[ "$fails" -eq 0 ] && echo 'all ok' || echo "$fails failed"
[ "$fails" -eq 0 ]
