# Installing sewr (beta)

sewr is a web and terminal client for OpenWrt over ubus (uhttpd's `/ubus`
and rpcd's ACLs). It doesn't need LuCI.

This is a beta. Read [known-issues.md](known-issues.md) before
installing it on a router you depend on.

## Requirements

- OpenWrt 25.12 or newer (apk-based). opkg-based releases aren't supported.
- uhttpd and rpcd with their modules. `sewr` depends on them, so apk pulls
  them in: `rpcd`, `rpcd-mod-file`, `rpcd-mod-iwinfo`, `rpcd-mod-ucode`,
  `ucode`, `ucode-mod-fs`, `ucode-mod-ubus`, `ucode-mod-uci`,
  `ucode-mod-log`, `uhttpd`, `uhttpd-mod-ubus`.
- Flash: `sewr-web` is the largest package; the rest are small. Add the
  dependencies LuCI didn't already bring. The packages are `noarch`.
- RAM: sewr adds no process of its own. Its plugins run inside rpcd,
  which then uses more memory than with LuCI's alone.

## Install

From sewr's apk repository, signed with its own key. On the router, add
the key and the repository, then install:

```sh
wget -O /etc/apk/keys/sewr.pem https://mmmeon.github.io/sewr/sewr.pem
echo https://mmmeon.github.io/sewr/packages.adb >> /etc/apk/repositories.d/customfeeds.list
apk update
apk add sewr sewr-web sewr-theme-reference
```

`apk upgrade` then brings new versions.

- `sewr` is the router side: rpcd plugins and ACL groups. The terminal
  client needs only this.
- `sewr-web` is the web UI, served at `/ui/`. It depends on `sewr`.
- `sewr-theme-reference` is the web UI's recommended look: the sidebar,
  sewr's palette, light and dark. It's optional, but without a theme the
  web UI is one plain column on the browser's system colours.

### Building them yourself

Build the `.apk` files with an OpenWrt SDK:
[CONTRIBUTING.md](../CONTRIBUTING.md#building-the-packages-an-openwrt-sdk-feed),
then copy them to the router and install them, from the SDK's top:

```sh
scp -O bin/packages/*/sewr/sewr-[0-9]*.apk bin/packages/*/sewr/sewr-web-*.apk \
	bin/packages/*/sewr/sewr-theme-reference-*.apk root@ROUTER:/tmp/
ssh root@ROUTER 'apk add --allow-untrusted /tmp/sewr-*.apk'
```

`--allow-untrusted` is needed because the router doesn't have your SDK's
signing key.

### Optional packages

Each depends on `sewr` and the package it's for.

| Package | What it adds | Needs |
|---|---|---|
| `sewr-theme-reference` | The recommended look for the web UI: the sidebar layout, light and dark. Without a theme the UI is one plain column on the browser's system colours. | `sewr-web` |
| `sewr-app-wireguard` | WireGuard on the Interfaces page: keys, peers, tunnel state, .conf export (text, file, QR code) and import. | `wireguard-tools` |
| `sewr-app-ddns` | Dynamic DNS page: services, each one's state and reload, settings. | `ddns-scripts` |
| `sewr-app-vnstat2` | vnStat traffic page: totals, hours, days, months per interface. | `vnstat2` (2.6 or newer) |
| `sewr-app-nlbwmon` | nlbwmon page: traffic per host and protocol, current or past period, settings. | `nlbwmon` |
| `sewr-app-pbr` | Policy-based routing page: policies, status and settings. | `pbr` |
| `sewr-app-owut` | New firmware notices: a daily check by owut once allowed (asked once), an Overview card, and the Firmware page's upgrade to the newer release by owut. | `owut` |
| `sewr-def-speedtest-monitor` | Speed test page and an Overview card. | `speedtest-monitor` (1.1.0 or newer) |
| `sewr-def-bonding` | Bonded devices on Interfaces. | `kmod-bonding` |
| `sewr-def-macvlan` | MAC VLAN devices on Interfaces. | `kmod-macvlan` |
| `sewr-def-veth` | Virtual Ethernet pairs on Interfaces. | `kmod-veth` |

`sewr-app-*` packages ship their own rpcd plugin. `sewr-def-*` ship only
page definitions and ACLs. `sewr-theme-*` ship only a stylesheet.

The old names `sewr-def-ddns`, `-nlbwmon`, `-pbr` and `-vnstat2` have no
upgrade path to `sewr-app-*`, nor `sewr-theme-minimal` to
`sewr-theme-reference`: remove the old one, install the new one.

With the repository added, `apk add sewr-app-wireguard` installs one. Built
yourself, it's `make package/sewr-app-wireguard/compile`, then copy its
`.apk` to the router and `apk add --allow-untrusted` it.

## Open it

Go to `https://ROUTER/ui/`. With a self-signed certificate the browser
warns first; the UI works, but can't be installed as an app and has no
offline shell.

## Sign in

Sign in with an rpcd login, the same as LuCI's. On stock OpenWrt that's
`root` and root's password.

sewr shows only the pages a login's ACL groups allow, and names the group
a hidden page needs. `list read 'sewr*'` sees every page's state and
changes nothing; what watches the LAN's users or reads secrets is in
`private-sewr-watch*` and `private-sewr-secret*` groups, which `sewr*`
doesn't match. Write access to `sewr*` is root-equivalent: read
[ACL groups](../ui/README.md#router-side-plugins-and-acl-groups) and the
[login recipes](api.md#logins-and-acls) before giving a login anything
but root.

Logins are managed under System, Administration (`sewr-logins` group, also
root-equivalent).

## The terminal client

The terminal client has every page the web UI has. The router needs only
`sewr`.

From npm (Node 22.18 or later), without installing it:

```sh
npx @sewr/tui -k ROUTER
```

or installed, as `sewr`:

```sh
npm install -g @sewr/tui
sewr -k ROUTER
```

`-k` accepts a self-signed certificate. `sewr --demo` tries it without a
router, and `sewr --help` lists the rest. The package is one bundled file
with no dependencies (and undici, which only `-k` loads, beside it, and
the few lines that start it).

Without Node: each release has executables for Linux, macOS and Windows,
x64 and arm64 (`sewr-VERSION-linux-x64` and so on, about 150 MB: Node is
in them), with a `SHA256SUMS` to check them against
(`sha256sum -c SHA256SUMS --ignore-missing`). Those after 0.1.2 can be
traced to the workflow that built them, with GitHub's `gh`:
`gh attestation verify --repo mmmeon/sewr FILE`. They have no Apple or
Windows signature. The Apple silicon one runs only once it's signed again,
on the Mac, which changes the file, so check it first:
`codesign --sign - sewr-VERSION-darwin-arm64`. On either Mac, Gatekeeper
may still ask, as for any download:
`xattr -d com.apple.quarantine FILE`. Windows' SmartScreen warns before
the first run.

From source (Node 22.18 or later, pnpm):

```sh
cd ui
pnpm install
pnpm -C tui build        # writes tui/dist/sewr.mjs (and sewr-main.mjs, undici.mjs)
node tui/dist/sewr.mjs -k ROUTER
```

`pnpm sea` (in `ui/`) builds the executables into `tui/dist/release/`, from
the official Node binaries (`tui/sea.ts` pins the version and their
checksums); `pnpm sea --target linux-x64` builds one.

## Coexisting with LuCI

sewr and LuCI can be installed together. They share rpcd logins and
rollback state: a LuCI page confirms a sewr apply on load, and sewr shows
a LuCI one.

Some settings are still only in LuCI: see
[known-issues.md](known-issues.md#still-only-in-luci). Each LuCI package
upgrade reloads rpcd, which leaks file descriptors: see
[known-issues.md](known-issues.md#rpcd-leaks-file-descriptors-on-reload).

## Uninstall

```sh
apk del sewr-web sewr
```

Remove optional packages first or in the same command.

