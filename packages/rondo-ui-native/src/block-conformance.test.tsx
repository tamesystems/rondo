/// <reference types="vite-plus/client" />
/** @jsxImportSource react */
import { act } from 'react'
import { createRoot, type Root } from 'test-renderer'
import { describe, expect, it } from 'vite-plus/test'

import type { EnterpriseOne } from '@tamesystems/rondo-host'
import {
  StackSession,
  type ApprovalPolicySpec,
  type StackBlock,
  type StackSpec,
} from '@tamesystems/rondo-stacks/core'

import { renderNativeBlock, type NativeBlockCallbacks } from './NativeStackBlocks.tsx'
import { NativeThemeProvider } from './theme.tsx'
import { createMemoryStackRuntimeEnv } from '@tamesystems/rondo-stacks/testing'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

interface BlockCaseExpected {
  readonly mustAppear: readonly string[]
  readonly mustNotAppear: readonly string[]
}

interface BlockCase {
  readonly id: string
  readonly kind: StackBlock['kind']
  readonly block: StackBlock
  readonly state: Readonly<Record<string, unknown>>
  readonly expected: BlockCaseExpected
}

const USER = { userId: 'CASE_OP', environment: 'JDV920' } as const
const ROLES: readonly string[] = ['MANAGER']

const CASE_MODULES = import.meta.glob<BlockCase>('../../rondo-stacks/src/block-cases/*.json', {
  eager: true,
  import: 'default',
})

function loadBlockCases(): readonly BlockCase[] {
  return Object.keys(CASE_MODULES)
    .toSorted()
    .map((fileName) => {
      const entry = CASE_MODULES[fileName]
      if (entry === undefined) {
        throw new Error(`Missing block case module "${fileName}"`)
      }
      return entry
    })
}

function blockKindFilter(): string | undefined {
  const env = (
    globalThis as {
      readonly process?: { readonly env?: Readonly<Record<string, string | undefined>> }
    }
  ).process?.env
  return env?.['RONDO_BLOCK_KIND']?.trim()
}

function loadBlockCasesForKind(): readonly BlockCase[] {
  const cases = loadBlockCases()
  const kind = blockKindFilter()
  if (kind === undefined || kind === '') {
    return cases
  }
  return cases.filter((entry) => entry.kind === kind)
}

function checkOutput(kase: BlockCase, output: string): readonly string[] {
  const failures: string[] = []
  for (const text of kase.expected.mustAppear) {
    if (!output.includes(text)) {
      failures.push(`${kase.id}: missing required text "${text}"`)
    }
  }
  for (const text of kase.expected.mustNotAppear) {
    if (output.includes(text)) {
      failures.push(`${kase.id}: unexpected text "${text}"`)
    }
  }
  return failures
}

function collectText(root: Root): string {
  const out: string[] = []
  const visit = (node: unknown): void => {
    if (typeof node === 'string' || typeof node === 'number') {
      out.push(String(node))
      return
    }
    if (Array.isArray(node)) {
      for (const item of node) {
        visit(item)
      }
      return
    }
    if (node !== null && typeof node === 'object' && 'children' in node) {
      visit((node as { children?: unknown }).children)
    }
  }
  visit(root.container.toJSON())
  return out.join(' ')
}

function approvalsFor(block: StackBlock): StackSpec['approvals'] | undefined {
  if (block.kind !== 'decisionBar') {
    return undefined
  }
  const policy: ApprovalPolicySpec = {
    label: 'Order release approval',
    amountExpr: { $state: 'amount' },
    tiers: [{ id: 'manager', label: 'Manager', role: 'MANAGER' }],
    approveBinding: 'approveOrder',
    rejectBinding: 'rejectOrder',
    approveInputs: {},
    rejectInputs: {},
  }
  return { [block.policyId]: policy }
}

function enterpriseOne(): EnterpriseOne {
  return { user: { ...USER }, client: { invoke: async () => ({}) } }
}

function specForCase(kase: BlockCase): StackSpec {
  const approvals = approvalsFor(kase.block)
  return {
    version: 1,
    meta: { id: `case-${kase.id}`, title: `Case ${kase.id}`, targets: ['android'] },
    orchestrations: {},
    ...(approvals === undefined ? {} : { approvals }),
    initialState: kase.state,
    initialCard: 'main',
    cards: [{ id: 'main', title: 'Main', blocks: [kase.block] }],
  }
}

async function renderNativeCaseText(
  kase: BlockCase,
  blankKind?: StackBlock['kind'],
): Promise<string> {
  const session = new StackSession(
    () => {},
    createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' }),
  )
  session.sync(specForCase(kase), enterpriseOne(), undefined, ROLES)
  const callbacks: NativeBlockCallbacks = {
    session,
    busy: false,
    scannerMode: true,
    fieldErrors: {},
    formErrors: [],
  }
  const renderer =
    blankKind === kase.block.kind
      ? (): null => null
      : (block: StackBlock, ctx: ReturnType<StackSession['context']>, cb: NativeBlockCallbacks) =>
          renderNativeBlock(block, ctx, cb)
  const node = renderer(kase.block, session.context(), callbacks)
  const root = createRoot({ textComponentTypes: ['Text'] })
  await act(async () => {
    root.render(<NativeThemeProvider>{node}</NativeThemeProvider>)
    await Promise.resolve()
    await Promise.resolve()
  })
  const text = collectText(root)
  act(() => {
    root.unmount()
  })
  session.dispose()
  return text
}

describe('R11.8 block conformance on native', () => {
  it('renders every case with the handwritten expected visible output', async () => {
    for (const kase of loadBlockCasesForKind()) {
      const output = await renderNativeCaseText(kase)
      expect(checkOutput(kase, output), `${kase.id} rendered: ${output}`).toEqual([])
    }
  })

  it('blank renderer control fails the kind case when its renderer returns null', async () => {
    for (const kase of loadBlockCasesForKind()) {
      const output = await renderNativeCaseText(kase, kase.kind)
      expect(output).toBe('')
      expect(checkOutput(kase, output).length, kase.id).toBeGreaterThan(0)
    }
  })
})
