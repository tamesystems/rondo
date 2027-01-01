---
'@tamesystems/jde-orchestrator': minor
'@tamesystems/jde': minor
---

Add the read-only `@tamesystems/jde-orchestrator/studio/read` entrypoint, mirrored at `@tamesystems/jde/orchestrator/studio/read`, with no write or execute exports. Add an optional `strictIdentity` check to `createStudioReadClient` that refuses a read before dispatch unless the observed environment and optional role match.
