---
'@tamesystems/durable-effects': patch
---

Bind reconciliation and attestation to the inspected attempt and preserve unresolved records when read-back is cancelled. Reject invalid attestation verdicts and report `released: false` when attestation leaves a terminal receipt in the journal.
