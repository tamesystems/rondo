import type { Candidate, Point } from '@tamesystems/rondo-ui'

import type { LogicExtensionStatement } from './component-codecs.ts'

// Stacking arithmetic for Logic Extension statement trees: reads one batch of current DOM box
// sizes, then computes every declared candidate's dragged-card landing without rendering the tree.

interface Box {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
}

interface MeasuredLane {
  readonly leftOffsetFromCard: number
  readonly contentLeftOffset: number
  readonly contentTopOffset: number
  readonly bottomInset: number
  readonly gap: number
  readonly emptyHeight: number
}

interface IfBranchMeta {
  readonly kind: 'if_else'
  readonly height: number
  readonly nestedTopOffset: number
  readonly nestedPaddingTop: number
  readonly twoCol: boolean
  readonly rowGap: number
  readonly nestedBottomInset: number
  readonly thenLane: MeasuredLane
  readonly elseLane: MeasuredLane
}

interface WhileBranchMeta {
  readonly kind: 'while_loop'
  readonly height: number
  readonly bodyTopOffset: number
  readonly laneBottomInset: number
  readonly body: MeasuredLane
}

interface LeafMeta {
  readonly kind: 'leaf'
  readonly height: number
}

type CardMeta = IfBranchMeta | WhileBranchMeta | LeafMeta

interface RootMeta {
  readonly top: number
  readonly left: number
  readonly gap: number
}

const DEFAULT_GAP = 6
const DEFAULT_EMPTY_HEIGHT = 16

function scaledBox(rect: DOMRect, hostRect: DOMRect, zoom: number): Box {
  return {
    left: (rect.left - hostRect.left) / zoom,
    top: (rect.top - hostRect.top) / zoom,
    width: rect.width / zoom,
    height: rect.height / zoom,
  }
}

function directChildrenWithAttribute(element: Element, attribute: string): HTMLElement[] {
  const found: HTMLElement[] = []
  for (const child of element.children) {
    if (child instanceof HTMLElement && child.hasAttribute(attribute)) {
      found.push(child)
    }
  }
  return found
}

function directChildWithAttribute(element: Element, attribute: string): HTMLElement | undefined {
  return directChildrenWithAttribute(element, attribute)[0]
}

function finiteNonNegative(...values: readonly number[]): boolean {
  return values.every((value) => Number.isFinite(value) && value >= 0)
}

function measureLaneGap(
  contentEl: HTMLElement,
  hostRect: DOMRect,
  zoom: number,
): number | undefined {
  const cardEls = directChildrenWithAttribute(contentEl, 'data-drag-id')
  if (cardEls.length < 2) {
    return DEFAULT_GAP
  }
  const firstEl = cardEls[0] as HTMLElement
  const secondEl = cardEls[1] as HTMLElement
  const first = scaledBox(firstEl.getBoundingClientRect(), hostRect, zoom)
  const second = scaledBox(secondEl.getBoundingClientRect(), hostRect, zoom)
  const gap = second.top - (first.top + first.height)
  if (!Number.isFinite(gap) || gap < -0.5) {
    return undefined
  }
  return Math.max(0, gap)
}

function measureEmptyHeight(
  contentEl: HTMLElement,
  contentBox: Box,
  hostRect: DOMRect,
  zoom: number,
): number {
  if (contentEl.hasAttribute('data-lex-empty')) {
    return contentBox.height
  }
  const candidates = Array.from(
    contentEl.ownerDocument.querySelectorAll<HTMLElement>('[data-lex-empty]'),
  )
  for (const candidate of candidates) {
    const height = scaledBox(candidate.getBoundingClientRect(), hostRect, zoom).height
    if (height > 0) {
      return height
    }
  }
  return DEFAULT_EMPTY_HEIGHT
}

function measureLane(
  laneEl: HTMLElement,
  cardBox: Box,
  hostRect: DOMRect,
  zoom: number,
): MeasuredLane | undefined {
  const laneBox = scaledBox(laneEl.getBoundingClientRect(), hostRect, zoom)
  const contentEl =
    directChildWithAttribute(laneEl, 'data-lex-list') ??
    directChildWithAttribute(laneEl, 'data-lex-empty')
  if (laneBox.width <= 0 || laneBox.height <= 0 || contentEl === undefined) {
    return undefined
  }
  const contentBox = scaledBox(contentEl.getBoundingClientRect(), hostRect, zoom)
  if (contentBox.height <= 0 && contentEl.hasAttribute('data-lex-empty')) {
    return undefined
  }
  const contentTopOffset = contentBox.top - laneBox.top
  const contentLeftOffset = contentBox.left - laneBox.left
  const bottomInset = laneBox.top + laneBox.height - (contentBox.top + contentBox.height)
  if (!finiteNonNegative(contentTopOffset, contentLeftOffset, bottomInset)) {
    return undefined
  }
  const gap = measureLaneGap(contentEl, hostRect, zoom)
  if (gap === undefined) {
    return undefined
  }
  return {
    leftOffsetFromCard: laneBox.left - cardBox.left,
    contentLeftOffset,
    contentTopOffset,
    bottomInset,
    gap,
    emptyHeight: measureEmptyHeight(contentEl, contentBox, hostRect, zoom),
  }
}

