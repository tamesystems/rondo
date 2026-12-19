import { describe, expect, it } from 'vite-plus/test'

import {
  fromNativeStepDiscriminator,
  getStepKindSpec,
  isValidNativeWireStepType,
  STEP_KIND_TABLE,
  toNativeStepDiscriminator,
} from './step-kinds.ts'

// Studio insertion order, component binding, wire subtype, resolution policy and read aliases.
const kinds = [
  ['DataRequest', 'data_request', 'DATA_REQUEST', false, []],
  ['FormRequest', 'form_request', 'FORM_REQUEST', false, []],
  ['Rule', 'rule', undefined, false, []],
  ['LogicExtension', 'logic_extension', undefined, true, ['LEX']],
  ['Custom', 'custom_request', 'CUSTOM', false, ['CustomRequest', 'CUSTOM_REQUEST']],
  ['Connector', 'connector', 'CONNECTOR', false, []],
  ['Notification', 'notification', undefined, false, []],
  ['Report', 'report', 'REPORT', false, []],
  ['Message', 'message', 'MESSAGE', false, []],
  ['Attachment', 'attachment_request', 'ATTACHMENTS', true, []],
  ['Watchlist', 'watchlist_request', 'WATCHLISTS', false, []],
  ['CrossReference', 'cross_reference', undefined, false, ['XREF']],
  ['WhiteList', 'whitelist', undefined, false, ['WLST']],
  ['Orchestration', 'orchestration', undefined, true, []],
  ['Pause', undefined, undefined, false, []],
  ['ServiceRequest', undefined, undefined, true, []],
] as const

describe('EnterpriseOne 9.2.26.2 step kinds', () => {
  it('keeps the Studio insertion order and catalog policy for every step', () => {
    expect(STEP_KIND_TABLE.map((row) => row.irType)).toEqual(kinds.map(([kind]) => kind))
    for (const [
      index,
      [irType, componentId, subType, requiresResolution, aliases],
    ] of kinds.entries()) {
      const row = getStepKindSpec(irType)
      expect(row).toBe(STEP_KIND_TABLE[index])
      expect(row).toStrictEqual({
        irType,
        componentId,
        wireType: subType ? 'ServiceRequest' : irType,
        ...(subType ? { subType } : {}),
        aliases,
        insertable: irType !== 'ServiceRequest',
        requiresResolution,
      })
    }
  })

  it('round-trips every concrete discriminator and rejects the generic placeholder', () => {
    for (const [kind, , subType] of kinds) {
      const wire = toNativeStepDiscriminator(kind)
      expect(wire).toStrictEqual(subType ? { type: 'ServiceRequest', subType } : { type: kind })
      const placeholder = kind === 'ServiceRequest'
      expect(isValidNativeWireStepType(wire.type, wire.subType)).toBe(!placeholder)
      expect(fromNativeStepDiscriminator(wire.type, wire.subType)).toBe(
        placeholder ? 'Unknown' : kind,
      )
    }
  })

  it('normalizes names, aliases and service subtypes only when reading', () => {
    for (const [kind, , subType, , aliases] of kinds) {
      if (kind === 'ServiceRequest') {
        continue
      }
      for (const name of [kind, ...aliases]) {
        expect(fromNativeStepDiscriminator(name)).toBe(kind)
        expect(fromNativeStepDiscriminator(` \t${name.toUpperCase().split('').join('-')} \n`)).toBe(
          kind,
        )
        if (subType) {
          expect(fromNativeStepDiscriminator('service - REQUEST', name)).toBe(kind)
          expect(isValidNativeWireStepType(name)).toBe(false)
        }
      }
      if (subType) {
        expect(fromNativeStepDiscriminator(subType)).toBe(kind)
        expect(fromNativeStepDiscriminator('ServiceRequest', subType.toLowerCase())).toBe(kind)
        expect(isValidNativeWireStepType('ServiceRequest', subType.toLowerCase())).toBe(false)
      } else {
        expect(isValidNativeWireStepType(kind, '')).toBe(true)
        expect(isValidNativeWireStepType(kind, 'FORM_REQUEST')).toBe(false)
        expect(fromNativeStepDiscriminator(kind, 'FORM_REQUEST')).toBe(kind)
      }
    }
    expect(isValidNativeWireStepType('rule')).toBe(false)
    expect(isValidNativeWireStepType('LEX')).toBe(false)
    expect(isValidNativeWireStepType('Rule', ' ')).toBe(false)
    expect(isValidNativeWireStepType('ServiceRequest', 'CUSTOM_REQUEST')).toBe(false)
  })

  it('leaves unrecognized steps and missing or non-service subtypes unresolved', () => {
    expect(getStepKindSpec('Unknown')).toBeUndefined()
    expect(() => toNativeStepDiscriminator('Unknown')).not.toThrow()
    expect(toNativeStepDiscriminator('Unknown')).toStrictEqual({ type: 'Unknown' })
    for (const type of ['', 'Unknown', 'Bogus']) {
      expect(fromNativeStepDiscriminator(type, 'DATA_REQUEST')).toBe('Unknown')
      expect(isValidNativeWireStepType(type)).toBe(false)
    }
    for (const subType of [undefined, '', ' ', 'RULE', 'LEX', 'ServiceRequest', 'Bogus']) {
      expect(fromNativeStepDiscriminator('ServiceRequest', subType)).toBe('Unknown')
      expect(isValidNativeWireStepType('ServiceRequest', subType)).toBe(false)
    }
  })

  it('is deterministic across interleaved calls with frozen inputs', () => {
    const service = Object.freeze(['Attachment', 'ServiceRequest', 'ATTACHMENTS'] as const)
    const invalid = Object.freeze(['Unknown', 'Rule', 'CUSTOM'] as const)
    function evaluate([kind, type, subType]: typeof service | typeof invalid) {
      return [
        getStepKindSpec(kind),
        toNativeStepDiscriminator(kind),
        fromNativeStepDiscriminator(type, subType),
        isValidNativeWireStepType(type, subType),
      ]
    }
    const a = structuredClone(evaluate(service))
    const b = structuredClone(evaluate(invalid))
    expect(evaluate(service)).toStrictEqual(a)
    expect(evaluate(invalid)).toStrictEqual(b)
    expect(evaluate(service)).toStrictEqual(a)
  })
})
