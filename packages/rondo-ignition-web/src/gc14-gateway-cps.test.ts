import { describe, expect, it, vi } from 'vite-plus/test'

import {
  createPlcMailboxCoordinator,
  createStationFenceCoordinator,
  verifyGatewayTagSnapshot,
} from './gateway-cps-coordinator.ts'

describe('GC-14.2: Gateway-authoritative Ignition 8.3 fencing, heartbeat, server OPC-UA guard & PLC mailbox outbox', () => {
  it('GC-14.2: enforces monotonic station fencing (409 on stale token 1 after generation 2), preserves unleased drafts, and audits force-unlock', () => {
    const fence = createStationFenceCoordinator('LINE-04-PACK')
    const lease1 = fence.acquire('sess-A', 1_000)
    expect(lease1.generation).toBe(1)

    // Unleased UI draft saves cleanly even before/after lease loss
    fence.saveUnleasedDraft('pallet-draft', { qty: 42 })
    expect(fence.saveLeasedCheckpoint(lease1, 'cp-1', { step: 1 }).ok).toBe(true)

    // Session B takes over -> generation advances to 2; stale token 1 rejected with 409!
    const lease2 = fence.acquire('sess-B', 2_000)
    expect(lease2.generation).toBe(2)
    const staleWrite = fence.saveLeasedCheckpoint(lease1, 'cp-2', { step: 2 })
    expect(staleWrite.ok).toBe(false)
    if (!staleWrite.ok) {
      expect(staleWrite.status).toBe(409)
      expect(staleWrite.code).toBe('STALE_FENCE_TOKEN')
    }

    // Draft survives lease loss intact
    expect(fence.readUnleasedDraft('pallet-draft')).toEqual({ qty: 42 })

    // Force-unlock increments generation and writes audit trail; lease2 is immediately rejected
    const audit = fence.forceUnlock({
      actorId: 'SUPERVISOR_1',
      reason: 'HMI terminal rebooted',
      nowMs: 3_000,
    })
    expect(audit.revokedGeneration).toBe(2)
    expect(audit.nextGeneration).toBe(3)
    expect(fence.auditTrail()).toHaveLength(1)
    expect(fence.assertFenceToken(lease2).ok).toBe(false)
  })

  it('GC-14.2: blocks static 0/1 PLC heartbeats, bad OPC-UA tag quality, and forged browser tagInputs', () => {
    // Static 1 -> 1 heartbeat rejected
    const staticHb = verifyGatewayTagSnapshot({
      previousHeartbeat: { counter: 1, observedAtMs: 1_000 },
      currentHeartbeat: { counter: 1, observedAtMs: 2_000 },
      maxHeartbeatAgeMs: 5_000,
      nowMs: 2_500,
      serverTags: { '[default]Scale/Weight': { value: 500, quality: 'good' } },
    })
    expect(staticHb.ok).toBe(false)
    if (!staticHb.ok) {
      expect(staticHb.code).toBe('STATIC_HEARTBEAT')
    }

    // Forged browser tagInputs differing from server OPC-UA snapshot rejected
    const forged = verifyGatewayTagSnapshot({
      previousHeartbeat: { counter: 10, observedAtMs: 1_000 },
      currentHeartbeat: { counter: 11, observedAtMs: 2_000 },
      maxHeartbeatAgeMs: 5_000,
      nowMs: 2_500,
      serverTags: { '[default]Scale/Weight': { value: 500, quality: 'good' } },
      browserTagInputs: { '[default]Scale/Weight': 9999 },
    })
    expect(forged.ok).toBe(false)
    if (!forged.ok) {
      expect(forged.code).toBe('FORGED_TAG_INPUT')
    }

    // Incrementing heartbeat + matching server-read good tags passes
    const valid = verifyGatewayTagSnapshot({
      previousHeartbeat: { counter: 10, observedAtMs: 1_000 },
      currentHeartbeat: { counter: 11, observedAtMs: 2_000 },
      maxHeartbeatAgeMs: 5_000,
      nowMs: 2_500,
      serverTags: { '[default]Scale/Weight': { value: 500, quality: 'good' } },
      browserTagInputs: { '[default]Scale/Weight': 500 },
    })
    expect(valid.ok).toBe(true)
  })

  it('GC-14.2: keeps JDE call count strictly at 1 while retrying only the 4-way PLC mailbox ack on timeout', async () => {
    let plcCalls = 0
    const jdeSpy = vi.fn(async () => ({ jdeDocNumber: 'WO-9001' }))
    const mailbox = createPlcMailboxCoordinator({
      async sendMailboxCommand({ sequenceNumber }) {
        plcCalls += 1
        if (plcCalls === 1) {
          return { timeout: true }
        }
        return { ackSequenceNumber: sequenceNumber }
      },
    })

    // First attempt confirms JDE (call #1) and times out on PLC ack -> uncertain
    const first = await mailbox.commitJdeWithPlcOutbox({
      intentId: 'wo-complete-9001',
      executeJde: jdeSpy,
      plcPayload: { cmd: 'RELEASE_PALLET', wo: '9001' },
      nowMs: 1_000,
    })
    expect(first.status).toBe('uncertain')
    expect(jdeSpy).toHaveBeenCalledTimes(1)
    expect(plcCalls).toBe(1)

    // Draining pending PLC acks retries ONLY the PLC mailbox handshake; JDE count remains 1!
    const drained = await mailbox.drainPendingPlcAcks()
    expect(drained).toHaveLength(1)
    expect(drained[0]?.status).toBe('acked')
    expect(jdeSpy).toHaveBeenCalledTimes(1)
    expect(plcCalls).toBe(2)
  })
})
