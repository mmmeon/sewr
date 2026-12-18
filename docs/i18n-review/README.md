# Text kinds and special words: second review (2026-12-06)

A complete second pass over every message in sewr's catalogue (4,221 ids from
core, the web and the terminal) and the 665 texts in the 10 shipped package
definitions (ext.d). Nothing in the repo was changed: this is the result to
implement from.

## Applied

- **Phase 2, the protected kinds (2026-12-07):** the 11 rules and 7
  extractor fixes in `kindAt` (`ui/web/dev/i18n.ts`), `protect(kind, …)`
  in `core/src/locale.ts` (the web's and the terminal's builds write just
  the text), every `rekind-protected` change's `protect()` and call-site
  change, and the `NO_SSID` rename (`SSID_MISSING`). Not the definitions'
  `pbr` note (ext.d, with the kind format). `scripts/check-kinds.ts`
  checks the kinds against `changes.json` and `kinds-before.json` (the
  kinds before, saved with the old extractor): 1,716 of the 1,717
  changes in the catalogue have their kind (`common.starting`'s moved to
  a new id); the ids whose kind moved without a change are listed there
  with the reason (owner's decisions, fragments the review called
  harmless, values inside a now protected message).
- **Phase 3, asides and splits (2026-12-07):** outside the package
  definitions (ext.d, phase 5), every `rekind-aside` (49: the new id from
  its `how`, in `aside(kind, …)`), the `unhide`
  (`sewr.core.admin.root_login_off`, `protect('warning')`), every `split`
  (18, each part a whole message joined by `sentences()`, the hideable
  ones in `aside()`, the protected ones in `protect()`; the old ids are
  gone, `custom_rules_help` and `new_cert_note` included, whose `how`
  kept them shortened: their parts are `firewall.explain.custom_rules_files`
  and `views.admin.explain.new_cert_files`), the six `split-id`s, the two
  literals and the three rewordings ("settings backup"), and "addition"
  for "contribution" in the four messages that said it (same ids). Beyond
  the changes as written: `DOWNLOAD_RUNNING` and `ACTION_BUSY` carry
  `protect('state')` (their changes say they stay state), and
  `views/plugin-upload.ts`' busy refusal says `action_busy_refused` as
  `refusalText` does; `views.routing.static_routes_are_set_on` is one
  message with `{page}`, as the change suggested; the web's paragraphs
  of a now hideable core text are left out while it's hidden.
  `scripts/check-kinds.ts` checks them too: each aside's new id with its
  kind and the old id gone, each split's parts (`SPLIT_PARTS`) with the
  split's English and kinds, each split-id's ids and kinds
  (`SPLIT_IDS`), the literals gone, the rewordings' English, and no
  "contribution" left. The first load: 149 945 bytes (149 861 before;
  the confirm box's own `sewr.web.confirm.cancel`, an English two ids
  share, is looked up by its id).
- **Phase 4, the leaks (2026-12-07):** the 80 outside the package
  definitions (the wireguard peer's "Phone" placeholder is ext.d's), each
  through `t()` with the kind its `to` says: whole messages with named
  placeholders instead of fragments (a sample value is a placeholder:
  `common.example.placeholder_eg_address`, `e.g. {address}`), the
  asides in their wrapper (`aside('example', …)`, the terminal's two
  hand-written key hints now `keyHint(key, a button's label)` and its
  load error's retry the existing `tui.backup.hint.r_to_retry`), the
  protected ones from their place or `protect()`. An existing id where
  one says the same (`common.required`, `common.none_listed`,
  `SSID_MISSING()`, `routes.action_table`, `web.blocks.actions`,
  `tui.shell.demo`, `firewall.set_family_any_short`,
  `packages.details_words.none`), and the checker's shared one in
  `check` (`check.not_in_row_parent`). Decided on the way: the owut
  question's "(Now …)", listed twice (`to` confirm and warning), is
  confirm, as the flash question's `image_now` (it informs);
  `views.routing.not_shown_the_neighbour_table` is gone into
  `neighbours_need_grant`, the whole sentence with `{group}` (state);
  `reply.not_a_list` into `field_not_a_list` and `field_a_list`; the
  firmware board's model is `''` when the board names none, worded
  `device_unknown` where it's shown. English that changed: the
  terminal's key hints read “(enter remove…)” and “(N generate)” (the
  key_action format), a package's “… 1 earlier line” is singular. None
  left as keep words or data, none over the budget.
  `scripts/check-kinds.ts` checks them (`LEAK_IDS`: each leak's ids with
  its kind and its English, a placeholder matching its sample;
  `LEAK_KEYHINT` for the two key hints). The first load: 149 977 bytes.
