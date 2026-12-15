import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { describe, expect, it } from 'vite-plus/test'

import { generateStackSpecJsonSchema, parseStackSpec, SAMPLE_STACKS } from './core.ts'
import { createStarterStack } from './starter.ts'

interface JsonSchemaDoc {
  readonly $schema: string
  readonly $id: string
  readonly required: readonly string[]
  readonly properties: Readonly<Record<string, unknown>>
  readonly $defs: Readonly<Record<string, unknown>>
}

const SCHEMA_PATH = resolve(import.meta.dirname, '..', 'schema', 'stackspec.schema.json')

describe('stackspec.schema.json published asset', () => {
  it('is valid Draft 2020-12 JSON Schema covering every top-level StackSpec key', () => {
    const schema = JSON.parse(readFileSync(SCHEMA_PATH, 'utf8')) as JsonSchemaDoc
    expect(schema.$schema).toBe('https://json-schema.org/draft/2020-12/schema')
    expect(schema.$id).toContain('stackspec-v1.schema.json')
    expect(schema.required).toEqual([
      'version',
      'meta',
      'orchestrations',
      'initialState',
      'initialCard',
      'cards',
    ])
    expect(Object.keys(schema.$defs)).toEqual(
      expect.arrayContaining(['StackTarget', 'StackMeta', 'OrchestrationBinding', 'StackCard']),
    )
  })

  it('covers all keys present on built-in SAMPLE_STACKS and starter stacks', () => {
    const schema = JSON.parse(readFileSync(SCHEMA_PATH, 'utf8')) as JsonSchemaDoc
    const allowedTopLevel = new Set(Object.keys(schema.properties))
    const allStacks = [
      ...SAMPLE_STACKS,
      createStarterStack(
        {
          name: 'ORCH_STARTER_CHECK',
          description: 'Starter check',
          inputs: [],
          outputs: [],
          inputFormat: 'inputs',
        },
        { title: 'Starter Check' },
      ),
    ]
    for (const stack of allStacks) {
      const parsed = parseStackSpec(stack)
      expect(parsed.ok).toBe(true)
      for (const key of Object.keys(stack)) {
        expect(allowedTopLevel.has(key)).toBe(true)
      }
      for (const req of schema.required) {
        expect(Object.hasOwn(stack, req)).toBe(true)
      }
      expect(stack.cards.some((card) => card.id === stack.initialCard)).toBe(true)
    }
  })

  it('declares the approval tier anyone marker in both generated and published schemas', () => {
    const published = JSON.parse(readFileSync(SCHEMA_PATH, 'utf8')) as JsonSchemaDoc
    const generated = generateStackSpecJsonSchema() as unknown as JsonSchemaDoc
    for (const schema of [published, generated]) {
      const approvals = schema.properties['approvals'] as {
        readonly additionalProperties?: {
          readonly additionalProperties?: unknown
          readonly properties?: {
            readonly tiers?: {
              readonly items?: {
                readonly required?: readonly string[]
                readonly additionalProperties?: unknown
                readonly properties?: Record<string, unknown>
              }
            }
          }
        }
      }
      const policy = approvals.additionalProperties
      expect(policy?.additionalProperties).toBe(false)
      const tier = policy?.properties?.tiers?.items
      expect(tier?.properties?.['role']).toEqual({ type: 'string' })
      expect(tier?.properties?.['anyone']).toEqual({ type: 'boolean' })
      expect(tier?.required).toEqual(['id', 'label'])
      expect(tier?.additionalProperties).toBe(false)
    }
  })

  it('resolves every $ref target in both generated and published JSON Schema against $defs', () => {
    const collectRefs = (node: unknown, out: string[]): void => {
      if (node === null || typeof node !== 'object') {
        return
      }
      if (Array.isArray(node)) {
        for (const item of node) {
          collectRefs(item, out)
        }
        return
      }
      for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
        if (key === '$ref' && typeof value === 'string') {
          out.push(value)
        } else {
          collectRefs(value, out)
        }
      }
    }
    const published = JSON.parse(readFileSync(SCHEMA_PATH, 'utf8')) as JsonSchemaDoc
    const generated = generateStackSpecJsonSchema() as unknown as JsonSchemaDoc
    for (const schema of [published, generated]) {
      const refs: string[] = []
      collectRefs(schema, refs)
      expect(refs.length).toBeGreaterThanOrEqual(3)
      for (const ref of refs) {
        expect(ref.startsWith('#/$defs/')).toBe(true)
        const defName = ref.slice('#/$defs/'.length)
        expect(Object.hasOwn(schema.$defs, defName)).toBe(true)
      }
    }
  })
})
