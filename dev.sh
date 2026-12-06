#!/bin/sh
# sewr's dev container: an OpenWrt rootfs running rpcd and uhttpd, with
# sewr's packages linked in as they would install (podman or docker).
#
#   ./dev.sh up [--pkg DIR]...  build the image if needed, start the
#                     container, link every packages/* (and each DIR) in,
#                     with what they depend on installed; build the web UI
#                     if it isn't
#   ./dev.sh reload   link the packages' files again (new or removed files,
#                     a new web build), rebuild the themes index, reload rpcd
#   ./dev.sh watch [--web]  reload whenever a package's files change;
#                     --web also rebuilds the web UI as its sources change
#                     (for UI work, pnpm -C ui dev reloads faster)
#   ./dev.sh shell    shell inside the container
#   ./dev.sh logs     follow the system log
#   ./dev.sh down     stop and remove the container
#   ./dev.sh rebuild  build the image again
#   ./dev.sh pkg FILE...  a clean container (nothing mounted) with built
#                     .apk files installed, as on a router (root login only)
#
#   NAME    container name, default sewr-dev
#   PORT    port on 127.0.0.1, default 8188
#   ENGINE  podman or docker, default podman if installed
#   TAG     openwrt/rootfs tag, default x86-64-25.12.5 (25.12 or later: apk)
#   FEED    an apk feed for dependencies OpenWrt's feeds haven't (e.g.
#           speedtest-monitor), default none
#
# Web UI: http://127.0.0.1:PORT/ui/, user root, empty password.
#
# Each package directory is mounted read-only at /opt/pkg/NAME and the
# files under its root/ and htdocs/ are symlinked into / and /www/. Only
# directories are mounted: a file mount stays pinned to the old inode when
# an editor saves by replacing the file. /etc/config files are copied
# (uci writes them) and uci-defaults scripts run once, on up. A --pkg DIR
# named like one of sewr's packages takes its place.
#
# The image has what the packages depend on (SEWR_DEPENDS) that the feeds
# have, or else FEED has; its tag carries a hash of that list and of dev/, so a new
# dependency or a change to dev/ builds a new image on the next up. A --pkg DIR's are added to the container.
#
# The container is marked as a dev container (`system board` answers
# board_name sewr-dev-container), which the tests that change things look
# for, and up adds the test logins packages/sewr/tests describe (root's
# password): `limited` (a full admin short of `*`), `viewer` (read
# sewr*), `watcher` and `secrets` (a viewer with the private watch or
# secret tier), `noaccess`, `wgviewer`, `wgadmin` and `wgonly`. The container carries the label sewr.dev=1; this script acts
# on no container without it.

set -eu
ROOT=$(cd "$(dirname "$0")" && pwd)

ENGINE=${ENGINE:-$(command -v podman || command -v docker || :)}
[ -n "$ENGINE" ] || { echo 'needs podman or docker (ENGINE)' >&2; exit 1; }
TAG=${TAG:-x86-64-25.12.5}

