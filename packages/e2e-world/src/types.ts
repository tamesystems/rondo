import type { StackTrustManifest } from '@tamesystems/rondo-host'

import type { WorldBehaviorId } from './provenance.ts'

export type WorldEventKind = 'accept' | 'commit' | 'reply'

export interface WorldCommitDetails {
  readonly resource: string
  readonly summary: string
  readonly [key: string]: unknown
}

export interface WorldWireEvent {
  readonly seq: number
  readonly kind: WorldEventKind
  readonly requestId: string
  readonly method: string
  readonly path: string
  readonly provenanceId?: WorldBehaviorId | undefined
  readonly bodySummary?: string | undefined
  readonly body?: unknown
  readonly status?: number | undefined
  readonly replySummary?: string | undefined
  readonly commit?: WorldCommitDetails | undefined
}

export interface WorldViolation {
  readonly requestId: string
  readonly method: string
  readonly path: string
  readonly bodySummary: string
  readonly message: string
}

export interface WorldEventFilterOptions {
  readonly sinceSeq?: number | undefined
  readonly timeoutMs?: number | undefined
}

export type WorldPageKind = 'studio' | 'player' | 'baked'

export interface JasHostOptions {
  readonly page: WorldPageKind
  readonly environment?: string | undefined
  readonly userId?: string | undefined
  readonly role?: string | undefined
  readonly stackId?: string | undefined
  readonly embed?: boolean | undefined
}

export type WorldFaultSpec =
  | {
      readonly kind: 'drop-reply-after-commit'
      readonly path: string
      readonly times?: number | undefined
      readonly skipCount?: number | undefined
    }
  | {
      readonly kind: 'partial-catalog-commit'
      readonly path: string
      readonly times?: number | undefined
      readonly skipCount?: number | undefined
    }
  | {
      readonly kind: 'drop-before-route'
      readonly path: string
      readonly times?: number | undefined
      readonly skipCount?: number | undefined
    }
  | {
      readonly kind: 'http-status'
      readonly path: string
      readonly status: number
      readonly body?: unknown
      readonly times?: number | undefined
      readonly skipCount?: number | undefined
    }

export type WorldBarrierPhase = 'before-route' | 'after-commit' | 'before-reply'

export interface WorldBarrierSpec {
  readonly path: string
  readonly phase: WorldBarrierPhase
  readonly times?: number | undefined
  readonly skipCount?: number | undefined
}

export interface WorldBarrierReleaseOptions {
  readonly drop?: boolean | undefined
  readonly status?: number | undefined
  readonly body?: unknown
}

export interface WorldBarrierHandle {
  waitEntered(timeoutMs?: number): Promise<WorldWireEvent>
  release(options?: WorldBarrierReleaseOptions): void
}

export type WorldTrustConfig = StackTrustManifest

export interface RouteReply {
  readonly status: number
  readonly contentType: string
  readonly body: string | Uint8Array
  readonly provenanceId: WorldBehaviorId
}

export class WorldRequestError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WorldRequestError'
  }
}

export class WorldStrictnessError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WorldStrictnessError'
  }
}
