import { evaluateExpr, evaluateText } from '../eval.ts'
import { parseDecimalNumber } from '../values.ts'
import type { BlockInput, LeafDef } from './types.ts'

const required = ['label', 'value', 'max'] as const

export const progressLeaf: LeafDef<'progress'> = {
  kind: 'progress',
  promptSpec:
    'progress: { kind, id, label, value: BindingExpr, max: BindingExpr, unit?, visible? }',
  schema: {
    properties: {
      label: { kind: 'ref', name: 'StringOrTemplate' },
      value: { kind: 'ref', name: 'BindingExpr' },
      max: { kind: 'ref', name: 'BindingExpr' },
      unit: { kind: 'ref', name: 'StringOrTemplate' },
    },
    required,
  },
  starter: (id) => ({ kind: 'progress', id, label: 'Progress', value: 0, max: 100 }),
  validate: (raw, path, errors) => {
    for (const key of required) {
      if (raw[key] === undefined) {
        errors.push(`${path}.${key} is required.`)
      }
    }
  },
  inputs: (block) => {
    const inputs: BlockInput[] = required.map((at) => ({ via: 'expr', expr: block[at], at }))
    if (block.unit !== undefined) {
      inputs.push({ via: 'expr', expr: block.unit, at: 'unit' })
    }
    return inputs
  },
  project: (block, ctx) => {
    const label = evaluateText(block.label, ctx)
    const value = parseDecimalNumber(evaluateExpr(block.value, ctx))
    const max = parseDecimalNumber(evaluateExpr(block.max, ctx))
    if (value === undefined || max === undefined || max <= 0) {
      return {
        status: 'unavailable',
        reason: label ? `${label} — Progress unavailable` : 'Progress unavailable',
      }
    }
    const percent = Math.min(100, Math.max(0, (value / max) * 100))
    const unit = block.unit === undefined ? '' : evaluateText(block.unit, ctx).trim()
    const summary = `${value} of ${max}${unit ? ` ${unit}` : ''}`
    return { status: 'ready', view: { label, value, max, percent, summary } }
  },
  fields: [
    { key: 'label', label: 'Label', control: { type: 'template' } },
    { key: 'value', label: 'Current value', control: { type: 'template' } },
    { key: 'max', label: 'Maximum', control: { type: 'template' } },
    {
      key: 'unit',
      label: 'Unit',
      control: { type: 'template', emptyAsUndefined: true, placeholder: 'lines picked' },
    },
  ],
}
