#!/bin/sh
# Runs on the router (or dev container): rpcd stalls while the plugin's
# confirm, or its apply, is on its way. The plugin's call to rpcd times out
# after 10 s, but rpcd carries it out once it runs again; the plugin must
# still report what happened.
#
#   sh stall.sh PLUGIN HARNESS     e.g. /usr/share/rpcd/ucode/sewr /tmp/harness.uc
#
# A copy of the plugin, run with the harness (outside rpcd), stops rpcd for
# 12 s right before its `uci confirm` or `uci apply`; rpcd's own copy of
# the plugin then answers `pending`. It applies changes (the system host
# name, rolled back at the end): test routers only. Needs the `limited`
# login (see plugin.sh) with the root password empty.

set -u
PLUGIN=${1:?usage: $0 PLUGIN HARNESS}
HARNESS=${2:?usage: $0 PLUGIN HARNESS}
fails=0
STALLED=/tmp/sewr-stalled.uc

# the copy: stop rpcd for 12 s before the given uci call
stalled() {
	# system() answers 0, so the call after || still runs
	sed "s|call('uci', $1,|system('kill -STOP \$(pidof rpcd); (sleep 12; kill -CONT \$(pidof rpcd)) >/dev/null 2>\&1 \&') \|\| call('uci', $1,|" \
		"$PLUGIN" > "$STALLED"
	grep -q 'kill -STOP' "$STALLED" || { echo "can't find call('uci', $1, in the plugin" >&2; exit 2; }
}

# run [PLUGIN] SID METHOD [JSON]: the harness's output line
run() {
	p=$1; shift
	ucode "$HARNESS" "$p" "$@" 2>&1 | tail -n 1
}

expect() {
	case "$2" in
		$3) echo "ok   $1" ;;
		*) echo "FAIL $1: $2"; fails=$((fails + 1)) ;;
	esac
}

SID=$(ubus call session login '{"username":"limited","password":""}' | jsonfilter -e '@.ubus_rpc_session')
host() { ubus call uci set "{\"ubus_rpc_session\":\"$SID\",\"config\":\"system\",\"section\":\"@system[0]\",\"values\":{\"hostname\":\"$1\"}}"; }
token() { echo "$1" | sed -n 's/.*"token": "\([0-9a-f]*\)".*/\1/p'; }
ORIG=$(uci get system.@system[0].hostname)

case "$(run "$PLUGIN" "$SID" pending)" in
	*'"pending": false'*) ;;
	*) echo "an apply is waiting for confirmation; try again once it has ended" >&2; exit 2 ;;
esac

echo "== a call that waited too long in the plugin's queue: busy, unrun"
# the copy: QUEUE_MAX 0, so every call has waited too long
sed 's|^const QUEUE_MAX = 25;|const QUEUE_MAX = 0;|' "$PLUGIN" > "$STALLED"
grep -q '^const QUEUE_MAX = 0;' "$STALLED" || { echo "can't find QUEUE_MAX in the plugin" >&2; exit 2; }
R=$(run "$STALLED" "$SID" apply '{"timeout":60}')
expect 'apply: busy (queue), not TIMEOUT' "$R" '*"refused": "busy", "what": "queue" }*status=0'
R=$(run "$STALLED" "$SID" confirm '{"token":"x"}')
expect 'confirm: busy (queue)' "$R" '*"refused": "busy", "what": "queue" }*status=0'

echo "== rpcd stalls before the confirm"
host "sewr-stall-$$"
R=$(run "$PLUGIN" "$SID" apply '{"timeout":60}')
expect 'apply' "$R" '*"token"*'
T=$(token "$R")
sleep 5
stalled "method"
R=$(run "$STALLED" "$SID" confirm "{\"token\":\"$T\"}")
expect 'the confirm itself times out (TIMEOUT)' "$R" '*status=7'
sleep 4
R=$(run "$PLUGIN" "$SID" pending)
expect 'after the stall: nothing pending, the last apply confirmed' "$R" '*"pending": false*"result": "confirmed"*'
R=$(run "$PLUGIN" "$SID" confirm "{\"token\":\"$T\"}")
expect 'its token: ended, confirmed' "$R" '*"ended": "confirmed"*'
expect 'the change is kept' "$(uci get system.@system[0].hostname)" "sewr-stall-$$"

