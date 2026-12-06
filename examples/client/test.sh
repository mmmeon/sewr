#!/bin/sh
# Runs the example client (sewr-example.py) against the dev container and
# checks what it does: each command, the logins it's refused for, and
# set-hostname through every outcome docs/api.md's rules name. The outcomes
# a router won't give on request (busy, an uncertain TIMEOUT, a session
# lost part way, an apply that turns out to be another session's) are
# brought about by wrapping the example's one call function: the router
# still answers every call that's made.
#
#   examples/client/test.sh URL
#
#   URL       e.g. http://127.0.0.1:8188 (the dev container)
#   PASSWORD  root's password, default empty
#
# Needs python3, curl and jq, and the dev container's test logins
# (`limited`, `viewer`, `noaccess`, with root's password; ./dev.sh up adds
# them). It applies host names and puts the old one back: it refuses
# anything but the dev container.

set -u
MODE=
case ${1:-} in --apply-as-root) MODE=$1; shift ;; esac
URL=${1:?usage: $0 URL}
URL=${URL%/}
[ -z "$MODE" ] || shift
HERE=$(cd "$(dirname "$0")" && pwd)
export SEWR_USER=root SEWR_PASSWORD="${PASSWORD:-}"
ANON=00000000000000000000000000000000
P=ex$$ # host names unique to this run
fails=0

ok() { echo "ok   $1"; }
fail() { echo "FAIL $1"; fails=$((fails + 1)); }

# call SESSION OBJECT METHOD [ARGS]: one ubus call; the JSON-RPC reply
call() {
	jq -nc --arg s "$1" --arg o "$2" --arg m "$3" --argjson a "${4:-null}" \
		'{jsonrpc: "2.0", id: 1, method: "call", params: [$s, $o, $m, ($a // {})]}' |
	curl -s "$URL/ubus" -H 'Content-Type: application/json' -d @-
}
login() {
	call $ANON session login "$(jq -nc --arg u "$1" --arg p "$SEWR_PASSWORD" '{username: $u, password: $p}')" |
		jq -r '.result[1].ubus_rpc_session // empty'
}
# test.sh --apply-as-root URL NAME FILE: root signs in, stages NAME and
# applies; the session and the token go to FILE (quickstart.sh's hook below)
if [ "$MODE" = --apply-as-root ]; then
	s=$(login root)
	sec=$(call "$s" uci get '{"config":"system","type":"system"}' | jq -r '.result[1].values | keys[0]')
	call "$s" uci set "{\"config\":\"system\",\"section\":\"$sec\",\"values\":{\"hostname\":\"$1\"}}" >/dev/null
	echo "$s $(call "$s" sewr apply '{"timeout":60}' | jq -r '.result[1].token')" >"$2"
	exit 0
fi
# logout SESSION: session destroy, unless an apply waits that's this session's:
# rpcd hands a root login root's applying session, which may be another client's
logout() {
	call "$1" sewr pending | jq -e '.result[1].own' >/dev/null || call "$1" session destroy >/dev/null
}
# the host name in the system config (the dev container's kernel keeps its own)
hostname() {
	s=$(login root)
	call "$s" uci get '{"config":"system","type":"system"}' | jq -r '.result[1].values[].hostname'
	logout "$s"
}
# an apply of root's left waiting (a failed run, a simulated other client):
# rolled back (only root's own: rpcd hands a root login root's applying
# session), with what it staged again. In the dev container that may also
# be a developer's own sewr-web apply, signed in as root
clear_pending() {
	s=$(login root)
	t=$(call "$s" sewr pending | jq -r 'select(.result[1].own) | .result[1].token // empty')
	if [ -n "$t" ]; then
		echo "  an apply of root's waits: rolling it back"
		call "$s" sewr rollback "{\"token\":\"$t\"}" >/dev/null
		call "$s" uci revert '{"config":"system"}' >/dev/null
	fi
	logout "$s"
}

