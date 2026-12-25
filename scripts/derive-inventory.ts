import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { deriveFeatureInventory, inventorySummary } from '../e2e/inventory/derive.ts'

// Regenerates e2e/inventory/inventory.json from product source. The verify gate derives the
// inventory live and fails when this checked-in snapshot drifts from the source.

export interface DerivedInventoryFile {
  readonly generatedBy: string
  readonly items: readonly {
    readonly id: string
    readonly category: string
    readonly name: string
    readonly label?: string | undefined
    readonly stackTitle?: string | undefined
    readonly source: string
  }[]
}

export function renderInventoryJson(root = resolve(import.meta.dirname, '..')): string {
  const inventory = deriveFeatureInventory(root)
  const payload: DerivedInventoryFile = {
    generatedBy: 'scripts/derive-inventory.ts',
    items: inventory.items.map((item) => ({
      id: item.id,
      category: item.category,
      name: item.name,
      ...(item.label === undefined ? {} : { label: item.label }),
      ...(item.stackTitle === undefined ? {} : { stackTitle: item.stackTitle }),
      source: item.source,
    })),
  }
  return `${JSON.stringify(payload, null, 2)}\n`
}

if (
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
) {
  const root = resolve(import.meta.dirname, '..')
  const path = resolve(root, 'e2e', 'inventory', 'inventory.json')
  writeFileSync(path, renderInventoryJson(root))
  const summary = inventorySummary(deriveFeatureInventory(root))
  process.stdout.write(
    `wrote e2e/inventory/inventory.json (${Object.values(summary).reduce((a, b) => a + b, 0)} items: ${Object.entries(
      summary,
    )
      .map(([category, count]) => `${category}=${count}`)
      .join(', ')})\n`,
  )
}
