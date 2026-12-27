import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'

// Code-derived feature inventory for R8 P2 breadth. Every reader asserts the shape of the
// source construct it parses and throws when that shape changes, so a refactor can never
// silently drop items from the inventory or invent them by hand.

export type InventoryCategory =
  | 'studio-screen'
  | 'studio-modal'
  | 'block'
  | 'action'
  | 'template'
  | 'command'
  | 'player-classic'
  | 'player-ignition'
  | 'player-android'
  | 'web-page'

export interface InventoryItem {
  readonly id: string
  readonly category: InventoryCategory
  readonly name: string
  readonly label?: string | undefined
  readonly stackTitle?: string | undefined
  readonly source: string
}

export interface FeatureInventory {
  readonly items: readonly InventoryItem[]
}

export class InventoryShapeError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'InventoryShapeError'
  }
}

function sourceText(root: string, relativePath: string): string {
  const path = resolve(root, relativePath)
  if (!existsSync(path)) {
    throw new InventoryShapeError(`Inventory source file is missing: ${relativePath}`)
  }
  return readFileSync(path, 'utf8')
}

function uniqueMatch(text: string, pattern: RegExp, label: string): RegExpExecArray {
  const globalPattern = pattern.global ? pattern : new RegExp(pattern.source, `${pattern.flags}g`)
  const matches = [...text.matchAll(globalPattern)]
  if (matches.length !== 1) {
    throw new InventoryShapeError(
      `Expected exactly one ${label} in inventory source, found ${matches.length}.`,
    )
  }
  const match = matches[0]
  if (match === undefined) {
    throw new InventoryShapeError(`Missing ${label} in inventory source.`)
  }
  return match as RegExpExecArray
}

function indexOfOrThrow(text: string, needle: string, label: string, fromIndex = 0): number {
  const index = text.indexOf(needle, fromIndex)
  if (index < 0) {
    throw new InventoryShapeError(`Expected ${label} in inventory source, not found.`)
  }
  return index
}

function literalUnionInAlias(source: string, aliasName: string): readonly string[] {
  const marker = `export type ${aliasName} =`
  const start = indexOfOrThrow(source, marker, `type alias ${aliasName}`)
  const bodyStart = start + marker.length
  const end = indexOfOrThrow(source, '\n\n', `end of type alias ${aliasName}`, bodyStart)
  const body = source.slice(bodyStart, end)
  return [...body.matchAll(/'([^']+)'/g)].map((match) => match[1] ?? '')
}

function propertyUnionInAlias(
  source: string,
  aliasName: string,
  property: string,
): readonly string[] {
  const marker = `export type ${aliasName} =`
  const start = indexOfOrThrow(source, marker, `type alias ${aliasName}`)
  const bodyStart = start + marker.length
  const end = indexOfOrThrow(source, '\n\n', `end of type alias ${aliasName}`, bodyStart)
  const body = source.slice(bodyStart, end)
  const pattern = new RegExp(`\\b${property}:\\s*'([^']+)'`, 'g')
  return [...body.matchAll(pattern)].map((match) => match[1] ?? '')
}

function bracketBlock(source: string, startNeedle: string, label: string): string {
  const start = indexOfOrThrow(source, startNeedle, label)
  const assignment = indexOfOrThrow(source, '= [', `${label} array initializer`, start)
  const open = assignment + 2
  let depth = 0
  for (let index = open; index < source.length; index += 1) {
    const char = source[index]
    if (char === '[') {
      depth += 1
    } else if (char === ']') {
      depth -= 1
      if (depth === 0) {
        return source.slice(open + 1, index)
      }
    }
  }
  throw new InventoryShapeError(`Unclosed array for ${label}.`)
}

function braceBlockAfter(source: string, needle: string, label: string): string {
  const start = indexOfOrThrow(source, needle, label)
  const open = indexOfOrThrow(source, '{', `${label} body opener`, start)
  let depth = 0
  for (let index = open; index < source.length; index += 1) {
    const char = source[index]
    if (char === '{') {
      depth += 1
    } else if (char === '}') {
      depth -= 1
      if (depth === 0) {
        return source.slice(open + 1, index)
      }
    }
  }
  throw new InventoryShapeError(`Unclosed block for ${label}.`)
}

