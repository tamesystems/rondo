// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it } from 'vite-plus/test'

import type { EvalContext } from './eval.ts'
import type { StackBlock } from './spec.ts'
import {
  approvalsForCase,
  blockCaseErrors,
  checkBlockCaseOutput,
  CONFORMANCE_ROLES,
  CONFORMANCE_USER,
  loadBlockCases,
  loadBlockCasesForKind,
  readRawBlockCaseFiles,
  type BlockCase,
  type RawBlockCaseFile,
} from './block-cases.test-support.ts'
import { STACK_BLOCK_KINDS } from './core.ts'
import { renderStackBlock, type BlockCallbacks } from './StackBlocks.tsx'

// happy-dom can't parse `@layer` rules Remix inserts for `css()`; styles aren't under test here.
// oxlint-disable-next-line typescript/unbound-method -- re-bound below with .call(this)
const insertRule = CSSStyleSheet.prototype.insertRule
CSSStyleSheet.prototype.insertRule = function (this: CSSStyleSheet, rule: string, index?: number) {
  try {
    return insertRule.call(this, rule, index)
  } catch {
    return 0
  }
}

afterEach(() => {
  document.body.innerHTML = ''
})

function webCallbacks(block: StackBlock): BlockCallbacks {
  const approvals = approvalsForCase(block)
  return {
    busy: false,
    cardId: 'main',
    ...(approvals === undefined ? {} : { approvals }),
    onSetState: () => {},
    onRunActions: () => {},
  }
}

function renderWebCaseText(kase: BlockCase, blankKind?: StackBlock['kind']): string {
  const renderer: typeof renderStackBlock =
    blankKind === kase.block.kind ? () => null : renderStackBlock
  const ctx: EvalContext = {
    state: kase.state,
    user: { ...CONFORMANCE_USER },
    roles: CONFORMANCE_ROLES,
  }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const node = renderer(kase.block, ctx, webCallbacks(kase.block))
  root.render(<div>{node}</div>)
  root.flush()
  const text = container.textContent ?? ''
  root.dispose()
  container.remove()
  return text
}

function errorsFor(raw: unknown, fileName = 'banner-warning.json'): readonly string[] {
  const files: readonly RawBlockCaseFile[] = [
    { fileName, raw: typeof raw === 'string' ? raw : JSON.stringify(raw) },
  ]
  return blockCaseErrors(files)
}

function selectedCases(): readonly BlockCase[] {
  return loadBlockCasesForKind(process.env['RONDO_BLOCK_KIND']?.trim())
}

function bannerCase(): BlockCase {
  const found = loadBlockCases().find((entry) => entry.id === 'banner-warning')
  if (found === undefined) {
    throw new Error('banner-warning case is missing')
  }
  return found
}

function mutatedRecord(value: unknown): Record<string, unknown> {
  return structuredClone(value) as Record<string, unknown>
}

describe('R11.8 block conformance inventory', () => {
  it('matches handwritten case kinds exactly to the StackBlock union', () => {
    const cases = loadBlockCases()
    const kinds = [...new Set(cases.map((entry) => entry.kind))].toSorted((a, b) =>
      a.localeCompare(b),
    )
    const union = [...STACK_BLOCK_KINDS].toSorted((a, b) => a.localeCompare(b))
    expect(kinds).toEqual(union)
    expect(blockCaseErrors(readRawBlockCaseFiles())).toEqual([])
    expect(cases.map((entry) => entry.id)).toEqual(cases.map((entry) => entry.id).toSorted())
    expect(new Set(cases.map((entry) => entry.id)).size).toBe(cases.length)
  })

  it('rejects malformed JSON and malformed case objects', () => {
    const base = bannerCase()
    expect(errorsFor('{').join(' ')).toMatch(/invalid JSON/)
    expect(errorsFor({ ...base, id: '' }).join(' ')).toMatch(/id must be a non-empty string/)
    expect(
      errorsFor({ ...base, expected: { mustAppear: [], mustNotAppear: ['x'] } }).join(' '),
    ).toMatch(/mustAppear must list at least one string/)
    expect(
      errorsFor({ ...base, expected: { mustAppear: ['x'], mustNotAppear: 'x' } }).join(' '),
    ).toMatch(/mustNotAppear must be an array of strings/)
    expect(errorsFor({ ...base, state: [] }).join(' ')).toMatch(/state must be an object/)
    expect(errorsFor({ ...base, extra: true }).join(' ')).toMatch(/unexpected field "extra"/)

    const wrongKind = mutatedRecord(base)
    wrongKind['kind'] = 'mystery'
    wrongKind['id'] = 'mystery-case'
    expect(
      blockCaseErrors([{ fileName: 'mystery-case.json', raw: JSON.stringify(wrongKind) }]).join(
        ' ',
      ),
    ).toMatch(/orphan case kind "mystery"/)

    const mismatched = mutatedRecord(base)
    ;(mismatched['block'] as Record<string, unknown>)['kind'] = 'facts'
    expect(errorsFor(mismatched).join(' ')).toMatch(/does not match block\.kind "facts"/)

    const missingTone = mutatedRecord(base)
    delete (missingTone['block'] as Record<string, unknown>)['tone']
    expect(errorsFor(missingTone).join(' ')).toMatch(/block: .*tone/)
  })

  it('fails on missing kinds, duplicate IDs and orphan case IDs', () => {
    const files = readRawBlockCaseFiles()
    const bannerFile = files.find((file) => file.fileName === 'banner-warning.json')
    if (bannerFile === undefined) {
      throw new Error('banner-warning.json is missing')
    }
    expect(
      blockCaseErrors(files.filter((file) => file.fileName !== bannerFile.fileName)).join(' '),
    ).toMatch(/missing block case for kind "banner"/)
    expect(blockCaseErrors([...files, bannerFile]).join(' ')).toMatch(
      /duplicate case id "banner-warning"/,
    )
    expect(errorsFor(bannerCase(), 'renamed-case.json').join(' ')).toMatch(
      /orphan case id "banner-warning"/,
    )
    expect(
      blockCaseErrors(
        files,
        STACK_BLOCK_KINDS.filter((kind) => kind !== 'chart'),
      ).join(' '),
    ).toMatch(/orphan case id "chart-orders" has kind "chart"/)
  })
})

describe('R11.8 block conformance on web', () => {
  it('renders every case with the handwritten expected visible output', () => {
    for (const kase of selectedCases()) {
      const output = renderWebCaseText(kase)
      expect(checkBlockCaseOutput(kase, output), `${kase.id} rendered: ${output}`).toEqual([])
    }
  })

  it('blank renderer control fails the kind case when its renderer returns null', () => {
    for (const kase of selectedCases()) {
      const output = renderWebCaseText(kase, kase.kind)
      expect(output).toBe('')
      expect(checkBlockCaseOutput(kase, output).length, kase.id).toBeGreaterThan(0)
    }
  })
})