# example EXPECTED-STATUS PATTERN DESCRIPTION ARGS...: run it as $SEWR_USER;
# its status must be EXPECTED-STATUS and its output (stdout and stderr) match PATTERN
example() {
	want=$1 pattern=$2 what=$3
	shift 3
	OUT=$(python3 -I "$HERE/sewr-example.py" "$URL" "$@" 2>&1)
	got=$?
	if [ "$got" -eq "$want" ] && printf '%s\n' "$OUT" | grep -Eq "$pattern"; then ok "$what"; else
		fail "$what: status $got, wanted $want and /$pattern/"
		printf '%s\n' "$OUT" | sed 's/^/     | /'
	fi
}

# simulate MODE EXPECTED-STATUS PATTERN DESCRIPTION ARGS...: the same, with the example's
# Router.call wrapped once at the point MODE names
simulate() {
	mode=$1 want=$2 pattern=$3 what=$4
	shift 4
	OUT=$(python3 -I -B - "$HERE/sewr-example.py" "$mode" "$URL" "$@" 2>&1 <<-'EOF'
	import importlib.util, sys
	spec = importlib.util.spec_from_file_location('example', sys.argv[1])
	ex = importlib.util.module_from_spec(spec)
	spec.loader.exec_module(ex)
	mode, real, done = sys.argv[2], ex.Router.call, set()

	def call(self, obj, method, args=None):
	    m = f'{obj} {method}'
	    first = m not in done
	    done.add(m)
	    if first and mode == 'busy' and m == 'sewr apply':
	        return {'refused': 'busy', 'what': 'queue'}  # not sent: the queue was full
	    if first and mode == 'apply-timeout' and m == 'sewr apply':
	        real(self, obj, method, args)  # carried out, but the reply said TIMEOUT
	        raise ex.UbusError('status', 7, m)
	    if first and mode == 'confirm-timeout' and m == 'sewr confirm':
	        real(self, obj, method, args)
	        raise ex.UbusError('status', 7, m)
	    if first and mode in ('lost-before-apply', 'lost-after-apply') and \
	            m == ('sewr apply' if mode == 'lost-before-apply' else 'sewr confirm'):
	        real(self, 'session', 'destroy')  # the session ends (a timeout, an rpcd restart)
	    if first and mode == 'relogin-other' and m == 'sewr apply':
	        # the session ends before apply, and meanwhile another client of
	        # the same login (root) applies a name of its own
	        real(self, 'session', 'destroy')
	        o = ex.Router(self.url[:-len('/ubus')], self.user, self.password)
	        o.login()
	        sec, _ = ex.system_section(o)
	        real(o, 'uci', 'set', {'config': 'system', 'section': sec, 'values': {'hostname': sys.argv[-1] + '-other'}})
	        real(o, 'sewr', 'apply', {'timeout': 60})
	    elif not first and mode == 'relogin-other' and m == 'sewr apply':
	        real(self, obj, method, args)  # and the second apply answers TIMEOUT
	        raise ex.UbusError('status', 7, m)
	    if first and mode == 'pending-race' and m == 'sewr apply':
	        # between the example's check and its apply, another login applies
	        o = ex.Router(self.url[:-len('/ubus')], 'limited', self.password)
	        o.login()
	        sec, _ = ex.system_section(o)
	        real(o, 'uci', 'set', {'config': 'system', 'section': sec, 'values': {'hostname': sys.argv[-1] + '-race'}})
	        a = real(o, 'sewr', 'apply', {'timeout': 60})
	        print(f'OTHER {o.sid} {a["token"]}', file=sys.stderr)
	    if first and mode == 'other-session' and m == 'sewr rollback':
	        other = ex.Router(self.url[:-len('/ubus')], 'limited', self.password)
	        other.login()  # signed in again, as another login: the apply isn't this session's
	        self.sid = other.sid
	    return real(self, obj, method, args)

	ex.Router.call = call
	sys.exit(ex.main(sys.argv[3:]))
	EOF
	)
	got=$?
	if [ "$got" -eq "$want" ] && printf '%s\n' "$OUT" | grep -Eq "$pattern"; then ok "$what"; else
		fail "$what: status $got, wanted $want and /$pattern/"
		printf '%s\n' "$OUT" | sed 's/^/     | /'
	fi
}
# is_name NAME DESCRIPTION: the router's host name is NAME
is_name() {
	now=$(hostname)
	if [ "$now" = "$1" ]; then ok "$2"; else fail "$2: the host name is $now, not $1"; fi
}

