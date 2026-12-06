#!/bin/sh
# Checks the app packages' plugins (ddns-sewr, vnstat2-sewr, nlbwmon-sewr,
# pbr-sewr) through harness.uc, with every path and program they use
# redirected into a directory of its own in /tmp: a ddns config and status
# directory there, stubs for vnstat, nlbw, dynamic_dns_lucihelper.sh and
# dnsmasq, files standing for nft, ipset, AdGuard Home and nlbwmon's socket,
# and a procd service of its own standing for nlbwmon's (a sleep, removed
# at the end). Nothing of the router's own is read, run or changed.
#
#   ROUTER_SH='podman exec -i sewr-dev sh -c' packages/sewr/tests/defs.sh
#
# Needs ucode on the router. Removes its directory at the end.

set -eu
: "${ROUTER_SH:?a shell command on the router, e.g. podman exec CONTAINER sh -c}"
HERE=$(cd "$(dirname "$0")" && pwd)
# packages/, where the sewr-app-* packages are
TOP=$HERE/../..
T=/tmp/sewr-defs-test.$$
# the procd service standing for nlbwmon's
SVC=sewr-defs-test-$$
LOCAL=$(mktemp -d)
fails=0
cleanup() { $ROUTER_SH "ubus call service delete '{\"name\":\"$SVC\"}' >/dev/null 2>&1; rm -rf $T"; rm -rf "$LOCAL"; }
trap cleanup EXIT
trap 'exit 130' INT TERM

put() { $ROUTER_SH "cat > $2" < "$1"; }
on() { $ROUTER_SH "$1"; }
check() {
	if printf '%s' "$REPLY" | grep -q -- "$2"; then echo "ok   $1"; else echo "FAIL $1: $REPLY"; fails=$((fails + 1)); fi
}

on "mkdir -p $T/config $T/run $T/bin && chmod 0700 $T"
put "$HERE/harness.uc" "$T/harness.uc"

# the plugins, their paths in $T
U=usr/share/rpcd/ucode
sed -e "s|^const CONFDIR = '/etc/config';|const CONFDIR = '$T/config';|" -e "s|^const RUNDIR = '/var/run/ddns';|const RUNDIR = '$T/run';|" \
	-e "s|^const HELPER = '/usr/lib/ddns/dynamic_dns_lucihelper.sh';|const HELPER = '$T/bin/lucihelper';|" "$TOP/sewr-app-ddns/root/$U/ddns-sewr" > "$LOCAL/ddns.uc"
sed -e "s|^const VNSTAT = '/usr/bin/vnstat';|const VNSTAT = '$T/bin/vnstat';|" -e "s|^const TIMEOUT = 28;|const TIMEOUT = 2;|" "$TOP/sewr-app-vnstat2/root/$U/vnstat2-sewr" > "$LOCAL/vnstat.uc"
sed -e "s|^const NLBW = '/usr/sbin/nlbw';|const NLBW = '$T/bin/nlbw';|" -e "s|^const SOCKET = '/var/run/nlbwmon.sock';|const SOCKET = '$T/nlbwmon.sock';|" \
	-e "s|^const SERVICE = 'nlbwmon';|const SERVICE = '$SVC';|" "$TOP/sewr-app-nlbwmon/root/$U/nlbwmon-sewr" > "$LOCAL/nlbw.uc"
sed -e "s|^const DNSMASQ = '/usr/sbin/dnsmasq';|const DNSMASQ = '$T/bin/dnsmasq';|" -e "s|^const NFT = '/usr/sbin/nft';|const NFT = '$T/bin/nft';|" \
	-e "s|^const IPSET = '/usr/sbin/ipset';|const IPSET = '$T/bin/ipset';|" -e "s|^const ADGUARD = '/usr/bin/AdGuardHome';|const ADGUARD = '$T/bin/AdGuardHome';|" \
	"$TOP/sewr-app-pbr/root/$U/pbr-sewr" > "$LOCAL/pbr.uc"
