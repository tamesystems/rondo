---
'@tamesystems/durable-effects': patch
---

Reject stale revisions, invalid checkpoint metadata, and evidence that changes during JSON encoding. Quarantine malformed records during recovery and check a bounded digest of the full damaged entry before discard.
