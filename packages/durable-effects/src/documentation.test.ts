import { readFileSync } from 'node:fs'

import { expect, it } from 'vite-plus/test'

import * as kernel from './index.ts'
import * as testing from './testing.ts'

const TESTING_ONLY_FUNCTIONS = new Set(['createMemoryCasKv'])

it('documents callable kernel functions in the architecture catalog', () => {
  const catalog = readFileSync(new URL('../../../docs/ARCHITECTURE.md', import.meta.url), 'utf8')
  const entry = catalog.split('\n').find((line) => line.trimStart().startsWith('durable-effects/'))
  const names = Array.from(entry?.matchAll(/`([a-z]\w+)`/g) ?? [], (match) => match[1])
  expect(names).toContain('runDurableEffect')
  for (const name of names) {
    if (TESTING_ONLY_FUNCTIONS.has(name!)) {
      expect(Reflect.get(kernel, name!), name).toBeUndefined()
      expect(typeof Reflect.get(testing, name!), name).toBe('function')
    } else {
      expect(typeof Reflect.get(kernel, name!), name).toBe('function')
    }
  }
})

it('lists both root key-value store factories in the package guide', () => {
  const guide = readFileSync(new URL('../README.md', import.meta.url), 'utf8')
  for (const factory of [kernel.createKeyValueJournalStore, kernel.createCasKeyValueJournalStore]) {
    expect(guide).toContain(factory.name)
  }
})

it('keeps createMemoryCasKv out of the production root barrel', () => {
  expect(Reflect.get(kernel, 'createMemoryCasKv')).toBeUndefined()
})

it('exports createMemoryCasKv from /testing', () => {
  expect(typeof Reflect.get(testing, 'createMemoryCasKv')).toBe('function')
})

it('documents CasKv, createJournalStore, JournalReader, and JournalDataStore in README.md and ARCHITECTURE.md', () => {
  const guide = readFileSync(new URL('../README.md', import.meta.url), 'utf8')
  const catalog = readFileSync(new URL('../../../docs/ARCHITECTURE.md', import.meta.url), 'utf8')
  const entry = catalog.split('\n').find((line) => line.trimStart().startsWith('durable-effects/'))
  expect(entry).toBeDefined()

  for (const factory of [kernel.createJournalStore, kernel.createKeyValueCasKv]) {
    expect(typeof factory).toBe('function')
    expect(guide).toContain(factory.name)
    expect(entry).toContain(factory.name)
  }

  expect(guide).toContain('createMemoryCasKv')
  expect(entry).toContain('createMemoryCasKv')

  for (const typeName of ['CasKv', 'JournalReader', 'JournalDataStore']) {
    expect(guide).toContain(typeName)
    expect(entry).toContain(typeName)
  }
})
