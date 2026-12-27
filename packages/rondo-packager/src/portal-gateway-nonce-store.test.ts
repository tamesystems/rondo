import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vite-plus/test'

import {
  createPortalGatewayHandler,
  createSqlitePortalNonceStore,
  signApprovalCallbackToken,
} from './portal-gateway.ts'

const TEST_SECRET = 'SUPER_SECRET_HMAC_KEY_NEVER_LOG_1'
const BASE_MS = 1_700_000_000_000

function tempDbPath(): { readonly dir: string; readonly path: string } {
  const dir = mkdtempSync(join(tmpdir(), 'rondo-portal-nonces-'))
  return { dir, path: join(dir, 'nonces.sqlite') }
}

function approvalRequests() {
  const dispatched: string[] = []
  const gatewayFor = (nonceStore: ReturnType<typeof createSqlitePortalNonceStore>) =>
    createPortalGatewayHandler({
      signingSecret: TEST_SECRET,
      allowedApprovalOrchestrations: ['ORCH_AP_VOUCHER_DECISION'],
      nonceStore,
      now: () => BASE_MS,
      adapter: {
        async dispatchOrchestration(orchestration) {
          dispatched.push(orchestration)
          return { status: 200, body: { ok: true } }
        },
      },
    })
  return { dispatched, gatewayFor }
}

describe('SQLite Portal Gateway nonce store', () => {
  it('refuses a replayed token after restart with a new store instance over the same database', async () => {
    const { dir, path } = tempDbPath()
    const { gatewayFor } = approvalRequests()
    const token = signApprovalCallbackToken(
      {
        approvalId: 'APR-RESTART-DB',
        decision: 'APPROVE',
        actorId: 'ACTOR-1',
        orchestration: 'ORCH_AP_VOUCHER_DECISION',
        inputs: { VoucherNumber: '42' },
        ttlMs: 60_000,
        nowMs: BASE_MS,
      },
      TEST_SECRET,
    )
    const request = {
      method: 'POST',
      url: '/api/portal/approvals/callback',
      headers: {},
      body: JSON.stringify({ token }),
    }
    const storeA = createSqlitePortalNonceStore({ path })
    try {
      const gatewayA = gatewayFor(storeA)
      expect((await gatewayA.handle(request)).status).toBe(200)
    } finally {
      await storeA.close()
    }

    const storeB = createSqlitePortalNonceStore({ path })
    try {
      const gatewayB = gatewayFor(storeB)
      expect((await gatewayB.handle(request)).status).toBe(409)
    } finally {
      await storeB.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('prunes expired nonces in bounded batches so storage stays bounded under 10k inserts', async () => {
    const store = createSqlitePortalNonceStore({ path: ':memory:', pruneBatchSize: 64 })
    try {
      for (let index = 0; index < 10_000; index += 1) {
        const nowMs = BASE_MS + index * 10
        expect(await store.consume(`nonce-${index}`, nowMs + 500, nowMs)).toBe(true)
      }
      expect(await store.size()).toBeLessThan(200)
      const nowMs = BASE_MS + 10_000 * 10 + 1_000
      expect(await store.consume('nonce-final', nowMs + 500, nowMs)).toBe(true)
      expect(await store.size()).toBeLessThan(10)
    } finally {
      await store.close()
    }
  })

  it('accepts exactly one concurrent duplicate submission across two durable store handles', async () => {
    const { dir, path } = tempDbPath()
    const { dispatched, gatewayFor } = approvalRequests()
    const token = signApprovalCallbackToken(
      {
        approvalId: 'APR-CONCURRENT-DB',
        decision: 'APPROVE',
        actorId: 'ACTOR-1',
        orchestration: 'ORCH_AP_VOUCHER_DECISION',
        inputs: { VoucherNumber: '99' },
        ttlMs: 60_000,
        nowMs: BASE_MS,
      },
      TEST_SECRET,
    )
    const request = {
      method: 'POST',
      url: '/api/portal/approvals/callback',
      headers: {},
      body: JSON.stringify({ token }),
    }
    const storeA = createSqlitePortalNonceStore({ path })
    const storeB = createSqlitePortalNonceStore({ path })
    try {
      const gatewayA = gatewayFor(storeA)
      const gatewayB = gatewayFor(storeB)
      const responses = await Promise.all([gatewayA.handle(request), gatewayB.handle(request)])
      expect(responses.map((response) => response.status).sort((a, b) => a - b)).toEqual([200, 409])
      expect(dispatched).toHaveLength(1)
    } finally {
      await storeA.close()
      await storeB.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
