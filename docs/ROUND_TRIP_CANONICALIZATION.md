# Round-trip canonicalization and orchestration diffs

This page says which differences `@tamesystems/jde-orchestrator` treats as the same document, which
it reports, and what a reported path means. The code is `parseOrchestrationMetadata`,
`serializeOrchestrationMetadata` and `diffOrchestrationDocuments` in
[`graph-ir.ts`](../packages/jde-orchestrator/src/graph-ir.ts). The tests are in
[`orchestrator-roundtrip.test.ts`](../packages/jde-orchestrator/src/orchestrator-roundtrip.test.ts).

Parsing and serializing a document without edits returns the same JSON value, including unknown
fields, unusual spellings and key order. `diffWireTrees(original, serialized)` is empty. The package
works on parsed JSON, so it never sees the whitespace of the original text.

## Classes of difference

| Class | What differs                                                    | Reported                     | Review                           |
| ----- | --------------------------------------------------------------- | ---------------------------- | -------------------------------- |
| **A** | Nothing in the JSON value except object key order               | No                           | None                             |
| **B** | Only the typed view, which reads several spellings as one value | No, until the field is saved | None for a document without edits |
| **C** | JSON that this package keeps but doesn't interpret              | Yes, by its native path      | Check what the field does        |
| **D** | The contract, the mappings or the steps                         | Yes, by its semantic path    | Required                         |

Classes A and B are intentional canonicalization. Classes C and D are real edits. The diff doesn't
label entries with a class. Paths that start with `wire.` or contain `.wire.` are usually class C,
as are vendor fields inside a named row such as `inputs.OrderNo.jdeDD`. One alias-selection
exception matters for review: when a document carries both `orchestrationSteps: []` and a populated
`steps` array, removing the empty `orchestrationSteps` key reports `removed wire.orchestrationSteps`
even though that change switches the active steps array (and can change execution risk).

### Class A: same value

- Object keys are sorted before comparison. Equivalent documents give the same entries in the same
  order. Array order is significant.
- `sourceFingerprint` also ignores key order.

### Class B: same value in the typed view

The typed view reads these forms, and an unedited document keeps its own spelling:

- `required` as `true`, `false`, `"true"` or `"false"`. Any other value reads as not set.
- A numeric `defaultValue`, which the view shows as text.
- Data types such as `Date - MM/dd/yyyy`, which the view shows as `Date`.
- The three transformation spellings: `input` to `output`, `mapFrom` to `input` and `value` to
  `input`.
- Array keys. The first spelling that holds an array is used: `inputTypes` before `inputs`, `outputs`
  before `outputMappings`, and `orchestrationSteps` before `steps`. An empty array counts. The other
  array is kept as it is, and its edits appear under `wire.<key>`.
- Steps without an ID. The view gives them a display ID, which isn't written.
- Name, description, product code and category supplied by the catalog. They are display context and
  aren't written into the metadata.

Editing `required`, a default value or a data type writes the typed value. For example, making an
input with `"required": "false"` required writes `true`. Edited transformations and lists keep the
spelling they already use. The diff compares what would be written, so a change of
spelling between two documents is still reported. `"true"` to `true` gives
`changed inputs.<name>.required`.

### Class D: changes that need review

