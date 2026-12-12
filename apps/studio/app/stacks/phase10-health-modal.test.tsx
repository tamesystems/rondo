// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it } from 'vite-plus/test'

import {
  DATA_SERVICE,
  MEDIA_OBJECT_LIST_SERVICE,
  type EnterpriseOne,
} from '@tamesystems/rondo-host'

import { JdeSetupHealthModal } from './JdeSetupHealthModal.tsx'

const insertRuleDesc = Object.getOwnPropertyDescriptor(CSSStyleSheet.prototype, 'insertRule')
const originalInsertRule = insertRuleDesc?.value as
  | ((this: CSSStyleSheet, rule: string, index?: number) => number)
  | undefined
Object.defineProperty(CSSStyleSheet.prototype, 'insertRule', {
  configurable: true,
  writable: true,
  value(this: CSSStyleSheet, rule: string, index?: number) {
    try {
      return originalInsertRule ? originalInsertRule.call(this, rule, index) : 0
    } catch {
      return 0
    }
  },
})

describe('Phase 10 JdeSetupHealthModal', () => {
  let host: HTMLDivElement | undefined
  let root: ReturnType<typeof createRoot> | undefined

  afterEach(() => {
    root?.dispose()
    host?.remove()
    root = undefined
    host = undefined
  })

  it('renders live read-only AIS diagnostics and reports missing Mode A UDOs clearly', async () => {
    const e1: EnterpriseOne = {
      user: { userId: 'CNC_USER', environment: 'JDV920' },
      client: {
        invoke: async () => ({}),
        capabilities: async () => ({ capabilities: ['orchestrator'] }),
        discover: async () => [
          {
            name: 'E1STACKS_ORCH_USERROLES',
            description: '',
            inputFormat: 'inputs',
            inputs: [],
            outputs: [],
          },
        ],
        callAISService: async (service) => {
          if (service === DATA_SERVICE) {
            return { fs_DATABROWSE_F0005: { data: { gridData: { rowset: [] } } } }
          }
          if (service === MEDIA_OBJECT_LIST_SERVICE) {
            return { mediaObjects: [] }
          }
          return {}
        },
      },
    }

    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    root.render(<JdeSetupHealthModal enterpriseOne={e1} onClose={() => {}} />)
    root.flush()

    await new Promise((r) => setTimeout(r, 15))
    root.flush()

    expect(host.textContent).toContain('Core AIS Connected')
    expect(host.textContent).toContain('E1STACKS_ORCH_PUBLISH')
    expect(host.textContent).toContain('docs/jde-setup-kit/')
  })
})
