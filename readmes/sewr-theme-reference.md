# sewr-theme-reference

sewr's recommended web UI theme: the sidebar layout (a bar on narrow screens), sewr's own palette, light and dark, with its radii, weights and tints.

Source: [packages/sewr-theme-reference](../packages/sewr-theme-reference). Kind: a theme (`sewr-theme-*`). Version 0.1.6 (beta), MIT.

## What it has

- `src/reference.css`, the theme itself, written against [the theme contract](../ui/README.md#the-theme-contract) alone: the layout (sidebar and bar) that base.css leaves to themes, then the look. Every text colour is WCAG AA on the page and on cards.
- Installed as `/www/ui/themes/reference.css` and `reference.json` (its label and the browser bar's colours); its install and removal remake the themes' index. Installed, it's what the web UI shows unless a user picks another look.
- The theme to copy for one of your own: a package `sewr-theme-NAME` with `src/NAME.css`, listed in `ui/web/dev/themes.ts`.

## Needs

`sewr-web`.

## Notes

It was `sewr-theme-minimal` until 0.1.5; there's no upgrade path from it: remove `sewr-theme-minimal`, install `sewr-theme-reference`.

`pnpm -C ui build:themes` writes `htdocs/ui/themes/reference.{css,json}` (git-ignored) before the SDK build; `pnpm dev` serves the same files.

Install: build and add `sewr-theme-reference` ([docs/install.md](../docs/install.md)).
