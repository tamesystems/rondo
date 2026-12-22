// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { describe, expect, it, vi } from 'vite-plus/test'

import { OutcomeUnknownError, type EnterpriseOne } from '@tamesystems/rondo-host'

import {
  evaluateExpr,
  evaluatePredicate,
  evaluateText,
  StackSession,
  type HostOperatingContext,
  type StackSpec,
} from './core.ts'
import { StackRenderer } from './StackRenderer.tsx'
import { createMemoryStackRuntimeEnv } from './testing.ts'

const originalInsertRule = Reflect.get(CSSStyleSheet.prototype, 'insertRule') as (
  rule: string,
  index?: number,
) => number
CSSStyleSheet.prototype.insertRule = function safeInsertRule(rule: string, index?: number) {
  try {
    return originalInsertRule.call(this, rule, index)
  } catch {
    return 0
  }
}

function makeEnterpriseOne(
  callMock: ReturnType<typeof vi.fn> = vi.fn().mockResolvedValue({ jde__status: 'SUCCESS' }),
): EnterpriseOne {
  return {
    user: {
      userId: 'OPR01',
      userName: 'Dock Operator',
      environment: 'JDV920',
      role: '*ALL',
    },
    client: {
      invoke: callMock,
    },
  } as unknown as EnterpriseOne
}

