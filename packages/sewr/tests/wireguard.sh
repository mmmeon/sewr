#!/bin/sh
# Checks sewr-app-wireguard's rpcd plugin (the wireguard-sewr object:
# keys, the tunnels' state, a .conf read and a peer's .conf made) and its
# ACL group over uhttpd's /ubus, as Interfaces uses them, injection
# attempts included.
#
#   ROUTER_SH='podman exec -i sewr-dev sh -c' packages/sewr/tests/wireguard.sh URL
#
#   (-i: the stub goes in on stdin; without it /usr/bin/wg ends up empty)
#
#   URL  e.g. http://127.0.0.1:8188
#
# Without ROUTER_SH only the ACL and refused arguments are checked (and
# the keys, if the router has wg). With it, it also checks the keys, the
# status against a dump it writes, failures of wg, a router without wg,
# .conf files read and made (a peer's, from the network config as the
# caller's session has it: staged changes included, another session's
# not), that no key reaches a command line or the log, and that rpcd
# keeps its descriptors. Where /usr/bin/wg isn't there, it puts tests/
# wg-stub.uc there for the run (WG_STUB=1 does so in any case, moving a
# real one aside) and takes it away at the end; the status's dump is then
# the stub's (/tmp/sewr-wg-dump), otherwise only its shape is checked. It
# stages wireguard_wg0 sections in the network config (uci's delta, never
# committed) and puts the delta back at the end, and reverts what it
# staged in a session: dev container or test router only.
#
# Needs curl and jq, the `limited`, `viewer` and `noaccess` logins
# system.sh describes (granted sewr*, which doesn't reach WireGuard's
# group), and the package's: `wgviewer` (read 'sewr*' and
# 'wireguard-sewr'), `wgadmin` (read and write both) and `wgonly` (read
# 'sewr', write 'wireguard-sewr': not the network config), all of which
# ./dev.sh up adds; the root password in PASSWORD, empty by default.

set -eu
URL=${1:?usage: $0 URL}/ubus
PASSWORD=${PASSWORD:-}
ANON=00000000000000000000000000000000
HERE=$(dirname "$0")
fails=0

# call SID OBJECT METHOD [JSON]: REPLY holds the reply
call() {
	args=${4:-}
	[ -n "$args" ] || args='{}'
	REPLY=$(printf '%s' "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"call\",\"params\":[\"$1\",\"$2\",\"$3\",$args]}" |
		curl -s "$URL" -H 'Content-Type: application/json' --data-binary @-)
	printf '  %-30s %s\n' "$2.$3" "$(printf '%s' "$REPLY" | tr '\n' ' ' | cut -c1-110)" >&2
}

# check NAME JQ [VALUE]: the reply passes JQ ($v: VALUE)
check() {
	if printf '%s' "$REPLY" | jq -e --arg v "${3-}" "$2" >/dev/null 2>&1; then
		echo "ok   $1"
	else
		echo "FAIL $1: $(printf '%s' "$REPLY" | cut -c1-300)"
		fails=$((fails + 1))
	fi
}

expect() {
	if eval "$2"; then echo "ok   $1"; else echo "FAIL $1"; fails=$((fails + 1)); fi
}

# login USER [PASSWORD]: the session, or null
login() {
	call $ANON session login "$(jq -nc --arg u "$1" --arg p "${2-$PASSWORD}" '{username: $u, password: $p}')"
	printf '%s' "$REPLY" | jq -r '.result[1].ubus_rpc_session // "null"'
}

arg() {
	jq -nc --arg v "$2" "{$1: \$v}"
}

# a key as the plugin gives it: 44 characters of base64 for 32 bytes
KEY='^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$'
O=wireguard-sewr

S=$(login limited)
V=$(login viewer)
N=$(login noaccess)
WV=$(login wgviewer)
WA=$(login wgadmin)
WO=$(login wgonly)
for x in "$S" "$V" "$N" "$WV" "$WA" "$WO"; do
	[ "$x" != null ] || { echo "can't log in as limited, viewer, noaccess, wgviewer, wgadmin and wgonly, see the header" >&2; exit 1; }
done

PRIV=yAnz5TF+lXXJte14tji3zlMNq+hd2rYUIgJBgB3fBmk=

echo "== the ACL: wireguard-sewr, granted as any package's group"
for m in get_public_key status parse_conf generate_key generate_pair generate_psk export_peer; do
	call "$V" session access "{\"scope\":\"ubus\",\"object\":\"$O\",\"function\":\"$m\"}"; check "$m: a login granted read sewr* gets nothing of it" '.result[1].access == false'
	call "$S" session access "{\"scope\":\"ubus\",\"object\":\"$O\",\"function\":\"$m\"}"; check "$m: nor one granted write sewr*" '.result[1].access == false'
	call "$WA" session access "{\"scope\":\"ubus\",\"object\":\"$O\",\"function\":\"$m\"}"; check "$m: wgadmin (the group's read and write) may" '.result[1].access == true'
done
for m in get_public_key status parse_conf; do
	call "$WV" session access "{\"scope\":\"ubus\",\"object\":\"$O\",\"function\":\"$m\"}"; check "$m: read access" '.result[1].access == true'
done
for m in generate_key generate_pair generate_psk export_peer; do
	call "$WV" $O $m; check "$m: a read-only grant: denied" '.error.code == -32002'
	call "$N" $O $m; check "$m: a login without the group: denied" '.error.code == -32002'
	call $ANON $O $m; check "$m: not signed in: denied" '.error.code == -32002'
