import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vite-plus/test'

import { briefFilePaths, buildAutoGuardsSection, checkBrief, fillBrief } from './check-brief.ts'

const ROOT = resolve(import.meta.dirname, '..')
const RULES = readFileSync(join(ROOT, '.agents', 'delegation', 'STANDING_RULES.md'), 'utf8')
const TEMPLATE = readFileSync(join(ROOT, '.agents', 'delegation', 'BRIEF_TEMPLATE.md'), 'utf8')

const DRAFT = `# R13 B2: fail-closed approvals

## Goal

Approvals fail closed (M11).

## Acceptance tests

1. Given a tier with an empty role, when a request is evaluated, then it is not authorized.

## Out of scope

- The approval UI.

## Files

- packages/rondo-stacks/src/approvals.ts

## Report

Use the sections in the template.

<!-- standing-rules -->
`

describe('check-brief', () => {
  it('accepts a filled brief and gives it an id line', () => {
    const brief = fillBrief(DRAFT, RULES)
    expect(brief.trimEnd().split('\n').at(-1)).toMatch(/^END OF BRIEF [0-9a-f]{12}$/)
    expect(checkBrief(brief, RULES)).toEqual([])
  })

  it('catches a brief cut off in transit', () => {
    const brief = fillBrief(DRAFT, RULES)
    expect(checkBrief(brief.slice(0, brief.length / 2), RULES)).toContain(
      'The last line must be `END OF BRIEF <id>`; build the brief with --fill.',
    )
  })

  it('catches edits after filling and changed standing rules', () => {
    const brief = fillBrief(DRAFT, RULES)
    expect(checkBrief(brief.replace('empty role', 'blank role'), RULES)).toContain(
      'The brief changed after --fill (its id no longer matches); rebuild it with --fill.',
    )
    expect(checkBrief(brief, `${RULES}\n11. A new rule.`)).toContain(
      'The standing rules differ from .agents/delegation/STANDING_RULES.md; rebuild with --fill.',
    )
  })

  it('rejects the unfilled template', () => {
    const problems = checkBrief(fillBrief(TEMPLATE, RULES), RULES)
    expect(problems.some((problem) => problem.startsWith('Unfilled template placeholder'))).toBe(
      true,
    )
  })

  it("accepts the template's own wording once its placeholders are filled", () => {
    const report = TEMPLATE.slice(
      TEMPLATE.indexOf('## Report'),
      TEMPLATE.indexOf('<!-- standing-rules -->'),
    )
    const draft = DRAFT.replace(/## Report[\s\S]*?(?=<!-- standing-rules -->)/, report)
    expect(checkBrief(fillBrief(draft, RULES), RULES)).toEqual([])
  })

  it('rejects missing sections and acceptance tests without numbered behaviour', () => {
    const draft = DRAFT.replace('## Out of scope\n\n- The approval UI.\n\n', '').replace(
      '1. Given',
      'Given',
    )
    expect(checkBrief(fillBrief(draft, RULES), RULES)).toEqual([
      'Section "## Out of scope" is missing or empty.',
      'Acceptance tests need at least one numbered, observable behaviour.',
    ])
  })

  it('rejects a brief that invites the agent to close gaps or move ceilings', () => {
    const draft = DRAFT.replace(
      'Approvals fail closed (M11).',
      'If B1 and B2 close the M11 gap, lower maxGaps to 17.',
    )
    expect(checkBrief(fillBrief(draft, RULES), RULES).at(-1)).toMatch(
      /^Evidence decisions belong to the orchestrator/,
    )
  })

  it('extracts file paths and auto-injects matching mutant anchors and allowlist guards', () => {
    const draft = DRAFT.replace(
      'packages/rondo-stacks/src/approvals.ts',
      'packages/rondo-stacks/src/table-utils.ts\n- packages/rondo-ignition-web/src/E1StackPlayerBridge.ts',
    )
    const files = briefFilePaths(draft)
    expect(files).toEqual([
      'packages/rondo-stacks/src/table-utils.ts',
      'packages/rondo-ignition-web/src/E1StackPlayerBridge.ts',
    ])
    const guards = buildAutoGuardsSection(ROOT, files)
    expect(guards).toContain('FORMULA_PREFIX.test(raw)')
    expect(guards).toContain('effect-gateway-allowlist.json')
    const filled = fillBrief(draft, RULES, guards)
    expect(checkBrief(filled, RULES)).toEqual([])
  })
})
