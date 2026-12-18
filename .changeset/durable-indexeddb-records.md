---
'@tamesystems/durable-effects': patch
---

Isolate IndexedDB journal namespaces with distinct keys for every namespace and scope pair. Quarantine non-string records, explicitly refuse missing object stores, and close connections delivered after a blocked open.