# on a failure or Ctrl-C too: no apply left waiting, the old host name back
OLD=
restore() {
	clear_pending
	[ -z "$OLD" ] || [ "$(hostname)" = "$OLD" ] ||
		python3 -I -B "$HERE/sewr-example.py" "$URL" set-hostname "$OLD" >/dev/null 2>&1
}
trap restore EXIT
trap 'exit 130' INT TERM

s=$(login root)
[ -n "$s" ] || { echo "can't sign in as root at $URL"; exit 1; }
board=$(call "$s" system board | jq -r '.result[1].board_name')
logout "$s"
[ "$board" = sewr-dev-container ] || { echo "$URL isn't the dev container (board $board): refusing to change it"; exit 1; }
clear_pending
OLD=$(hostname)
echo "the host name is $OLD"

echo '# reading'
example 0 '^sewr (dev|[0-9.]+-r[0-9]+), api 1, definition format 2$' 'info: version, api and format'
example 0 '^objects: .*\bsewr sewr-backup ' 'info: the objects'
example 0 "^[^ ]+: " 'status: the board' status
example 0 '^up .* load .* memory .* MiB available' 'status: uptime, load and memory' status
example 0 ' rx .* MiB  tx .* MiB' 'status: traffic, sewr-monitor granted to root' status
example 0 '^nothing waits' 'pending: nothing' pending
SEWR_USER=noaccess example 0 '^traffic: not granted \(sewr-monitor\)' 'status as a login with only sewr: no traffic' status
# (not a wrong password: rpcd lets anything in for a login whose password is empty, root's here)
SEWR_USER=nobody-$P example 1 'login failed: wrong user or password' 'an unknown login'
SEWR_USER=viewer example 1 'uci set: rpc -32002 \(not granted to this login\)' 'set-hostname as a read-only login: not granted' set-hostname "$P-v"
is_name "$OLD" '... and nothing changed'

echo '# set-hostname'
example 0 'apply: confirmed' 'set-hostname: applied and confirmed' set-hostname "$P-a"
is_name "$P-a" '... the new name stays'
example 0 'already' 'set-hostname: the same name again' set-hostname "$P-a"
example 0 'apply: rolled-back' 'set-hostname --undo: applied and rolled back' set-hostname "$P-b" --undo --timeout 30
is_name "$P-a" '... the name before stays'
example 2 'not a host name' 'set-hostname: a bad name' set-hostname "bad_$P"

echo '# another session applied first'
s=$(login limited)
sec=$(call "$s" uci get '{"config":"system","type":"system"}' | jq -r '.result[1].values | keys[0]')
call "$s" uci set "{\"config\":\"system\",\"section\":\"$sec\",\"values\":{\"hostname\":\"$P-l\"}}" >/dev/null
t=$(call "$s" sewr apply '{"timeout":60}' | jq -r '.result[1].token')
example 3 "not now: another session's apply waits" 'set-hostname while another apply waits: not now' set-hostname "$P-c"
example 0 "another session's apply waits: [0-9]+ s until it rolls back" 'pending: another session'"'"'s' pending
call "$s" sewr rollback "{\"token\":\"$t\"}" | jq -e '.result[1].ended == "rolled-back"' >/dev/null &&
	ok '... which it rolls back' || fail '... which it rolls back'
call "$s" session destroy >/dev/null
is_name "$P-a" '... the name before stays'

