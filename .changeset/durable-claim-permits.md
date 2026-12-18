---
'@tamesystems/durable-effects': minor
---

Enforce single-use dispatch permits and exclusive in-process ownership. Bind fence identifiers to the persisted claim, report malformed ownership identifiers as checkpoint errors, and treat unavailable lock probes consistently. ClaimedAttempt now carries a type-only brand.