echo "== rpcd stalls before the apply"
host "$ORIG"
stalled "'apply', { ubus_rpc_session: sid"
R=$(run "$STALLED" "$SID" apply '{"timeout":60}')
expect 'the apply itself times out (TIMEOUT)' "$R" '*status=7'
sleep 4
R=$(run "$PLUGIN" "$SID" pending)
expect 'after the stall: pending, own, with a token (not foreign)' "$R" '*"pending": true*"own": true*"token"*'
T=$(token "$R")
R=$(run "$PLUGIN" "$SID" rollback "{\"token\":\"$T\"}")
expect 'it can be undone' "$R" '*"ended": "rolled-back"*'
ubus call uci revert "{\"ubus_rpc_session\":\"$SID\",\"config\":\"system\"}"

echo "== LuCI applies between the plugin's check and its apply"
# LuCI's own steps (uci apply, then its slot), from another session, run by
# a copy of the plugin after it found nothing waiting, before its own
# steps; its uci apply is refused then
L=$(ubus call session login '{"username":"limited","password":""}' | jsonfilter -e '@.ubus_rpc_session')
ubus call uci set "{\"ubus_rpc_session\":\"$L\",\"config\":\"system\",\"section\":\"@system[0]\",\"values\":{\"hostname\":\"sewr-luci-$$\"}}"
cat > /tmp/sewr-luci-race.sh <<EOF
ubus call uci apply '{"ubus_rpc_session":"$L","rollback":true,"timeout":60}'
ubus call session set '{"ubus_rpc_session":"00000000000000000000000000000000","values":{"rollback":{"token":"luci-race","session":"$L","timeout":'\$((\$(date +%s) + 60))'}}}'
EOF
sed "s|const now = time(), m = mono();|system('sh /tmp/sewr-luci-race.sh'); const now = time(), m = mono();|" "$PLUGIN" > "$STALLED"
grep -q 'luci-race' "$STALLED" || { echo "can't find the plugin's uci apply" >&2; exit 2; }
host "sewr-race-$$"
R=$(run "$STALLED" "$SID" apply '{"timeout":60}')
expect 'the plugin'"'"'s apply is refused: pending' "$R" '*"refused": "pending" }*status=0'
R=$(ubus call session get '{"ubus_rpc_session":"00000000000000000000000000000000","keys":["rollback"]}')
expect 'LuCI'"'"'s slot is still there' "$R" '*"luci-race"*'
ubus call uci rollback "{\"ubus_rpc_session\":\"$L\"}"
ubus call session set '{"ubus_rpc_session":"00000000000000000000000000000000","values":{"rollback":{}}}'
ubus call uci revert "{\"ubus_rpc_session\":\"$L\",\"config\":\"system\"}"
ubus call uci revert "{\"ubus_rpc_session\":\"$SID\",\"config\":\"system\"}"
ubus call session destroy "{\"ubus_rpc_session\":\"$L\"}"

echo "== an apply that never reaches rpcd (its call times out), looked at after its deadline"
# the copy calls a method uci doesn't have and takes the answer for TIMEOUT
sed "s|call('uci', 'apply', { ubus_rpc_session: sid, rollback: true, timeout }, status => {|call('uci', 'nosuch', { ubus_rpc_session: sid, rollback: true, timeout }, status => { status = status == 3 ? STATUS_TIMEOUT : status;|" \
	"$PLUGIN" > "$STALLED"
