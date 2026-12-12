// Per-user Saved Filter Queries ("JDE Saved Queries") and Table Grid Formats.
// Defaults to browser localStorage when available, or accepts an injected sync storage adapter
// for tests, desktop containers, and non-browser hosts.

import type { TableSortState } from './table-utils.ts'

export interface KeyValueStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

function defaultLocalStorage(): KeyValueStorage | undefined {
  try {
    return typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : undefined
  } catch {
    return undefined
  }
}

export interface SavedFilterQuery {
  readonly id: string
  readonly name: string
  readonly values: Readonly<Record<string, unknown>>
  readonly isDefault?: boolean | undefined
}

export interface TableViewPrefs {
  readonly compact: boolean
  readonly hiddenKeys: readonly string[]
  readonly sort?: TableSortState | undefined
  readonly groupBy?: string | undefined
  readonly qbeOpen?: boolean | undefined
}

export const EMPTY_TABLE_VIEW_PREFS: TableViewPrefs = {
  compact: false,
  hiddenKeys: [],
}

function tablePrefsStorageKey(userId: string, tableKey: string): string {
  const cleanUser = userId.trim().toUpperCase() || 'ANON'
  return `e1-stacks:grid-format:${cleanUser}:${tableKey}`
}

function parseSavedSort(raw: unknown): TableSortState | undefined {
  if (typeof raw !== 'object' || raw === null) {
    return undefined
  }
  const candidate = raw as Partial<TableSortState>
  if (
    typeof candidate.key === 'string' &&
    candidate.key.trim() !== '' &&
    (candidate.dir === 'asc' || candidate.dir === 'desc')
  ) {
    return { key: candidate.key, dir: candidate.dir }
  }
  return undefined
}

/** Loads a user's saved JDE Grid Format (density, hidden columns, sort, groupBy, QBE). */
export function loadTableViewPrefs(
  userId: string,
  tableKey: string,
  storage: KeyValueStorage | undefined = defaultLocalStorage(),
): TableViewPrefs {
  if (storage === undefined) {
    return EMPTY_TABLE_VIEW_PREFS
  }
  try {
    const raw = storage.getItem(tablePrefsStorageKey(userId, tableKey))
    if (!raw) {
      return EMPTY_TABLE_VIEW_PREFS
    }
    const parsed = JSON.parse(raw) as Partial<TableViewPrefs>
    const hiddenKeys = Array.isArray(parsed.hiddenKeys)
      ? parsed.hiddenKeys.filter((item): item is string => typeof item === 'string')
      : []
    const sort = parseSavedSort(parsed.sort)
    const groupBy = typeof parsed.groupBy === 'string' ? parsed.groupBy : undefined
    const qbeOpen = typeof parsed.qbeOpen === 'boolean' ? parsed.qbeOpen : undefined
    return {
      compact: parsed.compact === true,
      hiddenKeys,
      ...(sort !== undefined ? { sort } : {}),
      ...(groupBy !== undefined ? { groupBy } : {}),
      ...(qbeOpen !== undefined ? { qbeOpen } : {}),
    }
  } catch {
    return EMPTY_TABLE_VIEW_PREFS
  }
}

/** Saves a user's JDE Grid Format preferences. */
export function saveTableViewPrefs(
  userId: string,
  tableKey: string,
  prefs: TableViewPrefs,
  storage: KeyValueStorage | undefined = defaultLocalStorage(),
): void {
  if (storage === undefined) {
    return
  }
  try {
    storage.setItem(tablePrefsStorageKey(userId, tableKey), JSON.stringify(prefs))
  } catch {
    // Storage may be unavailable in locked enterprise browsers.
  }
}

/** Clears a user's saved JDE Grid Format back to the Stack's defaults. */
export function resetTableViewPrefs(
  userId: string,
  tableKey: string,
  storage: KeyValueStorage | undefined = defaultLocalStorage(),
): void {
  if (storage === undefined) {
    return
  }
  try {
    storage.removeItem(tablePrefsStorageKey(userId, tableKey))
  } catch {
    // Ignore storage errors.
  }
}

function storageKey(userId: string, formKey: string): string {
  const cleanUser = userId.trim().toUpperCase() || 'ANON'
  return `e1-stacks:queries:${cleanUser}:${formKey}`
}

function isSavedQuery(raw: unknown): raw is SavedFilterQuery {
  if (typeof raw !== 'object' || raw === null) {
    return false
  }
  const candidate = raw as Partial<SavedFilterQuery>
  return (
    typeof candidate.id === 'string' &&
    candidate.id.trim() !== '' &&
    typeof candidate.name === 'string' &&
    candidate.name.trim() !== '' &&
    typeof candidate.values === 'object' &&
    candidate.values !== null &&
    !Array.isArray(candidate.values)
  )
}

/** Loads saved operator filter presets for a form. */
export function loadSavedQueries(
  userId: string,
  formKey: string,
  storage: KeyValueStorage | undefined = defaultLocalStorage(),
): SavedFilterQuery[] {
  if (storage === undefined) {
    return []
  }
  try {
    const raw = storage.getItem(storageKey(userId, formKey))
    if (!raw) {
      return []
    }
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) {
      return []
    }
    return parsed.filter(isSavedQuery)
  } catch {
    return []
  }
}

function writeSavedQueries(
  userId: string,
  formKey: string,
  queries: readonly SavedFilterQuery[],
  storage: KeyValueStorage | undefined = defaultLocalStorage(),
): void {
  if (storage === undefined) {
    return
  }
  try {
    storage.setItem(storageKey(userId, formKey), JSON.stringify(queries))
  } catch {
    // Storage may be disabled in locked enterprise browsers.
  }
}

/** Saves or updates a named filter preset and returns the updated list. */
export function saveFilterQuery(options: {
  readonly userId: string
  readonly formKey: string
  readonly name: string
  readonly values: Readonly<Record<string, unknown>>
  readonly isDefault?: boolean | undefined
  readonly storage?: KeyValueStorage | undefined
}): SavedFilterQuery[] {
  const storage = options.storage ?? defaultLocalStorage()
  const cleanName = options.name.trim()
  if (cleanName === '') {
    return loadSavedQueries(options.userId, options.formKey, storage)
  }
  const existing = loadSavedQueries(options.userId, options.formKey, storage)
  const id = `q-${
    cleanName
      .toLowerCase()
      .replaceAll(/[^a-z0-9]+/g, '-')
      .replaceAll(/^-|-$/g, '') || 'view'
  }`
  const base = existing.map((q) => (options.isDefault ? { ...q, isDefault: false } : q))
  const nextItem: SavedFilterQuery = {
    id,
    name: cleanName,
    values: { ...options.values },
    ...(options.isDefault ? { isDefault: true } : {}),
  }
  const idx = base.findIndex((q) => q.id === id)
  const next = idx >= 0 ? base.map((q, i) => (i === idx ? nextItem : q)) : [nextItem, ...base]
  const capped = next.slice(0, 12)
  writeSavedQueries(options.userId, options.formKey, capped, storage)
  return capped
}

/** Deletes a saved filter preset by ID and returns the remaining list. */
export function deleteSavedQuery(
  userId: string,
  formKey: string,
  queryId: string,
  storage: KeyValueStorage | undefined = defaultLocalStorage(),
): SavedFilterQuery[] {
  const next = loadSavedQueries(userId, formKey, storage).filter((q) => q.id !== queryId)
  writeSavedQueries(userId, formKey, next, storage)
  return next
}