- **Phase 5, the package definitions (2026-12-07):** the format as
  decided: a text may be `{ text, key, kind }`, or (in `help`, `note`,
  `intro`, a block's, list's or children's `empty`, `confirm`, a text
  block's `text`, `readOnlyNote`) an array of 1 to 4 such parts joined
  by `sentences()`. The checker (`text()`, `core/src/ext-check.ts`)
  takes each place's default from `defaults` (`PLACE`: a check's
  message by its `level`, an item's or a column's `empty` a value),
  leaves out an unknown kind as anything unknown, notes each part with
  its kind, and leaves out a hideable one the user hides (`aside()`)
  where it checks it, so both clients follow the switches (a check
  again on `setAsides`, as on `setLocale`); a label, a title, a choice,
  a value and a check's message never hide. The clients draw nothing
  for a text block or a card's text left empty. `readOnlyNote` is
  joined to the section's help by `sentences()`, so it stays when the
  help is hidden. `sewr-ext-check` warns on a kind the place has
  anyway, an aside alone in a protected place, parts that are one and
  a key shared by parts of different kinds. The schema has `textKind`
  and the parts (`textParts*`, `linesParts*`). All 21 `changes` (the
  `pbr` note, a state, among them) are in the shipped definitions,
  each part with a key of its own and the split's old key gone; the
  "Phone" placeholder is `{ text, key }`, an example (a form field's
  placeholder may now be words). Decided on the way: the parts of the
  four splits whose English joined two sentences with “:” or “;” end
  with “.” (`how_often_the_counts_in_memory`, the two empties,
  `restart_pbr…`); redundant kinds warned only on a whole text, not on
  a part. The six packages conflict with `!sewr-web (<0.3.1)`, the next
  sewr-web (its version not yet raised). `scripts/check-kinds.ts`
  checks them (phase 5: each change against what the checker notes of
  the shipped files). The first load: 149 977 bytes (the checker isn't
  in it).
- Still to do: the API reference's sewr-backup summary ("settings
  backup", generated from the package's own text). Not in the review's
  leaks but like them: some `unknown()` reasons in `plugin-page.ts`
  (lines 704, 1045-1046, 1263, 1277, 1280, 1917, 1968, 2095-2097,
  2577) are still English outside `t()`.

## Files (this folder)

| File | What |
|---|---|
| `rubric.md`, `rubric-extd.md` | The rules each review followed, with every decision (owner's and settled on the way) |
| `changes.json` | 1,897 proposed changes, each with `id`, `en`, `now`, `to`, `action`, `how`, `why`, `confidence` |
| `rules.json` | 11 extractor rules, 7 extractor fixes, dropped rules, conflicts settled, counts |
| `glossary.md` / `.json` | 236 terms with meanings, 522 keep words by category |
| `batches/*.json` | Each batch's raw result, with its notes |
| `batches/extd.json` | Definitions: the default kind per field, 21 exceptions, the format proposal |
| `kinds-before.json` | Each id's kind before phase 2, for `scripts/check-kinds.ts` |
| `scripts/` | `check-kinds.ts`: the kinds now against the changes. The rules check: `feat.ts` reads each `t()` place's surroundings from the syntax trees (its output, `feat.json`, isn't kept: run it again), `ev.py` and `make_rules.py` rebuild today's `kindAt` and the new rules, `final.py` the counts |

