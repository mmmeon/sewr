#!/bin/sh
# Checks the watch on the configs (sewr drift and drift_seen, the sewr
# object's apply marking and confirm moving it; api/ubus/procedures.md,
# Drift) over uhttpd's /ubus, and its files on the router: the ACL (drift
# the sewr group's read, drift_seen sewr-settings' write); nothing watched
# says nothing and a read writes nothing; an apply through sewr confirmed
# through sewr starts the watch and moves it (its configs exactly as
# rpcd committed them), so it never shows; a change committed from the
# command line shows as changed, not marked; drift_seen takes it (only
# what was shown: an older key is a conflict) and is refused while an
# apply waits; an apply rolled back changes nothing; one confirmed with a
# plain uci confirm (as LuCI does), one whose base rpcd applied onto isn't
# the one read while applying, and one of a config with uncommitted uci
# command line changes stay marked (unsure); a config added and removed
# (as a package does) shows so; the ignored configs (luci, ucitrack, rpcd)
# never do; reads write nothing on flash; the files are only root's; a
# mark that can't be written, or a watch that can't be written at a
# confirm, fails neither the apply nor the confirm. Hashed through
# sha256sum, output a child of rpcd's ending cut short is read again, not
# taken as configs gone unreadable. The module's own
# checks run on the router (drift-unit.uc).
#
#   ROUTER_SH='podman exec -i sewr-dev sh -c' packages/sewr/tests/drift.sh URL
#
#   URL     e.g. http://127.0.0.1:8188 (a dev container with the packages linked in)
#
# It applies changes (the system host name and description, put back at
# the end), commits from the command line, and moves the router's watch
# and history aside while it runs (put back at the end): run it against
# the dev container or a test router, never a router in use. ROUTER_SH (a
# shell command on the router) is needed.
#
# Needs curl and jq, and the `limited`, `viewer` and `noaccess` logins
# plugin.sh describes (dev.sh up adds them); the root password in
# PASSWORD, empty by default.

set -eu
URL=${1:?usage: $0 URL}/ubus
PASSWORD=${PASSWORD:-}
ANON=00000000000000000000000000000000
: "${ROUTER_SH:?a shell command on the router, e.g. podman exec -i sewr-dev sh -c}"
D=/etc/sewr/drift
H=/etc/sewr/history
ASIDE=/tmp/sewr-drift-test-aside
P=sewr-drift-$$- # values unique to this run
Z=zzsewrdrift
# ucode's digest module, which sewr.drift prefers to sha256sum
DIGEST=/usr/lib/ucode/digest.so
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

hostname_set() {
	call "$1" uci set "{\"config\":\"system\",\"section\":\"@system[0]\",\"values\":{\"hostname\":\"$2\"}}"
}

# apply SID: the session's staged changes; T: the token
apply() {
	call "$1" sewr apply '{"timeout":60,"client":"terminal"}'
	T=$(printf '%s' "$REPLY" | jq -r '.result[1].token // empty')
}

# confirm SID: T, once the holdoff is over
confirm() {
	sleep 4
	call "$1" sewr confirm "{\"token\":\"$T\"}"
}

# drift SID: what differs; K: its key
drift() {
	call "${1:-$S}" sewr drift
	K=$(printf '%s' "$REPLY" | jq -r '.result[1].key // empty')
}

# nothing differs, watching
NONE='.result[1] | .watching == true and .added == [] and .changed == [] and .removed == [] and .unsure == [] and .unreadable == []'
# only system changed; marked or not
SYS='.result[1] | .watching == true and .added == [] and .changed == ["system"] and .removed == []'

# the watch's files: inode, size and time of each, to tell whether they were written
files() { $ROUTER_SH "ls -li --full-time $D 2>/dev/null" || true; }

S=$(login limited)
V=$(login viewer)
N=$(login noaccess)
[ "$S" != null ] && [ "$V" != null ] && [ "$N" != null ] || { echo "can't log in as limited, viewer and noaccess, see plugin.sh" >&2; exit 1; }
call "$S" uci revert '{"config":"system"}'
call "$S" uci get '{"config":"system","section":"@system[0]"}'
ORIG=$(printf '%s' "$REPLY" | jq -r '.result[1].values.hostname')
ORIG_DESC=$(printf '%s' "$REPLY" | jq -r '.result[1].values.description // empty')

