// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'

import {
  createOfflineStudioClient,
  createOfflineStudioWriteClient,
  LifecycleModal,
  openWorkbenchDoc,
} from './index.ts'

const ROOT_ID = 'ORCH_260101001'
const BLOCKER =
  'Your role lacks UDO publish authority for this object type. Ask a security administrator to grant it. The grant is a UDO security record in F00950W.'

let root: ReturnType<typeof createRoot>
let container: HTMLElement
beforeEach(() => {
  vi.spyOn(CSSStyleSheet.prototype, 'insertRule').mockReturnValue(0)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  root.dispose()
  container.remove()
  vi.restoreAllMocks()
})

/** Opens the lifecycle dialog on the sample orchestration, reserved or shared, for a role that can or cannot publish. */
async function open(publishAuthority: boolean, lifecycle?: 'reserved') {
  const readClient = createOfflineStudioClient()
  const security = await readClient.getActionSecurity('ORCH')
  const shared = await readClient.getSingleUdo('ORCH', ROOT_ID)
  const doc = openWorkbenchDoc({
    family: 'orchestration',
    single: { ...shared, lifecycle: lifecycle ?? shared.lifecycle },
  })
  const ticket = {
    sessionId: 1,
    docLoadId: 1,
    revision: 0,
    family: doc.family,
    omwObjectName: ROOT_ID,
    baseFingerprint: doc.baseFingerprint,
  }
  root.render(
    <LifecycleModal
      canvasAttention={[]}
      doc={doc}
      dependencies={await readClient.getDependencies('ORCH', ROOT_ID)}
      usages={[]}
      readClient={readClient}
      writeClient={createOfflineStudioWriteClient('SANDBOX')}
      captureTicket={() => ticket}
      isDocumentTicketCurrent={() => true}
      onAppliedWrite={vi.fn()}
      onClose={vi.fn()}
      securityState="ready"
      security={{ ...security, publishAuthority }}
    />,
  )
  root.flush()
  await new Promise((resolve) => setTimeout(resolve, 35))
  root.flush()
}

const publishCard = () =>
  [...container.querySelectorAll<HTMLElement>('div')].find(
    (node) => node.firstElementChild?.textContent === 'Request publication',
  )!
const banners = () => [...publishCard().querySelectorAll<HTMLElement>('[role="status"]')]

describe('AT5 the UDO publish authority blocker in the lifecycle dialog', () => {
  it('shows the blocker as a tinted warning banner with an icon, in the same words', async () => {
    await open(false, 'reserved')
    expect(banners()).toHaveLength(1)
    const banner = banners()[0]!
    expect(banner.textContent).toBe(BLOCKER)
    expect(banner.querySelector('svg')).not.toBeNull()
    expect(banner.querySelector('[aria-hidden="true"] svg')).not.toBeNull()
    // The warning tone tints the banner: the dialog's own surface is not its background.
    expect(banner.style.background).toContain('warning')
    // The words appear once: the muted line they used to be is gone.
    expect(container.textContent.split('lacks UDO publish authority')).toHaveLength(2)
    const publish = [...container.querySelectorAll('button')].find(
      (button) => button.textContent.trim() === 'Request publication',
    )!
    expect(publish.disabled).toBe(true)
  })

  it('keeps the Project label and the publication fields beside the banner', async () => {
    await open(false, 'reserved')
    const labels = [...container.querySelectorAll('label')].map((label) => label.textContent)
    expect(labels).toContain('Project')
    expect(labels).toContain('Note to approver')
  })

  it('shows no banner in the publication card when the role can publish', async () => {
    await open(true, 'reserved')
    expect(banners()).toEqual([])
    expect(container.textContent).not.toContain('publish authority')
  })

  it('leaves another publish blocker as a plain line, without the F00950W hint', async () => {
    await open(false)
    expect(banners()).toEqual([])
    expect(container.textContent).not.toContain('F00950W')
  })
})
