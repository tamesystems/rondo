---
'@tamesystems/durable-effects': patch
---

Keep drafts pending when dispatch evidence conflicts or is inherited, a submission returns an unrecognized outcome, or a rollback predicate throws. Return the original dispatch error when the predicate throws.
