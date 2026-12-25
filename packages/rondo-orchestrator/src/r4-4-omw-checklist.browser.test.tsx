import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { page } from 'vite-plus/test/browser'

import {
  createOfflineStudioClient,
  createOfflineStudioWriteClient,
  LifecycleModal,
  openWorkbenchDoc,
} from './index.ts'

const cleanups: (() => void)[] = []
afterEach(async () => {
  for (const fn of cleanups.splice(0)) {
    fn()
  }
  document.body.innerHTML = ''
  document.body.style.margin = ''
  await page.viewport(1280, 800)
})

async function waitFor<T>(read: () => T | null | undefined): Promise<T> {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    const value = read()
    if (value) {
      return value
    }
    await new Promise((resolve) => requestAnimationFrame(resolve))
  }
  throw new Error('Timed out waiting for the page')
}

const buttonNamed = (host: Element, label: string) =>
  [...host.querySelectorAll('button')].find((button) => button.textContent?.trim() === label)

/** ORCH_260101002 has two open warnings and one dependent UDO that is not shared. */
async function openChecklist() {
  const id = 'ORCH_260101002'
  const readClient = createOfflineStudioClient()
  const doc = openWorkbenchDoc({
    family: 'orchestration',
    single: await readClient.getSingleUdo('ORCH', id),
  })
  const ticket = { sessionId: 1, docLoadId: 1, revision: 0, family: doc.family, omwObjectName: id }
  document.body.style.margin = '0'
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  cleanups.push(() => root.dispose())
  root.render(
    <LifecycleModal
      canvasAttention={[]}
      doc={doc}
      readClient={readClient}
      writeClient={createOfflineStudioWriteClient()}
      dependencies={await readClient.getDependencies('ORCH', id)}
      usages={[
        {
          stackId: 'dock-transfer',
          stackTitle: 'Dock transfer',
          targets: ['android', 'ignition'],
          bindingKey: 'complete',
          orchestrationName: 'ORCH_WorkOrderCompletion',
          mode: 'mutation',
          driftWarnings: ['Input "CompletedQuantity" is required but the app never sends it'],
        },
      ]}
      captureTicket={() => ticket}
      isDocumentTicketCurrent={() => true}
      onAppliedWrite={vi.fn()}
      onClose={vi.fn()}
    />,
  )
  root.flush()
  ;(await waitFor(() => buttonNamed(host, 'Promotion checklist'))).click()
  await waitFor(() => host.querySelector('section[aria-label="Approval checks"]'))
  return host
}

describe('r4-4 promotion checklist in Chromium', () => {
  it.each([390, 1000, 1440])(
    'keeps every row and whole badge inside its card at %ipx',
    async (width) => {
      await page.viewport(width, 800)
      const host = await openChecklist()
      const sections = [...host.querySelectorAll<HTMLElement>('dialog section[aria-label]')]
      expect(sections.map((section) => section.getAttribute('aria-label'))).toEqual([
        'Route and project',
        'Approval checks',
        'Changes',
        'Dependent UDOs',
        'Impacted Rondo apps',
      ])
      for (const section of sections) {
        const name = section.getAttribute('aria-label') ?? ''
        const card = section.getBoundingClientRect()
        expect(card.width, name).toBeGreaterThan(200)
        expect(section.scrollWidth, name).toBeLessThanOrEqual(section.clientWidth)
        for (const badge of section.querySelectorAll<HTMLElement>('span[title]')) {
          const label = `${name}: ${badge.title}`
          const box = badge.getBoundingClientRect()
          expect(box.width, label).toBeGreaterThan(0)
          expect(box.right, label).toBeLessThanOrEqual(card.right)
          expect(box.left, label).toBeGreaterThanOrEqual(card.left)
          const text = badge.lastElementChild as HTMLElement
          expect(text.scrollWidth, label).toBeLessThanOrEqual(text.clientWidth)
        }
      }
      const checks = sections[1]!
      const badges = [...checks.querySelectorAll('span[title]')].map((badge) =>
        badge.getAttribute('title'),
      )
      expect(badges).toEqual([
        'Action needed',
        'Action needed',
        'Action needed',
        'Confirm in EnterpriseOne',
        'Confirm in EnterpriseOne',
      ])
    },
  )

  it('shows the checklist text on its own full-width row when the copy fails', async () => {
    await page.viewport(1000, 800)
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: () => Promise.reject(new Error('denied')) },
      configurable: true,
    })
    cleanups.push(() => Reflect.deleteProperty(navigator, 'clipboard'))
    const host = await openChecklist()
    expect(host.querySelector('dialog pre')).toBeNull()
    buttonNamed(host, 'Copy checklist')!.click()
    const pre = await waitFor(() => host.querySelector<HTMLElement>('dialog pre'))
    const button = buttonNamed(host, 'Copy failed')!
    const row = host.querySelector('section[aria-label="Route and project"]')!
    expect(pre.getBoundingClientRect().top).toBeGreaterThanOrEqual(
      button.getBoundingClientRect().bottom,
    )
    expect(
      Math.abs(pre.getBoundingClientRect().width - row.getBoundingClientRect().width),
    ).toBeLessThan(1)
    expect(pre.textContent).toContain('- [ ] **UDO View Security (F00950W)**')
  })
})
