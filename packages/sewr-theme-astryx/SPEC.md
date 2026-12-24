# The Astryx theme: what it's made from

A sewr theme with the look of [Astryx](https://github.com/meta/astryx),
Meta's React design system (MIT), read at commit `81299c81` (December
2026). It's CSS on sewr's markup, against the
[theme contract](../../ui/README.md#the-theme-contract) only: Astryx isn't
a dependency, and none of its source, fonts or icons is here.

**Based on its Neutral theme.** It's the one Astryx keeps as its reference,
it's grey with colour left to states, as sewr's pages are, and it falls back to
the system's fonts by itself. The others (stone, gothic, matcha, butter,
chocolate, y2k) are the same tokens with other values, so one of them would
mostly be another set of the two colour blocks in `src/astryx.css`.

## Taken

| From Astryx | Here |
|---|---|
| App shell, its default "elevated" form | the navigation (260px) on a grey wash, the page a surface with one 28px corner |
| Accent: near-black, near-white in dark | the action button, checked boxes, the chosen tab's line, focus rings, meters |
| Radii 6, 10, 12, 28px | a checkbox; controls and menu rows; cards, dialogs, banners; the page's corner |
| Type: 14px, each step 1.2 times the last | `h1` 24px, a card's `h2` 17px bold (its heading 3), `h3` 14px bold (its heading 4), notes 12px |
| Touch type: 16px, steps of 1.1736 | a touch screen under 1024px wide |
| Spacing: 4px unit, 32px controls | sewr's `--space`, cards padded 12px, 16px between them |
| Buttons | primary; secondary on a see-through grey; destructive on pale red; the bare one is `.link` |
| Status roles | text colours for states; pale fill and its own text colour for confirmations and notices; the strong red for a confirmation's button |
| Shadows only on what floats | dialogs, open selects, chart tips, the phone's menu; in dark with a light rim |

Its font is Figtree, used if the system has it, else the system stack
Neutral itself falls back to.

## Colours and measured contrast

WCAG 2 ratios. sewr asks for 4.5 for text and 3 for a field's edge, on both
`--bg` and `--panel`.

| Variable | Light | on `--bg` #ffffff | on `--panel` #f1f1f1 | Dark | on `--bg` #262626 | on `--panel` #1b1b1b |
|---|---|---|---|---|---|---|
| `--fg` | #000000 | 21.00 | 18.59 | #ffffff | 15.13 | 17.22 |
| `--muted` | #474747 | 9.29 | 8.23 | #9e9e9e | 5.65 | 6.43 |
| `--success` | #2f7d33 | 5.12 | 4.53 | #90ca90 | 7.95 | 9.05 |
| `--warning` | #836700 | 5.38 | 4.76 | #eec448 | 9.10 | 10.36 |
| `--danger` | #c0262c | 5.91 | 5.23 | #ffaea7 | 8.55 | 9.73 |
| `--control` (3:1) | #848484 | 3.74 | 3.31 | #777777 | 3.38 | 3.85 |

Cards are white in light and #1b1b1b in dark, so the same columns cover
them. In dark the fills are see-through: measured over `--bg`, the lighter
ground, where contrast is lowest.

| Pair | Light | Dark |
|---|---|---|
| Action button: `--accent-fg` on `--accent` | 17.22 | 16.72 |
| Current page: `--fg` on the quiet fill, on the wash | 16.36 | 12.82 |
| Warning fill, its text | 8.67 (#4b3900 on #fae19e) | 5.44 (#eec448) |
| Error fill, its text | 7.82 (#76000c on #ffc4be) | 5.24 (#ffaea7) |
| Success fill, its text | 7.42 (#00490b on #bce0bb) | 4.71 (#90ca90) |
| Secondary text on those fills, lowest | 6.15 | 6.04 |
| Cancel on those fills, lowest | 5.35 | 4.83 |
| A confirmation's red button | 5.29 | 6.95 |

axe (contrast, target size, links in text) found nothing on 19 pages of the
demo in light and dark at 1280px, nor on the phone's open menu in dark.

## Changed, taken on recommendation (the owner can reverse each)

1. **Fields have a darker edge.** Astryx's is #d4d4d4 (1.48:1 on white) and
   #525252 in dark (1.94:1); sewr asks for 3:1. These are the nearest stops
   of the same grey ramp that pass on both grounds. To reverse: `--control`.
2. **Links are always underlined.** Astryx underlines them under the pointer
   only, and with a near-black accent nothing else would mark them.
3. **The chart colours are in another order.** Astryx's puts cyan by pink,
   nearly alike with red-blind sight (a distance of 2.5; 8 is the usual
   floor). The same colours, with its indigo and brown in place of pink and
   teal, in this order keep at least 10.8 between neighbours in both schemes.
   Three of the dark ones are lighter than is usual for chart marks.
4. **Meters are the accent**, not the browser's green, as Astryx's progress
   bar is; past their warning mark they take the warning colour.
5. **Taller controls on a touch screen** (40px): Astryx enlarges the touch
   area with extra markup instead.
6. **No press or slide animation**, only short colour fades.

## Checked

In Chromium only, on the web UI's demo at 1280 and 393px (as an iPhone 15),
light and dark, and the sign-in page from the dev server. Not checked:
Firefox, Safari, forced colours, a real router, the package's SDK build.
