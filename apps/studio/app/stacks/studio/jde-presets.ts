import {
  createUniqueId,
  type FormFieldSpec,
  type OrchestrationBinding,
  type StackPatch,
  type StackSelection,
  type StackSpec,
} from '@tamesystems/rondo-stacks'

// First-class JD Edwards EnterpriseOne UDC (F0005) and Visual Assist (F0101, F4101, F0006)
// field + orchestration presets. Each preset ensures its read-only lookup orchestration is
// declared once in `spec.orchestrations` and adds a pre-wired search-as-you-type `lookup` field.

export interface JdeLookupPreset {
  readonly id: string
  readonly category: 'visualAssist' | 'udc'
  readonly menuLabel: string
  readonly badge: string
  readonly bindingKey: string
  readonly orchestration: OrchestrationBinding
  readonly fieldLabel: string
  readonly stateKeyBase: string
  readonly placeholder: string
  readonly hint: string
  readonly queryInput: string
  readonly valueKey: string
  readonly labelKey: string
}

export const JDE_VISUAL_ASSIST_PRESETS: readonly JdeLookupPreset[] = [
  {
    id: 'va-f0101',
    category: 'visualAssist',
    menuLabel: 'Address Book Visual Assist (F0101 · AN8)',
    badge: 'F0101',
    bindingKey: 'vaAddressBook',
    orchestration: {
      name: 'E1STACKS_ORCH_VA_F0101',
      label: 'Visual Assist — Address Book (F0101)',
      mode: 'query',
      inputFormat: 'inputs',
      declaredInputs: [{ name: 'Query', type: 'String' }],
      resultPath: 'rowset',
    },
    fieldLabel: 'Address Number',
    stateKeyBase: 'addressNumber',
    placeholder: 'Search customer, supplier, or AN8…',
    hint: 'JDE Visual Assist on F0101 (AN8 / ALPH).',
    queryInput: 'Query',
    valueKey: 'F0101_AN8',
    labelKey: 'F0101_ALPH',
  },
  {
    id: 'va-f4101',
    category: 'visualAssist',
    menuLabel: 'Item Master Visual Assist (F4101 · LITM)',
    badge: 'F4101',
    bindingKey: 'vaItemMaster',
    orchestration: {
      name: 'E1STACKS_ORCH_VA_F4101',
      label: 'Visual Assist — Item Master (F4101)',
      mode: 'query',
      inputFormat: 'inputs',
      declaredInputs: [{ name: 'Query', type: 'String' }],
      resultPath: 'rowset',
    },
    fieldLabel: 'Item Number',
    stateKeyBase: 'itemNumber',
    placeholder: 'Search 2nd Item Number (LITM) or description…',
    hint: 'JDE Visual Assist on F4101 (LITM / DSC1).',
    queryInput: 'Query',
    valueKey: 'F4101_LITM',
    labelKey: 'F4101_DSC1',
  },
  {
    id: 'va-f0006',
    category: 'visualAssist',
    menuLabel: 'Branch / Plant Visual Assist (F0006 · MCU)',
    badge: 'F0006',
    bindingKey: 'vaBranchPlant',
    orchestration: {
      name: 'E1STACKS_ORCH_VA_F0006',
      label: 'Visual Assist — Branch / Plant (F0006)',
      mode: 'query',
      inputFormat: 'inputs',
      declaredInputs: [{ name: 'Query', type: 'String' }],
      resultPath: 'rowset',
    },
    fieldLabel: 'Branch / Plant',
    stateKeyBase: 'branchPlant',
    placeholder: 'Search business unit (MCU) or description…',
    hint: 'JDE Visual Assist on F0006 (MCU / DL01). Leading spaces/zeros preserved.',
    queryInput: 'Query',
    valueKey: 'F0006_MCU',
    labelKey: 'F0006_DL01',
  },
  {
    id: 'udc-42-hc',
    category: 'udc',
    menuLabel: 'UDC 42/HC — Order Hold Codes (F0005)',
    badge: '42/HC',
    bindingKey: 'udc_42_HC',
    orchestration: {
      name: 'E1STACKS_ORCH_UDC_F0005',
      label: 'UDC 42/HC — Hold Codes (F0005)',
      mode: 'query',
      inputFormat: 'inputs',
      declaredInputs: [
        { name: 'SY', type: 'String' },
        { name: 'RT', type: 'String' },
        { name: 'Query', type: 'String' },
      ],
      resultPath: 'rowset',
    },
    fieldLabel: 'Hold Code',
    stateKeyBase: 'holdCode',
    placeholder: 'Search UDC 42/HC hold codes…',
    hint: 'Backed by JD Edwards UDC table F0005 (System 42 / Code HC).',
    queryInput: 'Query',
    valueKey: 'F0005_KY',
    labelKey: 'F0005_DL01',
  },
  {
    id: 'udc-00-dt',
    category: 'udc',
    menuLabel: 'UDC 00/DT — Document Types (F0005)',
    badge: '00/DT',
    bindingKey: 'udc_00_DT',
    orchestration: {
      name: 'E1STACKS_ORCH_UDC_F0005',
      label: 'UDC 00/DT — Document Types (F0005)',
      mode: 'query',
      inputFormat: 'inputs',
      declaredInputs: [
        { name: 'SY', type: 'String' },
        { name: 'RT', type: 'String' },
        { name: 'Query', type: 'String' },
      ],
      resultPath: 'rowset',
    },
    fieldLabel: 'Document Type',
    stateKeyBase: 'docType',
    placeholder: 'Search UDC 00/DT (SO, OP, RI…)',
    hint: 'Backed by JD Edwards UDC table F0005 (System 00 / Code DT).',
    queryInput: 'Query',
    valueKey: 'F0005_KY',
    labelKey: 'F0005_DL01',
  },
]