grep -q "'nosuch'" "$STALLED" || { echo "can't find the plugin's uci apply" >&2; exit 2; }
host "sewr-never-$$"
R=$(run "$STALLED" "$SID" apply '{"timeout":30}')
expect 'the apply times out (TIMEOUT)' "$R" '*status=7'
R=$(ubus call session get '{"ubus_rpc_session":"00000000000000000000000000000000","keys":["rollback"]}')
case "$R" in
	*token*) echo "FAIL no slot for LuCI to count down: $R"; fails=$((fails + 1)) ;;
	*) echo "ok   no slot for LuCI to count down" ;;
esac
sleep 32
R=$(run "$PLUGIN" "$SID" pending)
expect 'after its deadline: the last apply not applied' "$R" '*"pending": false*"result": "not-applied"*'
ubus call uci revert "{\"ubus_rpc_session\":\"$SID\",\"config\":\"system\"}"

NEVER=/tmp/sewr-never.uc
# a copy whose uci apply never reaches rpcd: it calls a method uci doesn't
# have and takes the answer for TIMEOUT
sed "s|call('uci', 'apply', { ubus_rpc_session: sid, rollback: true, timeout }, status => {|call('uci', 'nosuch', { ubus_rpc_session: sid, rollback: true, timeout }, status => { status = status == 3 ? STATUS_TIMEOUT : status;|" \
	"$PLUGIN" > "$NEVER"
grep -q "'nosuch'" "$NEVER" || { echo "can't find the plugin's uci apply" >&2; exit 2; }

# another client's apply, from another session, outside the plugin (a
# plain `ubus call uci apply`, as LuCI does before writing its slot)
L=$(ubus call session login '{"username":"limited","password":""}' | jsonfilter -e '@.ubus_rpc_session')
foreign_apply() {
	ubus call uci set "{\"ubus_rpc_session\":\"$L\",\"config\":\"system\",\"section\":\"@system[0]\",\"values\":{\"hostname\":\"sewr-foreign-$$\"}}"
	ubus call uci apply "{\"ubus_rpc_session\":\"$L\",\"rollback\":true,\"timeout\":60}"
}
foreign_end() {
	ubus call uci rollback "{\"ubus_rpc_session\":\"$L\"}" 2>/dev/null
	ubus call uci revert "{\"ubus_rpc_session\":\"$L\",\"config\":\"system\"}"
}

echo "== F1: a sewr apply that never happened, then a plain uci apply"
host "sewr-f1-$$"
R=$(run "$NEVER" "$SID" apply '{"timeout":60}')
expect 'the sewr apply times out (TIMEOUT)' "$R" '*status=7'
foreign_apply
R=$(run "$PLUGIN" "$SID" pending)
expect 'pending: the plain apply is foreign, not this session'"'"'s, no token' "$R" '*"pending": true*"foreign": true*'
case "$R" in *token*|*'"own": true'*) echo "FAIL ... $R"; fails=$((fails + 1)) ;; esac
# F3: a confirm attempt with whatever pending handed out, then the other
# client undoes its apply
T=$(token "$R")
sleep 5
run "$PLUGIN" "$SID" confirm "{\"token\":\"$T\"}" >/dev/null
foreign_end
R=$(run "$PLUGIN" "$SID" pending)
expect 'F3: afterwards the sewr apply reads not applied (not confirmed, not ended)' "$R" '*"result": "not-applied"*'
ubus call uci revert "{\"ubus_rpc_session\":\"$SID\",\"config\":\"system\"}"

