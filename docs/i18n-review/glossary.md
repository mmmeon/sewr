# sewr glossary for translators

## Terms

Translate each the same way everywhere. Where one English word has two entries, the senses need separate words in the translation if the language separates them.

| Term | Forms | Meaning | Note |
|---|---|---|---|
| Accept | Accept, accept | Zone policy target: let the traffic through. |  |
| access point | access point | Wi-Fi mode that sends an SSID. |  |
| accounting period | accounting period, stored periods | The span one nlbwmon database file counts (monthly from a day, or N days from a date). | Stored periods = how many past files are kept. |
| ACL group | ACL group, grant | An rpcd named permission set; a grant is a group's read or write permission given to a login. | The group names (sewr-backup ...) stay. |
| action | action, last action | One apk, owut or fetch run the router does for the page, one at a time. |  |
| active (bond port) | active | In active-backup, the one port carrying traffic. |  |
| addition | addition, additions | What a definition adds to a screen (a column, a button, a card). | Decided 2026-12-07: "addition", not "contribution"; the messages saying contribution are reworded. |
| address (web server) | address | In uhttpd's fields: a URL path from / (e.g. /cgi-bin), or a listen address:port. | Differs from an IP address. |
| address family | address family, family | IPv4, IPv6 or both, as fw4 infers or is told. |  |
| address source | address source | Where the address to register is read from (a network, a device, a web page, a script). |  |
| administrator | administrator | A login with * in what it may change. |  |
| advice | Advice | Aside kind: recommendations. |  |
| aggregator | aggregator | An 802.3ad group of ports. |  |
| allowed IPs | allowed IPs | The addresses a peer may send from and that are routed to it. |  |
| application feeds | application feeds | OpenWrt's packages feed built for the release. |  |
| apply | apply, applying, applied, Apply | Put the staged changes on the router, with a confirm window before the rollback timer runs out. | Not "use". Capitalised "Apply" is sewr's own button, as opposed to an outside tool's apply. LuCI's "Save & Apply" is the nearest equivalent. |
| ARP target | ARP target | An address the bond probes with ARP to see a link is up. |  |
| asked for | asked for | In apk's world, installed on purpose. | Opposite of dependency. |
| backup port | backup port | A bond port that backs up the active one. |  |
| block | block, blocks, upload block, download block | A part of a package's page. | Keep one word throughout the definition errors. |
| bond | bond, bonding | Joins ports into one link. |  |
| boot entry | boot entry, network boot | A dnsmasq boot section (PXE) or odhcpd boot6 entry: the boot file and server sent to devices. |  |
| bridge | bridge, bridges | A device joining ports into one network (br-lan). |  |
| burst | burst | How many packets match at once before the rate limit holds. |  |
| button | button, buttons | Part of a page definition that calls a command. | Keep one word throughout the definition errors. |
| carrier | carrier | The driver's link-up signal. |  |
| catalogue entry | catalogue entry | sewr's built-in description of a setting, which a contribution can extend. | Different from "entry (list line)". |
| chain | chain, chains | nftables structure inside fw4's table. |  |
| check interval | check interval | How often to compare the registered address with the router's. |  |
| client (Wi-Fi mode) | client | Wi-Fi mode that joins another network. |  |
| colour scheme | colour scheme | light / dark / Auto. |  |
| commit interval | commit interval, commit | How often the in-memory counts are written to the file. |  |
| computed field | computed field | A field whose value a definition computes. |  |
| config | config, configs, configuration | One uci file (/etc/config/network ...): the saved settings, as opposed to the live state. | Its backup is a "settings backup" (see that entry), never a "configuration backup". |
| confirm | confirm, confirmed, keep (another session's apply), offered | The client telling the router an apply still works, before the rollback timer runs out. | Also what this session does for an apply another session made, so the rollback doesn't undo it (labelled "keep"/"offered"). |
| Conns | Conns, connections | Abbreviated column head: connections counted. | Translators may abbreviate likewise. |
| conntrack helper | conntrack helper, helper | A kernel connection-tracking helper (nf_conntrack_*) for protocols like FTP. |  |
| custom rules | custom rules | The firewall tab for config includes. |  |
| cut off | cut off, cut off from the router | A change leaving sewr (or LuCI, SSH) unable to reach the router. |  |
| database (nlbwmon) | database | nlbwmon's stored traffic counts. |  |
| default (appearance) | default, follows | The account's appearance choice that a browser without its own uses. |  |
| definition | definition, definitions | One ext.d file of a sewr-ext package that extends sewr. | Not "extension" or "plugin" in the UI. |
| dependency | dependency, dependencies | A package pulled in by another. |  |
| designated master | designated master, IPv6 master | odhcpd's master interface (usually wan6) that relay and hybrid modes relay from. |  |
| device | device, devices | The Linux network device (eth0, br-lan, wg0) an interface is built on. | "Built on" names the device under a VLAN device. Also used in "primary device" (bond). |
| DHCP server | DHCP server | In sewr, a dhcp section for one interface: dnsmasq's IPv4 pool plus odhcpd's RA/DHCPv6/NDP modes there. | LuCI calls it the interface's DHCP settings. |
| disable | disable (a service) | procd init action: stop it starting at boot (does not stop it now). |  |
| dismiss | dismiss, dismissed | Hide one notice (per job, per upgrade set). |  |
| document root | document root | uhttpd's home: the directory its files are served from. |  |
| don't track | don't track, untracked | The NOTRACK target: skip connection tracking. |  |
| Drop | Drop, drop | Zone policy target: discard silently. |  |
| enable | enable, enabled (starts at boot) | procd init action: link the script into /etc/rc.d so it starts at boot. |  |
| endpoint | endpoint | Where a peer is reached (host:port). |  |
| entry (IP set) | entry | One value of an IP set. |  |
| entry (list line) | entry, entries | One section or line in a list (an LED entry, an HTTP authentication entry). | Different from IP set entry and catalogue entry. |
| event network | event network | The interface whose ifup starts the service. |  |
| examples | Examples, example | Aside kind: sample values. |  |
| exit status | exit status | The number a command (apk, owut, uclient-fetch, a plugin's command) ends with; 0 is success. | Said with the number, not a translation of the code. |
| explanations | Explanations, explain | Aside kind: what a setting does. | Labels must match the docs. |
| Extra text | Extra text | Title of the sewr settings section holding the four aside switches. | Labels must match the docs and the aside kinds' names. |
| factory image | factory image, factory | Image that installs over the vendor's firmware. | "factory" in the image's name stays. |
| factory reset | factory reset | Erase the overlay: every setting and installed package, back to the image's defaults. |  |
| failover | failover | Another port taking over when the active one fails. |  |
| fast roaming | fast roaming | 802.11r: devices moving between access points of one network faster. |  |
| feed | feed, feeds | A package repository apk reads. |  |
| field (IP set) | field | An IP set's match type (src_ip, dest_net ...). | Not a form field. |
| fill | fill, Set, Kept as they were | A package button's reply that writes values into the form (unsaved, nothing staged until Save); the outcome lines say Set / Kept as they were. |  |
| finding | finding | One result Health reports. |  |
| firmware check | firmware check | owut's daily check (sewr-app-owut) for a newer release of this board. |  |
| firmware upgrade | firmware upgrade, upgrade | The whole act of flashing a new image; may go to any version. |  |
| fix | fix, Stage fix, No fix, withheld | Health's proposed change; "Stage fix" stages it. | A fix is withheld when it isn't certainly safe now; the reason follows "No fix:". |
| flash | flash, flashing | Write a sysupgrade image to the router's flash memory. |  |
| flow offloading | flow offloading | Routing established connections past the firewall (software or hardware). |  |
| force | force, Force | sysupgrade -F: flash an image that failed the router's checks. | Keep the quoted word recognisable. |
| Force end | Force end | Process page button: SIGTERM, then KILL. | Quoted labels in kill.critical must match the buttons. |
| force interval | force interval, force update | How often to send an update even when the addresses match, so the name doesn't expire. |  |
| Force kill | Force kill, kill | Process page button: KILL at once. | Quoted labels must match the buttons. |
| forwarder | forwarder | An upstream DNS server dnsmasq asks. |  |
| forwarding | forwarding, forwardings | A permission for traffic from one zone to another (config forwarding). | Not a port forward. |
| general settings | general settings | The firewall's defaults section. | LuCI: General Settings. |
| guard | guard | A condition (a kernel module, a package) a contribution needs before it shows. |  |
| handler | handler | A Lua or ucode script uhttpd hands an address prefix to (LuCI is one). |  |
| handshake | handshake | The last key exchange with a peer; says it is alive. |  |
| held script | held, the package's new script | A package's new init script version (-opkg / .apk-new) not yet in use. |  |
| hint (IPv6 assignment) | hint | Which part of the prefix (subnet ID) an interface takes. | Not the aside "Hints". |
| hints (aside) | Hints, hint | Aside kind: short pointers beside a field. | Not the IPv6 "hint". |
| host key | host key | An SSH server's own key, shown to clients. |  |
| HTTP authentication | HTTP authentication, authentication file | uhttpd's HTTP login: a file of /path:user:password lines. | One line is an entry (see "entry (list line)"). |
| hybrid | hybrid | odhcpd mode: relay if the master is up, else server. | Choice label. |
| idle latency | idle latency | Ping time with the line quiet. |  |
| image | image | A firmware file to flash. | See factory / sysupgrade / initramfs image. |
| include | include, includes | A config include: an nftables file or script fw4 adds. | The editor stages a new file and points the include at it; the check builds fw4's ruleset with it and has nft test it. |
| initramfs image | initramfs image | An image that runs from RAM. | "initramfs" stays. |
| instance (dnsmasq) | instance | One running dnsmasq (a dnsmasq section); servers, static leases and boot entries can name one. |  |
| interface | interface, interfaces | OpenWrt's logical network (lan, wan, wan6) in the network config. | The Linux network device under it is a "device". LuCI uses the same word. A zone's "networks" are interfaces; vnStat's "interfaces" are devices (see "monitored interface"); a Wi-Fi network is not an interface. |
| IP set | IP set, IP sets | A named nft set of addresses, networks, MACs or ports. |  |
| IPv6 assignment | IPv6 assignment, IPv6 assignment length, preference | netifd's ip6assign: the part an interface takes of the ULA prefix and each delegated prefix. |  |
| IPv6 token | IPv6 token | A static lease's hostid: the end of its DHCPv6 addresses, in hex. |  |
| job | job | A background run (apk/owut) tracked by sewr. | Not a cron "task". |
| jump | jump | Go to another rule's priority. |  |
| keep settings | keep settings, Files kept | sysupgrade carries the current config over; "Files kept" = the extra paths in /etc/sysupgrade.conf. | The label is quoted in other messages. |
| keep the changes | keep the changes | Answer to an unconfirmed apply: confirm it. | Pair with "undo now"; the two are button labels. |
| lease | lease, leases | An address a DHCP server has handed a device for a time. |  |
| lease time | lease time | How long a lease lasts (dnsmasq's leasetime). |  |
| link monitoring | link monitoring, monitor interval | How the bond decides a port's link is up: MII (link state) or ARP probes to targets, every interval. |  |
| live state | live state, routes now | What netifd or the kernel has running now, as opposed to the saved settings (config). | "Not applied yet" is the gap between the two. |
| loaded latency | loaded latency, Loaded ↓, Loaded ↑ | Ping time while downloading or uploading (bufferbloat). |  |
| local domain | local domain | The suffix added to DHCP clients' names. |  |
| local path | local path, read in | A path on the machine running the terminal (not the router); reading a local file in replaces the text, unsaved. |  |
| login | login, logins | An rpcd account (the sign-in for sewr, LuCI and ubus), apart from a system user. | LuCI calls these users. |
| look | look, plain | An installed theme (sewr-theme-*); plain = none. |  |
| lookup host name | lookup host name | The name DDNS looks up to see the registered address. |  |
| main DHCPv4 server | main DHCPv4 server, DHCPv4 service | odhcpd's maindhcp: odhcpd rather than dnsmasq hands out IPv4; each server's dhcpv4 option then says where. |  |
| mark | mark, firewall mark | A packet mark (fwmark), set or XORed, optionally /mask. |  |
| mark as seen | mark as seen, marked seen | Take the current router state as the new baseline for watching. |  |
| masquerade | masquerade, masquerading | Rewrite the source to the outgoing interface's address. |  |
| match | match, class sections | A dnsmasq section that sets tags from a request. |  |
| metered connection | metered connection, metered | A connection paid for by volume. |  |
| method | method | Which tool a run uses (LibreSpeed or iperf3). |  |
| metric | metric | A route's cost; lowest used first. |  |
| mobility domain | mobility domain | The group of access points that fast roaming covers. |  |
| monitored interface (vnStat) | monitored interface, history | vnStat's "interface" is a Linux network device (br-lan, eth1), not a sewr interface. History = vnStat's stored counts for one device. | Translate with the device word if the language separates them. |
| NAT loopback | NAT loopback, reflection | Inside devices reaching a forward by the router's external address (fw4's reflection). |  |
| NAT rule | NAT rule | A config nat section: source address rewriting. |  |
| NDP proxy | NDP proxy, proxy slave | odhcpd relaying neighbour discovery for a /64. | "slave" is odhcpd's own word (ndproxy_slave). |
| neighbour | neighbour, neighbour table | A device the router talked to directly (ARP for IPv4, NDP for IPv6), with its NUD state. | State words (reachable, stale, delay, probe, failed, incomplete, permanent) are the kernel's. |
| networks (of a zone) | networks | A zone's interfaces from the network config (lan, wan). | Its "devices" are kernel devices (eth1, wg0, tun0). |
| notice | notice, notices | sewr's message in the notices area. |  |
| on-link | on-link, on the link | A target or gateway reached directly on the interface's link, without a router between. |  |
| other use | other use | Bytes the WAN carried during a run besides the test. |  |
| outside tool | outside tool, outside rollback | Another program on the router (LuCI, a script) with an apply and rollback of its own pending, which sewr can't confirm or undo and which blocks sewr's Apply. |  |
| own server | own server | A test server the user names. |  |
| package lists | package lists | A feed's downloaded indexes (kept in RAM). |  |
| page (package) | page | A page in the menu added by a definition. |  |
| peer (veth) | peer | The second device of a virtual Ethernet pair. | Do not use the WireGuard word. |
| peer (WireGuard) | peer, peers | Another end of a WireGuard tunnel (a wireguard_<if> section with its key and allowed IPs). | Two words in most languages: do not use the veth word. |
| persistent keepalive | persistent keepalive, keepalive | A packet sent every N s to hold a NAT open. |  |
| policy (bond) | policy | How a bond spreads traffic over its ports. |  |
| policy (firewall) | policy, Policy | What a zone does with incoming, outgoing and forwarded traffic: Accept, Reject or Drop. | Also lowercase in summaries. |
| policy (pbr) | policy, policies | A pbr routing rule sending matched traffic through an uplink, matched in order. | Three different words may be needed for pbr, bond and firewall policy. |
| port (bridge, switch) | port, ports | A device in a bridge or an Ethernet/switch port. | Not a TCP/UDP port (routes and firewall use that sense too). |
| port forward | port forward, port forwards | A redirect (DNAT): connections to the router's port passed to an inside device. |  |
| port settings | port settings | A typeless device section for one port. |  |
| preferred lifetime | preferred, preferred lifetime | The shorter of the two IPv6 address lifetimes (RFC 4862): after it, the address isn't used for new connections. |  |
| prefix class | prefix class, class | Names where a prefix came from. |  |
| prefix delegation | prefix delegation, delegated prefix | Handing a part of the IPv6 prefix to a downstream router by DHCPv6-PD. |  |
| preset | preset | A choice that fills the five schedule fields. |  |
| preshared key | preshared key | WireGuard's optional third, symmetric key both ends hold. |  |
| primary device | primary device | The bond port preferred as the active one. |  |
| primary VLAN | primary VLAN, PVID | Where a port's untagged frames go (one per port). |  |
| priority (rule) | priority | A rule's place; lowest first. |  |
| problem | problem | Health's worse severity. | A fix is staged like any change and applied from the bar. |
| provider | provider | The DDNS provider that holds the name. |  |
| public key, private key | public key, private key | The two halves of an SSH key pair (and a WireGuard Curve25519 pair, one per end). |  |
| querier | querier | The one asking which multicast groups have members. |  |
| radio | radio, radios | A wifi-device: the Wi-Fi hardware. |  |
| rate limit | rate limit | Packets per time unit. |  |
| raw flash | raw flash, partition (mtd), partition | A flash partition /proc/mtd lists, downloaded whole (LuCI's "Save mtdblock contents"); read only. |  |
| rebind protection | rebind protection | Dropping upstream DNS answers with private addresses. |  |
| registered address | registered address | What DNS has now for the lookup host name. |  |
| Reject | Reject, reject | Zone policy target: refuse and tell the sender. |  |
| relay (DHCP) | relay | A dnsmasq relay section forwarding DHCP requests to another server. | Keep apart from odhcpd's relay mode. |
| relay (odhcpd mode) | relay | odhcpd mode: RA, DHCPv6 and NDP passed on from the designated master. | Choice label; keep apart from DHCP relay. |
| release notes | release notes | OpenWrt's notes for a release. |  |
| release series | release series, series | A release line (24.10, 25.12). | Moving between series is a bigger step than within one. |
| reload | reload | procd init action: re-read settings as saved. | Keep the five init actions distinct. |
| resolver set | resolver set | The dnsmasq or AdGuard Home nft/ip set pbr fills with a domain's resolved addresses, so a policy can match a domain. |  |
| restart | restart | procd init action: stop and start. |  |
| restore | restore, restoring | Write a backup's files over the router's and restart. |  |
| revert | revert, Revert | Drop a staged change from the session; the router is untouched. | Different from undo, which rolls back an apply. |
| rollback | rollback, rolled back, roll back | The router putting the old config back when an apply isn't confirmed in time. | Only the router's timed rollback; not a user's undo. |
| root size | root size | owut -S: the size in MB of the root filesystem partition of an x86/EFI-style image; changing it rewrites the partition table. |  |
| router advertisement | router advertisement, RA | The IPv6 messages that tell devices the router and prefix; odhcpd sends them. |  |
| routing table | routing table, routing tables | One of the kernel's route tables. | main and local are kernel table names (keep). |
| rule (firewall) | rule, rules, traffic rule | A config rule: an exception to the zone policies, first match decides (also an nftables rule in custom rules). | Not policy-routing rule. |
| rule (policy routing) | rule, rules | A routing rule picking the table a packet looks up, by priority. | Not a firewall rule. |
| ruleset | ruleset | The whole set of nftables rules. |  |
| run (speed test) | run, runs | One speed test (LibreSpeed or iperf3). |  |
| schedule | schedule | The five cron fields of a task. |  |
| scheduled test | scheduled test | A speed test run on a schedule. |  |
| security key | security key | A FIDO hardware key (the sk- key types). |  |
| seen (notice) | Seen | A router notice marked as read. |  |
| server (odhcpd mode) | server | odhcpd mode: this router hands out RA, DHCPv6 and NDP itself. | Choice label. |
| server list | server list | A downloaded JSON list of public test servers. |  |
| service (DDNS) | service | One ddns-scripts section updating one name at one provider. | Not a procd service. |
| session | session, sessions | Another signed-in client (a browser or a terminal) on the router. | Not a time span. LuCI's "session" means the login's lifetime. |
| settings backup | settings backup, backup | A .tar.gz of the router's settings and files; also what can be flashed with an image (-f) instead of keeping settings. | Decided 2026-12-07: "settings backup", not "configuration backup". |
| sign in | sign in, signed in, log in | Authenticate to sewr, HTTP authentication or SSH. | One word for all of them. |
| simulate | simulate, simulation | An apk run (--simulate) that changes nothing and says what it would do. | The option name --simulate stays. |
| snooping | snooping | IGMP/MLD snooping: a bridge sending multicast only to member ports. |  |
| source | source, sources | Part of a page definition that reads data. | Keep one word throughout the definition errors. |
| source routing | source routing | Routes used only for packets from given addresses/prefixes (ip4table/ip6table, sourcefilter). |  |
| stage | stage, staged, stages, restage, staged again, isn't staged, Would stage | Put a change into the router's pending changes, to apply later from the bar. | "isn't staged" means it takes effect at once, with no apply and no rollback. "Staged again" = unapplied changes a lost session had, staged once more in the new session. |
| start order | start order, stop order | An init script's START= / STOP= numbers, lowest first. |  |
| start script | start script | dnsmasq's OpenWrt init script that turns uci into dnsmasq options. | What it drops or splits is meant. |
| static lease | static lease | A dhcp host section: a fixed address and/or name for a host known by MAC, DUID or the name it asks for; also gives an IPv6 token. | Not a lease that is active. |
| stock | stock | What OpenWrt's shipped config sets, as opposed to a default the daemon uses when unset. | odhcpd has no default. |
| stop | stop | procd init action: stop running. |  |
| strict enforcement | strict enforcement | Drop a policy's traffic while its uplink is down, rather than use the default route. |  |
| system account | system account, system user | An /etc/passwd user a daemon runs as (uid below 1000); it has no password on purpose. | Not a login. |
| system packages | system packages | The base system's own packages (upgraded one at a time, risky). |  |
| sysupgrade image | sysupgrade image | The image an upgrade flashes. | "sysupgrade" is quoted as the image's name and stays. |
| sysupgrade server | sysupgrade server | OpenWrt's ASU service that builds a custom image with the installed packages (what owut asks). |  |
| tab (browser) | tab, this tab may edit settings, Edit here | The one browser tab that holds sewr's edit lock; other tabs show settings read-only. | Not a page tab (the terminal's t/T keys, a definition's Tab): keep the two apart. |
| table (nftables) | table | nftables structure (fw4's table inet fw4). | Not a routing table. |
| tag | tag, tags | dnsmasq label (set:/tag:) set on a request that selects DHCP options. |  |
| tagged | tagged | A port whose frames carry the VLAN tag. |  |
| task | task, tasks | One crontab line cron runs on its schedule (switched off = commented out). | Not a "job" (apk/owut runs) nor a "service". |
| the bar | the bar, changes bar | sewr's changes bar: lists what is staged and applies it. | A UI element, not a punctuation or drinking word. |
| the router's API | the router's API | ubus over JSON-RPC at /ubus through uhttpd; what sewr and LuCI talk to. |  |
| this page's buttons | this page's buttons | The buttons a package's addition puts on a page (the terminal's B list). |  |
| trigger | trigger | The kernel LED trigger: what drives an LED. |  |
| tunnel address | tunnel address | An end's own address inside the tunnel. |  |
| turned off (notice kind) | turned off | Turning a notice kind off hides every notice of that kind, on every router, until turned on. |  |
| ULA prefix | ULA prefix | The router's private IPv6 prefix (network.globals). |  |
| unapplied change | unapplied change, unapplied changes | A staged change not yet applied. |  |
| unasked | unasked, send options unasked | dnsmasq's force: options sent to devices that didn't request them. |  |
| unconfirmed apply | unconfirmed apply, its confirm | An apply whose rollback countdown was cut by a restart of the router or rpcd, so its changes stayed without being confirmed. |  |
| under way | under way | A download or upload the page has running, which leaving or quitting stops. |  |
| undo | undo, Undo | Stage the exact reverse of a recorded apply (a History record). | Refused (nothing staged) when the router's settings no longer match what the apply left: that refusal is called a conflict. Not the browser's undo, nor "Undo edits" (discarding unsaved typing). |
| undo now | undo now | Answer to an unconfirmed apply: roll it back now. | Pair with "keep the changes". |
| untagged | untagged | A port whose frames carry no VLAN tag. |  |
| untrusted package | untrusted, signed list, key the router has, allow untrusted | A package signed by no key in /etc/apk/keys; installing one needs the allow-untrusted option. | OpenWrt signs its package lists. The literals UNTRUSTED, --allow-untrusted and sewr-packages-untrusted stay (keep list). |
| up delay, down delay | up delay, down delay | Delays before a port is used or left. |  |
| uplink (odhcpd) | uplink | An interface with an upstream protocol; no server there. | Differs from pbr's uplink. |
| uplink (pbr) | uplink, gateway | An interface traffic can leave by (WAN, a VPN tunnel), with its gateway. | Differs from odhcpd's uplink (the master interface). |
| upload | upload, check | Sending a file into the router's RAM; "check" is the router's verification before anything is flashed, restored or installed. |  |
| user class | user class | The DHCP option a device sends naming its user-chosen class. |  |
| valid lifetime | valid lifetime | The longer of the two IPv6 address lifetimes: after it, the address is gone. |  |
| vendor class | vendor class | The DHCP option a device sends naming its hardware/software. |  |
| VLAN filtering | VLAN filtering | The bridge passing only its VLANs. |  |
| warning (Health) | warning | Health's lesser severity label. | A severity, not the "warning" kind of aside. |
| watch | watch, changed outside sewr's Apply, drift | sewr watching the configs for changes not made by its own Apply. |  |
| Wi-Fi network | network, Wi-Fi network | A wifi-iface: an SSID the radio sends or joins. | Not a network-config interface. |
| zone | zone, zones | fw4's group of networks sharing policies. | Also the network config's interface option zone. Not an IPv6 "zone id". |
| zone id (IPv6) | zone id, %… | An IPv6 address's scope suffix (fe80::1%eth0). | Not a firewall zone. |

## Keep (stays as written in every language)

### Names

`sewr`, `OpenWrt`, `LuCI`, `OpenSSH`, `WireGuard`, `OpenVPN`, `LibreSpeed`, `vnStat`, `Lua`, `ucode`, `PHP`, `Ethernet`, `Wi-Fi 4 / 5 / 6 (802.11n, ac, ax)`, `Attended Sysupgrade (LuCI's)`, `openwrt.org`, `iperf3serverlist.net`, `x86`, `x64`, `IA32`, `ARM`, `RISC-V`, `LoongArch`, `base-files`, `ca-bundle`, `kmod-*`, `kmod-nf-nathelper(-extra)`, `kmod-nft-offload`, `uhttpd-mod-lua`, `uhttpd-mod-ucode`, `uhttpd-mod-ubus`, `openssh-server`, `dnsmasq-full`, `odhcpd-ipv6only`, `ddns-scripts`, `ddns-scripts-services`, `librespeed-curl`, `librespeed-go`, `shadow-useradd`, `speedtest-monitor`, `apk-tools 3`, `libustream`, `sewr-theme-*`, `sewr-web`, `sewr-ext`, `sewr-diag`, `sewr-packages`, `sewr-firmware`, `sewr-app-owut`, `sewr-packages-untrusted`, `owut-sewr`, `uhttpd-sewr`, `private-sewr-watch-hosts`, `private-sewr-secret-backup`, `sewr-backup`, `sewr-owut (log tag)`, `ext4`, `kernel (the package)`, `attendedsysupgrade (config)`, `rpiboot`, `odhcpd-update`

### Daemons and tools

`uhttpd`, `dropbear`, `sshd`, `ubus`, `ubusd`, `rpcd`, `procd`, `netifd`, `logd`, `dnsmasq`, `odhcpd`, `hostapd`, `wpa_supplicant`, `wpad`, `crond`, `busybox crond`, `cron`, `crontab`, `start-stop-daemon`, `nlbwmon`, `nlbw`, `pbr`, `ddns`, `wg`, `wg-quick`, `apk`, `apk add`, `apk del`, `apk fix`, `apk info -L`, `opkg`, `owut`, `sysupgrade`, `fwtool`, `swconfig`, `mtd`, `iproute2`, `ip`, `ip neigh`, `nft`, `nftables`, `fw4`, `fw3`, `iptables`, `curl`, `wget`, `uclient-fetch`, `iperf3`, `ping`, `traceroute`, `nslookup`, `tcpdump`, `logread`, `useradd`, `passwd`, `px5g`, `ssh-keygen`, `openssl`, `tar`, `busybox tar`, `gzip`, `base64`, `platform_check_image`, `nf_conntrack`, `apk del sewr`, `iperf3 -s`

### Acronyms

`SSH`, `HTTP`, `HTTPS`, `TLS`, `CGI`, `CORS`, `JSON`, `JSON-RPC`, `TCP`, `UDP`, `ICMP`, `NTP`, `mDNS`, `DNS`, `DHCP`, `DHCPv4`, `DHCPv6`, `DHCPv6-PD`, `RA`, `SLAAC`, `NDP`, `DUID`, `IAID`, `IA_NA`, `NAT`, `SNAT`, `NAT64`, `NAT66`, `PREF64`, `DNR`, `RDNSS`, `DNSSL`, `TFTP`, `PXE`, `URL`, `UEFI`, `BIOS`, `CIDR`, `PEM`, `X.509`, `CA`, `RFC 1918`, `UTC`, `USB`, `GPIO`, `LED`, `Ed25519`, `ECDSA`, `RSA`, `DSA`, `EC`, `P-256`, `SHA-256`, `MD5`, `ACL`, `RAM`, `UID`, `CPU`, `SQM`, `QoS`, `VPN`, `IPv4`, `IPv6`, `MSS`, `MTU`, `PPPoE`, `SYN`, `DSCP`, `XOR`, `SIP`, `RAS`, `Q.931`, `IRC DCC`, `NetBIOS`, `PPTP`, `SANE`, `SNMP`, `RTSP`, `FTP`, `Amanda`, `LACP`, `LACPDU`, `802.3ad`, `MII`, `IGMP`, `MLD`, `VLAN`, `802.1q`, `802.1ad`, `802.11r`, `ULA`, `STP`, `TOS`, `NAS`, `MAC VLAN`, `VEPA`, `veth (Virtual Ethernet)`, `WPA`, `WPA2`, `WPA3`, `PSK`, `SAE`, `OWE`, `WEP`, `EAP`, `PEAP`, `TTLS`, `MSCHAPv2`, `RADIUS`, `SSID`, `WPA-Enterprise`, `ARP`, `VRF`, `ASCII`, `API token`, `A record`, `AAAA record`

### Units

`s`, `ms`, `h`, `m`, `d`, `KiB`, `MiB`, `kB`, `MB`, `Mbit`, `bits`, `bytes`, `MHz`, `GHz`, `dBm`, `10M`, `1G`

### Uci names

`ndproxy_slave`, `maindhcp`, `connlimit_ports`, `reload_set`, `custom_chains`, `option zone`, `ubus_rpc_session`, `httpauth`, `reset_info`, `sutype`, `readonlyExec`, `leasetime`, `wan`, `wan6`, `lan`, `loopback`, `ip4table`, `ip6table`, `sourcefilter`, `wireguard_<if>`, `START=`, `STOP=`, `environment=`, `expiry-time=`, `PermitUserEnvironment`, `AuthorizedKeysFile`

### Paths

`/etc`, `/tmp`, `/var`, `/usr`, `/usr/share/sewr`, `/www`, `/bin`, `/sbin`, `/lib`, `/proc`, `/sys`, `/dev`, `/overlay`, `/rom`, `~ (home directory)`, `.ssh`, `authorized_keys`, `sshd_config`, `httpd.conf`, `cgi-bin`, `init.d`, `rc.d`, `rc.local`, `ext.d`, `acl.d`, `keep.d`, `nftables.d`, `crontabs`, `sysupgrade.conf`, `board.json`, `openwrt_release`, `distfeeds.list`, `customfeeds.list`, `installed_packages.txt`, `packages.adb`, `firewall.user`, `rt_tables`, `rt_protos`, `dhcp.leases`, `odhcpd.leases`, `odhcpd-piodir`, `ethers`, `hosts`, `id_ed25519.pub`, `dnsmasq.nftset`, `dnsmasq.ipset`, `adguardhome.ipset`, `garbage.php`, `empty.php`, `getIP.php`, `dynamic_dns_lucihelper.sh`, `.conf`, `.tar.gz`, `.apk`, `.apk-new`, `.ipk`, `.pub`, `.nft`, `mtd{index}`, `mtdblock{index}`, `/etc/apk/keys`, `/etc/config/*`

### Literal values

`Somewhere`, `Unknown`, `-----BEGIN CERTIFICATE-----`, `-----BEGIN PRIVATE KEY-----`, `$p$`, `command=`, `from=`, `no-pty`, `restrict`, `ssh -L`, `-R`, `-p`, `-k`, `-u`, `-f`, `-F`, `-c`, `-b`, `-S`, `-a`, `--simulate`, `--allow-untrusted`, `--force-overwrite`, `--unicode`, `UNTRUSTED`, `sysupgrade -b`, `sysupgrade -c`, `sysupgrade -u`, `owut -a`, `owut -S`, `apk del -r`, `apk --simulate`, `ignore`, `infinite`, `none`, `default`, `custom`, `random`, `eui64`, `auto`, `known`, `!known`, `IGNORE`, `0.0.0.0`, `::`, `::1`, `fd00::`, `192.168.1.1`, `DAEMON`, `LOCAL0`, `alpn=dot`, `port=853`, `_lifetime=0`, `tcp`, `udp`, `tcp udp`, `icmp`, `prerouting`, `forward`, `output`, `input`, `input ACCEPT`, `dstnat`, `srcnat`, `mangle_…`, `raw_…`, `input_lan`, `forward_wan`, `src`, `dest`, `src_`, `dest_`, `src_ip`, `dest_port`, `ip`, `mac`, `port`, `echo-request`, `CS1`, `AF41`, `EF`, `second`, `minute`, `Mon Tue Fri`, `jan … dec`, `sun … sat`, `country code 00`, `SIGHUP`, `unicast`, `local`, `broadcast`, `multicast`, `unreachable`, `prohibit`, `blackhole`, `anycast`, `throw`, `main`, `static`, `boot`, `kernel`, `unspec`, `br-lan`, `eth0`, `eth1`, `eth0.2`, `br-lan.10`, `tun*`, `tap*`, `tun+`, `wg0`, `tun0`, `setuid`, `setgid`, `symlink`, `hard link`, `overlay`, `initramfs`, `@reboot`, `MAILTO`, `PATH`, `S##`, `K##`, `'exit 0'`, `y`, `K`, `L`, `g`, `r`, `t`, `enter`, `esc`, `tab`, `space`, `ctrl-n`, `ctrl-p`, `balance-xor`, `Layer 2`, `2+3`, `3+4`, `Encap 2+3`, `option:`, `option6:`, `vendor:`, `encap:`, `vi-encap:`, `set:`, `tag:`, `http:`, `https:`, `[Interface]`, `[Peer]`, `M, O, H, P, L, R (RA flags)`, `Z`, `inet fw4`, `- (stderr)`, `* (send no host name)`, `↓ ↑ (download and upload arrows)`, `opkg (package databases)`

### Definition keys

`file`, `show`, `fill`, `poll`, `then`, `choices`, `validate`, `slot`, `map`, `sum`, `count`, `bytes-rate`, `ago`, `format text`, `reply`