grep -q "'$T/config'" "$LOCAL/ddns.uc" && grep -q "'$T/run'" "$LOCAL/ddns.uc" && grep -q "'$T/bin/lucihelper'" "$LOCAL/ddns.uc" \
	&& grep -q "'$T/bin/vnstat'" "$LOCAL/vnstat.uc" && grep -q "^const TIMEOUT = 2;" "$LOCAL/vnstat.uc" \
	&& grep -q "'$T/bin/nlbw'" "$LOCAL/nlbw.uc" && grep -q "'$T/nlbwmon.sock'" "$LOCAL/nlbw.uc" && grep -q "'$SVC'" "$LOCAL/nlbw.uc" \
	&& grep -q "'$T/bin/dnsmasq'" "$LOCAL/pbr.uc" && grep -q "'$T/bin/nft'" "$LOCAL/pbr.uc" && grep -q "'$T/bin/ipset'" "$LOCAL/pbr.uc" && grep -q "'$T/bin/AdGuardHome'" "$LOCAL/pbr.uc" \
	|| { echo "FAIL the paths weren't redirected"; exit 1; }
for p in ddns vnstat nlbw pbr; do put "$LOCAL/$p.uc" "$T/$p.uc"; done
if on "for p in ddns vnstat nlbw pbr; do ucode -c -o $T/x.bin $T/\$p.uc || exit 1; done"; then echo "ok   the four compile"; else echo "FAIL a plugin does not compile"; fails=$((fails + 1)); fi

# h PLUGIN METHOD JSON: REPLY holds the reply (the JSON goes through a file: no quoting on the way)
h() {
	printf '%s' "$3" > "$LOCAL/args.json"
	put "$LOCAL/args.json" "$T/args.json"
	REPLY=$(on "ucode -L /usr/share/ucode $T/harness.uc $T/$1.uc SID $2 \"\$(cat $T/args.json)\"" 2>&1 | tr '\n' ' ')
}
# the stubs: each logs its arguments, one per line, then a line ---
stub() {
	printf '#!/bin/sh\nfor a in "$@"; do echo "$a"; done >> %s/%s.log; echo --- >> %s/%s.log\n%s\n' "$T" "$1" "$T" "$1" "$2" > "$LOCAL/stub"
	put "$LOCAL/stub" "$T/bin/$1"
	on "chmod 0755 $T/bin/$1"
}
log() { REPLY=$(on "cat $T/$1.log 2>/dev/null; : > $T/$1.log" | tr '\n' ' '); [ -n "$REPLY" ] || REPLY=none; }

echo "== ddns-sewr"
cat > "$LOCAL/ddns" <<'EOF'
config ddns 'global'
	option ddns_rundir '/var/run/../etc'

config service 'myddns_ipv4'
	option enabled '1'

config service 'other'
EOF
put "$LOCAL/ddns" "$T/config/ddns"
on "printf '203.0.113.7\n' > $T/run/myddns_ipv4.ip; touch -d @1700000000 $T/run/myddns_ipv4.update; echo 1 > $T/run/myddns_ipv4.pid; echo 999999999 > $T/run/other.pid"
stub lucihelper 'exit 0'
h ddns get_service '{"service":"myddns_ipv4"}'
check 'a service: its address, last update, running (a rundir with .. is ignored)' '"service": "myddns_ipv4", "address": "203.0.113.7", "running": true, "updated": 1700000000 } status=0'
h ddns get_service '{"service":"other"}'
check 'no .ip, no .update, a dead pid' '"service": "other", "address": "", "running": false } status=0'
h ddns get_service '{"service":"nothere"}'
check 'a service with no files' '"address": "", "running": false } status=0'
for bad in '"a;b"' '"../x"' '"-x"' '""' '"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"' '1' '["x"]'; do
	h ddns get_service "{\"service\":$bad}"
	check "get_service refuses $bad" '(null) status=2'