function requireKinds(kinds: readonly string[], label: string): readonly string[] {
  if (kinds.length === 0) {
    throw new InventoryShapeError(`${label} yielded zero inventory items.`)
  }
  const unique = [...new Set(kinds)].toSorted((a, b) => a.localeCompare(b))
  if (unique.length !== kinds.length) {
    throw new InventoryShapeError(`${label} contains duplicate entries.`)
  }
  return unique
}

interface ItemInput {
  readonly id: string
  readonly category: InventoryCategory
  readonly name: string
  readonly label?: string | undefined
  readonly stackTitle?: string | undefined
  readonly source: string
}

function makeItems(
  category: InventoryCategory,
  prefix: string,
  values: readonly string[],
  source: string,
): readonly ItemInput[] {
  return values.map((name) => ({ id: `${prefix}:${name}`, category, name, source }))
}

function studioItems(root: string): readonly ItemInput[] {
  const appSource = sourceText(root, 'apps/studio/app/stacks/App.tsx')
  const modesBlock = bracketBlock(appSource, 'const MODES:', 'Studio MODES')
  const modes = requireKinds(
    [...modesBlock.matchAll(/\['([^']+)',\s*'[^']+'/g)].map((match) => match[1] ?? ''),
    'Studio MODES',
  )
  const modeLine = uniqueMatch(
    appSource,
    /^export type StagePreviewMode = ([^\n]+)$/m,
    'StagePreviewMode',
  )[1]
  const previews = requireKinds(
    [...(modeLine ?? '').matchAll(/'([^']+)'/g)].map((match) => match[1] ?? ''),
    'StagePreviewMode',
  )
  const discoverSource = sourceText(root, 'apps/studio/app/stacks/DiscoverPanel.tsx')
  const tabsBlock = bracketBlock(discoverSource, 'const CREATE_TABS:', 'Discover CREATE_TABS')
  const tabs = requireKinds(
    [...tabsBlock.matchAll(/\['([^']+)',/g)].map((match) => match[1] ?? ''),
    'Discover CREATE_TABS',
  )
  const overlayPath = 'apps/studio/app/stacks/studio/studio-overlay.ts'
  const panels = requireKinds(
    literalUnionInAlias(sourceText(root, overlayPath), 'StudioInitialPanel'),
    'StudioInitialPanel',
  )
  return [
    ...makeItems('studio-screen', 'studio:screen:mode', modes, 'apps/studio/app/stacks/App.tsx'),
    ...makeItems(
      'studio-screen',
      'studio:screen:preview',
      previews,
      'apps/studio/app/stacks/App.tsx',
    ),
    ...makeItems(
      'studio-screen',
      'studio:screen:discover',
      tabs,
      'apps/studio/app/stacks/DiscoverPanel.tsx',
    ),
    ...makeItems('studio-screen', 'studio:screen:panel', panels, overlayPath),
  ]
}

function studioModalItems(root: string): readonly ItemInput[] {
  const workbenchPath = 'apps/studio/app/stacks/workbench-overlay.ts'
  const workbenchSource = sourceText(root, workbenchPath)
  const workbenchKinds = requireKinds(
    literalUnionInAlias(workbenchSource, 'WorkbenchModalKind'),
    'WorkbenchModalKind',
  )
  const overlayPath = 'apps/studio/app/stacks/studio/studio-overlay.ts'
  const overlaySource = sourceText(root, overlayPath)
  const simpleKinds = requireKinds(
    literalUnionInAlias(overlaySource, 'StudioSimpleOverlayKind'),
    'StudioSimpleOverlayKind',
  )
  const activeKinds = requireKinds(
    propertyUnionInAlias(overlaySource, 'StudioActiveOverlay', 'kind').filter(
      (kind) => kind !== 'none',
    ),
    'StudioActiveOverlay',
  )
  const overlayKinds = requireKinds(
    [...simpleKinds, ...activeKinds].filter((kind) => kind !== 'none'),
    'Studio overlay kinds',
  )
  const overlap = overlayKinds.filter((kind) => workbenchKinds.includes(kind))
  if (overlap.length > 0) {
    throw new InventoryShapeError(
      `Studio overlay kinds overlap with workbench modal kinds: ${overlap.join(', ')}`,
    )
  }
  return [
    ...makeItems('studio-modal', 'studio:modal', workbenchKinds, workbenchPath),
    ...makeItems('studio-modal', 'studio:modal', overlayKinds, overlayPath),
  ]
}

function stackItems(root: string): readonly ItemInput[] {
  const specPath = 'packages/rondo-stacks/src/spec.ts'
  const specSource = sourceText(root, specPath)
  const blocks = requireKinds(
    propertyUnionInAlias(specSource, 'StackBlock', 'kind'),
    'StackBlock kinds',
  )
  const actions = requireKinds(
    propertyUnionInAlias(specSource, 'StackAction', 'type'),
    'StackAction types',
  )
  return [
    ...makeItems('block', 'block', blocks, specPath),
    ...makeItems('action', 'action', actions, specPath),
  ]
}

const TEMPLATE_BUILDER_FILES = [
  'apps/studio/app/stacks/templates.ts',
  'apps/studio/app/stacks/handheld-templates.ts',
  'apps/studio/app/stacks/ignition-templates.ts',
  'apps/studio/app/stacks/lighthouse-templates.ts',
  'apps/studio/app/stacks/lighthouse-wave3-templates.ts',
] as const

function templateStackTitle(buildName: string, root: string): string {
  for (const relativePath of TEMPLATE_BUILDER_FILES) {
    const source = sourceText(root, relativePath)
    const marker = `function ${buildName}(`
    if (!source.includes(marker)) {
      continue
    }
    const body = braceBlockAfter(source, marker, buildName)
    const meta = braceBlockAfter(body, 'meta: {', `${buildName} meta`)
    const title = uniqueMatch(meta, /(?:^|\n)\s*title:\s*'([^']+)',/, `${buildName} meta.title`)[1]
    if (title === undefined || title.trim() === '') {
      throw new InventoryShapeError(`${buildName} has an empty meta.title.`)
    }
    return title
  }
  throw new InventoryShapeError(`Template builder ${buildName} was not found in template source.`)
}

