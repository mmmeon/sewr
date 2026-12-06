# sewr-app-pbr

A policy-based routing page for sewr, in Services.

Source: [packages/sewr-app-pbr](../packages/sewr-app-pbr). Kind: a feature with its own backend (`sewr-app-*`: a definition, an rpcd plugin and its ACL group). Version 0.1.6 (beta), MIT.

## What it has

- pbr's policies as rows, its status and settings.
- Resolver sets offered by what's installed.
- The `pbr-sewr` plugin and its ACL group.

## Needs

`sewr`, pbr.

## Notes

The plugin ran through `harness.uc` with stand-ins only (`packages/sewr/tests/defs.sh`).

Install: build and add `sewr-app-pbr` ([docs/install.md](../docs/install.md)).
