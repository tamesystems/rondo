import { describe, expect, it } from 'vite-plus/test'

import { collectSpecReferencedRoles } from './jde-roles.ts'
import { lintStackSpec } from './lint.ts'
import type { StackSpec } from './spec.ts'
import { compileStackIR, findFirstScanFieldInCard } from './stack-ir.ts'

function buildDeepNestedSpec(): StackSpec {
  return {
    version: 1,
    meta: { id: 'deep-ir-test', title: 'Deep IR Coverage', targets: ['ignition'] },
    tags: {
      scaleWeight: { label: 'Scale', mode: 'read', dataType: 'number' },
    },
    orchestrations: {
      lookupRows: { name: 'ORCH_LOOKUP', label: 'Lookup', mode: 'query', inputFormat: 'inputs' },
      metricDrill: { name: 'ORCH_DRILL', label: 'Drill', mode: 'query', inputFormat: 'inputs' },
    },
    initialState: { rows: [] },
    initialCard: 'home',
    cards: [
      {
        id: 'home',
        title: 'Home',
        guard: {
          allow: { op: 'tagGood', tag: 'missingGuardTag' },
          message: 'Requires good tag',
        },
        blocks: [
          {
            kind: 'section',
            id: 'sec-1',
            title: 'Section',
            blocks: [
              {
                kind: 'metrics',
                id: 'met-1',
                items: [
                  {
                    id: 'm-count',
                    label: 'Count',
                    rowsPath: 'rows',
                    aggregate: 'count',
                    where: { op: 'hasRole', role: 'METRICS_MGR' },
                    onClick: [
                      {
                        type: 'callOrchestration',
                        binding: 'metricDrill',
                        inputs: { Key: 'A' },
                        targetStateKey: 'rows',
                      },
                      { type: 'navigate', cardId: 'detail' },
                    ],
                  },
                ],
              },
              {
                kind: 'form',
                id: 'f-1',
                fields: [
                  {
                    id: 'scan-1',
                    kind: 'scan',
                    label: 'Scan',
                    stateKey: 'scanVal',
                    onScan: [
                      {
                        type: 'callOrchestration',
                        binding: 'lookupRows',
                        inputs: { Barcode: { $state: 'scanVal' } },
                        targetStateKey: 'rows',
                      },
                    ],
                  },
                ],
                validations: [
                  {
                    id: 'v-1',
                    when: { op: 'hasRole', role: 'FORM_AUDITOR' },
                    message: {
                      $cond: { op: 'hasRole', role: 'COND_ROLE' },
                      whenTrue: 'A',
                      whenFalse: 'B',
                    },
                  },
                ],
                actions: [],
              },
            ],
          },
          {
            kind: 'table',
            id: 't-1',
            title: 'Rows',
            rowsPath: 'rows',
            columns: [{ key: 'ID', label: 'ID' }],
            rowRules: [
              {
                id: 'rr-1',
                when: { op: 'hasRole', role: 'ROW_SUPERVISOR' },
                tone: 'warning',
              },
            ],
          },
        ],
      },
      {
        id: 'detail',
        title: 'Detail',
        blocks: [],
      },
      {
        id: 'orphan',
        title: 'Orphan Card',
        blocks: [],
      },
    ],
  }
}

describe('compileStackIR & unified AST walker', () => {
  it('discovers nested roles, guard tags, section/metric/onScan calls, scan fields, and unreachable cards in one pass', () => {
    const spec = buildDeepNestedSpec()
    const ir = compileStackIR(spec)

    // Roles inside metrics.where, form.validations, $cond inside message, and table.rowRules
    expect(collectSpecReferencedRoles(spec).sort()).toEqual([
      'COND_ROLE',
      'FORM_AUDITOR',
      'METRICS_MGR',
      'ROW_SUPERVISOR',
    ])

    // Orchestrations inside metrics.items[].onClick and form.fields[].onScan inside a section
    const callBindings = ir.orchestrationCalls.map((c) => c.bindingKey).sort()
    expect(callBindings).toEqual(['lookupRows', 'metricDrill'])

    // Unknown tag inside card.guard caught by lintStackSpec via IR
    const lintCodes = lintStackSpec(spec).map((f) => `${f.code}@${f.location}`)
    expect(lintCodes).toContain('IGNITION_UNKNOWN_TAG@cards.home.guard')

    // Card reachability analysis detects reachable vs unreachable orphan cards
    expect([...ir.reachableCardIds].sort()).toEqual(['detail', 'home'])
    expect(ir.unreachableCardIds).toEqual(['orphan'])

    // Shared scan-field finder reaches into nested sections
    expect(findFirstScanFieldInCard(spec.cards[0]!)?.id).toBe('scan-1')
  })
})