function templateItems(root: string): readonly ItemInput[] {
  const path = 'apps/studio/app/stacks/templates.ts'
  const source = sourceText(root, path)
  const block = bracketBlock(source, 'export const STACK_TEMPLATES:', 'STACK_TEMPLATES')
  const entries = [
    ...block.matchAll(/^\s{4}id: '([^']+)',\n\s{4}title: '([^']+)',[\s\S]*?^\s{4}build: (\w+),$/gm),
  ].map((match) => ({ id: match[1] ?? '', title: match[2] ?? '', build: match[3] ?? '' }))
  const ids = [...block.matchAll(/^\s{4}id: '([^']+)',$/gm)].map((match) => match[1] ?? '')
  if (entries.length === 0 || entries.length !== ids.length) {
    throw new InventoryShapeError(
      `STACK_TEMPLATES shape changed: ${ids.length} template ids and ${entries.length} parsed entries.`,
    )
  }
  requireKinds(ids, 'STACK_TEMPLATES')
  return entries.map((entry) => {
    const stackTitle = templateStackTitle(entry.build, root)
    if (stackTitle === '') {
      throw new InventoryShapeError(`Template ${entry.id} builder ${entry.build} has no title.`)
    }
    return {
      id: `template:${entry.id}`,
      category: 'template' as const,
      name: entry.id,
      label: entry.title,
      stackTitle,
      source: path,
    }
  })
}

function commandItems(root: string): readonly ItemInput[] {
  const path = 'packages/rondo-stacks/src/stack-session.ts'
  const typesPath = 'packages/rondo-stacks/src/session-types.ts'
  const source = sourceText(root, path)
  const typesSource = existsSync(resolve(root, typesPath)) ? sourceText(root, typesPath) : source
  const commandSource = typesSource.includes('export type SessionOperatorCommand =')
    ? typesSource
    : source
  const declared = requireKinds(
    propertyUnionInAlias(commandSource, 'SessionOperatorCommand', 'kind'),
    'SessionOperatorCommand',
  )
  const methodBody = braceBlockAfter(
    source,
    'async executeOperatorCommand(command: SessionOperatorCommand): Promise<unknown> {',
    'executeOperatorCommand',
  )
  const cases = requireKinds(
    [...methodBody.matchAll(/case '([^']+)':/g)].map((match) => match[1] ?? ''),
    'executeOperatorCommand cases',
  )
  if (declared.join('\n') !== cases.join('\n')) {
    throw new InventoryShapeError(
      `SessionOperatorCommand kinds (${declared.join(', ')}) do not match executeOperatorCommand cases (${cases.join(', ')}).`,
    )
  }
  return makeItems('command', 'command', cases, path)
}

