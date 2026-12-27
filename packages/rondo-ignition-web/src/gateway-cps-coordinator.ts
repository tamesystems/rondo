// GC-14.2 (SOL-14): Gateway-authoritative Ignition 8.3 Perspective HMI coordination primitives:
// - Monotonic station-wide fencing lease (rejecting stale tokens after generation advance,
//   separating unleased drafts from leased authoritative checkpoints, audited force-unlock)
// - Incrementing PLC heartbeat & server-read OPC-UA tag snapshot verification (rejecting static
//   0/1 heartbeats and forged browser `tagInputs`)
// - Transactional JDE + 4-way sequence-numbered PLC mailbox outbox (retrying ONLY the PLC ack on
//   timeout/restart so JDE call count stays strictly at 1).

export interface StationFenceLease {
  readonly stationKey: string
  readonly sessionId: string
  readonly generation: number
  readonly acquiredAtMs: number
}

export interface ForceUnlockAuditRecord {
  readonly stationKey: string
  readonly actorId: string
  readonly reason: string
  readonly revokedGeneration: number
  readonly nextGeneration: number
  readonly timestampMs: number
}

export interface StationFenceCoordinator {
  readonly currentGeneration: () => number
  readonly activeLease: () => StationFenceLease | undefined
  readonly acquire: (sessionId: string, nowMs: number) => StationFenceLease
  readonly disconnectSession: (sessionId: string) => void
  readonly forceUnlock: (options: {
    readonly actorId: string
    readonly reason: string
    readonly nowMs: number
  }) => ForceUnlockAuditRecord
  readonly assertFenceToken: (token: {
    readonly stationKey: string
    readonly generation: number
  }) =>
    | { readonly ok: true }
    | {
        readonly ok: false
        readonly status: 409
        readonly code: 'STALE_FENCE_TOKEN'
        readonly message: string
      }
  readonly saveUnleasedDraft: (draftKey: string, payload: unknown) => void
  readonly readUnleasedDraft: (draftKey: string) => unknown
  readonly saveLeasedCheckpoint: (
    token: { readonly stationKey: string; readonly generation: number },
    checkpointKey: string,
    payload: unknown,
  ) =>
    | { readonly ok: true }
    | {
        readonly ok: false
        readonly status: 409
        readonly code: 'STALE_FENCE_TOKEN'
        readonly message: string
      }
  readonly auditTrail: () => readonly ForceUnlockAuditRecord[]
}

/**
 * Station-wide monotonic fencing lease coordinator. Unleased drafts survive lease loss cleanly,
 * while authoritative checkpoints fail closed (`409 STALE_FENCE_TOKEN`) whenever a stale
 * generation token arrives after session disconnect, lease takeover, or force-unlock.
 */
export function createStationFenceCoordinator(stationKey: string): StationFenceCoordinator {
  const cleanStation = stationKey.trim()
  if (cleanStation === '') {
    throw new Error('createStationFenceCoordinator requires a non-empty stationKey.')
  }
  let generation = 0
  let lease: StationFenceLease | undefined
  const drafts = new Map<string, unknown>()
  const checkpoints = new Map<string, unknown>()
  const audits: ForceUnlockAuditRecord[] = []

  const assertFenceToken: StationFenceCoordinator['assertFenceToken'] = (token) => {
    if (
      token.stationKey !== cleanStation ||
      lease === undefined ||
      token.generation !== generation
    ) {
      return {
        ok: false,
        status: 409,
        code: 'STALE_FENCE_TOKEN',
        message: `Stale fencing token (generation ${token.generation}, current ${generation}) rejected for station "${cleanStation}".`,
      }
    }
    return { ok: true }
  }

  return {
    currentGeneration: () => generation,
    activeLease: () => lease,
    acquire(sessionId, nowMs) {
      generation += 1
      lease = {
        stationKey: cleanStation,
        sessionId: sessionId.trim(),
        generation,
        acquiredAtMs: nowMs,
      }
      return lease
    },
    disconnectSession(sessionId) {
      if (lease?.sessionId === sessionId.trim()) {
        generation += 1
        lease = undefined
      }
    },
    forceUnlock({ actorId, reason, nowMs }) {
      const revokedGeneration = generation
      generation += 1
      lease = undefined
      const record: ForceUnlockAuditRecord = {
        stationKey: cleanStation,
        actorId: actorId.trim() || 'unknown',
        reason: reason.trim() || 'operator force-unlock',
        revokedGeneration,
        nextGeneration: generation,
        timestampMs: nowMs,
      }
      audits.push(record)
      return record
    },
    assertFenceToken,
    saveUnleasedDraft(draftKey, payload) {
      drafts.set(draftKey, payload)
    },
    readUnleasedDraft: (draftKey) => drafts.get(draftKey),
    saveLeasedCheckpoint(token, checkpointKey, payload) {
      const check = assertFenceToken(token)
      if (!check.ok) {
        return check
      }
      checkpoints.set(checkpointKey, payload)
      return { ok: true }
    },
    auditTrail: () => [...audits],
  }
}

