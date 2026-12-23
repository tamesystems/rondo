// In-memory F00165 Media Object and F55STACKS Mode A catalog state.
// The World never signs or parses signed Stack envelopes; bytes are stored and served verbatim.

export interface MediaObjectItemRecord {
  readonly sequence: number
  readonly itemName: string
  readonly type: 'TEXT'
  readonly bytes: Uint8Array
}

export interface MediaObjectRecord {
  readonly structure: string
  readonly key: readonly string[]
  readonly items: readonly MediaObjectItemRecord[]
}

export interface CatalogRow {
  readonly stackId: string
  readonly role: string
  readonly title: string
  readonly subtitle: string
  readonly category: string
  readonly mediaObjectKey: string
  readonly mode: 'QUERY' | 'MUTATION'
  readonly status: 'DRAFT' | 'PUBLISHED'
  readonly version: string
  readonly notes: string
}

export interface F4211Row {
  readonly doco: string
  readonly dcto: string
  readonly lnid: string
  readonly litm: string
  readonly mcu: string
  readonly uorg: string
}

export interface InsertF4211RowInput {
  readonly doco: string
  readonly dcto?: string | undefined
  readonly lnid?: string | undefined
  readonly litm: string
  readonly mcu?: string | undefined
  readonly uorg: string
}

export type RollbackCatalogResult =
  | {
      readonly ok: true
      readonly mediaObjectKey: string
      readonly bytes: Uint8Array
      readonly updatedRows: number
    }
  | { readonly ok: false; readonly message: string }

export interface SeedPublishedStackInput {
  readonly stackId: string
  readonly title: string
  readonly subtitle?: string | undefined
  readonly category?: string | undefined
  readonly role?: string | undefined
  readonly mode?: 'QUERY' | 'MUTATION' | undefined
  readonly status?: 'DRAFT' | 'PUBLISHED' | undefined
  readonly version?: string | undefined
  readonly mediaObjectKey?: string | undefined
  readonly notes?: string | undefined
  readonly specBytes: Uint8Array | string
}

function normalizeStructure(structure: string): string {
  return structure.trim().toUpperCase()
}

function normalizeKey(key: readonly string[]): readonly string[] {
  return key.map((part) => part.trim())
}

function mediaLookupKey(structure: string, key: readonly string[]): string {
  return `${normalizeStructure(structure)}\u0000${normalizeKey(key).join('\u0001')}`
}

function catalogLookupKey(stackId: string, role: string): string {
  return `${stackId}\u0000${role}`
}

function catalogArchiveKey(stackId: string, role: string, version: string): string {
  return `${stackId}\u0000${role}\u0000${version}`
}

function trimmedOr(raw: string | undefined, fallback: string): string {
  const trimmed = raw?.trim()
  return trimmed === undefined || trimmed === '' ? fallback : trimmed
}

function toBytes(value: Uint8Array | string): Uint8Array {
  if (typeof value === 'string') {
    return new TextEncoder().encode(value)
  }
  return new Uint8Array(value)
}

export class WorldState {
  readonly #media = new Map<string, MediaObjectRecord>()
  readonly #catalog = new Map<string, CatalogRow>()
  readonly #catalogArchive = new Map<string, CatalogRow>()
  readonly #f4211: F4211Row[] = []

  readMediaObjectBytes(structure: string, key: readonly string[]): Uint8Array | undefined {
    const record = this.#media.get(mediaLookupKey(structure, key))
    const item = record?.items.at(-1)
    return item === undefined ? undefined : new Uint8Array(item.bytes)
  }

  readMediaObjectText(structure: string, key: readonly string[]): string | undefined {
    const bytes = this.readMediaObjectBytes(structure, key)
    return bytes === undefined ? undefined : new TextDecoder().decode(bytes)
  }

