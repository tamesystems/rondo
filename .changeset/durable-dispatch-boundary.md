---
'@tamesystems/durable-effects': patch
---

Keep dispatch bound to its original journal and scope. Revoke transport permits before classifying dispatch failures, reject failed admission before handoff, and return the pending checkpoint when dispatch evidence or settlement preparation fails.