function classicPlayerItems(root: string): readonly ItemInput[] {
  const path = 'apps/player/app/player/App.tsx'
  const source = sourceText(root, path)
  const names = requireKinds(
    [...source.matchAll(/^(?:export )?function (render[A-Z][A-Za-z0-9_]*)\(/gm)].map(
      (match) => match[1] ?? '',
    ),
    'Classic Player render functions',
  )
  return makeItems('player-classic', 'player:classic', names, path)
}

function ignitionPlayerItems(root: string): readonly ItemInput[] {
  const path = 'packages/rondo-ignition-web/src/IgnitionStackHost.tsx'
  const source = sourceText(root, path)
  const names = requireKinds(
    [...source.matchAll(/^(?:export )?function (render[A-Z][A-Za-z0-9_]*)\(/gm)].map(
      (match) => match[1] ?? '',
    ),
    'Ignition Player render functions',
  )
  return makeItems('player-ignition', 'player:ignition', names, path)
}

function listTsxFiles(root: string, relativeDir: string): readonly string[] {
  const full = resolve(root, relativeDir)
  if (!existsSync(full)) {
    throw new InventoryShapeError(`Inventory source directory is missing: ${relativeDir}`)
  }
  const out: string[] = []
  for (const entry of readdirSync(full).toSorted()) {
    const relative = `${relativeDir}/${entry}`
    const path = resolve(root, relative)
    if (statSync(path).isDirectory()) {
      out.push(...listTsxFiles(root, relative))
    } else if (entry.endsWith('.tsx') && !entry.endsWith('.test.tsx')) {
      out.push(relative)
    }
  }
  return out
}

function androidPlayerItems(root: string): readonly ItemInput[] {
  const found: { readonly name: string; readonly source: string }[] = []
  for (const relativePath of listTsxFiles(root, 'apps/player-android/src')) {
    const source = sourceText(root, relativePath)
    const pattern =
      /^(?:export )?function ([A-Z][A-Za-z0-9_]*(?:Screen|Modal|Sheet)|renderPlayerScreen)\(/gm
    for (const match of source.matchAll(pattern)) {
      found.push({ name: match[1] ?? '', source: relativePath })
    }
  }
  const names = found.map((entry) => entry.name)
  requireKinds(names, 'Android Player screen components')
  return found
    .toSorted((a, b) => a.name.localeCompare(b.name))
    .map((entry) => ({
      id: `player:android:${entry.name}`,
      category: 'player-android',
      name: entry.name,
      source: entry.source,
    }))
}

function webPageItems(root: string): readonly ItemInput[] {
  const path = 'apps/web/app/router.ts'
  const source = sourceText(root, path)
  const kinds = requireKinds(propertyUnionInAlias(source, 'WebRoute', 'kind'), 'WebRoute kinds')
  return makeItems('web-page', 'web:page', kinds, path)
}

export function deriveFeatureInventory(
  root = resolve(import.meta.dirname, '..', '..'),
): FeatureInventory {
  const collected: ItemInput[] = [
    ...studioItems(root),
    ...studioModalItems(root),
    ...stackItems(root),
    ...templateItems(root),
    ...commandItems(root),
    ...classicPlayerItems(root),
    ...ignitionPlayerItems(root),
    ...androidPlayerItems(root),
    ...webPageItems(root),
  ]
  const seen = new Set<string>()
  for (const item of collected) {
    if (seen.has(item.id)) {
      throw new InventoryShapeError(`Duplicate inventory item id "${item.id}".`)
    }
    seen.add(item.id)
  }
  const items = collected.map((item) => ({ ...item })).toSorted((a, b) => a.id.localeCompare(b.id))
  return { items }
}

export function inventorySummary(inventory: FeatureInventory): Readonly<Record<string, number>> {
  const counts: Record<string, number> = {}
  for (const item of inventory.items) {
    counts[item.category] = (counts[item.category] ?? 0) + 1
  }
  return counts
}
