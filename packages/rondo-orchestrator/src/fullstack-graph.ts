import { createGraph, getCycles, getPathNodes } from '@statelyai/graph'
import { toMermaidFlowchart } from '@statelyai/graph/mermaid'

import {
  compileStackIR,
  resolveStackTargets,
  type StackSpec,
  type StackTarget,
} from '@tamesystems/rondo-stacks/core'

import { walkOrchestrationSteps, type OrchestrationDocument } from './graph-ir.ts'

// End-to-End Full-Stack Graph Analyzer (`Stack Card` -> `Orchestration` -> `JDE Step / Object` + `PLC Tag`).
// Combines `compileStackIR` with `@statelyai/graph` so UI builders and JDE Orchestrator authors
// share one formal flow, cycle, dead-card, and blast-radius graph across every surface.

export type FullStackNodeKind = 'card' | 'orchestration' | 'jdeStep' | 'plcTag'

export interface FullStackGraphNode {
  readonly id: string
  readonly kind: FullStackNodeKind
  readonly label: string
}

export interface FullStackGraphEdge {
  readonly id: string
  readonly sourceId: string
  readonly targetId: string
  readonly label: string
}

export interface FullStackGraphReport {
  readonly stackId: string
  readonly stackTitle: string
  readonly targets: readonly StackTarget[]
  readonly nodes: readonly FullStackGraphNode[]
  readonly edges: readonly FullStackGraphEdge[]
  readonly unreachableCardIds: readonly string[]
  readonly cardCycles: readonly (readonly string[])[]
  readonly touchedOrchestrations: readonly string[]
  readonly touchedJdeObjects: readonly string[]
  readonly touchedPlcTags: readonly string[]
  readonly mermaidFlowchart: string
}

function normalizeLookupKey(raw: string): string {
  return raw.trim().toLowerCase()
}

function indexOrchestrationDocs(
  docs: readonly OrchestrationDocument[],
): ReadonlyMap<string, OrchestrationDocument> {
  const map = new Map<string, OrchestrationDocument>()
  for (const doc of docs) {
    map.set(normalizeLookupKey(doc.name), doc)
    map.set(normalizeLookupKey(doc.omwObjectName), doc)
  }
  return map
}

function addUniqueNode(
  nodes: Map<string, FullStackGraphNode>,
  id: string,
  kind: FullStackNodeKind,
  label: string,
): void {
  if (!nodes.has(id)) {
    nodes.set(id, { id, kind, label })
  }
}

function addUniqueEdge(
  edges: Map<string, FullStackGraphEdge>,
  sourceId: string,
  targetId: string,
  label: string,
): void {
  const id = `${sourceId}-->${targetId}:${label}`
  if (!edges.has(id)) {
    edges.set(id, { id, sourceId, targetId, label })
  }
}

function attachOrchestrationStepsToGraph(
  orchNodeId: string,
  doc: OrchestrationDocument,
  nodes: Map<string, FullStackGraphNode>,
  edges: Map<string, FullStackGraphEdge>,
  jdeObjects: Set<string>,
): void {
  walkOrchestrationSteps(doc.steps, (step) => {
    const objName = step.udoName || step.name
    const stepNodeId = `jde:${objName}`
    addUniqueNode(nodes, stepNodeId, 'jdeStep', `${step.type}: ${objName}`)
    addUniqueEdge(edges, orchNodeId, stepNodeId, step.type)
    jdeObjects.add(objName)
  })
}

function attachStackOrchestrations(
  spec: StackSpec,
  ir: ReturnType<typeof compileStackIR>,
  docIndex: ReadonlyMap<string, OrchestrationDocument>,
  nodes: Map<string, FullStackGraphNode>,
  edges: Map<string, FullStackGraphEdge>,
  touchedOrchestrations: Set<string>,
  touchedJdeObjects: Set<string>,
): void {
  for (const call of ir.orchestrationCalls) {
    const binding = spec.orchestrations[call.bindingKey]
    if (binding === undefined) {
      continue
    }
    const orchName =
      binding.dataService?.targetName ?? binding.formService?.formName ?? binding.name
    const orchNodeId = `orch:${orchName}`
    addUniqueNode(nodes, orchNodeId, 'orchestration', `${orchName} (${binding.mode})`)
    addUniqueEdge(edges, `card:${call.cardId}`, orchNodeId, call.trigger)
    touchedOrchestrations.add(orchName)
    if (binding.dataService !== undefined) {
      touchedJdeObjects.add(binding.dataService.targetName)
    }
    if (binding.formService !== undefined) {
      touchedJdeObjects.add(binding.formService.formName)
    }
    const matchedDoc = docIndex.get(normalizeLookupKey(binding.name))
    if (matchedDoc !== undefined) {
      attachOrchestrationStepsToGraph(orchNodeId, matchedDoc, nodes, edges, touchedJdeObjects)
    }
  }
}