echo "== F2: LuCI applies between the plugin's look at the slot and its check of rpcd"
host "sewr-f2-$$"
R=$(run "$NEVER" "$SID" apply '{"timeout":60}')
expect 'the sewr apply times out (TIMEOUT)' "$R" '*status=7'
cat > /tmp/sewr-luci-race.sh <<EOF
ubus call uci set '{"ubus_rpc_session":"$L","config":"system","section":"@system[0]","values":{"hostname":"sewr-f2-luci-$$"}}'
ubus call uci apply '{"ubus_rpc_session":"$L","rollback":true,"timeout":60}'
ubus call session set '{"ubus_rpc_session":"00000000000000000000000000000000","values":{"rollback":{"token":"luci-race","session":"$L","timeout":'\$((\$(date +%s) + 60))'}}}'
EOF
sed "s|call('uci', 'apply', { ubus_rpc_session: ANONYMOUS|system('sh /tmp/sewr-luci-race.sh') \|\| call('uci', 'apply', { ubus_rpc_session: ANONYMOUS|" "$PLUGIN" > "$STALLED"
grep -q 'luci-race' "$STALLED" || { echo "can't find the plugin's check of rpcd" >&2; exit 2; }
run "$STALLED" "$SID" pending >/dev/null
R=$(ubus call session get '{"ubus_rpc_session":"00000000000000000000000000000000","keys":["rollback"]}')
expect 'LuCI'"'"'s slot is still LuCI'"'"'s' "$R" '*"luci-race"*'
foreign_end
ubus call session set '{"ubus_rpc_session":"00000000000000000000000000000000","values":{"rollback":{}}}'
ubus call uci revert "{\"ubus_rpc_session\":\"$SID\",\"config\":\"system\"}"
run "$PLUGIN" "$SID" pending >/dev/null
echo "== takeover: the applying session was destroyed, then a plain uci apply"
S2=$(ubus call session login '{"username":"limited","password":""}' | jsonfilter -e '@.ubus_rpc_session')
ubus call uci set "{\"ubus_rpc_session\":\"$S2\",\"config\":\"system\",\"section\":\"@system[0]\",\"values\":{\"hostname\":\"sewr-gone-$$\"}}"
R=$(run "$NEVER" "$S2" apply '{"timeout":60}')
expect 'the sewr apply times out (TIMEOUT)' "$R" '*status=7'
ubus call session destroy "{\"ubus_rpc_session\":\"$S2\"}"
foreign_apply
R=$(run "$PLUGIN" "$L" pending)
expect 'pending: the plain apply is foreign' "$R" '*"pending": true*"foreign": true*'
foreign_end
run "$PLUGIN" "$SID" pending >/dev/null

echo "== takeover: nothing staged"
R=$(run "$NEVER" "$SID" apply '{"timeout":60}')
expect 'apply with nothing staged: NO_DATA, not TIMEOUT' "$R" '*status=5'
foreign_apply
R=$(run "$PLUGIN" "$L" pending)
expect 'pending: the plain apply is foreign' "$R" '*"pending": true*"foreign": true*'
foreign_end
run "$PLUGIN" "$SID" pending >/dev/null

echo "== takeover: the changes reverted in the gap"
host "sewr-reverted-$$"
R=$(run "$NEVER" "$SID" apply '{"timeout":60}')
expect 'the sewr apply times out (TIMEOUT)' "$R" '*status=7'
ubus call uci revert "{\"ubus_rpc_session\":\"$SID\",\"config\":\"system\"}"
foreign_apply
R=$(run "$PLUGIN" "$L" pending)
expect 'pending: the plain apply is foreign' "$R" '*"pending": true*"foreign": true*'
foreign_end
run "$PLUGIN" "$SID" pending >/dev/null

echo "== takeover: carried out late, the same change staged again meanwhile"
host "sewr-again-$$"
stalled "'apply', { ubus_rpc_session: sid"
R=$(run "$STALLED" "$SID" apply '{"timeout":60}')
expect 'the apply itself times out (TIMEOUT)' "$R" '*status=7'
sleep 4
host "sewr-again-$$"
R=$(run "$PLUGIN" "$SID" pending)
expect 'pending: this session'"'"'s, with a token' "$R" '*"pending": true*"own": true*"token"*'
T=$(token "$R")
run "$PLUGIN" "$SID" rollback "{\"token\":\"$T\"}" >/dev/null
ubus call uci revert "{\"ubus_rpc_session\":\"$SID\",\"config\":\"system\"}"

