import { resolve } from 'node:path'

import {
  formatContractCheckResult,
  runLiveContractCheck,
} from '../packages/rondo-contracts/src/index.ts'

// Static producer -> routed consumer contract check for the signed Stack envelope format.
// Must run before any browser launches and fail fast on broken pairs.

try {
  const result = await runLiveContractCheck(resolve('.'))
  process.stdout.write(`${formatContractCheckResult(result)}\n`)
  process.exit(result.ok ? 0 : 1)
} catch (caught: unknown) {
  const detail = caught instanceof Error ? (caught.stack ?? caught.message) : String(caught)
  process.stderr.write(`${detail}\n`)
  process.exit(1)
}
