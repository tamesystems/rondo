import {
  createUniqueId,
  hasLintErrors,
  lintStackSpec,
  parseStackSpec,
  SAMPLE_STACKS,
  type StackSpec,
} from '@tamesystems/rondo-stacks'

// Resilient localStorage persistence for BA work-in-progress Stacks, plus Import & Duplicate helpers.

export const DRAFT_STORAGE_KEY = 'e1-pages:stacks:drafts:v1'

export interface StoredCatalog {
  readonly catalog: StackSpec[]
  readonly selectedId: string
}

function getDefaultStorage(): Storage | undefined {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : undefined
  } catch {
    return undefined
  }
}

function parseStoredRecord(parsed: unknown): StoredCatalog | undefined {
  if (typeof parsed !== 'object' || parsed === null) {
    return undefined
  }
  const record = parsed as Record<string, unknown>
  const rawItems = Array.isArray(record.catalog) ? record.catalog : []
  const valid: StackSpec[] = []
  for (const item of rawItems) {
    const checked = parseStackSpec(item)
    if (checked.ok) {
      valid.push(checked.spec)
    }
  }
  if (valid.length === 0) {
    return undefined
  }
  const storedId = typeof record.selectedId === 'string' ? record.selectedId : ''
  const selectedId = valid.some((s) => s.meta.id === storedId)
    ? storedId
    : (valid[0]?.meta.id ?? '')
  return { catalog: valid, selectedId }
}

export function hasSavedDraftCatalog(storage: Storage | undefined = getDefaultStorage()): boolean {
  if (storage === undefined) {
    return false
  }
  try {
    const raw = storage.getItem(DRAFT_STORAGE_KEY)
    return raw ? parseStoredRecord(JSON.parse(raw)) !== undefined : false
  } catch {
    return false
  }
}

export function loadDraftCatalog(
  storage: Storage | undefined = getDefaultStorage(),
): StoredCatalog {
  const fallback: StoredCatalog = {
    catalog: [...SAMPLE_STACKS],
    selectedId: SAMPLE_STACKS[0]?.meta.id ?? '',
  }
  if (storage === undefined) {
    return fallback
  }
  try {
    const raw = storage.getItem(DRAFT_STORAGE_KEY)
    return raw ? (parseStoredRecord(JSON.parse(raw)) ?? fallback) : fallback
  } catch {
    return fallback
  }
}

export function saveDraftCatalog(
  catalog: readonly StackSpec[],
  selectedId: string,
  storage: Storage | undefined = getDefaultStorage(),
): boolean {
  if (storage === undefined) {
    return false
  }
  try {
    storage.setItem(DRAFT_STORAGE_KEY, JSON.stringify({ version: 1, selectedId, catalog }))
    return true
  } catch {
    return false
  }
}

export function clearDraftCatalog(
  storage: Storage | undefined = getDefaultStorage(),
): StoredCatalog {
  try {
    storage?.removeItem(DRAFT_STORAGE_KEY)
  } catch {
    // Ignore storage errors in restricted contexts.
  }
  return {
    catalog: [...SAMPLE_STACKS],
    selectedId: SAMPLE_STACKS[0]?.meta.id ?? '',
  }
}

export function duplicateStackSpec(spec: StackSpec, existingIds: readonly string[]): StackSpec {
  const nextTitle = `${spec.meta.title} (Copy)`
  const nextId = createUniqueId('', nextTitle, new Set(existingIds))
  return {
    ...spec,
    meta: {
      ...spec.meta,
      id: nextId,
      title: nextTitle,
    },
  }
}

export function parseImportedStackJson(
  text: string,
):
  | { readonly ok: true; readonly spec: StackSpec }
  | { readonly ok: false; readonly error: string } {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (caught: unknown) {
    const detail = caught instanceof Error ? caught.message : String(caught)
    return { ok: false, error: `Invalid JSON: ${detail}` }
  }
  const parsed = parseStackSpec(raw)
  if (!parsed.ok) {
    return { ok: false, error: parsed.errors.join(' ') }
  }
  const findings = lintStackSpec(parsed.spec)
  if (hasLintErrors(findings)) {
    const msg = findings
      .filter((f) => f.severity === 'error')
      .map((f) => f.message)
      .join(' ')
    return { ok: false, error: msg }
  }
  return { ok: true, spec: parsed.spec }
}