done
call "$S" $O status; check 'status: a sewr* login: denied' '.error.code == -32002'
call "$WA" file exec '{"command":"/usr/bin/wg","params":["genkey"]}'; check 'no file exec of wg for the page' '.error.code == -32002'

echo "== arguments refused"
for k in '""' '"x"' "\"${PRIV%?}\"" "\"${PRIV}A\"" "\"${PRIV%??}B=\"" "\"${PRIV%?}A\"" \
	'"yAnz5TF+lXXJte14tji3zlMNq+hd2rYUIgJBgB3fBm=="' \
	"\"\$(touch /tmp/sewr-wg-pwned1)AAAAAAAAAAAAAAAAAAAAAAAAAAAA=\"" \
	"\"';touch /tmp/sewr-wg-pwned2;'AAAAAAAAAAAAAAAAAAAAAAAAAAA=\"" \
	"\"$PRIV\\n$PRIV\"" "\"$PRIV \"" "\" $PRIV\"" '"-h"' \
	'["yAnz5TF+lXXJte14tji3zlMNq+hd2rYUIgJBgB3fBmk="]' '42' 'null'; do
	call "$WV" $O get_public_key "{\"private_key\":$k}"
	check "get_public_key $(printf '%s' "$k" | cut -c1-40): INVALID_ARGUMENT" '.result == [2]'
done
call "$WV" $O get_public_key '{}'; check 'get_public_key: no key' '.result == [2]'
call "$WV" $O get_public_key "{\"private_key\":\"$PRIV\",\"interface\":\"wg0\"}"; check 'get_public_key: an argument it does not take' '.result == [2]'
for m in generate_key generate_pair generate_psk status; do
	call "$WA" $O $m '{"command":"genkey"}'; check "$m: an argument it does not take" '.result == [2]'
done
call "$WV" $O parse_conf '{"text":42}'; check 'parse_conf: text not a string' '.result == [2]'
call "$WV" $O parse_conf '{}'; check 'parse_conf: no text' '.result == [2]'
call "$WA" $O export_peer "{\"interface\":\"wg0;reboot\",\"public_key\":\"$PRIV\"}"; check 'export_peer: an interface that isn'"'"'t a section name' '.result == [2]'
call "$WA" $O export_peer '{"interface":"wg0","public_key":"x"}'; check 'export_peer: a key that isn'"'"'t one' '.result == [2]'

if [ -z "${ROUTER_SH:-}" ]; then
	call "$WA" $O generate_pair
	if printf '%s' "$REPLY" | jq -e '.result == [8]' >/dev/null; then
		echo "(no wg on the router and no ROUTER_SH: keys and status not checked)"
	else
		check 'generate_pair: a key pair' ".result[1].values | (.private_key | test(\"$KEY\")) and (.public_key | test(\"$KEY\"))"
		P=$(printf '%s' "$REPLY" | jq -r '.result[1].values.public_key')
		call "$WV" $O get_public_key "$(printf '%s' "$REPLY" | jq -c '{private_key: .result[1].values.private_key}')"
		check '... and get_public_key gives its public key' '.result[1] == {public_key: $v}' "$P"
		call "$WV" $O status; check 'status: the interfaces' '.result[1] | has("time") and (.interfaces | type) == "array"'
	fi
	echo "(no ROUTER_SH: failures, .conf files, the log and command lines not checked)"
