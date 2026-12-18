---
'@tamesystems/durable-effects': patch
---

Use one backing store per KV operation and report unavailable storage on reads and listings. Reserve the catalog key and serialize catalog updates before persisting new rows. Minimal stores list records through the catalog and report malformed catalogs as storage errors.