# the router's own watch and history aside while this runs, put back at the end
$ROUTER_SH "[ ! -e $ASIDE ] || { echo '$ASIDE is there: a run that was stopped? move its drift and history back to /etc/sewr first' >&2; exit 1; }
	mkdir -p $ASIDE; [ ! -e $D ] || mv $D $ASIDE/drift; [ ! -e $H ] || mv $H $ASIDE/history"
restore() {
	trap - EXIT INT TERM HUP
	S=$(login limited)
	call "$S" sewr pending
	T=$(printf '%s' "$REPLY" | jq -r '.result[1] | select(.own) | .token // empty')
	[ -z "$T" ] || call "$S" sewr rollback "{\"token\":\"$T\"}"
	call "$S" uci revert '{"config":"system"}'
	$ROUTER_SH "rm -f /etc/config/$Z /etc/config/${Z}net /etc/config/${Z}network /etc/config/luci /etc/config/ucitrack; uci -q delete rpcd.$Z; uci commit rpcd
		uci -q revert system
		uci set system.@system[0].hostname='$ORIG'; if [ -n '$ORIG_DESC' ]; then uci set system.@system[0].description='$ORIG_DESC'; else uci -q delete system.@system[0].description; fi; uci commit system
		rmdir $D/.unsure.json.sewr 2>/dev/null; chmod 700 $D 2>/dev/null
		[ ! -e /usr/bin/sha256sum.sewr-drift-test ] || mv /usr/bin/sha256sum.sewr-drift-test /usr/bin/sha256sum; rm -f /tmp/sewr-drift-test-runs
		[ ! -e $DIGEST.sewr-drift-test ] || { mv $DIGEST.sewr-drift-test $DIGEST; /etc/init.d/rpcd reload; }
		uci -q delete dhcp.@dnsmasq[0].sewr_drift_m2; uci commit dhcp
		mkdir -p /tmp/sewr-drift-test-done && rm -rf /tmp/sewr-drift-test-done/run-$$ && mkdir /tmp/sewr-drift-test-done/run-$$
		[ ! -e $D ] || mv $D /tmp/sewr-drift-test-done/run-$$/drift; [ ! -e $H ] || mv $H /tmp/sewr-drift-test-done/run-$$/history
		[ ! -e $ASIDE/drift ] || mv $ASIDE/drift $D; [ ! -e $ASIDE/history ] || mv $ASIDE/history $H; rmdir $ASIDE" || true
	call "$S" session destroy
	[ "${1:-}" = done ] || { echo "stopped early; the watch and history put back" >&2; exit 130; }
}
trap 'st=$?; [ $st -eq 0 ] || restore' EXIT
trap restore INT TERM HUP

echo "== the module on the router (drift-unit.uc)"
OUT=$($ROUTER_SH "cat > /tmp/sewr-drift-unit.uc; ucode /tmp/sewr-drift-unit.uc; rm -f /tmp/sewr-drift-unit.uc; rm -rf $D" < "$(dirname "$0")/drift-unit.uc" 2>&1 || true)
printf '%s\n' "$OUT" | grep -v '^all passed$' | sed 's/^/  /'
expect 'drift-unit: all passed' '[ "$(printf "%s\n" "$OUT" | tail -n 1)" = "all passed" ]'

echo "== the ACL: drift the sewr group's read, drift_seen sewr-settings' write"
call "$N" sewr drift; check 'the plain status group (noaccess) may read it: not watching' '.result == [0, {watching: false}]'
call "$V" sewr drift; check 'a viewer (read sewr*) may' '.result[0] == 0'
call "$V" sewr drift_seen '{"key":""}'; check '... but may not mark it seen' '.error.code == -32002'
expect 'reading wrote nothing' '[ -z "$(files)" ] && ! $ROUTER_SH "test -e $D"'

echo "== an apply through sewr, confirmed through sewr: the watch starts, from what it committed"
hostname_set "$S" "${P}a"
apply "$S"
call "$S" sewr drift; check 'nothing watched while it waits' '.result[1].watching == false'
confirm "$S"; check 'confirmed' '.result[1].confirmed == true'
drift; check 'watching, nothing differs' "$NONE"
expect 'only root'"'"'s: 0600 in 0700 directories' '[ "$($ROUTER_SH "ls -ld /etc/sewr $D $D/base.json" | awk "{ print \$1, \$3 }" | tr "\n" " ")" = "drwx------ root drwx------ root -rw------- root " ]'
expect 'on flash: digests, no config text (the new host name isn'"'"'t there)' '! $ROUTER_SH "grep -rqF \"${P}a\" $D" && $ROUTER_SH "grep -q sha256 $D/base.json"'

