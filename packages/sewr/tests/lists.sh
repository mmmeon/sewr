#!/bin/sh
# Checks step 6b's fixture end to end against a real rpcd: the plugin
# (lists-sewr.uc, with both ids' objects), its ACL and its definitions
# (ui/core/test/fixtures/lists.json and rows.json), over uhttpd's /ubus, as
# the clients call them: a list's sources, a row's button with a value of the
# row (a good one, one a plugin refuses, a login that may only read), a
# child list with names through add, order, apply and confirm, apply and rollback.
#
#   ROUTER_SH='podman exec -i sewr-dev sh -c' packages/sewr/tests/lists.sh URL
#
#   URL  e.g. http://127.0.0.1:8188
#
# It puts the files in place for the run, with a config of its own, leases, an
# interface of the fixture's protocol, a Wi-Fi network and stand-ins for
# rpcd's iwinfo that lists one client and for netifd's dump with routes (the
# dev container has neither), and with KEEP=1 leaves them there for a
# look in a browser (ui/e2e/lists.ts); the router's watch on the configs
# (drift) and the configs it changes are moved aside while it runs and
# put back at the end (with KEEP=1, by the next run without it). Dev
# container or test router only.
# Needs curl and jq; the root password in PASSWORD, empty by default.

set -eu
BASE=${1:?usage: $0 URL}
URL=$BASE/ubus
PASSWORD=${PASSWORD:-}
HERE=$(dirname "$0")
ROUTER_SH=${ROUTER_SH:?ROUTER_SH: how to run a shell on the router}
fails=0

router() { $ROUTER_SH "$1"; }

call() { # SID OBJECT METHOD [JSON]: REPLY holds the reply
	args=${4:-}
	[ -n "$args" ] || args='{}'
	REPLY=$(printf '%s' "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"call\",\"params\":[\"$1\",\"$2\",\"$3\",$args]}" |
		curl -s "$URL" -H 'Content-Type: application/json' --data-binary @-)
}

check() { # NAME JQ [VALUE]
	if printf '%s' "$REPLY" | jq -e --arg v "${3-}" "$2" >/dev/null 2>&1; then
		echo "ok   $1"
	else
		echo "FAIL $1: $(printf '%s' "$REPLY" | cut -c1-300)"
		fails=$((fails + 1))
	fi
}