function makeReceivingSpec(): StackSpec {
  return {
    version: 1,
    meta: {
      id: 'wave3-receiving',
      title: 'PO Receiving',
      requiredEntitlements: ['RECEIVING'],
      draft: {
        scopeKey: { $state: 'poNumber' },
        keys: ['stagedQty'],
        resume: 'prompt',
      },
    },
    orchestrations: {
      postReceipt: {
        name: 'ORCH_POST_RECEIPT',
        label: 'Post Receipt',
        mode: 'mutation',
        inputFormat: 'inputs',
      },
    },
    initialState: {
      poNumber: 'PO-100',
      stagedQty: '0',
    },
    initialCard: 'main',
    cards: [
      {
        id: 'main',
        title: 'Receive',
        blocks: [
          {
            kind: 'banner',
            id: 'branch-banner',
            tone: 'info',
            title: { $template: 'Active MCU: {{user.branchPlant}}' },
            message: {
              $cond: { op: 'hasEntitlement', entitlement: 'RECEIVING' },
              whenTrue: 'Receiving authorized',
              whenFalse: 'View-only mode',
            },
          },
          {
            kind: 'form',
            id: 'receive-form',
            fields: [
              {
                id: 'qty',
                label: 'Quantity',
                kind: 'text',
                stateKey: 'stagedQty',
              },
            ],
            actions: [
              {
                id: 'post-btn',
                label: 'Post Receipt',
                variant: 'primary',
                actions: [
                  {
                    type: 'callOrchestration',
                    binding: 'postReceipt',
                    inputs: {
                      BranchPlant: { $user: 'branchPlant' },
                      Quantity: { $state: 'stagedQty' },
                    },
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  }
}

describe('Wave 3.3: $user.branchPlant, host operating context, entitlements, and branch isolation', () => {
  it('evaluates $user.branchPlant and {{user.branchPlant}} preserving leading zeros and evaluates hasEntitlement fail-closed', () => {
    const e1 = makeEnterpriseOne()
    const opCtx: HostOperatingContext = {
      branchPlant: '00030',
      employeeId: '00421',
      entitlements: ['RECEIVING', 'PICK_PACK'],
    }
    const evalCtx = { state: {}, user: e1.user, operatingContext: opCtx }

    expect(evaluateExpr({ $user: 'branchPlant' }, evalCtx)).toBe('00030')
    expect(evaluateText({ $template: 'MCU={{user.branchPlant}}' }, evalCtx)).toBe('MCU=00030')
    expect(evaluatePredicate({ op: 'hasEntitlement', entitlement: 'receiving' }, evalCtx)).toBe(
      true,
    )
    expect(evaluatePredicate({ op: 'hasEntitlement', entitlement: 'CYCLE_COUNT' }, evalCtx)).toBe(
      false,
    )
    expect(
      evaluatePredicate(
        { op: 'hasEntitlement', entitlement: 'RECEIVING' },
        { state: {}, user: e1.user },
      ),
    ).toBe(false)
  })

  it('enforces meta.requiredEntitlements fail-closed at mutation dispatch', async () => {
    const callMock = vi.fn().mockResolvedValue({ jde__status: 'SUCCESS' })
    const e1 = makeEnterpriseOne(callMock)
    const env = createMemoryStackRuntimeEnv('entitlement-test', { effectMode: 'live' })
    const session = new StackSession(() => {}, env)
    session.setOperatingContext({
      branchPlant: '00030',
      entitlements: ['PICK_PACK'],
    })
    session.sync(makeReceivingSpec(), e1)
    session.startCurrentCard()

    expect(session.snapshot.entitlementDenied).toContain('RECEIVING')

    const outcome = await session.runActions([
      {
        type: 'callOrchestration',
        binding: 'postReceipt',
        inputs: { BranchPlant: { $user: 'branchPlant' }, Quantity: '5' },
      },
    ])
    expect(outcome).toBe('halted')
    expect(callMock).not.toHaveBeenCalled()
    expect(session.snapshot.notice?.headline).toContain('missing workflow entitlement')

    // Granting the required entitlement unlocks dispatch with leading-zero branchPlant.
    session.setOperatingContext({
      branchPlant: '00030',
      entitlements: ['RECEIVING'],
    })
    expect(session.snapshot.entitlementDenied).toBeUndefined()
    const allowed = await session.runActions([
      {
        type: 'callOrchestration',
        binding: 'postReceipt',
        inputs: { BranchPlant: { $user: 'branchPlant' }, Quantity: '5' },
      },
    ])
    expect(allowed).toBe('completed')
    expect(callMock).toHaveBeenCalledTimes(1)
    const payload = callMock.mock.calls[0]?.[1] as {
      readonly inputs?: readonly { readonly name: string; readonly value: string }[]
    }
    expect(payload.inputs).toContainEqual({ name: 'BranchPlant', value: '00030' })
  })

  it('scopes drafts and unconfirmed mutation checkpoints strictly per originating branch when switching among authorized branches', async () => {
    let shouldTimeout = true
    const callMock = vi.fn().mockImplementation(async () => {
      if (shouldTimeout) {
        throw new OutcomeUnknownError('Network timeout after send')
      }
      return { jde__status: 'SUCCESS' }
    })
    const e1 = makeEnterpriseOne(callMock)
    const env = createMemoryStackRuntimeEnv('branch-isolation-test', { effectMode: 'live' })
    const spec = makeReceivingSpec()

    const session = new StackSession(() => {}, env)
    session.setOperatingContext({
      branchPlant: '00030',
      entitlements: ['RECEIVING'],
      authorizedBranches: [
        { code: '00030', label: 'Dallas' },
        { code: '00040', label: 'Chicago' },
      ],
    })
    session.sync(spec, e1)
    session.startCurrentCard()

    // Stage a draft and produce an unconfirmed write checkpoint in branch 00030.
    session.setState('stagedQty', '12')
    await new Promise((r) => setTimeout(r, 15))
    await session.runActions([
      {
        type: 'callOrchestration',
        binding: 'postReceipt',
        inputs: { BranchPlant: { $user: 'branchPlant' }, Quantity: { $state: 'stagedQty' } },
      },
    ])
    expect(session.snapshot.pendingReconcile).toBeDefined()

    // Unauthorized branch switch is rejected fail-closed.
    expect(session.switchBranchPlant('99999')).toBe(false)
    expect(session.snapshot.operatingContext.branchPlant).toBe('00030')

    // Switching to authorized branch 00040 isolates 00030's checkpoint and draft.
    expect(session.switchBranchPlant('00040')).toBe(true)
    await new Promise((r) => setTimeout(r, 15))
    expect(session.snapshot.operatingContext.branchPlant).toBe('00040')
    expect(session.snapshot.pendingReconcile).toBeUndefined()
    expect(session.snapshot.pendingDraft).toBeUndefined()

    // Branch 00040 can post cleanly without touching branch 00030's pending checkpoint.
    shouldTimeout = false
    const res00040 = await session.runActions([
      {
        type: 'callOrchestration',
        binding: 'postReceipt',
        inputs: { BranchPlant: { $user: 'branchPlant' }, Quantity: '3' },
      },
    ])
    expect(res00040).toBe('completed')

    // Switching back to 00030 restores BOTH 00030's unconfirmed checkpoint and 00030's draft!
    expect(session.switchBranchPlant('00030')).toBe(true)
    await new Promise((r) => setTimeout(r, 15))
    expect(session.snapshot.pendingReconcile).toBeDefined()
    expect(session.snapshot.pendingDraft?.values.stagedQty).toBe('12')
  })

  it('renders the Redwood operating context bar, branch switcher, and entitlement banner in StackRenderer', async () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const switched: string[] = []
    const root = createRoot(container)
    const e1 = makeEnterpriseOne()
    const env = createMemoryStackRuntimeEnv('renderer-op-ctx', { effectMode: 'live' })

    root.render(
      <StackRenderer
        effectMode="live"
        spec={makeReceivingSpec()}
        enterpriseOne={e1}
        runtimeEnv={env}
        operatingContext={{
          branchPlant: '00030',
          employeeId: '00421',
          workCenter: 'DOCK-A',
          entitlements: ['VIEW_ONLY'],
          authorizedBranches: [
            { code: '00030', label: 'Dallas' },
            { code: '00040', label: 'Chicago' },
          ],
        }}
        onSwitchBranchPlant={(code) => switched.push(code)}
      />,
    )
    await new Promise((r) => setTimeout(r, 20))

    expect(container.textContent).toContain('00421')
    expect(container.textContent).toContain('DOCK-A')
    expect(container.textContent).toContain('Active MCU: 00030')
    expect(container.textContent).toContain('Read-only — missing workflow entitlement')

    const select = container.querySelector(
      '#stack-branch-plant-switcher',
    ) as HTMLSelectElement | null
    expect(select).not.toBeNull()
    if (select !== null) {
      select.value = '00040'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    }
    await new Promise((r) => setTimeout(r, 20))

    expect(switched).toEqual(['00040'])
    expect(container.textContent).toContain('Active MCU: 00040')

    root.dispose()
    container.remove()
  })
})