echo "== an ended apply recorded while LuCI writes its slot"
host "sewr-ending-$$"
R=$(run "$PLUGIN" "$SID" apply '{"timeout":30}')
expect 'apply' "$R" '*"token"*'
sleep 33
# rpcd's timer has run out; LuCI applies just as the plugin records that
cat > /tmp/sewr-luci-race.sh <<EOF
ubus call uci set '{"ubus_rpc_session":"$L","config":"system","section":"@system[0]","values":{"hostname":"sewr-ending-luci-$$"}}'
ubus call uci apply '{"ubus_rpc_session":"$L","rollback":true,"timeout":60}'
ubus call session set '{"ubus_rpc_session":"00000000000000000000000000000000","values":{"rollback":{"token":"luci-race","session":"$L","timeout":'\$((\$(date +%s) + 60))'}}}'
EOF
sed "s|record(s, gone(s), ended,|system('sh /tmp/sewr-luci-race.sh') \|\| record(s, gone(s), ended,|" "$PLUGIN" > "$STALLED"
grep -q 'luci-race' "$STALLED" || { echo "can't find the plugin's record of an ended apply" >&2; exit 2; }
run "$STALLED" "$SID" pending >/dev/null
R=$(ubus call session get '{"ubus_rpc_session":"00000000000000000000000000000000","keys":["rollback"]}')
expect 'LuCI'"'"'s slot is still LuCI'"'"'s' "$R" '*"luci-race"*'
foreign_end
ubus call session set '{"ubus_rpc_session":"00000000000000000000000000000000","values":{"rollback":{}}}'
ubus call uci revert "{\"ubus_rpc_session\":\"$SID\",\"config\":\"system\"}"
run "$PLUGIN" "$SID" pending >/dev/null

ubus call session destroy "{\"ubus_rpc_session\":\"$L\"}"

echo "== F3: a confirm rpcd refuses leaves no intent behind"
# the slot names another session than the one rpcd waits for, so rpcd
# refuses the plugin's uci confirm; then the apply is undone outside the
# plugin, which must not read as confirmed
L=$(ubus call session login '{"username":"limited","password":""}' | jsonfilter -e '@.ubus_rpc_session')
host "sewr-f3-$$"
R=$(run "$PLUGIN" "$SID" apply '{"timeout":60}')
T=$(token "$R")
cat > /tmp/sewr-reslot.uc <<EOF
import { connect } from 'ubus';
const u = connect();
const s = u.call('session', 'get', { ubus_rpc_session: '00000000000000000000000000000000', keys: [ 'rollback' ] }).values.rollback;
s.session = '$L';
u.call('session', 'set', { ubus_rpc_session: '00000000000000000000000000000000', values: { rollback: s } });
EOF
ucode /tmp/sewr-reslot.uc
sleep 5
R=$(run "$PLUGIN" "$SID" confirm "{\"token\":\"$T\"}")
expect 'the confirm is refused by rpcd: a failure (UNKNOWN_ERROR), not an ACL answer' "$R" '*status=9'
ubus call uci rollback "{\"ubus_rpc_session\":\"$SID\"}"
R=$(run "$PLUGIN" "$SID" confirm "{\"token\":\"$T\"}")
expect 'undone outside the plugin: ended, not confirmed' "$R" '*"ended": "ended"*'
ubus call uci revert "{\"ubus_rpc_session\":\"$SID\",\"config\":\"system\"}"
ubus call session destroy "{\"ubus_rpc_session\":\"$L\"}"

echo "== putting the host name back"
host "$ORIG"
T=$(token "$(run "$PLUGIN" "$SID" apply '{"timeout":60}')")
sleep 5
run "$PLUGIN" "$SID" confirm "{\"token\":\"$T\"}" >/dev/null
ubus call session destroy "{\"ubus_rpc_session\":\"$SID\"}"
expect 'host name back' "$(uci get system.@system[0].hostname)" "$ORIG"

[ $fails -eq 0 ] && echo "all checks passed" || { echo "$fails checks failed"; exit 1; }
