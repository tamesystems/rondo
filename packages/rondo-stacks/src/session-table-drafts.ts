import type { EnterpriseOne } from '@tamesystems/rondo-host'

import type { StackRuntimeEnv } from './bulk-recovery.ts'
import {
  clearStackDraftAsync,
  readStackDraftAsync,
  writeStackDraftAsync,
  type StackDraftRecord,
} from './draft-store.ts'
import { evaluateText, type EvalContext } from './eval.ts'
import { buildStackScopeKey, resolveStackScope } from './scope-key.ts'
import { clearStaleSelectionsForStateKey, isPlainRecord } from './session-helpers.ts'
import type { SessionEpochTicket } from './session-types.ts'
import type { LiteralValue, StackSpec } from './spec.ts'
import { pasteTargetRow } from './table-row-model.ts'

export interface SessionTableDraftsPort {
  readonly env: StackRuntimeEnv
  readonly tableBaselines: Map<string, readonly unknown[]>
  readonly editedTableRows: Map<string, Set<number>>
  readonly getSpec: () => StackSpec | undefined
  readonly getEnterpriseOne: () => EnterpriseOne | undefined
  readonly getBranchPlant: () => string | undefined
  readonly getState: () => Readonly<Record<string, unknown>>
  readonly setStateRecord: (next: Record<string, unknown>) => void
  readonly bumpStateRevision: () => void
  readonly markDirty: () => void
  readonly context: (item?: Record<string, unknown>) => EvalContext
  readonly notify: () => void
  readonly captureEpochTicket: () => SessionEpochTicket
  readonly evaluateReactiveResources: () => void
  readonly getActiveDraftScopeKey: () => string
  readonly setActiveDraftScopeKey: (scopeKey: string) => void
  readonly getDraftRevision: () => number
  readonly setDraftRevision: (revision: number) => void
  readonly getPendingDraft: () => StackDraftRecord | undefined
  readonly setPendingDraft: (draft: StackDraftRecord | undefined) => void
  readonly setDraftError: (message: string | undefined) => void
  readonly getDraftWriteQueue: () => Promise<void>
  readonly setDraftWriteQueue: (queue: Promise<void>) => void
}

export function resolveActiveDraftScopeKey(port: SessionTableDraftsPort): string | undefined {
  const spec = port.getSpec()
  const draft = spec?.meta.draft
  const e1 = port.getEnterpriseOne()
  if (spec === undefined || draft === undefined || e1 === undefined) {
    return undefined
  }
  const docScope =
    draft.scopeKey !== undefined ? evaluateText(draft.scopeKey, port.context()).trim() : undefined
  return buildStackScopeKey(
    resolveStackScope({
      environment: e1.user.environment,
      userId: e1.user.userId,
      branchPlant: port.getBranchPlant(),
      stackId: spec.meta.id,
      docScope: docScope || undefined,
    }),
  )
}

export async function hydrateDraftForCurrentScope(
  port: SessionTableDraftsPort,
  epochTicket: SessionEpochTicket,
): Promise<void> {
  const draft = port.getSpec()?.meta.draft
  const scopeKey = resolveActiveDraftScopeKey(port)
  if (draft === undefined || scopeKey === undefined) {
    return
  }
  port.setActiveDraftScopeKey(scopeKey)
  const result = await readStackDraftAsync(scopeKey, port.env)
  if (!epochTicket.isCurrent() || resolveActiveDraftScopeKey(port) !== scopeKey) {
    return
  }
  if (result.status === 'corrupt') {
    port.setDraftError(result.message)
    port.notify()
    return
  }
  if (result.status !== 'ready') {
    return
  }
  port.setDraftError(undefined)
  if (draft.resume === 'auto') {
    port.setStateRecord({ ...port.getState(), ...result.record.values })
    port.bumpStateRevision()
    port.setDraftRevision(result.record.revision)
    port.setPendingDraft(undefined)
    port.notify()
    port.evaluateReactiveResources()
    return
  }
  port.setPendingDraft(result.record)
  port.notify()
}

export function resumeSessionPendingDraft(port: SessionTableDraftsPort): void {
  const draft = port.getPendingDraft()
  if (draft === undefined) {
    return
  }
  port.setStateRecord({ ...port.getState(), ...draft.values })
  port.bumpStateRevision()
  port.setDraftRevision(draft.revision)
  port.setPendingDraft(undefined)
  port.setDraftError(undefined)
  port.markDirty()
  port.notify()
  port.evaluateReactiveResources()
}

export async function discardSessionPendingDraft(port: SessionTableDraftsPort): Promise<void> {
  const scopeKey = port.getPendingDraft()?.scopeKey ?? resolveActiveDraftScopeKey(port)
  port.setPendingDraft(undefined)
  port.setDraftRevision(0)
  port.setDraftError(undefined)
  if (scopeKey !== undefined) {
    await clearStackDraftAsync(scopeKey, port.env)
  }
  port.notify()
}

