#!/bin/sh
# rpcd's main loop survives a sewr callback that throws. In ucode, an
# exception in a uloop or ubus callback with no handler (uloop.guard(),
# ubus.guard()) ends rpcd's main loop: rpcd exits, every session goes and
# so does rpcd's rollback of an apply that waits. A test-only part
# (guard-part.uc, put in as /usr/share/sewr/rpcd/sewr-guardtest and loaded
# by the sewr plugin into its VM) throws from a common.repeat() tick, from
# a bare uloop timer and from a ubus callback; after each, rpcd has the
# same pid, an apply with rollback still waits, the session is still
# valid and the sewr objects are still there. A repeat() timer whose tick
# threw goes on; one whose every tick throws stops after 10 in a row, and
# logs two lines, not one per tick.
#
#   ROUTER_SH='podman exec -i sewr-dev sh -c' packages/sewr/tests/guard.sh URL
#
#   URL  e.g. http://127.0.0.1:8188
#
# It applies a change with rollback (the system host name) and rolls it
# back at the end, and restarts rpcd twice (sessions go): the dev
# container or a test router only. Needs curl and jq; the root password
# in PASSWORD, empty by default.

set -eu
BASE=${1:?usage: $0 URL}
URL=$BASE/ubus
PASSWORD=${PASSWORD:-}
HERE=$(dirname "$0")
ROUTER_SH=${ROUTER_SH:?ROUTER_SH: how to run a shell on the router}
PART=/usr/share/sewr/rpcd/sewr-guardtest
fails=0

router() { $ROUTER_SH "$1"; }

call() { # SID OBJECT METHOD [JSON]: REPLY holds the reply
	args=${4:-}
	[ -n "$args" ] || args='{}'
	REPLY=$(printf '%s' "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"call\",\"params\":[\"$1\",\"$2\",\"$3\",$args]}" |
		curl -s "$URL" -H 'Content-Type: application/json' --data-binary @-)
}

ok() { echo "ok   $1"; }
fail() { echo "FAIL $1: $2"; fails=$((fails + 1)); }

case $(router 'ubus call system board' | jq -r .board_name) in
	sewr-dev-container) ;;
	*) [ -n "${TEST_ROUTER:-}" ] || { echo 'not the dev container (TEST_ROUTER=1 for a test router)' >&2; exit 2; } ;;
esac

ORIG=$(router 'uci get system.@system[0].hostname')

setup() {
	$ROUTER_SH "cat > $PART" < "$HERE/guard-part.uc"
	router "chmod 644 $PART; /etc/init.d/rpcd restart" >/dev/null 2>&1
	sleep 2
}