done
h ddns reload_service '{"service":"myddns_ipv4"}'
check 'reload: code 0' '{ "code": 0 } status=0'
log lucihelper
check 'reload: the helper as LuCI runs it' '^-S myddns_ipv4 -- start --- $'
h ddns reload_service '{"service":"global"}'
check 'reload of a section that is no service: NOT_FOUND' '(null) status=4'
h ddns reload_service '{"service":"nothere"}'
check 'reload of no section: NOT_FOUND' '(null) status=4'
h ddns reload_service '{"service":"x;reboot"}'
check 'reload refuses a name with ;' '(null) status=2'
log lucihelper
check 'nothing else ran the helper' '^none$'
stub lucihelper 'exit 3'
h ddns reload_service '{"service":"other"}'
check 'reload: the exit status' '{ "code": 3 } status=0'
printf "config ddns 'global'\n\toption ddns_rundir '$T/run'\n\nconfig service 'myddns_ipv4'\n" > "$LOCAL/ddns"
put "$LOCAL/ddns" "$T/config/ddns"
h ddns get_service '{"service":"myddns_ipv4"}'
check 'the config'"'"'s own rundir' '"address": "203.0.113.7"'
on "rm -f $T/bin/lucihelper"
h ddns reload_service '{"service":"myddns_ipv4"}'
check 'no helper: a failed exit status, said' '"code": 127'

echo "== vnstat2-sewr"
TODAY=$(on "date +%Y-%m-%d")
Y=${TODAY%%-*}; M=${TODAY#*-}; M=${M%-*}; D=${TODAY##*-}
M=${M#0}; D=${D#0}
cat > "$LOCAL/vnstat" <<EOF
case "\$*" in
*'-i nope'*) echo 'Error: Unable to select interface "nope".' >&2; exit 1 ;;
'--json d 1 -i old') echo '{"interfaces":[{"name":"old","traffic":{"day":[{"date":{"year":2001,"month":1,"day":1},"rx":5,"tx":6}]}}]}' ;;
'--json m 1 -i old') echo '{"interfaces":[{"name":"old","traffic":{"month":[{"date":{"year":2001,"month":1},"rx":5,"tx":6}]}}]}' ;;
'--json d 1 -i mfail') echo '{"interfaces":[{"name":"mfail","traffic":{"day":[]}}]}' ;;
'--json m 1 -i mfail') exit 1 ;;
'--json d 1 -i mhang') echo '{"interfaces":[{"name":"mhang","traffic":{"day":[]}}]}' ;;
'--json m 1 -i mhang') exec sleep 5 ;;
'--json d 1 -i '*) echo '{"interfaces":[{"name":"eth0","traffic":{"day":[{"date":{"year":$Y,"month":$M,"day":$D},"rx":1000,"tx":2000}]}}]}' ;;
'--json m 1 -i '*) echo '{"interfaces":[{"name":"eth0","traffic":{"month":[{"date":{"year":$Y,"month":$M},"rx":30000,"tx":40000}]}}]}' ;;
'--remove -i eth0 --force') echo 'Interface "eth0" removed from database.' ;;
'--remove -i '*) echo 'Error: Interface not found in database.'; exit 1 ;;
'--json d 31') echo '{"vnstatversion":"2.13","interfaces":[{"name":"eth0","traffic":{"day":[]}}]}' ;;
'--json h 48') cat $T/vnstat.out; exit 1 ;;
'--json m 12') echo 'not json' ;;
'--json f 50') echo '{"interfaces":[]}' ;;
'--json d 2') echo '{}' ;;
'--json d 3') printf '{"interfaces":[],"pad":"'; head -c 270000 /dev/zero | tr '\\0' x; printf '"}' ;;
'--json d 4') exec sleep 5 ;;
esac
EOF
stub vnstat "$(cat "$LOCAL/vnstat")"
h vnstat get_interface '{"interface":"br-lan"}'
check 'today and this month' '{ "interface": "br-lan", "today_rx": 1000, "today_tx": 2000, "month_rx": 30000, "month_tx": 40000 } status=0'
log vnstat
check 'its two reads, the name as one argument' '^--json d 1 -i br-lan --- --json m 1 -i br-lan --- $'
h vnstat get_interface '{"interface":"old"}'
check 'entries of another day and month: 0' '"today_rx": 0, "today_tx": 0, "month_rx": 0, "month_tx": 0 } status=0'
h vnstat get_interface '{"interface":"nope"}'
check 'vnstat failing: NOT_FOUND' '(null) status=4'
# the second run failing, or hanging: one reply, NOT_FOUND, within TIMEOUT
h vnstat get_interface '{"interface":"mfail"}'
check 'get_interface: the month run failing: NOT_FOUND' '^(null) status=4 $'
start=$(date +%s)
h vnstat get_interface '{"interface":"mhang"}'
check 'get_interface: the month run hanging: one reply, NOT_FOUND' '^(null) status=4 $'
took=$(($(date +%s) - start))
if [ "$took" -le 2 ]; then echo "ok   get_interface: the two runs within TIMEOUT (${took} s)"; else echo "FAIL get_interface: took ${took} s, over TIMEOUT (2 s here)"; fails=$((fails + 1)); fi
for bad in '"-x"' "\"a'b\"" '"a b"' '"a;b"' '"eth0123456789012"' '""' '2'; do
	h vnstat get_interface "{\"interface\":$bad}"
	check "get_interface refuses $bad" '(null) status=2'
	h vnstat remove_interface "{\"interface\":$bad}"
	check "remove_interface refuses $bad" '(null) status=2'