function directLane(el: Element, prefix: string): HTMLElement | undefined {
  return directChildrenWithAttribute(el, 'data-lex-lane').find(
    (child) => child.getAttribute('data-lex-lane')?.startsWith(prefix) === true,
  )
}

function measureIfCard(
  nested: HTMLElement,
  box: Box,
  hostRect: DOMRect,
  zoom: number,
): IfBranchMeta | undefined {
  const thenEl = directLane(nested, 'then:')
  const elseEl = directLane(nested, 'else:')
  if (thenEl === undefined || elseEl === undefined) {
    return undefined
  }
  const thenLane = measureLane(thenEl, box, hostRect, zoom)
  const elseLane = measureLane(elseEl, box, hostRect, zoom)
  if (thenLane === undefined || elseLane === undefined) {
    return undefined
  }
  const nestedBox = scaledBox(nested.getBoundingClientRect(), hostRect, zoom)
  const thenBox = scaledBox(thenEl.getBoundingClientRect(), hostRect, zoom)
  const elseBox = scaledBox(elseEl.getBoundingClientRect(), hostRect, zoom)
  if (nestedBox.height <= 0) {
    return undefined
  }
  const twoCol = Math.abs(elseBox.left - thenBox.left) > 0.5
  const nestedPaddingTop = thenBox.top - nestedBox.top
  const rowGap = twoCol ? 8 : elseBox.top - (thenBox.top + thenBox.height)
  if (!finiteNonNegative(nestedPaddingTop, rowGap)) {
    return undefined
  }
  const nestedBottomInset = box.top + box.height - (nestedBox.top + nestedBox.height)
  if (!finiteNonNegative(nestedBottomInset)) {
    return undefined
  }
  return {
    kind: 'if_else',
    height: box.height,
    nestedTopOffset: nestedBox.top - box.top,
    nestedPaddingTop,
    twoCol,
    rowGap,
    nestedBottomInset,
    thenLane,
    elseLane,
  }
}

function measureWhileCard(
  laneEl: HTMLElement,
  box: Box,
  hostRect: DOMRect,
  zoom: number,
): WhileBranchMeta | undefined {
  const lane = measureLane(laneEl, box, hostRect, zoom)
  if (lane === undefined) {
    return undefined
  }
  const laneBox = scaledBox(laneEl.getBoundingClientRect(), hostRect, zoom)
  const laneBottomInset = box.top + box.height - (laneBox.top + laneBox.height)
  if (!finiteNonNegative(laneBottomInset)) {
    return undefined
  }
  return {
    kind: 'while_loop',
    height: box.height,
    bodyTopOffset: laneBox.top - box.top,
    laneBottomInset,
    body: lane,
  }
}

function measureCard(el: HTMLElement, hostRect: DOMRect, zoom: number): CardMeta | undefined {
  const box = scaledBox(el.getBoundingClientRect(), hostRect, zoom)
  if (box.height <= 0 || box.width <= 0) {
    return undefined
  }
  const nested = directChildWithAttribute(el, 'data-lex-nested')
  if (nested !== undefined) {
    return measureIfCard(nested, box, hostRect, zoom)
  }
  const bodyLane = directLane(el, 'body:')
  if (bodyLane !== undefined) {
    return measureWhileCard(bodyLane, box, hostRect, zoom)
  }
  return { kind: 'leaf', height: box.height }
}

function measureRoot(hostEl: HTMLElement, hostRect: DOMRect, zoom: number): RootMeta | undefined {
  const rootList = hostEl.querySelector<HTMLElement>('[data-lex-list="root"]')
  if (rootList === null) {
    return undefined
  }
  const rootBox = scaledBox(rootList.getBoundingClientRect(), hostRect, zoom)
  const rootCards = directChildrenWithAttribute(rootList, 'data-drag-id')
  if (rootBox.width <= 0 || rootBox.height <= 0 || rootCards.length < 1) {
    return undefined
  }
  const gap = measureLaneGap(rootList, hostRect, zoom)
  if (gap === undefined) {
    return undefined
  }
  return { top: rootBox.top, left: rootBox.left, gap }
}

