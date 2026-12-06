# sewr-app-ddns

A Dynamic DNS page for sewr, in Services.

Source: [packages/sewr-app-ddns](../packages/sewr-app-ddns). Kind: a feature with its own backend (`sewr-app-*`: a definition, an rpcd plugin and its ACL group). Version 0.1.6 (beta), MIT.

## What it has

- ddns-scripts' services as named rows, each with its registered address, running state, last update and a Reload button.
- Providers offered as choices from `/usr/share/ddns/default`, and the services' settings.
- The `ddns-sewr` plugin and its ACL group.

## Status files

The page reads ddns-scripts' status directory (`/var/run/ddns` by
default), as LuCI's ddns page does. For a service NAME:

- `NAME.update`: written at each update sent to the provider; its time is
  the last update.
- `NAME.ip`: the registered address.
- `NAME.pid`: there while the service runs.
- `NAME.err`: written after an error.

Reload starts one service again with its applied settings
(`dynamic_dns_lucihelper.sh -S NAME -- start`).

## Needs

`sewr`, ddns-scripts.

## Notes

The plugin ran through `harness.uc` with stand-ins only (`packages/sewr/tests/defs.sh`).

Install: build and add `sewr-app-ddns` ([docs/install.md](../docs/install.md)).