function attachStackPlcTags(
  spec: StackSpec,
  ir: ReturnType<typeof compileStackIR>,
  nodes: Map<string, FullStackGraphNode>,
  edges: Map<string, FullStackGraphEdge>,
  touchedPlcTags: Set<string>,
): void {
  for (const ref of ir.tagRefs) {
    const tagSpec = spec.tags?.[ref.tagKey]
    const tagPath = tagSpec?.defaultPath ?? ref.tagKey
    const tagNodeId = `tag:${ref.tagKey}`
    addUniqueNode(nodes, tagNodeId, 'plcTag', `PLC: ${tagPath}`)
    touchedPlcTags.add(tagPath)
    const cardMatch = /^cards\.([^.]+)/.exec(ref.location)
    const cardId = cardMatch?.[1]
    if (cardId !== undefined && nodes.has(`card:${cardId}`)) {
      addUniqueEdge(edges, `card:${cardId}`, tagNodeId, ref.kind)
    }
  }
}

/**
 * Compiles a unified End-to-End Graph connecting Stack Cards, Navigation Edges,
 * JD Edwards Orchestrations, Orchestration Steps / JDE Objects, and Ignition PLC Tags
 * using `compileStackIR` + `@statelyai/graph`.
 */
export function analyzeFullStackGraph(
  spec: StackSpec,
  orchestrations: readonly OrchestrationDocument[] = [],
): FullStackGraphReport {
  const ir = compileStackIR(spec)
  const docIndex = indexOrchestrationDocs(orchestrations)
  const nodes = new Map<string, FullStackGraphNode>()
  const edges = new Map<string, FullStackGraphEdge>()
  const touchedOrchestrations = new Set<string>()
  const touchedJdeObjects = new Set<string>()
  const touchedPlcTags = new Set<string>()

  for (const card of spec.cards) {
    addUniqueNode(nodes, `card:${card.id}`, 'card', card.title)
  }
  for (const edge of ir.cardEdges) {
    if (nodes.has(`card:${edge.fromCardId}`) && nodes.has(`card:${edge.toCardId}`)) {
      addUniqueEdge(edges, `card:${edge.fromCardId}`, `card:${edge.toCardId}`, edge.presentation)
    }
  }
  attachStackOrchestrations(
    spec,
    ir,
    docIndex,
    nodes,
    edges,
    touchedOrchestrations,
    touchedJdeObjects,
  )
  attachStackPlcTags(spec, ir, nodes, edges, touchedPlcTags)

  const nodeList = [...nodes.values()]
  const edgeList = [...edges.values()]
  const cardOnlyGraph = createGraph({
    id: `${spec.meta.id}-cards`,
    nodes: spec.cards.map((c) => ({ id: c.id, label: c.title })),
    edges: ir.cardEdges
      .filter((e) => nodes.has(`card:${e.fromCardId}`) && nodes.has(`card:${e.toCardId}`))
      .map((e, i) => ({
        id: `nav-${i}`,
        sourceId: e.fromCardId,
        targetId: e.toCardId,
        label: e.presentation,
      })),
  })
  const fullGraph = createGraph({
    id: spec.meta.id,
    nodes: nodeList.map((n) => ({ id: n.id, label: n.label })),
    edges: edgeList.map((e) => ({
      id: e.id,
      sourceId: e.sourceId,
      targetId: e.targetId,
      label: e.label,
    })),
  })

  return {
    stackId: spec.meta.id,
    stackTitle: spec.meta.title,
    targets: resolveStackTargets(spec),
    nodes: nodeList,
    edges: edgeList,
    unreachableCardIds: ir.unreachableCardIds,
    cardCycles: getCycles(cardOnlyGraph).map((cycle) => getPathNodes(cycle).map((n) => n.id)),
    touchedOrchestrations: [...touchedOrchestrations].sort(),
    touchedJdeObjects: [...touchedJdeObjects].sort(),
    touchedPlcTags: [...touchedPlcTags].sort(),
    mermaidFlowchart: toMermaidFlowchart(fullGraph),
  }
}