echo "# root's own apply waiting in another client (rpcd hands root that session)"
s=$(login root)
sec=$(call "$s" uci get '{"config":"system","type":"system"}' | jq -r '.result[1].values | keys[0]')
call "$s" uci set "{\"config\":\"system\",\"section\":\"$sec\",\"values\":{\"hostname\":\"$P-r\"}}" >/dev/null
t=$(call "$s" sewr apply '{"timeout":60}' | jq -r '.result[1].token')
example 0 '^sewr ' 'info meanwhile' info
example 0 '^[^ ]+: ' 'status meanwhile' status
example 0 "this session's apply waits" "pending meanwhile: it's this session's" pending
example 3 "not now: this session's apply waits" "set-hostname meanwhile: not now" set-hostname "$P-s"
sleep 4
call "$s" sewr confirm "{\"token\":\"$t\"}" | jq -e '.result[1].confirmed' >/dev/null &&
	ok '... and the other client still confirms it: its session wasn'"'"'t signed out' ||
	fail '... and the other client still confirms it: its session wasn'"'"'t signed out'
call "$s" session destroy >/dev/null
is_name "$P-r" '... the name it applied'

echo '# what the router answers only sometimes'
simulate busy 0 'busy \(queue\), trying again' 'busy: tried again' set-hostname "$P-d"
is_name "$P-d" '... and applied'
simulate apply-timeout 0 'apply: confirmed' 'apply answers TIMEOUT: pending says it waits, confirmed' set-hostname "$P-e"
is_name "$P-e" '... and applied'
simulate confirm-timeout 0 'apply: confirmed' 'confirm answers TIMEOUT: asked again with the token, the plugin says confirmed' set-hostname "$P-f"
is_name "$P-f" '... and applied'
simulate lost-before-apply 0 'logging in again, staging again' 'the session ends before apply: staged again' set-hostname "$P-g"
is_name "$P-g" '... and applied'
simulate lost-after-apply 0 'the session ended: logging in again' 'the session ends after apply: confirmed from a new one' set-hostname "$P-h"
is_name "$P-h" '... and applied'
simulate relogin-other 3 "not now: this session's apply waits" 'the session ends, and another client of the login applies meanwhile: not taken for ours' set-hostname "$P-j"
is_name "$P-j-other" "... the other client's apply waits (not confirmed by the example)"
clear_pending
is_name "$P-h" '... and, rolled back, the name before'
simulate other-session 3 'only it may undo it' "rollback from another session: not_own" set-hostname "$P-i" --undo
clear_pending
is_name "$P-h" '... and undone'

echo '# another login applies between the check and the apply'
simulate pending-race 3 'stays staged \(uci revert is refused while an apply waits\)' 'refused pending, and the revert refused too: not now, the change left staged' set-hostname "$P-k"
set -- $(printf '%s\n' "$OUT" | sed -n 's/^OTHER //p')
call "$1" sewr rollback "{\"token\":\"$2\"}" | jq -e '.result[1].ended == "rolled-back"' >/dev/null &&
	ok '... the other login rolls its apply back' || fail '... the other login rolls its apply back'
call "$1" uci revert '{"config":"system"}' >/dev/null
call "$1" session destroy >/dev/null
is_name "$P-h" '... the name before stays'

echo "# quickstart.sh while root applies from another client just before its sign-in"
QS=$(mktemp)
QUICKSTART_HOOK="sh $HERE/test.sh --apply-as-root $URL $P-q $QS" PASSWORD=$SEWR_PASSWORD \
	"$HERE/quickstart.sh" "$URL" >/dev/null 2>&1
rc=$?
[ "$rc" -eq 3 ] && ok 'quickstart.sh stops at its check (exit 3)' || fail "quickstart.sh stops at its check: exit $rc"
read -r s t <"$QS"
rm -f "$QS"
sleep 4
call "$s" sewr confirm "{\"token\":\"$t\"}" | jq -e '.result[1].confirmed' >/dev/null &&
	ok "... and the other client's session still confirms its apply" || fail "... and the other client's session still confirms its apply"
call "$s" session destroy >/dev/null
is_name "$P-q" '... the name it applied'

echo '# the old name back'
example 0 'apply: confirmed' "set-hostname $OLD" set-hostname "$OLD"
clear_pending
is_name "$OLD" "... it's $OLD again"

[ "$fails" -eq 0 ] && echo "example client: all passed" || echo "example client: $fails failed"
[ "$fails" -eq 0 ]