export async function clearSessionDraft(port: SessionTableDraftsPort): Promise<void> {
  const scopeKey = resolveActiveDraftScopeKey(port)
  port.setPendingDraft(undefined)
  port.setDraftRevision(0)
  port.setDraftError(undefined)
  if (scopeKey !== undefined) {
    await clearStackDraftAsync(scopeKey, port.env)
  }
  port.notify()
}

export function scheduleSessionDraftPersist(
  port: SessionTableDraftsPort,
  changedKey?: string,
): void {
  const spec = port.getSpec()
  const draft = spec?.meta.draft
  if (spec === undefined || draft === undefined) {
    return
  }
  const scopeKey = resolveActiveDraftScopeKey(port)
  if (scopeKey === undefined) {
    return
  }
  if (scopeKey !== port.getActiveDraftScopeKey()) {
    port.setActiveDraftScopeKey(scopeKey)
    port.setDraftRevision(0)
    port.setPendingDraft(undefined)
    port.setDraftError(undefined)
    void hydrateDraftForCurrentScope(port, port.captureEpochTicket())
    return
  }
  if (changedKey !== undefined && !draft.keys.includes(changedKey)) {
    return
  }
  if (port.getPendingDraft() !== undefined) {
    return
  }
  const state = port.getState()
  const values: Record<string, unknown> = {}
  for (const key of draft.keys) {
    if (key in state) {
      values[key] = state[key]
    }
  }
  const epochTicket = port.captureEpochTicket()
  const nextQueue = port.getDraftWriteQueue().then(async () => {
    if (!epochTicket.isCurrent() || port.getActiveDraftScopeKey() !== scopeKey) {
      return
    }
    const res = await writeStackDraftAsync({
      scopeKey,
      stackId: spec.meta.id,
      values,
      expectedRevision: port.getDraftRevision(),
      revisioned: draft.revisioned,
      maxBytes: draft.maxBytes,
      env: port.env,
    })
    epochTicket.commit(() => {
      if (res.ok) {
        port.setDraftRevision(res.record.revision)
        port.setDraftError(undefined)
      } else {
        port.setDraftError(res.message)
        port.notify()
      }
    })
  })
  port.setDraftWriteQueue(nextQueue)
}

function ensureTableBaseline(
  port: SessionTableDraftsPort,
  rowsPath: string,
  existing: readonly unknown[],
): void {
  if (!port.tableBaselines.has(rowsPath)) {
    port.tableBaselines.set(rowsPath, [...existing])
  }
}

function markEditedRows(
  port: SessionTableDraftsPort,
  rowsPath: string,
  indices: readonly number[],
): void {
  let set = port.editedTableRows.get(rowsPath)
  if (set === undefined) {
    set = new Set<number>()
    port.editedTableRows.set(rowsPath, set)
  }
  for (const idx of indices) {
    set.add(idx)
  }
}

export function revertSessionTableEdits(port: SessionTableDraftsPort, rowsPath: string): void {
  const baseline = port.tableBaselines.get(rowsPath)
  if (baseline === undefined) {
    return
  }
  const baseState = clearStaleSelectionsForStateKey(port.getState(), rowsPath, port.getSpec())
  port.setStateRecord({ ...baseState, [rowsPath]: [...baseline] })
  port.bumpStateRevision()
  port.tableBaselines.delete(rowsPath)
  port.editedTableRows.delete(rowsPath)
  port.notify()
}

export function addSessionTableRow(
  port: SessionTableDraftsPort,
  rowsPath: string,
  template?: Readonly<Record<string, LiteralValue>>,
): void {
  if (rowsPath === '__proto__' || rowsPath === 'constructor' || rowsPath === 'prototype') {
    return
  }
  const state = port.getState()
  const existing: unknown = state[rowsPath]
  const rows: readonly unknown[] = Array.isArray(existing) ? (existing as readonly unknown[]) : []
  ensureTableBaseline(port, rowsPath, rows)
  const newRow: Record<string, unknown> = template ? { ...template } : {}
  port.setStateRecord({ ...state, [rowsPath]: [...rows, newRow] })
  port.bumpStateRevision()
  markEditedRows(port, rowsPath, [rows.length])
  port.markDirty()
  port.notify()
}

export function deleteSessionTableRow(
  port: SessionTableDraftsPort,
  rowsPath: string,
  rowIndex: number,
): void {
  if (
    rowsPath === '__proto__' ||
    rowsPath === 'constructor' ||
    rowsPath === 'prototype' ||
    rowIndex < 0
  ) {
    return
  }
  const state = port.getState()
  const existing: unknown = state[rowsPath]
  if (!Array.isArray(existing) || rowIndex >= existing.length) {
    return
  }
  ensureTableBaseline(port, rowsPath, existing as readonly unknown[])
  const nextRows = existing.filter((_: unknown, idx: number) => idx !== rowIndex)
  const prevEdited = port.editedTableRows.get(rowsPath)
  if (prevEdited !== undefined) {
    const shifted = new Set<number>()
    for (const idx of prevEdited) {
      if (idx < rowIndex) {
        shifted.add(idx)
      } else if (idx > rowIndex) {
        shifted.add(idx - 1)
      }
    }
    port.editedTableRows.set(rowsPath, shifted)
  }
  const baseState = clearStaleSelectionsForStateKey(state, rowsPath, port.getSpec())
  port.setStateRecord({ ...baseState, [rowsPath]: nextRows })
  port.bumpStateRevision()
  port.markDirty()
  scheduleSessionDraftPersist(port, rowsPath)
  port.notify()
}