done
log vnstat
check 'only the reads that passed ran (the month run of mfail and mhang too)' '^--json d 1 -i old --- --json m 1 -i old --- --json d 1 -i nope --- --json d 1 -i mfail --- --json m 1 -i mfail --- --json d 1 -i mhang --- --json m 1 -i mhang --- $'
h vnstat remove_interface '{"interface":"eth0"}'
check 'remove: code 0 and its output' '"code": 0, "stderr": "Interface \\"eth0\\" removed from database.\\n" } status=0'
h vnstat remove_interface '{"interface":"wlan9"}'
check 'remove: a failure, its message' '"code": 1, "stderr": "Error: Interface not found in database.\\n" } status=0'
log vnstat
check 'remove as vnStat takes it' '^--remove -i eth0 --force --- --remove -i wlan9 --force --- $'
h vnstat get_traffic '{"period":"d","count":31}'
check 'traffic: vnstat'"'"'s JSON' '{ "vnstatversion": "2.13", "interfaces": \[ { "name": "eth0", "traffic": { "day": \[ \] } } \] } status=0'
on "echo 'Error: Database is empty.' > $T/vnstat.out"
h vnstat get_traffic '{"period":"h","count":48}'
check 'traffic: an empty database (nothing added yet) is none, not an error' '{ "interfaces": \[ \] } status=0'
on "printf 'Error: Unable to open database directory \"/var/lib/vnstat\": No such file or directory\nThe vnStat daemon should have created this directory when started.\n' > $T/vnstat.out"
h vnstat get_traffic '{"period":"h","count":48}'
check 'traffic: no database yet is none, said missing' '{ "interfaces": \[ \], "missing": "database" } status=0'
on "echo 'Error: something else' > $T/vnstat.out"
h vnstat get_traffic '{"period":"h","count":48}'
check 'traffic: another vnstat failure: NOT_FOUND' '(null) status=4'
h vnstat get_traffic '{"period":"m","count":12}'
check 'traffic: not JSON: NOT_FOUND' '(null) status=4'
h vnstat get_traffic '{"period":"f","count":50}'
check 'traffic: a count of 50 taken' '{ "interfaces": \[ \] } status=0'
h vnstat get_traffic '{"period":"d","count":2}'
check 'traffic: JSON without interfaces: NOT_FOUND' '(null) status=4'
h vnstat get_traffic '{"period":"d","count":3}'
check 'traffic: more than file exec hands back (256 KiB; valid JSON even): NOT_FOUND' '(null) status=4'
# rpcd kills a hung vnstat at its exec timeout (30 s); the call gives up
# after TIMEOUT (2 s here) and the stub's sleep ends by itself
start=$(date +%s)
h vnstat get_traffic '{"period":"d","count":4}'
check 'traffic: vnstat taking longer than TIMEOUT (2 s here): NOT_FOUND' '(null) status=4'
took=$(($(date +%s) - start))
if [ "$took" -lt 5 ]; then echo "ok   traffic: given up after TIMEOUT, not waited for (${took} s)"; else echo "FAIL traffic: waited ${took} s for a vnstat that hung"; fails=$((fails + 1)); fi
for bad in '"period":"x","count":1' '"period":"d;reboot","count":1' '"period":"","count":1' '"period":"d","count":0' '"period":"d","count":51' '"period":"d","count":"5"' '"period":"d","count":1.5' '"count":5' '"period":"d"'; do
	h vnstat get_traffic "{$bad}"
	check "get_traffic refuses {$bad}" '(null) status=2'