setup() {
	# the router's watch on the configs (drift) and the configs this
	# changes (network rpcd lists) aside while this runs, put back whole at the end
	# (with KEEP=1 too, once a run without it removes the fixtures): the
	# applies here mark configs and the commands commit some, which writes
	# them again in uci's own form; the fixture's config comes and goes.
	# A run stopped, or one with KEEP=1, leaves /tmp/sewr-lists-test-aside:
	# the next run stops at once, and puts everything back on its way out.
	router "[ ! -e /tmp/sewr-lists-test-aside ] || { echo '/tmp/sewr-lists-test-aside is there (a run stopped, or one with KEEP=1): putting the fixtures, configs and watch back; run again' >&2; exit 1; }
		mkdir /tmp/sewr-lists-test-aside /tmp/sewr-lists-test-aside/config; [ ! -e /etc/sewr/drift ] || mv /etc/sewr/drift /tmp/sewr-lists-test-aside/drift
		for c in network rpcd lists; do if [ -e /etc/config/\$c ]; then cp -p /etc/config/\$c /tmp/sewr-lists-test-aside/config/\$c; else : > /tmp/sewr-lists-test-aside/config/\$c.none; fi; done"
	$ROUTER_SH 'cat > /usr/share/rpcd/ucode/lists-sewr' < "$HERE/lists-sewr.uc"
	$ROUTER_SH 'cat > /usr/share/rpcd/acl.d/lists-sewr.json' < "$HERE/lists-sewr.acl.json"
	$ROUTER_SH 'cat > /usr/share/sewr/ext.d/lists.json' < "$HERE/../../../ui/core/test/fixtures/lists.json"
	$ROUTER_SH 'cat > /usr/share/sewr/ext.d/rows.json' < "$HERE/../../../ui/core/test/fixtures/rows.json"
	# iwinfo's: one client, on one fake radio; netifd's: routes
	$ROUTER_SH 'cat > /tmp/iwinfo-stub.uc' <<'STUB'
'use strict';
const nothing = { args: {}, call: () => ({}) };
return { iwinfo: {
	devices: { args: {}, call: () => ({ devices: ['wlan0'] }) },
	info: { args: { device: '' }, call: () => ({ ssid: 'fixture', mode: 'Master', channel: 6, frequency: 2437, hwmodes: ['n'], signal: -50, noise: -90, quality: 50, quality_max: 70, bitrate: 72000 }) },
	assoclist: { args: { device: '' }, call: () => ({ results: [{ mac: 'AA:BB:CC:DD:EE:01', signal: -60, noise: -90, inactive: 10, connected_time: 60, rx: { rate: 72000 }, tx: { rate: 72000 }, rx_bytes: 1000, tx_bytes: 2000 }] }) },
	scan: nothing, freqlist: nothing, txpowerlist: nothing, countrylist: nothing,
}, 'network.interface': {
	dump: { args: {}, call: () => ({ interface: [
		{ interface: 'wan', up: true, device: 'eth1', proto: 'dhcp', route: [{ target: '10.9.0.0', mask: 24, nexthop: '10.0.0.1', metric: 5, table: 100 }, { target: '10.8.0.0', mask: 24, nexthop: '10.0.0.1', metric: 5 }] },
	] }) },
} };
STUB
	router "chmod 644 /usr/share/rpcd/ucode/lists-sewr /usr/share/rpcd/acl.d/lists-sewr.json /usr/share/sewr/ext.d/lists.json /usr/share/sewr/ext.d/rows.json
		rm -f /tmp/lists-sewr.log /tmp/lists-busy /tmp/lists-ready
		cp /tmp/dhcp.leases /tmp/dhcp.leases.lists 2>/dev/null
		[ -e /etc/config/wireless ] && [ ! -e /tmp/wireless.lists ] && cp /etc/config/wireless /tmp/wireless.lists
		echo '1893456000 aa:bb:cc:dd:ee:01 192.168.1.10 laptop 01:aa:bb:cc:dd:ee:01' > /tmp/dhcp.leases
		echo '1893456000 aa:bb:cc:dd:ee:02 192.168.1.11 phone 01:aa:bb:cc:dd:ee:02' >> /tmp/dhcp.leases
		echo '[{\"mac\":\"aa:bb:cc:dd:ee:01\",\"vendor\":\"Acme\"}]' > /tmp/lists-vendors
		[ -e /usr/lib/rpcd/iwinfo.so ] && mv /usr/lib/rpcd/iwinfo.so /tmp/iwinfo.so.lists
		mv /tmp/iwinfo-stub.uc /usr/share/rpcd/ucode/iwinfo-stub; chmod 644 /usr/share/rpcd/ucode/iwinfo-stub
		printf 'config main main\n\toption name fixture\n\nconfig item\n\toption code one\n\nconfig item\n\toption code two\n' > /etc/config/lists
		printf \"config wifi-device 'radio0'\n\toption type 'mac80211'\n\toption band '2g'\n\toption channel '6'\n\nconfig wifi-iface 'n0'\n\toption device 'radio0'\n\toption mode 'ap'\n\toption ssid 'fixture'\n\toption encryption 'none'\n\toption network 'lan'\n\nconfig wifi-iface 'n1'\n\toption device 'radio0'\n\toption mode 'ap'\n\toption ssid 'second'\n\toption encryption 'none'\n\toption network 'lan'\n\toption list_tag 'taken'\n\" > /etc/config/wireless
		uci set network.tun0=interface; uci set network.tun0.proto=listp; uci set network.tun0.listkey=k0
		uci set network.p1=listp_tun0; uci set network.p1.desc=One
		uci set network.p2=listp_tun0; uci set network.p2.desc=Two
		uci commit network
		uci -q delete rpcd.lreader; uci set rpcd.lreader=login; uci set rpcd.lreader.username=lreader; uci set rpcd.lreader.password='\$p\$root'
		uci add_list rpcd.lreader.read='sewr*'; uci add_list rpcd.lreader.read=lists-sewr; uci add_list rpcd.lreader.read=rows-sewr; uci commit rpcd
		/etc/init.d/rpcd restart" >/dev/null 2>&1
	sleep 2
}

