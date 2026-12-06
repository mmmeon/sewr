# sewr-def-example

A template `sewr-def-*` package: a **DNS aliases** page in Network for
dnsmasq's CNAME records (`config cname` in `/etc/config/dhcp`), which
sewr's own DNS page doesn't have. Definitions and an ACL only: everything
it reads and writes is UCI, staged and applied with rollback by sewr.

```
Makefile.example                          includes $(TOPDIR)/feeds/sewr/sewr.mk
root/usr/share/sewr/ext.d/cname.json      the definition (id cname)
root/usr/share/rpcd/acl.d/cname-sewr.json its ACL group, cname-sewr
```

- The guards (`/usr/sbin/dnsmasq`, the `dhcp` config) hide the page where
  dnsmasq isn't installed.
- The ACL grants `uci` on `dhcp` and sewr's apply. The write grant is the
  whole dhcp config, and its description says so.

## Making your own from it

Copy the directory into your feed, then rename `Makefile.example` to
`Makefile` (sewr's feed keeps it out of the SDK's sight that way), and the
directory and `PKG_NAME` (`sewr-def-NAME`), the definition's file and `"id"`, and the ACL
file and group (`ID-sewr`). Set `SEWR_DEPENDS` to your backend's package.
Check it (from sewr's checkout or `feeds/sewr`):

```sh
node ui/tools/sewr-ext-check.ts path/to/sewr-def-NAME
./dev.sh up --pkg path/to/sewr-def-NAME
```

[docs/packages.md](../../../docs/packages.md) has the rest.
