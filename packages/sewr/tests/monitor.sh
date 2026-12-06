#!/bin/sh
# Checks the sewr-monitor rpcd plugin (live stats and rpcd's samples of
# them, routes, routing tables
# and IPv4 policy, neighbours,
# connections, processes and kill, kernel log, channel scan) and its ACL
# groups over uhttpd's /ubus, as the status pages use them: who may read
# what, kill's refusals (pid 1, rpcd itself, kernel threads, threads, a
# reused pid, the daemons the router runs on unless forced) and its
# argument checks, the scan's device check, lock and interval, the
# masking of command lines, procd's marks on the processes (its services'
# main pids, by name only, only when asked), and the bounds on every
# reply.
#
#   ROUTER_SH='podman exec sewr-dev sh -c' HARNESS=/opt/pkg/sewr/tests/harness.uc \
#     SEQUENCE=/opt/pkg/sewr/tests/sequence.uc packages/sewr/tests/monitor.sh URL
#
#   URL  e.g. http://127.0.0.1:8188 (a dev container with the packages linked in)
#
# Without ROUTER_SH (a shell command on the router) it only reads and
# sends kills and scans the plugin must refuse (pid 1, pids that aren't
# numbers, signals it doesn't send, interfaces iwinfo doesn't list):
# nothing is killed or scanned. With it, it also starts processes of its
# own (sleep, and scripts named dropbear and with secrets on their
# command line) and kills those, and only those, through the plugin;
# checks rpcd's own pid is refused; watches ubus to see no file exec
# goes out for a refused kill; and starts dropbear through procd (if it
# isn't running), with a key of its own added to root's for the run, and
# opens an SSH session to it, to see its server marked and the session
# not (dropbear stopped again and root's keys put back at the end). With
# HARNESS as well (harness.uc on the
# router) it runs copies of the plugin whose files and commands are
# stand-ins (a /proc with kernel threads, a thread and a start time past
# 2^31, a 1 MiB conntrack table, a dmesg and an ip that print too much, a
# file exec that fails, a kill that only logs, procd's service object
# (service-stub.uc: one that lists secrets, one that never answers, none;
# with SEQUENCE, callers at once share one call); the copy is checked to
# use nothing else). With SEQUENCE as well, scans against a stand-in iwinfo
# object (never the router's radios): one at a time, an interval between
# them. Run it against the dev container or a test router.
#
# Needs curl and jq, and the `limited`, `viewer` and `noaccess` logins
# system.sh describes; the root password in PASSWORD, empty by default.

set -eu
URL=${1:?usage: $0 URL}/ubus
PASSWORD=${PASSWORD:-}
ANON=00000000000000000000000000000000
fails=0