# back: the configs and the watch as they were (setup), then rpcd again
back() {
	router "if [ -d /tmp/sewr-lists-test-aside ]; then
			for c in network rpcd lists; do if [ -e /tmp/sewr-lists-test-aside/config/\$c.none ]; then rm -f /etc/config/\$c; elif [ -e /tmp/sewr-lists-test-aside/config/\$c ]; then cp -p /tmp/sewr-lists-test-aside/config/\$c /etc/config/\$c; fi; done
			rm -rf /etc/sewr/drift; [ ! -e /tmp/sewr-lists-test-aside/drift ] || mv /tmp/sewr-lists-test-aside/drift /etc/sewr/drift; rm -rf /tmp/sewr-lists-test-aside
		fi
		/etc/init.d/rpcd restart" >/dev/null 2>&1 || true
}

teardown() {
	[ -n "${KEEP:-}" ] && return
	router 'uci -q delete rpcd.lreader; uci commit rpcd
		uci -q delete network.tun0; uci -q delete network.p1; uci -q delete network.p2; uci -q delete network.p9; uci commit network
		rm -f /usr/share/rpcd/ucode/lists-sewr /usr/share/rpcd/ucode/iwinfo-stub /usr/share/rpcd/acl.d/lists-sewr.json /usr/share/sewr/ext.d/lists.json /usr/share/sewr/ext.d/rows.json
		rm -f /etc/config/lists /etc/config/wireless; [ -e /tmp/wireless.lists ] && mv /tmp/wireless.lists /etc/config/wireless
		rm -f /tmp/lists-sewr.log /tmp/lists-busy /tmp/lists-ready /tmp/lists-vendors
		[ -e /tmp/iwinfo.so.lists ] && mv /tmp/iwinfo.so.lists /usr/lib/rpcd/iwinfo.so
		mv /tmp/dhcp.leases.lists /tmp/dhcp.leases 2>/dev/null || rm -f /tmp/dhcp.leases' >/dev/null 2>&1
	back
}
trap teardown EXIT

setup
call 00000000000000000000000000000000 session login "{\"username\":\"root\",\"password\":\"$PASSWORD\"}"
S=$(printf '%s' "$REPLY" | jq -r '.result[1].ubus_rpc_session')
[ "$S" != null ] || { echo "can't log in" >&2; exit 1; }

echo "== the files reach the clients, and a guard says the object is there"
call "$S" sewr-ext list
check 'both handed out' '[.result[1].files[] | select(.name == "lists.json" or .name == "rows.json") | select(.error == null)] | length == 2'
call "$S" sewr-ext guards '{"guards":[{"kind":"ubus","value":"lists-sewr"},{"kind":"ubus","value":"rows-sewr"}]}'
check 'both objects' '.result[1].answers == [true, true]'

echo "== a list's sources"
call "$S" lists-sewr get_vendors
check 'a column by mac' '.result[1].vendors[0].vendor == "Acme"'
call "$S" lists-sewr get_broken
check 'a source that fails fails on its own' '.result[0] != 0 or .error != null'
call "$S" iwinfo assoclist '{"device":"wlan0"}'
check 'the stand-in lists a client' '.result[1].results | length == 1'

echo "== a row's button: the value as data, checked by the plugin too"
call "$S" lists-sewr wake '{"mac":"aa:bb:cc:dd:ee:01","ip":"192.168.1.10"}'
check 'a good value goes through' '.result[1].ok == true'
call "$S" lists-sewr wake '{"mac":"x; reboot","ip":""}'
check 'one that isn'"'"'t a MAC is refused' '.result[1].error == "not a MAC"'
REPLY=$(router 'cat /tmp/lists-sewr.log')
case $REPLY in *'wake aa:bb:cc:dd:ee:01 192.168.1.10'*) case $REPLY in *reboot*) echo 'FAIL the bad value logged'; fails=$((fails + 1));; *) echo 'ok   only the good one was acted on';; esac;; *) echo "FAIL no wake logged: $REPLY"; fails=$((fails + 1));; esac
call "$S" lists-sewr probe '{"interface":"lan","count":"7"}'
check 'an exit status comes back' '.result[1].code == 3 and .result[1].stderr == "no carrier"'

