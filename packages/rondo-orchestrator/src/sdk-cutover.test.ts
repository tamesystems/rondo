import { describe, expect, it } from 'vite-plus/test'

import { isAllowedStudioReadPath } from './core.ts'

describe('rondo-orchestrator SDK cutover security invariants', () => {
  it('enforces the hardened @tamesystems/jde-orchestrator read allowlist against query, fragment, and encoded traversal', () => {
    expect(isAllowedStudioReadPath('/jderest/studio/udo/getList/ORCH')).toBe(true)
    expect(isAllowedStudioReadPath('/jderest/studio/udo/getList/ORCH?save=1')).toBe(false)
    expect(isAllowedStudioReadPath('/jderest/studio/udo/getList/ORCH#frag')).toBe(false)
    expect(isAllowedStudioReadPath('/jderest/studio/udo/getList/%2e%2e/save')).toBe(false)
    expect(isAllowedStudioReadPath('/jderest/studio/udo/getList/%5csave')).toBe(false)
  })
})