function measureCards(
  hostEl: HTMLElement,
  hostRect: DOMRect,
  zoom: number,
): Map<string, CardMeta> | undefined {
  const cardEls = Array.from(hostEl.querySelectorAll<HTMLElement>('[data-drag-id]'))
  if (cardEls.length < 2) {
    return undefined
  }
  const cards = new Map<string, CardMeta>()
  for (const cardEl of cardEls) {
    const id = cardEl.getAttribute('data-drag-id')
    if (id === null || id === '') {
      return undefined
    }
    const meta = measureCard(cardEl, hostRect, zoom)
    if (meta === undefined) {
      return undefined
    }
    cards.set(id, meta)
  }
  return cards
}

function laneHeight(
  lane: MeasuredLane,
  statements: readonly LogicExtensionStatement[],
  heightOf: (stmt: LogicExtensionStatement) => number,
): number {
  if (statements.length === 0) {
    return lane.contentTopOffset + lane.emptyHeight + lane.bottomInset
  }
  const inner =
    statements.reduce((sum, stmt) => sum + heightOf(stmt), 0) + (statements.length - 1) * lane.gap
  return lane.contentTopOffset + inner + lane.bottomInset
}

function cardHeight(
  stmt: LogicExtensionStatement,
  meta: CardMeta,
  heightOf: (item: LogicExtensionStatement) => number,
): number {
  if (meta.kind === 'leaf') {
    return meta.height
  }
  if (stmt.kind === 'while_loop' && meta.kind === 'while_loop') {
    return (
      meta.bodyTopOffset +
      laneHeight(meta.body, stmt.bodyStatements, heightOf) +
      meta.laneBottomInset
    )
  }
  if (stmt.kind === 'if_else' && meta.kind === 'if_else') {
    const thenH = laneHeight(meta.thenLane, stmt.thenStatements, heightOf)
    const elseH = laneHeight(meta.elseLane, stmt.elseStatements, heightOf)
    const nestedH = meta.twoCol ? Math.max(thenH, elseH) : thenH + meta.rowGap + elseH
    return meta.nestedTopOffset + meta.nestedPaddingTop + nestedH + meta.nestedBottomInset
  }
  throw new Error('Card metadata does not match statement kind')
}

function findCardAt(
  statements: readonly LogicExtensionStatement[],
  id: string,
):
  | {
      readonly stmt: LogicExtensionStatement
      readonly parent?: LogicExtensionStatement
      readonly lane?: 'then' | 'else' | 'body'
      readonly index: number
    }
  | undefined {
  for (const [index, stmt] of statements.entries()) {
    if (stmt.id === id) {
      return { stmt, index }
    }
    if (stmt.kind === 'if_else') {
      const inThen = findCardAt(stmt.thenStatements, id)
      if (inThen !== undefined) {
        return inThen.parent !== undefined ? inThen : { ...inThen, parent: stmt, lane: 'then' }
      }
      const inElse = findCardAt(stmt.elseStatements, id)
      if (inElse !== undefined) {
        return inElse.parent !== undefined ? inElse : { ...inElse, parent: stmt, lane: 'else' }
      }
    } else if (stmt.kind === 'while_loop') {
      const inBody = findCardAt(stmt.bodyStatements, id)
      if (inBody !== undefined) {
        return inBody.parent !== undefined ? inBody : { ...inBody, parent: stmt, lane: 'body' }
      }
    }
  }
  return undefined
}

function containsStatement(statements: readonly LogicExtensionStatement[], id: string): boolean {
  return findCardAt(statements, id) !== undefined
}

function computeOneCandidateLanding(
  candidateStatements: readonly LogicExtensionStatement[],
  actionId: string,
  cards: ReadonlyMap<string, CardMeta>,
  root: RootMeta,
): Point | undefined {
  if (!containsStatement(candidateStatements, actionId)) {
    return undefined
  }
  const heightCache = new Map<string, number>()
  const heightOf = (stmt: LogicExtensionStatement): number => {
    const cached = heightCache.get(stmt.id)
    if (cached !== undefined) {
      return cached
    }
    const meta = cards.get(stmt.id)
    if (meta === undefined) {
      throw new Error(`Missing measured card ${stmt.id}`)
    }
    const height = cardHeight(stmt, meta, heightOf)
    heightCache.set(stmt.id, height)
    return height
  }
  let found: Point | undefined
  const placeList = (
    list: readonly LogicExtensionStatement[],
    top: number,
    left: number,
    gap: number,
  ): void => {
    let y = top
    for (const stmt of list) {
      const height = heightOf(stmt)
      if (stmt.id === actionId) {
        found = { x: left, y }
      }
      placeCardChildren(stmt, y, left, heightOf, cards, placeList)
      y += height + gap
    }
  }
  placeList(candidateStatements, root.top, root.left, root.gap)
  return found
}

