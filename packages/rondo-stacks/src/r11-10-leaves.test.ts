import { describe, expect, it } from 'vite-plus/test'

import { LEAF_DEFS, LEAF_KINDS, isLeafKind, type LeafDefs } from './core.ts'
import { loadBlockCases } from './block-cases.test-support.ts'

describe('R11.10 leaf definitions', () => {
  it('rejects a leaf definition registry missing a leaf kind at type-checking', () => {
    // @ts-expect-error -- removing banner from LeafDefs must fail type-checking
    const missingBanner: LeafDefs = {}
    expect(missingBanner).toEqual({})
  })

  it('registers banner as a leaf and projects the unchanged conformance case', () => {
    expect(isLeafKind('banner')).toBe(true)
    expect(isLeafKind('table')).toBe(false)
    expect(LEAF_KINDS).toContain('banner')
    const def = LEAF_DEFS.banner
    expect(def.kind).toBe('banner')
    expect(def.starter('note-1')).toEqual({
      kind: 'banner',
      id: 'note-1',
      tone: 'info',
      title: 'Operator note',
      message: 'Add context or instructions for operators here.',
    })
    expect(
      def.inputs({ kind: 'banner', id: 'n1', tone: 'info', message: { $state: 'msg' } }),
    ).toEqual([{ via: 'expr', expr: { $state: 'msg' }, at: 'message' }])
    const errors: string[] = []
    def.validate({ tone: 'loud', message: 'hi' }, 'block', errors)
    expect(errors.join(' ')).toMatch(/tone/)
    expect(def.fields.map((field) => `${field.key}:${field.control.type}`)).toEqual([
      'tone:select',
      'title:template',
      'message:template',
    ])
  })

  it('projects the banner conformance case without touching the case data', () => {
    const kase = loadBlockCases().find((entry) => entry.id === 'banner-warning')
    if (kase === undefined || kase.block.kind !== 'banner') {
      throw new Error('banner case must be a banner block')
    }
    const projection = LEAF_DEFS.banner.project(kase.block, {
      state: kase.state,
      user: { userId: 'CASE_OP', environment: 'JDV920' },
      roles: ['MANAGER'],
    })
    expect(projection).toEqual({
      status: 'ready',
      view: { title: 'Cycle count due in Aisle 7', message: 'Count the bins before shift end.' },
    })
  })
})