| Path                                                               | Meaning                                              |
| ------------------------------------------------------------------ | ---------------------------------------------------- |
| `inputs.<name>`                                                    | An input was added, removed or reordered             |
| `inputs.<name>.required`                                           | Callers must, or no longer must, send the input      |
| `inputs.<name>.<field>`                                            | The type, default, format or a nested value changed  |
| `outputs.<name>`                                                   | A returned value was added, removed or reordered     |
| `outputs.<name>.<field>`                                           | The source, alias or type of a returned value        |
| `inputsToOutputMappings.<name>`                                    | An input returned as an output                       |
| `variablesToOutputMappings.<name>`                                 | A variable returned as an output                     |
| `systemValuesToOutputMappings.<name>`                              | A system value returned as an output                 |
| `steps.<id>`                                                       | A step was added, removed or reordered               |
| `steps.<id>.<field>`                                               | A step setting changed                               |
| `steps.<id>.true.<id>`, `steps.<id>.false.<id>`                    | A step in a rule branch, with the same fields below  |
| `steps.<id>.transformations[<index>]`                              | An input mapping, compared by position               |
| `steps.<id>.outputMappings.outputMappings.<name>`                  | A returned step value                                |
| `steps.<id>.outputMappings.ruleOutputMapping.<name>`               | A returned rule result                               |
| `steps.<id>.outputMappings.formOutputMappings[<index>].…`          | A returned form value, below `outputMappings.<name>` |
| `steps.<id>.outputMappings.formOutputMappings[<index>].gridOutputMappings[<index>].…` | A returned grid column, below `outputMappings.<name>` |

If a step stores `outputMappings` as an array, its rows are `steps.<id>.outputMappings.<name>`.

`added`, `removed` and `reordered` describe rows, including whole input mappings. A field inside a
row that exists on both sides is always `changed`, even if the field itself is new or gone. In that
case `before` or `after` is not set.

Three cases need care:

- **An omitted `required` flag.** Omitted means optional. When the change makes the input required or
  optional, the omitted side reads `false`. Going from omitted to `false` leaves that side unset.
- **An empty rule output.** Studio writes `ruleOutputMapping: {}` when a rule returns nothing. The
  diff treats it as no rows. Clearing a mapping gives
  `removed steps.<id>.outputMappings.ruleOutputMapping.<name>`. A record without a name is reported
  field by field.
- **Rows without usable names.** If a list has an unnamed or duplicate row, the diff compares that
  list by position. Root lists then use `wire.<key>[<index>]`.

`.true` and `.false` after a step ID always mean a rule branch. A vendor field on a step named
`true`, `false` or `wire` (in any letter case, such as `True` or `WIRE`) is reported at
`steps.<id>.wire.<field>`. Names containing dots, brackets or spaces are JSON-quoted in brackets
(for example `inputs["Host.required"]` or `inputs["Lines.array[0]"].type`) so they never collide
with nested field or branch paths.

## Values in `before` and `after`

- Strings are shown as they are. Other values are shown as JSON with sorted keys.
- Values aren't shortened in `diffOrchestrationDocuments` (including `meta.name` and
  `meta.description`), so two long values that differ only at the end stay distinct and header
  deduplication in environment comparison compares the full original values before formatting.
- If a string and a value of another type would read the same, the string is quoted. `"5"` to `5` is
  shown as `"5"` and `5`.

## Overlay policies

An overlay policy marks expected differences between environments. Its patterns are regular
expressions that ignore case and match anywhere unless you anchor them.

- **`pathPattern` matches the formatted path text.** Row names containing dots, brackets or spaces
  are bracket-quoted (`inputs["Host.required"]`, `steps["p.true.c"]`), so they stay distinct from
  nested fields (`inputs.Host.required`) and branches (`steps.p.true.c`). Rules targeting punctuated
  names must match the bracket-quoted segment.
- **A pattern for a whole row no longer covers its fields.** `^inputs\.Host$` matches the row when it
  is added, removed or reordered, but not `inputs.Host.defaultValue`. Such a rule reports the field
  change as unexpected drift until you name the field.
- **A pattern without an end anchor covers everything below it.** `^steps\.p\.true\.` covers every
  step in the true branch of `p`. It doesn't cover the vendor field at `steps.p.wire.true`.
- **`sourceValuePattern` matches `before`, and `targetValuePattern` matches `after`.** In an
  environment comparison, `before` is the value in the target environment, and `after` is the value in
  the source environment being promoted. This is the reverse of what the pattern names suggest.
- **Value patterns see the formatted text described above.** A side that isn't set is matched as `""`,
  including the two quote marks.
