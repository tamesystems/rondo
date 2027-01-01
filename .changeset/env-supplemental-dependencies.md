---
'@tamesystems/jde-orchestrator': minor
'@tamesystems/jde': minor
---

Allow verified source dependencies in environment comparisons and report the applied edges with provenance. Only a complete set matching the source fingerprint and all metadata references (including root schedules, notification rules/watchlists/input orchestrations, typed step error handlers, and bound connector/schedule targets; refusing opaque LEX/whileLoop/whileActions/root-handler/display-name-only/cross-family metadata) can replace missing forward coverage. Reverse-only metadata derivation also now fails closed on Logic Extensions (`LEX`), orchestrations referencing them, conflicting step or handler aliases, untyped or opaque handlers, unbound schedules (such as `cronString`-only schedules without `orchestrationName`), and leaf or component records carrying unexpected dependency-edge fields.
