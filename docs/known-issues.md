# Known issues (beta)

sewr is a beta. Most of it was tested in a dev container and against
recorded replies, some on a real router. Keep LuCI or SSH at hand, and a
backup made outside sewr.

## Untested on real hardware

Built, but not yet run on a real router or with the real daemon:

- **Firmware upgrade.** One real flash, from the web UI on an ath79
  router (keeping settings): the router came back with its settings. Not
  yet tried: without settings, forced, and the page's wait and reconnect
  through it (the page was left during that flash). Upload speed on a real router is unknown. A flash with the packages'
  list (-k), without unchanged files (-u), with another router's settings
  backup (-f) and owut's options (packages added or removed, a root size)
  ran with stand-ins only (Backup and firmware, below).
- **Backup restore and factory reset.** Download and upload checks are
  built. One real backup and restore, from the web UI on the same ath79
  router: the configs came back unchanged. Factory reset hasn't run on a
  real router, nor have a backup with the installed packages' list,
  restoring files outside /etc that nothing on the router covers, or a raw
  flash (mtdblock) download (Backup and firmware, below).
- **Firewall options fw4 renders.** Every option the page writes was
  rendered by the dev container's fw4 (25.12.5) and the ruleset checked
  by `nft -c` in a throwaway container with network admin rights; none
  was loaded on a router. Setting a DSCP class (the DSCP action) can't
  be checked so (nft refuses payload changes in a user namespace): it's
  as fw4 renders it, unverified. Flow offloading needs the kernel's
  module (kmod-nft-offload), which only nft's check on the router finds.
- **fw4's check before applying (`sewr-firewall check`).** The dev
  container's nft has no netlink access, so the check answers
  `unavailable` there; its nft path was tried with a stand-in nft, not a
  real one. It checks the session's staged firewall config, with the uci
  command line's uncommitted changes (`/tmp/.uci`) if any. Its answer
  when fw4's child fails without an error of its own (`UNKNOWN_ERROR`)
  wasn't provoked on the router, only read in the code. fw4's warnings
  said before applying are those of the staged config, so one the
  committed config has already is said too. The page's editor checks an
  include's file the same way (`check_include`, write logins only: nft
  follows an `include` in the text as root and quotes what it reads, so
  it is as much root as staging includes is), with that include as edited standing in
  (its text in a file of the check's own, its section's options, or a new
  include after the others) and whether fw4 kept it; nft's errors are
  shown by the file's line where nft names it, a format read from nft's
  source, not seen from a real nft here.
- **A custom rule's file staged but not saved.** Staging writes the text
  to a new file in /etc/sewr/nftables and sets the include's path in the
  page's form only; the router's clean-up of that directory doesn't know
  the form, so until the page is saved the file is kept only while it is
  among the newest 16 unused files and under a day old. Staging other
  files many times (16 or more) before saving, or leaving it unsaved for a
  day, can remove it: the include then names a file that isn't there
  (fw4 skips it, and the check before applying says so).
- **A custom rule's file through apply and rollback.** The new file and
  the include's path are staged and applied as any edit; a rollback
  names the old file again. Not run end to end: the container has no
  firewall to reload.
- **Firewall zone rename.** Follows LuCI's rename, plus NAT rules,
  reflection zones and SNAT redirects. An interface's own `zone` option
  (tunnel protocols) isn't changed. fw4 rendered the new options on a copy
  of the config; nothing was applied.
- **Bridge VLANs and IP rules applied by netifd.** What's blocked or warned
  about follows LuCI and the kernel's rules, not netifd's answers.
- **Network options netifd applies.** An interface's routing tables
  (`ip4table`, `ip6table`), `sourcefilter`, `dns_metric`, `dns_search`,
  `ip6weight` and `force_link`; a route's `proto`; a bridge's spanning
  tree and IGMP snooping settings; port settings (link speed, duplex,
  pause, EEE, a bridge port's learning, flooding, isolation and
  multicast); every device's IPv6, ARP and neighbour settings; a VLAN's
  priority maps; a bond's rarer options. Each is staged as netifd 25.12's
  sources and LuCI 25.12 read them, but the dev container runs no
  netifd: none was seen applied, and what a NIC's driver refuses (a
  speed, EEE) is unknown. The checks before applying for routes and
  rules (a missing interface, a table nothing fills) were run on recorded
  configs only.
- **uhttpd certificates, made or uploaded.** No uhttpd restart with one.
- **uhttpd's other settings and HTTP authentication.** The fields are
  checked as uhttpd 2026.06.16 (7b1bec45) and its 25.12 init script
  read them, and the authentication file as its `uh_config_parse` and
  `uh_auth_add` do; no uhttpd restarted with any of them (the dev
  container's uhttpd serves sewr itself). That uhttpd never asks for
  basic authentication on `/ubus` or a Lua or ucode handler's prefix is
  read in its source (it dispatches those before its check), not seen.
  The rollback covers a change that cuts `/ubus` off (its prefix, socket,
  `max_requests`); one that leaves `/ubus` working but not the pages (the
  document root, an index page, basic authentication on `/ui`) is only
  said before saving.
- **Other users' passwords.** busybox passwd for a user other than root
  was run on the dev container with a throwaway user (set, set after a
  lock, a mismatch, a second lock refused); the plugin's calls were run
  with a stand-in passwd (packages/sewr/tests/admin.sh). The users list
  of the dev container has no normal user, so no page set one there.
- **OpenSSH's keys.** sewr writes root's `/root/.ssh/authorized_keys`
  with the options OpenSSH 10.2's `sshauthopt_parse` takes, checked as it
  checks them; openssh-server wasn't installed anywhere, so sshd never
  read one. `sshd_config` is read before its first Match block, without
  following Include lines.
  An uploaded key isn't checked against its certificate: a mismatch stops
  uhttpd, and it comes back only through the apply's rollback timeout.
- **Installing an uploaded .apk.** Only simulated in the dev container. A
  trusted upload's path and removing the upload afterwards are untested.
- **Installing from a URL.** Downloads ran in the dev container only
  (x86_64, OpenWrt 25.12.5, uclient-fetch with libustream-ssl and
  ca-bundle; packages/sewr/tests/packages.sh): over http from its own
  uhttpd, a 404, https to a self-signed certificate (refused), a file
  past 32 MiB (cut, nothing kept), and luci-i18n-firewall-de from
  downloads.openwrt.org (untrusted, see below; installed only simulated).
  Untested: a router short of RAM, a slow or stalled server
  (uclient-fetch's `-T 30`), a redirect, a router without ca-bundle or
  libustream, a real install of a downloaded package.
- **LuCI's translations with an install.** LuCI isn't installed in the
  dev container: the candidates came from its package lists, the
  installed side and `luci.main.lang` from a config of the test's own;
  installing a package with its translations was only simulated.
- **The app packages' plugins** (`sewr-app-ddns`, `-vnstat2`, `-nlbwmon`,
  `-pbr`). Tested only with stand-ins for ddns-scripts, vnstat, nlbwmon
  and pbr, not through rpcd or uhttpd.
- **WireGuard with a real tunnel.** Tested with a stand-in `wg` only. An
  exported config hasn't been scanned or imported by a real WireGuard app.
- **Logins.** No rpcd sign-in yet with a login sewr made.
- **LEDs.** None was set up; trigger options are as read from
  `/etc/init.d/led`.
- **Signal per client** was tested against recorded reply shapes only.
- **A script's start order.** Changed on scripts of the tests' own in the
  dev container, which never boots through /etc/rc.d: what the new order
  does at a real boot and shutdown is procd's (it runs the links in name
  order) and not seen. What apk 3.0.5 does with an edited script was tried
  there with a test package (upgrade, removal, install again); `apk fix
  --reinstall`, a sysupgrade and a reset are read from apk's and
  base-files 25.12's sources, not tried.
