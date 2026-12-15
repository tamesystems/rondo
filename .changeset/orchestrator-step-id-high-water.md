---
'@tamesystems/jde-orchestrator': minor
---

Add optional `OrchestrationPatchOptions.stepIdHighWater` to `diffOrchestrationToPatches` and `serializeOrchestrationMetadata`, allocating newly required numeric `stepId` values above a session high-water mark and refusing unsafe overflow.
