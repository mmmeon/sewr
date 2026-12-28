# Changelog

Each package is versioned on its own, by [docs/versioning.md](docs/versioning.md).
What's done and what's left is in [ui/ROADMAP.md](ui/ROADMAP.md); what's
untested is in [docs/known-issues.md](docs/known-issues.md).

## sewr-app-owut 0.1.7, sewr 0.1.9, sewr-web 0.3.3 (beta)

Released together, all patches while they are 0.x: sewr-app-owut 0.1.7;
sewr 0.1.9, whose `sewr notices` passes the check's new field on;
sewr-web 0.3.3, which says it and needs sewr 0.1.9. sewr-theme-astryx
0.1.0-r2 changes only what it needs. Not changed: the other packages.

### sewr-app-owut

- Upgrading a router that has packages from a custom feed works.
  OpenWrt's sysupgrade server refuses any other feed ("Repository not
  allowed"), so the image is built without them and a first-boot script
  reinstalls them by name from their feed once it answers (setsid, every
  30 s for about an hour, logged as `sewr-owut-reinstall`). owut runs
  with `--repositories-mode disable` where it has it, those packages in
  its `-r`, the script as `-I`.
- The check sorts the packages with no OpenWrt build: those a feed of
  the router's own has (its `index.json`) go into `reinstall` and no
  longer block; the rest stay `missing`. `owut-sewr status` has
  `reinstall` and `reinstall_feeds`, and the Overview's card a row for
  them. An upgrade is refused (`configured`) when the owut section sets
  `remove` and there are packages to reinstall.

### sewr

- `sewr notices`' firmware part has the check's `reinstall` (names and
  plain feed URLs only), and reads a check file of up to 64 KB.

### sewr-web and the terminal client

- The new firmware notice, the Firmware page's verdict and its question
  say which packages are left out of the image and reinstalled from
  their feed after the restart. The question no longer says sewr is in
  the image then. The terminal client's change ships with its next
  release.

### sewr-theme-astryx

- Needs sewr-web 0.3.3: another feed had a 0.3.2 built before the
  reference theme became the default, where installing Astryx would
  switch everyone without a choice to it.

## sewr-web 0.3.2, sewr-theme-astryx 0.1.0 (beta)

Released together: sewr-web 0.3.2 (a patch while it's 0.x: nothing
removed), the new theme sewr-theme-astryx 0.1.0, which needs it, and the
terminal client 0.1.3. No other package changed.

### sewr-theme-astryx (new, 0.1.0)

- The look of Astryx (github.com/meta/astryx, MIT), Meta's design system, in
  its Neutral theme: a grey navigation beside a raised page, a near-black
  accent, round bordered cards, pale status fills, light and dark. What was
  taken and changed, with measured contrast:
  [SPEC.md](packages/sewr-theme-astryx/SPEC.md). Needs sewr-web 0.3.2:
  an older one would switch everyone without a choice to it.

### sewr-web and the terminal client

- sewr settings has a Menu tab. A narrow window's menu is one of four:
  Sections and Find at the bottom (the default from now on), Sections, Find,
  or the Menu button at the top as before. Find opens every page in a grid,
  and the phone's keyboard comes only when its search field is tapped.
- The menu's groups can be sewr's, by what the pages are about, or your own:
  named, ordered, and each page put where you want it. A package's page you
  haven't placed stays in sewr's group for it. The terminal follows the same
  groups. Both are kept with the login's preferences on the router.
- For themes: `data-bar`, `.tab-bar` and `.tab-sheet` (ui/README.md, The theme
  contract). The bar takes the theme's variables; nothing needs changing.
  A theme without a sidebar (Tacit) has them too, in a window under 53rem;
  there the Menu button choice is the theme's own menu.
- With no look chosen, the reference theme is used where it's installed, and
  only else the first by name, so installing another theme (Astryx sorts
  first) no longer changes the look.

### Terminal client (ui/tui, npm `@sewr/tui` 0.1.3)

- `--password-command CMD` signs in with the first line CMD prints (as
  `pass show router`), instead of asking. It runs once, at startup: a
  session that ends later asks for the password.
- The npm package has provenance, and the executables a build attestation
  (`gh attestation verify`).

## sewr 0.1.8, sewr-web 0.3.1 (beta)

Released together: sewr 0.1.8 and sewr-web 0.3.1 (patches while they are
0.x: nothing removed); the packages whose definitions use text kinds, which
need sewr-web 0.3.1 (`!sewr-web (<0.3.1)`): sewr-app-ddns, sewr-app-pbr,
sewr-app-wireguard 0.1.7, sewr-app-nlbwmon, sewr-app-vnstat2 and
sewr-def-speedtest-monitor 0.1.8; the themes sewr-theme-reference 0.1.7
and sewr-theme-vanilla 0.1.2. Not changed: sewr-app-owut, sewr-def-bonding,
sewr-def-macvlan, sewr-def-veth, sewr-theme-sacred and sewr-theme-tacit.

### sewr-web and the terminal client

- Faster starts and moves: the shell is painted before the script runs,
  a page's code loads when its link is hovered or focused, the calls of one
  moment go out as one request, a page opened before shows from memory
  while it loads again, the last page stays up until the next is ready,
  and Health keeps its last check for the session.
- Text kinds: a text in a definition may say what it is (`kind`: explain,
  hint, example, advice, warning, error, state, confirm, text), and the
  first four can be hidden in sewr settings. Split sentences are said as one
  message, and English the catalogue missed goes through it.
- sewr settings moved from System to Plugins, as "sewr".

### Terminal client (ui/tui, npm `@sewr/tui` 0.1.2)

- The same changes as the web UI's where they apply: the last page stays up
  until the next is ready, Health keeps its last check, a page's access
  checks come from the session's ACL, text kinds (hideable asides), sewr
  settings under Plugins. Executables for the releases page built as
  `sewr-0.1.2-*` with a `SHA256SUMS`.

### sewr

- Faster calls where pages open: one keys and one users call for
  Administration, `sewr-logins` lists in under 10 ms, and Packages asks for
  the upload's limits and the feeds with its lists.

### Themes and definitions

- sewr-theme-reference: the Search button has the menu items' width,
  alignment and padding, with a border under it; the notices and the offline
  banner pad as the page does.
- sewr-theme-vanilla: a border between the navigation and the page.
- sewr-app-nlbwmon: Downloads by host and protocol is the first card after
  the period, and Uploads by host and protocol follows it.

## sewr 0.1.7, sewr-web 0.3.0 (beta)

Released together: sewr 0.1.7 (new methods, nothing removed: a patch
while it's 0.x); sewr-web 0.3.0, which needs sewr 0.1.7 (the theme
contract lost `log`, `sev` and `data-severity`: breaking for themes, a
minor while it's 0.x); the themes sewr-theme-reference 0.1.6,
sewr-theme-tacit, sewr-theme-vanilla and sewr-theme-sacred 0.1.1, which
need sewr-web 0.3.0; sewr-def-speedtest-monitor 0.1.7, whose page needs
sewr-web 0.3.0 (`!sewr-web (<0.3.0)`); sewr-app-vnstat2 and
sewr-app-nlbwmon 0.1.7; sewr-app-wireguard, sewr-app-ddns, sewr-app-pbr,
sewr-app-owut, sewr-def-bonding, sewr-def-macvlan and sewr-def-veth
0.1.6. Every package changed in this release.

### All packages with an ACL group

- Each ACL group's description is shorter (about 5 700 characters in
  all, from about 13 500): one summary sentence of what it reads and
  what it changes, marked (read) and (write), root-equivalent where it
  is, then only what the summary doesn't say.

### All packages with a definition

- The definitions' texts (`ext.d/*.json`), choice and `map` labels
  included, have translation keys, `{ "text": …, "key": "ddns.updated"
  }`, for the translations to come: every text with a letter in it (not
  speedtest-monitor's hours, which a locale formats). What's shown is
  the same, in every client (they have all taken keys). The
  speedtest-monitor page's tabs are `?tab=speedtest-monitor.now`,
  `.history` and `.settings` in the address.
- A placeholder is an example of a value, its words in the help:
  WireGuard's listen port and firewall mark have none (empty: random,
  none), a peer's description says "Phone", a bond's monitor interval
  "0", a veth's peer MAC address none (the help says the kernel picks
  one), DDNS's device "eth0.2", nlbwmon's local networks "lan,
  192.168.1.0/24", PBR's addresses "192.168.1.10" and "example.com".

### sewr

- The sewr group also grants odhcpd's `dhcp ipv6leases`, the DHCPv6
  leases the DHCP page lists.
