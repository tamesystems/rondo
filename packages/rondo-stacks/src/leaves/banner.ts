import { evaluateText } from '../eval.ts'
import { VALID_BANNER_TONES } from '../spec-checks.ts'
import type { BlockInput, LeafDef } from './types.ts'

export const bannerLeaf: LeafDef<'banner'> = {
  kind: 'banner',
  promptSpec: 'banner: { kind, id, tone: info|warning|danger|success, title?, message, visible? }',
  schema: {
    properties: {
      tone: { kind: 'enum', values: ['info', 'warning', 'danger', 'success'] },
      title: { kind: 'ref', name: 'BindingExpr' },
      message: { kind: 'ref', name: 'BindingExpr' },
    },
    required: ['tone', 'message'],
  },
  starter: (id) => ({
    kind: 'banner',
    id,
    tone: 'info',
    title: 'Operator note',
    message: 'Add context or instructions for operators here.',
  }),
  validate: (raw, path, errors) => {
    if (typeof raw['tone'] !== 'string' || !VALID_BANNER_TONES.has(raw['tone'])) {
      errors.push(`${path}.tone must be "info", "warning", "danger", or "success".`)
    }
    if (raw['message'] === undefined) {
      errors.push(`${path}.message is required.`)
    }
  },
  inputs: (block) => {
    const inputs: BlockInput[] = []
    if (block.title !== undefined) {
      inputs.push({ via: 'expr', expr: block.title, at: 'title' })
    }
    inputs.push({ via: 'expr', expr: block.message, at: 'message' })
    return inputs
  },
  project: (block, ctx) => ({
    status: 'ready',
    view: {
      title: block.title === undefined ? undefined : evaluateText(block.title, ctx),
      message: evaluateText(block.message, ctx),
    },
  }),
  fields: [
    {
      key: 'tone',
      label: 'Notice tone',
      control: {
        type: 'select',
        options: [
          { value: 'info', label: 'Info', icon: 'info' },
          { value: 'success', label: 'Success', icon: 'checkCircle' },
          { value: 'warning', label: 'Warning', icon: 'alert' },
          { value: 'danger', label: 'Error', icon: 'xCircle' },
        ],
      },
    },
    {
      key: 'title',
      label: 'Headline',
      control: { type: 'template', placeholder: 'Operator note', emptyAsUndefined: true },
    },
    {
      key: 'message',
      label: 'Message',
      control: {
        type: 'template',
        multiline: true,
        rows: 3,
        placeholder: 'Type {{ to insert live JDE values…',
      },
    },
  ],
}