export interface ServerTagReading {
  readonly value: unknown
  readonly quality: 'good' | 'bad' | 'stale' | 'uncertain'
}

export interface HeartbeatSample {
  readonly counter: number
  readonly observedAtMs: number
}

export type ServerSnapshotGuardResult =
  | { readonly ok: true }
  | {
      readonly ok: false
      readonly code: 'STATIC_HEARTBEAT' | 'STALE_HEARTBEAT' | 'BAD_TAG_QUALITY' | 'FORGED_TAG_INPUT'
      readonly message: string
    }

function checkHeartbeatFreshAndIncrementing(
  previousHeartbeat: HeartbeatSample | undefined,
  currentHeartbeat: HeartbeatSample,
  maxHeartbeatAgeMs: number,
  nowMs: number,
): ServerSnapshotGuardResult | undefined {
  if (nowMs - currentHeartbeat.observedAtMs > maxHeartbeatAgeMs) {
    return {
      ok: false,
      code: 'STALE_HEARTBEAT',
      message: 'PLC heartbeat timestamp is stale; blocking mutation.',
    }
  }
  if (previousHeartbeat !== undefined && currentHeartbeat.counter <= previousHeartbeat.counter) {
    return {
      ok: false,
      code: 'STATIC_HEARTBEAT',
      message: `PLC heartbeat counter did not increment (${previousHeartbeat.counter} -> ${currentHeartbeat.counter}); static 0/1 or frozen PLC blocks mutation.`,
    }
  }
  return undefined
}

/**
 * Verifies an incrementing PLC heartbeat counter (rejecting static `0`/`1` values and stale
 * timestamps) and enforces server-read OPC-UA tag integrity against browser-supplied `tagInputs`.
 */
export function verifyGatewayTagSnapshot(options: {
  readonly previousHeartbeat: HeartbeatSample | undefined
  readonly currentHeartbeat: HeartbeatSample
  readonly maxHeartbeatAgeMs: number
  readonly nowMs: number
  readonly serverTags: Readonly<Record<string, ServerTagReading>>
  readonly browserTagInputs?: Readonly<Record<string, unknown>> | undefined
}): ServerSnapshotGuardResult {
  const hbError = checkHeartbeatFreshAndIncrementing(
    options.previousHeartbeat,
    options.currentHeartbeat,
    options.maxHeartbeatAgeMs,
    options.nowMs,
  )
  if (hbError !== undefined) {
    return hbError
  }
  const { serverTags, browserTagInputs } = options
  for (const [tagKey, reading] of Object.entries(serverTags)) {
    if (reading.quality !== 'good') {
      return {
        ok: false,
        code: 'BAD_TAG_QUALITY',
        message: `Server-read OPC-UA tag "${tagKey}" quality is "${reading.quality}", not "good".`,
      }
    }
    if (
      browserTagInputs !== undefined &&
      tagKey in browserTagInputs &&
      JSON.stringify(browserTagInputs[tagKey]) !== JSON.stringify(reading.value)
    ) {
      return {
        ok: false,
        code: 'FORGED_TAG_INPUT',
        message: `Browser-submitted tag value for "${tagKey}" does not match authoritative server-read OPC-UA value.`,
      }
    }
  }
  return { ok: true }
}

