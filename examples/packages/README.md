# Package templates

Three sewr packages laid out as a feed of your own would be, one of each
kind, to copy. [docs/packages.md](../../docs/packages.md) walks through
them.

| Template | What it adds |
|---|---|
| [sewr-def-example](sewr-def-example) | a DNS aliases page (dnsmasq's CNAME records) over the dhcp config: a definition and an ACL, nothing else |
| [sewr-app-example](sewr-app-example) | a Clock page that sets the router's clock from its NTP servers now: a definition, an ACL and an rpcd plugin (`example-sewr`) with its contract and test |
| [sewr-theme-example](sewr-theme-example) | a warm paper look, light and dark |

Each `Makefile.example` includes `$(TOPDIR)/feeds/sewr/sewr.mk`, as a
package in another feed does ([CONTRIBUTING.md](../../CONTRIBUTING.md#a-package-in-another-feed)).
It's `Makefile` once copied: under that name the SDK's feed scan would
offer the templates as packages of sewr's feed, shadowing yours of the
same name.

## Checking them

[check.sh](check.sh) runs the checks the guide tells authors to run, on
these three or on any package directories:

```sh
examples/packages/check.sh                      # definitions, ACLs, contract, theme build
examples/packages/check.sh --container          # and in the dev container
examples/packages/check.sh --e2e                # and the web e2e smoke (pnpm -C ui build:web first)
examples/packages/check.sh ../my-feed/sewr-def-foo   # your own
```

`expected/example.json` is the theme listing the build must make.

The templates are MIT ([LICENSE](sewr-def-example/LICENSE)), as sewr is.
A package you make from one is yours: put your name and licence in its
`LICENSE` and `PKG_LICENSE`.