function placeCardChildren(
  stmt: LogicExtensionStatement,
  y: number,
  left: number,
  heightOf: (stmt: LogicExtensionStatement) => number,
  cards: ReadonlyMap<string, CardMeta>,
  placeList: (
    list: readonly LogicExtensionStatement[],
    top: number,
    left: number,
    gap: number,
  ) => void,
): void {
  const meta = cards.get(stmt.id)
  if (meta === undefined) {
    return
  }
  if (stmt.kind === 'if_else' && meta.kind === 'if_else') {
    const thenTop = y + meta.nestedTopOffset + meta.nestedPaddingTop
    const thenH = laneHeight(meta.thenLane, stmt.thenStatements, heightOf)
    const elseTop = meta.twoCol ? thenTop : thenTop + thenH + meta.rowGap
    placeList(
      stmt.thenStatements,
      thenTop + meta.thenLane.contentTopOffset,
      left + meta.thenLane.leftOffsetFromCard + meta.thenLane.contentLeftOffset,
      meta.thenLane.gap,
    )
    placeList(
      stmt.elseStatements,
      elseTop + meta.elseLane.contentTopOffset,
      left + meta.elseLane.leftOffsetFromCard + meta.elseLane.contentLeftOffset,
      meta.elseLane.gap,
    )
    return
  }
  if (stmt.kind === 'while_loop' && meta.kind === 'while_loop') {
    const bodyTop = y + meta.bodyTopOffset
    placeList(
      stmt.bodyStatements,
      bodyTop + meta.body.contentTopOffset,
      left + meta.body.leftOffsetFromCard + meta.body.contentLeftOffset,
      meta.body.gap,
    )
  }
}

export interface LexStackLayoutInput {
  readonly hostEl: HTMLElement
  readonly actionId: string
  readonly statements: readonly LogicExtensionStatement[]
  readonly candidates: readonly Candidate<
    { readonly id: string },
    readonly LogicExtensionStatement[]
  >[]
  readonly grab: Point
  readonly zoom: number
}

/**
 * Computes every candidate landing from one batched read of current DOM sizes. Returns undefined
 * when structural measurements are unavailable so the caller can fall back to DOM sampling.
 */
export function prepareLexStackLandings(
  options: LexStackLayoutInput,
): ReadonlyMap<string, Point> | undefined {
  const { hostEl, actionId, statements, candidates, grab, zoom } = options
  if (!(zoom > 0)) {
    return undefined
  }
  const hostRect = hostEl.getBoundingClientRect()
  if (hostRect.width <= 0 || hostRect.height <= 0) {
    return undefined
  }
  const root = measureRoot(hostEl, hostRect, zoom)
  const cards = measureCards(hostEl, hostRect, zoom)
  if (root === undefined || cards === undefined || !containsStatement(statements, actionId)) {
    return undefined
  }
  const landings = new Map<string, Point>()
  for (const candidate of candidates) {
    const found = computeOneCandidateLanding(candidate.state(), actionId, cards, root)
    if (found === undefined) {
      return undefined
    }
    landings.set(candidate.id, { x: found.x + grab.x, y: found.y + grab.y })
  }
  return landings
}

export function lexStatementPlacement(
  statements: readonly LogicExtensionStatement[],
  stmtId: string,
): { readonly laneKey: string; readonly index: number; readonly count: number } | undefined {
  const found = findCardAt(statements, stmtId)
  if (found === undefined) {
    return undefined
  }
  if (found.parent === undefined || found.lane === undefined) {
    return { laneKey: 'root', index: found.index, count: statements.length }
  }
  const parent = found.parent
  let count = 0
  if (parent.kind === 'if_else') {
    const group = found.lane === 'then' ? parent.thenStatements : parent.elseStatements
    count = group.length
  } else if (parent.kind === 'while_loop') {
    count = parent.bodyStatements.length
  }
  return { laneKey: `${parent.id}:${found.lane}`, index: found.index, count }
}
