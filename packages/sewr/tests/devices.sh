#!/bin/sh
# Checks what Interfaces' devices stand on, on a test container, through
# rpcd and uhttpd: the kinds of device packages add (sewr-def-macvlan, -veth
# and -bonding, their real definitions) and the `module` guard they name,
# and definitions past what one list carries (`get`), with a real rpcd.
#
#   ROUTER_SH='podman exec -i sewr-dev sh -c' packages/sewr/tests/devices.sh URL
#
#   URL  e.g. http://127.0.0.1:8188
#
# With KEEP=1 what it puts on the container stays, for ui/e2e/devices.ts.
#
# The container has neither netifd nor a directory for the host's kernel:
# a stand-in for netifd's devices and a /lib/modules of the running kernel
# (the image's modules.builtin, and stand-in .ko files for macvlan and veth,
# none for bonding) go in for the run, so nothing here says netifd took a
# device. A router with a directory of its own for the running kernel is
# refused: it goes nowhere near a real one. The directory it makes has a mark
# (.sewr-test), which ext.sh looks for. Needs curl and jq; the root password
# in PASSWORD, empty by default.

set -eu
URL=${1:?usage: $0 URL}/ubus
PASSWORD=${PASSWORD:-}
ROUTER_SH=${ROUTER_SH:?ROUTER_SH: how to run a shell on the router}
ANON=00000000000000000000000000000000
HERE=$(dirname "$0")
DIR=/usr/share/sewr/ext.d
KEPT=/tmp/sewr-devices-kept
fails=0

router() { $ROUTER_SH "$1"; }

call() { # SID OBJECT METHOD [JSON]: REPLY holds the reply
	args=${4:-}
	[ -n "$args" ] || args='{}'
	REPLY=$(printf '%s' "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"call\",\"params\":[\"$1\",\"$2\",\"$3\",$args]}" |
		curl -s -m 30 "$URL" -H 'Content-Type: application/json' --data-binary @-)
}

check() { # NAME JQ
	if printf '%s' "$REPLY" | jq -e "$2" >/dev/null 2>&1; then
		echo "ok   $1"
	else
		echo "FAIL $1: $(printf '%s' "$REPLY" | cut -c1-300)"
		fails=$((fails + 1))
	fi
}

REL=$(router 'cat /proc/sys/kernel/osrelease')
if router "[ -e /lib/modules/$REL ] && [ ! -e /lib/modules/$REL/.sewr-test ]"; then
	echo "/lib/modules/$REL is there: this is for a container running another kernel" >&2
	exit 1
fi

