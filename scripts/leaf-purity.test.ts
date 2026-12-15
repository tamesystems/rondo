import { describe, expect, it } from 'vite-plus/test'

import { checkLeafPurity, leafPurityViolations } from './leaf-purity.ts'

describe('R11.10 leaf purity check', () => {
  it('accepts pure leaf definitions and rejects JSX, clients, actions, children, or effects', () => {
    const pure = `
      import { evaluateText } from '../eval.ts'
      export const project = (block: { message: string }, ctx: { state: Record<string, unknown> }) => ({
        status: 'ready',
        view: { message: evaluateText(block.message, ctx) },
      })
    `
    expect(leafPurityViolations('packages/rondo-stacks/src/leaves/banner.ts', pure)).toEqual([])
    expect(
      leafPurityViolations(
        'packages/rondo-stacks/src/leaves/impure.tsx',
        `export function Bad() { return <div /> }`,
      ).join(' '),
    ).toMatch(/JSX/)
    expect(
      leafPurityViolations(
        'packages/rondo-stacks/src/leaves/impure.ts',
        `import { Banner } from '@tamesystems/rondo-ui'\nexport const bad = Banner`,
      ).join(' '),
    ).toMatch(/component or client import/)
    expect(
      leafPurityViolations(
        'packages/rondo-stacks/src/leaves/impure.ts',
        `export const bad = { actions: [], blocks: [], children: [] }`,
      ).join(' '),
    ).toMatch(/actions|children/)
    expect(
      leafPurityViolations(
        'packages/rondo-stacks/src/leaves/impure.ts',
        `export const load = () => fetch('/api')`,
      ).join(' '),
    ).toMatch(/effectful/)
  })

  it('keeps every committed leaf definition pure', () => {
    expect(checkLeafPurity()).toEqual([])
  })
})
