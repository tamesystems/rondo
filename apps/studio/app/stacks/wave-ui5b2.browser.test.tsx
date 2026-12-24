import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it } from 'vite-plus/test'
import { page } from 'vite-plus/test/browser'

import type { StackSpec } from '@tamesystems/rondo-stacks'

import { StacksWorkbenchApp } from './App.tsx'
import { createOfflineEnterpriseOne } from './dev-mock.ts'
import { DRAFT_STORAGE_KEY } from './draft-storage.ts'

const SPEC: StackSpec = {
  version: 1,
  meta: { id: 'ui5b2-browser', title: 'Lot Desk', targets: ['e1', 'android'] },
  initialCard: 'main',
  initialState: {},
  orchestrations: {},
  cards: [
    {
      id: 'main',
      title: 'Pick lot',
      blocks: [
        {
          kind: 'form',
          id: 'frm-1',
          fields: [{ id: 'fld-lot', label: 'Lot', kind: 'text', stateKey: 'lot' }],
          actions: [],
        },
      ],
    },
  ],
}

const cleanups: (() => void)[] = []

afterEach(async () => {
  for (const fn of cleanups.splice(0)) {
    fn()
  }
  document.body.innerHTML = ''
  document.body.style.margin = ''
  localStorage.clear()
  await page.viewport(1280, 800)
})

function mountHandheldPreview(): HTMLDivElement {
  localStorage.setItem(
    DRAFT_STORAGE_KEY,
    JSON.stringify({ version: 1, selectedId: SPEC.meta.id, catalog: [SPEC] }),
  )
  document.body.style.margin = '0'
  const host = document.createElement('div')
  host.style.width = '100vw'
  document.body.append(host)
  const root = createRoot(host)
  root.render(
    <StacksWorkbenchApp
      enterpriseOne={createOfflineEnterpriseOne('BAUSER')}
      initialPreview="handheld"
    />,
  )
  root.flush()
  cleanups.push(() => {
    root.dispose()
    host.remove()
  })
  return host
}

function leafWithText(scope: ParentNode, text: string): HTMLElement {
  const found = [...scope.querySelectorAll<HTMLElement>('*')].find(
    (el) => el.children.length === 0 && el.textContent === text,
  )
  if (!found) {
    throw new Error(`Element with text "${text}" not found`)
  }
  return found
}

/** The simulated device screen: the 360px-wide box the app renders into before it is scaled. */
function deviceScreen(host: HTMLElement): HTMLElement {
  let current = host.querySelector<HTMLElement>('[data-e1-viewport="handheld"]')
  while (current !== null && current !== host && current.clientWidth !== 360) {
    current = current.parentElement
  }
  if (current === null || current === host) {
    throw new Error('360px handheld device screen not found')
  }
  return current
}

describe('Wave UI-5b2 AT3 in real Chromium: handheld preview at 360px device width', () => {
  it('never scrolls the device screen sideways', async () => {
    await page.viewport(1280, 800)
    const screen = deviceScreen(mountHandheldPreview())
    expect(screen.getBoundingClientRect().width).toBeCloseTo(324, 0)
    expect(getComputedStyle(screen).overflowX).toBe('hidden')
    expect(getComputedStyle(screen).overflowY).toBe('auto')
  })

  it('docks the simulator beside the device with the label print and no-scan cues in view', async () => {
    await page.viewport(1280, 800)
    const host = mountHandheldPreview()
    const panel = host.querySelector<HTMLElement>(
      'aside[aria-label="Android handheld simulator controls"]',
    )!
    const panelRect = panel.getBoundingClientRect()
    const screenRect = deviceScreen(host).getBoundingClientRect()
    expect(panelRect.right).toBeLessThanOrEqual(screenRect.left)
    expect(panelRect.top).toBeLessThan(screenRect.bottom)
    expect(screenRect.top).toBeLessThan(panelRect.bottom)

    for (const cue of [
      'Simulate label print (ZPL, after JDE confirms)',
      'This app has no scan field',
    ]) {
      const rect = leafWithText(panel, cue).getBoundingClientRect()
      expect(rect.width, cue).toBeGreaterThan(0)
      expect(rect.left, cue).toBeGreaterThanOrEqual(panelRect.left)
      expect(rect.right, cue).toBeLessThanOrEqual(panelRect.right)
      expect(rect.bottom, cue).toBeLessThanOrEqual(panelRect.bottom)
    }
  })
})
