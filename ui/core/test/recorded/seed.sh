#!/bin/sh
# What recorded.test.ts expects of the dev container before record.ts
# runs: made-up DHCP leases (one expiring in 12 h, one in 1 h, and a
# DHCPv6 one in 12 h), a static
# lease, a crontab line, a throwaway SSH key, two log lines, two applies
# in sewr's history (written as the plugin writes them), a fixed ULA
# prefix, netifd running
# (the container's entrypoint doesn't start it) and stand-ins for
# speedtest-monitor's commands (its definition's guard and sources).
#
#   ROUTER_SH='podman exec -i sewr-dev sh -c' ui/core/test/recorded/seed.sh
#   node ui/core/test/recorded/record.ts
#
# It changes the container: run it on the dev container only, on a fresh
# one (./dev.sh down; ./dev.sh up) for a recording without the plugin
# tests' leftovers.

set -eu
: "${ROUTER_SH:?a shell command on the dev container, e.g. podman exec -i sewr-dev sh -c}"
$ROUTER_SH '
	set -e
	[ "$(cat /tmp/sysinfo/board_name 2>/dev/null)" = sewr-dev-container ] || { echo "not the dev container" >&2; exit 2; }
	# the ULA prefix is random per container: a fixed ULA prefix, the same
	# every time, keeps a re-recording from changing it
	uci set network.globals.ula_prefix=fd00:db8:d::/48
	uci commit network
	/etc/init.d/network start
	i=0; until ubus list network.interface >/dev/null 2>&1; do i=$((i + 1)); [ $i -lt 10 ] || exit 1; sleep 1; done # (busybox sleep: whole seconds)
	now=$(date +%s)
	printf "%d 02:00:5e:00:10:00 192.168.1.100 laptop 01:02:00:5e:00:10:00\n%d 02:00:5e:00:11:00 192.168.1.101 * *\n" $((now + 43200)) $((now + 3600)) > /tmp/dhcp.leases
	# and a DHCPv6 lease as dnsmasq writes one: its own DUID, then the client
	printf "duid 00:01:00:01:2e:a0:00:00:02:00:5e:00:00:01\n%d 1 fd00:db8:d::1a3 laptop 00:01:00:01:2e:a0:10:00:02:00:5e:00:10:00\n" $((now + 43200)) >> /tmp/dhcp.leases
	uci -q delete dhcp.printer || true
	uci set dhcp.printer=host
	uci set dhcp.printer.name=printer
	uci set dhcp.printer.mac=02:00:5e:00:12:00
	uci set dhcp.printer.ip=192.168.1.20
	uci commit dhcp
	printf "# sewr recording\n30 3 * * 0 /bin/true\n" > /etc/crontabs/root
	mkdir -p /etc/sewr/history
	chmod 700 /etc/sewr /etc/sewr/history
	cat > /etc/sewr/history/00000001-11111111111111111111111111111111.json <<EOF
{ "format": 1, "time": $((now - 3600)), "login": "root", "client": "web", "changes": [ { "config": "dhcp", "section": "printer", "type": "host", "anonymous": false, "op": "added", "options": { "name": [ null, "printer" ], "mac": [ null, "00:00:5e:00:53:20" ], "ip": [ null, "192.168.1.20" ] } } ] }
EOF
	cat > /etc/sewr/history/00000002-22222222222222222222222222222222.json <<EOF
{ "format": 1, "time": $((now - 60)), "login": "root", "client": "terminal", "changes": [ { "config": "system", "section": "ntp", "type": "timeserver", "anonymous": false, "op": "changed", "options": { "enable_server": [ "1", "0" ] } } ] }
EOF
	chmod 600 /etc/sewr/history/00000001-11111111111111111111111111111111.json /etc/sewr/history/00000002-22222222222222222222222222222222.json
	mkdir -p /etc/dropbear
	echo "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIPDUT0adeZweESPogYbXFmzJTB+qAj51GAKUTc9KJHh3 test@sewr-recording" > /etc/dropbear/authorized_keys
	chmod 600 /etc/dropbear/authorized_keys
	printf "#!/bin/sh\nprintf \"#time\\\\tmethod\\\\n\"\n" > /usr/bin/speedtest-monitor
	printf "#!/bin/sh\nexit 0\n" > /usr/bin/librespeed-curl
	chmod 755 /usr/bin/speedtest-monitor /usr/bin/librespeed-curl
	logger -t sewr-recording -p user.notice "a notice for the log page"
	logger -t sewr-recording -p daemon.warn "a warning for the log page"
'
echo "seeded; now: node ui/core/test/recorded/record.ts URL"