# deps DIR...: what the packages in DIR... depend on (SEWR_DEPENDS), one
# name per line, without conflicts (!name) or sewr's own packages
deps() {
	for d; do
		for m in "$d/Makefile" "$d/Makefile.example"; do
			[ -f "$m" ] && sed -n 's/^SEWR_DEPENDS:=//p' "$m"
		done
	done | tr ',' '\n' | sed -n 's/^ *\([a-z0-9][a-z0-9._+-]*\).*/\1/p' |
		grep -vx 'sewr\|sewr-web' | sort -u
}
DEPS=$(deps "$ROOT"/packages/*)
FEED=${FEED-}
# the image's tag: a hash of those and of dev/, so a change to either
# builds a new image on the next up
IMAGE=${IMAGE:-sewr-dev:$TAG-$( { printf '%s\n' "$DEPS" "$FEED"; cat "$ROOT"/dev/*; } | cksum | cut -c1-8)}
NAME=${NAME:-sewr-dev}
PORT=${PORT:-8188}

usage() { sed -n '2,28p' "$0" | sed 's/^# \{0,1\}//'; exit 1; }

die() { echo "$*" >&2; exit 1; }

# mine: whether container NAME exists (exit status); refuses one that isn't
# a dev container (no sewr.dev label), so another project's is never touched
mine() {
	l=$($ENGINE container inspect -f '{{index .Config.Labels "sewr.dev"}}' "$NAME" 2>/dev/null) || return 1
	[ "$l" = 1 ] || die "$NAME isn't a sewr dev container (no label sewr.dev=1): left alone; pick another NAME"
}

# need: the container must be there
need() { mine || die "no container $NAME (NAME=...; $0 up starts one)"; }

# a path for -v: absolute, and nothing -v or the shell would take apart
mountable() {
	case $1 in
		*[[:space:]]*|*[:,\\*?]*|*[[]*|*[]]*)
			die "$2: $1: a path with blanks, ':', ',', '\\' or glob characters can't be mounted; move or link it elsewhere" ;;
	esac
}

build() {
	$ENGINE build --build-arg TAG="$TAG" --build-arg EXTRA="$(echo $DEPS)" --build-arg FEED="$FEED" -t "$IMAGE" "$ROOT/dev"
}

# start ARGS...: a new container, with extra run arguments
start() {
	$ENGINE image inspect "$IMAGE" >/dev/null 2>&1 || build
	if mine; then $ENGINE rm -f "$NAME" >/dev/null; fi
	# NET_RAW: ping, as on a router
	$ENGINE run -d --name "$NAME" --label sewr.dev=1 -p "127.0.0.1:$PORT:80" --cap-add NET_RAW "$@" "$IMAGE" >/dev/null

	printf 'waiting for uhttpd'
	i=0
	until $ENGINE exec "$NAME" wget -q -O /dev/null \
		--post-data '{"jsonrpc":"2.0","id":1,"method":"list","params":["00000000000000000000000000000000","session"]}' \
		http://127.0.0.1/ubus 2>/dev/null; do
		i=$((i + 1))
		# the entrypoint exits (and the container stops) when it gives up
		[ "$($ENGINE container inspect -f '{{.State.Running}}' "$NAME" 2>/dev/null)" = true ] ||
			{ echo; die "$NAME stopped while starting, see: $ENGINE logs $NAME"; }
		[ $i -lt 20 ] || { echo; die "uhttpd did not come up, see: $ENGINE logs $NAME"; }
		printf .
		sleep $((i < 5 ? 1 : 2))
	done
	echo
}

up() {
	# the --pkg directories, one per line: checked, so no blanks or globs
	extra=
	while [ $# -gt 0 ]; do
		case $1 in
			--pkg)
				[ -d "${2:-}" ] || die "--pkg: no directory ${2:-}"
				d=$(cd "$2" && pwd)
				mountable "$d" --pkg
				case ${d##*/} in *[!A-Za-z0-9._-]*|'') die "--pkg: $d: a package directory's name is letters, digits, '.', '_' and '-'" ;; esac
				case "
