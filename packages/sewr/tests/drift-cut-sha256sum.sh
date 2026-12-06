#!/bin/sh
# sha256sum's output cut right after ".../zzsewrdriftnet" in the line of
# ".../zzsewrdriftnetwork", then killed (drift.sh)
/bin/busybox sha256sum "$@" | awk -v b=/etc/config/zzsewrdriftnetwork '$2 == b { printf "%s  %s", $1, substr(b, 1, length(b) - 4); exit } { print }'
kill -9 $$
