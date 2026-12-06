#!/bin/sh
# Checks outside rollbacks (docs/external-tools.md, A; api/ubus/procedures.md,
# Outside rollbacks): the files an outside tool keeps in
# /var/run/sewr/external, as `sewr pending` and `sewr notices` show them
# over uhttpd's /ubus, and as `sewr apply` and `drift_seen` refuse for
# them; the lock against a tool arming while sewr applies; and the helper
# /usr/libexec/sewr/external-rollback.
#
#   ROUTER_SH='podman exec -i sewr-dev sh -c' packages/sewr/tests/external.sh URL
#
#   URL  e.g. http://127.0.0.1:8188 (a dev container with the packages linked in)
#
# On the router (ROUTER_SH, needed) it writes fixtures into
# /var/run/sewr/external (the router's own directory, moved aside while it
# runs and put back at the end), changes its owner and modes, and applies
# the system host name (rolled back, put back at the end): the dev
# container only (system board sewr-dev-container), never a router in use.
#
# Needs curl and jq, and the `limited` and `noaccess` logins plugin.sh
# describes (dev.sh up adds them); the root password in PASSWORD, empty by
# default.

set -eu
URL=${1:?usage: $0 URL}/ubus
PASSWORD=${PASSWORD:-}
ANON=00000000000000000000000000000000
: "${ROUTER_SH:?a shell command on the router, e.g. podman exec -i sewr-dev sh -c}"
RUN=/var/run/sewr
DIR=$RUN/external
ASIDE=/tmp/sewr-external-test-aside
HELPER=/usr/libexec/sewr/external-rollback
fails=0

call() {
	args=${4:-}
	[ -n "$args" ] || args='{}'
	REPLY=$(printf '%s' "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"call\",\"params\":[\"$1\",\"$2\",\"$3\",$args]}" |
		curl -s "$URL" -H 'Content-Type: application/json' --data-binary @-)
	printf '  %-26s %s\n' "$2.$3" "$(printf '%s' "$REPLY" | tr '\n' ' ' | cut -c1-140)" >&2
}

