# Package definitions (ext.d): kinds and special words

Read `rubric.md` first. Its kinds, special words and edge-case decisions all
apply. This file adds what differs for package definitions.

Package definitions (`packages/*/root/usr/share/sewr/ext.d/*.json`) have no
kinds yet: a definition's `help` shows whatever the user's switches say. Texts
are `"…"` or `{ "text": "…", "key": "ID.…" }`. The schema is
`ui/core/src/ext.ts` (`checkDefinition`) and the published schema the build
makes (`tools/ext-schema.ts`). `docs/i18n.md`, "Step 10 (d) as built",
explains the keys.

## Input

`batches/extd.json`: `{ id, kind: "none", en, at }`. `id` is the text's
key, or empty for the few without one. `at` is `"<file> <place>"`, where the
place is the checker's path to the text (`actions.start.done`,
`blocks[2].fields[0].help`). Read the definition, and the client code that
shows that field (the extension blocks under `ui/core/src` and how the web and
the terminal render them), to judge.

## What to produce

1. **A default kind per field name** (`help`, `note`, `empty`, `done`,
   `confirm`, `intro`, `prefix`, `placeholder`, `message`, `unavailable`,
   `readOnlyNote`, `fallback`, …). The client would apply it with no change
   to any definition. Base it on how the client shows the field, and say
   where (`file:line`).
2. **The exceptions**: each place whose text isn't its field's default kind,
   in the `changes` array, with `now` set to the field's default and `to` set
   to what it should be. A `help` that warns, for example, or a `help` that
   mixes an explanation and a warning (`split`).
3. **How a definition should say an exception.** Propose the smallest form
   that fits the schema as it is: for example `{ "text", "key", "kind" }`, or
   a split into two fields. Say what the checker (`ext.ts`) and
   `sewr-ext-check` would need to accept and check it. This is a proposal
   for the owner: don't decide it.

The special words, `leak` (English in a definition that isn't a text the
checker notes) and the other actions are as in `rubric.md`.

## Output

`out/extd.json`, in the shape `rubric.md` gives, plus two keys:

```json
"defaults": [{ "field": "help", "kind": "explain", "shown": "file:line", "why": "..." }],
"format": "the proposal for 3, in a few lines"
```