- **A runtime overlay** (`/var/run/uci/NAME`, which libuci reads instead
  of `/etc/config/NAME`): `sewr committed` reads it as `uci get` does, but
  with one for `system` in the dev container, plugin.sh's rollback checks
  found the old host name not back. Not looked into further.
- **The checks before applying** (`sewr committed`) ran in the dev
  container only: not on a router with LuCI or other sessions staging at
  the same time, nor with Wi-Fi configs (the container has no radios: the
  lost-password check is tested with fixtures only).
- **The health checks after applying** ran in the dev container only:
  services stopped, dnsmasq restarted, the resolver broken and NTP turned
  off by hand, with netifd running there but no real uplink (sysntpd
  can't run in a container). A PPPoE or Wi-Fi uplink coming back, a
  WireGuard tunnel and a Wi-Fi radio switched off weren't tried; the
  off-switch table is tested with fixtures.
- **The history of applies and its undo** ran in the dev container only
  (overlayfs, not a router's flash): a record of a host name change takes
  about 400 bytes, 20 of them about 8 KiB in their files (more in whole
  blocks on disk). A full or read-only flash was tried only as a history
  directory it refuses; LuCI's own confirm only as a plain `uci confirm`.
- **The watch on the configs (the Overview's "Changed outside sewr's
  apply")** ran in the dev container only, which has no radios and no
  LuCI: services restarted and reloaded, `wifi`, `reload_config`, `uci
  commit`, an rpcd reload, a container restart and installing and
  removing a small package changed nothing but that package's own config
  (shown once as new, then as removed). A real boot (`wifi config` adding
  a radio's sections), a sysupgrade and LuCI's own writes weren't tried.
  It keeps each config's size and SHA-256 on flash, never its text.

- **The Health page** ran in the dev container only, which has no
  radios, no WAN, no conntrack and runs neither dnsmasq, odhcpd nor
  sysntpd: SSH's fix was offered, staged, applied and kept there (after
  a sign-in with the key), from both clients, and withheld while a
  session its server left behind (dropbear restarted) was open. Low flash
  space was tested with fixtures only. The firewall claims are checked
  against fw4's parse in the container, not against packets.

## Security

- **Write access to `sewr*` is root-equivalent.** It can set root's
  password, add SSH keys, restore backups, flash firmware, run commands
  and install packages. A login with `write 'sewr*'` also gains every new
  write group in later versions. Grant it only to logins that may be root.
- **These groups are each root-equivalent on their own:**
  - `sewr-logins`: makes logins with any groups, `*` included.
  - `private-sewr-secret-cron` (write): runs commands as root or any user.
  - `private-sewr-secret-rclocal` (write): runs commands as root at every boot.
  - `sewr-packages-untrusted`: installs an uploaded package whose
    signature isn't trusted.
- **Read-only `sewr*` still reads secrets.** It reads every config the
  settings pages show, Wi-Fi keys included, and the authorized SSH keys
  with their options, unmasked: a `command="…"` option may hold a secret.
- **Own-password logins are MD5-crypt** (`$1$`, what `uhttpd -m` makes).
  That's weaker than shadow's SHA-512. A system user's password
  (`$p$root`) is offered first. Hashing takes about 175 ms on a fast x86
  and far longer on a small MIPS router, and rpcd answers nothing else
  meanwhile (see Administration).
- **The page can't tell which login you're signed in with.** Removing or
  demoting your own login is asked like any other. The router refuses only
  to remove or demote the last administrator, unless forced.
- **Without a trusted certificate** (a router's self-signed one) there's
  no service worker, no offline shell, and the app can't be installed. The
  page works as before.

## rpcd leaks file descriptors on reload

rpcd-mod-ucode keeps each plugin file and each module it imports open,
without close-on-exec. Every rpcd reload (SIGHUP) leaks them. Every LuCI
package install or upgrade reloads rpcd, and so does installing or
removing a sewr package.

Once rpcd reaches 1024 open files, plugins stop loading. Their ubus
objects disappear: pages fail with "Object not found", and nothing
reaches the system log.

Workaround: restart rpcd.

```sh
/etc/init.d/rpcd restart
```

To see how close you are:

```sh
ls /proc/$(pidof rpcd)/fd | wc -l
```

ucode fixed this on 2026-10-16; snapshots have it, no OpenWrt release
does yet. Details and a reproduction: [rpcd-fd-leak.md](rpcd-fd-leak.md). sewr's
Startup page asks strongly before reloading rpcd for the same reason.

## uhttpd answers late on a reused connection

uhttpd leaves Nagle's algorithm on. It writes a reply's headers at once
and its body when rpcd answers, so on a connection the browser (or the
terminal) has used before, the end of every reply waits for the client's
delayed ACK: about 40 ms on Linux, and often longer on Windows and
macOS. A browser opens at most six connections to the router, so a page
that sends many requests at once waits through several of these.

sewr sends the calls a page makes in the same moment as one request, so
a page opening usually waits for one such delay, not several. Each poll
still pays one.

uhttpd fixed this on 2026-08-05 (it sets `TCP_NODELAY` on each
connection). OpenWrt 25.12 and older ship a uhttpd from before that. To
check yours, time two requests on one connection: the second takes
about 40 ms where the fix is missing, under a millisecond where it is
(where http is sent on to https, use `-k https://…` in both).

```sh
curl -s -o /dev/null -w '%{time_total}\n' http://192.168.1.1/ubus -d '[]' \
  --next -s -o /dev/null -w '%{time_total}\n' http://192.168.1.1/ubus -d '[]'
```

## Still only in LuCI

- **Interfaces:** VRF devices (`type vrf`, a package's kmod).
- **Firewall:** renaming an IP set.
- **DHCP and DNS:** the DNS settings of dnsmasq instances after the
  first (the DNS page sets the first one's).
- **Speed test:** the CPU-limited and failed-run marks on the charts, and
  the "everything kept" range.
- **nlbwmon:** host names, its protocol file and backup.
- **Available upgrades:** no scheduled check (luci-app-apk-upgradable
  does one).

## In neither sewr nor LuCI

- **Administration:** adding or removing system users, other users' SSH
  keys, a password for a system account (uid under 1000 or 32768 and up, nobody's
  65534) or another name for uid 0 (sewr refuses those). uhttpd sections
  other than `main` (a second web server), its `json_script` handlers
  and `httpauth` sections (UCI: they apply only while no authentication
  file is set, said where there are some); OpenSSH's `principals=`,
  `cert-authority` and `tunnel=` (kept as written, not edited);
  sshd_config itself.

- **Interfaces:** a bridge VLAN's `alias`, a bridge's `stp_kernel` and
  `stp_proto`, a device's `enabled`, 802.1X (`auth`, `auth_vlan`), a
  wireless device's extra `vlan`s, a DSA `conduit` and `tags`. Of routes,
  `valid` (kept, the route read-only but for on/off). None of these is
  something either offers; they are written by hand in `/etc/config/network`.
- **PoE:** LuCI 25.12's device dialog has PoE options (`pse`, `pse_podl`,
  `pse_power_limit`, `pse_priority`, `network.js`), shown when netifd's
  device status has a `pse` entry. netifd 25.12 doesn't read them (no
  `pse` in its source), so sewr offers none; which package applies them
  isn't verified here.

## Known, low

Small issues, grouped by page.

### Configs changed outside sewr (the Overview)

- "Outside sewr's Apply" means other than by an apply through sewr: a
  package installed or a backup restored through sewr's own pages counts
  as outside too, and so does a package that rewrites its config while it
  runs. `rpcd` (logins, which sewr's Logins page writes at once), `luci`
  and `ucitrack` aren't watched.
- A config an apply through sewr touched stays marked until Seen, even
  when that apply was rolled back or rpcd refused it: a later change to
  it outside sewr is only said to have changed, maybe by sewr's Apply.
  So is a config changed outside sewr and then by an apply through sewr
  before anyone saw it.
- Seen takes only what was shown: the router keeps what its last four
  readings showed, in RAM. After four newer readings (other clients'
  too) or a reboot, Seen answers that it changed since, and the page
  shows it again, read anew.
- The marks and the digests are written without an fsync (ucode has
  none), as the history is: on UBIFS, a power cut right after an apply
  may lose its mark, and the apply, if it stays, then shows as changed
  outside sewr's Apply.
- A config staged in the same session while an apply through sewr is
  being sent is marked when rpcd answers; a reboot right then, or a lost
  reply before rpcd carried the apply out, can leave it to show as
  changed outside sewr's Apply until a confirm through sewr marks it.
- A runtime overlay (`/var/run/uci/NAME`) is compared as rpcd shows it;
  gone after a reboot, the config shows as changed.
- In the terminal, the lines take only rows the leases can spare. With
  none to spare (60x24, 50x20, or 80x24 on a router with several
  interfaces, Wi-Fi networks and leases) they're one fact among the
  System facts instead ("Configs changed 2 outside sewr's Apply, 1 maybe
  by it (s)"), cut short to keep its key, which may add a row to a page
  that was already taller than the terminal.

### Health

- It looks at settings in the forms sewr's pages write (and OpenWrt's
  default configs have): a section edited elsewhere in other forms isn't
  judged, nor what depends on it, so it misses some problems rather than
  say one there isn't. A zone faces the internet only if it masquerades;
  one that doesn't (an IPv6-only or routed uplink) isn't checked for open
  ports. A port forward to the router's own address isn't checked, nor
  is a zone's forward policy (fw4 applies it only to traffic leaving
  through the same zone). Duplicate list entries aren't said: most
  daemons take them as one.
- An open port is said of a rule that opens it in the firewall config,
  not of what else may change that: rules a package adds through procd
  or a file in `/usr/share/nftables.d`, its own nftables table, or the
  firewall service stopped or disabled. A zone naming a network that
  isn't there isn't said (a factory config's wan6 on a router with one
  port).
- A service is said not to run from two reads 5 s apart, with no apply
  waiting (anyone's) and the router up 2 minutes: one something else
  restarts (a hotplug script, a package's) slower than that may be said
  too; one crash-looping may be missed. Only dnsmasq, odhcpd, dropbear,
  uhttpd, sysntpd and log are looked at.
- The firewall's findings need every zone in a form sewr's pages write,
  the zone's networks in no other zone, each with a device, and no zone
  before it on one of those devices (or on a network whose device can't
  be told, a Wi-Fi-only one); a
  radio's missing country isn't said while any radio has one (the
  regulatory domain is the whole router's).
- Root's SSH password sign-in is offered off only once the system log
  (RAM, cleared at boot and as it fills) shows root signing in with one
  of its keys: right after a reboot, sign in with the key once. A line a
  local program wrote with `logger` as dropbear in authpriv would count.
  It tells SSH servers from sessions by `sewr-monitor processes`' marks
  (procd's instances' main pids, which the plugin asks procd for when
  called with `services`), so it
  needs the processes tier (`private-sewr-watch-processes`), the log
  (`sewr`) and dropbear's write (`sewr-settings`); without them, or from
  a router whose processes method refuses `services` or answers no
  marks (an older sewr), or says procd couldn't be asked, it's withheld.
- A guest zone taking every connection to the router has no fix, only
  the finding: fw4 takes traffic into a zone by its devices, so clients
  of an address or subnet there that netifd doesn't show as the zone's
  (an alias, a routed subnet), and router addresses netifd doesn't
  manage (a VRRP address, one added by hand), can't be told; and a flow
  open through input REJECT outlasts it (fw4 accepts what's established
  first), so the apply would confirm through it and cut them off after.
  Set input on the Firewall page, where the apply rolls back.
- SSH sessions are told from dropbear's servers by procd's instances
  (the plugin's marks: a server procd restarted between its list and
  the plugin's read of /proc counts as a session, so the fix is withheld
  until Check again) and each process's command line; a process whose
  command line can't be read (not a kernel thread or zombie) is taken as
  a session, so the fix is withheld.
- The Overview's count leaves out the services, which only the page
  reads. In the terminal it's a System fact, which may add a row to a
  page already taller than the terminal.

### Applying changes

- A reboot while an apply waits for its confirm keeps the applied changes:
  rpcd holds the rollback's timer in memory and its copy of the old config
  files in RAM, so nothing restores them after the router restarts. An
  rpcd restart or reload then does the same. This covers a change that
  crashes the router or makes it restart, so keep another way in (SSH, a
  backup) for changes that could. sewr tells you at the next sign-in
  (an apply left unconfirmed by a restart: the router reports it in
  `sewr notices`, the web and the terminal show it as a notice), but
  doesn't undo it. That notice can be wrong after a reboot within a
  second or two of LuCI's confirm, a plain `uci confirm` or `uci
  rollback`, or rpcd's own timer rolling the apply back at its deadline
  (sewr learns of those only then: power-cycling about when the
  countdown would have run out is the likeliest), or after a power loss
  right after sewr's own confirm or rollback, before the note's removal
  reached flash (an fsync not waited for: 4 to 7 ms measured in the dev
  container, not on flash), and missing for LuCI's
  own applies, an apply whose call timed out until the next sewr call,
  or when its note couldn't be written (docs/external-tools.md, C).
- An apply the plugin reports "not taken" whose reload loses the session is
  treated as still in flight.
- The history records only applies made and confirmed through sewr's
  plugin: one LuCI confirms, or whose confirm timed out and that rpcd
  carried out later, isn't recorded, though it was kept. Nor is an apply
  to a config with a runtime overlay (`/var/run/uci/NAME`): rpcd
  snapshots `/etc/config`'s file to roll back to, so what it applied onto
  can't be compared with what was read (the log says so).
- An undo that fails part way takes back what it staged only where the
  config holds exactly its own changes; another tab's change identical to
  one of them (the same option, the same value) is taken back with it,
  which leaves the same value either way.
- The pending changes' list masks a package's secret fields once the
  extensions' list has marked them; a definition the client or the router
  refused marks none, so a value staged in its config by other means shows
  unmasked there (the History page masks every value then). Undo doesn't put
  back a section an apply removed, retyped or moved, nor an option that was
  set to an empty value: such an apply can't be undone at all (all or
  nothing). A section added before an anonymous one renames it (libuci
  names it by its place), so an apply that changed it can't be undone
  after that either.
- The web says staged changes are "gone" after a confirmed apply, or during
  one, when the session ends.
- The checks before applying say nothing with a sewr older than `sewr
  committed`, or a login not granted it; they look at the network, DHCP,
  firewall and Wi-Fi configs only, IPv4 only. A problem already committed
  isn't said again, even when the staged changes touch it. They cover
  settings in the forms sewr's own pages write (and OpenWrt's default
  configs have): a section edited elsewhere in other forms (LuCI's, a hand
  edit's) isn't checked, nor what depends on it, and some forms the pages
  write aren't read either (a ! before a port, rate limits, times, marks,
  IP sets, helpers, a DHCP start given as an address). So they miss some
  problems rather than say one there isn't;
  `packages/sewr/tests/preflight-fw4.sh` checks the firewall ones against
  fw4 itself. A route's gateway isn't checked before applying: the Routes
  page hints it per row.
- The health checks after applying sample until about 35 to 45 s after
  applying (20 s before the rollback at the latest) when something that
  worked before doesn't come back, and a check that gets no certain
  answer before then holds the web's confirm until then too, claiming
  nothing. A check stops only when it never passes and fails with a
  certain answer twice, so they miss some failures rather than claim
  one: an interface netifd brings up, or that waits for its link (a
  Wi-Fi uplink, PPPoE) or whose device isn't listed; DNS refusing,
  failing or not answering (only NXDOMAIN, with every uplink back,
  fails); a service that runs in any sample (a crash loop); and any
  service but dnsmasq, odhcpd, dropbear, uhttpd, sysntpd and log. What
  the changes switch off on purpose is left out by a fixed table
  (ui/README.md lists it): something else switched off on purpose
  (stopping a service another way) is asked about, with Keep anyway.
  Applying looks up `downloads.openwrt.org` on the router; on one that
  can't resolve public names, the check fails before and is left out.
  Another tab of the session asks instead of confirming; one without the
  browser storage the applying tab wrote (storage blocked, the page
  opened at another address) confirms as before, and a duplicated tab
  carries the applying tab's mark (it checks the apply too, and like the
  applying tab reloaded, confirms only on a sample with everything
  passing). A reload while the apply's own request is still under way
  finds neither what passed before nor the mark (they're written once
  the router has answered it), and confirms as before, without checks;
  so does any other tab of the session that picks the apply up then (on
  loading, or when the router answers again).
  WireGuard handshakes aren't checked: a restarted tunnel has none until
  traffic or a keepalive brings one.
- In the terminal, a page whose notes take every row it has (below the
  shell's eight, at 50x14 or smaller) draws no lines of its list, nor a
  row saying it's there: ↑↓ and Enter still act on its rows, unseen.
- In the terminal, the bar shows as many findings as the rows the page
  leaves allow (none on a short terminal, with what more there is cut at
  the width). Its list takes the page's rows too while it's open (the
  page hides), changes then findings, and ends with "… N more" where
  they still don't fit: it doesn't scroll.
- A finding about a device (a VLAN ID twice, a port in two bridges) is
  known by the device's name: renaming the device says it again.
- Outside tools' rollbacks (docs/external-tools.md, A): a client learns
  of one from `sewr notices` within its minute (sooner only when an apply
  is refused for it); a session without `sewr notices` asks `pending`
  only at sign-in and after such a refusal. Stale, ignored and
  unreadable entries that don't block aren't shown; overdue doesn't say
  by how much; a clock time is the client's clock plus the router's
  duration, so a client whose own clock is wrong shows a wrong time. In
  the terminal a dismissed one stays hidden for the rest of that run
  (a new run shows again), and its kind isn't among those sewr settings
  turns off.

### Interfaces

- A new interface's firewall zone is set only once it's saved ("Set zone"
  from its row). LuCI sets it on create.
- "Set zone" stages without the form's Save: an unsaved edit to the same row
  isn't part of it, and it's undone only by reverting the firewall config.
- A port taken out of a bridge stays in its VLANs' port lists (netifd skips
  it). A new VLAN's ID isn't proposed.
- Port settings are offered for the ports netifd has now; another can be
  typed (a USB adapter not plugged in). A bridge port's settings on a port
  no bridge has are only hinted at. An option set by its other spelling
  (`true`, `on`) shows as that value, not as On.
- An interface's routing table name is checked against rt_tables only
  where the session may read it (`sewr-monitor tables`); otherwise any
  name passes.
- The gateway hint looks at the interface's own subnets only, so it can
  disagree with the Routes page's: a gateway in another interface's
  subnet on the same device, or reached through a route without a
  gateway there, is hinted though the kernel takes it.

### Routes

- The status page doesn't show IPv6 rules. A rule's interfaces are logical
  names; `ip` shows devices. Rules show in file order, not by priority.
- `ipproto` suggests only tcp/udp/icmp. Sources aren't suggested from the
  router's addresses. A route's `proto` names aren't checked against
  `/etc/iproute2/rt_protos` (netifd drops a route whose name it lacks).
- Before applying, a rule that looks up a table no static route,
  interface or VRF fills is a warning; a table a package fills itself
  (its own routes) is said too. A name and a number of the same table
  aren't matched (rt_tables isn't read there), so nothing is said then.
- The gateway hint is a hint and can be wrong. It says nothing when the
  route's interface has no device option, when any interface whose
  protocol is given its device (static, DHCP, DHCPv6, none) has none (a Wi-Fi-only
  one: Wi-Fi may give two of them one netdev), when the route's device may
  be one a protocol makes (pppoe-wan, wg0), or when an interface, address,
  netmask or route on the device isn't in a form read as netifd reads it.
- It doesn't read a point-to-point peer (`ptpaddr`): a gateway that's the
  peer is hinted though the kernel reaches it.
- It doesn't read legacy `config alias` sections: a gateway in an alias's
  subnet is hinted though the kernel reaches it.

### Firewall

- An IP set's name is fixed once added.
- A rule, forward or NAT rule with a log prefix of its own (a `log`
  value other than on or off) is read-only but for its name and on/off:
  the page's logging is a switch, as LuCI's.
- A zone's `log_limit` placeholder says unlimited; a rule logging
  without a limit of its own takes its zone's (fw4's), which the field
  doesn't show.
- Custom rules: a script include's `fw4_compatible` shows on when unset,
  as fw4 takes it, but for `/etc/firewall.user`, where fw4 takes it as
  off (said at the path). A zone's NAT chains (`dstnat_*`, `srcnat_*`)
  are offered for an include whether the zone has them now or not
  (hinted).
- Removing a zone after renaming it in the same edit doesn't see what
  names it by the new name (the check reads the name as loaded).
- A custom rule's file written but not yet staged (the page's edit not
  saved) stays only while it's among the newest 16 unused there: after
  16 more writes it may be gone, and fw4's check before applying then
  warns of an unreachable path.
- Rules, forwards and NAT rules show every time, limit and match field in
  one long row. Week days are typed (Mon Tue…), not ticked.
- Days of the month show only where set (fw4 ignores them).
- A set match's direction words aren't checked against the set's fields;
  a set's `loadfile` isn't read; a helper's family isn't checked against the
  rule's.
- In the terminal, firewall tabs follow the last render on fast keys.

### DHCP and IPv6

- Prefix lifetimes take s/m/h/d, not `infinite` or weeks. DNR SvcParam
  values aren't checked. Interval and lifetime relations are hints, not
  errors.
- NTP servers aren't suggested from the system's. Hop limit and MTU
  placeholders aren't read from the interface.
- The DHCP row is long: every RA option shows in one list.
- odhcpd's DHCPv6 address options (`dhcpv6_na`, `dhcpv6_assignall`,
  `dhcpv6_hostidlength`) and RA's `ra_dns`, `ra_offlink` and
  `ra_advrouter` are written as odhcpd's config reader takes them, but no
  odhcpd ran with them: the dev container runs neither netifd nor
  odhcpd, and no device's addresses or RAs were looked at.
- A lease's time left (dnsmasq's leases file) is counted from the
  client's clock, not the router's: a clock that's off shows it off by as
  much (the router's time would take another request).
- DHCPv6 leases are read from odhcpd's `dhcp ipv6leases` as its source
  answers and from dnsmasq's lease file as dnsmasq writes it, but neither
  ran with a DHCPv6 client: the dev container runs no odhcpd, and its
  recording has a made-up dnsmasq DHCPv6 line. A DHCPv6 lease made static
  keeps its DUID (no IAID) and its address's end as the IPv6 token; that
  this gets the same address back from odhcpd or dnsmasq is untested.
- A static lease's DUIDs and IPv6 token, and a server's `dynamicdhcp`,
  `force`, `netmask` and DHCP options, are written as dnsmasq's init
  script and odhcpd's config reader take them; no daemon ran with them.
  dnsmasq takes only a static lease's first DUID and no `%IAID`; its
  token is 32 bits (odhcpd's 64), and tokens from 8000000000000000 up are
  refused (the init script's shell arithmetic is signed). DUID static
  leases work with odhcpd (OpenWrt's DHCPv6 server) only: the init script
  writes `dhcp-host=id:<hex>` without colons, and dnsmasq 2.93 reads a
  colon-less `id:` as a literal string (option.c), so with dnsmasq-full
  serving DHCPv6 (odhcpd off) they never match; colons would break
  odhcpd's reader. LuCI writes them the same way.
- DHCP options are checked as dnsmasq 2.93's parse_dhcp_opt reads them
  (tags, the option by number or by a name from its table, IPv4
  addresses for the options that take them, at most 255 bytes); other
  values are taken as dnsmasq takes them, as text. `option6:` is refused:
  OpenWrt's default dnsmasq has no DHCPv6 and doesn't start with it, and
  the page can't tell dnsmasq-full apart. Numbers outside 1 to 254 are
  refused, though dnsmasq takes them.
- A DHCPv6 lease static by the MAC address in its DUID (odhcpd matches
  DUID-LL and DUID-LLT so) is found by that MAC; "Edit static lease"
  adds the DUID to it as an unsaved edit. One odhcpd says is static
  (its `static` flag) but the page can't find shows "static" and no
  button.
- A server with a netmask of its own isn't checked: its range and the
  static leases' subnets are worked out from the interface's subnet,
  which dnsmasq doesn't use then (nor are they on Apply's checks).
- Setting up a server sets what LuCI 25.12 sets (the interface, and
  `dhcpv4`, start 100, limit 150 and lease time 12h on a static one,
  `ignore` on any other): unset, dnsmasq's init script takes the same
  defaults, but odhcpd's DHCPv4 sizes its pool by the prefix. RA and
  DHCPv6 stay off, as LuCI leaves them. Untested with a running dnsmasq
  or odhcpd.
- Removing the DHCP server of the interface the client reaches the
  router through (or `lan`, when that can't be told) is warned of before
  applying, not refused: devices there lose IPv4 as their leases run out
  and IPv6 at once, whichever the server served (`ignore` is dnsmasq's
  and stops IPv4 only; odhcpd serves IPv6 from `ra` and `dhcpv6`), after
  the apply is kept.
- The second stage (static leases' tags, match tags, instance and
  broadcast; a server's instance, DHCPv4 service and IPv6-only
  preferred; dnsmasq's instances and their options, relays, tags,
  matches, classes and boot entries; odhcpd's settings and `boot6`) is
  written as dnsmasq's start script and odhcpd's config reader take it,
  and dnsmasq 2.93's parser took each form the checks let through
  (`dnsmasq --test`); no dnsmasq or odhcpd ran with them (the dev
  container runs neither), so no relay, tag, match, class, boot entry,
  TFTP root or second instance served a device, and odhcpd as the main
  DHCPv4 server is untested.
- Which instance listens where is worked out from its interface lists
  by network name (a device name in them is compared as written); one
  listening by address only is taken as perhaps serving any interface,
  and two by address clash only on the same address. dnsmasq adds the
  loopback to an instance with interfaces unless `loopback` (or `lo`) is
  excluded: the checks take that, so two instances need one of them to
  exclude it. An instance switched off (`disabled`, LuCI's alone) is
  left out of the page's checks and makes preflight skip the instance
  checks.
- Whether odhcpd has DHCPv4 is asked of a running odhcpd (`dhcp
  ipv4leases`: odhcpd-ipv6only has no such method); with odhcpd not
  running, making it the main DHCPv4 server is only hinted at, not
  refused. The interfaces' DHCPv4 service and IPv6-only preferred show
  once odhcpd's main switch is saved (staged), not while it's only
  edited.
- An entry's `instance` names a dnsmasq section, an unnamed one by
  UCI's name (`cfg01411c`), as LuCI does; that name changes if sections
  before it are added or removed, and the entry then applies to none
  (preflight says so).
- sewr's list of active DHCPv4 leases reads `/tmp/dhcp.leases` only: an
  instance with another lease file isn't listed (said at the field).

### Administration

- The served-address hint misses port-forwarded or NATed addresses.
- Files in `/etc/uhttpd-sewr` (certificates, authentication files)
  nothing names any more are removed after a day; one a session stages,
  an apply waiting for its confirm rolls back to, or a History record
  names is kept.
- HTTP authentication passwords sewr makes are MD5-crypt (`$1$`), as
  rpcd's logins and `uhttpd -m`: the router has nothing that makes a
  stronger hash from a password on its standard input. `$p$USER` uses
  that user's own hash (busybox passwd's default, SHA-256-crypt).
- MD5-crypt runs inside rpcd, which answers nothing else meanwhile: about
  175 ms per hash on a fast x86, several times that on a MIPS router (an
  apply's confirm call can wait behind it). `write_web_auth` therefore
  takes at most 4 new passwords per call (`too_many_passwords`); more
  entries than that are written over several saves.
- uhttpd looks `$p$USER` up in /etc/shadow only when it starts. Locking
  a user or changing a password changes HTTP authentication when the web
  server next restarts, not at once; the page shows /etc/shadow's state.
  That a missing or locked user lets nobody in holds for uhttpd 1b624f8
  (2026-05-18) and later: earlier builds left the path open for a missing
  user and accepted `*` as the password of a `*` shadow entry.
- Uids 32768 and up are taken as system accounts (OpenWrt's `user_add`
  gives daemons those); only 1000-32767 are normal users here.
- OpenSSH's `environment=` works only where sshd_config sets
  `PermitUserEnvironment` (said at the field).
- An uploaded PEM is at most 48 KiB each.
- In the terminal, a login's groups and the groups' descriptions are one
  truncated line each.

### System, Startup, Scheduled tasks

- "Every LED off" sets the first system section; the init script reads the
  last (the same section unless there are two). Turned on again, LEDs
  without an entry stay off until a reboot.
- The console's kernel level, set back to "As the kernel starts", stays
  as it was until the router restarts (the init script only sets one).
  Remote logging was not tried against a real syslog server.
- Netdev's interval is offered for netdev only. usbport's ports are typed,
  not ticked.
- Reload is offered for running procd services only.
- In the terminal, sysupgrade.conf and the feeds' files lose blank lines
  once edited; the web keeps them (rc.local and a custom rule's file keep
  them in both).
- Other users' crontabs run through /bin/sh whatever the user's shell. A
  user's crontab, once made, is emptied, not removed.
- The Startup page's sort isn't kept between visits.
- `write_text` (sewr's common writer: rc.local, crontabs, the start order's
  scripts and record, and every other file it writes) renames a temporary
  file over the old one without an fsync first, so a power cut right
  after a write on UBIFS or JFFS2 could leave an empty file. Untested.
- A start order changed by sewr is written into the script (its START=
  and STOP= lines), the only place OpenWrt's tools read it from: renaming
  the S## link alone would read as disabled to rpcd, LuCI and
  `/etc/init.d/NAME enabled`, an enable would add a second link (the
  script runs twice), and the next sysupgrade or restored backup would
  disable the script (its 10_disable_services disables every script whose
  `enabled` is false). The edited script costs this: apk keeps it on the
  package's upgrade or reinstall and writes the package's new one beside
  it as NAME.apk-new, so the script isn't updated until it's put in place
  (sewr can, keeping the order or not; the clients don't offer it yet).
  The script it replaces is kept, as a 0600 copy in
  /etc/sewr/init.d-replaced/NAME (one per script, the next replaces it,
  nothing removes it): any hand edit other than the order is in that copy.
  A sysupgrade without -c and a reset bring the image's script and order
  back (whether it's enabled is kept). sysupgrade -c keeps /etc's changed
  files, so the edited scripts, any NAME.apk-new, the rc.d links and the
  record stay. Listing /etc/sewr in sysupgrade.conf carries the record
  while the scripts revert: each record entry holds an MD5 of the script as
  sewr wrote it, and one whose script no longer matches is ignored (only
  that script's entry is dropped, when set_order or use_new_script next
  changes it; other stale entries stay, ignored), which is what keeps that
  safe. rpcd lists
  NAME.apk-new as a script of its own: the list marks it and offers no
  action on it. A script over 1 MiB is listed but never read or changed
  (`too_big`). A script name starting with a digit can be ambiguous for a
  one-digit link: `S51foo` is `foo` at 51 or `1foo` at 5, and rc.common
  itself can't tell, so set_order on either may move the other's link.
- Only a script with one plain `START=NN` (`STOP=NN`) line among its first
  11 lines, where rpcd reads it, and nothing else that may set it, can be
  changed. 08 and 09 aren't taken: rpcd reads a leading 0 as octal, so
  those would list as 0 and disabled.

### Packages

- Feed lines beyond `[@tag] [v2|v3] URL [component…]` (such as `set` lines)
  are refused when new; existing ones are kept.
- An upload whose `apk adbdump` passes 256 KiB has no metadata and installs
  without a name in its title.
- Options (simulate and others) are the page's, not per action: simulate
  stays on until you turn it off.
- The terminal shows the first 40 of a package's files and the last 12
  lines of apk's output.
- OpenWrt 25.12 signs its package lists, not each package: one of its own
  .apk files, uploaded or downloaded, reads as untrusted and installs
  only with "allow untrusted". The check says when the lists have that
  package (then install it by name, which apk checks against the signed
  list). apk 3.0.5 takes no URL itself (`apk add URL` is refused as no
  world dependency, `apk verify URL` as no such file), which is why
  LuCI 25.12's install of a URL fails with apk and sewr downloads first.
- A download's URL is uclient-fetch's argument, so the router's process
  list shows it while it runs: a URL with a user name or password is
  refused, a query string isn't (the job's output and the log mask it).
  uclient-fetch follows redirects, from https to http too; the signature
  check is what still holds then.
- A download's limit is what RAM has to spare beyond 8 MiB when it
  starts (32 MiB at most), not checked again as it grows, as an upload's
  is with every chunk.
- Translations are offered for an install by name, as LuCI offers them;
  a LuCI package uploaded or downloaded gets its translations as an
  install of their names after it (core works them out from the
  package's name). LuCI also counts English, which has no translation
  packages, so sewr doesn't. LuCI 25.12 itself offers only the languages
  of installed `luci-i18n-base-*` (and English); `luci.main.lang` is
  sewr's addition, so with it set and no `luci-i18n-base-<lang>`
  installed, sewr offers that language's translations and LuCI wouldn't.

### Backup and firmware

- In the terminal, a backup saved where hard links aren't (vfat, exFAT) is
  copied in, and that copy isn't synced to disk.
- The terminal's wait through a firmware upgrade has had no live check.
- Restoring files outside /etc was checked with stand-in commands in the
  dev container only (sysupgrade -r extracting into a scratch directory):
  never through a real restore and reboot. Files Files kept lists, or that
  are an installed package's settings file, restore as before; any other
  file outside /etc is named (whether the router has it, which installed
  package's file it is) and restored only once confirmed, as sysupgrade -r
  restores it without asking. Which files Files kept covers is sewr's
  reading of sysupgrade's (a shell glob per name, a directory covering its
  subtree, nothing on the router looked up): a glob with `\` or a nested
  `[` in a class, a line sewr wouldn't write (relative, `//`, `.`, `..`, a
  glob or /proc, /sys, /dev, /tmp, /var on top), and `?` or a class against
  a byte past ASCII cover nothing, so such a file is asked about although
  it's kept. The other way, a glob in the keep list that matches nothing on
  the router still counts its matches in the archive as kept. Settings
  files are read from apk's /lib/apk/packages only (opkg's status file
  isn't read: 25.12 has apk). Refused although sysupgrade -r would write
  them: directory entries outside /etc (sysupgrade -b stores only files and
  links there), paths under /proc, /sys, /dev, /tmp and /var or that the
  router's own symlinks lead there (checked against the container's
  symlinks only), setuid files, hard links and devices; a keep file over
  16 KiB covers nothing.
- A backup with the installed packages' list (sysupgrade -k) was made in
  the dev container only, where every package reads `unknown` (no /rom,
  no overlay): `rom` and `overlay`, which say what came with the image and
  what was installed later, are sysupgrade's own reading, untested here.
  Nothing on the router reinstalls from the list (sysupgrade, owut and
  LuCI 25.12 don't either); sewr reads it back and core works out what's
  missing, but no client offers that install yet.
- Raw flash (mtdblock) downloads were tested with stand-in files for
  /proc/mtd, /dev/mtdblockN, /proc/mounts and /sys/class/ubi in the dev
  container, which has no flash: never a real block device, a NAND
  partition (a read past its error correction answers an error rather than
  a short file, as tried with a device shorter than /proc/mtd says), a UBI
  mount on a real router, or a partition over 2 GiB (offsets go through
  ucode's file seek). Each 256 KiB chunk is read while rpcd waits, which
  holds other calls for the read's time on slow NOR flash. Core's download
  keeps the whole partition in memory unless the client hands the chunks
  on as they come (a file being written); no client downloads one yet.
- A flash's -k and -u, and its settings backup (-f), ran in the dev
  container with a stand-in sysupgrade and validation only: the arguments
  sewr passes are checked, never a real flash with them. `sysupgrade -k -u
  -b` (a backup, no flash) ran for real there: the list is in it, and -u
  had nothing to leave out (the container's /rom has one file). How the new
  image's first boot takes the settings backup (preinit's `tar xzf`, then
  the passwd, group and shadow lines it lacks merged back) is read from
  base-files 25.12, not seen. The archive checks are the restore's, made
  against the running router's files, which stand in for the new image's:
  a directory or symlink the new image has and this one hasn't (or the
  other way) isn't seen, and a new image with GNU tar (the tar package)
  extracts by its own rules. What check_config says of another router
  (host name, board, MAC addresses, the ports and devices it names, switch,
  radios, LAN address) is sewr's reading of the backup's UCI files: a
  device a package or protocol makes at run time (a VPN's, a wireless
  interface) that the settings name may be said as missing, and a
  board.json is only in a backup whose keep list named it. A different
  board means different port names and switch layout; sewr says what it
  sees and the client asks, but nothing on the router adapts the
  settings.
- owut's options (-a, -r, -S) were checked with a stand-in owut that
  records its arguments: never a real build with them. Packages to add are
  checked as names only: one the sysupgrade server hasn't fails owut's
  build, said in its output. A root size is offered where owut's check says
  the image has a partition table (combined, combined-efi, sdcard), up to
  the server's limit; on x86 a size other than the disk's makes sysupgrade
  write the whole image (read in x86's platform.sh, not tried), and the
  dev container has no disk of its own to try it on.
- The reinstall of packages from other feeds after an owut upgrade
  (sewr-app-owut 0.1.7) was checked with stand-ins only: owut's
  arguments, and the first-boot script run with stand-ins for setsid,
  uclient-fetch, apk and logger. It has not been through a real build,
  flash and first boot. Until the background job has run, the router
  has none of those packages, the web UI too when sewr-web comes from
  the feed. The job doesn't recreate the feed's line or key, so both
  must survive the flash. If the feed's host only resolves through DNS
  that one of those packages serves (blocky, say), the feed never
  answers and the job gives up after an hour; `apk add` by hand then.
  The check reads the feeds' `index.json` (as owut does), so a feed
  without one keeps its packages missing.

### Graphs, scan, signal

- The terminal's Graphs and signal chart poll at its refresh interval (5 s
  by default), not the web's 3 s.
- On a short terminal Graphs pages through its charts; below about 6 rows a
  chart gets a single row.

### Plugin pages (ddns, vnstat2, nlbwmon, pbr)

- A ddns, nlbwmon or pbr plugin's command holds rpcd while it runs
  (vnstat2's run through rpcd's `file exec`, deferred, and don't).
- vnstat2's ACL group still grants `file exec` of the four `vnstat --json`
  command lines its definition ran before 0.1.7 (its plugin's
  `get_traffic` runs them now, through `file exec` with no session, which
  needs no grant), so a login with it may run them directly.
  They go at the next breaking release (0.2.0, a minor while sewr is 0.x:
  docs/versioning.md); the ACL test lists them as the one exception.
- Per-row values cover the first 32 rows only. A row's button can reload
  its row twice.
- A list's values follow saved rows, not the form's edits. ddns' Reload
  uses the applied config, not what's staged.
- A row's button in a table asks without naming the row.
- ddns' providers are only those in `/usr/share/ddns/default`.
- nlbwmon lists its current period twice.
- vnstat2's Remove history doesn't check that vnStat has the interface.
- A plugin page whose visibility flips during its first load loads twice.

### Terminal client

- A form can load twice after a router flap or re-login (harmless).
- The pending-changes bar cuts long notes at the width.
- "Overview → make static" and the Wireless page's link to clients are web
  only.
- The Overview draws some rows over others when the terminal has fewer
  rows than it wants (at 80x24 with interfaces and Wi-Fi networks, or
  60x12): its parts shrink, their text doesn't. Both modes. So does
  Routing at 80x24 with two IPv4 and two IPv6 routes (the demo's).
- The demo (`--demo`) answers only what was recorded from the dev
  container: what it has no recording of says "not in the demo" (the
  Administration page's logins, Startup's rc.local, the Packages page's
  last action, uploads, feeds and search, a backup to download, the
  speed test's settings), and the Overview's speed test card, a command
  never recorded, says the demo didn't run it. Additions whose guards the
  container couldn't answer (bonding, macvlan, veth) are left out. The graphs and
  process list stay flat (one recording each), the LAN is down and the
  Health page's services stopped, as in the container. Applies made in
  the demo aren't added to History. The header keeps the host name it
  started with, as against a router until sewr signs in again. The bar's
  notes on what applying does to the connection reckon with a client at
  the recorded LAN address, 192.168.1.1.
- ASCII mode (`--ascii`, a locale that isn't UTF-8, `TERM=linux` or
  `dumb`) keeps every character's columns, so each stand-in is one
  character: `…` is `~` (`revert~`), `→` is `>`. A character the table
  hasn't, and that isn't a Latin letter with accents, is a `?` a column
  (a name in another script, an emoji): where the terminal can show them,
  set `LANG=C.UTF-8` or pass `--unicode`. The typed name that confirms a
  restore, reset or upgrade says so when the router's has such characters. Its QR code needs twice the
  columns and rows of the half blocks, and inverse video: where Ink draws
  no styles (`TERM=dumb`, `FORCE_COLOR=0`) it says so instead. Checked
  with zbar from the test terminal's output, not yet with a phone off a
  real console.