setup() {
	# what was there is kept (in the dev container, links into a read-only
	# mount: replaced, not written through) and put back at the end
	router "mkdir -p $KEPT; for n in macvlan veth bonding; do
		[ -e $KEPT/\$n.json ] || [ ! -e $DIR/\$n.json ] || cp -a $DIR/\$n.json $KEPT/; rm -f $DIR/\$n.json
	done"
	for n in macvlan veth bonding; do
		$ROUTER_SH "cat > $DIR/$n.json" < "$HERE/../../sewr-def-$n/root/usr/share/sewr/ext.d/$n.json"
	done
	$ROUTER_SH 'cat > /usr/share/rpcd/ucode/netifd-stub' <<'STUB'
'use strict';
const device = (type, devtype) => ({ up: true, present: true, type, devtype });
return {
	'network.device': { status: { args: {}, call: () => ({
		eth0: device('Network device', 'ethernet'), eth1: device('Network device', 'ethernet'), eth2: device('Network device', 'ethernet'),
		'br-lan': device('bridge', 'bridge'), lo: device('Network device', 'loopback'),
	}) } },
	network: { get_proto_handlers: { args: {}, call: () => ({ dhcp: {}, dhcpv6: {}, ppp: {}, pppoe: {} }) } },
};
STUB
	router "set -e
		chmod 644 $DIR/macvlan.json $DIR/veth.json $DIR/bonding.json /usr/share/rpcd/ucode/netifd-stub
		builtin=\$(ls -d /lib/modules/*/modules.builtin | head -1)
		mkdir -p /lib/modules/$REL; : > /lib/modules/$REL/.sewr-test
		cp \$builtin /lib/modules/$REL/
		: > /lib/modules/$REL/macvlan.ko; : > /lib/modules/$REL/veth.ko
		i=10; while [ \$i -lt 22 ]; do
			printf '{\"sewr\":2,\"id\":\"zz-big-%s\",\"sources\":{\"board\":{\"object\":\"system\",\"method\":\"board\",\"parse\":{\"as\":\"json\"}}},\"contribute\":[{\"slot\":\"menu\",\"title\":\"Big %s\",\"blocks\":[{\"type\":\"text\",\"text\":\"The page of big %s\"},{\"type\":\"values\",\"source\":\"board\",\"items\":[{\"label\":\"Host\",\"field\":\"hostname\"}]}]}]%30000s}' \$i \$i \$i '' > $DIR/zz-big-\$i.json
			i=\$((i + 1))
		done
		uci -q delete network.zzvrf || true; uci set network.zzvrf=device; uci set network.zzvrf.name=vrf0; uci set network.zzvrf.type=vrf; uci set network.zzvrf.table=100; uci commit network
		uci -q delete rpcd.dreader || true; uci set rpcd.dreader=login; uci set rpcd.dreader.username=dreader; uci set rpcd.dreader.password='\$p\$root'
		uci add_list rpcd.dreader.read='sewr*'; uci commit rpcd
		/etc/init.d/rpcd restart" >/dev/null || { echo "setup failed" >&2; exit 1; }
	sleep 2
}

teardown() {
	[ -n "${KEEP:-}" ] && return
	router "rm -f $DIR/macvlan.json $DIR/veth.json $DIR/bonding.json $DIR/zz-big-*.json /usr/share/rpcd/ucode/netifd-stub
		[ ! -d $KEPT ] || { cp -a $KEPT/. $DIR/; rm -rf $KEPT; }
		rm -f /lib/modules/$REL/modules.builtin /lib/modules/$REL/macvlan.ko /lib/modules/$REL/veth.ko /lib/modules/$REL/bonding.ko /lib/modules/$REL/.sewr-test
		rmdir /lib/modules/$REL
		uci -q delete network.zzvrf; uci commit network; uci -q delete rpcd.dreader; uci commit rpcd
		/etc/init.d/rpcd restart" >/dev/null 2>&1
}
trap teardown EXIT

setup

call $ANON session login "$(jq -nc --arg p "$PASSWORD" '{username: "root", password: $p}')"
S=$(printf '%s' "$REPLY" | jq -r '.result[1].ubus_rpc_session')
call $ANON session login "$(jq -nc --arg p "$PASSWORD" '{username: "dreader", password: $p}')"
D=$(printf '%s' "$REPLY" | jq -r '.result[1].ubus_rpc_session')
[ "$S" != null ] && [ "$D" != null ] || { echo "can't log in" >&2; exit 1; }

echo "== guards of the real definitions"
call "$S" sewr-ext guards '{"guards":[{"kind":"module","value":"8021q"},{"kind":"module","value":"macvlan"},{"kind":"module","value":"veth"},{"kind":"module","value":"bonding"}]}'
check '8021q built in; macvlan and veth there to load; no bonding' '.result[1].answers == [true, true, true, false]'
call "$D" sewr-ext guards '{"guards":[{"kind":"module","value":"8021q"}]}'
check 'a read-only login asks the guard the page needs' '.result[1].answers == [true]'

echo "== a list past 256 KiB"
call "$S" sewr-ext list
check 'at most 256 KiB of text in one reply' '([.result[1].files[].text // "" | length] | add) <= 262144'
MORE=$(printf '%s' "$REPLY" | jq -r '[.result[1].files[] | select(.more == true) | .name] | join(" ")')
check 'some past it, and no file refused for it' '[.result[1].files[] | select(.more == true)] | length > 0 and all(has("key"))'
check 'the three definitions and the twelve big ones listed' '[.result[1].files[].name] as $n | ($n | map(select(startswith("zz-big-"))) | length) == 12 and all("macvlan.json", "veth.json", "bonding.json"; . as $f | $n | index($f) != null)'
for n in $MORE; do
	call "$D" sewr-ext get "{\"name\":\"$n\"}"
	check "got $n, a read-only login" '.result[1].text | fromjson | .sewr == 2'
done

echo "== rpcd itself, on a device section (no sewr code: that the form's calls work on it)"
call "$S" uci add '{"config":"network","type":"device","values":{"name":"eth0.10","type":"8021q","ifname":"eth0","vid":"10"}}'
SEC=$(printf '%s' "$REPLY" | jq -r '.result[1].section')
call "$S" uci get "{\"config\":\"network\",\"section\":\"$SEC\"}"
check 'a VLAN as staged' '.result[1].values | .type == "8021q" and .name == "eth0.10" and .ifname == "eth0" and .vid == "10" and .[".type"] == "device"'
call "$D" uci add '{"config":"network","type":"device","values":{"name":"x","type":"8021q"}}'
check 'a read-only login can'"'"'t add one' '.error.code == -32002'
call "$S" uci revert '{"config":"network"}'
call "$S" uci changes '{"config":"network"}'
check 'and reverted' '(.result[1].changes // []) == []'

echo
[ $fails -eq 0 ] && echo "all ok" || { echo "$fails failed"; exit 1; }