echo "== another apply through sewr: moved, never shown"
hostname_set "$S" "${P}b"
apply "$S"
drift; check 'while it waits: system changed, marked (it may not stay)' "$SYS and .unsure == [\"system\"]"
call "$S" sewr drift_seen "{\"key\":\"$K\"}"; check '... and seen refused while it waits' '.result[1] == {refused: "pending"}'
confirm "$S"; check 'confirmed' '.result[1].confirmed == true'
drift; check 'nothing differs, nothing marked: what rpcd committed is, byte for byte, what sewr made of it again' "$NONE"
expect 'no marks left' '! $ROUTER_SH "test -e $D/unsure.json"'

echo "== reads write nothing on flash"
F=$(files)
drift; drift "$V"; drift "$N"
expect 'the files as they were' '[ "$(files)" = "$F" ]'

echo "== committed from the command line: changed, not marked"
$ROUTER_SH "uci set system.@system[0].description='${P}cli'; uci commit system"
drift; check 'system changed, not unsure' "$SYS and .unsure == []"
OLD=$K
drift
call "$S" sewr drift_seen "{\"key\":\"$K\"}"; check 'seen: nothing differs' "$NONE"
call "$S" sewr drift_seen "{\"key\":\"$OLD\"}"; check 'an older key: conflict' '.result[1] == {refused: "conflict"}'
call "$S" sewr drift_seen '{"key":""}'; check 'no key while watching: conflict' '.result[1] == {refused: "conflict"}'
drift
$ROUTER_SH "uci set system.@system[0].description='${P}cli2'; uci commit system"
call "$S" sewr drift_seen "{\"key\":\"$K\"}"; check 'changed after it was shown: conflict' '.result[1] == {refused: "conflict"}'
drift; check '... and shown' "$SYS and .unsure == []"
call "$S" sewr drift_seen "{\"key\":\"$K\"}"; check 'seen' "$NONE"

echo "== an apply rolled back: nothing changes"
hostname_set "$S" "${P}c"
apply "$S"
sleep 1
call "$S" sewr rollback "{\"token\":\"$T\"}"; check 'rolled back' '.result[1].ended == "rolled-back"'
call "$S" uci revert '{"config":"system"}'
drift; check 'nothing differs' "$NONE"
expect 'system stays marked (it may have been an apply of sewr'"'"'s)' '$ROUTER_SH "grep -q system $D/unsure.json"'
$ROUTER_SH "uci set system.@system[0].description='${P}cli3'; uci commit system"
drift; check 'so a change after it shows as unsure' "$SYS and .unsure == [\"system\"]"
call "$S" sewr drift_seen "{\"key\":\"$K\"}"; check 'seen: the marks go' "$NONE"

echo "== confirmed with a plain uci confirm (as LuCI does): changed, marked"
hostname_set "$S" "${P}d"
apply "$S"
sleep 4
$ROUTER_SH "ubus call uci confirm '{\"ubus_rpc_session\":\"$S\"}'"
drift; check 'system changed, unsure' "$SYS and .unsure == [\"system\"]"
call "$S" sewr drift_seen "{\"key\":\"$K\"}"; check 'seen' "$NONE"

echo "== rpcd applied onto another base than was read while applying: changed, marked"
hostname_set "$S" "${P}e"
apply "$S"
$ROUTER_SH "echo '# committed by something else' >> /var/run/rpcd/snapshot-files/system"
confirm "$S"; check 'confirmed' '.result[1].confirmed == true'
drift; check 'system changed, unsure' "$SYS and .unsure == [\"system\"]"
call "$S" sewr drift_seen "{\"key\":\"$K\"}"

echo "== uncommitted uci command line changes to the config: can't be checked, changed, marked"
$ROUTER_SH "uci set system.@system[0].notes=sewr-drift-cli"
hostname_set "$S" "${P}f"
apply "$S"; confirm "$S"; check 'confirmed' '.result[1].confirmed == true'
$ROUTER_SH "uci revert system"
drift; check 'system changed, unsure' "$SYS and .unsure == [\"system\"]"
call "$S" sewr drift_seen "{\"key\":\"$K\"}"

echo "== committed outside sewr, then an apply through sewr of it: still changed (only said, the mark stays)"
$ROUTER_SH "uci set system.@system[0].description='${P}cli4'; uci commit system"
hostname_set "$S" "${P}g"
apply "$S"; confirm "$S"
drift; check 'system changed, unsure' "$SYS and .unsure == [\"system\"]"
call "$S" sewr drift_seen "{\"key\":\"$K\"}"

