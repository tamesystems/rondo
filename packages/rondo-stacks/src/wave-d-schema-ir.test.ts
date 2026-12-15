import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vite-plus/test'

import { STACK_BLOCK_KINDS } from './block-descriptors.ts'
import { lintStackSpec } from './lint.ts'
import { SAMPLE_STACKS } from './samples.ts'
import type { StackSpec } from './spec.ts'
import {
  generateStackSpecJsonSchema,
  STACK_SPEC_REQUIRED_KEYS,
  STACK_SPEC_TOP_LEVEL_PROPERTIES,
  stackPatchesSchema,
  stackPatchSchema,
  stackSpecSchema,
} from './spec-schema.ts'
import { compileStackIR } from './stack-ir.ts'

describe('Wave D.1: CSP-safe Standard Schema v1 combinators & JSON Schema parity', () => {
  it('validates StackSpec and StackPatch payloads through the ~standard v1 interface', () => {
    const sample = SAMPLE_STACKS[0]!
    expect(stackSpecSchema['~standard'].version).toBe(1)
    expect(stackSpecSchema['~standard'].vendor).toBe('@tamesystems/rondo-stacks')

    const validSpec = stackSpecSchema['~standard'].validate(sample)
    expect(validSpec.issues).toBeUndefined()
    expect('value' in validSpec && validSpec.value.meta.id).toBe(sample.meta.id)

    const badSpec = stackSpecSchema['~standard'].validate({ version: 2 })
    expect(badSpec.issues?.length).toBeGreaterThan(0)

    const validPatch = stackPatchSchema['~standard'].validate({
      op: 'setMeta',
      title: 'Updated Title',
    })
    expect(validPatch.issues).toBeUndefined()

    const badPatch = stackPatchSchema['~standard'].validate({ op: 'unknownOp' })
    expect(badPatch.issues?.length).toBeGreaterThan(0)

    const validPatches = stackPatchesSchema['~standard'].validate([
      { op: 'setMeta', title: 'Updated' },
    ])
    expect(validPatches.issues).toBeUndefined()
  })

  it('keeps schema/stackspec.schema.json in sync with single-source StackSpec keys & block kinds', () => {
    const schemaPath = resolve(import.meta.dirname, '../schema/stackspec.schema.json')
    const diskSchema = JSON.parse(readFileSync(schemaPath, 'utf8')) as {
      readonly required: readonly string[]
      readonly properties: Readonly<Record<string, unknown>>
      readonly $defs?: {
        readonly StackCard?: {
          readonly properties?: {
            readonly blocks?: {
              readonly items?: {
                readonly properties?: { readonly kind?: { readonly enum: string[] } }
              }
            }
          }
        }
      }
    }
    const generated = generateStackSpecJsonSchema() as {
      readonly required: readonly string[]
      readonly properties: Readonly<Record<string, unknown>>
      readonly $defs: {
        readonly StackCard: {
          readonly properties: {
            readonly blocks: {
              readonly items: {
                readonly properties: { readonly kind: { readonly enum: readonly string[] } }
              }
            }
          }
        }
      }
    }
    const inlineKinds = (schema: {
      readonly $defs?: {
        readonly StackCard?: {
          readonly properties?: {
            readonly blocks?: {
              readonly items?: {
                readonly properties?: { readonly kind?: { readonly enum: string[] } }
              }
            }
          }
        }
      }
    }): readonly string[] =>
      schema.$defs?.StackCard?.properties?.blocks?.items?.properties?.kind?.enum ?? []
    const generatedKinds = generated.$defs.StackCard.properties.blocks.items.properties.kind.enum

    expect(diskSchema.required).toEqual([...STACK_SPEC_REQUIRED_KEYS])
    expect(Object.keys(diskSchema.properties).toSorted()).toEqual(
      [...STACK_SPEC_TOP_LEVEL_PROPERTIES].toSorted(),
    )
    expect(generatedKinds).toEqual([...STACK_BLOCK_KINDS])
    expect(inlineKinds(diskSchema)).toEqual(generatedKinds)
    expect(diskSchema).toEqual(generated)
  })
})

