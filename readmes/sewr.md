# sewr

The router side of sewr: the rpcd ucode plugins and ACL groups both clients call over uhttpd's `/ubus`.

Source: [packages/sewr](../packages/sewr). Kind: core. Version 0.1.7 (beta), MIT.

## What it has

- Applying settings with LuCI-style rollback (`uci apply` and confirm), and what's staged.
- Plugins for diagnostics, system and administration (logins, SSH keys and servers, uhttpd's certificate), backup and restore, scheduled tasks, startup, packages (`apk`), firmware upgrade and monitoring (routes, neighbours, connections, processes, kernel log, channel scan).
- The `sewr-ext` plugin, which hands the clients the definitions other packages install in `/usr/share/sewr/ext.d` ([docs/extensions.md](../docs/extensions.md)).
- Its ACL groups (`sewr.json`): read shows state, write changes the router; what watches the LAN's users or reads secrets is in `private-sewr-watch-*` and `private-sewr-secret-*` groups, which `sewr*` doesn't match. Which are root-equivalent or sensitive is in [ui/README.md](../ui/README.md#router-side-plugins-and-acl-groups), the login recipes in [docs/api.md](../docs/api.md#logins-and-acls).

## Needs

rpcd with rpcd-mod-file, -iwinfo and -ucode; ucode with its fs, ubus, uci and log modules; uhttpd with uhttpd-mod-ubus. No LuCI.

## Notes

`packages/sewr/tests/`: shell scripts run against a dev container or a test router over `/ubus` (they apply changes: never a router in use), and `harness.uc`, which runs a plugin outside rpcd with its paths in /tmp.

Install: build and add `sewr` ([docs/install.md](../docs/install.md)).