export function updateSessionTableCell(
  port: SessionTableDraftsPort,
  rowsPath: string,
  rowIndex: number,
  columnKey: string,
  value: unknown,
): void {
  if (
    columnKey === '__proto__' ||
    columnKey === 'constructor' ||
    columnKey === 'prototype' ||
    rowIndex < 0
  ) {
    return
  }
  const state = port.getState()
  const existing: unknown = state[rowsPath]
  if (!Array.isArray(existing) || rowIndex >= existing.length) {
    return
  }
  const rows = existing as readonly unknown[]
  const currentRow: unknown = rows[rowIndex]
  if (typeof currentRow !== 'object' || currentRow === null || Array.isArray(currentRow)) {
    return
  }
  ensureTableBaseline(port, rowsPath, rows)
  const nextRows = rows.map((row, idx): unknown =>
    idx === rowIndex ? { ...(row as Record<string, unknown>), [columnKey]: value } : row,
  )
  port.setStateRecord({ ...state, [rowsPath]: nextRows })
  port.bumpStateRevision()
  markEditedRows(port, rowsPath, [rowIndex])
  port.markDirty()
  scheduleSessionDraftPersist(port, rowsPath)
  port.notify()
}

export function bulkUpdateSessionTableCells(
  port: SessionTableDraftsPort,
  rowsPath: string,
  rowIndices: readonly number[],
  columnKey: string,
  value: unknown,
): void {
  if (
    columnKey === '__proto__' ||
    columnKey === 'constructor' ||
    columnKey === 'prototype' ||
    rowIndices.length === 0
  ) {
    return
  }
  const state = port.getState()
  const existing: unknown = state[rowsPath]
  if (!Array.isArray(existing)) {
    return
  }
  const targets = new Set(rowIndices)
  const rows = existing as readonly unknown[]
  ensureTableBaseline(port, rowsPath, rows)
  const nextRows = rows.map((row, idx): unknown => {
    if (!targets.has(idx) || typeof row !== 'object' || row === null || Array.isArray(row)) {
      return row
    }
    return { ...(row as Record<string, unknown>), [columnKey]: value }
  })
  port.setStateRecord({ ...state, [rowsPath]: nextRows })
  port.bumpStateRevision()
  markEditedRows(port, rowsPath, rowIndices)
  port.markDirty()
  port.notify()
}

function mergePastedRow(
  prev: unknown,
  safeKeys: readonly string[],
  values: readonly string[],
): Record<string, unknown> {
  const nextRow: Record<string, unknown> = isPlainRecord(prev) ? { ...prev } : {}
  for (let cOffset = 0; cOffset < values.length && cOffset < safeKeys.length; cOffset += 1) {
    const key = safeKeys[cOffset]
    if (key !== undefined) {
      nextRow[key] = values[cOffset] ?? ''
    }
  }
  return nextRow
}

export function pasteSessionTableCells(
  port: SessionTableDraftsPort,
  options: {
    readonly rowsPath: string
    readonly startRow: number
    readonly targetRows?: readonly number[] | undefined
    readonly columnKeys: readonly string[]
    readonly matrix: readonly (readonly string[])[]
    readonly allowAddRow: boolean
    readonly newRowTemplate?: Readonly<Record<string, LiteralValue>> | undefined
  },
): number {
  const { rowsPath, startRow, columnKeys, matrix, allowAddRow, newRowTemplate } = options
  const safeKeys = columnKeys.filter(
    (k) => k !== '__proto__' && k !== 'constructor' && k !== 'prototype',
  )
  if (startRow < 0 || safeKeys.length === 0 || matrix.length === 0) {
    return 0
  }
  const state = port.getState()
  const existing: unknown = state[rowsPath]
  const baseRows: unknown[] = Array.isArray(existing) ? [...(existing as readonly unknown[])] : []
  ensureTableBaseline(port, rowsPath, baseRows)
  const touched: number[] = []
  for (let rOffset = 0; rOffset < matrix.length; rOffset += 1) {
    const targetIdx = pasteTargetRow(options.targetRows, startRow, rOffset, baseRows.length)
    if (targetIdx < 0) {
      continue
    }
    if (targetIdx >= baseRows.length) {
      if (!allowAddRow) {
        break
      }
      baseRows.push(newRowTemplate ? { ...newRowTemplate } : {})
    }
    baseRows[targetIdx] = mergePastedRow(baseRows[targetIdx], safeKeys, matrix[rOffset] ?? [])
    touched.push(targetIdx)
  }
  if (touched.length === 0) {
    return 0
  }
  port.setStateRecord({ ...state, [rowsPath]: baseRows })
  port.bumpStateRevision()
  markEditedRows(port, rowsPath, touched)
  port.markDirty()
  port.notify()
  return touched.length
}
