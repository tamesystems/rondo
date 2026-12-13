import type { RemixNode } from 'remix/component'

import { assertNever } from '@tamesystems/rondo-host'
import { SelectField, SwitchField, TextField } from '@tamesystems/rondo-ui'

// Typed descriptor helper for repeated leaf scalar properties (`text`, `optionalText`,
// `positiveInt`, `csvList`, `boolean`, `select`) in Studio Inspectors. Keeps rich custom
// editors bespoke while eliminating repetitive field/parse/patch boilerplate.

export interface LeafTextDescriptor<T extends object> {
  readonly kind: 'text' | 'optionalText'
  readonly key: keyof T & string
  readonly id: string
  readonly label: string
  readonly placeholder?: string | undefined
  readonly hint?: string | undefined
  readonly trim?: boolean | undefined
}

export interface LeafPositiveIntDescriptor<T extends object> {
  readonly kind: 'positiveInt'
  readonly key: keyof T & string
  readonly id: string
  readonly label: string
  readonly placeholder?: string | undefined
  readonly hint?: string | undefined
  readonly inputType?: 'text' | 'number' | undefined
  /** When true, invalid or non-positive values clear the field to `undefined` instead of ignoring the edit. */
  readonly clearOnInvalid?: boolean | undefined
}

export interface LeafCsvListDescriptor<T extends object> {
  readonly kind: 'csvList'
  readonly key: keyof T & string
  readonly id: string
  readonly label: string
  readonly placeholder?: string | undefined
  readonly hint?: string | undefined
}

export interface LeafBooleanDescriptor<T extends object> {
  readonly kind: 'boolean'
  readonly key: keyof T & string
  readonly id: string
  readonly label: string
  readonly hint?: string | undefined
  /** Default boolean value when the property is omitted from the block (`false` or `true`). */
  readonly defaultValue?: boolean | undefined
  /** When true, writes `true | undefined` instead of `true | false`. */
  readonly omitWhenFalse?: boolean | undefined
}

export interface LeafSelectDescriptor<T extends object> {
  readonly kind: 'select'
  readonly key: keyof T & string
  readonly id: string
  readonly label: string
  readonly hint?: string | undefined
  readonly options: readonly { readonly value: string; readonly label: string }[]
  readonly defaultValue?: string | undefined
  readonly parseValue?: ((raw: string) => unknown) | undefined
}

export type LeafScalarFieldDescriptor<T extends object> =
  | LeafTextDescriptor<T>
  | LeafPositiveIntDescriptor<T>
  | LeafCsvListDescriptor<T>
  | LeafBooleanDescriptor<T>
  | LeafSelectDescriptor<T>

function buildBooleanPatch<T extends object>(
  descriptor: LeafBooleanDescriptor<T>,
  rawValue: string | boolean,
): Readonly<Record<string, unknown>> {
  const checked = Boolean(rawValue)
  if (descriptor.omitWhenFalse) {
    return { [descriptor.key]: checked ? true : undefined }
  }
  return { [descriptor.key]: checked }
}

function buildPositiveIntPatch<T extends object>(
  descriptor: LeafPositiveIntDescriptor<T>,
  text: string,
): Readonly<Record<string, unknown>> | undefined {
  const trimmed = text.trim()
  if (trimmed === '') {
    return { [descriptor.key]: undefined }
  }
  const parsed = Number(trimmed)
  if (Number.isFinite(parsed) && parsed > 0) {
    return { [descriptor.key]: Math.floor(parsed) }
  }
  return descriptor.clearOnInvalid ? { [descriptor.key]: undefined } : undefined
}

function buildSelectPatch<T extends object>(
  descriptor: LeafSelectDescriptor<T>,
  text: string,
): Readonly<Record<string, unknown>> | undefined {
  if (descriptor.parseValue !== undefined) {
    const parsed = descriptor.parseValue(text)
    return parsed !== undefined ? { [descriptor.key]: parsed } : undefined
  }
  return { [descriptor.key]: text.trim() || undefined }
}

/** Computes the partial patch object produced by a scalar leaf descriptor edit. */
export function buildLeafScalarPatch<T extends object>(
  descriptor: LeafScalarFieldDescriptor<T>,
  rawValue: string | boolean,
): Readonly<Record<string, unknown>> | undefined {
  switch (descriptor.kind) {
    case 'boolean':
      return buildBooleanPatch(descriptor, rawValue)
    case 'text': {
      const text = String(rawValue)
      return { [descriptor.key]: descriptor.trim ? text.trim() : text }
    }
    case 'optionalText':
      return { [descriptor.key]: String(rawValue).trim() || undefined }
    case 'csvList':
      return {
        [descriptor.key]: String(rawValue)
          .split(',')
          .map((entry) => entry.trim())
          .filter((entry) => entry !== ''),
      }
    case 'positiveInt':
      return buildPositiveIntPatch(descriptor, String(rawValue))
    case 'select':
      return buildSelectPatch(descriptor, String(rawValue))
    default:
      return assertNever(descriptor)
  }
}

function formatTextFieldValue<T extends object>(
  descriptor: Exclude<
    LeafScalarFieldDescriptor<T>,
    LeafBooleanDescriptor<T> | LeafSelectDescriptor<T>
  >,
  current: unknown,
): string {
  if (descriptor.kind === 'csvList') {
    const list = Array.isArray(current) ? current.map((v) => String(v)) : []
    return list.join(', ')
  }
  if (descriptor.kind === 'positiveInt') {
    return typeof current === 'number' ? String(current) : ''
  }
  return typeof current === 'string' ? current : ''
}

function renderOneLeafField<T extends object>(
  model: T,
  descriptor: LeafScalarFieldDescriptor<T>,
  update: (patch: Readonly<Record<string, unknown>>) => void,
): RemixNode {
  const current = (model as Record<string, unknown>)[descriptor.key]
  const apply = (raw: string | boolean) => {
    const patch = buildLeafScalarPatch(descriptor, raw)
    if (patch !== undefined) {
      update(patch)
    }
  }
  if (descriptor.kind === 'boolean') {
    const checked = descriptor.defaultValue === true ? current !== false : current === true
    return (
      <SwitchField
        key={descriptor.id}
        id={descriptor.id}
        label={descriptor.label}
        hint={descriptor.hint}
        checked={checked}
        onChange={apply}
      />
    )
  }
  if (descriptor.kind === 'select') {
    const value =
      current === undefined || current === null
        ? (descriptor.defaultValue ?? '')
        : String(current as string | number)
    return (
      <SelectField
        key={descriptor.id}
        id={descriptor.id}
        label={descriptor.label}
        hint={descriptor.hint}
        value={value}
        options={descriptor.options}
        onChange={apply}
      />
    )
  }
  return (
    <TextField
      key={descriptor.id}
      id={descriptor.id}
      type={descriptor.kind === 'positiveInt' ? descriptor.inputType : undefined}
      label={descriptor.label}
      value={formatTextFieldValue(descriptor, current)}
      placeholder={descriptor.placeholder}
      hint={descriptor.hint}
      onChange={apply}
    />
  )
}

/** Renders an ordered list of typed leaf scalar inspector fields against `model`. */
export function renderLeafScalarFields<T extends object>(
  model: T,
  descriptors: readonly LeafScalarFieldDescriptor<T>[],
  update: (patch: Readonly<Record<string, unknown>>) => void,
): RemixNode {
  return <>{descriptors.map((desc) => renderOneLeafField(model, desc, update))}</>
}