else
	$ROUTER_SH "ubus call session list '{\"ubus_rpc_session\":\"$WA\"}' >/dev/null 2>&1" ||
		{ echo "ROUTER_SH doesn't reach the router at $URL (no session $WA there)" >&2; exit 1; }
	# the stub where there's no wg (or asked for), put back however the run ends
	STUB=
	if [ -n "${WG_STUB:-}" ] || ! $ROUTER_SH 'test -x /usr/bin/wg'; then
		STUB=1
		$ROUTER_SH 'rm -rf /tmp/sewr-wg-keep; mkdir -p /tmp/sewr-wg-keep; [ ! -e /usr/bin/wg ] || mv /usr/bin/wg /tmp/sewr-wg-keep/wg'
		$ROUTER_SH 'cat > /usr/bin/wg; chmod 755 /usr/bin/wg' < "$HERE/wg-stub.uc"
	fi
	$ROUTER_SH 'rm -f /tmp/sewr-wg-delta /tmp/sewr-wg-argv /tmp/sewr-wg-dump /tmp/sewr-wg-fail /tmp/sewr-wg-bad /tmp/sewr-wg-noread /tmp/sewr-wg-pwned*; [ ! -e /tmp/.uci/network ] || cp -a /tmp/.uci/network /tmp/sewr-wg-delta'
	restore() {
		$ROUTER_SH 'if [ -e /tmp/sewr-wg-delta ]; then mv /tmp/sewr-wg-delta /tmp/.uci/network; else uci revert network; fi
			rm -f /tmp/sewr-wg-dump /tmp/sewr-wg-fail /tmp/sewr-wg-bad /tmp/sewr-wg-noread /tmp/sewr-wg-argv /tmp/sewr-wg-pwned*'
		call "$WA" uci revert '{"config":"network"}' 2>/dev/null
		[ -z "$STUB" ] || $ROUTER_SH 'rm -f /usr/bin/wg; [ ! -e /tmp/sewr-wg-keep/wg ] || mv /tmp/sewr-wg-keep/wg /usr/bin/wg; rm -rf /tmp/sewr-wg-keep'
	}
	trap 'st=$?; restore; exit $st' EXIT
	trap 'exit 130' INT TERM HUP
	[ -z "$STUB" ] || echo "(wg: the stub, tests/wg-stub.uc)"

	echo "== keys"
	call "$WA" $O generate_key
	check 'generate_key: { values: { private_key } }, nothing else' ".result[0] == 0 and (.result[1] | keys) == [\"values\"] and (.result[1].values | keys) == [\"private_key\"] and (.result[1].values.private_key | test(\"$KEY\"))"
	call "$WA" $O generate_pair
	check 'generate_pair: { values: { public_key, private_key } }, two keys' ".result[0] == 0 and (.result[1].values | keys) == [\"private_key\", \"public_key\"] and (.result[1].values.private_key | test(\"$KEY\")) and (.result[1].values.public_key | test(\"$KEY\")) and .result[1].values.private_key != .result[1].values.public_key"
	K1=$(printf '%s' "$REPLY" | jq -r '.result[1].values.private_key')
	P1=$(printf '%s' "$REPLY" | jq -r '.result[1].values.public_key')
	call "$WA" $O generate_pair
	K2=$(printf '%s' "$REPLY" | jq -r '.result[1].values.private_key')
	expect '... a new pair each time' '[ "$K1" != "$K2" ]'
	call "$WV" $O get_public_key "$(arg private_key "$K1")"; check 'get_public_key of the generated key: its public key (a read-only login)' '.result[1] == {public_key: $v}' "$P1"
	call "$WA" $O generate_psk; check 'generate_psk: { values: { preshared_key } }' ".result[0] == 0 and (.result[1].values | keys) == [\"preshared_key\"] and (.result[1].values.preshared_key | test(\"$KEY\"))"
	PSK=$(printf '%s' "$REPLY" | jq -r '.result[1].values.preshared_key')
	expect 'no temporary file left' '[ -z "$($ROUTER_SH "ls -A /var/run/rpcd/wireguard-sewr 2>/dev/null")" ]'
	expect 'its directory only root may use' '[ "$($ROUTER_SH "ls -ld /var/run/rpcd/wireguard-sewr | cut -c1-10")" = drwx------ ]'
	[ -z "$STUB" ] || expect 'no key on any command line wg had' '! $ROUTER_SH "cat /tmp/sewr-wg-argv 2>/dev/null" | grep -q -e "$K1" -e "$K2" -e "$PSK" -e "$PRIV" -e "pwned"'
	[ -z "$STUB" ] || expect 'wg never saw anything but its subcommands' '[ -z "$($ROUTER_SH "cat /tmp/sewr-wg-argv 2>/dev/null" | grep -v -x -e genkey -e genpsk -e pubkey -e "show all dump")" ]'

	# (the stub's flag files make wg fail; the real wg is left alone)
	if [ -n "$STUB" ]; then
		echo "== wg failing"
		$ROUTER_SH 'touch /tmp/sewr-wg-fail'
		for m in generate_key generate_pair generate_psk status; do
			call "$WA" $O $m; check "$m: wg fails: UNKNOWN_ERROR" '.result == [9]'
		done
		call "$WV" $O get_public_key "$(arg private_key "$PRIV")"; check 'get_public_key: wg fails: UNKNOWN_ERROR' '.result == [9]'
		$ROUTER_SH 'rm -f /tmp/sewr-wg-fail; touch /tmp/sewr-wg-bad'
		for m in generate_key generate_pair generate_psk; do
			call "$WA" $O $m; check "$m: wg prints no key: UNKNOWN_ERROR, nothing passed on" '.result == [9]'
		done
		call "$WV" $O get_public_key "$(arg private_key "$PRIV")"; check 'get_public_key: wg prints no key: UNKNOWN_ERROR' '.result == [9]'
		$ROUTER_SH 'rm -f /tmp/sewr-wg-bad'
		# wg gone before the key is written: rpcd must neither die of SIGPIPE nor hang
		PID=$($ROUTER_SH 'pidof rpcd')
		$ROUTER_SH 'touch /tmp/sewr-wg-noread'
		i=0
		while [ $i -lt 30 ]; do
			i=$((i + 1))
			call "$WV" $O get_public_key "$(arg private_key "$PRIV")" 2>/dev/null
		done
		check 'get_public_key: wg exits without reading the key (30 times): UNKNOWN_ERROR' '.result == [9]'
		$ROUTER_SH 'rm -f /tmp/sewr-wg-noread'
		expect '... rpcd is the same process, still answering' '[ "$($ROUTER_SH "pidof rpcd")" = "$PID" ]'
		call "$WA" $O generate_psk; check '... and the next call works' '.result[0] == 0'
	fi

	echo "== no wg"
	$ROUTER_SH 'mv /usr/bin/wg /tmp/sewr-wg-moved'
	for m in generate_key generate_pair generate_psk status; do
		call "$WA" $O $m; check "$m: no wg: NOT_SUPPORTED" '.result == [8]'
	done
	call "$WV" $O get_public_key "$(arg private_key "$PRIV")"; check 'get_public_key: no wg: NOT_SUPPORTED' '.result == [8]'
	call "$WA" $O export_peer "{\"interface\":\"wg0\",\"public_key\":\"$PRIV\"}"; check 'export_peer: no wg: NOT_SUPPORTED' '.result == [8]'
	call "$WV" $O parse_conf '{"text":"[Interface]"}'; check 'parse_conf: runs no wg, works without it' '.result[0] == 0 and .result[1].values == {}'
	$ROUTER_SH 'mv /tmp/sewr-wg-moved /usr/bin/wg'

	echo "== status"
	if [ -n "$STUB" ]; then
		IK=$PRIV
		IP=1Q32VrSR90SRhkl+emghpHvLSo35kNCWninXmF9jVYA=
		A=U7S99xkWlq1jOzuEuYFJ5sUy5Bj3NHRvUz6arl+ut+k=
		B=VfcRqn+9OoXpSfGIlKBqLn14CnboWc5laACxt8BuUrM=
		C=BXxwfP9LdmffeN6xQx1F+QcvUHCwqN4EJ1+jX5kxgoc=
		BADPSK=iAJezVFwoAcpb08Xxc687T4beWzHeRzPUbxzw762Ykc=
		RECENT=$(($($ROUTER_SH 'date +%s') - 100))
		# wg0 with three peers (one seen 100 s ago, one long ago, one never),
		# wg1 without a port or peers, a line too long, and lines of an
		# interface the dump hasn't named
		printf '%s\n' \
			"wg0	$IK	$IP	51820	0x1f" \
			"wg0	$A	$BADPSK	192.0.2.7:51820	10.0.0.2/32,fd00::2/128	$RECENT	1234	5678	25" \
			"wg0	$B	(none)	[2001:db8::1]:4500	10.0.0.3/32	1000	0	0	off" \
			"wg0	$C	(none)	(none)	(none)	0	0	0	off" \
			"wg1	(none)	(none)	0	off" \
			"wgX	$A	$BADPSK	192.0.2.9:1	10.9.0.0/16	1	2	3	off" \
			"wg0	$A	$BADPSK	x	y	z	1	2	3	4" | $ROUTER_SH 'cat > /tmp/sewr-wg-dump'
		# a description per peer: A's enabled section wins over its disabled one
		$ROUTER_SH "uci add network wireguard_wg0 >/dev/null; uci set network.@wireguard_wg0[-1].public_key='$A'; uci set network.@wireguard_wg0[-1].description='old A'; uci set network.@wireguard_wg0[-1].disabled=1
			uci add network wireguard_wg0 >/dev/null; uci set network.@wireguard_wg0[-1].public_key='$A'; uci set network.@wireguard_wg0[-1].description='Phone'
			uci add network wireguard_wg0 >/dev/null; uci set network.@wireguard_wg0[-1].public_key='$B'; uci set network.@wireguard_wg0[-1].description='Office \$(reboot)'
			uci add network wireguard_wg1 >/dev/null; uci set network.@wireguard_wg1[-1].public_key='$C'; uci set network.@wireguard_wg1[-1].description='wrong interface'"
		call "$WV" $O status
		check 'status: the interfaces as the dump has them, with the router time' '.result[0] == 0 and (.result[1].time | type) == "number" and (.result[1].interfaces | map(.name)) == ["wg0", "wg1"]'
		check '... wg0: its public key, port and mark' ".result[1].interfaces[0] | .public_key == \"$IP\" and .listen_port == 51820 and .fwmark == \"0x1f\" and (.peers | length) == 3"
		check '... a peer: its title (its description), endpoint, allowed IPs, handshake (its age by the router'"'"'s clock: recent), traffic and keepalive' ".result[1].interfaces[0].peers[0] | .public_key == \"$A\" and .title == \"Phone\" and .description == \"Phone\" and .endpoint == \"192.0.2.7:51820\" and .allowed_ips == [\"10.0.0.2/32\", \"fd00::2/128\"] and .latest_handshake == $RECENT and .handshake_age >= 100 and .handshake_age < 160 and .recent == true and .rx == 1234 and .tx == 5678 and .persistent_keepalive == 25"
		check '... another, its description as it is, a handshake long ago: not recent' '.result[1].interfaces[0].peers[1] | .title == "Office $(reboot)" and .endpoint == "[2001:db8::1]:4500" and .latest_handshake == 1000 and .handshake_age > 180 and .recent == false and .persistent_keepalive == null'
		check '... a peer of another interface'"'"'s section has no description here: titled by its key; never a handshake' '.result[1].interfaces[0].peers[2] == {public_key: $v, title: "Peer \($v[0:8])…", title_message: {text: "Peer \($v[0:8])…", key: "wireguard.status.peer", args: {key: $v[0:8]}}, endpoint: null, allowed_ips: [], latest_handshake: 0, handshake_age: null, recent: false, rx: 0, tx: 0, persistent_keepalive: null}' "$C"
		check '... wg1: no key, port or mark' '.result[1].interfaces[1] == {name: "wg1", public_key: null, listen_port: null, fwmark: null, peers: []}'
		expect '... no private or preshared key anywhere in the reply' '! printf "%s" "$REPLY" | grep -q -e "$IK" -e "$BADPSK"'
		printf '' | $ROUTER_SH 'cat > /tmp/sewr-wg-dump'
		call "$WV" $O status; check 'status: no interfaces' '.result[1].interfaces == []'
	else
		call "$WV" $O status
		check 'status: the interfaces with their peers (a real wg)' '.result[0] == 0 and (.result[1].interfaces | type) == "array" and all(.result[1].interfaces[]; has("name") and has("peers") and (has("private_key") | not) and all(.peers[]; (has("preshared_key") | not) and has("title") and has("recent")))'
	fi

	echo "== a .conf read: parse_conf"
	P2=VfcRqn+9OoXpSfGIlKBqLn14CnboWc5laACxt8BuUrM=
	CONF=$(printf '[Interface]\r\nPrivateKey = %s\r\nListenPort = 51821\nAddress = 10.0.0.9/24, fd00::9/64\nDNS = 10.0.0.1\nFwMark = 31\nMTU = 1420\n# a comment\n\n[peer]\npublickey = %s\nAllowedIPs = 0.0.0.0/0\nAllowedIPs = ::/0\nEndpoint = [2001:db8::1]:51820\nPersistentKeepalive = 25\nPresharedKey = %s\n[Peer]\nPublicKey = %s\nEndpoint = vpn.example.net:4500\nPersistentKeepalive = off\n' "$PRIV" "$P1" "$PSK" "$P2")
	call "$WV" $O parse_conf "$(arg text "$CONF")"
	check 'parse_conf: [Interface] as the interface'"'"'s values (a decimal mark in hex)' ".result[1].values == {private_key: \"$PRIV\", listen_port: \"51821\", addresses: [\"10.0.0.9/24\", \"fd00::9/64\"], fwmark: \"0x1f\", mtu: \"1420\"}"
	check '... each [Peer] a row, its allowed IPs routed (as wg-quick routes them)' ".result[1].children == [{public_key: \"$P1\", allowed_ips: [\"0.0.0.0/0\", \"::/0\"], endpoint_host: \"2001:db8::1\", endpoint_port: \"51820\", persistent_keepalive: \"25\", preshared_key: \"$PSK\", route_allowed_ips: \"1\"}, {public_key: \"$P2\", endpoint_host: \"vpn.example.net\", endpoint_port: \"4500\", route_allowed_ips: \"1\"}]"
	check '... what netifd has no option for: in notes, by line, each a code and its values with the English' '.result[1].notes[0].key == "wireguard.conf.ignored_dns" and .result[1].notes[0].args == {line: 5, name: "DNS"} and (.result[1].notes | map(.text)) == ["Line 5: DNS left out (DNS servers are the router'"'"'s own settings (Interfaces, DHCP))."]'
	BAD=$(printf '[Interface]\nPrivateKey = nope\nListenPort = 0\nListenPort = 1\nFoo = 1\nAddress = 10.0.0.1/33\nMTU = 100\nFwMark = x\nloose line\n[Peer]\nEndpoint = host\nAllowedIPs = $(reboot)\nPersistentKeepalive = 70000\n[Bar]\n[Interface]\n')
	call "$WV" $O parse_conf "$(arg text "$BAD")"
	check 'parse_conf: every wrong line said, nothing else of it' '(.result[1] | keys) == ["error"] and (.result[1].error | map(.key)) == ["wireguard.conf.not_key", "wireguard.conf.not_port", "wireguard.conf.key_twice", "wireguard.conf.not_interface_key", "wireguard.conf.not_prefix", "wireguard.conf.not_mtu", "wireguard.conf.not_mark", "wireguard.conf.not_key_value", "wireguard.conf.peer_without_key", "wireguard.conf.not_endpoint", "wireguard.conf.not_prefix", "wireguard.conf.not_keepalive", "wireguard.conf.not_section", "wireguard.conf.interface_twice"] and .result[1].error[1].args == {line: 3, value: "0", min: 1, max: 65535} and .result[1].error[11].args == {line: 13, value: "70000", min: 0, max: 65535} and .result[1].error[4].args == {line: 6, name: "Address", value: "10.0.0.1/33"} and (.result[1].error | map(.text)) == ["Line 2: PrivateKey: not a WireGuard key (44 characters of base64, ending in =)", "Line 3: ListenPort: “0” is not a port (1–65535)", "Line 4: ListenPort a second time", "Line 5: Foo: not a key of [Interface]", "Line 6: Address: “10.0.0.1/33” is not an address or prefix", "Line 7: MTU: “100” is not from 576 to 8940", "Line 8: FwMark: “x” is not a mark (a number, or hexadecimal with 0x)", "Line 9: Not “Key = value”", "Line 10: [Peer] without a PublicKey", "Line 11: Endpoint: “host” is not host:port (an IPv6 address in [ ])", "Line 12: AllowedIPs: “$(reboot)” is not an address or prefix", "Line 13: PersistentKeepalive: “70000” is not a number of seconds (0–65535) or off", "Line 14: [Bar]: not a section of a WireGuard configuration", "Line 15: [Interface] a second time"]'
	call "$WV" $O parse_conf '{"text":"just text"}'; check 'parse_conf: not a .conf at all' '(.result[1].error | map(.text)) == ["Line 1: Not in a section ([Interface] or [Peer])"]'
	call "$WV" $O parse_conf '{"text":""}'; check 'parse_conf: empty' '(.result[1].error | map(.text)) == ["No [Interface] or [Peer]: not a WireGuard configuration"]'
	call "$WV" $O parse_conf "$(arg text "$(printf '\357\273\277[Interface]\nListenPort = 51821\n')")"; check 'parse_conf: a leading byte order mark dropped' '.result[1].values == {listen_port: "51821"}'
	call "$WV" $O parse_conf "$(arg text "$(printf '[Interface]\rListenPort = 51821\rMTU = 1420\r\r[Peer]\rPublicKey = %s\r' "$P2")")"
	check 'parse_conf: CR-only line ends' ".result[1].values == {listen_port: \"51821\", mtu: \"1420\"} and .result[1].children == [{public_key: \"$P2\", route_allowed_ips: \"1\"}]"
	call "$WV" $O parse_conf "$(arg text "$(printf '[Interface]\nTable = off\nPreUp = a\nPostUp = b\nPreDown = c\nPostDown = d\nSaveConfig = true\n')")"
	check 'parse_conf: what wg-quick does and netifd has no option for: said by line, nothing taken' '.result[1].values == {} and (.result[1].notes | map(.key)) == ["wireguard.conf.ignored_table", "wireguard.conf.ignored_script", "wireguard.conf.ignored_script", "wireguard.conf.ignored_script", "wireguard.conf.ignored_script", "wireguard.conf.ignored_saveconfig"] and (.result[1].notes | map(.text)) == ["Line 2: Table left out (routes come from each peer'"'"'s “Route the allowed IPs”).", "Line 3: PreUp left out (wg-quick runs it; netifd doesn'"'"'t).", "Line 4: PostUp left out (wg-quick runs it; netifd doesn'"'"'t).", "Line 5: PreDown left out (wg-quick runs it; netifd doesn'"'"'t).", "Line 6: PostDown left out (wg-quick runs it; netifd doesn'"'"'t).", "Line 7: SaveConfig left out (wg-quick only)."]'
	# ADDRS N: N addresses, comma-separated
	ADDRS() { i=0; while [ $i -lt "$1" ]; do printf '10.1.0.%d/32,' $i; i=$((i + 1)); done; }
	call "$WV" $O parse_conf "$(arg text "$(printf '[Interface]\nAddress = %s\n' "$(ADDRS 64)")")"; check 'parse_conf: 64 addresses taken' '.result[1].values.addresses | length == 64'
	call "$WV" $O parse_conf "$(arg text "$(printf '[Interface]\nAddress = %s\n' "$(ADDRS 65)")")"; check 'parse_conf: 65 addresses: said' '(.result[1].error | map(.text)) == ["Line 2: Address: more than 64"]'
	call "$WV" $O parse_conf "$(arg text "$(printf '[Interface]\nAddress = %s\nAddress = 10.2.0.1/32\n' "$(ADDRS 64)")")"; check 'parse_conf: 64 and one more on another line: said' '(.result[1].error | map(.text)) == ["Line 3: Address: more than 64"]'
	BIG=$(head -c 33000 /dev/zero | tr '\0' '#')
	call "$WV" $O parse_conf "$(arg text "$BIG")"; check 'parse_conf: over 32 KiB: refused, max in bytes' '.result[1].error[0].args == {max: 32768} and (.result[1].error | map(.text)) == ["Longer than 32 KiB: not a WireGuard configuration"]'
	MANY=$(i=0; echo '[Interface]'; while [ $i -lt 260 ]; do printf '[Peer]\nPublicKey = %s\n' "$P2"; i=$((i + 1)); done)
	call "$WV" $O parse_conf "$(arg text "$MANY")"; check 'parse_conf: more than 256 peers: said' '(.result[1].error | map(.text)) == ["Line 514: More than 256 peers: the rest left out"]'

	echo "== a peer's .conf: export_peer"
	# a WireGuard interface and its peers staged in wgadmin's session (never committed)
	call "$WA" uci add "$(jq -nc --arg k "$PRIV" '{config: "network", type: "interface", name: "wgx", values: {proto: "wireguard", private_key: $k, listen_port: "51820"}}')"
	check 'staged: an interface' '.result[0] == 0'
	call "$WA" uci add "$(jq -nc --arg p "$P1" --arg k "$K1" --arg s "$PSK" '{config: "network", type: "wireguard_wgx", values: {description: "Phone", public_key: $p, private_key: $k, preshared_key: $s, allowed_ips: ["10.0.0.2/32"], persistent_keepalive: "25"}}')"
	call "$WA" uci add "$(jq -nc --arg p "$P2" '{config: "network", type: "wireguard_wgx", values: {public_key: $p, disabled: "1"}}')"
	call "$WV" $O get_public_key "$(arg private_key "$PRIV")" 2>/dev/null
	IPUB=$(printf '%s' "$REPLY" | jq -r '.result[1].public_key')
	EXPORT=$(jq -nc --arg p "$P1" '{interface: "wgx", public_key: $p, endpoint: "vpn.example.net", addresses: ["10.0.0.2/32"], dns: ["10.0.0.1"], allowed: []}')
	call "$WA" $O export_peer "$EXPORT"
	WANT=$(printf '[Interface]\nPrivateKey = %s\nAddress = 10.0.0.2/32\nDNS = 10.0.0.1\n\n[Peer]\nPublicKey = %s\nPresharedKey = %s\nAllowedIPs = 0.0.0.0/0, ::/0\nEndpoint = vpn.example.net:51820\nPersistentKeepalive = 25\n.' "$K1" "$IPUB" "$PSK")
	check 'export_peer: the peer'"'"'s .conf, from the config as the session has it staged; its name' '.result[1] == {text: ($v | rtrimstr(".")), name: "wgx-Phone.conf", notes: []}' "$WANT"
	call "$WA" $O export_peer "$(jq -nc --arg p "$P2" '{interface: "wgx", public_key: $p, endpoint: "2001:db8::1", addresses: [], dns: [], allowed: ["10.0.0.0/24"]}')"
	check '... a peer without a private key: said; an IPv6 endpoint in [ ]' '.result[1].notes[0].key == "wireguard.export.no_private_key" and (.result[1].notes | map(.text)) == ["The router has no private key for this peer: the configuration has none, add the peer'"'"'s own to it."] and (.result[1].text | startswith("[Interface]\n# PrivateKey = (the peer'"'"'s own)\n\n[Peer]\nPublicKey = ")) and (.result[1].text | endswith("\nAllowedIPs = 10.0.0.0/24\nEndpoint = [2001:db8::1]:51820\n")) and .result[1].name == "wgx-VfcRqn_9.conf"'
	WA2=$(login wgadmin)
	call "$WA2" $O export_peer "$EXPORT"; check 'export_peer: another session (nothing staged there): no such interface' '.result[1] == {error: {text: "There'"'"'s no interface wgx in the settings as saved", key: "wireguard.export.no_interface", args: {interface: "wgx"}}}'
	call "$WA2" session destroy 2>/dev/null
	call "$WO" $O export_peer "$EXPORT"; check 'export_peer: a login that may not read the network config: PERMISSION_DENIED' '.result == [6]'
	# what root has staged with the CLI isn't the session's: rpcd's own view, never /tmp/.uci
	$ROUTER_SH "uci set network.wgy=interface; uci set network.wgy.proto=wireguard; uci set network.wgy.private_key='$PRIV'; uci set network.wgyp=wireguard_wgy; uci set network.wgyp.public_key='$P1'"
	call "$WA" $O export_peer "$(printf '%s' "$EXPORT" | jq -c '. + {interface: "wgy"}')"; check 'export_peer: root'"'"'s uncommitted changes aren'"'"'t the session'"'"'s: no such interface' '(.result[1] | keys) == ["error"] and .result[1].error.text == "There'"'"'s no interface wgy in the settings as saved"'
	$ROUTER_SH "uci delete network.wgy; uci delete network.wgyp"
	# another WireGuard interface, no listen port, no peers of the first's; one of another protocol with a key
	call "$WA" uci add "$(jq -nc --arg k "$PRIV" '{config: "network", type: "interface", name: "wgz", values: {proto: "wireguard", private_key: $k}}')"
	call "$WA" uci add "$(jq -nc --arg p "$P2" '{config: "network", type: "wireguard_wgz", values: {public_key: $p}}')"
	call "$WA" uci add "$(jq -nc --arg k "$PRIV" '{config: "network", type: "interface", name: "wgs", values: {proto: "static", private_key: $k}}')"
	call "$WA" uci add "$(jq -nc --arg p "$P1" '{config: "network", type: "wireguard_wgs", values: {public_key: $p}}')"
	call "$WA" $O export_peer "$(printf '%s' "$EXPORT" | jq -c '. + {interface: "wgz"}')"
	check 'export_peer: only among that interface'"'"'s peers' '.result[1].error.key == "wireguard.export.no_peer" and (.result[1].error.text | test("^No peer of wgz has that public key"))'
	call "$WA" $O export_peer "$(printf '%s' "$EXPORT" | jq -c '. + {interface: "wgs"}')"
	check 'export_peer: an interface of another protocol: said' '(.result[1] | keys) == ["error"] and .result[1].error.key == "wireguard.export.not_wireguard" and .result[1].error.text == "wgs isn'"'"'t a WireGuard interface in the settings as saved"'
	call "$WA" $O export_peer "$(jq -nc --arg p "$P2" '{interface: "wgz", public_key: $p, endpoint: "vpn.example.net", addresses: [], dns: [], allowed: []}')"
	check 'export_peer: no listen port: said, no endpoint in it' '(.result[1].notes | map(.text) | index("The interface has no listen port: the configuration has no endpoint (set a listen port to give one).")) != null and (.result[1].text | contains("Endpoint") | not)'
	# the same key twice: the enabled section, wherever it is; else the first
	P3=BXxwfP9LdmffeN6xQx1F+QcvUHCwqN4EJ1+jX5kxgoc=
	P4=1Q32VrSR90SRhkl+emghpHvLSo35kNCWninXmF9jVYA=
	for v in '{description: "Off", disabled: "1"}' '{description: "On"}' '{description: "Later"}'; do
		call "$WA" uci add "$(jq -nc --arg p "$P3" "{config: \"network\", type: \"wireguard_wgx\", values: ({public_key: \$p} + $v)}")" 2>/dev/null
	done
	for v in '{description: "OffFirst", disabled: "1"}' '{description: "OffLast", disabled: "1"}'; do
		call "$WA" uci add "$(jq -nc --arg p "$P4" "{config: \"network\", type: \"wireguard_wgx\", values: ({public_key: \$p} + $v)}")" 2>/dev/null
	done
	call "$WA" $O export_peer "$(printf '%s' "$EXPORT" | jq -c --arg p "$P3" '. + {public_key: $p}')"; check 'export_peer: a key twice: the enabled section, not a disabled one before it' '.result[1].name == "wgx-On.conf"'
	call "$WA" $O export_peer "$(printf '%s' "$EXPORT" | jq -c --arg p "$P4" '. + {public_key: $p}')"; check '... all disabled: the first' '.result[1].name == "wgx-OffFirst.conf"'
	call "$WA" $O export_peer "$(printf '%s' "$EXPORT" | jq -c '. + {endpoint: "[2001:db8::1]"}')"; check 'export_peer: an endpoint in [ ] as typed: an IPv6 address' '.result[1].text | contains("\nEndpoint = [2001:db8::1]:51820\n")'
	call "$WA" $O export_peer "$(printf '%s' "$EXPORT" | jq -c --argjson a "$(ADDRS 64 | jq -Rc 'split(",") | map(select(. != ""))')" '. + {addresses: $a}')"; check 'export_peer: 64 addresses' '.result[1].text | contains("10.1.0.63/32")'
	call "$WA" $O export_peer "$(printf '%s' "$EXPORT" | jq -c --argjson a "$(ADDRS 65 | jq -Rc 'split(",") | map(select(. != ""))')" '. + {addresses: $a}')"; check 'export_peer: 65 addresses: said' '(.result[1] | keys) == ["error"] and .result[1].error == [{text: "The peer'"'"'s addresses: more than 64", key: "wireguard.export.addresses.too_many", args: {max: 64}}]'
	if [ -n "$STUB" ]; then
		$ROUTER_SH 'touch /tmp/sewr-wg-fail'
		call "$WA" $O export_peer "$EXPORT"; check 'export_peer: wg fails: said, no text' '(.result[1] | keys) == ["error"] and .result[1].error.key == "wireguard.export.no_public_key" and .result[1].error.text == "The interface'"'"'s public key isn'"'"'t known (its private key is missing, or wg couldn'"'"'t work it out)"'
		$ROUTER_SH 'rm -f /tmp/sewr-wg-fail'
	fi
	for bad in '{"endpoint":"$(reboot)"}' '{"endpoint":"a b"}' '{"addresses":["x"]}' '{"dns":["10.0.0.1/24"]}' '{"allowed":["10.0.0.1/33"]}' '{"addresses":"10.0.0.1"}'; do
		call "$WA" $O export_peer "$(printf '%s' "$EXPORT" | jq -c ". + $bad")"
		check "export_peer $bad: said, nothing made" '.result == [2] or (.result[1] | keys) == ["error"]'
	done
	call "$WA" $O export_peer "$(printf '%s' "$EXPORT" | jq -c '. + {addresses: ["10.0.0.2/32", "x"], dns: ["10.0.0.1/24"], allowed: ["10.0.0.1/33"]}')"
	check 'export_peer: each list says which entry is wrong' '(.result[1] | keys) == ["error"] and (.result[1].error | map(.key)) == ["wireguard.export.addresses.not_valid", "wireguard.export.dns.not_valid", "wireguard.export.allowed.not_valid"] and .result[1].error[0].args == {value: "x"} and (.result[1].error | map(.text)) == ["The peer'"'"'s addresses: “x” is not an address or prefix", "DNS servers: “10.0.0.1/24” is not an address", "Through the tunnel: “10.0.0.1/33” is not an address or prefix"]'

	echo "== nothing kept or logged"
	FDS=$($ROUTER_SH 'ls /proc/$(pidof rpcd)/fd | wc -l')
	i=0
	while [ $i -lt 100 ]; do
		i=$((i + 1))
		case $((i % 5)) in
			0) call "$WA" $O generate_pair 2>/dev/null ;;
			1) call "$WV" $O get_public_key "$(arg private_key "$PRIV")" 2>/dev/null ;;
			2) call "$WV" $O get_public_key '{"private_key":"bad"}' 2>/dev/null ;;
			3) call "$WV" $O status 2>/dev/null ;;
			4) call "$WA" $O export_peer "$EXPORT" 2>/dev/null ;;
		esac
	done
	check '100 calls: the last one answered' '.result[0] == 0'
	expect "rpcd's stdin is still /dev/null" '[ "$($ROUTER_SH "readlink /proc/\$(pidof rpcd)/fd/0")" = /dev/null ]'
	expect "rpcd has as many descriptors as before ($FDS)" '[ "$($ROUTER_SH "ls /proc/\$(pidof rpcd)/fd | wc -l")" = "$FDS" ]'
	expect 'no wg left running' '! $ROUTER_SH "pgrep -f /usr/bin/wg" >/dev/null 2>&1'
	expect 'no key reached the log' '! $ROUTER_SH "logread" | grep -q -e "$K1" -e "$K2" -e "$PSK" -e "$PRIV"'
	[ -z "$STUB" ] || expect 'no key on any command line wg had' '! $ROUTER_SH "cat /tmp/sewr-wg-argv 2>/dev/null" | grep -q -e "$K1" -e "$K2" -e "$PSK" -e "$PRIV" -e "pwned"'
	PWNED=$($ROUTER_SH 'ls /tmp/sewr-wg-pwned* 2>/dev/null | wc -l')
	expect 'none of the injected commands ran' '[ "$PWNED" = 0 ]'

	restore
	trap - EXIT INT TERM HUP
fi

for x in "$S" "$V" "$N" "$WV" "$WA" "$WO"; do call "$x" session destroy; done
[ $fails -eq 0 ] && echo "all checks passed" || { echo "$fails checks failed"; exit 1; }