# call SID OBJECT METHOD [JSON]: REPLY holds the reply, TIME time_total
call() {
	args=${4:-}
	[ -n "$args" ] || args='{}'
	out=$(printf '%s' "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"call\",\"params\":[\"$1\",\"$2\",\"$3\",$args]}" |
		curl -s -m 60 -w '\n%{time_total}' "$URL" -H 'Content-Type: application/json' --data-binary @-)
	TIME=$(printf '%s' "$out" | tail -n 1)
	REPLY=$(printf '%s' "$out" | sed '$d')
	printf '  %-26s %6s s %7s B  %s\n' "$2.$3" "$TIME" "$(printf '%s' "$REPLY" | wc -c)" "$(printf '%s' "$REPLY" | tr '\n' ' ' | cut -c1-100)" >&2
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

kill_() { # SID JSON-ARGS
	call "$1" sewr-monitor kill "$2"
}

S=$(login limited)
V=$(login viewer)
N=$(login noaccess)
X=$(login secrets)
WT=$(login watcher)
[ "$S" != null ] && [ "$V" != null ] && [ "$N" != null ] && [ "$X" != null ] && [ "$WT" != null ] || { echo "can't log in as limited, viewer, noaccess, secrets and watcher, see plugin.sh" >&2; exit 1; }

FIELDS='["cmd", "comm", "flags", "pid", "ppid", "rss", "start", "state", "stime", "uid", "utime"]'
# procd's mark on a service's main process: two names, nothing else
MARK='["instance", "service"]'
NAME='^[A-Za-z0-9_.@+-]{1,64}$'

echo "== reading (limited: read and write on sewr*)"
call "$S" sewr-monitor stats
check 'stats: the files as text' '.result[0] == 0 and (.result[1] | (.netdev | test("^Inter-")) and (.meminfo | test("MemTotal:")) and (.loadavg | test("^[0-9.]+ [0-9.]+ [0-9.]+ ")) and (.cpu | test("^cpu ")) and (.uptime | test("^[0-9.]+ ")))'
check '... one small reply (under 8 KiB)' '(tostring | length) < 8192'
call "$S" sewr-monitor history
check 'history: rpcd'"'"'s samples every 5 s, oldest first, as numbers' '.result[0] == 0 and (.result[1] | .interval == 5 and (.samples | length >= 1 and length <= 120 and ([.[].uptime] | . == sort) and all(.[]; (.load | length) == 3 and (.memory | length) == 2 and (.memory[0] > 0) and (.cpu == null or (.cpu | length) == 2) and (.devices | has("lo") | not) and (.devices | length) <= 32 and all(.devices[]; length == 4))))'
call "$S" sewr-monitor routes
check 'routes: both tables, their byte order' '.result[1] | (.ipv4.text | test("^Iface")) and .ipv4.truncated == false and (.ipv6 == null or (.ipv6.text | type) == "string") and (.endian == "le" or .endian == "be")'
call "$S" sewr-monitor tables
check 'tables: rt_tables as text (or missing: no file)' '.result[0] == 0 and (.result[1] == {"missing": true} or ((.result[1].text | test("main")) and .result[1].truncated == false))'
call "$S" sewr-monitor helpers
check 'helpers: fw4'"'"'s helpers file and its modules (or missing: no fw4)' '.result[0] == 0 and (.result[1] == {"missing": true} or ((.result[1].text | test("config helper")) and (.result[1].modules | type) == "array" and all(.result[1].modules[]; keys == ["loaded", "name"])))'
call "$S" sewr-monitor policy
check 'policy: ip rule and ip route (or why not, as a code)' '.result[1] | ((.rules.text | test("lookup main")) or (.rules.error | test("^[a-z_]+$"))) and ((.routes.text | type) == "string" or (.routes.error | test("^[a-z_]+$")))'
call "$S" sewr-monitor neighbours
check 'neighbours: /proc/net/arp and ip neigh (or why not, as a code)' '.result[1] | (.arp.text | test("^IP address")) and ((.ip.text | type) == "string" or (.ip.error | test("^[a-z_]+$")))'
call "$S" sewr-monitor conntrack
check 'conntrack: the table (at most 256 KiB), count and limit, or missing (no conntrack)' '.result[1] | . == {"missing": true} or ((.text | type) == "string" and (.text | length) <= 262144 and (.count | type) == "number" and (.limit | type) == "number" and .max == 262144)'
call "$S" sewr-monitor dmesg
check 'dmesg: the log, or why not as a code (the dev container may not read it)' '.result[1] | ((.text | type) == "string" and (.text | length) <= 65536) or (.error | test("^[a-z_]+$"))'
call "$S" sewr-monitor processes
check 'processes: only the fields the page uses (no addresses), start times as strings' ".result[1] | (.processes | length) > 3 and (.processes | length) <= 1024 and (.processes | all((keys == $FIELDS) and .pid > 0 and (.start | test(\"^[0-9]+\$\")) and (.cmd | type) == \"string\" and (.cmd | length) <= 512)) and (.self | type) == \"number\" and (.users | map(select(.uid == 0))[0].name) == \"root\""
SELF=$(printf '%s' "$REPLY" | jq -r '.result[1].self')
check '... rpcd itself is in the list as self' ".result[1].processes | any(.pid == $SELF and .comm == \"rpcd\")"
check '... procd not asked: no services, no marks (as before the marks)' '.result[1] | has("services") | not'
call "$S" sewr-monitor processes '{"services":false}'
check 'processes, services false: the same' ".result[1] | (has(\"services\") | not) and (.processes | all(keys == $FIELDS))"
call "$S" sewr-monitor processes '{"services":"yes"}'
check 'processes, services not a boolean: INVALID_ARGUMENT' '.result == [2]'
call "$S" sewr-monitor processes '{"services":true}'
check 'processes, services true: procd was asked (services), and marks rpcd as its rpcd service'"'"'s main process' ".result[1].services == true and (.result[1].processes | any(.pid == $SELF and .service == \"rpcd\" and (.instance | type) == \"string\"))"
check '... a mark is both names and nothing else (no command line, environment or data of procd'"'"'s)' ".result[1].processes | map(select(has(\"service\") or has(\"instance\"))) | length > 0 and all((keys - $FIELDS == $MARK) and (.service | test(\"$NAME\")) and (.instance | test(\"$NAME\")))"

call "$WT" sewr-monitor processes '{"services":true}'
check 'watcher (read private-sewr-watch*): the marks too' ".result[1].services == true and (.result[1].processes | any(.pid == $SELF and .service == \"rpcd\"))"

echo "== the ACL"
for m in stats history routes tables policy helpers dmesg; do
	call "$V" sewr-monitor $m; check "viewer (read-only sewr*): $m" '.result[0] == 0'
done
for m in neighbours conntrack processes; do
	call "$WT" sewr-monitor $m; check "watcher (read private-sewr-watch*): $m" '.result[0] == 0'
	call "$X" sewr-monitor $m; check "secrets (read private-sewr-secret*): no $m" '.error.code == -32002'
done
kill_ "$WT" '{"pid":1,"signal":"TERM","start":"0"}'; check 'watcher: no kill' '.error.code == -32002'
for m in neighbours conntrack; do
	call "$V" sewr-monitor $m; check "viewer: no $m (the LAN's hosts and traffic: private-sewr-watch-hosts)" '.error.code == -32002'
done
call "$V" sewr-monitor processes; check 'viewer: no processes (command lines: private-sewr-watch-processes)' '.error.code == -32002'
kill_ "$V" '{"pid":1,"signal":"TERM","start":"0"}'; check 'viewer: no kill' '.error.code == -32002'
call "$V" sewr-monitor scan '{"device":"wlan0"}'; check 'viewer: no scan (sewr-scan is write access)' '.error.code == -32002'
call "$S" iwinfo scan '{"device":"wlan0"}'; check 'no plain iwinfo scan for anyone: only the plugin'"'"'s, with its lock and interval' '.error.code == -32002'
for m in stats history routes tables policy helpers dmesg processes neighbours conntrack scan; do
	call "$N" sewr-monitor $m; check "noaccess (read on sewr only): no $m" '.error.code == -32002'
	call $ANON sewr-monitor $m; check "not signed in: no $m" '.error.code == -32002'
done
kill_ "$N" '{"pid":1,"signal":"TERM","start":"0"}'; check 'noaccess: no kill' '.error.code == -32002'
kill_ $ANON '{"pid":1,"signal":"TERM","start":"0"}'; check 'not signed in: no kill' '.error.code == -32002'
call "$S" file exec '{"command":"/bin/kill","params":["-s","TERM","1"]}'; check 'no plain file exec for the page' '.error.code == -32002'
call "$S" file read '{"path":"/proc/net/nf_conntrack"}'; check 'no plain file read of /proc for the page' '.error.code == -32002 or .result == [6]'

echo "== scan: only an interface iwinfo lists"
call "$S" iwinfo devices
LISTED=$(printf '%s' "$REPLY" | jq -r '.result[1].devices // [] | length')
call "$S" sewr-monitor scan '{"device":"no-such-wlan"}'; check 'scan of an interface iwinfo doesn'"'"'t list: refused, not_listed' '.result == [0, {"refused": "not_listed"}]'
for d in '"wlan0; reboot"' '"-h"' '""' '"aaaaaaaaaaaaaaaa"' '1' '["phy0-ap0"]' '"../phy0"'; do
	call "$S" sewr-monitor scan "{\"device\":$d}"; check "scan of $d: INVALID_ARGUMENT" '.result == [2]'
done
call "$S" sewr-monitor scan '{}'; check 'scan without a device: INVALID_ARGUMENT' '.result == [2]'
[ "$LISTED" != 0 ] && echo "  (the router lists $LISTED wireless interfaces: no real scan is sent by this script)" >&2

echo "== kill: refused before anything runs"
if [ -n "${ROUTER_SH:-}" ]; then
	$ROUTER_SH "ubus call session list '{\"ubus_rpc_session\":\"$S\"}' >/dev/null 2>&1" ||
		{ echo "ROUTER_SH doesn't reach the router at $URL (no session $S there)" >&2; exit 1; }
	RPCD=$($ROUTER_SH 'pidof rpcd')
	expect "rpcd's pid as the plugin says it ($SELF = $RPCD)" '[ "$SELF" = "$RPCD" ]'
	$ROUTER_SH 'rm -f /tmp/sewr-mon-monitor; (ubus monitor -m invoke > /tmp/sewr-mon-monitor 2>&1 & echo $! > /tmp/sewr-mon-monitor.pid)'
	sleep 1
fi
kill_ "$S" '{"pid":1,"signal":"TERM","start":"0"}'; check 'pid 1: refused' '.result[1] == {"refused":"init"}'
kill_ "$S" '{"pid":1,"signal":"KILL","start":"0","force":true}'; check 'pid 1, forced: refused' '.result[1] == {"refused":"init"}'
kill_ "$S" "{\"pid\":$SELF,\"signal\":\"TERM\",\"start\":\"0\"}"; check 'rpcd itself: refused' '.result[1] == {"refused":"self"}'
kill_ "$S" "{\"pid\":$SELF,\"signal\":\"KILL\",\"start\":\"0\",\"force\":true}"; check 'rpcd itself, forced: refused' '.result[1] == {"refused":"self"}'
for a in '{"pid":"1","signal":"TERM","start":"0"}' '{"pid":"abc","signal":"TERM","start":"0"}' '{"pid":"1; reboot","signal":"TERM","start":"0"}' \
	'{"pid":1.5,"signal":"TERM","start":"0"}' '{"pid":-1,"signal":"TERM","start":"0"}' '{"pid":0,"signal":"TERM","start":"0"}' '{"pid":99999999,"signal":"TERM","start":"0"}' \
	'{"pid":[1],"signal":"TERM","start":"0"}' '{"signal":"TERM","start":"0"}' \
	'{"pid":12345,"signal":"HUP","start":"0"}' '{"pid":12345,"signal":"9","start":"0"}' '{"pid":12345,"signal":"-9","start":"0"}' '{"pid":12345,"signal":"SIGTERM","start":"0"}' \
	'{"pid":12345,"signal":"term","start":"0"}' '{"pid":12345,"signal":"TERM; reboot","start":"0"}' '{"pid":12345,"signal":"","start":"0"}' '{"pid":12345,"start":"0"}' \
	'{"pid":12345,"signal":"TERM"}' '{"pid":12345,"signal":"TERM","start":0}' '{"pid":12345,"signal":"TERM","start":3000000000}' '{"pid":12345,"signal":"TERM","start":"-1"}' \
	'{"pid":12345,"signal":"TERM","start":""}' '{"pid":12345,"signal":"TERM","start":"1e3"}' '{"pid":12345,"signal":"TERM","start":" 1"}' \
	'{"pid":12345,"signal":"TERM","start":"123456789012345678901"}' \
	'{"pid":12345,"signal":"TERM","start":"0","force":"yes"}' '{"pid":12345,"signal":"TERM","start":"0","params":["-9"]}'
do
	kill_ "$S" "$a"; check "kill $(printf '%s' "$a" | cut -c1-60): INVALID_ARGUMENT" '.result == [2]'
done
kill_ "$S" '{"pid":4194000,"signal":"TERM","start":"0"}'; check 'a pid with no process: NOT_FOUND' '.result == [4]'
if [ -n "${ROUTER_SH:-}" ]; then
	sleep 1
	$ROUTER_SH 'kill $(cat /tmp/sewr-mon-monitor.pid)'
	EXECS=$($ROUTER_SH 'grep -c "\"exec\"" /tmp/sewr-mon-monitor || true')
	CALLS=$($ROUTER_SH 'grep -c "\"kill\"" /tmp/sewr-mon-monitor || true')
	expect "ubus saw the refused kills ($CALLS) and no file exec ($EXECS)" '[ "$CALLS" -gt 20 ] && [ "$EXECS" = 0 ]'
	$ROUTER_SH 'rm -f /tmp/sewr-mon-monitor /tmp/sewr-mon-monitor.pid'
fi

if [ -n "${ROUTER_SH:-}" ]; then
	echo "== kill: processes of this test's own"
	D=/tmp/sewr-mon-test
	$ROUTER_SH "rm -rf $D; mkdir -p $D; printf '%s\n' '#!/bin/sh' 'while :; do sleep 1; done' > $D/dropbear; chmod 755 $D/dropbear"
	# start CMD...: a process of ours in the background; PID, its start
	# time in START, its command line in CMD
	start() {
		PID=$($ROUTER_SH "$* </dev/null >/dev/null 2>&1 & echo \$!")
		sleep 0.3
		call "$S" sewr-monitor processes 2>/dev/null
		START=$(printf '%s' "$REPLY" | jq -r ".result[1].processes[] | select(.pid == $PID) | .start")
		CMD=$(printf '%s' "$REPLY" | jq -r ".result[1].processes[] | select(.pid == $PID) | .cmd")
		[ -n "$START" ] || { $ROUTER_SH "kill $PID"; echo "ABORT: test process $PID isn't in the list" >&2; exit 2; }
	}
	alive() { $ROUTER_SH "kill -0 $1 2>/dev/null"; }
	gone() { i=0; while alive "$1"; do i=$((i + 1)); [ $i -lt 20 ] || return 1; sleep 0.2; done; }
	k() { kill_ "$S" "{\"pid\":$1,\"signal\":\"$2\",\"start\":\"$3\"${4:+,\"force\":true}}"; }

	start sleep 600
	k $PID TERM $((START + 1)); check 'another start time (the pid was reused): refused' '.result[1] == {"refused":"changed"}'
	k $PID TERM 3000000000; check 'a start time past 2^31 ticks (248 days at 100 Hz) is taken as one' '.result[1] == {"refused":"changed"}'
	k $PID TERM 18446744073709551615; check '... and one of 20 digits' '.result[1] == {"refused":"changed"}'
	expect '... and it still runs' 'alive $PID'
	k $PID TERM $START; check 'our sleep: TERM sent' ".result[1] == {\"killed\":true,\"pid\":$PID,\"signal\":\"TERM\"}"
	expect '... and it ended' 'gone $PID'
	k $PID TERM $START; check '... a second kill: NOT_FOUND' '.result == [4]'
	start sleep 600
	k $PID KILL $START; check 'another sleep: KILL sent' '.result[1].killed == true'
	expect '... and it ended' 'gone $PID'

	start $D/dropbear
	DROP=$PID
	k $DROP TERM $START; check 'a process named dropbear, not forced: refused' '.result[1] == {"refused":"critical","name":"dropbear"}'
	expect '... and it still runs' 'alive $DROP'
	k $DROP TERM $START force; check '... forced: TERM sent' '.result[1].killed == true'
	expect '... and it ended' 'gone $DROP'

	LONG=$(printf 'x%.0s' $(seq 1 700))
	start sh -c "'while :; do sleep 1; done'" sh --http-password=hp1 -u user:pw2 "'http://u:pw3@h/?password=pw4&token=t5'" -P mq6 --api-key k7 --passphrase pp8 \
		password hunter2 --key=abc --psk xyz "$LONG"
	printf "  cmd: %s\n" "$CMD" | cut -c1-260 >&2
	expect 'a command line (of sh: -P isn'"'"'t masked, sh isn'"'"'t curl, wget, mosquitto_* or sshpass): options with secret-like names, user:password, URL passwords and query secrets masked' \
		'printf "%s" "$CMD" | grep -qF "sh -c while :; do sleep 1; done sh --http-password=*** -u user:*** http://u:***@h/?password=***&token=*** -P mq6 --api-key *** --passphrase *** password *** --key=*** --psk *** xxx" &&
		! printf "%s" "$CMD" | grep -q -e hp1 -e pw2 -e pw3 -e pw4 -e t5 -e k7 -e pp8 -e hunter2 -e abc -e xyz'
	expect "... cut at 512 bytes ($(printf '%s' "$CMD" | wc -c))" '[ "$(printf "%s" "$CMD" | wc -c)" -le 512 ]'
	k $PID TERM $START; check '... and it is killed' '.result[1].killed == true'
	$ROUTER_SH "rm -rf $D"
fi

if [ -n "${ROUTER_SH:-}" ]; then
	echo "== procd's marks: dropbear's server, an SSH session"
	D=/tmp/sewr-mon-ssh
	KEYS=/etc/dropbear/authorized_keys
	RAN=$($ROUTER_SH 'ubus call service list "{\"name\":\"dropbear\"}" | grep -q "\"running\": true" && echo yes || echo no')
	$ROUTER_SH "rm -rf $D; mkdir -p $D; [ ! -f $KEYS ] || cp -p $KEYS $D/keys
		dropbearkey -t ed25519 -f $D/key >/dev/null 2>&1; dropbearkey -y -f $D/key | grep '^ssh-' >> $KEYS
		[ $RAN = yes ] || /etc/init.d/dropbear start"
	i=0
	until SERVER=$($ROUTER_SH "ubus call service list '{\"name\":\"dropbear\"}' | jsonfilter -e '@.dropbear.instances.*.pid'" | head -n 1) && [ -n "$SERVER" ] &&
		$ROUTER_SH "netstat -ltn 2>/dev/null | grep -q ':22 '"; do
		i=$((i + 1)); [ $i -lt 20 ] || break; sleep 0.5
	done
	$ROUTER_SH "dbclient -y -i $D/key -p 22 root@127.0.0.1 sleep 30 </dev/null >/dev/null 2>&1 & echo \$! > $D/client.pid"
	i=0
	while :; do
		call "$WT" sewr-monitor processes '{"services":true}' 2>/dev/null
		printf '%s' "$REPLY" | jq -e ".result[1].processes | any(.ppid == ${SERVER:-0})" >/dev/null 2>&1 && break
		i=$((i + 1)); [ $i -lt 20 ] || break; sleep 0.5
	done
	expect "procd runs dropbear (main pid ${SERVER:-none})" '[ -n "$SERVER" ]'
	check "dropbear's main process is marked as procd's dropbear service (watcher)" ".result[1].services == true and (.result[1].processes | any(.pid == ${SERVER:-0} and .service == \"dropbear\" and (.instance | test(\"$NAME\"))))"
	check '... an SSH session open to it (its child) is not' ".result[1].processes | map(select(.ppid == ${SERVER:-0})) | length > 0 and all(has(\"service\") or has(\"instance\") | not)"
	CMD=$($ROUTER_SH "ubus call service list '{\"name\":\"dropbear\"}' | jsonfilter -e '@.dropbear.instances.*.command[*]'" | tr '\n' ' ')
	check "... procd's command line for it ($CMD) isn't in the mark" ".result[1].processes | map(select(has(\"service\")) | [.service, .instance] | join(\" \")) | all(test(\"dropbear.main.pid|-F\") | not)"
	$ROUTER_SH "kill \$(cat $D/client.pid) 2>/dev/null; [ $RAN = yes ] || /etc/init.d/dropbear stop
		if [ -f $D/keys ]; then cp -p $D/keys $KEYS; else rm -f $KEYS; fi; rm -rf $D"
fi

if [ -n "${ROUTER_SH:-}" ] && [ -n "${HARNESS:-}" ]; then
	echo "== stand-ins: kernel threads, threads, long uptimes, output bounds"
	D=/tmp/sewr-dry-mon
	$ROUTER_SH "rm -rf $D; mkdir -p $D/proc/2 $D/proc/77 $D/proc/78 $D/proc/500 $D/proc/600 $D/proc/601
		echo '2 (kthreadd) S 0 0 0 0 -1 2129984 0 0 0 0 0 1 0 0 20 0 1 0 5 0 0 18446744073709551615 0 0 0 0 0 0 0 2147483647 0 0 0 0 17 0 0 0 0 0 0' > $D/proc/2/stat
		echo '77 (kworker/0:1-events) I 2 0 0 0 -1 69238880 0 0 0 0 0 31 0 0 20 0 1 0 12 0 0 18446744073709551615 0' > $D/proc/77/stat
		echo '78 (odd kthread) S 5 0 0 0 -1 2097152 0 0 0 0 0 31 0 0 20 0 1 0 12 0 0 18446744073709551615 0' > $D/proc/78/stat
		echo '500 (busy) S 1 0 0 0 -1 4194560 0 0 0 0 0 31 0 0 20 0 1 0 999 0 0 18446744073709551615 0' > $D/proc/500/stat
		printf 'Name:\tbusy\nTgid:\t500\nPid:\t500\n' > $D/proc/500/status
		echo '600 (long up) S 1 0 0 0 -1 4194560 0 0 0 0 0 31 0 0 20 0 1 0 3000000000 0 77 18446744073709551615 0' > $D/proc/600/stat
		printf 'Name:\tlong up\nTgid:\t600\nPid:\t600\n' > $D/proc/600/status
		echo '601 (a thread) S 1 0 0 0 -1 4194560 0 0 0 0 0 31 0 0 20 0 1 0 5 0 0 18446744073709551615 0' > $D/proc/601/stat
		printf 'Name:\ta thread\nTgid:\t600\nPid:\t601\n' > $D/proc/601/status
		printf '%s\n' '#!/bin/sh' 'echo \"\$*\" >> $D/kill.log' > $D/kill
		i=0; while [ \$i -lt 4000 ]; do echo \"ipv4     2 tcp      6 7439 ESTABLISHED src=192.168.1.\$((i % 250)) dst=198.51.100.10 sport=\$((10000 + i)) dport=443 packets=12 bytes=1830 src=198.51.100.10 dst=203.0.113.7 sport=443 dport=\$((10000 + i)) packets=10 bytes=58210 [ASSURED] mark=0 zone=0 use=2\"; i=\$((i + 1)); done > $D/conntrack
		echo 4000 > $D/count
		printf '%s\n' '#!/bin/sh' 'i=0; while [ \$i -lt 3000 ]; do echo \"<6>[ \$i.000000] a kernel line long enough to fill the buffer \$i\"; i=\$((i + 1)); done' > $D/dmesg
		printf '%s\n' '#!/bin/sh' 'i=0; while [ \$i -lt 4000 ]; do echo \"fd00::\$i dev br-lan lladdr aa:bb:cc:00:00:01 REACHABLE\"; i=\$((i + 1)); done' > $D/ip
		printf 'IP address       HW type     Flags       HW address            Mask     Device\n192.168.1.50     0x1         0x2         aa:bb:cc:00:00:01     *        br-lan\n' > $D/arp
		chmod 755 $D/kill $D/dmesg $D/ip
		sed -e \"s|^const PROC = .*|const PROC = '$D/proc';|\" -e \"s|^const KILL = .*|const KILL = '$D/kill';|\" \
			-e \"s|^const CONNTRACK = .*|const CONNTRACK = '$D/conntrack';|\" -e \"s|^const CONNTRACK_COUNT = .*|const CONNTRACK_COUNT = '$D/count';|\" \
			-e \"s|^const DMESG = .*|const DMESG = '$D/dmesg';|\" -e \"s|^const IP = .*|const IP = [ '$D/ip' ];|\" -e \"s|^const ARP = .*|const ARP = '$D/arp';|\" \
			-e \"s|^const IWINFO = .*|const IWINFO = 'sewr-test-iwinfo';|\" -e \"s|^const SERVICE = .*|const SERVICE = 'sewr-test-service';|\" \
			/usr/share/sewr/rpcd/sewr-monitor > $D/plugin.uc
		sed -e \"s|^const P = common.plugin(TAG);|const P = { ...common.plugin(TAG), exec: (reply, cmd, params, cb) => cb(common.STATUS_UNKNOWN_ERROR) };|\" $D/plugin.uc > $D/noexec.uc"
	# the copies run only stand-ins: no /bin/kill, no other /proc/PID, no iwinfo
	COPIES="$D/plugin.uc $D/noexec.uc"
	if [ "$($ROUTER_SH "cat $COPIES | grep -c -e \"^const KILL = '$D/kill';\" -e \"^const PROC = '$D/proc';\" -e \"^const DMESG = '$D/dmesg';\" -e \"^const IP = \[ '$D/ip' \];\" -e \"^const IWINFO = 'sewr-test-iwinfo';\" -e \"^const SERVICE = 'sewr-test-service';\"")" != 12 ] ||
		[ "$($ROUTER_SH "grep -v '^[[:space:]]*//' $COPIES | grep -c -e /bin/kill -e /bin/dmesg -e /sbin/ip -e \"'iwinfo'\" -e \"'service'\" || true")" != 0 ]; then
		echo "ABORT: the copies aren't proven to run only stand-ins" >&2; exit 2
	fi
	h() {
		a=${2:-}
		[ -n "$a" ] || a='{}'
		$ROUTER_SH "ucode $HARNESS ${3:-$D/plugin.uc} dry-sid $1 '$a'" 2>&1 || true
	}
	for pid in 2 77 78; do
		OUT=$(h kill "{\"pid\":$pid,\"signal\":\"KILL\",\"start\":\"12\",\"force\":true}")
		expect "kernel thread $pid (kthreadd, a child of it, PF_KTHREAD): refused" 'printf "%s" "$OUT" | grep -q "\"refused\": \"kernel\""'
	done
	OUT=$(h kill '{"pid":601,"signal":"TERM","start":"5"}')
	expect 'a thread (Tgid isn'"'"'t its id): refused' 'printf "%s" "$OUT" | grep -q "\"refused\": \"thread\""'
	OUT=$(h kill '{"pid":500,"signal":"TERM","start":"999"}')
	expect 'a user process: the kill stand-in runs with -s TERM 500' 'printf "%s" "$OUT" | grep -q "\"killed\": true" && [ "$($ROUTER_SH "cat $D/kill.log")" = "-s TERM 500" ]'
	OUT=$(h kill '{"pid":600,"signal":"KILL","start":"3000000000"}')
	expect 'a process started after 2^31 ticks: killed by its start time' 'printf "%s" "$OUT" | grep -q "\"killed\": true" && $ROUTER_SH "tail -n 1 $D/kill.log" | grep -qx -- "-s KILL 600"'
	# procd's stand-ins (service-stub.uc): one listing secrets, one that never answers
	$ROUTER_SH "start-stop-daemon -S -b -m -p $D/service.pid -x /usr/bin/ucode -- ${HARNESS%/*}/service-stub.uc $D/service.log; sleep 1
		sed -e \"s|^const SERVICE = .*|const SERVICE = 'sewr-test-hang';|\" -e 's|^const SERVICE_TIMEOUT = .*|const SERVICE_TIMEOUT = 1;|' $D/plugin.uc > $D/hang.uc
		sed -e \"s|^const SERVICE = .*|const SERVICE = 'sewr-test-none';|\" $D/plugin.uc > $D/none.uc
		sed -e 's|^const SERVICES_MAX = .*|const SERVICES_MAX = 4;|' $D/plugin.uc > $D/many.uc"
	expect 'the stand-in service object answers' '$ROUTER_SH "ubus call sewr-test-service list" | grep -q envsecret'
	$ROUTER_SH ": > $D/service.log"
	OUT=$(h processes)
	REPLY=$(printf '%s' "$OUT" | sed 's/ status=0$//')
	check 'processes of the stand-in /proc: six, the start times as strings (past 2^31 too), rss in bytes' '(.processes | map(.pid) | sort) == [2, 77, 78, 500, 600, 601] and (.processes[] | select(.pid == 600) | .start == "3000000000" and .rss == 77 * 4096)'
	check '... not asked for services: no services, no marks' '(has("services") | not) and all(.processes[]; has("service") or has("instance") | not)'
	expect '... and procd isn'"'"'t asked' '[ "$($ROUTER_SH "wc -l < $D/service.log")" = 0 ]'
	OUT=$(h processes '{"services":true}')
	REPLY=$(printf '%s' "$OUT" | sed 's/ status=0$//')
	check 'services true, procd asked: 500 marked dropbear/main; a stopped instance, a pid as a string, a name with a space not' '.services == true and ([.processes[] | select(has("service") or has("instance")) | [.pid, .service, .instance]] == [[500, "dropbear", "main"]])'
	expect '... nothing else of procd'"'"'s reply: no command line, environment or data' '! printf "%s" "$OUT" | grep -q -e cmdsecret -e envsecret -e datasecret'
	T0=$(date +%s)
	OUT=$(h processes '{"services":true}' $D/hang.uc)
	REPLY=$(printf '%s' "$OUT" | sed 's/ status=0$//')
	check 'procd not answering (1 s here): the list all the same, services false, nothing marked' '.services == false and (.processes | length) == 6 and all(.processes[]; has("service") | not)'
	expect "... answered within the timeout ($(($(date +%s) - T0)) s)" '[ $(($(date +%s) - T0)) -le 4 ]'
	OUT=$(h processes '{"services":true}' $D/none.uc)
	REPLY=$(printf '%s' "$OUT" | sed 's/ status=0$//')
	check 'no service object: services false, nothing marked' '.services == false and (.processes | length) == 6 and all(.processes[]; has("service") | not)'
	OUT=$(h processes '{"services":true}' $D/many.uc)
	REPLY=$(printf '%s' "$OUT" | sed 's/ status=0$//')
	check 'more services than it takes (4 here): services false (not every main pid could be told), nothing marked' '.services == false and all(.processes[]; has("service") | not)'
	$ROUTER_SH "kill \$(cat $D/service.pid) 2>/dev/null; true"
	# masking: each "> " line of masking.txt as a process, its "< " line
	# what the page must show
	MASKING=$(dirname "$0")/masking.txt
	$ROUTER_SH "sh ${HARNESS%/*}/masking-procs.sh $D/mproc ${HARNESS%/*}/masking.txt
		sed -e \"s|^const PROC = .*|const PROC = '$D/mproc';|\" $D/plugin.uc > $D/mask.uc"
	OUT=$(h processes '' $D/mask.uc)
	REPLY=$(printf '%s' "$OUT" | sed 's/ status=0$//')
	n=1000
	while IFS= read -r want; do
		got=$(printf '%s' "$REPLY" | jq -r ".processes[] | select(.pid == $n) | .cmd")
		if [ "$got" = "${want#< }" ]; then echo "ok   masked as meant: $(printf '%s' "$got" | cut -c1-70)"
		else echo "FAIL masking of pid $n:"; echo "       got  $got"; echo "       want ${want#< }"; fails=$((fails + 1)); fi
		n=$((n + 1))
	done <<-EOF
		$(grep '^< ' "$MASKING")
	EOF
	OUT=$(h conntrack)
	REPLY=$(printf '%s' "$OUT" | sed 's/ status=0$//')
	check 'conntrack of 4000 (1.2 MiB): at most 256 KiB in one read, whole lines, truncated, the count' '(.text | length) <= 262144 and (.text | length) > 255000 and (.text | endswith("use=2\n")) and .truncated == true and .count == 4000'
	OUT=$(h dmesg)
	REPLY=$(printf '%s' "$OUT" | sed 's/ status=0$//')
	check 'dmesg printing 190 KiB: the last 64 KiB, whole lines' '(.text | length) <= 65536 and (.text | length) > 60000 and (.text | startswith("<6>")) and (.text | endswith("buffer 2999\n"))'
	OUT=$(h neighbours)
	REPLY=$(printf '%s' "$OUT" | sed 's/ status=0$//')
	check 'ip neigh printing 220 KiB: 64 KiB, whole lines, truncated' '(.ip.text | length) <= 65536 and (.ip.text | endswith("REACHABLE\n")) and .ip.truncated == true'
	OUT=$(h neighbours '' $D/noexec.uc)
	REPLY=$(printf '%s' "$OUT" | sed 's/ status=0$//')
	check 'a file exec that fails: neighbours from /proc/net/arp, and why (exec_failed)' '(.arp.text | test("192.168.1.50")) and .ip.error == "exec_failed"'
	OUT=$(h dmesg '' $D/noexec.uc)
	REPLY=$(printf '%s' "$OUT" | sed 's/ status=0$//')
	check '... dmesg says why (exec_failed), with the uptime' '.error == "exec_failed" and (.uptime | type) == "string"'
	# a throw in kill's callback: answered once, as a failed kill, without
	# running the callback again
	$ROUTER_SH "sed -e \"s#done(code == 0 ? #die('a throw in the callback'); &#\" $D/plugin.uc > $D/cbthrow.uc; rm -f $D/kill.log"
	expect 'the copy throws in kill'"'"'s callback' '[ "$($ROUTER_SH "grep -c \"a throw in the callback\" $D/cbthrow.uc")" -ge 1 ]'
	OUT=$(h kill '{"pid":500,"signal":"TERM","start":"999"}' $D/cbthrow.uc)
	printf '%s\n' "$OUT" | cut -c1-120 | sed 's/^/  callback throws: /' >&2
	expect 'a throw in kill'"'"'s callback: one answer, a failed kill, no exception' '[ "$(printf "%s\n" "$OUT" | wc -l)" = 1 ] && printf "%s" "$OUT" | grep -q "\"killed\": false.*status=0"'

	if [ -n "${SEQUENCE:-}" ]; then
		echo "== stand-ins: scans one at a time, with an interval"
		# a stand-in iwinfo: one interface, a scan that takes a second
		$ROUTER_SH "printf '%s\n' \"import * as ubus from 'ubus'; import * as uloop from 'uloop';\" \
			\"uloop.init(); const c = ubus.connect(); const timers = [];\" \
			\"const o = c.publish('sewr-test-iwinfo', { devices: { call: () => ({ devices: [ 'phy0-ap0' ] }) },\" \
			\"  scan: { args: { device: '' }, call: req => { req.defer(); push(timers, uloop.timer(1000, () => req.reply({ results: [ { ssid: 'near', bssid: 'AA:BB:CC:00:10:01', channel: 6, mhz: 2437, signal: -60, encryption: { enabled: false } } ] }))); } } });\" \
			\"uloop.run();\" > $D/fakeiw.uc
			start-stop-daemon -S -b -m -p $D/fakeiw.pid -x /usr/bin/ucode -- $D/fakeiw.uc; sleep 1
			sed -e 's|^const SCAN_INTERVAL = .*|const SCAN_INTERVAL = 2;|' $D/plugin.uc > $D/short.uc"
		expect 'the stand-in iwinfo answers' '$ROUTER_SH "ubus call sewr-test-iwinfo devices" | grep -q phy0-ap0'
		OUT=$($ROUTER_SH "ucode $SEQUENCE $D/plugin.uc dry-sid '[[\"scan\",{\"device\":\"phy9-ap0\"}],[\"scan\",{\"device\":\"phy0-ap0\"}],[\"scan\",{\"device\":\"phy0-ap0\"}]]'" 2>&1)
		printf '%s\n' "$OUT" | cut -c1-140 | sed 's/^/  sequence: /' >&2
		expect 'a scan of a listed interface: the networks' 'printf "%s\n" "$OUT" | sed -n 2p | jq -e ".status == 0 and .data.results[0].ssid == \"near\"" >/dev/null'
		expect '... the next within 30 s: refused, interval, wait; nothing scanned' 'printf "%s\n" "$OUT" | sed -n 3p | jq -e ".status == 0 and .data.refused == \"interval\" and .data.wait > 25 and .data.wait <= 30" >/dev/null'
		expect '... an interface iwinfo doesn'"'"'t list: refused, not_listed' 'printf "%s\n" "$OUT" | sed -n 1p | jq -e ".status == 0 and .data == {\"refused\": \"not_listed\"}" >/dev/null'
		OUT=$($ROUTER_SH "ucode $SEQUENCE $D/short.uc dry-sid '[[\"scan\",{\"device\":\"phy0-ap0\"}],[\"sleep\",2500],[\"scan\",{\"device\":\"phy0-ap0\"}]]'" 2>&1)
		expect 'once the interval is over: another scan' '[ "$(printf "%s\n" "$OUT" | jq -s "map(select(.data.results)) | length")" = 2 ]'
		OUT=$($ROUTER_SH "ucode ${SEQUENCE%/*}/twice.uc $D/plugin.uc scan '{\"device\":\"phy0-ap0\"}'" 2>&1)
		printf '%s\n' "$OUT" | cut -c1-140 | sed 's/^/  twice: /' >&2
		expect 'two scans at once: one runs, the other is told busy (command)' '[ "$(printf "%s\n" "$OUT" | grep -c "\"refused\": \"busy\", \"what\": \"command\"")" = 1 ] && [ "$(printf "%s\n" "$OUT" | grep -c "\"ssid\": \"near\"")" = 1 ]'
		# the interval is on the router's uptime (/proc/uptime, a stand-in
		# here), not its clock, which NTP or a user can set back or forward
		$ROUTER_SH "printf '100.00 50.00\n' > $D/uptime
			sed -e \"s|^const UPTIME = .*|const UPTIME = '$D/uptime';|\" $D/plugin.uc > $D/uptime.uc"
		OUT=$($ROUTER_SH "ucode $SEQUENCE $D/uptime.uc dry-sid '[[\"scan\",{\"device\":\"phy0-ap0\"}],[\"file\",\"$D/uptime\",\"110.40 50.00\"],[\"scan\",{\"device\":\"phy0-ap0\"}],[\"file\",\"$D/uptime\",\"131.00 50.00\"],[\"scan\",{\"device\":\"phy0-ap0\"}]]'" 2>&1)
		printf '%s\n' "$OUT" | cut -c1-120 | sed 's/^/  uptime: /' >&2
		expect 'the interval on the uptime: 10 s after a scan, 20 s left; 31 s after, another scan' \
			'[ "$(printf "%s\n" "$OUT" | jq -sc "map(.data | if .results then \"scan\" else .wait end)")" = "[\"scan\",20,\"scan\"]" ]'
		$ROUTER_SH "kill \$(cat $D/fakeiw.pid) 2>/dev/null; true"

		# two kills at once: one runs, the other is busy (command)
		OUT=$($ROUTER_SH "ucode ${SEQUENCE%/*}/twice.uc $D/plugin.uc kill '{\"pid\":500,\"signal\":\"TERM\",\"start\":\"999\"}'" 2>&1)
		printf '%s\n' "$OUT" | cut -c1-120 | sed 's/^/  kills: /' >&2
		expect 'two kills at once: one sent, the other busy (command)' '[ "$(printf "%s\n" "$OUT" | grep -c "\"refused\": \"busy\", \"what\": \"command\"")" = 1 ] && [ "$(printf "%s\n" "$OUT" | grep -c "\"killed\": true")" = 1 ]'

		# callers at once share one call to procd: three, one list call
		$ROUTER_SH "start-stop-daemon -S -b -m -p $D/service.pid -x /usr/bin/ucode -- ${HARNESS%/*}/service-stub.uc $D/service.log; sleep 1; : > $D/service.log"
		OUT=$($ROUTER_SH "ucode ${SEQUENCE%/*}/twice.uc $D/plugin.uc '[[\"processes\",{\"services\":true}],[\"processes\",{\"services\":true}],[\"processes\",{\"services\":true}]]'" 2>&1)
		printf '%s\n' "$OUT" | cut -c1-120 | sed 's/^/  procd shared: /' >&2
		expect 'three callers at once: one list call to procd, each marked' '[ "$($ROUTER_SH "wc -l < $D/service.log")" = 1 ] && [ "$(printf "%s\n" "$OUT" | grep -c "\"service\": \"dropbear\"")" = 3 ]'
		OUT=$($ROUTER_SH "ucode ${SEQUENCE%/*}/twice.uc $D/hang.uc '[[\"processes\",{\"services\":true}],[\"processes\",{\"services\":true}]]'" 2>&1)
		expect '... procd not answering: one call, both answered services false' '[ "$($ROUTER_SH "grep -c hang $D/service.log")" = 1 ] && [ "$(printf "%s\n" "$OUT" | grep -c "\"services\": false")" = 2 ]'
		$ROUTER_SH "kill \$(cat $D/service.pid) 2>/dev/null; true"

		# more callers than share a run: busy (limit), the run answered
		$ROUTER_SH "sed -e 's|^const WAIT_MAX = .*|const WAIT_MAX = 0;|' $D/plugin.uc > $D/nowait.uc"
		OUT=$($ROUTER_SH "ucode ${SEQUENCE%/*}/twice.uc $D/nowait.uc dmesg" 2>&1)
		printf '%s\n' "$OUT" | cut -c1-120 | sed 's/^/  shared: /' >&2
		expect 'a dmesg run shared by more than it takes: the other is busy (limit)' '[ "$(printf "%s\n" "$OUT" | grep -c "\"refused\": \"busy\", \"what\": \"limit\" } status=0")" = 1 ] && [ "$(printf "%s\n" "$OUT" | grep -c "\"uptime\"")" = 1 ]'

		# a throw where a shared run starts: that caller and the next are
		# answered (UNKNOWN_ERROR), the run doesn't stay taken
		$ROUTER_SH "sed -e \"s#runs('dmesg', reply, done => #&die('a throw in start') || #\" $D/plugin.uc > $D/startthrow.uc; grep -c 'a throw in start' $D/startthrow.uc" >/dev/null
		OUT=$($ROUTER_SH "ucode $SEQUENCE $D/startthrow.uc dry-sid '[[\"dmesg\",{}],[\"dmesg\",{}]]'" 2>&1)
		printf '%s\n' "$OUT" | cut -c1-120 | sed 's/^/  start throws: /' >&2
		expect 'a throw where a shared run starts: both calls answered UNKNOWN_ERROR, the next not left waiting' \
			'[ "$(printf "%s\n" "$OUT" | jq -sc "map(.status)" 2>/dev/null)" = "[9,9]" ]'
	fi
	$ROUTER_SH "rm -rf $D"
fi

call "$S" session destroy
call "$V" session destroy
call "$N" session destroy
call "$X" session destroy
call "$WT" session destroy
[ $fails -eq 0 ] && echo "all checks passed" || { echo "$fails checks failed"; exit 1; }