export interface PlcOutboxRecord {
  readonly intentId: string
  readonly sequenceNumber: number
  readonly jdeConfirmedAtMs: number
  readonly jdeReceipt: unknown
  readonly plcPayload: Readonly<Record<string, unknown>>
  readonly status: 'pending-ack' | 'acked' | 'uncertain'
  readonly attempts: number
}

export interface PlcMailboxHandshakePort {
  sendMailboxCommand(input: {
    readonly sequenceNumber: number
    readonly payload: Readonly<Record<string, unknown>>
  }): Promise<{ readonly ackSequenceNumber: number } | { readonly timeout: true }>
}

export interface PlcMailboxCoordinator {
  readonly commitJdeWithPlcOutbox: (options: {
    readonly intentId: string
    readonly executeJde: () => Promise<unknown>
    readonly plcPayload: Readonly<Record<string, unknown>>
    readonly nowMs: number
  }) => Promise<PlcOutboxRecord>
  readonly drainPendingPlcAcks: () => Promise<readonly PlcOutboxRecord[]>
  readonly records: () => readonly PlcOutboxRecord[]
}

/**
 * Coordinates a critical JDE + PLC flow via a transactional `plc_outbox` and 4-way sequence-numbered
 * PLC mailbox. If the PLC ack times out or errors, `drainPendingPlcAcks()` retries ONLY the PLC
 * mailbox handshake (never re-invoking JDE).
 */
export function createPlcMailboxCoordinator(port: PlcMailboxHandshakePort): PlcMailboxCoordinator {
  let seq = 0
  const outbox = new Map<string, PlcOutboxRecord>()

  async function attemptPlcAck(record: PlcOutboxRecord): Promise<PlcOutboxRecord> {
    const nextAttempts = record.attempts + 1
    try {
      const reply = await port.sendMailboxCommand({
        sequenceNumber: record.sequenceNumber,
        payload: record.plcPayload,
      })
      const acked = !('timeout' in reply) && reply.ackSequenceNumber === record.sequenceNumber
      const updated: PlcOutboxRecord = {
        ...record,
        status: acked ? 'acked' : 'uncertain',
        attempts: nextAttempts,
      }
      outbox.set(record.intentId, updated)
      return updated
    } catch {
      const updated: PlcOutboxRecord = {
        ...record,
        status: 'uncertain',
        attempts: nextAttempts,
      }
      outbox.set(record.intentId, updated)
      return updated
    }
  }

  return {
    async commitJdeWithPlcOutbox({ intentId, executeJde, plcPayload, nowMs }) {
      const existing = outbox.get(intentId)
      if (existing !== undefined) {
        return existing.status === 'acked' ? existing : attemptPlcAck(existing)
      }
      const jdeReceipt = await executeJde()
      seq += 1
      const persisted: PlcOutboxRecord = {
        intentId,
        sequenceNumber: seq,
        jdeConfirmedAtMs: nowMs,
        jdeReceipt,
        plcPayload,
        status: 'pending-ack',
        attempts: 0,
      }
      outbox.set(intentId, persisted)
      return attemptPlcAck(persisted)
    },
    async drainPendingPlcAcks() {
      const updated: PlcOutboxRecord[] = []
      for (const rec of outbox.values()) {
        if (rec.status !== 'acked') {
          updated.push(await attemptPlcAck(rec))
        }
      }
      return updated
    },
    records: () => [...outbox.values()],
  }
}
