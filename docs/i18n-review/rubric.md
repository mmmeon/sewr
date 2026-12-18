# Text review: kinds and special words

The second full pass over sewr's message catalogue. The first pass (step 10 (e),
`docs/i18n.md`, "Kinds of text") gave every message a kind, but 84% ended up as
plain `text` by default. The review looks for messages that were missed or
misfiled, and for special words.

Read `docs/i18n.md` lines 602-720 ("Kinds of text") and the header comment of
`ui/web/dev/i18n.ts` before starting. They define the scheme. This file adds
the decisions for edge cases.

## Input

A batch file: a JSON array of `{ id, kind, en, at }`. `kind` is what the
extractor recorded now. `at` lists the `file:line` places that use the id. Read
the code at those places: a kind depends on the place a message is shown in,
not only on its words.

## 1. Kind: what the whole message is for

| Kind | Hideable | It is |
|---|---|---|
| `explain` | yes | says what something is or does: a field's help, a page's or section's note |
| `hint` | yes | how to use the UI: key hints, "type to search", the syntax a field accepts, when given as help (not as an error) |
| `example` | yes | a sample value on its own: "e.g. WAN", a placeholder showing a sample |
| `advice` | yes | what the user may want to do, not a risk: "Update the lists after a change." |
| `warning` | never | a risk: can't be undone, loses data, cuts sewr or the router's API off, a rollback |
| `error` | never | something failed or was refused, including a validator's message about a value |
| `state` | never | what is true now: empty, none yet, loading, saving, not allowed, read-only, a value's current status |
| `confirm` | never | a question, or a confirmation's keys and buttons |
| `text` | never | labels, titles, buttons, column heads, choice labels, values |

Decisions for edge cases:

- **Validator messages are `error`**, including a format description or an
  example inside them ("Not an IPv4 address (e.g. 192.168.1.1)"). The example
  helps fix the error, so it stays part of it. Don't propose a split.
- **Choice labels and option names are `text`**, even when they read like a
  state ("No port forwarding" as an SSH key option, "None" as a choice).
- **A help sentence that is really a warning** (it says something cuts off
  access, is irreversible, or rolls back) is `warning`, not `explain`. If it
  both explains and warns, propose a split.
- **"Recommended" or "you may want to" next to a risk**: if ignoring it loses
  something (a backup before a reset), it's a `warning`. Otherwise it's
  `advice`.
- **A select over the client** (`{client, select, web {...} other {...}}`)
  takes the kind of its branches. Every branch must be the same kind.
- **A save-blocking check is `error`** even when it reads like a warning or
  advice ("…Turn it off."), because it stops Save.
- **"Left to LuCI" notes are `explain`**: what sewr doesn't cover, which a
  user who hides explanations already knows.
