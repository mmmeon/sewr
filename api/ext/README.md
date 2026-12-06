# Definitions: format 2

`format-2.json` is the JSON Schema (draft 2020-12, the subset in
[../README.md](../README.md#schemas-the-subset-used)) of one definition
file, `/usr/share/sewr/ext.d/NAME.json`. The format itself is specified in
[docs/extensions.md](../../docs/extensions.md).

The file is generated: `node ui/tools/ext-schema.ts` (`pnpm build:api`)
writes it from the names, sets and limits of the checker the clients run
(`ui/core/src/ext.ts` and what it imports), and
`ui/core/test/ext-schema.test.ts` fails when it isn't current. Don't edit
it by hand.

## The schema and the checker

The checker decides; the schema is a description of it for editors and
other tools. They differ in two ways:

- **The schema is closed.** Valid means today's clients accept the
  definition and show all of it (unless a guard is absent or another
  package has the key first). The checker refuses a definition for a
  fault, but only leaves out a contribution that has something it doesn't
  know (an unknown slot, widget, key or value), since a newer client may.
  The schema calls both invalid. It also calls an unknown name invalid in
  a shared entry nothing uses, which the checker ignores.
- **The checker refuses more.** Some rules relate one part of a
  definition to another, or need more than a pattern: that a name in
  `when` or `then` is a guard or source the definition has, that a source
  reads, that `then` never goes round, that form values go only to the
  definition's own `ID-sewr` object. The schema's `x-checker-only` lists
  them. A definition can be valid against the schema and still be
  refused.

Most limits come from the checker's own tables. Those it writes where it
checks are copied into the generator (`INLINE` in `ui/tools/ext-schema.ts`)
and held to the checker by samples at the limit and past it: help, a
button's confirm, done and unavailable, and a section's `readOnlyNote`
400 characters; `empty` 200; a block's `note` 600; a check's `message`
200; a value's `prefix` 8; a tsv source's `columns` 32; a label map's
keys 64 characters; `where` 4 fields of 16 values; `depends` 32 values an
option; a file path 256; `poll` 3 to 3600 s; `busyWhile.maxSeconds` 60 to
86400; a table's `limit` 500; `order` 0 to 99; a chart's `span` 60 s to
ten years; a rowTitle option's `max` 64; numbers within ±1e9; one child
list a protocol.

Lengths are counted in UTF-16 code units, as the clients count them; a
validator that counts code points accepts a little more for text outside
the Basic Multilingual Plane.

## Checking a package

`ui/tools/sewr-ext-check.ts` runs both, the checker and the schema, and
the ACL group rule (see [CONTRIBUTING.md](../../CONTRIBUTING.md)):

```sh
node ui/tools/sewr-ext-check.ts packages/sewr-def-veth
```