  listMediaObjectRecords(): readonly MediaObjectRecord[] {
    return [...this.#media.values()].map((record) => ({
      structure: record.structure,
      key: record.key,
      items: record.items.map((item) => ({ ...item, bytes: new Uint8Array(item.bytes) })),
    }))
  }

  catalogEntries(): readonly CatalogRow[] {
    return [...this.#catalog.values()].map((row) => ({ ...row }))
  }

  writeMediaObjectBytes(
    structure: string,
    key: readonly string[],
    bytes: Uint8Array | string,
    itemName = 'GT55STACKS',
  ): void {
    const lookup = mediaLookupKey(structure, key)
    const nextItem: MediaObjectItemRecord = {
      sequence: 1,
      itemName,
      type: 'TEXT',
      bytes: toBytes(bytes),
    }
    this.#media.set(lookup, {
      structure: normalizeStructure(structure),
      key: normalizeKey(key),
      items: [nextItem],
    })
  }

  appendMediaObjectText(
    structure: string,
    key: readonly string[],
    text: string,
    itemName = 'Note',
  ): number {
    const lookup = mediaLookupKey(structure, key)
    const existing = this.#media.get(lookup)
    const items = existing?.items ?? []
    const sequence = items.length + 1
    this.#media.set(lookup, {
      structure: normalizeStructure(structure),
      key: normalizeKey(key),
      items: [
        ...items,
        { sequence, itemName, type: 'TEXT', bytes: new TextEncoder().encode(text) },
      ],
    })
    return sequence
  }

  writeCatalogRow(row: CatalogRow): void {
    const copy = { ...row }
    this.#catalog.set(catalogLookupKey(row.stackId, row.role), copy)
    this.#catalogArchive.set(catalogArchiveKey(row.stackId, row.role, row.version), copy)
  }

  rollbackCatalogVersion(stackId: string, targetVersion: string): RollbackCatalogResult {
    const cleanStackId = stackId.trim()
    const cleanVersion = targetVersion.trim()
    const mediaObjectKey = `${cleanStackId}_v${cleanVersion}`
    const archivedBytes = this.readMediaObjectBytes('GT55STACKS', [mediaObjectKey])
    if (archivedBytes === undefined) {
      return {
        ok: false,
        message: `Archived Media Object "${mediaObjectKey}" was not found in GT55STACKS.`,
      }
    }
    this.writeMediaObjectBytes('GT55STACKS', [cleanStackId], archivedBytes, 'GT55STACKS')
    let updatedRows = 0
    for (const [key, row] of this.#catalog.entries()) {
      if (row.stackId !== cleanStackId) {
        continue
      }
      const archivedRow = this.#catalogArchive.get(
        catalogArchiveKey(cleanStackId, row.role, cleanVersion),
      )
      this.#catalog.set(
        key,
        archivedRow !== undefined
          ? { ...archivedRow, version: cleanVersion, mediaObjectKey }
          : { ...row, version: cleanVersion, mediaObjectKey },
      )
      updatedRows += 1
    }
    return { ok: true, mediaObjectKey, bytes: archivedBytes, updatedRows }
  }

  f4211Rows(): readonly F4211Row[] {
    return this.#f4211.map((row) => ({ ...row }))
  }

  insertF4211Row(input: InsertF4211RowInput): F4211Row {
    const lnid = trimmedOr(input.lnid, String((this.#f4211.length + 1) * 1000))
    const row: F4211Row = {
      doco: input.doco.trim(),
      dcto: trimmedOr(input.dcto, 'SO'),
      lnid,
      litm: input.litm.trim(),
      mcu: trimmedOr(input.mcu, '00030'),
      uorg: input.uorg.trim(),
    }
    this.#f4211.push(row)
    return { ...row }
  }

  publishedCatalogRowsForRole(role: string): readonly CatalogRow[] {
    const cleanRole = role.trim() || '*ALL'
    return [...this.#catalog.values()]
      .filter((row) => row.role.trim().toUpperCase() === cleanRole.toUpperCase())
      .filter((row) => row.status === 'PUBLISHED')
      .map((row) => ({ ...row }))
  }

  seedPublishedStack(input: SeedPublishedStackInput): void {
    const version = trimmedOr(input.version, '1.0.0')
    const mediaObjectKey = trimmedOr(input.mediaObjectKey, `${input.stackId}_v${version}`)
    const bytes = toBytes(input.specBytes)
    this.writeMediaObjectBytes('GT55STACKS', [mediaObjectKey], bytes, 'GT55STACKS')
    this.writeMediaObjectBytes('GT55STACKS', [input.stackId], bytes, 'GT55STACKS')
    this.writeCatalogRow({
      stackId: input.stackId,
      role: trimmedOr(input.role, '*ALL'),
      title: input.title,
      subtitle: input.subtitle ?? '',
      category: trimmedOr(input.category, 'Operations'),
      mediaObjectKey,
      mode: input.mode ?? 'QUERY',
      status: input.status ?? 'PUBLISHED',
      version,
      notes: input.notes ?? '',
    })
  }
}