- `sewr-firewall` (new; sewr-settings group): `include` reads a custom
  rule's file (one sewr wrote, one in `/etc/nftables.d`, or one the
  committed firewall config's include sections name; any other path is
  refused), `write_include` writes new text to a file of its own in
  `/etc/sewr/nftables` (root's alone, kept across upgrades), never over a
  file in use, for the Firewall page to stage as the include's path and
  apply with rollback, and `check` makes fw4's ruleset from the firewall
  config as the session has it staged and checks it with `nft -c`:
  nft's errors and fw4's warnings (where nft has no netlink access, as in
  a container: `unavailable`, with fw4's warnings). fw4 or nft not run,
  timed out or killed: `UNKNOWN_ERROR`, not a failing ruleset. A first
  `write_include` makes `/etc/sewr` 0700, as history, drift and prefs
  need it. Old files there are removed only when nothing may still need
  them: not one a session stages, an apply waiting for its confirm would
  roll back to, or a History record names (its undo stages it again);
  of the rest, the newest 16 under a day old stay. `include` won't read
  a file or directory that isn't root's or that others may write, nor a
  link out of its own directory (`unreadable`), so a read-only login
  can't be led to a file only root may read.

- `sewr-system` (sewr-admin group): `users` lists the users
  /etc/passwd has, with what each password is (set, locked, none,
  empty; never a hash); `set_user_password` and `lock_user` set or lock
  a normal user's password (uid 1000-32767; root, other names for uid
  0, system accounts and a name listed twice are refused).
  `keys`, `add_key`, `remove_key` and `set_key_options` take `server:
  'openssh'` for root's `/root/.ssh/authorized_keys` where
  openssh-server is installed, with OpenSSH's options (`from=`,
  `environment=`, `expiry-time=`, `permitlisten=`, its flags), checked
  as sshd reads them; `keys` says which SSH servers are installed.
  `web_auth` lists uhttpd's HTTP authentication file (paths, users and
  what each password is, never a password or hash) and
  `write_web_auth` writes a new one to `/etc/uhttpd-sewr` (0600,
  passwords kept or hashed on the router), for the page to stage as
  uhttpd's `config` and apply with rollback. Files there are now kept
  while anything may still need them (a session's staged changes, an
  apply's rollback, History), certificates included.
- `sewr-system` (sewr-services group): `set_order` changes an init
  script's start or stop order, written into its own `START=` or
  `STOP=` line with its /etc/rc.d links moved where it's enabled (what
  rc.common, rpcd, LuCI and sysupgrade read); `startup` says which
  scripts can be changed, their numbers before the first change and
  whether apk left the package's new script beside one
  (`NAME.apk-new`, as it does for an edited script on an upgrade);
  `use_new_script` puts that in place, keeping the order or not, and
  keeps the script it replaces as a 0600 copy in
  `/etc/sewr/init.d-replaced/NAME` (its path in the reply). A sysupgrade
  without `-c` or a reset brings the package's order back; `sysupgrade
  -c` keeps /etc's changed files, edited scripts, `.apk-new`, links and the
  record included. A record entry holds an MD5 of the script as sewr
  wrote it, so one carried over (`/etc/sewr` in sysupgrade.conf) onto a
  script that has reverted or been edited is ignored. A script over
  1 MiB is listed and refused (`too_big`).

### sewr-app-vnstat2

- Nothing recorded yet (vnStat's "Database is empty.", as on a fresh
  install, where no interface is monitored) or no database yet (vnstatd
  never started) is an empty page with what to do, not four "Can't load
  this" errors: the traffic is read through the plugin's new
  `get_traffic`, which answers `{ interfaces: [] }` then (with `missing:
  "database"` for the latter). Other vnstat failures are still errors.
- Today's and this month's traffic show one space after ↓ and ↑, not two.
- vnstat runs through rpcd's `file exec` (sewr.common's exec), deferred,
  no longer in rpcd's own thread: rpcd answers every other call while
  vnstat runs. A run that takes longer than 28 s fails the call
  (NOT_FOUND; rpcd kills it at its exec timeout, 30 s; `get_interface`'s
  two runs get 14 s each, so a request takes 28 s at most), and so does one
  that says more than file exec hands back (256 KiB). `get_traffic`'s
  `count` is 1 to 50 (was 1 to 1000), so its reply fits: the definition
  asks for 48 at most.

### sewr-app-nlbwmon

- nlbwmon not running (stopped, or not started yet after installing) is
  an empty page that says to start it, not four "Can't load this: …
  not found" errors: `get_periods` and `get_period` answer no periods and
  no rows then, with `missing: "daemon"`. nlbw failing while nlbwmon
  runs is still an error.
- The packets under Download and Upload show one space after "pkts", not
  two.
- nlbwmon counts as running only while procd runs an instance of its
  service and its socket is there: a socket left behind by a crash is no
  longer taken for a running nlbwmon (four errors), but is the empty page
  that says to start it.

### sewr-app-ddns

- The page's note is two sentences ("Each service shows its registered
  address, whether it runs and its last update. Reload restarts it with
  its applied settings."); the status files' layout moved to the readme.

### sewr-app-pbr

- Resolver set support's help: "Lets policies match domain names. Only
  the options this router supports are offered. If none can be listed,
  type none, dnsmasq.nftset, dnsmasq.ipset or adguardhome.ipset.", not
  every combination.

### sewr-app-wireguard

- Each error and note of a .conf read (`parse_conf`) and a peer's .conf
  (`export_peer`) is a message with a code and its values, `{ text, key:
  "wireguard.conf.not_port", args: { line: 3, value: "0", min: 1, max:
  65535 } }`, for a
  client that words it; `text` is the English sentence as before, which
  every client shows meanwhile (older ones too).
- `status` gives a peer titled by its key (no description) its title as
  a message too, `title_message: { text: "Peer AbCdEfGh…", key:
  "wireguard.status.peer", args: { key: "AbCdEfGh" } }`; `title` is as
  before.

### sewr-def-bonding

- A bond's rarer options: aggregator selection, LACP system priority and
  MAC address, packets per port, learning interval, dynamic load
  balancing, primary reselection, failover MAC, IGMP and peer
  notifications, link state from the driver (`use_carrier`), up and down
  delay, every ARP target and ARP validation, each shown for the policy
  and link monitoring netifd writes it for, with netifd's own defaults
  (which differ from the kernel's: it turns `use_carrier` and dynamic
  load balancing off unless set).

### sewr-def-speedtest-monitor

- Its form is in the Settings tab, which a sewr-web before 0.3.0 leaves
  out: it conflicts with `!sewr-web (<0.3.0)`.

### Themes

- Need sewr-web 0.3.0 (`sewr-web (>=0.3.0)`), whose theme contract has
  no `.log`, `.sev` or `data-severity`.

### sewr-web and the terminal client

- Startup: a script's start and stop order changed in place where its
  `START=` or `STOP=` line can change (asked first, strongly, for what
  the router needs to come up), with what keeps and what loses it said;
  an order changed here offers the package's back; a script the package
  has a newer version of (`NAME.apk-new`, said as the package's new
  script) offers to put it in place, keeping the order or not (asked
  first for what the router needs), and says where the replaced copy went
  and that a running service keeps the old script until it restarts. `pnpm e2e:startup` and tui-forms'
  `startup` scenario change a test script's order and set it back.

- Administration (what the page left to LuCI): the web server's other
  settings, in two sections: what it serves (document root, index and
  error pages, CGI prefix, Lua and ucode handlers, interpreters, aliases,
  symbolic links, directory listings, the RFC 1918 filter, the realm and
  the authentication file) and its limits and API (timeouts, keep-alives,
  scripts and connections at once, the API's address, socket and CORS).
  Checked as uhttpd takes them; turning on the API without signing in is
  refused, and what would cut this page or LuCI off is said first. Other
  users' passwords, OpenSSH's keys and HTTP authentication are built in
  core and on the router; their screens come with the UI pass, and the
  page's note says so.

- Interfaces: an interface's source routing (its routes in a table of
  their own, `ip4table` and `ip6table`, rt_tables' names suggested and
  one it lacks said; `sourcefilter` on DHCPv6, PPP and mobile uplinks),
  DNS weight and search domains, IPv6 preference (`ip6weight`) and
  "Up without a link" (`force_link`, netifd's default by protocol). A
  bridge's own settings: spanning tree, MAC ageing, IGMP snooping and its
  querier, up without ports, MAC address and MTU. Port settings, a
  section of their own (LuCI's typeless `device` sections, one per port):
  the link (speed, duplex, autonegotiation, pause frames, EEE, GRO) and a
  bridge port's learning, flooding, isolation and multicast. Every
  bridge and device row: IPv6 and its MTU, queue length, reverse path
  filter, ARP and neighbour settings, IGMP and MLD versions. A VLAN
  device's priority maps. The note now leaves only VRF devices and other
  protocols (a package's). Search finds every new field.
- Routes: a route's protocol (`proto`). A routing table number is read
  as netifd reads it: `0x64` is table 100, `0100` is refused (octal to
  netifd).
- Before applying, and on the Health page: a static route on an
  interface the network settings don't have, an IP rule naming one
  (netifd leaves them out), and a rule looking up a table no route,
  interface or VRF fills (a warning).
- System: a Logging section (the log buffer size moved there from
  General): writing the log to a file too, which kernel messages the
  console shows (`conloglevel`, dmesg -n) and a remote syslog server
  (`log_ip`, its port, UDP or TCP, a null byte after each TCP message,
  the host name and a prefix sent, and sending turned off without
  forgetting the server), what `/etc/init.d/log` and `/etc/init.d/system`
  read. LuCI's `klogconloglevel` isn't offered: nothing in OpenWrt 25.12
  reads it. The page's "Left to LuCI" note is core's, so the terminal
  shows it too, and names only what's left (the description and notes,
  cron's log level, zram); its LED part was out of date (triggers with
  their own settings, colours, brightness and every LED off were built).
- Search finds System's Logging section and its fields (the log buffer
  size, the remote log server): it opened General, which shares its uci
  section. The same for any page with two sections on one uci section.
- System's log file refuses paths under `/etc`, `/rom`, `/usr`, `/lib`,
  `/bin`, `/sbin`, `/proc`, `/sys`, `/dev`, `/www`, `/boot` and
  `/overlay/upper/etc`: root's `logread` would append to or rename the
  system's own files. The remote log's host name is checked as a host
  name.
- DHCP: a server's row has more of odhcpd's IPv6 options: handing out
  DHCPv6 addresses at all (`dhcpv6_na`), one from every prefix or only
  the longest preferred (`dhcpv6_assignall`), the host ID length
  (`dhcpv6_hostidlength`, 12 to 64 bits), DNS in router advertisements
  (`ra_dns`), prefixes announced off-link (`ra_offlink`) and the router's
  address in them (`ra_advrouter`), with hints where no address or no
  DNS server would reach devices. Search finds them. The page's "Left to
  LuCI" note was out of date (RA timers, NAT64, encrypted DNS, domains,
  NTP, the PD length and NDP proxy routes and slaves were built); the
  entries below build static leases' DUIDs and IPv6 tokens and say what
  it names now.
- DHCP: the active DHCPv6 leases are listed below the DHCPv4 ones
  (odhcpd's, over the newly granted `dhcp ipv6leases`, and dnsmasq's from
  its lease file): host, addresses or delegated prefixes, DUID, IAID and
  time left. "Make static" on one adds a static lease by its DUID, with
  its address's end as the IPv6 token, or opens the one it has (by
  DUID, or by the MAC address in it, as odhcpd matches); temporary
  addresses are marked and never made static. A
  DHCPv4 lease's DUID and IAID show where the client gives them.
- DHCP: static leases have DUIDs (with an optional `%IAID`) and an IPv6
  token (`duid`, `hostid`, checked as LuCI checks them); a DUID alone is
  enough to know a host by.
- DHCP: a server's row has dynamic DHCP (`dynamicdhcp`, odhcpd's DHCPv6
  too), `force`, the netmask sent and DHCP options, sent when asked or
  always (`dhcp_option`, `dhcp_option_force`), checked as dnsmasq reads
  them (an option it can't read stops it). "Set up a DHCP server"
  adds one for an interface without one, as LuCI does (DHCP on for a
  static interface, with start 100, limit 150 and lease time 12h; off for
  any other), and a server can be removed, warned of before applying
  where it's the client's own interface;
  both are staged like any edit. The Interfaces page links to it for an
  interface without a server. The "Left to LuCI" note now names static
  leases' tags, instance and broadcast, the DHCPv4 service switch and
  IPv6-only preferred, and dnsmasq's and odhcpd's global options.
- Firewall (what the page left to LuCI): every option fw4 25.12 reads is
  on the page. Zones: devices (`tun+`, `!` for all but) and subnets,
  the address family, IPv6 masquerading, masquerading limited to source
  and destination subnets, letting invalid packets out, logging (dropped
  and rejected traffic, MSS clamping) with a rate, counters. General
  settings: the SYN-flood rate and burst, what TCP and other traffic is
  rejected with, software and hardware flow offloading (no longer
  read-only), packages' nftables rules (`auto_includes`). Rules: source
  MAC addresses (the leases' offered), a DSCP class to match, a device
  coming in or going out, logging with a rate, counters, and two more
  actions: don't track (from one zone, as fw4 needs) and set a DSCP
  class. Port forwards: source address, MACs and port, the external
  address, the loopback's source address and reflection zones, the
  family, logging. NAT rules: the source port, the device out, the
  family, logging. IP sets: a size (no fewer than their entries) and a
  timeout (hinted: a set's own entries expire too). Options fw4 reads but
  doesn't use (fw3's, `extra`, a set's counters) show only where set, to
  remove them. So no rule, forward or NAT rule is read-only for its
  options any more; one stays read-only for a log prefix of its own, a
  family or action fw4 doesn't know. A rule's name that logs is at most
  125 bytes (nft refuses a longer log prefix, and the whole ruleset with
  it). Search finds the new fields. The page's "Left to LuCI" note leaves
  only an IP set's rename, and says custom rules' files are edited on the
  router for now.
- Firewall: a Custom rules tab, fw4's include sections: an nftables
  file at a place in fw4's ruleset (before or after its table, in it
  before or after its chains, at the start or end of a chain, one fw4
  has: a zone's follows the zone's rename and keeps it from removal),
  or a script fw4 runs after it starts (said: unchecked, as root;
  `/etc/firewall.user` is fw3's iptables commands, which fw4 doesn't
  run). A file in `/etc/nftables.d` is refused (fw4 includes it anyway).
  Core reads an include's file and writes new text to a file the include
  then names, staged and applied with rollback (`sewr-firewall`); the
  clients' editor for it comes with the pass over their screens.
- Before applying firewall changes, fw4's own check of them: a ruleset
  nft refuses is said as a problem (applied, the running rules stay; at
  the next boot the router starts without a firewall), with nft's first
  error. fw4's warnings of what it leaves out or reads otherwise (a
  custom rule's file that isn't there, a section skipped for invalid
  options...) are said as warnings, and a check that didn't run because
  another was running. And custom rules fw4 leaves out (a chain its
  ruleset doesn't have) or puts in twice (a `.nft` file at the top of
  `/etc/nftables.d`, as fw4 includes them) are said.
- The checks before applying and the Health page read zones', rules'
  and port forwards' logging and counters (they change no verdict), so a
  section with them is checked as before.
- DHCP, second stage (what the page left to LuCI): static leases' tags,
  match tags, dnsmasq instance and broadcast answers; a server's dnsmasq
  instance, and its DHCPv4 service and IPv6-only preferred (RFC 8925),
  shown where odhcpd is the main DHCPv4 server; dnsmasq's instances
  (added and removed, named as LuCI names them) with authoritative,
  sequential addresses, the lease limit, the interfaces and addresses
  they listen on or not, binding, DHCP logging, the log facility,
  `/etc/ethers`, the lease file and TFTP with its root and boot file;
  relays, tags with their DHCP options, matches, vendor and user
  classes, and network boot entries; odhcpd's main DHCPv4 switch, lease
  file and trigger, host names and prefix directories and log level;
  and network boot over IPv6 (`boot6`). Each value is checked as
  dnsmasq 2.93 and its start script, or odhcpd, take it (`dnsmasq
  --test` on 25.12.5 for dnsmasq's). The page refuses two instances
  listening on one interface or address, one binding every address
  beside another (the second wouldn't start), odhcpd as the main DHCPv4
  server where it has no DHCPv4 (odhcpd-ipv6only), the last instance's
  removal and a boot entry its start script would leave out; it hints
  at an interface served by two instances or none, a lease file two
  instances write, TFTP without a root, and the interfaces odhcpd
  wouldn't serve once main. The checks before applying (and Health) say
  the same across sections: instances that can't both start, an
  interface served by two or none, an entry naming an instance there
  isn't, odhcpd main with an interface whose DHCPv4 service isn't on;
  two static leases with one MAC address or address count only when
  one instance can give both (one for no instance is every one's) and
  their match tags don't differ, and a MAC not when their addresses are
  in two different served subnets; the page refuses the same. Instances with a DNS port
  of their own, or none (0), don't clash on DNS. Search finds the new fields. Removing a
  server says what it served: IPv4, IPv6, both or nothing (it said
  both for every server). The "Left to LuCI" note names only the DNS
  settings of instances after the first.

- A catalogue for what sewr says, for the translations to come (step 10
  (e), `docs/i18n.md`): `t(id, english, params)` in core, messages in a
  subset of ICU's (placeholders, plurals, selects), `setLocale` for the
  language (English, the only one so far), numbers, dates and lists
  through `Intl` in the UI's language, the page's `lang` following it,
  the terminal's key hints as `{key} {action}`. Core's, the web's and the
  terminal's texts go through it, the first page load's too, and a
  definition's keyed texts where it's checked (checked again when the
  language changes). The web's build compiles the ids away (an English
  is looked up by itself). The first load's budget is 149,000 bytes
  (141,000 before); it's 145,752. What's shown in English is the same,
  but for these:
  - three or more subnets or protocols in a sentence are listed as “a, b
    or c” and “A, B and C” (the locale's list), not “a or b or c”;
  - a label put into a sentence (“Couldn't run Speed Test”, the
    terminal's “Close …” and key hints, “show the QR code”) has only its
    first word lower-cased, and only a plain one (LuCI, OpenWrt and
    Wi-Fi stay), its other capitals kept;
  - a renamed section in the changes' list reads `renamed to “name”`,
    not `renamed to 'name'`.
- The catalogue made ready for translators: placeholders named for what
  they hold (`{interface}`, `{count}`, `{seconds}`), not `{value}` or a
  letter; ids that say what a message is for (no `_2`, nothing from the
  plural syntax); one id for an English that means the same in several
  places (`sewr.core.common.cancel`, `sewr.core.check.not_an_object`);
  sentences that were put together in code (the firewall's and routes'
  summaries, uploads, a package's or service's action, “this page” or
  “sewr”, the bar's extra counts in the terminal) whole messages or
  selects; English that never went through the catalogue (table labels
  in the web, a service's and a neighbour's state, a zone in an
  interface's summary, the secret field's “(* to show)”, help and
  checks) through it.
- The terminal's leak test swaps every letter of the catalogue for an
  accented one, so its list of allowed lines holds only the router's
  data; a test reads the web's JSX for English written as a literal.
- The notices of outside tools' rollbacks and of an apply a restart
  left unconfirmed, and the bar's blocked Apply, go through the
  catalogue: whole messages, what's named, the time and who applied as
  selects, lists by `Intl.ListFormat`. The English is as it was. The
  terminal's leak test shows them.
- An apply refused for an outside tool's rollback is one message in the
  catalogue (`sewr.core.changes.external`), the tool named by a select,
  not the client library's sentence with the name put in as a fragment.
- The terminal's build compiles the catalogue's ids away as the web's
  does (`web/dev/i18n.ts`, shared): its bundle is about 1 690 kB (1 879
  kB before; 592 kB gzipped, 629 kB before), the same in every language.
  Another language's table of ids (`virtual:sewr-i18n-ids`) is imported
  only by `setLanguage` (`tui/src/locale.ts`), as on the web.
- The npm package starts with Node's compile cache on (the bundle's code
  kept compiled in the temp dir): about 25 ms quicker from the second
  start (about 155 ms, 180 before), a few ms slower on the first. It's
  off where the temp dir can't be written, on a Node without it, or with
  `NODE_DISABLE_COMPILE_CACHE`. `dist/sewr.mjs` turns it on and imports
  the bundle, now `dist/sewr-main.mjs`; the executables (`pnpm sea`) are
  one file as before, without it.
- The words for what the checks after applying found ("wan has no
  default route any more", "Still working since applying: …") load with
  the checks (the web's apply-notes chunk), not with the first page:
  about 800 bytes off the first load.
- What the web loads after sign-in: Packages' code loads when Packages
  (or Backup) opens, not with the session's job watch (the job's own
  code is `package-job.ts` in core); Interfaces no longer loads the
  package pages' code (about 143 kB) nor the DHCP page's (49 kB), and
  sewr settings not the Firmware, Packages and Backup pages'. The admin
  Overview's load right after sign-in is about 113 kB in 11 files (165 kB
  in 33 before), the session job and all it imports in one chunk, with a
  build-failing budget of its own (115,000 bytes); the first load is
  146,071 bytes (146,908 before). What's shown is the same.
- The web's search no longer loads every settings form when it first
  opens: it reads the built-in forms' sections, fields and help from an
  index the build makes from the forms themselves
  (`web/dev/search-index.ts`, `virtual:sewr-search-index`), worded in
  the UI's language as the forms are, and a result's page loads when
  it's chosen. Opening it from the Overview loads about 75 kB in 2 files
  (20 kB gzipped), where it loaded about 287 kB in 18 (100 kB gzipped).
  The results, their order, their words and their links are the same, a
  test holding the index to the forms in English and another language
  (`core/test/search-index.test.ts`); the terminal's search reads the
  forms as before. The first load and what loads after sign-in are
  unchanged.
- Fewer requests right after sign-in: Health's count (`sewr committed`,
  `system info`, `sewr-system keys`) and the lists' upgrades
  (`sewr-packages upgradable`) are asked once, not by both the shell's
  notices and the Overview (a load under way is shared, `shared-load.ts`;
  nothing is kept after it, so a reload or an apply asks again, and the
  notices take an Overview's upgrades loaded before their first answer);
  the session's job, the login's preferences and `sewr notices` go in one
  request, not three (`batch-soon.ts`: calls of the same tick, each
  call's failure still its own caller's). The web's admin sign-in on the
  Overview makes 10 requests where it made 14 (the upgrades are still
  asked twice when the Overview's load ends before the notices' code
  has loaded); the terminal 10 where it made 12. The first load is
  146,280 bytes.
- A keystroke in a form of many rows costs in proportion to the rows,
  not to their square: the form's changes and checks look a row up by
  its name once (not a scan of the section for each row), every row's
  check gets the same list of rows (frozen; not a copy each), and the
  static leases' checks for a MAC address, DUID, address or name another
  lease has look it up among the rows by it (`rowsBy` in `form.ts`, made
  once for all the rows checked). A field whose choices are given as
  they are is shown as one object for every row. With the DHCP page's
  static leases, on a desktop: 0.4, 1.0, 2.3 and 6.8 ms a keystroke at
  20, 100, 300 and 1 000 leases (0.6, 1.6, 4.6 and 19 before); with
  every lease edited, 2.8 ms at 300 (89 before). What the checks say,
  and in what order, is the same.
- A keystroke in a web form of many rows draws again only the rows whose
  view changed (the row typed in, and any other row whose check now says
  something else), not every row: core keeps a row's view the same
  object while what it shows is the same (`FormState`, compared as a
  whole every time, so no edit has to say which rows it touches), and a
  row is drawn again only when one of its props, the language or its view
  is another. With the DHCP page's static leases in Chromium, the
  JavaScript of a keystroke is about 3 ms at 300 leases (5.4 before) and
  9.4 ms at 1 000 (18.6 before); the browser's layout of the page (about
  2.7 and 6.5 ms) and paint are as before. The terminal's form is as it
  was: it draws only the rows on screen.
- Sign-in asks rpcd for the session's whole ACL in one call (`session
  access` without a check) and answers every page's check from it, not
  one `session access` call for each: 1 call where there were 69 at
  sign-in, and 1 where there were 70 for the dev container's
  definitions. On the dev container the sign-in's first request takes
  about 41 ms (78 before) and sends 0.2 kB (11.4 kB before); what comes
  back is the ACL, 0.4 to 4.6 kB by login (3.8 kB of answers before).
  The client matches as rpcd does (`*`, `?`), and asks rpcd check by
  check for what it can't answer the same: a pattern with `[` or a name
  outside ASCII, patterns alike up to their first wildcard (rpcd may
  list one twice, and JSON keeps the last), or every check where rpcd
  doesn't hand out the ACL. A page's own few checks are asked one by one
  as before. What's shown is the same; `pnpm e2e:acl` holds the answers
  against rpcd's for every dev login. The first load is 147,720 bytes.
- What a failed call says goes through one function in core
  (`errorText`), the place to word the client library's codes; for now
  it takes the library's default English for them, as before.
- A package page's tab in the address is its label's translation key
  (`?tab=speedtest-monitor.history`), else its place (`?tab=2`), no
  longer the label itself, which a translation would change; an address
  with an old `?tab=` opens the first tab. Search results have ids of
  their own (kind, page and place), not built from their titles.
- The built-in System log, Kernel log, Processes and Connections pages
  have a key on every text, under `sewr.` (the kill confirms' keys are
  `sewr.processes.end.confirm` … now), for the translations to come;
  nothing shown changes.
- Definition format (documented, not new): a choice's label and a
  `map`'s labels take `{ text, key }` as any label does; every client
  since 0.1.0 has taken them, so no floor is needed.
- `sewr-ext-check` warns, without failing, on each text of a definition
  without a translation key (but one without a letter: a number, a
  time, a sign) and each key that doesn't begin with the definition's
  id: a line each (`FILE: PLACE: text without a translation key
  (warning: …)`, `FILE: PLACE: key “K” doesn't begin with “ID.”
  (warning)`), counted in its last line.
- The built-in Processes and Connections pages' rows hold codes, not
  words: why a process has no kill (`self`, `init`), a connection's
  state as the kernel names it (`TIME_WAIT`, `[UNREPLIED]`) and no uplink
  for one not masqueraded. The definitions' `map` and `empty` say them
  as before ("(pid 1: not killed from here)", "time wait",
  "not translated"). SCTP's and DCCP's states are in words too ("cookie
  wait", "partopen"), and TCP's SYN_SENT2 is read; "(no reply)" is the
  State cell's second line now, not after the state, and the filter still
  finds it.
- Definition format (additive): a flow's column takes `empty`, its
  label for a row without the field (else "–"). An older client leaves
  out a page that uses it (saying a newer client may know it), so a
  package that does conflicts with `!sewr-web (<0.3.0)`.
- Definition format (additive): the form may go in a tab. An older
  client leaves out a form there, so a package that puts it in one
  conflicts with `!sewr-web (<0.3.0)`.
- One plural rule for the clients' text (`plural` in core, by
  `Intl.PluralRules`): each sentence that says a count has a form for
  one and one for more, with named placeholders, in place of the three
  helpers and the inline `=== 1` choices of a word. Two sentences read
  right for one now: "A config changed since sewr last saw it" and
  "Your unapplied change is lost: it's kept only until the router
  restarts".
- Shorter notes on the Kernel log, Processes and Connections pages
  ("Newest 64 KiB of dmesg. Times are estimated from each line's age.",
  "CPU is the share of all cores since the last poll. ...", "Bytes of
  hardware-offloaded flows aren't counted.", the flow's "Each column
  shows its top five by bytes a second, both ways. ..."), and Force
  end's and Force kill's warning in three sentences, without the list of
  what each daemon does. Processes' Listed says "first 1024" when the
  router cut the list; Connections' Listed is the number handed over,
  with "first 256 KiB" under it when the router cut the table (the limit
  the router reports: 64 KiB from sewr 0.1.4).
- The terminal's go-to list says pages left out as "Not shown (no
  access): Processes, Connections. ACL groups: private-sewr-watch-processes,
  private-sewr-watch-hosts."; a page the login can't open (by its
  address on the web, Firmware in either client) says "Not shown (no
  access). ACL group: sewr-firmware." Packages' Upgrades note is "Add-ons,
  LuCI and OpenWrt's application packages upgrade together; system
  packages one at a time. A firmware upgrade keeps the system current."
- Administration's Logins lists each ACL group by its summary, the rest
  of its description behind a disclosure: on the web inside "ACL groups
  on this router", on the terminal a row per group (it listed only the
  names) that opens to the whole description, wrapped, when there is more
  than fits.
- Theme contract (additive, a minor version of sewr-web): `ul.disclosures`,
  a list of `<details>` without bullets, an item without one lined up
  with the summaries (Logins' ACL groups). sewr-theme-tacit draws their
  summaries as lines, not marked bands.
- Theme contract (additive, a minor version of sewr-web): `data-below`
  joins the hooks, the attribute on a package table's `tr` under a row
  (that row's confirmation and what its buttons say: reasons, busy,
  result). sewr-theme-tacit and sewr-theme-sacred
  highlight the row and its confirmation together under the pointer.
- A package table's sort: rows whose numbers are shown the same (a CPU
  of 0%) keep the source's order rather than swap with every poll, unless
  a `map` gives them their words; `number` and `priority` compare in
  full, times by the second shown. The rows are sorted by value first and
  only then put back in the source's order where neighbours show the
  same, so a mapped value between two shown alike no longer makes the
  order depend on the source's. On a
  narrow page the sort select has a "Sort by" label and stays on one
  line.
- A row's button a value can't be sent to (a pid that isn't a whole
  number) says why once under the row on the web too, not only in a
  tooltip, tied to the buttons for a screen reader; the terminal says it
  once a row, not once a button. A button off for what the page lacks
  (unmet `needs`) is explained once under the table, not under each row;
  for a form's list, once under the form (it wasn't said at all).
- What a row's button said, under the table once the row has gone, is
  always the button and the row first ("End dnsmasq (1503): Already
  ended"), or the button alone when nothing names the row ("End: TERM
  sent."); the kill buttons' refusals no longer name the process
  themselves.
- base.css draws no coloured left edge on a confirmation
  (`--confirm-edge` stays, for the changes bar's and a theme's).
- Wording made consistent: the four built-in pages' filter hints and
  empty texts, units without a space (`12%`, `42s`), `r refresh` for the
  one key in the terminal, no "%CPU" note against a "CPU" column, and
  the Kill group's description of what is never or only forcibly killed.
- The System log, Kernel log and Processes are sewr's own definitions,
  drawn as a package page's table (filter, Severity, the row's state);
  breaking for themes: `.log`, `.sev` and `data-severity` (the old log
  list's) leave the contract. The terminal's `e` no longer cycles the
  severity on the log pages; a Severity field replaces it. On Processes,
  a process the router runs on has Force end and Force kill (two buttons
  per row, where End turned into Kill once TERM was sent); the terminal's
  `s` and `T` keys are gone (`S` and `D` sort, and a Kernel threads choice
  shows or hides them); `-i` polls at the larger of 5 s and `-i`; the
  requests' timing footer is gone. Themes lose nothing. What a kill came
  to ("End dnsmasq (1503): TERM sent.", or why it failed) is said under
  the list once its process has left it, until the next button, as the
  code page did (any table's row button, on a package's page too).
- Connections is sewr's own definition too: the counts as values, where
  traffic goes, Per host (a table grouped at first, which can be turned
  off) and the list each their own card. The filter is the list's alone
  and matches the protocol and the state; the Protocol and State selects
  are gone. The list shows the destination port and the port forward's
  host in columns of their own, sent and received apart, names with
  their address under them (no source port). A router without connection
  tracking says so once, muted ("Not shown: …"), and nothing else; with
  no connection the counts still show. It asks the router twice every
  20 s (the connections, then the leases' names and the interfaces in
  one request). The terminal's `H`, `F` and `v` keys are gone: the page
  shows every part, the flow with its View field. Themes lose nothing.
- A page's source that fails says so once, on the first part of the page
  that shows it, not on every part (on a package's page too); the others
  show what they had, or "Not loaded: see above.".
- The terminal: a table's row opened (its buttons under the cursor) stays
  with its row, not its place, where rows have a key of their own (their
  buttons' call, their rates), so a row that goes no longer leaves the
  next row open in its place.
- The terminal: a page taller than the rows it has is cut at the bottom;
  before, Ink shrank it and one line was drawn over the next ("IPv4es" on
  Routing). Routing gives its tables the rows it has (at least one each),
  and short of those drops the blank lines between its sections and its
  footer, so it fits 80x24.
- Extension format: a call's `types` says a param is sent as an int
  (`"types": { "pid": "int" }`, a 32-bit integer, from a row's, a
  parent's, a panel field's or an input's value); everything else is a
  string, as before. A value that isn't an int32 ("n/a", a counter past
  2^31) is never sent: the call isn't made and why is said. rpcd refuses
  a string where a plugin declares an int, and takes no 64-bit integer at
  all (docs/extensions.md, What a plugin receives, for what to declare).
  A client without `types` leaves out what uses it. The packages here
  send only strings; Processes' kill sends its pid as an int by its
  call's `types`, in place of code of its own.
- A page whose values per row fail (a plugin refusing the call) says so,
  once, under the table asking them (a list's: under the form), as a
  source's failure is said; before, the cells showed only "–".
- With the outside tools' rollbacks and the notice of an apply a restart
  left unconfirmed (sewr-web 0.2.0) alongside the above, the first load
  is 149,086 bytes (budget 150,000, from 149,000: an apply refused for an
  outside tool is one message) and what the admin Overview loads
  right after sign-in 127,534 bytes in 11 files: its budget is 130,000
  (from 115,000), the router notices needing `external.ts` and
  `unconfirmed.ts` from sign-in.

### @sewr/api

- `UbusError` has `reason` (`timeout`, `failed`, `not_json`,
  `not_jsonrpc`, `no_reply`, `malformed`, `login`, `queue`) and `detail`
  (uhttpd's message, the HTTP status text, why fetch failed), and
  `ClientError` has `params` (`timeout_range`'s `min` and `max`,
  `refused`'s code), so a client words them without reading a message.
  `ubusErrorWords` is the default English for a UbusError's codes, which
  its message is made from (unchanged). `StagedChanges` takes
  `errorText`, the words for an error in its failures and its `error`.
- `checkAccess` answers `ACL_FROM` (20) checks or more from the
  session's whole ACL, one `session access` without a check, matched as
  rpcd matches it (`parseAcl`, `aclAllows`), and asks rpcd check by
  check for what that can't answer the same, or for every check where
  rpcd doesn't hand the ACL out. `aclQuery` and `askOpen` are the same
  for a batch of other calls. The answers are the same.

## sewr 0.1.6, sewr-web 0.2.0 (beta)

Released together: sewr 0.1.6; sewr-web 0.2.0, which needs sewr 0.1.6
(its base.css and theme contract changed, a breaking change for themes);
the themes sewr-theme-reference 0.1.5, sewr-theme-tacit, sewr-theme-vanilla
and sewr-theme-sacred 0.1.0, which need sewr-web 0.2.0; sewr-app-nlbwmon,
sewr-app-vnstat2 and sewr-def-speedtest-monitor 0.1.6, whose pages use
what sewr-web 0.2.0 added. The other packages stay at 0.1.5. What 0.1.5
brought is listed here too: it had no section of its own.

### sewr

- A reboot, or an rpcd restart or reload, while an apply made with sewr
  waits for its confirm keeps its changes (rpcd's rollback timer and its
  copies of the old configs are in RAM), and until now nothing said so.
  sewr still restores nothing, but says so afterwards on the router
  (the web and the terminal show it as a notice: below): `sewr notices` has
  `unconfirmed_apply` (`{ token, cause: "reboot" |
  "rpcd_restart", configs, changed, applied_age? }`, the age left out
  after a reboot until the router's clock is past the apply's boot, as
  it is once NTP has set it; with `login` and
  `client` for sessions granted `sewr history` too) for logins granted
  `sewr pending`, until a newer one, or 30 days from it or from the
  apply. Once rpcd has taken the
  apply, and after its reply, the plugin writes a small note in
  `/etc/sewr/unconfirmed/` (digests, no config text); `sewr confirm` and
  `rollback` remove it once answered, and a 1 s job in the plugin's
  queue removes it once the apply has ended otherwise (LuCI's or a plain
  confirm, rpcd's timer), at the latest 35 s past its deadline; both are
  fsynced through `file exec`, not waited for. `sewr apply` and `notices` answer `boot_id`.
  The directory stays out of backups and kept settings
  (`/lib/upgrade/sewr.sh`), and `sewr-backup restore` clears it. Test:
  `packages/sewr/tests/unconfirmed.sh`.
- `sewr drift` could report every config unreadable, and `drift_seen`
  refuse, when another child process of rpcd's ended while the configs
  were being hashed (the read of `sha256sum`'s output was cut short,
  and `sha256sum` still exited 0). A short result is now read again
  and never taken as whole, and the configs are hashed in-process when
  ucode's digest module is installed. Test: `packages/sewr/tests/drift.sh`.
- Outside rollbacks: a deploy or configuration tool with a rollback of
  its own pending says so in `/var/run/sewr/external/TOOL.json`
  (root's; the helper `/usr/libexec/sewr/external-rollback` writes it,
  one line per step). `sewr pending` lists them (`external`, in every
  variant) and `sewr notices` too (`external`, for logins granted
  pending); `sewr apply` and `drift_seen` answer `{ refused: "pending",
  external: TOOL }` while one blocks, and apply `{ refused: "busy",
  what: "external" }` while a tool arms one. sewr never confirms or
  undoes them (docs/api.md, Outside rollbacks).
- An exception a sewr timer, or a ubus callback ucode guards (a deferred
  call's data callback, or its reply callback when the call couldn't be
  sent), doesn't catch no longer ends rpcd (which logged every session
  out and lost rpcd's rollback of an apply that waited): the plugin sets
  ucode's `uloop.guard()` and `ubus.guard()` for its VM, which log it
  instead. A deferred call's ordinary reply callback is still left to
  ucode, which drops what it throws unlogged. A timer's tick that throws
  (`common.repeat()`) is logged, naming the timer, and the timer goes
  on; after 10 throws in a row it stops, logged, until it's started
  again. Each timer logs its throws at most once every 10 minutes, its
  stop always. Test: `packages/sewr/tests/guard.sh`.
- `sewr-firmware check_upload` and `upgrade`: a script error in the
  callback of procd's image validation is logged and answers
  UNKNOWN_ERROR at once, freeing the busy flag, instead of the call
  waiting for rpcd's timeout with the flag set.
- `sewr notices` (new in 0.1.5) also says how many upgrades
  luci-app-apk-upgradable's list has (`upgrades`) and what
  sewr-app-owut's firmware check found (`firmware`), each only for a
  session with its grant.
- `sewr prefs` and `prefs_set` (sewr group): each login's own
  preferences for sewr's clients, kept on the router in
  `/etc/sewr/prefs` (across upgrades and in backups).
- `sewr-monitor conntrack` hands over the first 256 KiB of the
  connection table (about 1400 connections), up from 64 KiB, and the
  monitor's /proc tables are read in one read: `readfile()` read them in
  small chunks, each walking the kernel's table again.
- `sewr-monitor history` (sewr-monitor group): rpcd samples what `stats`
  reads every 5 s and keeps the last 10 minutes in memory, so the
  graphs and the Overview's tiles show a trend as soon as they open.

### sewr-app-owut (new)

- A daily firmware check by owut, once allowed (asked once, LuCI's
  setting): new firmware on the branch, a newer release series that has
  the board, an upgrade owut's checks would block, and a check failing
  for days or not run for a week; an Overview card.

### sewr-web and the terminal client

- An apply made with sewr that a reboot or an rpcd restart left
  unconfirmed (sewr's `unconfirmed_apply` in `sewr notices`) is a warn
  notice at the next sign-in, in the web and the terminal: which configs,
  which of them have changed since, when (only when the router's clock
  was set) and who (only for logins that may read History), with a hedge
  after a reboot (it may have been confirmed or undone in the last
  seconds before). Dismissed per login for that apply; a later one shows
  again. It comes with the `sewr notices` reply the clients already ask
  for (no new request); a router whose sewr predates it shows nothing
  new. The router's names are checked again (control, bidirectional and
  zero-width characters, length) and never drawn as HTML or raw into the
  terminal. Test: `pnpm e2e:unconfirmed` (the web, against the dev
  container).
- What the clients say of a restart is true now: the pending-changes bar
  says a restart before the apply is confirmed keeps its changes (shown,
  not repeated by the live region at each step of the countdown; in the
  terminal left out where the bar has no room), the Reboot question
  while an apply waits says its changes will be kept and to confirm or
  undo it first, and the bar's "didn't answer in time", the session's end
  during an apply and the terminal's note after signing in again no
  longer say the old settings come back whatever happened (a router or
  rpcd restart in between keeps the changes).
- Outside tools' pending rollbacks (sewr's `external`): the web's
  pending-changes bar and the terminal's notice line show each, as the
  router says it (its countdown, "after its apply finishes, by … at the
  latest" while the tool doesn't know its deadline, rolling back, how
  it ended for 10 minutes, a failure until the tool clears it,
  overdue), with no Confirm or Undo; while one blocks, Apply does
  nothing and says "Applying is blocked" and by what, and an apply the
  router refuses for one says so once, naming the tool, not retried. A
  router whose sewr has none says nothing of them, as before. The web's
  first load budget is 138,000 bytes (from 136,000). Theme contract:
  `aria-disabled` (the bar's Apply while blocked; base dims it as a
  disabled button).
- Graphs and the Overview's tiles begin with the router's samples from
  before the page opened (asked once per sign-in, with the first poll).
- A sewr settings page (System → sewr settings): the colour scheme and
  the look, which leave the menu; which kinds of notice are shown;
  dismissed notices shown again; recent searches cleared. Which notices
  are shown and those dismissed are the login's on the router, so the
  web and the terminal agree; neither keeps them itself any more (the
  browser's copy and the terminal's `~/.local/state/sewr/dismissed.json`
  are copied to the login's record once; the browser's is then removed); the colour scheme and look can be made the
  login's default, which a browser without its own choice follows.
  Starting to watch the configs for changes outside sewr's Apply moves
  there from the Overview, which still says when a watch has stopped
  (and offers to start it again). The daily firmware
  check (sewr-app-owut) is turned on or off there too, after its opt-in
  notice has been answered.
- The terminal has sewr settings too (System → sewr settings, `g,`): the
  kinds of notice, dismissed notices shown again, watching the configs
  and the daily firmware check, as on the web; its own settings stay in
  `tui.toml`.
- Theme switches `--confirm: dialog` (confirmations in a modal dialog)
  and `--notices: toast` (the notices in a corner, each new one shown
  above them a few seconds).
- Notices for package upgrades (Upgrade all opens Packages and asks
  there) and new firmware, and the opt-in for the firmware check.
- Theme contract: base.css's sizes are variables a theme sets (spacing
  `--space`, `--flow`, `--flow-tight`; lines `--rule`, `--edge`; type
  `--text-small`, `--text-mono`, `--text-h1`…`--text-h3`; `--tint`,
  `--page-max`, `--field-max`, the disclosures' `--mark-closed`/`--mark-open`
  and `--indent`);
  text in cards, forms, confirmations and dialogs is spaced by one flow
  rule rather than each element's margins; the pages' one-off lists,
  confirmations, dialogs and form columns are the shared `.items`
  (`.item-head`, `.item-actions`), `.confirm` (`data-state` `warn`/`bad`),
  `.dialog` (`.dialog-body`), `.flow` and `.spinner`; the sign-in button
  is `aria-busy` while signing in. base.css drops look it set (the
  loading line's spacing, per-element margins) and every viewport-width
  query: what narrows with the page is `@container main`, and paper is
  the bar (`data-nav="bar"` while printing, nav-mode.ts) rather than print
  rules of its own.
- Breaking for themes: base.css is one column, the header above the page
  in a few wrapping rows (the name; Search and the session; a line per
  group of pages) and the menu always open; the sidebar, the bar and the menu's marker
  are a theme's (sewr-theme-reference's are the ones to copy). A card has
  no padding (its text at the page's edges, the gap alone between cards);
  a theme that gives cards a background pads them itself. The page's column (and the
  changes bar's) is at the left, not centred, and so are `.actions`' buttons
  (`.actions.start` is gone).
  A page's tabs (the Firewall page's, a plugin page's) are text in a row,
  as the menu's, the chosen one bold; their bar is full bleed, from the
  page's column's left edge to its right, its tabs at the page's text.
  The changes bar's line is a plain divider (`--rule`; a phase still colours it),
  and its row is three parts: what it says, its notes (`ul.changes-notes`, a
  line each), and the buttons.
  `--page-min` and `--rail-max` leave the contract (they're the reference
  theme's); `data-nav` is set by measuring the theme's
  `.layout[data-nav="rail"]` grid, and not at all without one; base still
  works the bar's Menu toggle; `.search-open` and `data-placed` (the
  marker's) join the contract.
- The notices are one `<details>` under the header, rather than the strip
  and a second list repeating it: its summary is the most urgent notice's
  line and how many more, the same shut or open; opened, every notice
  with its detail and actions. The header's bell is gone into it;
  `section.notices#notice-list` holds it; the strip `p.offline.notices`,
  `.update` (the old list's) and `.notice-bell` leave the contract.
- Base draws what every theme repeated: `.muted` in `--muted` (by
  default a grey at AA, not `GrayText`), fieldsets unboxed, `button.link`
  (the tabs' too) as text in the accent, fields' edges in `--control`
  with `--radius` corners (no specificity), `accent-color` on checkboxes
  and radios, a chosen search result's grey text in the text's colour,
  and the open list of a select a theme draws (as wide as its field, no
  tick). A paragraph's lines are at most `--measure` (75ch).
  `--measure` joins the contract; `--confirm-edge` (a confirmation's
  state's mark) is listed for a theme to read.
- A theme's `--bg` may be any colour function (`oklch()`,
  `color-mix()`, a relative colour…) without `var()`, not only `#hex`,
  for the browser's bar.
- Search: results grouped by kind (the best result's group first), the
  words found marked, and for an empty query the pages last opened from
  it. Its markup is in the theme contract (`search.search`,
  `.search-results`, `.search-group` with `data-kind`, `.search-title`,
  `.search-crumb`, `.search-recent`) and is the same wherever it opens.
- Theme switches: what a theme chooses that CSS can't do alone, a
  variable on `:root` set to one of sewr-web's values (`switches` in
  api/theme.json): `--search`, `--menu`, `--chart`, `--confirm`,
  `--notices`, each with only today's behaviour for now, but
  `--search: inline`: the menu's Search is a field, the results in a
  popover under it (in a bar, where the menu is shut, / and Ctrl+K open
  the dialog). sewr-theme-build warns about a value sewr-web doesn't
  have.
- `--search: menu`: the menu narrows to what's found, by page, each
  page's sections and settings under it. `--menu: groups` (each group
  opens and closes, the current page's open) and `--menu: flyout` (a row
  of the groups, each opening its pages under it; arrow keys between
  them). `--chart: area | bars` (above).
- `--card-inset` (theme contract): where a theme's padded card starts its
  text. The notices, the offline banner and the changes bar add it to
  their padding, so their text lines up with the cards'; reference,
  sacred and vanilla set it.
- Extension format: a chart says what its values are, `measure`
  (`level`, `total`, `event`) and `shape` (`separate`, `parts`,
  `pair`), and which `forms` it allows of those its measure fits
  (`line`, `area`, `bars`, `dots`); without them a chart is as before.
  The schema and sewr-ext-check flag a form the measure doesn't fit.
  Graphs' traffic is a pair.
- Charts as areas or bars: a theme's `--chart: area | bars` (web), the
  terminal's `--chart` or `chart = "..."` in `~/.config/sewr/tui.toml`
  (braille filled down to zero, ▁…█ blocks), each only where the chart
  allows it; parts stack, a pair's out side goes below zero. The series
  colours were checked for colour-blind separation, light and dark.
- Overview: tiles for Load, Memory used, CPU and each interface's
  traffic: the value now, its trend over the last 10 minutes, and a link
  to its chart on Graphs (`#/graphs?device=…`). Graphs and the Overview
  now share one history per session in the client, so going back and
  forth keeps the lines; still nothing is kept on the router. The
  Overview's batch asks sewr-monitor's stats as Graphs does (one call
  more), and its tiles load in a chunk of their own. In the terminal, a
  line a tile.
- Health: memory-low, less than a tenth of the memory available; the
  Overview's Memory tile shows the same warning.
- Connections: where traffic goes now, as a sankey (the terminal: a
  nested list with bars, F): each connection's bytes a second since the
  poll before, by service (host → service → destination) or by uplink
  (host → the interface it was masqueraded to → service). The page asks
  the interfaces' addresses for it (one call more).
- Extension format: a `flow` block (a sankey of a source's rows through
  2 or 3 columns, in up to 3 views). nlbwmon: downloads by host and
  protocol, either way round.
- Extension format: a `tile` block (on a page or a status card): a
  value, its trend from the same or another source, and a state from a
  field of the row.
- vnstat2's hourly and daily charts are totals in pairs, as bars;
  speedtest-monitor's are events.

### sewr-theme-sacred (new)

- SRCL's terminal look (github.com/internet-development/www-sacred,
  MIT): monospace on a character grid, cards framed with their titles in
  the frame, inverse buttons, drawn checkboxes and spinner, ANSI colours;
  the reference theme's sidebar. Needs sewr-web 0.1.5.

### sewr-theme-vanilla (new)

- Search is a field at the top of the navigation, its results under it
  on the dark panel (`--search: inline`); in the bar on narrow screens,
  / and Ctrl+K open the dialog.

### sewr-theme-reference (was sewr-theme-minimal)

- Renamed: sewr's recommended, maintained theme, and the one to copy.
  No upgrade path: remove `sewr-theme-minimal`, install
  `sewr-theme-reference`; a look chosen as Minimal falls back to the
  first theme installed.
- Has the layout base.css no longer does: the sidebar, the bar on narrow
  screens, the menu's marker and the sign-in pulse.
- Uses `--rule` for its lines and rounds `.dialog`, `.confirm` and
  `.diag-output`; needs sewr-web 0.1.5.

### @sewr/api

- `Uci.apply` answers `{ status: 'external', tool? }` when the router
  refuses it for an outside tool's rollback (`{ refused: 'pending',
  external }`, or busy with `what: 'external'` while one arms), and
  `StagedChanges` ends such an apply as the failure `external` (detail:
  the tool's name as the router gave it), nothing retried; `Pending` has
  the `external` members' names.

## 0.1.4 (beta)

### sewr

- A package job's status names the packages an earlier apk run left
  broken (`earlier`) when they're all the errors apk counted: apk ends
  every run with an error for each of them, whatever the run did (for
  example base-files, after an upgrade that couldn't write /rom).

### sewr-web and the terminal client

- Packages: such a job reads as done, in the warning colour, and says
  which packages apk counts and why, instead of "apk ended with exit
  status 1".

## 0.1.3 (beta)

### sewr

- `sewr-packages upgradable` says where each upgrade comes from:
  `feed` is one of OpenWrt's own feeds by name (base, luci, packages,
  routing, telephony, video, target, kmods; a repository distfeeds.list
  has, or one on downloads.openwrt.org), or `''` for another feed.

### sewr-web and the terminal client

- Packages: add-ons, LuCI and OpenWrt's application feeds (packages,
  routing, telephony, video) upgrade together; the system's own
  (OpenWrt's base and target feeds, or a router that doesn't say) one at
  a time, asked first with OpenWrt's advice and the way to a new release
  (Attended Sysupgrade, owut). base-files, the kernel and its modules
  ask with a strong warning: base-files can't write /rom and leaves
  /etc/openwrt_release naming a release the router isn't running.
  "Upgrade everything" (plain `apk upgrade`) is gone from both clients;
  the API's `upgrade_all` stays. Upgrading several says that apk brings
  what they need along, which can include system packages.

## 0.1.2 (beta)

### sewr

- `sewr-packages start` answers as soon as start-stop-daemon wrote the
  job's pid file, without waiting for rpcd's `file exec`. rpcd misses the
  end of a command that leaves a process behind in about half the calls
  (seen with rpcd 2026.10.04) and answers only at its 30 s timeout; by
  then uhttpd had cut the reply, and the page said "response is not
  JSON" although the job ran.

### All packages

- Shorter package titles.

## 0.1.1 (beta)

### sewr

- `sewr-backup` restores files outside etc/ that the router's live keep
  list covers (/etc/sysupgrade.conf and /lib/upgrade/keep.d/*, matched
  as sysupgrade reads them; never a list inside the archive), as a
  `sysupgrade -b` backup with "Files kept" has them: `check_upload` and
  `backup` list them in `kept`, and `restore` reads the keep list again
  (`{ refused: 'not_kept', paths }` for one no longer covered). Other
  paths outside etc/ are still refused (`outside_etc`).
- ACL groups, breaking (AUDIT A-15): read is what shows state, write what
  changes the router, as in LuCI. `sewr-diag tools`, `sewr-backup
  reset_info` and `upload_info`, `sewr-firmware info`, `status` and
  `upload_info`, and `sewr-packages upload_info` are read grants now, so a
  `read 'sewr*'` login sees the diagnostics, backup and firmware pages'
  state. What watches the LAN's users or reads secrets moved to private
  groups that `sewr*` doesn't match, read to read and write to change:
  `private-sewr-watch-hosts` (was `sewr-hosts`), `private-sewr-watch-processes`
  (was `sewr-processes`), `private-sewr-secret-cron` (was `sewr-cron`),
  `private-sewr-secret-rclocal` (was `sewr-rclocal`) and
  `private-sewr-secret-backup` (making and downloading a backup and the
  keep list, from `sewr-backup`) and `private-sewr-secret-feeds` (the
  package feeds, from `sewr-packages`). `sewr-logins list` is a read
  grant of `sewr-logins`. A full admin is `write 'sewr*'` and
  `write 'private-sewr*'`; [docs/api.md](docs/api.md#logins-and-acls) has
  the recipes. sewr.mk refuses package groups named `private-sewr*`.
- `sewr-packages job` masks URLs in apk's output (userinfo, query, token-like
  path segments): it's a `sewr*` read, the feeds are private.
- `sewr-backup backup` refuses (busy, `what: 'session'`) while another
  session's backup isn't read, discarded or expired, instead of deleting it.
- `sewr committed { configs }` (a `sewr-settings` read grant) gives
  configs as committed, without anyone's staged changes, which `uci get`
  can't: the clients' checks before applying compare it with the staged
  configs.
- A history of applies: each apply made with `sewr apply` and confirmed
  with `sewr confirm` is recorded on flash (`/etc/sewr/history`, a file
  each, written once after the confirm has answered; the last 20, at
  most 64 KiB; not in sewr's backups nor kept over a firmware upgrade,
  unless sysupgrade's `-c` or `-o`, or `/etc/sysupgrade.conf`, carries
  `/etc/sewr`) with
  when, the login, the client (apply's new optional `client`) and each
  changed option's old and new value. Applies rolled back, timed out, or
  confirmed by LuCI or a plain `uci confirm` aren't recorded, nor one
  whose configs something else committed while it was read or waited
  (compared with rpcd's own copies of what it applied and onto what),
  and a history that can't be written never fails an apply or a confirm.
  `sewr history` lists them, granted by the new private group
  `private-sewr-secret-history` (read), since the values include secrets.
- The configs are watched for changes made other than by an apply
  through sewr: `sewr drift` (the `sewr` group's read: names, no values)
  says which configs were added, changed or removed since, and which of
  those an apply through sewr may have made (`unsure`); `sewr drift_seen`
  (`sewr-settings` write) watches them as they are now, if that's still
  what was shown. Each config's size and SHA-256 (busybox `sha256sum`) is
  kept in `/etc/sewr/drift`, never its text; they move only at
  `drift_seen` and at a confirm through sewr whose apply passes the
  history's checks and left each config exactly as its own commit. An
  apply marks its configs first, and what rpcd applied once it has, so
  one kept without sewr's confirm (LuCI's, a reboot while it waited) is
  never called outside; a mark that can't be written stops the watch,
  which `drift` then says, until `drift_seen` starts it again. `luci`,
  `ucitrack` and `rpcd` aren't watched. A read never writes flash.
- `sewr-monitor processes { services: true }` asks procd too (one call
  shared by callers at the same time) and marks each service instance's
  main process with `service` and `instance` (their names only, never
  procd's command lines or environment), and says with `services`
  whether procd could be asked (false: no answer in 3 s, an error, or
  over 256 services; nothing is marked then). Without the argument the
  reply is as before. The Health page tells dropbear's SSH servers from
  sessions by it, instead of procd's own `service list`, which no group
  in sewr's own ACL grants.

### sewr-web

- The Backup page's restore lists the files outside /etc that Files kept
  covers before asking ("outside /etc, kept by /etc/sysupgrade.conf"),
  and one it doesn't refuses, saying to add it to Files kept or use
  sysupgrade -r (the terminal too).
- The Backup page opens with either `sewr-backup` or
  `private-sewr-secret-backup` read, and says when another session's
  backup waits.
- Read-only logins see the firmware page's facts, whether the router can
  be reset and the diagnostics tools, without the upload, flash, restore
  or run controls; hidden pages name the private groups (the terminal
  client too).
- Before applying, the pending-changes bar says what the staged network,
  DHCP, firewall and Wi-Fi settings get wrong that the committed ones
  didn't: overlapping subnets, a DHCP range or static lease outside its
  subnet, static leases sharing a MAC or an address, port forwards on the
  same port, a zone or network that isn't there, a network in two zones, a
  VLAN ID twice on a device, a port in two bridges, a Wi-Fi network that
  loses its password. It checks settings in the forms sewr's pages write
  (sections edited elsewhere in other forms aren't checked), compares with
  `sewr committed` (without it, nothing is said), shows the first three
  and lists them all with the changes, and never holds an apply (the
  terminal client too). The Routes page's gateway hint skips a route
  that's off, as netifd does, takes in the subnets of the other interfaces
  on the device and the routes without a gateway there, and says nothing
  where what's on the device isn't known for certain.
- Applying checks what the session may read of the router's health before
  and after: each interface up with its default route, DNS on the router
  (an nslookup of downloads.openwrt.org), and the core services running
  (dnsmasq, odhcpd, dropbear, uhttpd, sysntpd, log). It confirms as soon
  as one check after applying finds everything that worked before working
  again. A check that never passes in about 35 to 45 s after applying and
  fails with a certain answer twice holds the confirm: the bar says what
  stopped, with Keep anyway and Undo now, checks on until shortly before
  the rollback, and confirms by itself if everything comes back. A check
  that gets no certain answer in that time also holds the confirm until
  then, but nothing is claimed for it. What the changes switch off on
  purpose (NTP off, an SSH server off, an interface's default route off, a
  Wi-Fi uplink off…) isn't checked, nor what the login can't read. Another
  tab of the session, or the applying tab reloaded without its own
  browser storage, leaves the apply to the user; the applying tab
  reloaded confirms by itself only once a check finds everything working,
  and asks otherwise. The terminal client still asks for `y` and says
  what the checks found beside the question.
- A History page (last in System; the terminal client too) lists the
  applies the router recorded, each change with its old and new value
  (secrets as ••••, a package's secret fields too), and "Undo this apply"
  stages its reverse as ordinary changes for the bar to apply (the checks
  before applying and the rollback as usual). It undoes a whole apply or
  nothing, and refuses, listing why, where a change can't be put back
  exactly: a section removed, retyped or moved, one changed since (an
  anonymous one in any option, or renamed by a section added or removed
  before it), a config with changes staged; an apply that can never be
  undone says why instead of offering it. If staging fails part way, what
  it staged is taken back only where the config holds exactly its own
  changes, and the page says where part of it may remain. Where what
  other packages add can't be listed, every value is hidden.
  Both clients tell the router which client applied (`web`, `terminal`);
  against an older sewr they apply as before.
- The Overview says which configs changed outside sewr's Apply ("Changed
  outside sewr's Apply: firewall, dhcp"), those an apply through sewr may
  have changed apart ("Changed, maybe by sewr's Apply: …"), each with
  why, with Mark as seen (asked first; it says what came of it), or
  nothing with nothing to say; a watch that stopped is said; never
  watched, Start watching where the login may. Nothing is offered while
  an apply waits. Asked once per visit and after an apply; the card loads
  in a chunk of its own, after the System card. The terminal client too:
  lines above the interfaces where the leases can spare the rows, else
  one System fact, `s` to mark them seen.
- A Health page (last in Status; the terminal client too) says what's
  wrong with the router as it is now, only where it's certain: what the
  checks before applying find in the committed configs; a zone that
  masquerades taking every connection to the router; a firewall rule
  opening SSH's or the web server's port to such a zone (checked against
  fw4 itself); root allowed to sign in over SSH with a password while it
  has a key; a radio with a Wi-Fi network on and no country code; less
  than 1 MiB of flash free; a core service enabled but not running in two
  reads 5 s apart where its config says it should run (not while an apply
  waits, nor in the router's first 2 minutes); a zone with rules
  for DHCP and DNS taking every connection to the router. Only settings
  in the forms sewr's pages write are judged. "Stage fix" stages a fix
  for the bar to apply where it's certainly safe now: root's SSH password
  sign-in off once the system log shows root signing in with one of its
  keys and no SSH sign-in of root with a password, and every dropbear
  process but procd's servers signed in where the log shows (the
  servers: `sewr-monitor processes`' marks, so the fix needs
  `private-sewr-watch-processes`, the log and dropbear's write, not
  `*`). Where it isn't, the page says why; a guest zone's finding has no
  fix, and says why (set input on the Firewall page, where the apply
  rolls back); a
  read-only login sees no fixes. The
  Overview counts what it finds in the settings ("Health 1 problem, 2
  warnings"), from one request after its own data, a System fact
  linking to the page (`h` in the terminal).

### @sewr/api

- Ready for npm (no longer `private`), version 0.1.0 (api 1): `files`
  are the built `dist/` (ESM and `.d.ts` with declaration maps), `src/`,
  README and LICENSE; `prepack` builds it. The README's links point at
  the repository, so they work on npm.

### Terminal client (ui/tui, npm `sewr` 0.1.1)

- Packaged for npm as `sewr` (`npx sewr ROUTER`, `npm install -g sewr`):
  one minified bundle with every dependency in it, nothing installed at
  run time. undici, which only `-k` uses, is a file of its own loaded only
  then: 1.26 MB on the common path, 1.82 MB with it (3.4 MB unminified).
- Standalone executables for the releases page (`pnpm -C ui sea`,
  `ui/tui/sea.ts`): Node single executable applications for Linux, macOS
  and Windows on x64 and arm64, from the official Node v26.6.0 binaries
  (checked against pinned SHA-256s and SHASUMS256.txt), with a
  `SHA256SUMS`. Unsigned; macOS needs `codesign --sign -` on a Mac.
- `pnpm -C ui pack:check` packs `sewr` and `@sewr/api`, installs each
  tarball into an empty directory, runs `sewr --help` and imports and
  typechecks `@sewr/api` from a consumer file.
- ASCII mode, for a terminal without UTF-8: on where the locale (the
  first of `LC_ALL`, `LC_CTYPE` and `LANG` that's set and not empty; none
  set: ASCII) isn't UTF-8 or `TERM` is `linux` or `dumb`; `--ascii` and
  `--unicode` say which instead (names shown as `???` where the terminal
  can show them: set `LANG=C.UTF-8` or pass `--unicode`). Everything drawn is
  ASCII, the router's names and core's words too, in the same columns as
  Unicode mode: `…` as `~`, `·` as `|`, arrows as `^ v < >`, accents taken
  off Latin letters and a `?` for each column of anything else, charts as
  a coarse `. : | #` plot, borders as `+-|`, a QR code as spaces in
  inverse, two columns a module. The client's glyphs are in one table,
  `tui/src/glyphs.ts`. The keys line says `↑/↓ move` (in ASCII `^/v`,
  not `^v`, which reads as Ctrl-V).