echo "== a config added and removed (as a package does): added, removed"
$ROUTER_SH "printf \"config $Z 'main'\n\toption enabled '1'\n\" > /etc/config/$Z"
drift; check "$Z added, not unsure" ".result[1] | .added == [\"$Z\"] and .changed == [] and .unsure == []"
call "$S" sewr drift_seen "{\"key\":\"$K\"}"; check 'seen' "$NONE"
$ROUTER_SH "rm /etc/config/$Z"
drift; check "$Z removed" ".result[1] | .removed == [\"$Z\"] and .added == [] and .changed == []"
call "$S" sewr drift_seen "{\"key\":\"$K\"}"

echo "== the ignored configs: luci, ucitrack, rpcd"
$ROUTER_SH "printf \"config core 'main'\n\" > /etc/config/luci; printf \"config network\n\" > /etc/config/ucitrack; uci set rpcd.$Z=rpcd; uci commit rpcd"
drift; check 'nothing differs' "$NONE"
$ROUTER_SH "rm /etc/config/luci /etc/config/ucitrack; uci delete rpcd.$Z; uci commit rpcd"

echo "== a mark that can't be written: the apply and the confirm answer; the watch stops, said, and an outside change before it isn't swallowed"
$ROUTER_SH "printf \"config $Z 'main'\n\" > /etc/config/$Z"
drift; check "an outside change shown: $Z added" ".result[1].added == [\"$Z\"]"
$ROUTER_SH "mkdir $D/.unsure.json.sewr"
hostname_set "$S" "${P}h"
apply "$S"; check 'applied' '.result[1].token | test("^[0-9a-f]{32}$")'
expect 'logged' '$ROUTER_SH "logread | tail -n 20 | grep -q \"sewr: drift: can.t mark system\""'
drift; check 'stopped, and said so' '.result[1] == {watching: false, stopped: true}'
confirm "$S"; check 'confirmed' '.result[1].confirmed == true'
$ROUTER_SH "rmdir $D/.unsure.json.sewr"
drift; check '... still stopped after a confirm that passed every check (it would take the outside change in, unseen)' '.result[1] == {watching: false, stopped: true}'
call "$S" sewr drift_seen '{"key":""}'; check 'only drift_seen with key '"''"' starts it again' "$NONE"
$ROUTER_SH "rm /etc/config/$Z"
drift; call "$S" sewr drift_seen "{\"key\":\"$K\"}"

echo "== a config rpcd applied that wasn't read when applying (staged in between): marked from rpcd's own copies before the confirm"
hostname_set "$S" "${P}m2"
apply "$S"
# as if the session had staged dhcp while the apply was being read: rpcd applied
# and committed it too (its copy of the delta file, and the commit)
$ROUTER_SH "echo \"dhcp.@dnsmasq[0].sewr_drift_m2='1'\" > /var/run/rpcd/snapshot-delta/dhcp; uci set dhcp.@dnsmasq[0].sewr_drift_m2=1; uci commit dhcp"
confirm "$S"; check 'confirmed' '.result[1].confirmed == true'
drift; check 'dhcp changed, unsure (an apply through sewr committed it), never outside' '(.result[1].changed | contains(["dhcp"])) and (.result[1].unsure | contains(["dhcp"]))'
$ROUTER_SH "uci -q delete dhcp.@dnsmasq[0].sewr_drift_m2; uci commit dhcp"
drift; call "$S" sewr drift_seen "{\"key\":\"$K\"}"

# the sections below are sewr.drift hashing through sha256sum: ucode's
# digest module, where the router has it, is moved aside for them (rpcd
# reloaded, so the plugin loads without it), and put back after
$ROUTER_SH "[ ! -e $DIGEST ] || { mv $DIGEST $DIGEST.sewr-drift-test; /etc/init.d/rpcd reload; sleep 2; }"

echo "== a child of rpcd's ending while sha256sum hashes: read again, never a partial answer"
# rpcd's uloop handles SIGCHLD without SA_RESTART: a child of rpcd's
# ending while the plugin waits for sha256sum's output interrupts that
# read, and ucode's read('all') returns what it had (here nothing) as if
# whole, while sha256sum still exits 0. The child is a file exec of
# /bin/sleep 1 (as the plugin's fsync through file exec is), started
# before the drift call: rpcd runs nothing else while the plugin hashes.
# sha256sum is a stand-in that adds a line to $RUNS, waits 2 s, then runs
# busybox's: two lines or more for one drift call, and its output was read
# again (a single drift call, nothing interrupting it, runs it once).
RUNS=/tmp/sewr-drift-test-runs
$ROUTER_SH "mv /usr/bin/sha256sum /usr/bin/sha256sum.sewr-drift-test
	printf '%s\n' '#!/bin/sh' 'echo run >> $RUNS' 'sleep 2' 'exec /bin/busybox sha256sum \"\$@\"' > /usr/bin/sha256sum; chmod 755 /usr/bin/sha256sum"
