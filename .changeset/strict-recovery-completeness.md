---
'@tamesystems/jde-wire': minor
'@tamesystems/jde-ais': minor
'@tamesystems/jde': minor
---

Add strict completeness for recovery reads. `extractJdeGridRows` accepts `completeness: 'strict'`, and `createStrictRecoveryGridReconciler` applies it. An empty grid then proves a write is absent only when it states `moreRecords: false` and a matching `summary.records`, with no pagination cursor. `createCorrelationRowMatcher` ties a write to one row by its correlation key and reports duplicate, missing or contradictory keys as unknown with a structured `ambiguity`.
