# sewr (beta)

sewr is a web and terminal client for OpenWrt. It talks to the router over
ubus: uhttpd's `/ubus` endpoint and rpcd's ACLs. There's no page rendering
on the router, so nothing runs there but uhttpd and rpcd. It works with or
without LuCI.

It covers status pages (overview, live graphs, wireless clients, channel
scan, logs, routes, connections, processes) and settings (interfaces,
wireless, DHCP/DNS, firewall, routes, system, administration, backup,
firmware, startup, scheduled tasks, packages), applied with LuCI-style
rollback. Other packages can add pages.

Each package is versioned on its own ([CHANGELOG.md](CHANGELOG.md) has
the releases). Parts of sewr haven't run on real hardware yet, firmware
flashing and backup restore among them. Read
[docs/known-issues.md](docs/known-issues.md) first.

## Docs

- [docs/install.md](docs/install.md): requirements, installing from the apk repository, building the
  packages yourself, signing in, the terminal client, uninstalling.
- [docs/known-issues.md](docs/known-issues.md): what's untested, security
  notes, what's still only in LuCI.
- [ui/README.md](ui/README.md): how sewr works, developing and testing it.
- [CONTRIBUTING.md](CONTRIBUTING.md): the repository's layout, building
  the packages as an OpenWrt SDK feed, the dev container, tests.
- [CHANGELOG.md](CHANGELOG.md) and [ui/ROADMAP.md](ui/ROADMAP.md): what's
  in each release, what's done and what's next.
- [readmes/](readmes/): a short README per package.
- [docs/api.md](docs/api.md): writing a client of your own against
  sewr's API, with the [reference](docs/api-reference.md) and an
  [example client](examples/client).
- [docs/packages.md](docs/packages.md): writing a package of your own
  (pages, an app with its own backend, a theme), with templates in
  [examples/packages](examples/packages).
- [docs/extensions.md](docs/extensions.md): how other packages add pages;
  [docs/versioning.md](docs/versioning.md): how the packages are versioned.