check() {
	if printf '%s' "$REPLY" | jq -e "$2" >/dev/null 2>&1; then
		echo "ok   $1"
	else
		echo "FAIL $1: $(printf '%s' "$REPLY" | cut -c1-600)"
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

on() { $ROUTER_SH "$1"; }
# perms PATH...: each one's mode and owner, as ls -l shows them
perms() { on "ls -ld $*" | awk '{ print $1, $3 }' | tr '\n' ' '; }

S=$(login limited)
N=$(login noaccess)
[ "$S" != null ] && [ "$N" != null ] || { echo "can't log in as limited and noaccess, see plugin.sh" >&2; exit 1; }
call "$S" system board
[ "$(printf '%s' "$REPLY" | jq -r '.result[1].board_name')" = sewr-dev-container ] || { echo "ABORT: not the dev container (system board)" >&2; exit 2; }
call "$S" uci revert '{"config":"system"}'
call "$S" uci get '{"config":"system","section":"@system[0]","option":"hostname"}'
ORIG=$(printf '%s' "$REPLY" | jq -r '.result[1].value')

# the router's own directory aside while this runs, put back at the end
on "[ ! -e $ASIDE ] || { echo '$ASIDE is there: a run that was stopped? move it back to $RUN first' >&2; exit 1; }
	mkdir -p $ASIDE; [ ! -e $RUN ] && [ ! -L $RUN ] || mv $RUN $ASIDE/sewr"
restore() {
	trap - EXIT INT TERM HUP
	S=$(login limited)
	call "$S" sewr pending
	T=$(printf '%s' "$REPLY" | jq -r '.result[1] | select(.own) | .token // empty')
	[ -z "$T" ] || call "$S" sewr rollback "{\"token\":\"$T\"}"
	call "$S" uci revert '{"config":"system"}'
	on "[ ! -f /tmp/sewr-external-test.hold ] || kill \$(cat /tmp/sewr-external-test.hold) 2>/dev/null; rm -rf $RUN /tmp/sewr-external-test.*
		uci -q revert system; uci set system.@system[0].hostname='$ORIG'; uci commit system
		[ ! -e $ASIDE/sewr ] || mv $ASIDE/sewr $RUN; rmdir $ASIDE" || true
	[ "${1:-}" = done ] || { echo "stopped early; $RUN put back" >&2; exit 130; }
}
trap 'st=$?; [ $st -eq 0 ] || restore' EXIT
trap restore INT TERM HUP

NOW=$(on "cut -d. -f1 /proc/uptime")
BOOT=$(on "cat /proc/sys/kernel/random/boot_id")
OTHER_BOOT=00000000-1111-2222-3333-444444444444

# rec TOOL STATE [JQ]: a file's content, the current boot's, times from now
# (NOW read again); JQ changes it
rec() {
	NOW=$(on "cut -d. -f1 /proc/uptime")
	jq -nc --arg t "$1" --arg s "$2" --arg b "$BOOT" --argjson now "$NOW" \
		"{format: 1, tool: \$t, label: \"Deploy tool\", id: \"20261201-1205\", boot_id: \$b, state: \$s, since: \$now,
		  deadline: null, latest: (\$now + 300), configs: [\"firewall\", \"network\"]} | ${3:-.}"
}
# put NAME [MODE]: stdin as DIR/NAME.json, root's, MODE (0644)
put() { on "mkdir -p -m 700 $DIR; cat > '$DIR/$1.json'; chmod ${2:-0644} '$DIR/$1.json'"; }
# fx TOOL STATE [JQ] [MODE]: rec as the tool's own file
fx() { rec "$1" "$2" "${3:-.}" | put "$1" "${4:-}"; }
# hold S: a process of the test's holds the lock for S seconds, as a tool would
hold() { on "setsid flock -x $DIR/.lock sleep $1 >/dev/null 2>&1 < /dev/null & echo \$! > /tmp/sewr-external-test.hold"; }
clean() { on "rm -rf $DIR/* $DIR/.[!.]*; chmod 700 $RUN $DIR 2>/dev/null; true"; }
pending() { call "$S" sewr pending; }
# the entry of TOOL in pending's external
E() { printf '.result[1].external | map(select(.tool == "%s"))[0]' "$1"; }
OK='.result[0] == 0'

hostname_set() {
	call "$S" uci set "{\"config\":\"system\",\"section\":\"@system[0]\",\"values\":{\"hostname\":\"$1\"}}"
}
# apply: S's staged changes; T: the token
apply() {
	call "$S" sewr apply '{"timeout":60,"client":"terminal"}'
	T=$(printf '%s' "$REPLY" | jq -r '.result[1].token // empty')
}
# undo: roll back T, if there was one (the changes are staged again)
undo() {
	[ -z "${T:-}" ] || { sleep 1; call "$S" sewr rollback "{\"token\":\"$T\"}"; T=; }
}

echo "== nothing there"
pending; check 'no directory: no external members' "$OK and (.result[1] | has(\"external\") or has(\"external_more\") or has(\"external_error\") | not)"
on "mkdir -p -m 700 $DIR"
pending; check 'an empty directory: none' "$OK and (.result[1] | has(\"external\") or has(\"external_error\") | not)"
call "$S" sewr notices; check 'notices: external, empty' "$OK and .result[1].external == []"

echo "== a rollback that waits"
fx dep waiting '.deadline = $now + 120 | .other_files = 2'
pending
check 'waiting, with a deadline: listed, blocking' "$OK and ($(E dep) | .state == \"waiting\" and .blocks == true and .label == \"Deploy tool\" and .id == \"20261201-1205\" and .configs == [\"firewall\",\"network\"] and .other_files == 2)"
check '... remaining and remaining_max are durations from now' "$(E dep) | .remaining >= 115 and .remaining <= 120 and .remaining_max >= 295 and .remaining_max <= 300 and .age <= 5 and (has(\"overdue\") | not) and (has(\"after\") | not)"
check '... nothing of the file but the reply'"'"'s members' "$(E dep) | (keys - [\"tool\",\"label\",\"id\",\"state\",\"age\",\"remaining\",\"remaining_max\",\"after\",\"overdue\",\"blocks\",\"configs\",\"other_files\"]) == []"
check '... pending itself as before: nothing waits in rpcd' '.result[1].pending == false'
call "$S" sewr notices; check 'notices: the same entry, for a session granted pending' "$OK and (.result[1].external | length == 1 and .[0].tool == \"dep\" and .[0].blocks == true)"
call "$N" sewr notices; check '... not for one without (noaccess)' "$OK and (.result[1] | has(\"external\") | not)"
fx dep waiting '.after = 90 | del(.label)'
pending; check 'waiting, deadline not known: remaining_max and after, no remaining; the name without a label' "$(E dep) | .blocks == true and .after == 90 and (has(\"remaining\") | not) and .remaining_max >= 295 and (has(\"label\") | not)"
fx dep armed
pending; check 'armed: blocking' "$(E dep) | .state == \"armed\" and .blocks == true"
fx dep restoring 'del(.deadline)'
pending; check 'restoring (no deadline member): blocking' "$(E dep) | .state == \"restoring\" and .blocks == true and .remaining_max >= 295"
fx dep waiting '.since = $now + 1000'
pending; check 'since in the future: taken as now' "$(E dep) | .age == 0"

echo "== how it ended"
for st in confirmed restored failed cleared; do
	fx dep $st '.since = $now - 30 | del(.deadline, .latest)'
	pending; check "$st: shown, not blocking" "$(E dep) | .state == \"$st\" and .age >= 30 and .age <= 35 and .blocks == false and (has(\"remaining_max\") | not)"
done
for st in confirmed restored cleared; do
	fx dep $st '.since = $now - 601 | del(.deadline, .latest)'
	pending; check "$st over 10 minutes ago: listed as ignored, not blocking" "$(E dep) | .state == \"$st\" and .ignored == \"ended\" and .blocks == false"
done
fx dep failed '.since = $now - 5000 | del(.deadline, .latest)'
pending; check 'failed: shown however long ago' "$(E dep) | .state == \"failed\" and .age >= 5000"

echo "== overdue, stale"
fx dep waiting '.since = $now - 400 | .latest = $now - 61'
pending; check 'past latest + 60: overdue, still blocking' "$(E dep) | .overdue == true and .blocks == true and .remaining_max == 0"
fx dep waiting '.since = $now - 400 | .latest = $now - 30'
pending; check 'within 60 s past latest: not overdue yet' "$(E dep) | (has(\"overdue\") | not) and .blocks == true"
fx dep waiting '.since = $now - 900 | .latest = $now - 601'
pending; check 'past latest + 600: listed as ignored, not blocking' "$(E dep) | .ignored == \"overdue\" and .overdue == true and .blocks == false"
fx dep waiting ".boot_id = \"$OTHER_BOOT\""
pending; check 'another boot'"'"'s: stale, not blocking' "$(E dep) == {tool: \"dep\", error: \"stale\", blocks: false}"
fx dep waiting ".boot_id = \"$OTHER_BOOT\" | .format = 2 | del(.id)"
pending; check '... whatever else it says' "$(E dep) == {tool: \"dep\", error: \"stale\", blocks: false}"
fx dep waiting
fx dep2 waiting ".boot_id = \"$OTHER_BOOT\""
fx dep3 confirmed '.since = $now - 700 | del(.deadline, .latest)'
fx dep4 confirmed '.since = $now - 5 | del(.deadline, .latest)'
pending; check 'blocking first, then what counts, then the stale and ignored' '[.result[1].external[].tool] == ["dep", "dep4", "dep2", "dep3"]'
on "rm -f $DIR/dep2.json $DIR/dep3.json $DIR/dep4.json"

echo "== invalid content"
put dep <<EOF
{"format": 1, "tool": "dep", "state": "waiting",
EOF
pending; check 'not JSON: unreadable, invalid, not blocking' "$(E dep) == {tool: \"dep\", error: \"invalid\", blocks: false}"
printf '[1,2]' | put dep
pending; check 'not an object: invalid' "$(E dep) == {tool: \"dep\", error: \"invalid\", blocks: false}"
fx dep waiting 'del(.id)'
pending; check 'a field missing, state and latest readable: invalid, blocking' "$(E dep) == {tool: \"dep\", error: \"invalid\", blocks: true}"
fx dep waiting '.tool = "other"'
pending; check 'a tool other than the name: invalid, blocking' "$(E dep) == {tool: \"dep\", error: \"invalid\", blocks: true}"
fx dep waiting '.label = "a\u0007bell"'
pending; check 'a control character in the label: invalid' "$(E dep) == {tool: \"dep\", error: \"invalid\", blocks: true}"
fx dep waiting '.format = 2'
pending; check 'format 2: invalid, still blocking' "$(E dep) == {tool: \"dep\", error: \"invalid\", blocks: true}"
fx dep waiting '.latest = $now + 86460'
pending; check 'latest past now + 86400: invalid, not blocking' "$(E dep) == {tool: \"dep\", error: \"invalid\", blocks: false}"
fx dep waiting '.latest = ($now + 300 | tostring)'
pending; check 'latest not an integer: invalid, not blocking' "$(E dep) == {tool: \"dep\", error: \"invalid\", blocks: false}"
fx dep waiting '.state = "sleeping"'
pending; check 'an unknown state: invalid, not blocking' "$(E dep) == {tool: \"dep\", error: \"invalid\", blocks: false}"
fx dep waiting '.state = "waiting\u0000x"'
pending; check 'a state with a NUL in it: invalid, not blocking' "$(E dep) == {tool: \"dep\", error: \"invalid\", blocks: false}"
fx dep waiting '.deadline = $now + 400'
pending; check 'deadline after latest: invalid' "$(E dep) == {tool: \"dep\", error: \"invalid\", blocks: true}"
fx dep waiting 'del(.deadline)'
pending; check 'waiting without deadline: invalid' "$(E dep) == {tool: \"dep\", error: \"invalid\", blocks: true}"
fx dep confirmed 'del(.deadline, .latest) | .extra = {a: [1, 2]} | .note = "x"'
pending; check 'unknown keys: ignored' "$(E dep) | .state == \"confirmed\" and (has(\"extra\") or has(\"note\") | not)"

echo "== hostile content: refused, nothing of it passed on"
for j in '.label = ("x" * 49)' '.label = ""' '.label = "‮evil"' '.label = "a\nb"' '.label = 5' \
	'.id = "../../etc/passwd"' '.id = ("a" * 65)' '.id = "a b"' '.tool = "../../tmp/x"' \
	'.configs = ["../../etc/shadow"]' '.configs = ["a", "a"]' '.configs = [range(17) | "c\(.)"]' '.configs = "firewall"' \
	'.configs = [("x" * 65)]' '.other_files = -1' '.other_files = 1.5' '.after = 86401' '.since = -1' \
	'.boot_id = "6f1c"' '.boot_id = ("A" * 36)' '.latest = 1e300' '.latest = 9223372036854775807' '.format = "1"' \
	'.id = "a\u0000b"' '.configs = ["firewall\u0000x"]' '.tool = "dep\u0000x"' '.boot_id = ($b + "\u0000x")' \
	'.label = "a\u2028b"' '.label = "a\u200bb"' '.label = "\ufeffx"' '.label = "a\u0000b"' '.state = "waiting\u0000x"'; do
	fx dep waiting "$j"
	pending; check "$j: invalid" "$OK and ($(E dep) | .error == \"invalid\")"
done
printf '{"format":1,"tool":"dep","label":"\303\050ok","id":"r","boot_id":"%s","state":"confirmed","since":1,"configs":[]}' "$BOOT" | put dep
pending; check 'a label that isn'"'"'t UTF-8: invalid' "$(E dep) == {tool: \"dep\", error: \"invalid\", blocks: false}"
on "awk 'BEGIN { for (i = 0; i < 2000; i++) printf \"[\"; for (i = 0; i < 2000; i++) printf \"]\" }' > $DIR/dep.json"
pending; check 'nested 2000 deep: invalid, answered' "$(E dep) == {tool: \"dep\", error: \"invalid\", blocks: false}"
rec dep waiting | put 'Bad Name'
rec dep waiting | put ';'
rec dep waiting | put "$(printf 'x%.0s' $(seq 1 200))"
rec dep waiting | put '-dash'
on "rm -f $DIR/dep.json"
pending
check 'names that aren'"'"'t a tool'"'"'s: counted, not listed, not blocking' "$OK and .result[1].external == [] and .result[1].external_unnamed == 4"
hostname_set "sewr-external-$$"
apply; check '... and not refusing an apply' '.result[1].token != null'
undo
clean
on "printf '{}' > $DIR/.hidden.json; printf 'x' > $DIR/notes.txt; mkdir $DIR/sub; printf '{}' > $DIR/sub/x.json"
pending; check 'dot files, other names and subdirectories'"'"' content: not read' "$OK and (.result[1] | has(\"external\") | not)"
clean

echo "== who wrote it"
on "printf '%s' '$(rec dep waiting)' > /tmp/sewr-external-test.target; ln -s /tmp/sewr-external-test.target $DIR/dep.json"
pending; check 'a symlink: not_trusted, not blocking' "$(E dep) == {tool: \"dep\", error: \"not_trusted\", blocks: false}"
on "rm -f $DIR/dep.json"
fx dep waiting . 0664
pending; check 'group-writable: not_trusted, not blocking' "$(E dep) == {tool: \"dep\", error: \"not_trusted\", blocks: false}"
fx dep waiting . 0646
pending; check 'world-writable: not_trusted' "$(E dep) == {tool: \"dep\", error: \"not_trusted\", blocks: false}"
fx dep waiting
on "chown nobody $DIR/dep.json"
pending; check 'owned by nobody: not_trusted' "$(E dep) == {tool: \"dep\", error: \"not_trusted\", blocks: false}"
on "rm -f $DIR/dep.json; mkdir $DIR/dep.json"
pending; check 'a directory: not_trusted' "$(E dep) == {tool: \"dep\", error: \"not_trusted\", blocks: false}"
on "rmdir $DIR/dep.json"
rec dep waiting ".pad = (\" \" * 4000)" | put dep
pending; check 'over 4 KiB: too_big, not blocking' "$(E dep) == {tool: \"dep\", error: \"too_big\", blocks: false}"
fx dep waiting
pending; check 'then a good one again' "$(E dep) | .blocks == true"
on "chmod 0770 $DIR"
pending; check 'the directory group-writable: not_trusted, nothing listed' "$OK and .result[1].external_error == \"not_trusted\" and (.result[1] | has(\"external\") | not)"
call "$S" sewr notices; check 'notices: null' "$OK and .result[1].external == null"
on "chmod 0700 $DIR; chmod 0757 $RUN"
pending; check '/var/run/sewr world-writable: not_trusted' "$OK and .result[1].external_error == \"not_trusted\""
on "chmod 0700 $RUN; chown nobody $DIR"
pending; check 'the directory owned by nobody: not_trusted' "$OK and .result[1].external_error == \"not_trusted\""
on "chown root $DIR; mv $DIR $RUN/real; ln -s real $DIR"
pending; check 'the directory a symlink: not_trusted' "$OK and .result[1].external_error == \"not_trusted\""
on "rm $DIR; mv $RUN/real $DIR"
pending; check 'put right: listed again' "$(E dep) | .blocks == true"

echo "== more files than are shown"
clean
for t in a b c d e f g h; do fx $t confirmed '.since = $now - 10 | del(.deadline, .latest)'; done
fx zz waiting
pending
check 'nine: eight listed, external_more 1' "$OK and (.result[1].external | length) == 8 and .result[1].external_more == 1"
check '... the blocking one first' '.result[1].external[0].tool == "zz" and .result[1].external[0].blocks == true and .result[1].external[1].tool == "a"'
clean
on "i=0; while [ \$i -lt 64 ]; do printf '%s' '$(rec x confirmed '.since = $now - 10 | del(.deadline, .latest)' | sed 's/"tool":"x"/"tool":"TOOL"/')' | sed \"s/TOOL/f\$(printf %02d \$i)/\" > $DIR/f\$(printf %02d \$i).json; i=\$((i + 1)); done"
fx zzz waiting
pending
check '65: eight listed, the rest counted' "$OK and (.result[1].external | length) == 8 and .result[1].external_more == 57"
check '... the 65th by name isn'"'"'t opened: nothing blocks' '[.result[1].external[] | select(.blocks)] == []'

echo "== sewr apply and drift_seen"
hostname_set "sewr-external-$$"
apply; check 'the 65th doesn'"'"'t refuse the apply' '.result[1].token != null'
undo
clean
fx blk waiting
apply; check 'apply refused while one blocks, naming it' '.result[1] == {refused: "pending", external: "blk"}'
call "$S" sewr drift_seen '{"key":""}'; check 'drift_seen refused the same' '.result[1] == {refused: "pending", external: "blk"}'
for t in a b c d e f g h; do fx $t confirmed '.since = $now - 10 | del(.deadline, .latest)'; done
apply; check 'a blocking ninth still refuses' '.result[1] == {refused: "pending", external: "blk"}'
clean
fx blk waiting '.format = 2'
apply; check 'format 2 refuses' '.result[1] == {refused: "pending", external: "blk"}'
fx blk waiting '.latest = $now - 601'
apply; check 'past latest + 600: no longer refuses' '.result[1].token != null'
undo
call "$S" sewr drift_seen '{"key":""}'; check '... nor drift_seen' '.result[1].refused != "pending"'
fx blk waiting
on "chown nobody $DIR/blk.json"
apply; check 'an untrusted file never refuses' '.result[1].token != null'
undo
fx blk waiting
on "chmod 0770 $DIR"
apply; check 'nor one in an untrusted directory' '.result[1].token != null'
undo
on "chmod 0700 $DIR"
fx blk waiting ".boot_id = \"$OTHER_BOOT\""
apply; check 'nor another boot'"'"'s' '.result[1].token != null'
undo
fx blk confirmed 'del(.deadline, .latest)'
apply; check 'nor one that has ended' '.result[1].token != null'
undo
clean

echo "== the lock"
hold 6
sleep 1
apply; check 'held by a tool: busy, what external' '.result[1] == {refused: "busy", what: "external"}'
on "while ! flock -n $DIR/.lock true; do sleep 1; done"
apply; check 'let go: applied' '.result[1].token != null'
call "$S" sewr pending; check 'nothing listed: sewr makes no file' "$OK and (.result[1] | has(\"external\") | not)"
expect 'the lock is free once apply has answered' 'on "flock -n $DIR/.lock true"'
expect 'and only root may use the directories' '[ "$(perms $RUN $DIR)" = "drwx------ root drwx------ root " ]'
undo
on "rm -rf $RUN"
apply; check 'apply makes the directories when they aren'"'"'t there' '.result[1].token != null'
expect '... only root'"'"'s' '[ "$(perms $RUN $DIR)" = "drwx------ root drwx------ root " ]'
undo
OUT=$(on "ucode -L /usr/share/ucode -e '
	import * as x from \"sewr.external\";
	const l = x.lock();
	print(type(l) == \"resource\" || type(l) == \"object\" ? \"held \" : \"not held \");
	print(system(\"ls -l /proc/self/fd/ 2>/dev/null | grep -q external/.lock\") == 0 ? \"inherited\" : \"not inherited\");
	print(system(\"flock -n $DIR/.lock true\") == 0 ? \" free\" : \" locked\");
	x.unlock(l);
	print(system(\"flock -n $DIR/.lock true\") == 0 ? \" free\\n\" : \" locked\\n\");'" 2>&1 || true)
expect "the plugin's lock is close-on-exec, and let go ($OUT)" '[ "$OUT" = "held not inherited locked free" ]'

echo "== the helper"
h() { on "$HELPER $*; echo exit=\$?"; }
H=$(h set dep 20261201-1205 armed --latest +600 --label "'Deploy tool'" --configs "'firewall network'")
expect "set armed: exit 0 ($H)" '[ "$H" = "exit=0" ]'
pending; check '... read back: armed, blocking, the label and configs' "$(E dep) | .state == \"armed\" and .blocks == true and .label == \"Deploy tool\" and .configs == [\"firewall\",\"network\"] and .remaining_max >= 595 and .remaining_max <= 600 and (has(\"remaining\") | not)"
expect '... the file has the boot'"'"'s id' 'on "grep -q $BOOT $DIR/dep.json"'
expect '... 0644, root'"'"'s' '[ "$(perms $DIR/dep.json)" = "-rw-r--r-- root " ]'
expect '... no temporary file left' '[ -z "$(on "ls -A $DIR" | grep "^\.dep")" ]'
H=$(h set dep 20261201-1205 waiting --latest +400 --after 90)
expect "set waiting: exit 0 ($H)" '[ "$H" = "exit=0" ]'
pending; check '... waiting, after 90, the label and configs kept' "$(E dep) | .state == \"waiting\" and .after == 90 and .label == \"Deploy tool\" and .configs == [\"firewall\",\"network\"] and .remaining_max >= 395 and .remaining_max <= 400"
NOWT=$(on "cut -d. -f1 /proc/uptime")
H=$(h set dep 20261201-1205 waiting --deadline $((NOWT + 90)))
expect "set waiting --deadline as an uptime: exit 0 ($H)" '[ "$H" = "exit=0" ]'
pending; check '... a countdown now, latest kept' "$(E dep) | .remaining >= 85 and .remaining <= 90 and .remaining_max >= 390 and (has(\"after\") | not)"
H=$(h set dep 20261201-1205 restoring)
pending; check "set restoring ($H)" "$(E dep) | .state == \"restoring\" and .blocks == true"
H=$(h end dep 20261201-1205 restored)
expect "end restored: exit 0 ($H)" '[ "$H" = "exit=0" ]'
pending; check '... ended, not blocking, the label and configs kept' "$(E dep) | .state == \"restored\" and .blocks == false and .label == \"Deploy tool\" and .configs == [\"firewall\",\"network\"] and .age <= 5"
for st in confirmed failed cleared; do
	H=$(h end dep 20261201-1205 $st)
	pending; check "end $st ($H)" "$(E dep) | .state == \"$st\""
done
H=$(h set dep run-2 armed --latest +120 --other-files 3)
H="$H $(h set dep run-2 waiting --deadline +60)"
pending; check "a new run, armed first: nothing of the old one kept ($H)" "$(E dep) | .id == \"run-2\" and (has(\"label\") | not) and .configs == [] and .other_files == 3 and .remaining <= 60"
for bad in 'set ../x r armed --latest +60' 'set Dep r armed --latest +60' 'set dep "a b" armed --latest +60' 'set dep r sleeping --latest +60' \
	'set dep r armed' 'set dep r armed --latest +60 --deadline +120' 'set dep r armed --latest +90000' 'set dep r armed --latest x' \
	'set dep r armed --latest +60 --label "$(printf "a\\033b")"' 'set dep r armed --latest +60 --configs "../x"' 'set dep r armed --latest +60 --bogus 1' \
	'end dep r waiting' 'set dep r confirmed' 'frob dep r' ''; do
	H=$(h "$bad")
	expect "refused: $bad ($H)" '[ "$H" = "exit=2" ]'
done
for bad in 'set dep r waiting --latest +60' 'set dep r restoring' 'end dep r confirmed'; do
	H=$(h "$bad")
	expect "without set armed for that run first: exit 4: $bad ($H)" '[ "$H" = "exit=4" ]'
done
pending; check '... none of them wrote anything' "$(E dep) | .id == \"run-2\""
expect '... nor outside the directory' '[ -z "$(on "ls /var/run/x /var/run/sewr/x 2>/dev/null")" ]'
clean
H=$(h set dep r armed --latest +60)
hold 4
sleep 1
H=$(h set dep r armed --latest +60)
expect "set armed with the lock held: busy, exit 3 ($H)" '[ "$H" = "exit=3" ]'
H=$(h set dep r waiting --latest +60)
expect "... set waiting doesn't take it: exit 0 ($H)" '[ "$H" = "exit=0" ]'
on "while ! flock -n $DIR/.lock true; do sleep 1; done"
clean
apply
H=$(h set dep r armed --latest +60)
expect "set armed while a sewr apply waits: busy, exit 3 ($H)" '[ "$H" = "exit=3" ]'
expect '... and no file' '! on "[ -e $DIR/dep.json ]"'
undo
on "rm -rf $RUN"
H=$(h set dep r armed --latest +60)
expect "set armed with no directory: made, only root's, exit 0 ($H)" '[ "$H" = "exit=0" ] && [ "$(perms $RUN $DIR)" = "drwx------ root drwx------ root " ]'
on "chmod 0777 $DIR"
H=$(h set dep r waiting --latest +60)
expect "into a directory others may write: refused, exit 1 ($H)" '[ "$H" = "exit=1" ]'
on "chmod 0700 $DIR"
clean
# rpcd giving no answer is never read as no apply waiting
on "sed 's|^const UBUS_SOCKET = null;|const UBUS_SOCKET = \"/nonexistent\";|' $HELPER > /tmp/sewr-external-test.helper"
H=$(on "ucode /tmp/sewr-external-test.helper set dep r armed --latest +60; echo exit=\$?")
expect "ubus unreachable: not armed, exit 1 ($H)" '[ "$H" = "exit=1" ] && ! on "[ -e $DIR/dep.json ]"'
if on "command -v script >/dev/null"; then
	H=$(on "script -qc '$HELPER set dep r armed --latest +60' /dev/null >/dev/null; echo exit=\$?")
	expect "with a tty on stderr: the same exit status ($H)" '[ "$H" = "exit=0" ]'
else
	echo "skip with a tty on stderr: no script on the router (the helper reads rpcd's status through ubus directly, not the ubus command's exit status)"
fi
clean

echo "== two armed at once, and a helper racing sewr's apply"
OUT=$(on "for i in 1 2 3 4 5 6 7 8; do ( $HELPER set one r armed --latest +60 2>/dev/null; echo one=\$? ) & ( $HELPER set two r armed --latest +60 2>/dev/null; echo two=\$? ) & wait; done" | sort | uniq -c | tr -s ' ' | tr '\n' ' ' || true)
expect "each exits 0 or 3 ($OUT)" '[ -z "$(printf "%s" "$OUT" | grep -oE "=[0-9]+" | grep -vxE "=(0|3)")" ]'
pending; check '... and both files are whole' "$(E one) | .state == \"armed\""
check '... both of them' "$(E two) | .state == \"armed\""
expect '... no temporary files left' '[ -z "$(on "ls -A $DIR" | grep -vxF .lock | grep "^\.")" ]'
clean
both=0 neither=0 tool=0 sewr=0 wrong=0
i=0
# the helper started first, the apply after D s: either may get there first
for d in 0 0.05 0.1 0.15 0.2 0.25 0.3 0.4 0.5 0.6; do
	i=$((i + 1))
	on "rm -f $DIR/race.json"
	call "$S" uci changes '{"config":"system"}'
	[ "$(printf '%s' "$REPLY" | jq '.result[1].changes | length')" -gt 0 ] || hostname_set "sewr-external-$$-$i"
	on "rm -f /tmp/sewr-external-test.code"
	on "$HELPER set race r armed --latest +60; echo \$? > /tmp/sewr-external-test.code" &
	sleep $d
	apply 2>/dev/null
	wait
	code=$(on "cat /tmp/sewr-external-test.code" 2>/dev/null || true)
	applied=$([ -n "$T" ] && echo 1 || echo 0)
	armed=$([ "$code" = 0 ] && echo 1 || echo 0)
	case $applied$armed in
		11) both=$((both + 1)) ;;
		10) sewr=$((sewr + 1)) ;;
		01) tool=$((tool + 1)) ;;
		00) neither=$((neither + 1)) ;;
	esac
	# the tool first: sewr refused, pending for it, or busy while the
	# helper held the lock for its probe
	[ "$applied$armed" != 01 ] || printf '%s' "$REPLY" | jq -e '.result[1] == {refused: "pending", external: "race"} or .result[1] == {refused: "busy", what: "external"}' >/dev/null || wrong=$((wrong + 1))
	undo
done
expect "never both an apply and a tool armed (sewr $sewr, tool $tool, neither $neither, both $both)" '[ $both -eq 0 ]'
expect "... and when the tool won, sewr said why ($wrong otherwise)" '[ $wrong -eq 0 ]'
expect "... and each got there first at least once" '[ $sewr -gt 0 ] && [ $tool -gt 0 ]'
clean

echo "== a lock that can't be used: applies go on, the helper fails"
for how in "mkdir $DIR/.lock" "ln -s /tmp/sewr-external-test.lockfile $DIR/.lock"; do
	clean
	on "$how"
	apply; check "$how: apply goes on" '.result[1].token != null'
	undo
	# (stderr too: other failures exit 1 as well, so it must say this one)
	H=$(on "$HELPER set dep r armed --latest +60 2>&1; echo exit=\$?")
	expect "$how: the helper fails, exit 1, saying the lock can't be used ($H)" \
		'[ "$(printf "%s\n" "$H" | tail -n 1)" = "exit=1" ] && printf "%s" "$H" | grep -q "lock can.t be used" && ! on "[ -e $DIR/dep.json ]"'
	expect '... and nothing made through the link' '! on "[ -e /tmp/sewr-external-test.lockfile ]"'
	on "rm -rf $DIR/.lock"
done
clean

echo "== pending's other variants carry external"
apply
fx dep waiting
pending; check 'waiting (an apply of sewr'"'"'s): external too' ".result[1].pending == true and .result[1].own == true and ($(E dep) | .blocks == true)"
undo
X=$(on "ubus call session create '{\"timeout\":300}'" | jq -r .ubus_rpc_session)
on "ubus call session grant '{\"ubus_rpc_session\":\"$X\",\"scope\":\"uci\",\"objects\":[[\"system\",\"write\"]]}'
	ubus call uci set '{\"ubus_rpc_session\":\"$X\",\"config\":\"system\",\"section\":\"@system[0]\",\"values\":{\"hostname\":\"sewr-external-foreign\"}}'
	ubus call uci apply '{\"ubus_rpc_session\":\"$X\",\"rollback\":true,\"timeout\":60}'" || true
pending; check 'foreign (a plain uci apply): external too' ".result[1].foreign == true and ($(E dep) | .blocks == true)"
on "ubus call uci rollback '{\"ubus_rpc_session\":\"$X\"}'; ubus call session destroy '{\"ubus_rpc_session\":\"$X\"}'" || true
clean

echo "== rpcd's descriptors: none left open"
fx blk waiting
PID=$(on "pidof rpcd")
FDS=$(on "ls /proc/$PID/fd | wc -l")
i=0
while [ $i -lt 100 ]; do
	i=$((i + 1))
	call "$S" sewr apply '{"timeout":60}' 2>/dev/null
	call "$S" sewr pending 2>/dev/null
	call "$S" sewr notices 2>/dev/null
done
check 'answered throughout (the last of 300)' '.result[0] == 0'
clean
hold 8
sleep 1
i=0
while [ $i -lt 50 ]; do
	i=$((i + 1))
	call "$S" sewr apply '{"timeout":60}' 2>/dev/null
done
check 'busy while held (the last of 50)' '.result[1] == {refused: "busy", what: "external"}'
on "while ! flock -n $DIR/.lock true; do sleep 1; done"
AFTER=$(on "ls /proc/$PID/fd | wc -l")
expect "rpcd's open descriptors flat over 350 calls ($FDS before, $AFTER after)" '[ "$AFTER" -le $((FDS + 2)) ]'

echo "== the lock rpcd holds while applying: close-on-exec"
fx blk waiting
on "cat > /tmp/sewr-external-test.fdflags.uc" < "$(dirname "$0")/external-fdflags.uc"
on "rm -f /tmp/sewr-external-test.flags; setsid sh -c 'ucode /tmp/sewr-external-test.fdflags.uc $PID $DIR/.lock 30 > /tmp/sewr-external-test.flags' >/dev/null 2>&1 < /dev/null &"
sleep 1
i=0
while [ $i -lt 400 ] && ! on "[ -s /tmp/sewr-external-test.flags ]"; do
	i=$((i + 1))
	call "$S" sewr apply '{"timeout":60}' 2>/dev/null
done
FL=$(on "cat /tmp/sewr-external-test.flags 2>/dev/null")
expect "seen held by rpcd, its flags have O_CLOEXEC (02000000) (flags ${FL:-not seen} after $i applies)" '[ -n "$FL" ] && [ $(( 0$FL & 02000000 )) -ne 0 ]'
clean

echo "== failures inside a copy of the plugin: the lock let go, nothing claimed"
C=/tmp/sewr-external-test.copy
on "rm -rf $C; mkdir -p $C/dead/sewr $C/noboot/sewr
	cp /usr/share/ucode/sewr/*.uc $C/dead/sewr/; cp /usr/share/ucode/sewr/*.uc $C/noboot/sewr/
	sed -i 's/^function scan() {\$/&\n\tdie(\"test: scan fails\");/' $C/dead/sewr/external.uc
	: > $C/bootid; sed -i \"s|^const BOOT_ID = .*|const BOOT_ID = '$C/bootid';|\" $C/noboot/sewr/external.uc
	for v in dead noboot; do sed \"s|^const MODULES = '/usr/share/ucode/sewr';|const MODULES = '$C/\$v/sewr';|\" /usr/share/rpcd/ucode/sewr > $C/\$v.uc; done
	grep -q 'test: scan fails' $C/dead/sewr/external.uc && grep -q '$C/bootid' $C/noboot/sewr/external.uc && grep -q '$C/dead/sewr' $C/dead.uc"
expect 'the copies made' 'on "[ -f $C/dead.uc ] && [ -f $C/noboot.uc ]"'
on "cat > $C/guard.uc" < "$(dirname "$0")/external-guard.uc"
OUT=$(on "ucode $C/guard.uc $C/dead.uc $S $DIR/.lock" 2>&1 || true)
printf '%s\n' "$OUT" | sed 's/^/  /' >&2
expect "a scan that throws: apply UNKNOWN_ERROR, the lock let go ($OUT)" 'printf "%s\n" "$OUT" | grep -q "^ok " && ! printf "%s\n" "$OUT" | grep -q "^FAIL"'
REPLY=$(on "ucode /opt/pkg/sewr/tests/harness.uc $C/dead.uc $S notices 2>&1" | tail -n 1)
expect "... notices: external null ($REPLY)" 'printf "%s" "$REPLY" | grep -q "\"external\": null" && printf "%s" "$REPLY" | grep -q "status=0"'
fx blk waiting
REPLY=$(on "ucode /opt/pkg/sewr/tests/harness.uc $C/noboot.uc $S apply '{\"timeout\":60}' 2>&1" | tail -n 1)
expect "no boot id: apply fails closed, UNKNOWN_ERROR ($REPLY)" '[ "$REPLY" = "(null) status=9" ]'
REPLY=$(on "ucode /opt/pkg/sewr/tests/harness.uc $C/noboot.uc $S drift_seen '{\"key\":\"\"}' 2>&1" | tail -n 1)
expect "... drift_seen too ($REPLY)" '[ "$REPLY" = "(null) status=9" ]'
H=$(on "ucode -L '$C/noboot/*.uc' $HELPER set blk r2 armed --latest +60 2>&1; echo exit=\$?")
expect "... the helper, exit 1, saying the boot id can't be read ($H)" \
	'[ "$(printf "%s\n" "$H" | tail -n 1)" = "exit=1" ] && printf "%s" "$H" | grep -q "$C/bootid can.t be read"'
on "rm -rf $C"
clean

echo "== the plugin still answers"
pending; check 'pending' "$OK"
call "$S" sewr info; check 'info' "$OK"

restore done
[ "$fails" -eq 0 ] && echo 'all ok' || echo "$fails failed"
[ "$fails" -eq 0 ]