- `sewr --demo`: the terminal client without a router, for trying sewr,
  screenshots and tests. A made-up router in sewr itself answers from the
  replies recorded from the dev container (no radios, conntrack or kernel
  log: those pages show their empty states), its times moved to a minute
  before the start. Settings stage, apply, confirm and roll back in
  memory; what would act on the world (a reboot, a firmware flash, a
  backup restored or a factory reset, packages, a service started or
  stopped, diagnostics, a scheduled task, a password, key or login, the
  packages' own writes, a command nothing was recorded for) is refused
  with "not done, this is the demo: there's no router"; what wasn't
  recorded says "not in the demo". No sign-in; `DEMO` comes first in the
  header. Nothing is sent anywhere.
  The recordings are in the bundle, compressed, read only with `--demo`.
  `pnpm e2e:tui --demo` and `pnpm e2e:tui-forms --demo` run without a
  container.

### Other

- For package authors: [docs/packages.md](docs/packages.md), a guide from
  an empty directory to a package in the dev container, and templates of
  each kind in an outside feed's layout
  ([examples/packages](examples/packages): a definitions package, an app
  with its rpcd plugin, contract and test, a theme), with `check.sh`.
- `ui/tools/ubus-contract.ts --lint` checks an app's own contract file
  (against the envelope, its ACL file and its plugin), and
  `packages/sewr/tests/contract.sh` takes `CONTRACT=` and a test script
  by path, to check an app object's replies live.

## 0.1.0 (unreleased, beta)

The first release of every package. Parts of it haven't run on real
hardware yet, firmware flashing and backup restore among them.

### sewr

- rpcd ucode plugins and ACL groups for both clients, over uhttpd's `/ubus`;
  works with or without LuCI.
- Applying settings with LuCI-style rollback (`uci apply` and confirm), the
  pending apply's state kept for clients that reconnect; rpcd reloads after
  a package install wait while an apply waits for its confirmation.
- Diagnostics (ping, traceroute, nslookup), kernel log, channel scan,
  routes, rules and tables, neighbours, connections, processes with kill.
- System and administration: hostname, time, NTP, LEDs, reboot, root
  password, SSH keys and servers, rpcd logins, uhttpd's certificate.
- Backup and restore, factory reset, `sysupgrade.conf` (restore and reset
  not yet run on a test router).
- Firmware upgrade: upload, check with hashes, keep settings and force,
  re-check before flashing (a real flash is untested).
- Packages: list, install, remove, upgrade, upgrade everything, an uploaded
  `.apk` (signature checked), the feeds files.
- Startup (services, `rc.local`) and scheduled tasks (every user's crontab).
- Extensions: the `sewr-ext` plugin hands out the definitions other packages
  install in `/usr/share/sewr/ext.d` (format 2: pages, tables, lists,
  charts, buttons, forms, per-row values and buttons, choices from a source,
  checks across a section's fields, slots on built-in pages).

### sewr-web

- Single-page web UI at `/ui/`: status pages (overview, live graphs,
  wireless clients and signal over time, channel scan, system and kernel
  log, routes, connections, processes) and settings (interfaces with
  bridges, VLANs and IPv6, wireless, DHCP/DNS, firewall, static routes and
  IP rules, system, administration, backup, firmware, startup, scheduled
  tasks, packages), with a pending-changes bar and the rollback countdown.
- Pages and fields other packages add, shown as the session's ACL allows.
- Themes found at runtime (`/www/ui/themes/index.json`); runs on the
  browser's system colours without one.
- PWA: manifest, offline shell, installable (with a certificate the browser
  trusts); mobile layouts; keyboard navigation, axe clean on every page.

### sewr-theme-minimal

- sewr's own palette, light and dark, every text colour WCAG AA on the page
  and on cards; the theme package to copy for a new theme.

### sewr-app-wireguard

- WireGuard on Interfaces: keys made on the router, peers, a peer's `.conf`
  exported and imported, each tunnel's state; the `wireguard-sewr` plugin.
  Tested with a stand-in `wg` only.

### sewr-app-ddns

- ddns-scripts' services as rows with their address, state, last update and
  Reload; providers as choices; the `ddns-sewr` plugin.

### sewr-app-vnstat2

- vnStat 2's totals, today and this month per interface, hourly and daily
  charts, days and months, removing an interface's history, monitored
  interfaces; the `vnstat2-sewr` plugin.

### sewr-app-nlbwmon

- nlbwmon's current or a past period per host and protocol, its settings;
  the `nlbwmon-sewr` plugin.

### sewr-app-pbr

- pbr's policies, status and settings, resolver sets by what's installed;
  the `pbr-sewr` plugin.

### sewr-def-bonding, sewr-def-macvlan, sewr-def-veth

- Bonded, MAC VLAN and virtual Ethernet devices on Interfaces, as
  definitions only.

### sewr-def-speedtest-monitor

- speedtest-monitor's page (latest results, charts per method, history, Run
  now, settings) and its card on the Overview.

### Terminal client (ui/tui, not packaged yet)

- Every page the web UI has, in the terminal: the same controllers and
  forms, charts in braille, files as local paths. Built from source
  (`pnpm -C ui/tui build`).

### @sewr/api (ui/client, not published yet)

- The protocol layer of both clients as a package of its own, for other
  clients: ubus calls and batches, sessions, UCI staging, apply with
  rollback and confirmation, uploads, package jobs, and every `sewr*`
  method typed from `api/ubus` (`ui/client/README.md`). Version 0.1.0,
  for the contract's api 1.