$extra" in *"/${d##*/}
"*) die "--pkg: two directories named ${d##*/}" ;; esac
				extra="$extra$d
"
				shift 2 ;;
			*) usage ;;
		esac
	done
	mountable "$ROOT" "the repository"
	web

	# sewr's packages, but those a --pkg DIR of the same name replaces
	set --
	for m in "$ROOT"/packages/*/Makefile; do
		d=${m%/Makefile}
		case "
$extra" in *"/${d##*/}
"*) continue ;; esac
		set -- "$@" -v "$d:/opt/pkg/${d##*/}:ro,z"
	done
	for d in $extra; do
		set -- "$@" -v "$d:/opt/pkg/${d##*/}:ro,z"
	done
	start "$@"

	reload
	$ENGINE exec "$NAME" sh -c '
		# the uci-defaults scripts of each package, as apk runs them on
		# install, and again nothing that downloads on a schedule
		for f in /opt/pkg/*/root/etc/uci-defaults/*; do
			[ -f "$f" ] && ( . "$f" ) >/dev/null 2>&1
		done
		sed -i "/apk \\(update\\|upgrade\\)\\|opkg update\\|upgradable/d" /etc/crontabs/root

		# the test logins packages/sewr/tests use: login NAME READ WRITE
		# (made again each time, so their grants follow this list)
		set -f
		login() {
			uci -q delete rpcd.$1
			uci set rpcd.$1=login
			uci set rpcd.$1.username=$1
			uci set rpcd.$1.password="\$p\$root"
			for g in $2; do uci add_list rpcd.$1.read=$g; done
			for g in $3; do uci add_list rpcd.$1.write=$g; done
		}
		login limited "sewr* private-sewr*" "sewr* private-sewr*"
		login viewer "sewr*" ""
		login watcher "sewr* private-sewr-watch*" ""
		login secrets "sewr* private-sewr-secret*" ""
		login noaccess sewr ""
		login wgviewer "sewr* wireguard-sewr" ""
		login wgadmin "sewr* wireguard-sewr" "sewr* wireguard-sewr"
		login wgonly sewr wireguard-sewr
		uci commit rpcd
		/etc/init.d/rpcd reload' >/dev/null || die "up: setting up the packages and logins failed (see above)"

	# what the packages depend on that the image hasn't (a --pkg DIR's):
	# installed from the feeds, with their uci-defaults run as on install;
	# those the feeds haven't are named (the packages' pages say so too)
	# shellcheck disable=SC2086 # $extra: checked directories, one per line
	want=$(printf '%s\n' "$DEPS" $(deps $extra) | sed '/^$/d' | sort -u)
	missing=$($ENGINE exec -e WANT="$want" -e FEED="$FEED" "$NAME" sh -c '
		add=
		for p in $WANT; do
			apk info -e "$p" >/dev/null 2>&1 && continue
			# the image tried it already
			if grep -qx "$p" /etc/sewr-dev-unavailable 2>/dev/null; then printf "%s " "$p"; else add="$add $p"; fi
		done
		[ -n "$add" ] || exit 0
		apk update >/dev/null 2>&1
		for p in $add; do
			if apk add "$p" >/dev/null 2>&1; then
				echo "installed $p" >&2
			elif [ -n "$FEED" ] &&
				{ [ -f /etc/apk/keys/wrt.pem ] || wget -q -O /etc/apk/keys/wrt.pem "$FEED/wrt.pem"; } &&
				apk add --repository "$FEED/packages.adb" "$p" >/dev/null 2>&1; then
				echo "installed $p from $FEED" >&2
			else
				printf "%s " "$p"
			fi
		done
		for f in /etc/uci-defaults/*; do
			[ -f "$f" ] && ( . "$f" ) >/dev/null 2>&1 && rm -f "$f"
		done
		sed -i "/apk \\(update\\|upgrade\\)\\|opkg update\\|upgradable/d" /etc/crontabs/root
		/etc/init.d/rpcd reload >/dev/null 2>&1')
	[ -z "$missing" ] || echo "not in the feeds (packages that need them say so): $missing"

	[ -f "$ROOT/packages/sewr-web/htdocs/ui/index.html" ] ||
		echo "the web UI isn't built: pnpm -C ui build:web, then $0 reload"
	echo "sewr: http://127.0.0.1:$PORT/ui/  (user root, empty password)"
}

# web: build the web UI if it isn't (and pnpm is there)
web() {
	[ ! -f "$ROOT/packages/sewr-web/htdocs/ui/index.html" ] && command -v pnpm >/dev/null || return 0
	echo "building the web UI"
	{ [ -d "$ROOT/ui/node_modules" ] || pnpm -C "$ROOT/ui" install; } &&
		pnpm -C "$ROOT/ui" build:web >/dev/null || echo "the web UI didn't build (see above)" >&2
}

reload() {
	$ENGINE exec "$NAME" sh -c '
		# links to files a package no longer has (e.g. an old web build)
		find /etc /usr /www -type l 2>/dev/null | while read -r l; do
			case $(readlink "$l") in /opt/pkg/*) [ -e "$l" ] || rm -f "$l" ;; esac
		done

		for p in /opt/pkg/*; do
			[ -d "$p" ] || continue
			for d in root htdocs; do
				[ -d "$p/$d" ] || continue
				dest=/; [ $d = htdocs ] && dest=/www/
				( cd "$p/$d" && find . -type f ) | while read -r f; do
					t=$dest${f#./}
					case $f in
						./etc/uci-defaults/*) ;;
						./etc/config/*) [ -f "$t" ] || cp "$p/$d/$f" "$t" ;;
						*) mkdir -p "${t%/*}"; ln -sfn "$p/$d/${f#./}" "$t" ;;
					esac
				done
			done
		done

		# the themes index, as the sewr-theme-* install scripts make it
		# (sewr.mk: Sewr/themes-index)
		f=/opt/pkg/sewr-web/files/themes-index
		[ -f $f ] && sh $f ""

		/etc/init.d/rpcd reload' >/dev/null || die "reload failed (see above)"
}

# snapshot DIR...: a checksum of every file's path, time and size, which
# any edit, new file or removal changes
snapshot() {
	find "$@" -printf '%p %T@ %s\n' 2>/dev/null | cksum
}

watch() {
	webwatch=
	case ${1:-} in
		--web) webwatch=1 ;;
		'') ;;
		*) usage ;;
	esac
	# the mounted package directories (so a --pkg DIR too): their files
	dirs=
	for d in $($ENGINE container inspect -f '{{range .Mounts}}{{.Source}} {{end}}' "$NAME"); do
		for s in root htdocs files; do
			[ -d "$d/$s" ] && dirs="$dirs $d/$s"
		done
	done
	[ -n "$dirs" ] || die "watch: $NAME has no package directories mounted"

	if [ -n "$webwatch" ]; then
		command -v pnpm >/dev/null || die "watch --web: needs pnpm"
		pnpm -C "$ROOT/ui/web" exec vite build --watch --logLevel warn &
		vite=$!
		trap 'kill $vite 2>/dev/null; exit 0' INT TERM
		trap 'kill $vite 2>/dev/null' EXIT
	fi

	echo "watching the packages' files (ctrl-c stops)"
	# shellcheck disable=SC2086 # $dirs: mount sources, checked by up
	if command -v inotifywait >/dev/null; then
		ev='-r -q -e close_write,create,delete,move'
		# a change, then reload once nothing has changed for a second
		while inotifywait $ev $dirs >/dev/null; do
			while inotifywait -t 1 $ev $dirs >/dev/null; do :; done
			( reload ) && echo "reloaded $(date +%T)"
		done
	else
		last=$(snapshot $dirs)
		while sleep 1; do
			now=$(snapshot $dirs)
			[ "$now" != "$last" ] || continue
			# until it's quiet for a second (a web build writes for a while)
			while sleep 1; do
				last=$now
				now=$(snapshot $dirs)
				[ "$now" != "$last" ] || break
			done
			( reload ) && echo "reloaded $(date +%T)"
		done
	fi
}

pkg() {
	[ $# -gt 0 ] || usage
	for f; do
		case $f in *.apk) ;; *) echo "pkg: not an .apk: $f" >&2; exit 1 ;; esac
		[ -f "$f" ] || { echo "pkg: no file $f" >&2; exit 1; }
	done
	start
	$ENGINE exec "$NAME" mkdir -p /tmp/sewr-pkg
	for f; do
		$ENGINE cp "$f" "$NAME:/tmp/sewr-pkg/"
	done
	$ENGINE exec "$NAME" sh -c 'apk add --allow-untrusted /tmp/sewr-pkg/*.apk'
	echo "sewr: http://127.0.0.1:$PORT/ui/  (user root, empty password)"
}

cmd=${1:-up}
[ $# -eq 0 ] || shift
case $cmd in
	up)      up "$@" ;;
	reload)  need; reload ;;
	watch)   need; watch "$@" ;;
	shell)   need; $ENGINE exec -it "$NAME" /bin/ash ;;
	logs)    need; $ENGINE exec -it "$NAME" logread -f ;;
	down)    if mine; then $ENGINE rm -f "$NAME" >/dev/null; else echo "no container $NAME"; fi ;;
	rebuild) build ;;
	pkg)     pkg "$@" ;;
	*)       usage ;;
esac
