# sewr-web

sewr's web UI: a single-page app at `/ui/`, talking to the router over ubus.

Source: [packages/sewr-web](../packages/sewr-web). Kind: core. Version 0.3.0 (beta), MIT.

## What it has

- Status pages (overview, live graphs, wireless clients, channel scan, logs, routes, connections, processes) and settings (interfaces, wireless, DHCP/DNS, firewall, routes, system, administration, backup, firmware, startup, scheduled tasks, packages), applied with rollback.
- The pages other packages add, and the themes installed (`/www/ui/themes/index.json`, made by `files/themes-index`).
- An offline shell and an installable app when the browser trusts the router's certificate.

## Needs

`sewr`, uhttpd. A theme is optional: without one the UI is one plain column (header, menu, page) on the browser's system colours; `sewr-theme-reference` is the recommended one.

## Notes

The package only ships files built on the host: `pnpm -C ui build:web` writes `packages/sewr-web/htdocs/ui/` (git-ignored) before the SDK build. The source is `ui/web` and `ui/core`.

Install: build and add `sewr-web` ([docs/install.md](../docs/install.md)).
