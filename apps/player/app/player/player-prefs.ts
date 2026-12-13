import type { CatalogStackEntry, StackBlock, StackSpec } from '@tamesystems/rondo-stacks'

// Per-user pinned & recently opened Stack preferences, Level-2 Personalize overlay, and shareable deep-link builder.

const PINNED_PREFIX = 'e1-player.pinned.v1.'
const RECENT_PREFIX = 'e1-player.recent.v1.'
const PERSONALIZE_PREFIX = 'e1-player.personalize.v1.'
const MAX_RECENTS = 12

export interface StackPersonalizeOverlay {
  readonly customTitle?: string | undefined
  readonly hiddenColumns: readonly string[]
}

export function loadPersonalizeOverlay(
  userId: string,
  stackId: string,
  storage: Storage | undefined = getStorage(),
): StackPersonalizeOverlay {
  if (!storage) {
    return { hiddenColumns: [] }
  }
  try {
    const raw = storage.getItem(`${PERSONALIZE_PREFIX}${userId.trim() || 'default'}.${stackId}`)
    if (!raw) {
      return { hiddenColumns: [] }
    }
    const parsed = JSON.parse(raw) as Partial<StackPersonalizeOverlay>
    const hiddenColumns = Array.isArray(parsed.hiddenColumns)
      ? parsed.hiddenColumns.filter((c): c is string => typeof c === 'string' && c.trim() !== '')
      : []
    const customTitle =
      typeof parsed.customTitle === 'string' && parsed.customTitle.trim() !== ''
        ? parsed.customTitle.trim()
        : undefined
    return { customTitle, hiddenColumns }
  } catch {
    return { hiddenColumns: [] }
  }
}

export function savePersonalizeOverlay(
  userId: string,
  stackId: string,
  overlay: StackPersonalizeOverlay,
  storage: Storage | undefined = getStorage(),
): void {
  if (!storage) {
    return
  }
  try {
    const key = `${PERSONALIZE_PREFIX}${userId.trim() || 'default'}.${stackId}`
    if (!overlay.customTitle && overlay.hiddenColumns.length === 0) {
      storage.removeItem(key)
    } else {
      storage.setItem(key, JSON.stringify(overlay))
    }
  } catch {
    // Ignore storage quota errors gracefully.
  }
}

function applyHiddenColumnsToBlocks(
  blocks: readonly StackBlock[],
  hidden: ReadonlySet<string>,
): StackBlock[] {
  return blocks.map((block) => {
    if (block.kind === 'table') {
      const visibleCols = block.columns.filter((c) => !hidden.has(c.key))
      return {
        ...block,
        columns: visibleCols.length > 0 ? visibleCols : block.columns,
      }
    }
    if (block.kind === 'section') {
      return { ...block, blocks: applyHiddenColumnsToBlocks(block.blocks, hidden) }
    }
    if (block.kind === 'split') {
      return {
        ...block,
        left: applyHiddenColumnsToBlocks(block.left, hidden),
        right: applyHiddenColumnsToBlocks(block.right, hidden),
      }
    }
    return block
  })
}

/** Non-destructively applies a user's personal Level-2 overlay to a published StackSpec. */
export function applyPersonalizeOverlay(
  spec: StackSpec,
  overlay: StackPersonalizeOverlay,
): StackSpec {
  const hidden = new Set(overlay.hiddenColumns)
  if (!overlay.customTitle && hidden.size === 0) {
    return spec
  }
  return {
    ...spec,
    meta: overlay.customTitle ? { ...spec.meta, title: overlay.customTitle } : spec.meta,
    cards:
      hidden.size > 0
        ? spec.cards.map((card) => ({
            ...card,
            blocks: applyHiddenColumnsToBlocks(card.blocks, hidden),
          }))
        : spec.cards,
  }
}

function getStorage(): Storage | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage
  } catch {
    return undefined
  }
}

function readStringList(key: string, storage: Storage | undefined): string[] {
  if (!storage) {
    return []
  }
  try {
    const raw = storage.getItem(key)
    if (!raw) {
      return []
    }
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) {
      return []
    }
    return parsed.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
  } catch {
    return []
  }
}

function writeStringList(
  key: string,
  items: readonly string[],
  storage: Storage | undefined,
): void {
  if (!storage) {
    return
  }
  try {
    storage.setItem(key, JSON.stringify(items))
  } catch {
    // Ignore storage quota errors gracefully.
  }
}

function userKey(prefix: string, userId: string): string {
  return `${prefix}${userId.trim() || 'default'}`
}

export function loadPinnedIds(
  userId: string,
  storage: Storage | undefined = getStorage(),
): string[] {
  return readStringList(userKey(PINNED_PREFIX, userId), storage)
}

export function togglePinnedId(
  userId: string,
  stackId: string,
  storage: Storage | undefined = getStorage(),
): string[] {
  const current = loadPinnedIds(userId, storage)
  const next = current.includes(stackId)
    ? current.filter((id) => id !== stackId)
    : [stackId, ...current]
  writeStringList(userKey(PINNED_PREFIX, userId), next, storage)
  return next
}

export function loadRecentIds(
  userId: string,
  storage: Storage | undefined = getStorage(),
): string[] {
  return readStringList(userKey(RECENT_PREFIX, userId), storage)
}

export function recordRecentId(
  userId: string,
  stackId: string,
  storage: Storage | undefined = getStorage(),
): string[] {
  const current = loadRecentIds(userId, storage)
  const next = [stackId, ...current.filter((id) => id !== stackId)].slice(0, MAX_RECENTS)
  writeStringList(userKey(RECENT_PREFIX, userId), next, storage)
  return next
}

/** Sorts launcher entries with Pinned first, then Recently opened, then alphabetical. */
export function sortEntriesByPrefs(
  entries: readonly CatalogStackEntry[],
  pinnedIds: readonly string[],
  recentIds: readonly string[],
): CatalogStackEntry[] {
  const pinned = new Set(pinnedIds)
  const recentOrder = new Map(recentIds.map((id, idx) => [id, idx]))
  return [...entries].sort((a, b) => {
    const aPin = pinned.has(a.id) ? 0 : 1
    const bPin = pinned.has(b.id) ? 0 : 1
    if (aPin !== bPin) {
      return aPin - bPin
    }
    const aRec = recentOrder.get(a.id)
    const bRec = recentOrder.get(b.id)
    if (aRec !== undefined && bRec !== undefined) {
      return aRec - bRec
    }
    if (aRec !== undefined) {
      return -1
    }
    if (bRec !== undefined) {
      return 1
    }
    return a.title.localeCompare(b.title, 'en', { numeric: true, sensitivity: 'base' })
  })
}

/** Builds a clean shareable deep-link URL (`?stack=<id>`) preserving current page origin & path. */
export function buildShareableStackUrl(
  baseHref: string,
  stackId: string,
  extraParams?: Readonly<Record<string, string>>,
): string {
  const url = new URL(baseHref)
  url.search = ''
  url.searchParams.set('stack', stackId)
  if (extraParams) {
    for (const [key, val] of Object.entries(extraParams)) {
      if (val.trim() !== '') {
        url.searchParams.set(key, val)
      }
    }
  }
  return url.toString()
}