runs() { $ROUTER_SH "cat $RUNS 2>/dev/null | wc -l; rm -f $RUNS" | tr -d ' '; }
$ROUTER_SH "rm -f $RUNS"
drift; check 'no child: nothing differs' "$NONE"
N=$(runs)
expect "... sha256sum ran once ($N)" '[ "$N" = 1 ]'
# until rpcd has started the file exec's child
child_running() { $ROUTER_SH "i=0; until ps w | grep -q '[s]leep 1\$'; do i=\$((i + 1)); [ \$i -lt 5000 ] || exit 1; done"; }
retried=0
for i in 1 2 3; do
	$ROUTER_SH "ubus call file exec '{\"command\":\"/bin/sleep\",\"params\":[\"1\"]}'" >/dev/null 2>&1 &
	expect "the file exec's child is running ($i)" child_running
	drift
	wait
	check "a child ended mid-hash ($i): nothing differs, nothing unreadable" "$NONE"
	N=$(runs)
	echo "  (sha256sum ran $N times)" >&2
	[ "$N" -lt 2 ] || retried=$((retried + 1))
done
expect "sha256sum's output read again in at least one of them ($retried of 3)" '[ $retried -ge 1 ]'
$ROUTER_SH "mv /usr/bin/sha256sum.sewr-drift-test /usr/bin/sha256sum; rm -f $RUNS"

echo "== sha256sum cut off mid-line (killed): no false change, an error instead"
# configs whose names are a prefix of another's: a line cut right after
# .../${Z}net of .../${Z}network would read as ${Z}net's digest
$ROUTER_SH "printf \"config x 'a'\n\" > /etc/config/${Z}net; printf \"config x 'b'\n\" > /etc/config/${Z}network"
drift; call "$S" sewr drift_seen "{\"key\":\"$K\"}"; check 'watching both' "$NONE"
$ROUTER_SH "mv /usr/bin/sha256sum /usr/bin/sha256sum.sewr-drift-test; cat > /usr/bin/sha256sum; chmod 755 /usr/bin/sha256sum" < "$(dirname "$0")/drift-cut-sha256sum.sh"
call "$S" sewr drift; check "UNKNOWN_ERROR, never changed: [${Z}net]" '.result == [9]'
$ROUTER_SH "mv /usr/bin/sha256sum.sewr-drift-test /usr/bin/sha256sum; rm -f /etc/config/${Z}net /etc/config/${Z}network"
drift; call "$S" sewr drift_seen "{\"key\":\"$K\"}"

echo "== sha256sum missing: drift can't compare, and says so with an error, never a claim"
$ROUTER_SH "mv /usr/bin/sha256sum /usr/bin/sha256sum.sewr-drift-test"
call "$S" sewr drift; check 'UNKNOWN_ERROR' '.result == [9]'
call "$S" sewr drift_seen '{"key":""}'; check 'drift_seen too' '.result == [9]'
$ROUTER_SH "mv /usr/bin/sha256sum.sewr-drift-test /usr/bin/sha256sum"
expect 'logged' '$ROUTER_SH "logread | tail -n 20 | grep -q \"sewr: drift: /usr/bin/sha256sum isn.t there\""'
drift; check 'back: nothing differs' "$NONE"
$ROUTER_SH "[ ! -e $DIGEST.sewr-drift-test ] || { mv $DIGEST.sewr-drift-test $DIGEST; /etc/init.d/rpcd reload; sleep 2; }"

echo "== the watch can't be written at a confirm: the confirm answers, logged"
hostname_set "$S" "${P}i"
apply "$S"
$ROUTER_SH "chmod 755 $D"
confirm "$S"; check 'confirmed' '.result[1].confirmed == true'
expect 'logged' '$ROUTER_SH "logread | tail -n 20 | grep -q \"sewr: drift: $D isn.t a directory only root may use\""'
$ROUTER_SH "chmod 700 $D"
drift; check 'system changed, unsure: the confirm couldn'"'"'t move it' "$SYS and .unsure == [\"system\"]"

restore done
echo
[ "$fails" -eq 0 ] && echo "all passed" || { echo "$fails failed"; exit 1; }
