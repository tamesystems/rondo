import { describe, expect, it } from 'vite-plus/test'

import { createPerspectiveTagBridge } from './runtime-env.ts'

// R9 backlog item 9 (M1): Perspective tag writes must surface the Gateway's result event:
// positive acknowledgement only on `{ status: 'confirmed' }`, refusal as `rejected`, and
// timeout/lost reply as `uncertain` — never implicit success.

describe('R9-C Perspective tag bridge result channel', () => {
  it('returns a Gateway refusal as rejected instead of reporting success', async () => {
    const bridge = createPerspectiveTagBridge((() =>
      Promise.resolve({
        status: 'rejected',
        message: 'Tag is read-only.',
      })) as unknown as Parameters<typeof createPerspectiveTagBridge>[0])
    await expect(bridge.writeTag('completeAck', true)).resolves.toEqual({
      status: 'rejected',
      message: 'Tag is read-only.',
    })
  })

  it('returns uncertain when the Gateway result channel times out without an answer', async () => {
    const bridge = createPerspectiveTagBridge(
      (() => new Promise(() => {})) as unknown as Parameters<typeof createPerspectiveTagBridge>[0],
      { writeTimeoutMs: 10 },
    )
    await expect(bridge.writeTag('completeAck', true)).resolves.toMatchObject({
      status: 'uncertain',
    })
  })

  it('returns rejected when no write handler is connected and uncertain when it throws', async () => {
    const disconnected = createPerspectiveTagBridge(undefined)
    await expect(disconnected.writeTag('completeAck', true)).resolves.toMatchObject({
      status: 'rejected',
    })

    const throwing = createPerspectiveTagBridge((() => {
      throw new Error('Gateway socket closed')
    }) as unknown as Parameters<typeof createPerspectiveTagBridge>[0])
    await expect(throwing.writeTag('completeAck', true)).resolves.toMatchObject({
      status: 'uncertain',
    })
  })
})
