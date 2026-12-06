# rpcd: ucode plugin source files leak a descriptor on every reload (SIGHUP)

## Summary

rpcd-mod-ucode keeps each compiled plugin file, and every ucode module
the plugin imports, open for as long as rpcd runs. The descriptors aren't
opened with O_CLOEXEC. On SIGHUP rpcd re-executes itself (same pid), so
the old descriptors carry over and the plugins open their files again.
Every reload adds one descriptor per plugin file plus one per imported
module.

Every LuCI package's postinst (luci.mk) sends rpcd a SIGHUP, so routers
that upgrade packages build up the leak. Once rpcd reaches its
open-files limit (1024 on OpenWrt), plugins fail to compile with
"Unable to open module …: No file descriptors available". Their ubus
objects are then missing, and callers get "Not found" (ubus) or
"Object not found" (/ubus over uhttpd). Nothing reaches the system log.
The only fix is a full `/etc/init.d/rpcd restart`.

## Status

Fixed in ucode, not yet in a stable OpenWrt release (checked 2026-11-19,
in the sources; the cases below weren't run again on a fixed build).

- ucode 1dd1f88 (2026-10-16), "source: close the file of a source after
  its compilation": a source's file is open only while it's compiled, so
  a running plugin holds none. Its test is
  `tests/custom/04_modules/19_source_file_closed`.
- OpenWrt main (snapshots) packages ucode dfc64d4 (2026-10-28), which has
  it. The openwrt-25.12 branch packages ucode of 2026-07-09 and
  openwrt-24.10 of 2025-07-18, both from before it: routers on a release
  still leak.
- rpcd is unchanged (master 469d785): it still re-executes itself without
  closing what it inherited, which no longer matters for plugin files
  once ucode holds none.

So an app's plugin stays one file (`docs/extensions.md`, Packages) until
the oldest OpenWrt release sewr supports has a ucode with the fix. Until
then one that needs several reads them as text and compiles them from
strings, which holds no file open
([packages.md](packages.md#a-plugin-in-several-files)).

## Versions

- Reproduced with the openwrt/rootfs:x86-64-25.12.5 image, stock packages only:
  rpcd / rpcd-mod-ucode 2026.06.04~28faf640-r1, ucode 2026.01.16~85922056-r1,
  luci-base 26.180.75667~128a781.
- Seen on a router running rpcd 2026.10.04~d99f703e-r1 and ucode
  2026.01.16~85922056-r2. After a day of LuCI package upgrades it reached
  1021/1024 descriptors.

## Stock packages, no extra plugins

The stock `luci` plugin imports 3 modules, so it leaks 4 descriptors per reload:

```
reload 0: fds 11
...
reload 5: fds 21   (pid unchanged)
files held more than once:
  3 /usr/share/ucode/luci/zoneinfo.uc
  3 /usr/share/ucode/luci/version.uc
  3 /usr/share/ucode/luci/sys.uc
  3 /usr/share/rpcd/ucode/luci
fdinfo of /usr/share/ucode/luci/sys.uc:  flags: 0100000   (no O_CLOEXEC)
```

## Minimal case: one plugin, one module

```sh
# all other plugins moved away
echo 'export const answer = 42;' > /usr/share/ucode/leakmod.uc
cat > /usr/share/rpcd/ucode/leaktest <<'EOF'
import { answer } from 'leakmod';
return { leaktest: { ping: { call: () => ({ answer }) } } };
EOF
(ulimit -n 16; rpcd &)
for i in 1 2 3 4; do kill -HUP $(pidof rpcd); sleep 2; ls /proc/$(pidof rpcd)/fd | wc -l; done
ubus call leaktest ping
```

Result: 9 → 11 → 13 descriptors, then on the third reload:

```
Unable to compile ucode script /usr/share/rpcd/ucode/leaktest: Syntax error:
Unable to open module '/usr/share/ucode/leakmod.uc': No file descriptors available
```

`ubus call leaktest ping` then fails with "Command failed: Not found".

## Where

As of rpcd d99f703 (2026-09-20) and ucode 5c8d6d5 (2026-10-16), from
before ucode's fix (Status, above):

- ucode `source.c`, `uc_source_new_file()`: `fopen(path, "rb")`, with no
  `e` (O_CLOEXEC). The FILE stays open as long as the compiled program
  holds the source.
- rpcd `main.c`, `exec_self()`: on SIGHUP, `execv()` of itself, with no
  closing of inherited descriptors before it.

## Suggested fix

Either of these is enough:
- open ucode sources with close-on-exec (`fopen(path, "re")`), or
- close the source file once it's compiled (what ucode 1dd1f88 does).

Making rpcd close descriptors above 2 before it re-executes would also work.

## On a router (ath79, MIPS)

- After many package upgrades without a restart, rpcd held 1021 of 1024
  fds. Most of them were "(deleted)": old copies of files that apk had
  replaced. Plugins were missing from `ubus list`, and nothing about it
  was in the log. `/etc/init.d/rpcd restart` brought it back to 43 fds.
- Each reload leaks an fd for every ucode plugin source (luci, sys.uc
  twice, version.uc, zoneinfo.uc and those of installed apps). The flags
  are 020000, which is O_LARGEFILE on MIPS, so no O_CLOEXEC.
- While rpcd re-executes, uhttpd cuts off a batched /ubus reply after its
  first answer, so the client can't parse it. A single call in that window
  gets "Object not found".
