#!/bin/sh
# A minimal OpenWrt "boot" for a container: procd's real PID 1 boot hangs
# in early init without a kernel or hotplug, but started as a normal
# process it still provides the system and service ubus objects that rpcd
# and the init scripts use.

# rootless podman without /etc/subuid maps only uid 0, so daemons that
# drop privileges (logd) fail on setgid(); let them "drop" to root instead
sed -i 's/^logd:x:[0-9]*:[0-9]*:/logd:x:0:0:/' /etc/passwd

mkdir -p /var/run/ubus /var/lock /var/log /var/state /tmp/.uci

# wait UNTIL... : up to 10 s for a command to succeed
wait_for() {
	n=0
	until "$@"; do
		n=$((n + 1))
		[ $n -lt 100 ] || { echo "entrypoint: gave up waiting for: $*" >&2; exit 1; }
		sleep 0.1
	done
}

/sbin/ubusd -s /var/run/ubus/ubus.sock &
wait_for test -S /var/run/ubus/ubus.sock

/sbin/procd -s /var/run/ubus/ubus.sock &
wait_for sh -c 'ubus -t 1 list service >/dev/null 2>&1'

. /lib/functions.sh

# first boot: /etc/config/{system,network}, as /etc/init.d/boot makes them
[ -f /etc/config/system ] || { /bin/board_detect; /bin/config_generate; } >/dev/null 2>&1

# the mark the scripts that change things look for (`system board`'s
# board_name, ui/e2e/gate.ts), on every start
mkdir -p /tmp/sysinfo
echo sewr-dev-container > /tmp/sysinfo/board_name

for f in /etc/uci-defaults/*; do
	[ -f "$f" ] && ( . "$f" ) >/dev/null 2>&1 && rm -f "$f"
done
# committed, as /etc/init.d/boot's uci_apply_defaults does: some scripts
# only set (uhttpd-mod-ubus' 00_uhttpd_ubus: ubus_prefix), which left
# them staged in /tmp/.uci, in every session's changes
uci commit

# root's crontab, without anything that downloads on a schedule
mkdir -p /etc/crontabs
touch /etc/crontabs/root
sed -i '/apk \(update\|upgrade\)\|opkg update\|upgradable/d' /etc/crontabs/root

for s in log cron rpcd uhttpd; do
	/etc/init.d/$s start
done

trap 'exit 0' TERM INT
while :; do sleep 3600 & wait $!; done
