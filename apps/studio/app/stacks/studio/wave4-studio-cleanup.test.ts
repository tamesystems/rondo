import { describe, expect, it } from 'vite-plus/test'

import { buildLeafScalarPatch, type LeafScalarFieldDescriptor } from './leaf-field-descriptors.tsx'
import {
  hasStudioOverlay,
  initialStudioOverlay,
  openAddBlockOverlay,
  openAddOrchOverlay,
  openAiPromptOverlay,
  openPatchPreviewOverlay,
  STUDIO_OVERLAY_NONE,
  toggleSimpleStudioOverlay,
} from './studio-overlay.ts'

interface SampleBlock {
  readonly title: string
  readonly description?: string
  readonly step?: number
  readonly maxRows?: number
  readonly requiredColumns?: readonly string[]
  readonly searchable?: boolean
  readonly allowAddRow?: boolean
  readonly pageSize?: number
  readonly format?: string
}

describe('Wave 4: StudioActiveOverlay mutual-exclusivity union', () => {
  it('maps initial panels only for modal/popover variants and ignores rail panels', () => {
    expect(initialStudioOverlay(undefined)).toEqual(STUDIO_OVERLAY_NONE)
    expect(initialStudioOverlay('outline')).toEqual(STUDIO_OVERLAY_NONE)
    expect(initialStudioOverlay('flowMap')).toEqual(STUDIO_OVERLAY_NONE)
    expect(initialStudioOverlay('copilot')).toEqual({ kind: 'copilot' })
    expect(initialStudioOverlay('preflight')).toEqual({ kind: 'preflight' })
    expect(initialStudioOverlay('history')).toEqual({ kind: 'history' })
  })

  it('tracks open status and toggles simple overlays exclusively', () => {
    expect(hasStudioOverlay(STUDIO_OVERLAY_NONE)).toBe(false)

    const preflight = toggleSimpleStudioOverlay(STUDIO_OVERLAY_NONE, 'preflight')
    expect(preflight).toEqual({ kind: 'preflight' })
    expect(hasStudioOverlay(preflight)).toBe(true)

    // Opening history replaces preflight so both can never be open simultaneously.
    const history = toggleSimpleStudioOverlay(preflight, 'history')
    expect(history).toEqual({ kind: 'history' })

    // Toggling the already-active overlay closes it cleanly.
    expect(toggleSimpleStudioOverlay(history, 'history')).toEqual(STUDIO_OVERLAY_NONE)
  })

  it('carries typed per-overlay payloads only on their owning variant', () => {
    expect(openAddOrchOverlay('dataService')).toEqual({
      kind: 'addOrch',
      sourceKind: 'dataService',
    })
    expect(openAiPromptOverlay()).toEqual({ kind: 'aiPrompt', copied: false })
    expect(openPatchPreviewOverlay()).toEqual({ kind: 'patchPreview' })
    expect(openPatchPreviewOverlay('[{"op":"setMeta","title":"X"}]')).toEqual({
      kind: 'patchPreview',
      initialJson: '[{"op":"setMeta","title":"X"}]',
    })
    expect(openAddBlockOverlay({ cardId: 'main', parentBlockId: 'sec1' })).toEqual({
      kind: 'addBlock',
      target: { cardId: 'main', parentBlockId: 'sec1' },
    })
  })
})

