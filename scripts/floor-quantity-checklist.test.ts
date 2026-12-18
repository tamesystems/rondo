import { readFileSync } from 'node:fs'
import { expect, it } from 'vite-plus/test'

import * as floor from '../packages/floor-io/src/index.ts'

it('lists the public quantity helpers in the ecosystem checklist', () => {
  const checklist = readFileSync(new URL('../docs/ECOSYSTEM_PACKAGES.md', import.meta.url), 'utf8')
  const entry = checklist.split('\n').find((line) => line.includes('[x] Quantity / UoM'))
  const names = [...(entry ?? '').matchAll(/`(\w+)`/g)].map((match) => match[1])
  expect(new Set(names)).toEqual(
    new Set(Object.keys(floor).filter((name) => /quantity/i.test(name))),
  )
  expect(entry).not.toMatch(/step|clamp/i)
})