done
log vnstat
check 'traffic: the command lines, only those that passed' '^--json d 31 --- --json h 48 --- --json h 48 --- --json h 48 --- --json m 12 --- --json f 50 --- --json d 2 --- --json d 3 --- --json d 4 --- $'
on "rm -f $T/bin/vnstat"
h vnstat get_interface '{"interface":"eth0"}'
check 'no vnstat: NOT_FOUND' '(null) status=4'
h vnstat get_traffic '{"period":"f","count":1}'
check 'no vnstat: traffic NOT_FOUND' '(null) status=4'

echo "== nlbwmon-sewr"
cat > "$LOCAL/nlbw" <<'EOF'
case "$*" in
'-c list') printf '2026-09-01\n20261001\nnot a date\n2026-08-01\n2026-10-01\n' ;;
'-c json -g family -o -rx_bytes') echo '{"columns":["family","rx_bytes"],"data":[[4,100]]}' ;;
'-c json -g family,mac,ip -t 2026-09-01') echo '{"columns":["mac"],"data":[["aa"]]}' ;;
'-c json -g layer7') echo 'not json' ;;
*) exit 1 ;;
esac
EOF
stub nlbw "$(cat "$LOCAL/nlbw")"
h nlbw get_periods '{}'
check 'nlbwmon not running: no periods, said missing' '{ "periods": \[ \], "missing": "daemon" } status=0'
h nlbw get_period '{"period":"","group":"family","order":"-rx_bytes"}'
check 'nlbwmon not running: no traffic, said missing' '{ "columns": \[ \], "data": \[ \], "missing": "daemon" } status=0'
h nlbw get_period '{"period":"x;reboot","group":"family","order":""}'
check 'nlbwmon not running: a bad period still refused' '(null) status=2'
log nlbw
check 'nlbwmon not running: nlbw not run' '^none$'
# a socket left behind by an nlbwmon that crashed: still not running
on "touch $T/nlbwmon.sock"
h nlbw get_periods '{}'
check 'a stale socket, no service running: no periods, said missing' '{ "periods": \[ \], "missing": "daemon" } status=0'
h nlbw get_period '{"period":"","group":"family","order":"-rx_bytes"}'
check 'a stale socket, no service running: no traffic, said missing' '{ "columns": \[ \], "data": \[ \], "missing": "daemon" } status=0'
# its service registered, its instance not running (a command that ends at once)
on "ubus call service set '{\"name\":\"$SVC\",\"instances\":{\"i\":{\"command\":[\"/bin/true\"]}}}'"
on "sleep 1"
h nlbw get_periods '{}'
check 'its service'"'"'s instance not running: said missing' '{ "periods": \[ \], "missing": "daemon" } status=0'
log nlbw
check 'a stale socket: nlbw not run' '^none$'
# nlbwmon running: its socket there and its service's instance running
on "ubus call service set '{\"name\":\"$SVC\",\"instances\":{\"i\":{\"command\":[\"/bin/sleep\",\"600\"]}}}'"
on "sleep 1"
h nlbw get_periods '{}'
check 'periods: newest first, both forms, once, others skipped' '{ "periods": \[ { "period": "2026-10-01" }, { "period": "2026-09-01" }, { "period": "2026-08-01" } \] } status=0'
h nlbw get_period '{"period":"","group":"family","order":"-rx_bytes"}'
check 'the current period' '{ "columns": \[ "family", "rx_bytes" \], "data": \[ \[ 4, 100 \] \] } status=0'
h nlbw get_period '{"period":"2026-09-01","group":"family,mac,ip","order":""}'
check 'a past period, no order' '"columns": \[ "mac" \]'
h nlbw get_period '{"period":"","group":"layer7","order":""}'
check 'not JSON: NOT_FOUND' '(null) status=4'
h nlbw get_period '{"period":"","group":"family","order":"rx"}'
check 'nlbw failing: NOT_FOUND' '(null) status=4'
log nlbw
check 'the command lines' '^-c list --- -c json -g family -o -rx_bytes --- -c json -g family,mac,ip -t 2026-09-01 --- -c json -g layer7 --- -c json -g family -o rx --- $'
for bad in '"period":"2026-9-1","group":"family","order":""' '"period":"x;reboot","group":"family","order":""' '"period":"","group":"","order":""' \
	'"period":"","group":"Family","order":""' '"period":"","group":"family;reboot","order":""' '"period":"","group":"family,","order":""' \
	'"period":"","group":"family","order":"--x"' '"period":"","group":"family","order":"-rx bytes"' '"group":"family"' '"period":1,"group":"family","order":""'; do
	h nlbw get_period "{$bad}"
	check "get_period refuses {$bad}" '(null) status=2'
