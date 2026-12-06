#!/bin/sh
# On the router, for monitor.sh: a stand-in /proc in DIR with one process
# (pid 1000, 1001, …) per "> " line of masking.txt, its arguments as the
# line has them (tab-separated) in its cmdline.
#   sh masking-procs.sh DIR masking.txt
set -eu
dir=$1
n=1000
grep '^> ' "$2" | while IFS= read -r l; do
	mkdir -p "$dir/$n"
	echo "$n (m) S 1 0 0 0 -1 4194560 0 0 0 0 0 0 0 0 20 0 1 0 5 0 0 0" > "$dir/$n/stat"
	printf '%s\n' "${l#> }" | tr '\t\n' '\000\000' > "$dir/$n/cmdline"
	n=$((n + 1))
done
