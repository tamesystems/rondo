---
'@tamesystems/durable-effects': patch
---

Require best-effort mutation opt-in for in-memory Node SQLite journals. Verify strict durability on each requested IndexedDB write transaction. Check SQLite claims and settlements against the stored row before commit, and include embedded NUL characters in SQLite prefix matching.
