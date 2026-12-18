import { readFileSync } from 'node:fs'

import { expect, it } from 'vite-plus/test'

import * as kernel from './index.ts'

it('documents callable kernel functions in the architecture catalog', () => {
  const catalog = readFileSync(new URL('../../../docs/ARCHITECTURE.md', import.meta.url), 'utf8')
  const entry = catalog.split('\n').find((line) => line.trimStart().startsWith('durable-effects/'))
  const names = Array.from(entry?.matchAll(/`([a-z]\w+)`/g) ?? [], (match) => match[1])
  expect(names).toContain('runDurableEffect')
  for (const name of names) {
    expect(typeof Reflect.get(kernel, name!), name).toBe('function')
  }
})

it('lists both root key-value store factories in the package guide', () => {
  const guide = readFileSync(new URL('../README.md', import.meta.url), 'utf8')
  for (const factory of [kernel.createKeyValueJournalStore, kernel.createCasKeyValueJournalStore]) {
    expect(guide).toContain(factory.name)
  }
})
