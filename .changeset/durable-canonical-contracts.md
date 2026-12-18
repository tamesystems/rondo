---
'@tamesystems/durable-effects': patch
---

Serialize integer-like object keys in UTF-16 order. Digests over objects whose numeric key order differs will change. Count omitted properties against the wire traversal limit, freeze descendants through cycles and shallow-frozen parents, and block claims against fault-injected records. Document the KV adapters and the ownership identity required for recovery.
