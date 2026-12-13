# `@tamesystems/jde`

Cohesive, tree-shakeable JD Edwards EnterpriseOne SDK. Install once and import only the subpaths your runtime needs — zero framework lock-in, zero DOM types on portable subpaths, and fail-closed mutation durability.

```sh
pnpm add @tamesystems/jde
```

See [`INDEX.md`](./INDEX.md) for all 38 subpaths, runtime targets, and optional peer dependencies.

## Quickstarts

### 1. Node CLI / Server (Direct AIS REST + Durable SQLite Checkpoint)

```ts
import { createAisRestClient, createTypedSender } from '@tamesystems/jde/ais'
import { createAisTokenAuthClient } from '@tamesystems/jde/ais/auth'
import { createRecoveryGridReconciler } from '@tamesystems/jde/ais/reconcile'
import { reconcileAttempt, runDurableEffect } from '@tamesystems/jde/durable'
import { createNodeSqliteJournalStore } from '@tamesystems/jde/durable/node-sqlite'
import { classifyMutationOutcome, defineOperation } from '@tamesystems/jde/wire'

const auth = createAisTokenAuthClient({
  baseUrl: 'https://ais.example.com',
  environment: 'JDV920',
  deviceName: 'inventory-cli',
})
const session = await auth.login({ username: 'JDE', password: process.env.JDE_PASSWORD! })
const client = createAisRestClient({
  baseUrl: 'https://ais.example.com',
  auth: { mode: 'token', session },
})

const store = createNodeSqliteJournalStore({ path: './jde-journal.sqlite' })
const result = await runDurableEffect({
  store,
  scopeKey: 'issue:WO-10492',
  payload: { workOrder: '10492', quantity: 5 },
  dispatch: async () => {
    const raw = await client.invoke('ORCH_IssueInventory', { workOrder: '10492', quantity: 5 })
    const outcome = classifyMutationOutcome(raw)
    return outcome.outcome === 'confirmed'
      ? { outcome: 'confirmed', output: raw }
      : outcome.outcome === 'rejected'
        ? { outcome: 'rejected', dispatch: 'sent', message: outcome.message }
        : { outcome: 'uncertain', message: outcome.message }
  },
})

if (result.outcome === 'uncertain') {
  // Never auto-replay: reconcile against EnterpriseOne before retrying.
  await reconcileAttempt({
    store,
    scopeKey: 'issue:WO-10492',
    attemptId: result.record.attemptId,
    expectedRevision: result.record.revision,
    reconciler: createRecoveryGridReconciler({
      client,
      operation: /* lookup op */ undefined as never,
    }),
  })
}
```

### 2. Vanilla EnterpriseOne Classic Page (Browser + Vite, zero framework required)

```ts
import { connectHost, findHost } from '@tamesystems/jde/jas'
import { classifyReply } from '@tamesystems/jde/wire'

const host = findHost(window)
if (host) {
  const e1 = connectHost(host)
  const raw = await e1.client.invoke('ORCH_ItemAvailability', { item: '210' })
  const classified = classifyReply(raw)
  console.log(e1.user.userId, classified.status)
}
```

### 3. React Native / Expo Handheld (Draft Durability + Barcode & Feedback)

```ts
import { submitDurably } from '@tamesystems/jde/durable'
import { createAudioHapticFeedback, parseGs1Barcode } from '@tamesystems/jde/floor'

const parsed = parseGs1Barcode('010001234567890510LOT42')
const feedback = createAudioHapticFeedback({
  isNativePlatform: () => true,
  sources: { error: errorSound, success: successSound },
  loadAudio: () => import('expo-audio'),
  loadHaptics: () => import('expo-haptics'),
})
```

## Standalone Packages

Every subpath is also published as an independent `@tamesystems/*` package (`@tamesystems/jde-wire`, `@tamesystems/jde-ais`, `@tamesystems/jde-jas`, `@tamesystems/durable-effects`, `@tamesystems/floor-io`, `@tamesystems/jde-orchestrator`, `@tamesystems/jde-testing`, `@tamesystems/jde-classic-page`) for teams that only want a single primitive (such as `@tamesystems/durable-effects` or `@tamesystems/floor-io` in a non-JDE app).

## License & Trademarks

MIT © Tame Systems. Oracle, JD Edwards, and EnterpriseOne are registered trademarks of Oracle and/or its affiliates; this project is independent and not affiliated with or endorsed by Oracle.
