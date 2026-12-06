# sewr-app-nlbwmon

An nlbwmon bandwidth page for sewr.

Source: [packages/sewr-app-nlbwmon](../packages/sewr-app-nlbwmon). Kind: a feature with its own backend (`sewr-app-*`: a definition, an rpcd plugin and its ACL group). Version 0.1.7 (beta), MIT.

## What it has

- Per-host and per-protocol traffic for the current or a past accounting period.
- nlbwmon's settings.
- The `nlbwmon-sewr` plugin and its ACL group.

## Needs

`sewr`, nlbwmon.

## Notes

The plugin ran through `harness.uc` with stand-ins only (`packages/sewr/tests/defs.sh`).

Install: build and add `sewr-app-nlbwmon` ([docs/install.md](../docs/install.md)).
