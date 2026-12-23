import { expect, it } from 'vite-plus/test'

import { createPerspectiveTagBridge } from './runtime-env.ts'

it.each([
  [{ value: 125.5 }, 'unknown'],
  [{ value: 125.5, quality: undefined }, 'unknown'],
  [{ value: 125.5, quality: '' }, 'unknown'],
  [{ value: 125.5, quality: 'unrecognized' }, 'unknown'],
  [{ value: 125.5, quality: 64 }, 'unknown'],
  [125.5, 'unknown'],
  ['125.5', 'unknown'],
  [true, 'unknown'],
  [null, 'unknown'],
  [{ value: 125.5, quality: 'Good' }, 'good'],
  [{ value: 125.5, quality: 192 }, 'good'],
] as const)('maps Perspective input %j to %s quality', (scaleWeight, expected) => {
  const bridge = createPerspectiveTagBridge()
  bridge.syncInputs({ scaleWeight })
  expect(bridge.getSnapshot().scaleWeight?.quality).toBe(expected)
})