- **Row summaries are `text`** ("off", "no root", "keys only" joined into a
  row's line). They are values. `state` is kept for the situation: empty,
  loading, not allowed, read-only, saving.
- **A placeholder is one of two things.** If it describes the value used
  when the field is empty ("OpenWrt and a random number"), it is `text`. If
  it is the literal default the router writes ("Somewhere", "Unknown" in a
  certificate's subject), it must not be translated: list it under
  `words` as `keep`, add a change with action `literal` (take it out of
  `t()`), and say where the router's default is set. Only a sample the user
  might copy is `example`.
- **Never hide what is needed to act safely.** When unsure between a
  hideable kind and a protected one, pick the protected one and mark it
  `low` confidence.

## 2. Action: how the change would be made

How a change is made depends on the kind, so each proposal names an action:

- `rekind-aside`: the message should be a hideable kind (explain, hint, example,
  advice). The change is a new id (the kind is the segment before the
  last) plus a wrapper at each place: `aside(kind, …)`, `keyHint`, or
  `data-aside`. Give the new id.
- `rekind-protected`: the message should be warning, error, state or confirm.
  Protected kinds are found from the place, so say what at the place should
  carry it. Either the call site changes (a property name, a class, a wrapper
  the extractor knows), or the extractor needs a new rule. For a rule, name
  the pattern: for example "messages returned by functions named `*Error`
  in `core/src/validate.ts`". Group messages that one rule would fix and
  write the rule once.
- `split`: the message mixes a hideable part and a protected part. Give each
  part's English and kind; they are joined by `sentences(…)`.
- `unhide`: it's currently a hideable kind but shouldn't be.
- `literal`: a literal value the router uses, wrongly put through `t()`.
- `leak`: English near the batch's places that isn't put through `t()` at all
  (labels, "e.g." placeholders). It has no id: put `file:line` in `id` and the
  kind it should have in `to`.

Settled after the firewall batch:

- **Fragments assembled into a protected message** outside its params ("The
  forwarding {from} → {to}" built into a check's error) stay `text`. If a rule
  would sweep one into the protected kind, that's harmless: don't list it.
- **The property `note`** (a `Field.note`) is a warning, because `form.ts`
  shows it among the field's warnings. This is already a rule.
- **An aside mixing explanation and syntax** isn't split, since both are
  hideable. Only an aside that is purely syntax becomes `hint`.
- **A text passed to a helper as a plain argument** (`classSection(…, t(…))`)
  has nothing at its place to give the kind. Use `protect(kind, …)` or
  `aside(kind, …)` at the call, not a change to the helper's signature.
- **Where the place and the wording disagree** between two protected kinds (a
  state shown in the warning slot), the place wins: it's what the user
  sees. If the slot itself looks wrong, say so in `notes`.
- **Mode and value words shown as values** (odhcpd's "relay", "hybrid") are
  `keep` words when they are the uci value itself, and `text` when they
  describe it.
- **Success messages** ("Saved", "Removed …", drawn `data-state="ok"`) are
  `state`.
- **A question's detail is `confirm`** when it informs or reassures; it is a
  `warning` only when it names a risk.
- **A success that carries a warning** (staged, but a rollback may undo it)
  is a `split`.
- **A protected kind that is really a label** goes back to `text`: use
  `rekind-protected` with `to: "text"`.
- **Comparisons against English**: code that tests a translated label
  against an English string (`label === 'File'`) is a bug. Note it in
  `notes` with its `file:line`.
- **Judge each message by itself first, then by the rules.** Some name rules
  catch the wrong messages (`note` catches states and asides in the views;
  `check*` catches `checkView`; `bad: true` catches notices the web draws as
  warnings). When a rule would misfile a message in your batch, give the
  message's right kind in `changes` with `how: "protect(<kind>)"` and say which
  rule over-reaches in `notes`. The rules are narrowed when the batches are
  merged.
- **Choice labels that carry a judgement** ("WPA3 (strong security)") stay
  `text`.
- **Rules from the network batch:** a string returned by `parent.add`, or a
  section's `add.note`, is `state` (shown muted in place of the Add button);
  this wins over the `note` rule. A property `heldHint` is a warning.
- **The changes bar's countdown lines** ("puts the old settings back in
  {seconds}") are `state`: the rollback was already warned about before
  applying.
- **Rules from the views-system batch** (reuse them): `text` beside
  `ok: false` is an error, beside `ok: true` a state; functions `*ErrorText`
  are errors; in an object with `ask`, `label` is confirm and `detail` per the
  rule above; `text` beside `warn`/`notice`/`tone`/`bad` takes that tone;
  `NO_*`, `no*Text`, `*_READ_ONLY` are state; `*_ASKED_CHANGED` is error;
  text passed to `failed` is error; a property ending in `Error` is error.
- **Rules from the DHCP batch:** the property or function `removeNote` is a
  warning; the property `checkRemove` is an error.
- **Rules from the firewall batch:** a `t()` in a function named `check*` is
  an error, in `hint*` a warning, and in one returning `Lock` a state; one
  typed `: Validator` or returning `Validator` is an error. Reuse them. If one
  of these name rules would wrongly catch a function in your batch (a
  `check*` that isn't a form check), say so in `notes`.

Core has no wrapper for the protected kinds, so a message a function returns
can't be classified from where it's shown. Two fixes are decided:

- **Extractor rules for broad patterns.** For example: `t(…)` inside
  `new …Error(…)` or inside a function named `*Error`/`*Errors` is an error;
  a `Validator` or a `validate:` is an error; the properties `check` (error)
  and `locked` (state). These rules are already proposed (see the
  admin-system batch). Reuse them, and propose a new rule only for a new
  pattern.
- **A marker for one-offs: `protect(kind, t(…))`** in core
  (`core/src/locale.ts`). It does nothing at runtime, and the extractor reads
  it like `aside()`. Use it for the protected half of a
  `sentences(aside, t)` split, and for a protected message no rule finds.
  The `how` is then `protect(<kind>)`.

Don't list messages whose kind is already right.

## 3. Special words

Tag words a translator must handle in a fixed way. There are two classes:

- `keep`: stays as written in every language. Product and project names
  (OpenWrt, LuCI, sewr), daemons and tools (uhttpd, dnsmasq, odhcpd, rpcd,
  ubus, apk, nft), protocol and standard acronyms (DHCP, SSH, MAC, BSSID,
  CIDR), units (KiB, ms), uci option and section names, file paths, and
  literal values the user types.
- `term`: a domain word that must be translated the same way everywhere,
  with a precise meaning in sewr or OpenWrt: zone, interface, device,
  bridge, lease, staged, apply, rollback, notice, add-on, and so on. Give
  the meaning in a few words, so a glossary entry can be written. Note where
  sewr's meaning differs from the everyday one, or from LuCI's.

List each word once per batch, with up to three example ids. Don't list
ordinary words.

## Output

Write one JSON file, with this shape:

```json
{
  "batch": "<name>",
  "changes": [
    { "id": "...", "en": "...", "now": "text", "to": "error",
      "action": "rekind-protected", "how": "call site | rule: <pattern> | new id: <id>",
      "split": [{ "en": "...", "kind": "..." }],
      "why": "one line", "confidence": "high|low" }
  ],
  "rules": [
    { "pattern": "...", "kind": "...", "ids": ["..."], "where": "file:line of the extractor or call sites" }
  ],
  "words": [
    { "word": "...", "class": "keep|term", "meaning": "for term only", "ids": ["..."] }
  ],
  "notes": ["anything about the rubric itself that didn't fit, or a case it doesn't decide"]
}
```

Leave out `split` when it doesn't apply. Messages covered by an entry in
`rules` also appear in `changes`, with `how: "rule: <pattern>"`.

Edit nothing in the repo: this is a review.

## Settled after the core-a batch

- **The marker is `protect(kind, t(…))`**, not `said`: `said` is already a
  local name in `backup.ts` and `views/plugin-page.ts`.
- **A message used as two kinds** (the same id an error in one place and a
  label in another) gets the action `split-id`: give the new id for the
  place that changes, and which places move to it.
- **Buttons are `text`**, whatever box they sit in (Retry and Reload in an
  error box, Leave in a warning box). A confirmation's keys are `confirm`
  (keep the changes, undo now, apply anyway, a question's yes and no). When
  a box's kind would sweep a button in, say so in `notes`: that rule needs
  narrowing.
- **A question is `confirm`** even when drawn in a warning or error box. Its
  detail follows the rule above (`warning` only when it names a risk).
- **Muted apply notes** that say what applying will do are `state`.
- **Rules from the core-a batch:** `text` beside a `severity` property is a
  warning; `t()` in `*Withheld` functions is state; in `validate*` an error;
  `UpgradeRefused` counts as an `…Error` class. The `empty` state property
  over-reaches (`backup.invalid.empty` isn't a state); the `note` rule
  misfiles the drift `note` (drawn `role=status`).

## Settled after the core-b batch

- **Titles of info notices** are `state`.
- **A notice's detail that says how to fix what it warns about** is `advice`:
  the warning itself stays shown.
- **A refused question's detail** is `error`.
- **Kinds decided at run time** (an outcome drawn by `data-state`): each `t()`
  call is judged by itself; a failure's wording is `error`, a success's
  `state`, a running job's `state`.
- **Over-reach found:** `tone: 'bad'` catches risks (root password,
  initramfs notices), which are warnings; the `note` rule hits
  `note: aside('explain', …)` in `views/routing.ts`. An `aside()` always wins
  over a place rule.