# the part goes, and the host name is put back if an apply's rollback was
# lost with rpcd
teardown() {
	router "rm -f $PART
		if [ \"\$(uci get system.@system[0].hostname)\" != '$ORIG' ]; then
			uci set system.@system[0].hostname='$ORIG'; uci commit system; reload_config
		fi
		/etc/init.d/rpcd restart" >/dev/null 2>&1
}
trap teardown EXIT
trap 'exit 130' INT TERM

# the system log's lines with TEXT in them, since this run's start
MARK=guard.sh-$$-$(date +%s)
logged() { router "logread | sed -n '/$MARK/,\$p' | grep -c -F '$1'" || :; }
loglines() { router "logread | sed -n '/$MARK/,\$p'"; }

setup
router "logger -t sewr-test $MARK"
router "ubus list guardtest" >/dev/null 2>&1 || { echo "the test part didn't load (see logread)" >&2; exit 1; }
call 00000000000000000000000000000000 session login "{\"username\":\"root\",\"password\":\"$PASSWORD\"}"
S=$(printf '%s' "$REPLY" | jq -r '.result[1].ubus_rpc_session')
[ "$S" != null ] || { echo "can't log in" >&2; exit 1; }

echo "== an apply with rollback, waiting"
call "$S" uci set '{"config":"system","section":"@system[0]","values":{"hostname":"guardtest"}}'
call "$S" sewr apply '{"timeout":180}'
TOKEN=$(printf '%s' "$REPLY" | jq -r '.result[1].token // empty')
if [ -n "$TOKEN" ]; then ok 'applied'; else fail 'applied' "$REPLY"; fi
PID=$(router 'pidof rpcd')

# the anonymous session's uci apply with rollback (as the sewr plugin
# asks): PERMISSION_DENIED (ubus exits 250) while an apply waits, NO_DATA
# (251) when none does (that session never has changes)
waiting() {
	rc=0
	router 'ubus call uci apply "{\"ubus_rpc_session\":\"00000000000000000000000000000000\",\"rollback\":true,\"timeout\":30}"' >/dev/null 2>&1 || rc=$?
	[ "$rc" = 250 ]
}
if waiting; then ok 'rpcd waits for a confirm'; else fail 'rpcd waits for a confirm' "uci apply answered $rc"; fi

# after WHAT: rpcd as it was
survived() {
	sleep 2
	now=$(router 'pidof rpcd' || :)
	if [ "$now" = "$PID" ]; then ok "$1: rpcd's pid unchanged"; else fail "$1: rpcd's pid unchanged" "$PID, now '$now'"; fi
	if waiting; then ok "$1: the apply still waits"; else fail "$1: the apply still waits" "uci apply answered $rc"; fi
	call "$S" sewr pending
	if [ "$(printf '%s' "$REPLY" | jq -r '.result[1].token')" = "$TOKEN" ]; then ok "$1: the session is valid, sewr pending has the apply"; else fail "$1: the session is valid, sewr pending has the apply" "$REPLY"; fi
	call "$S" uci get '{"config":"system","section":"@system[0]","option":"hostname"}'
	if [ "$(printf '%s' "$REPLY" | jq -r '.result[1].value')" = guardtest ]; then ok "$1: the change is still in place"; else fail "$1: the change is still in place" "$REPLY"; fi
	list=$(router 'ubus list' | grep -c -x -e sewr -e sewr-monitor -e sewr-packages -e sewr-backup -e sewr-firmware -e guardtest || :)
	if [ "$list" = 6 ]; then ok "$1: the sewr objects are listed"; else fail "$1: the sewr objects are listed" "$list of 6"; fi
	# (rpcd gone: wait for procd to start it again, so the next step
	# shows what it does on its own)
	if [ "$now" != "$PID" ]; then
		i=0
		until router 'ubus list guardtest' >/dev/null 2>&1 || [ $i -ge 30 ]; do sleep 1; i=$((i + 1)); done
		PID=$(router 'pidof rpcd' || :)
	fi
}

echo "== a repeat() tick that throws (the 1st and the 3rd of 6)"
router 'ubus call guardtest tick_throws' >/dev/null 2>&1 || :
survived 'tick'
R=$(router 'ubus call guardtest state' 2>&1 || :)
if [ "$(printf '%s' "$R" | jq -r .ticks 2>/dev/null)" = 6 ]; then ok 'the timer went on after its throws, to its end'; else fail 'the timer went on after its throws, to its end' "$R"; fi
N=$(logged 'guardtest: tick 1 throws')
if [ "$N" = 1 ]; then ok 'the throw is logged'; else fail 'the throw is logged' "$N lines"; fi

echo "== a repeat() tick that always throws"
router 'ubus call guardtest always_throws' >/dev/null 2>&1 || :
survived 'always'
R=$(router 'ubus call guardtest state' 2>&1 || :)
if [ "$(printf '%s' "$R" | jq -r .always 2>/dev/null)" = 10 ]; then ok 'it stopped after 10 throws in a row'; else fail 'it stopped after 10 throws in a row' "$R"; fi
N=$(logged 'guardtest: always throws')
if [ "$N" = 2 ]; then ok 'two lines logged (the first throw, the stop)'; else fail 'two lines logged (the first throw, the stop)' "$N lines"; fi
N=$(loglines | grep -F '10 times in a row; the timer stops' | grep -c -F '(8 more since the last line)' || :)
if [ "$N" = 1 ]; then ok 'the stop counts the 8 throws not logged'; else fail 'the stop counts the 8 throws not logged' "$N lines"; fi
echo "== the same timer started again"
router 'ubus call guardtest always_throws' >/dev/null 2>&1 || :
survived 'again'
R=$(router 'ubus call guardtest state' 2>&1 || :)
if [ "$(printf '%s' "$R" | jq -r .always 2>/dev/null)" = 20 ]; then ok 'another 10 throws before it stops'; else fail 'another 10 throws before it stops' "$R"; fi
N=$(logged 'guardtest: always throws')
if [ "$N" = 3 ]; then ok 'one more line: the stop'; else fail 'one more line: the stop' "$N lines"; fi
N=$(loglines | grep -F '10 times in a row; the timer stops' | grep -c -F '(9 more since the last line)' || :)
if [ "$N" = 1 ]; then ok 'the stop counts the 9 throws not logged'; else fail 'the stop counts the 9 throws not logged' "$N lines"; fi
N=$(logged 'guardtest (always): a timer')
if [ "$N" = 3 ]; then ok 'its lines name the timer'; else fail 'its lines name the timer' "$N lines"; fi

echo "== a bare uloop timer that throws: the VM's guard"
router 'ubus call guardtest uloop_throws' >/dev/null 2>&1 || :
survived 'uloop'
N=$(logged 'guardtest: a bare uloop timer throws (bare_fail in')
if [ "$N" = 1 ]; then ok 'logged by the guard, with the function'"'"'s name'; else fail 'logged by the guard, with the function'"'"'s name' "$N lines"; fi

echo "== a ubus callback that throws: the VM's guard"
R=$(router 'ubus call guardtest ubus_throws' 2>&1 || :)
if [ "$(printf '%s' "$R" | jq -r .sent 2>/dev/null)" = true ]; then ok 'the call was sent'; else fail 'the call was sent' "$R"; fi
survived 'ubus'
N=$(logged 'guardtest: a ubus data callback throws')
if [ "$N" = 1 ]; then ok 'logged by the guard'; else fail 'logged by the guard' "$N lines"; fi

echo "== the apply rolled back"
call "$S" sewr rollback "{\"token\":\"$TOKEN\"}"
if [ "$(printf '%s' "$REPLY" | jq -r '.result[0]')" = 0 ]; then ok 'rolled back'; else fail 'rolled back' "$REPLY"; fi
H=$(router 'uci get system.@system[0].hostname')
if [ "$H" = "$ORIG" ]; then ok 'the host name is back'; else fail 'the host name is back' "$H"; fi

echo
[ $fails -eq 0 ] && echo "all passed" || echo "$fails failed"
[ $fails -eq 0 ]