function collectFieldIds(spec: StackSpec, cardId: string, formId: string): Set<string> {
  const card = spec.cards.find((c) => c.id === cardId)
  if (!card) {
    return new Set()
  }
  const ids = new Set<string>()
  const visit = (blocks: typeof card.blocks) => {
    for (const block of blocks) {
      if (block.kind === 'form' && block.id === formId) {
        for (const f of block.fields) {
          ids.add(f.id)
        }
      } else if (block.kind === 'section') {
        visit(block.blocks)
      } else if (block.kind === 'split') {
        visit(block.left)
        visit(block.right)
      }
    }
  }
  visit(card.blocks)
  return ids
}

function uniqueStateKey(spec: StackSpec, base: string): string {
  if (!(base in spec.initialState)) {
    return base
  }
  let idx = 2
  while (`${base}${idx}` in spec.initialState) {
    idx += 1
  }
  return `${base}${idx}`
}

/** Builds the patch list to declare a JDE Visual Assist or UDC orchestration and add its lookup field. */
export function buildJdeLookupPresetPatches(
  spec: StackSpec,
  cardId: string,
  formId: string,
  preset: JdeLookupPreset,
): { readonly patches: readonly StackPatch[]; readonly next: StackSelection } {
  const patches: StackPatch[] = []
  if (!(preset.bindingKey in spec.orchestrations)) {
    patches.push({
      op: 'setOrchestration',
      key: preset.bindingKey,
      binding: preset.orchestration,
    })
  }
  const existingIds = collectFieldIds(spec, cardId, formId)
  const fieldId = createUniqueId('field', preset.id, existingIds)
  const stateKey = uniqueStateKey(spec, preset.stateKeyBase)
  const field: FormFieldSpec = {
    id: fieldId,
    kind: 'lookup',
    label: preset.fieldLabel,
    stateKey,
    placeholder: preset.placeholder,
    hint: preset.hint,
    lookupBinding: preset.bindingKey,
    lookupQueryInput: preset.queryInput,
    lookupValueKey: preset.valueKey,
    lookupLabelKey: preset.labelKey,
  }
  patches.push({ op: 'addFormField', cardId, formId, field })
  return {
    patches,
    next: { kind: 'field', cardId, formId, fieldId },
  }
}

/** Builds a custom JDE UDC (F0005) lookup preset for any System (SY) and User Defined Code (RT). */
export function createCustomUdcPreset(sy: string, rt: string, label?: string): JdeLookupPreset {
  const cleanSy = sy.trim().toUpperCase() || '00'
  const cleanRt = rt.trim().toUpperCase() || 'ST'
  const slug = `${cleanSy}_${cleanRt}`.replaceAll(/[^A-Z0-9_]/g, '')
  const displayLabel = label?.trim() || `UDC ${cleanSy}/${cleanRt}`
  return {
    id: `udc-${slug.toLowerCase()}`,
    category: 'udc',
    menuLabel: `${displayLabel} (F0005 ${cleanSy}/${cleanRt})`,
    badge: `${cleanSy}/${cleanRt}`,
    bindingKey: `udc_${slug}`,
    orchestration: {
      name: 'E1STACKS_ORCH_UDC_F0005',
      label: `UDC ${cleanSy}/${cleanRt} (F0005)`,
      mode: 'query',
      inputFormat: 'inputs',
      declaredInputs: [
        { name: 'SY', type: 'String' },
        { name: 'RT', type: 'String' },
        { name: 'Query', type: 'String' },
      ],
      resultPath: 'rowset',
    },
    fieldLabel: displayLabel,
    stateKeyBase: `udc${slug}`,
    placeholder: `Search UDC ${cleanSy}/${cleanRt}…`,
    hint: `Backed by JD Edwards UDC table F0005 (${cleanSy}/${cleanRt}).`,
    queryInput: 'Query',
    valueKey: 'F0005_KY',
    labelKey: 'F0005_DL01',
  }
}
