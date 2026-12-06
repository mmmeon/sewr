# sewr-app-vnstat2

A vnStat 2 traffic page for sewr.

Source: [packages/sewr-app-vnstat2](../packages/sewr-app-vnstat2). Kind: a feature with its own backend (`sewr-app-*`: a definition, an rpcd plugin and its ACL group). Version 0.1.7 (beta), MIT.

## What it has

- Totals, today and this month per interface; hourly and daily charts; days and months per interface.
- Removing an interface's history, and which interfaces vnStat monitors.
- The `vnstat2-sewr` plugin and its ACL group.

## Needs

`sewr`, vnstat2 2.6 or later.

## Notes

The plugin ran through `harness.uc` with stand-ins only (`packages/sewr/tests/defs.sh`).

Install: build and add `sewr-app-vnstat2` ([docs/install.md](../docs/install.md)).
