import { createRoot } from 'remix/component'
import { afterEach, expect, it, vi } from 'vite-plus/test'
import { page } from 'vite-plus/test/browser'

import {
  createOfflineStudioClient,
  createOfflineStudioWriteClient,
  LifecycleModal,
} from './index.ts'
import { openWorkbenchDoc } from './workbench-doc.ts'

const cleanups: (() => void)[] = []
afterEach(async () => {
  for (const fn of cleanups.splice(0)) {
    fn()
  }
  document.body.innerHTML = ''
  await page.viewport(1280, 800)
})

async function openZipTab() {
  const id = 'ORCH_260101001'
  const readClient = createOfflineStudioClient()
  const doc = openWorkbenchDoc({
    family: 'orchestration',
    single: await readClient.getSingleUdo('ORCH', id),
  })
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
      security={await readClient.getActionSecurity('ORCH')}
      securityState="ready"
      dependencies={[]}
      usages={[]}
      captureTicket={() => ({
        sessionId: 1,
        docLoadId: 1,
        revision: 0,
        family: doc.family,
        omwObjectName: id,
      })}
      isDocumentTicketCurrent={() => true}
      onAppliedWrite={vi.fn()}
      onClose={vi.fn()}
    />,
  )
  root.flush()
  const tab = Array.from(host.querySelectorAll('button')).find(
    (b) => b.textContent?.trim() === 'Studio ZIP',
  )
  expect(tab).toBeDefined()
  tab!.click()
  await new Promise((resolve) => requestAnimationFrame(resolve))
  root.flush()
  const cards = Array.from(host.querySelectorAll<HTMLElement>('dialog section')).filter((s) =>
    /^(Export from|Import into) /.test(s.querySelector('h3')?.textContent ?? ''),
  )
  expect(cards).toHaveLength(2)
  return cards.map((card) => card.getBoundingClientRect())
}

it('lays the Export and Import cards side by side on a wide dialog', async () => {
  await page.viewport(1280, 800)
  const [exportCard, importCard] = await openZipTab()
  expect(exportCard!.width).toBeGreaterThan(200)
  expect(importCard!.left).toBeGreaterThanOrEqual(exportCard!.right)
  expect(Math.abs(importCard!.top - exportCard!.top)).toBeLessThan(1)
  expect(Math.abs(importCard!.width - exportCard!.width)).toBeLessThan(1)
})

it('stacks the cards without horizontal overflow on a narrow dialog', async () => {
  await page.viewport(360, 800)
  const [exportCard, importCard] = await openZipTab()
  expect(importCard!.top).toBeGreaterThanOrEqual(exportCard!.bottom)
  expect(Math.abs(importCard!.left - exportCard!.left)).toBeLessThan(1)
  expect(exportCard!.right).toBeLessThanOrEqual(360)
  expect(importCard!.right).toBeLessThanOrEqual(360)
})