echo "== a login that only reads"
call 00000000000000000000000000000000 session login '{"username":"lreader","password":"'"$PASSWORD"'"}'
R=$(printf '%s' "$REPLY" | jq -r '.result[1].ubus_rpc_session')
call "$R" lists-sewr get_vendors
check 'reads a column' '.result[1].vendors | length == 1'
call "$R" lists-sewr wake '{"mac":"aa:bb:cc:dd:ee:01","ip":""}'
check 'may not press' '.error != null or .result[0] != 0'
call "$S" session access '{"scope":"ubus","object":"rows-sewr","function":"reconnect"}'
check 'root may' '.result[1].access == true'
call "$R" session access '{"scope":"ubus","object":"rows-sewr","function":"reconnect"}'
check 'the reader may not' '.result[1].access == false'

echo "== a child list with names through uci: added named, ordered, applied and confirmed, applied, rolled back"
call "$S" uci add '{"config":"network","type":"listp_tun0","name":"p9","values":{"desc":"Nine"}}'
check 'a named row added' '.result[0] == 0 and .result[1].section == "p9"'
call "$S" uci order '{"config":"network","sections":["p2","p1","p9"]}'
check 'its order staged' '.result[0] == 0'
call "$S" uci get '{"config":"network","type":"listp_tun0"}'
check 'as the form reloads it' '[.result[1].values | to_entries[] | .value | select(.[".type"] == "listp_tun0") | .[".name"]] | sort == ["p1","p2","p9"]'
call "$S" sewr apply '{"timeout":30}'
check 'applied' '.result[0] == 0'
TOKEN=$(printf '%s' "$REPLY" | jq -r '.result[1].token')
sleep 4
call "$S" sewr confirm "{\"token\":\"$TOKEN\"}"
check 'applied and confirmed' '.result == [0, {"confirmed": true}]'
REPLY=$(router 'uci -q get network.p9.desc; uci show network | grep -n "=listp_tun0" | cut -d: -f2 | tr "\n" " "' | jq -Rs .)
check 'in the file, in that order' 'contains("Nine") and test("p2=listp_tun0 network.p1=listp_tun0 network.p9=listp_tun0")'
call "$S" uci set '{"config":"network","section":"p9","values":{"desc":"Changed"}}'
call "$S" sewr apply '{"timeout":30}'
check 'applied, waiting for its confirm' '.result[0] == 0 and (.result[1].token | length) > 0'
TOKEN=$(printf '%s' "$REPLY" | jq -r '.result[1].token')
sleep 1
REPLY=$(router 'uci -q get network.p9.desc' | jq -Rs .); check 'applied: the new value' '. == "Changed\n"'
call "$S" sewr rollback "{\"token\":\"$TOKEN\"}"
check 'rolled back' '.result[0] == 0'
sleep 1
REPLY=$(router 'uci -q get network.p9.desc' | jq -Rs .); check 'rolled back: the old value' '. == "Nine\n"'
router 'uci delete network.p9; uci commit network'

echo "== the plugin's other replies, as the buttons take them"
call "$S" rows-sewr fill_peer '{"peer":"p1"}'
check 'a fill for a named row' '.result[1].values.weight == "w-p1"'
call "$S" rows-sewr generate
check 'a Generate' '.result[1].values.listkey == "generated"'
call "$S" rows-sewr get_public '{"key":"abc"}'
check 'a computed value' '.result[1].public == "pub-abc"'
call "$S" lists-sewr report '{"topic":"x"}'
check 'a show' '.result[1].text == "report on x\n"'

[ "$fails" = 0 ] && echo 'all good' || { echo "$fails failed"; exit 1; }
