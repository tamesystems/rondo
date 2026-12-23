// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, expect, it, vi } from 'vite-plus/test'
import { createOfflineStudioClient, OrchestratorStudio } from './index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

it.each(['JPY920', 'JPD920'])(
  'shows the protected environment block for single and suite runs on %s',
  async (environment) => {
    vi.spyOn(CSSStyleSheet.prototype, 'insertRule').mockReturnValue(0)
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    const endpoint = 'https://ais.example.invalid'
    const invoke = vi.fn(async () => ({ jde__status: 'SUCCESS' }))
    const client = { ...createOfflineStudioClient(), mode: 'live' as const, endpoint, environment }
    const enterpriseOne = {
      user: { userId: 'DEV', environment },
      client: { invoke, supportsDispatchBarrier: true as const },
      targetIdentity: endpoint,
    }
    async function flush() {
      root.flush()
      await new Promise((resolve) => setTimeout(resolve, 30))
      root.flush()
    }
    try {
      root.render(<OrchestratorStudio studioClient={client} enterpriseOne={enterpriseOne} />)
      await flush()
      const tab = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
        (button) => button.textContent === 'Test',
      )
      expect(tab).toBeDefined()
      tab!.click()
      await flush()
      expect(container.textContent).toContain('Run Local Dry-Run')
      const buttons = Array.from(container.querySelectorAll('button')).filter((button) =>
        button.textContent?.includes('Run Live'),
      )
      expect(
        buttons.filter((button) => !button.disabled).map((button) => button.textContent),
      ).toEqual([])
      expect(container.textContent).toContain('protected environment ' + environment)
      const dry = Array.from(container.querySelectorAll('button')).find((button) =>
        button.textContent?.includes('Run All Dry-Run Tests'),
      )
      dry!.click()
      await flush()
      expect(container.textContent).toContain(
        '– Live-only assertion skipped in local dry-run mode.',
      )
      expect(invoke).not.toHaveBeenCalled()
    } finally {
      root.dispose()
    }
  },
)