Paths in the batch results are relative to the repository root. The inputs
(the catalogue with each id's places, the batches) come from
`catalogue()` in `ui/web/dev/i18n.ts` and aren't kept.

## What changes

| Action | Count | To |
|---|---|---|
| Protected kind the extractor misses | 1,721 | error 900, warning 419, state 322, confirm 69, back to text 11 |
| Becomes an aside (new id + wrapper) | 54 | explain 28, hint 13, example 8, advice 5 |
| Split into parts (`sentences()`) | 32 | mostly explain + warning, state + warning |
| One id used as two kinds (`split-id`) | 6 | e.g. `common.cancel` → `sewr.web.confirm.cancel` in question boxes |
| Leak: English not through `t()` | 81 | labels, "e.g." placeholders, 3 validator errors in `wireless.ts` |
| Help that should never hide (`unhide`) | 1 | "Off: root can't sign in over SSH…" |
| Literal default, out of `t()` | 2 | certificate "Somewhere", "Unknown" |

229 are low confidence. Almost all of those are a choice between two protected
kinds (state or warning), so whichever way they go, nothing a user needs is
hidden.

## How protected kinds get found

**11 rules** in the extractor (`kindAt`, `ui/web/dev/i18n.ts`) cover 1,173 of
the changes. The other 535 use the new no-op marker `protect(kind, t(…))`
(`core/src/locale.ts`). The rules were tested on a rebuild of today's
extractor, which reproduces every current kind exactly (0 differences over
4,966 places), against every place each rule matches.

- `new-error`: `new …Error(…)`, `UpgradeRefused` → error (284)
- `error-name`: names ending in Error, Errors, ErrorText, Refusal, RefusedText, Problems, `*_ERRORS`, `*_ASKED_CHANGED` → error (219)
- `validator`: `Validator` types, `validate*` → error (104)
- `form-check`: `check*` functions, `check`/`checkRemove` properties → error (95)
- `form-warning`: `hint*`/`*Hint`, `removeNote`, `heldHint`, `RISK`, a Field's `note` → warning (73)
- `state-name`: `NO_*`, `NOTHING_*`, `no*Text`, `READ_ONLY`, `*Withheld`, `*Blocked` → state (48)
- `state-slot`: `Lock`, `ApplyMessage`, `locked`, `add.note` → state (32)
- `outcome-shape`: text beside a literal `ok`, `tone`, `severity`, `refused`, … → by the sibling (147)
- `question-shape`: objects with `ask`, `onYes`, `SaveQuestion` → confirm, detail warning (102)
- `call-arg`: text passed to `failed`, `setProblem`, `unknown`, `conflicts.push` → error (43)
- `jsx-place`: question boxes, literal classes and `data-state` values (23)

An `aside()` or `protect()` always wins over a rule. Dropped because they
misfiled: `*Outcome` (successes), `*Warning` (swept buttons), the terminal's
`<Text color>` (the DEMO badge).

**Extractor fixes:** read class and role only when literal (not `n.warn ? …`);
`data-state` by its value (`disabled` gives nothing); a button or link stops a
box's kind sweeping in; `note` only on a Field; tables of words keyed by data
are skipped; `protect()` read like `aside()`.

**One rename:** `NO_SSID` ("(no SSID)" is a value, not a state).

## Package definitions

Each field gets a default kind, so most definitions need no change: `help`,
`intro`, a block's `note` explain; `empty` on a block, `done`, `unavailable`,
`readOnlyNote` state; `exit.N` and an error check error; a hint check warning;
`confirm` confirm; `placeholder` example; labels, titles, choices text.

21 texts differ from their field's default (14 of them splits: helps that warn,
confirms naming a risk). The proposed format: a text may be
`{ "text", "key", "kind" }`, or an array of such parts for a split, joined by
`sentences()`. Older clients drop a definition with an unknown key, so using
`kind` needs a version floor; `sewr-ext-check` would refuse unknown kinds and
warn on redundant or unsafe ones. **Decided (2026-12-07): this format.** The
alternative (the kind in the key, as core's ids do) needed no floor but
couldn't express a split.

## Bugs and side findings

- **Fixed (996fdc1): comparisons against English.** `web/src/screens/admin.tsx:287-288` and
  `tui/src/admin.tsx:188` test translated labels against `'File'` and
  `'Valid'`. In any other language the certificate's path loses its mono style
  and its time-left warning disappears.
- **Fixed (phase 5): `readOnlyNote` joined into help** (`core/src/plugin-page.ts:2649`): once
  help is hideable, hiding explanations would hide that a section is
  read-only.
- **`toLowerCase()` on translated labels** (`tui/src/admin-extras.tsx:97`,
  `items.tsx:507`): wrong for German nouns. An English `". "` join in
  `tui/src/plugin-page.tsx:569`. **Fixed (5503b78)**: the `". "` joins
  (that one, a list field's help in both clients' panels, through core's
  `panelFieldHelp`, and the firmware's failed checks and force sentence)
  are `sentences()`.
- **Fixed (7fc4df9): the firewall's policies lower-cased** in every
  language (`core/src/firewall.ts` `policyLabel`): `inSentence` now.
- **Fixed (e214442): sentences split over two ids** a translator can't
  reorder: the clients, graphs and routing explanations are one message
  each, and `web/changes.tsx`'s question around `<strong>` is one message
  drawn with `around()`. The routing page's "not shown" note was made whole
  earlier, and the firmware sentence over three ids is joined by
  `sentences()` (5503b78).
- **Fixed (ebd9082): messages duplicated** between the web and the terminal
  (Keep the changes, Undo now, Apply anyway…, No package action yet, the
  firmware page's load errors with `{error}`, the unchecked apply's note,
  Restarting, a key's options): one `sewr.core.*` message each. The
  terminal's backup path says `LOCAL_PATH_SAVED`, and its `LoadFailed` joins
  "(r to retry)" through `retryText`. Left: "Changes applied from another
  session" (the web's has the countdown, the terminal's is a question: a
  select puts the first load at 150,153, over its budget) and `ext_newer`
  (worded per client on purpose).
- **Fixed (3247461): the checker's `unknown()` reasons in plain English**
  (`plugin-page.ts`, `status-slot.ts`, `proto-slot.ts`, `device-slot.ts`)
  go through `t()`, as its other messages for package authors do.
- **Fixed (2f6a382): router notices' tests on real timers**
  (`core/test/router-notices.test.ts`, `unconfirmed.test.ts`) failed now
  and then under load; they advance `mock.timers` now.
- The web draws strong HTTP-authentication warnings in the error style.

## Decisions (2026-12-07)

- **The definitions' kind format:** `{ text, key, kind }`, with a version floor.
- **"addition"**, not "contribution", for what a definition adds to a screen.
  The messages that say "contribution" are reworded with the rest; the
  glossary's entry is "addition".
- **"settings backup"**, not "configuration backup", for the backup .tar.gz.
  31 messages and the API reference's firmware calls say it already; the
  three that don't (`backup.too_big_for_a_configuration`,
  `firmware.this_looks_like_a_configuration`,
  `views.firmware.backup_elsewhere`) are in `changes.json` as `reword`, and
  the API reference's sewr-backup summary (`docs/api-reference.md:636`,
  generated: change its source) follows.