describe('Wave D.2: complete source-located semantic index across top-level spec sections', () => {
  it('indexes unknown OPC-UA tag refs inside resources, signals, transactions, and approvals', () => {
    const spec: StackSpec = {
      version: 1,
      meta: { id: 'wave-d-ir', title: 'Wave D IR Test', targets: ['ignition'] },
      initialState: {},
      initialCard: 'main',
      tags: {
        knownTemp: { defaultPath: '[default]Line1/Temp', label: 'Temp', mode: 'read' },
      },
      orchestrations: {
        loadLines: {
          name: 'ORCH_LOAD_LINES',
          label: 'Load Lines',
          mode: 'query',
          inputFormat: 'inputs',
        },
        postStep: {
          name: 'ORCH_POST_STEP',
          label: 'Post Step',
          mode: 'mutation',
          inputFormat: 'inputs',
        },
        approveOrch: {
          name: 'ORCH_APPROVE',
          label: 'Approve',
          mode: 'mutation',
          inputFormat: 'inputs',
        },
      },
      resources: {
        lineFeed: {
          binding: 'loadLines',
          targetStateKey: 'lines',
          params: {
            Temp: { $tag: 'missingResourceTag' },
          },
          enabled: { op: 'tagGood', tag: 'missingEnabledTag' },
        },
      },
      signals: {
        pressureSig: {
          label: 'Pressure',
          source: 'opcua',
          key: 'missingSignalTag',
          targetStateKey: 'pressure',
        },
      },
      transactions: {
        postTx: {
          label: 'Post Tx',
          steps: [
            {
              id: 's1',
              label: 'Step 1',
              kind: 'orchestration',
              binding: 'postStep',
              inputs: {
                Valve: { $tag: 'missingTxTag' },
              },
            },
          ],
        },
      },
      approvals: {
        poApproval: {
          label: 'PO Approval',
          amountExpr: { $tag: 'missingApprovalTag' },
          approveBinding: 'approveOrch',
          approveInputs: { Order: { $state: 'orderNo' } },
          tiers: [{ id: 'mgr', label: 'Mgr', role: 'PO_MGR', maxAmount: 10000 }],
        },
      },
      scripts: {
        helper: {
          label: 'Helper',
          code: `return await call('loadLines', {})`,
        },
      },
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }

    const ir = compileStackIR(spec)
    const tagLocations = ir.tagRefs.map((ref) => `${ref.tagKey}@${ref.location}`)
    expect(tagLocations).toContain('missingResourceTag@resources.lineFeed.params')
    expect(tagLocations).toContain('missingEnabledTag@resources.lineFeed.enabled')
    expect(tagLocations).toContain('missingSignalTag@signals.pressureSig.key')
    expect(tagLocations).toContain('missingTxTag@transactions.postTx.steps.0.inputs')
    expect(tagLocations).toContain('missingApprovalTag@approvals.poApproval.amountExpr')

    // Orchestration call sites include resource, transaction, approval, and script triggers
    const triggers = ir.orchestrationCalls.map((c) => `${c.trigger}:${c.bindingKey}`)
    expect(triggers).toContain('resource:loadLines')
    expect(triggers).toContain('transaction:postStep')
    expect(triggers).toContain('approval:approveOrch')
    expect(triggers).toContain('script:loadLines')

    // lintStackSpec automatically reports IGNITION_UNKNOWN_TAG for all 5 top-level sections
    const findings = lintStackSpec(spec).filter((f) => f.code === 'IGNITION_UNKNOWN_TAG')
    const locations = findings.map((f) => f.location)
    expect(locations).toContain('resources.lineFeed.params')
    expect(locations).toContain('resources.lineFeed.enabled')
    expect(locations).toContain('signals.pressureSig.key')
    expect(locations).toContain('transactions.postTx.steps.0.inputs')
    expect(locations).toContain('approvals.poApproval.amountExpr')
  })
})
