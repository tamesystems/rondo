import { describe, expect, it } from 'vite-plus/test'

import { HELD_ORDERS_STACK } from '@tamesystems/rondo-stacks'

import { buildCopilotMessages } from './AiCopilotDrawer.tsx'
import { buildSelectiveProposalSpec, computeCanvasGhostDiff } from './copilot-diff.ts'

describe('AiCopilotDrawer selection, contract, and redaction guarantees', () => {
  it('injects active selection & metadata contracts while redacting all live JDE row values from traces', () => {
    const messages = buildCopilotMessages(HELD_ORDERS_STACK, [], 'Explain and fix the failure', {
      selection: { kind: 'card', cardId: HELD_ORDERS_STACK.initialCard },
      lastFailedTrace: {
        id: 't-err-1',
        time: '13:00:00',
        orchestration: 'DEMO_ORCH_RELEASE_HOLD',
        mode: 'write',
        status: 'error',
        durationMs: 85,
        inputs: { OrderNumber: '00998877', CustomerName: 'CONTOSO_PRIVATE_LLC', Amount: 42500.75 },
        reply: {
          jde__status: 'ERROR',
          rows: [{ F4201_DOCO: '00998877', F4201_AN8: '777123', F4201_OTOT: 42500.75 }],
        },
        errorMessage: 'Credit limit exceeded for CONTOSO_PRIVATE_LLC',
      },
    })
    const systemPrompt = messages[0]?.content ?? ''
    expect(systemPrompt).toContain(`Selected scope: Card "${HELD_ORDERS_STACK.initialCard}"`)
    expect(systemPrompt).toContain('Binding contracts (metadata only):')
    expect(systemPrompt).toContain('"jde__status": "ERROR"')
    expect(systemPrompt).toContain('"F4201_DOCO"')
    // Hard invariant: zero live row values or business identifiers reach LLM prompts
    expect(systemPrompt).not.toContain('00998877')
    expect(systemPrompt).not.toContain('CONTOSO_PRIVATE_LLC')
    expect(systemPrompt).not.toContain('777123')
    expect(systemPrompt).not.toContain('42500.75')
  })

  it('supports per-change accept/reject and computes inline canvas ghost-diff status per block', () => {
    const cardId = HELD_ORDERS_STACK.initialCard
    const rawPatchJson = JSON.stringify([
      {
        op: 'addBlock',
        cardId,
        block: {
          kind: 'banner',
          id: 'ai-notice-1',
          tone: 'info',
          title: 'First AI Banner',
          message: 'Keep this banner',
        },
      },
      {
        op: 'addBlock',
        cardId,
        block: {
          kind: 'banner',
          id: 'ai-notice-2',
          tone: 'warning',
          title: 'Second AI Banner',
          message: 'Reject this banner',
        },
      },
    ])

    // Reject operation index 1 (keep only index 0)
    const selective = buildSelectiveProposalSpec(HELD_ORDERS_STACK, rawPatchJson, new Set([1]))
    expect(selective.ok).toBe(true)
    expect(selective.selectiveSupported).toBe(true)
    expect(selective.items.map((i) => i.accepted)).toEqual([true, false])
    expect(selective.nextSpec).toBeDefined()
    expect(selective.ghostDiff[`${cardId}:ai-notice-1`]).toBe('added')
    expect(selective.ghostDiff[`${cardId}:ai-notice-2`]).toBeUndefined()

    const diffCheck = computeCanvasGhostDiff(
      HELD_ORDERS_STACK,
      selective.nextSpec ?? HELD_ORDERS_STACK,
    )
    expect(diffCheck[`${cardId}:ai-notice-1`]).toBe('added')
  })
})