done
log nlbw
check 'none of those ran' '^none$'
on "rm -f $T/bin/nlbw"
h nlbw get_periods '{}'
check 'no nlbw: periods NOT_FOUND' '(null) status=4'
h nlbw get_period '{"period":"","group":"family","order":""}'
check 'no nlbw: period NOT_FOUND' '(null) status=4'

echo "== pbr-sewr"
h pbr get_resolvers '{}'
check 'no dnsmasq: none only' '{ "resolvers": \[ { "value": "none", "label": "Disabled" } \] } status=0'
stub dnsmasq "echo 'Dnsmasq version 2.90'; echo 'Compile time options: IPv6 GNU-getopt no-DBus UBus ipset nftset auth'"
h pbr get_resolvers '{}'
check 'built with both, but no nft or ipset: none only' '{ "resolvers": \[ { "value": "none", "label": "Disabled" } \] } status=0'
on "touch $T/bin/nft $T/bin/ipset $T/bin/AdGuardHome"
h pbr get_resolvers '{}'
check 'everything' '\[ { "value": "none", "label": "Disabled" }, { "value": "dnsmasq.nftset", "label": "dnsmasq nft set" }, { "value": "dnsmasq.ipset", "label": "dnsmasq ipset" }, { "value": "adguardhome.ipset", "label": "AdGuard Home ipset" } \]'
stub dnsmasq "echo 'Compile time options: IPv6 no-ipset no-nftset'"
h pbr get_resolvers '{}'
check 'no-ipset and no-nftset are neither' '\[ { "value": "none", "label": "Disabled" }, { "value": "adguardhome.ipset", "label": "AdGuard Home ipset" } \]'

echo "$fails failed"
[ "$fails" -eq 0 ]