describe('Wave 4: LeafScalarFieldDescriptor patch builder', () => {
  it('handles text, trimmed text, and optionalText descriptors', () => {
    const rawDesc: LeafScalarFieldDescriptor<SampleBlock> = {
      kind: 'text',
      key: 'title',
      id: 'f-title',
      label: 'Title',
    }
    expect(buildLeafScalarPatch(rawDesc, '  Orders  ')).toEqual({ title: '  Orders  ' })

    const trimmedDesc: LeafScalarFieldDescriptor<SampleBlock> = {
      kind: 'text',
      key: 'title',
      id: 'f-title-trim',
      label: 'Title',
      trim: true,
    }
    expect(buildLeafScalarPatch(trimmedDesc, '  Orders  ')).toEqual({ title: 'Orders' })

    const optDesc: LeafScalarFieldDescriptor<SampleBlock> = {
      kind: 'optionalText',
      key: 'description',
      id: 'f-desc',
      label: 'Description',
    }
    expect(buildLeafScalarPatch(optDesc, '   ')).toEqual({ description: undefined })
    expect(buildLeafScalarPatch(optDesc, ' Held orders ')).toEqual({ description: 'Held orders' })
  })

  it('handles positiveInt descriptors with both ignore-invalid and clearOnInvalid modes', () => {
    const stepDesc: LeafScalarFieldDescriptor<SampleBlock> = {
      kind: 'positiveInt',
      key: 'step',
      id: 'f-step',
      label: 'Step',
    }
    expect(buildLeafScalarPatch(stepDesc, '')).toEqual({ step: undefined })
    expect(buildLeafScalarPatch(stepDesc, '3')).toEqual({ step: 3 })
    expect(buildLeafScalarPatch(stepDesc, '0')).toBeUndefined()
    expect(buildLeafScalarPatch(stepDesc, 'abc')).toBeUndefined()

    const maxRowsDesc: LeafScalarFieldDescriptor<SampleBlock> = {
      kind: 'positiveInt',
      key: 'maxRows',
      id: 'f-max',
      label: 'Max rows',
      clearOnInvalid: true,
    }
    expect(buildLeafScalarPatch(maxRowsDesc, '250.9')).toEqual({ maxRows: 250 })
    expect(buildLeafScalarPatch(maxRowsDesc, '-5')).toEqual({ maxRows: undefined })
  })

  it('handles csvList, boolean (normal and omitWhenFalse), and select descriptors', () => {
    const csvDesc: LeafScalarFieldDescriptor<SampleBlock> = {
      kind: 'csvList',
      key: 'requiredColumns',
      id: 'f-cols',
      label: 'Cols',
    }
    expect(buildLeafScalarPatch(csvDesc, ' Order , , Type, Reason ')).toEqual({
      requiredColumns: ['Order', 'Type', 'Reason'],
    })

    const boolDesc: LeafScalarFieldDescriptor<SampleBlock> = {
      kind: 'boolean',
      key: 'searchable',
      id: 'f-search',
      label: 'Search',
      defaultValue: true,
    }
    expect(buildLeafScalarPatch(boolDesc, false)).toEqual({ searchable: false })
    expect(buildLeafScalarPatch(boolDesc, true)).toEqual({ searchable: true })

    const omitBoolDesc: LeafScalarFieldDescriptor<SampleBlock> = {
      kind: 'boolean',
      key: 'allowAddRow',
      id: 'f-add',
      label: 'Add row',
      omitWhenFalse: true,
    }
    expect(buildLeafScalarPatch(omitBoolDesc, false)).toEqual({ allowAddRow: undefined })
    expect(buildLeafScalarPatch(omitBoolDesc, true)).toEqual({ allowAddRow: true })

    const selectNumDesc: LeafScalarFieldDescriptor<SampleBlock> = {
      kind: 'select',
      key: 'pageSize',
      id: 'f-pagesize',
      label: 'Page size',
      options: [
        { value: '25', label: '25' },
        { value: '0', label: 'All' },
      ],
      parseValue: (raw) => {
        const parsed = Number.parseInt(raw, 10)
        return Number.isInteger(parsed) && parsed >= 0 ? parsed : undefined
      },
    }
    expect(buildLeafScalarPatch(selectNumDesc, '25')).toEqual({ pageSize: 25 })
    expect(buildLeafScalarPatch(selectNumDesc, '0')).toEqual({ pageSize: 0 })
    expect(buildLeafScalarPatch(selectNumDesc, 'nope')).toBeUndefined()

    const selectStrDesc: LeafScalarFieldDescriptor<SampleBlock> = {
      kind: 'select',
      key: 'format',
      id: 'f-fmt',
      label: 'Format',
      options: [{ value: 'currency', label: 'Currency' }],
    }
    expect(buildLeafScalarPatch(selectStrDesc, 'currency')).toEqual({ format: 'currency' })
    expect(buildLeafScalarPatch(selectStrDesc, '')).toEqual({ format: undefined })
  })
})
