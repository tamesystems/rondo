import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import {
  captureInHeadlessE1Shell,
  renderReviewGallery,
  serveStaticDist,
} from '../packages/rondo-packager/src/testing.ts'
import { handleMockAisStudioRoute } from './op1-a-shots-fixtures.ts'

// Reproducible headless Chrome CDP screenshot matrix & HTML review gallery for Rondo Studio and
// Rondo Player inside an EnterpriseOne Classic Page shell.
// Run via `pnpm run shots` (outputs `.shots/latest/index.html` and PNGs).

const STUDIO_DIST = resolve('apps', 'studio', 'dist')
const PLAYER_DIST = resolve('apps', 'player', 'dist')
const STUDIO_PATH = '/jde/e1pages/studio/'
const PLAYER_PATH = '/jde/e1pages/player/'
const OUT_DIR = resolve('.shots', 'latest')

const SHELL_HTML = String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Rondo Shots Shell</title>
<style>
  html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: #161513; }
  iframe { display: block; width: 100%; height: 100%; border: 0; }
</style>
</head>
<body>
<script>
const browse = (form, rowset) => ({ ServiceRequest1: { [form]: { data: { gridData: { rowset } } } } })
window.getUserId = () => 'SHOTS_BA'
window.getEnvironment = () => 'JDV920'
window.AISProxy = {
  callOrchestration(name, _input, reply) {
    if (name === 'E1STACKS_ORCH_USERROLES') {
      return reply(JSON.stringify(browse('fs_DATABROWSE_V95921', [{ F95921_FRROLE: 'BUYER' }])))
    }
    if (name === 'E1STACKS_ORCH_STACKLIST') {
      return reply(JSON.stringify(browse('fs_DATABROWSE_F55STACKS', [
        {
          F55STACKS_KY: 'held-orders',
          F55STACKS_DL01: 'Sales Order Hold Release',
          F55STACKS_DESC: 'Review held sales orders and release credit or margin holds.',
          F55STACKS_CAT: 'Order Management',
          F55STACKS_OBNM: 'STACK|HELD_ORDERS',
          F55STACKS_MODE: 'MUTATION',
        },
        {
          F55STACKS_KY: 'lot-qa-workbench',
          F55STACKS_DL01: 'Lot Expiration & QA Disposition',
          F55STACKS_DESC: 'Monitor expiring lots and place quality holds.',
          F55STACKS_CAT: 'Quality Assurance',
          F55STACKS_OBNM: 'STACK|LOT_QA',
          F55STACKS_MODE: 'QUERY',
        },
      ])))
    }
    return reply(JSON.stringify({
      jde__status: 'SUCCESS',
      rows: [
        { F4201_DOCO: '00240118', F4201_DCTO: 'SO', F4201_AN8: '4242', F4201_HOLD: 'C1', F4201_OTOT: 18420.5 },
        { F4201_DOCO: '00240145', F4201_DCTO: 'SO', F4201_AN8: '4310', F4201_HOLD: 'M2', F4201_OTOT: 4210.0 },
      ],
    }))
  },
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms))
async function post(url, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) throw new Error(url + ' failed: ' + res.status)
}
async function until(check, label) {
  for (let i = 0; i < 160; i += 1) {
    if (check()) return
    await wait(50)
  }
  throw new Error('Timed out waiting for ' + label)
}

let activeFrame = null
async function openScene(src, readyCheck, label) {
  if (activeFrame) activeFrame.remove()
  const frame = document.createElement('iframe')
  frame.src = src
  document.body.append(frame)
  activeFrame = frame
  await until(() => {
    try {
      return Boolean(frame.contentDocument && readyCheck(frame.contentDocument))
    } catch {
      return false
    }
  }, label)
  await wait(350)
  return frame
}

async function run() {
  // 1. 1000x760 E1 Classic Page Design (default rails)
  await post('/emulate', { width: 1000, height: 760, colorScheme: 'light', forcedColors: 'none' })
  await openScene('${STUDIO_PATH}home.html?mode=design', (d) => d.querySelector('[aria-label="Visual Studio"]'), 'Design 1000px')
  await post('/capture', {
    id: 'e1-1000-design',
    title: 'E1 1000×760 — Design (Default)',
    action: 'Open Studio Design mode at 1000×760 EnterpriseOne Classic Page width.',
    check: 'Draft status pill visible, Inspector toggle visible, no horizontal clipping or broken chrome.',
  })

  // 2. 1000x760 E1 Classic Page Design — Focus / True-Size mode
  await openScene('${STUDIO_PATH}home.html?mode=design&viewport=e1&focus=1', (d) => d.querySelector('[data-studio-focus-mode="true"]'), 'Design Focus 1000px')
  await post('/capture', {
    id: 'e1-1000-design-focus',
    title: 'E1 1000×760 — Design Focus (True-Size)',
    action: 'Open Design mode with Focus mode enabled on the E1 1000px frame.',
    check: 'Both Outline and Inspector collapsed; canvas uses full width without horizontal overflow.',
  })

  // 3. 1000x760 CaféOne 640px frame preview
  await openScene('${STUDIO_PATH}home.html?mode=design&viewport=cafeone', (d) => d.querySelector('[aria-label="Visual Studio"]'), 'CafeOne 640px')
  await post('/capture', {
    id: 'e1-1000-cafeone-design',
    title: 'E1 1000×760 — CaféOne 640px Frame',
    action: 'Switch canvas viewport to CaféOne 640px.',
    check: 'Split blocks and forms stack cleanly via container queries; zero squeezed columns.',
  })

  // 4. 1000x760 Missing Remix deep-link (?stack=nonexistent-remix-id)
  await openScene('${STUDIO_PATH}home.html?stack=nonexistent-remix-id', (d) => (d.body?.innerText || '').includes('was not found'), 'Missing stack StateScreen')
  await post('/capture', {
    id: 'e1-1000-missing-remix',
    title: 'E1 1000×760 — Missing Remix Deep-Link',
    action: 'Open Studio with ?stack=nonexistent-remix-id (Player → Remix miss).',
    check: 'Explicit StateScreen explains missing local draft with Open default, Import, and Create actions.',
  })

  // 5. 1000x760 Run mode — Error simulator
  await openScene('${STUDIO_PATH}home.html?mode=run&sim=error', (d) => (d.body?.innerText || '').includes('Simulator') || (d.body?.innerText || '').includes('Error'), 'Run error sim')
  await post('/capture', {
    id: 'e1-1000-run-error',
    title: 'E1 1000×760 — Run Mode (Error Simulator)',
    action: 'Open Run mode with ?sim=error at 1000×760.',
    check: 'Error banner and simulator controls stay legible and unclipped at 1000px.',
  })

  // 6. 1440x900 Dark mode Design + Outline
  await post('/emulate', { width: 1440, height: 900, colorScheme: 'dark', forcedColors: 'none' })
  await openScene('${STUDIO_PATH}home.html?mode=design&theme=dark&panel=outline', (d) => d.querySelector('[aria-label="Visual Studio"]'), 'Dark Design 1440px')
  await post('/capture', {
    id: 'dark-1440-design',
    title: 'Dark Mode 1440×900 — Design + Outline',
    action: 'Open Design mode in dark theme with Outline open.',
    check: 'All tokens, canvas selection surfaces, draft pill, and Inspector fields preserve contrast.',
  })

  // 7. 1440x900 Dark mode Orchestrations
  await openScene('${STUDIO_PATH}home.html?mode=orchestrator&theme=dark', (d) => (d.body?.innerText || '').length > 100, 'Dark Orchestrator 1440px')
  await post('/capture', {
    id: 'dark-1440-orchestrator',
    title: 'Dark Mode 1440×900 — Orchestrations',
    action: 'Open Orchestrator Studio in dark theme.',
    check: 'Catalog, FlowCanvas, and inspector panels preserve dark Redwood token contrast.',
  })

  // 8. 1440x900 Forced Colors Design
  await post('/emulate', { width: 1440, height: 900, colorScheme: 'light', forcedColors: 'active' })
  await openScene('${STUDIO_PATH}home.html?mode=design&theme=light', (d) => d.querySelector('[aria-label="Visual Studio"]'), 'Forced colors Design')
  await post('/capture', {
    id: 'forced-colors-1440-design',
    title: 'Forced Colors 1440×900 — Design',
    action: 'Emulate Windows High Contrast (forced-colors: active) via CDP.',
    check: 'Borders, buttons, focus rings, and selection indicators remain distinguishable.',
  })

  // 8b. 1440x900 High-Contrast Theme (Kento first-class high-contrast)
  await post('/emulate', { width: 1440, height: 900, colorScheme: 'light', forcedColors: 'none' })
  await openScene('${STUDIO_PATH}home.html?mode=design&theme=high-contrast', (d) => d.querySelector('[aria-label="Visual Studio"]'), 'High-contrast Design 1440px')
  await post('/capture', {
    id: 'high-contrast-1440-design',
    title: 'High Contrast 1440×900 — Design (Kento Theme)',
    action: 'Open Design mode with ?theme=high-contrast.',
    check: 'Kento high-contrast surface, border, and brand tokens render cleanly with WCAG AAA contrast.',
  })

  // 8c. 1440x900 Design — Empty Data Scenario (Wave 1 real empty state)
  const emptyFrame = await openScene('${STUDIO_PATH}home.html?mode=design&theme=light', (d) => d.querySelector('[aria-label="Visual Studio"]'), 'Design Empty Scenario')
  const scenarios = emptyFrame.contentDocument.querySelector('[aria-label="Canvas preview data scenario"]')
  if (scenarios.matches('select')) {
    setField(emptyFrame.contentDocument, 'select[aria-label="Canvas preview data scenario"]', 'empty')
  } else {
    press(scenarios, 'Empty')
  }
  await until(() => scenarios.value === 'empty' || scenarios.querySelector('[aria-pressed="true"]')?.textContent.trim() === 'Empty', 'Empty scenario selected')
  await wait(350)
  await post('/capture', {
    id: 'design-1440-empty-scenario',
    title: 'Design 1440×900 — Empty Data Scenario',
    action: 'Click Empty in the Canvas Data-Scenario bar.',
    check: 'Table renders true empty state without substituting fake preview rows.',
  })

  // 8d. 1440x900 Run Mode — Causal Debugger (Wave 1 Live state panel)
  const runFrame = await openScene('${STUDIO_PATH}home.html?mode=run&theme=light', (d) => Array.from(d.querySelectorAll('button')).some((b) => (b.textContent || '').includes('Trace & state')), 'Run Causal Debugger')
  const devToolsBtn = Array.from(runFrame.contentDocument.querySelectorAll('button')).find((b) => (b.textContent || '').includes('Trace & state'))
  if (devToolsBtn) {
    devToolsBtn.click()
    await wait(250)
  }
  const liveStateBtn = Array.from(runFrame.contentDocument.querySelectorAll('button')).find((b) => (b.textContent || '').includes('Live state'))
  if (liveStateBtn) {
    liveStateBtn.click()
    await wait(350)
  }
  await post('/capture', {
    id: 'run-1440-causal-debugger',
    title: 'Run 1440×900 — Causal State Debugger',
    action: 'Open Run mode and expand the Live state causal debugger.',
    check: 'Reader/writer chips, inline state overrides, predicate traces, and Copy redacted fixture button are visible.',
  })

  // 8e. Open both publishing entry points without submitting either form.
  await post('/emulate', { width: 1000, height: 760, colorScheme: 'light', forcedColors: 'none' })
  async function design(panel = '') {
    return (await openScene('${STUDIO_PATH}home.html?mode=design&theme=light' + panel,
      d => d.querySelector('[aria-label="Visual Studio"]'), 'Studio Design')).contentDocument
  }
  const promotion = await design()
  const tools = promotion.querySelector('summary[aria-label="More Stack tools"]')
  tools.click()
  press(tools.closest('details'), 'Promote')
  await review('e1-1000-promotion-modal', 'E1 1000×760 — Promotion',
    'Choose Promote from More Stack tools.', 'Check the target environment, version and plan actions.',
    () => promotion.querySelector('dialog[open] #promo-version'))

  const publish = await design('&panel=outline')
  press(publish, 'Publish to Rondo Player')
  await review('e1-1000-publish-modal', 'E1 1000×760 — Publish to Player',
    'Open Publish to Rondo Player from the Outline.', 'Check the environment, version and review actions.',
    () => publish.querySelector('dialog[open] #publish-env'))

  // 8f. Read and Create presets, then the newly selected binding in the Inspector.
  const fs = await design()
  press(fs, '+ JDE data')
  await until(() => fs.querySelector('#add-orch-source-kind'), 'Add data source')
  setField(fs, '#add-orch-source-kind', 'formService')
  await until(() => fs.querySelector('#add-fs-preset'), 'Form Service presets')
  setField(fs, '#add-fs-preset', 'P4101_W4101E')
  await review('e1-1000-form-service-read-modal', 'E1 1000×760 — Form Service Read',
    'Choose the Item Master read preset.', 'Read hides the OK button control ID and keeps Advanced collapsed.',
    () => fs.querySelector('#add-fs-form')?.value === 'P4101_W4101E' &&
      fs.querySelector('#add-fs-action')?.value === 'R' && !fs.querySelector('#add-fs-submit-ctrl'))

  setField(fs, '#add-fs-preset', 'P4113_W4113A')
  await review('e1-1000-form-service-modal', 'E1 1000×760 — Form Service Create',
    'Choose the Inventory Transfers create preset.', 'Check the OK button control ID, hint and Advanced disclosure.',
    () => fs.querySelector('#add-fs-action')?.value === 'C' && fs.querySelector('#add-fs-submit-ctrl')?.value === '12',
    () => fs.querySelector('#add-fs-label').closest('details').querySelector('summary'))
  press(fs, 'Add form service')
  await review('e1-1000-form-service-inspector', 'E1 1000×760 — Form Service Inspector',
    'Add the Inventory Transfers binding.', 'Check the selected form, action, OK button control ID and control mappings.',
    () => fs.querySelector('#insp-fs-formname')?.value === 'P4113_W4113A',
    () => fs.querySelector('#insp-fs-submitctrl'))

  // 8g. Use the same Guided Update Form for phone layout and timeout recovery.
  await post('/emulate', { width: 390, height: 844, colorScheme: 'light', forcedColors: 'none' })
  const phone = (await openScene('${STUDIO_PATH}home.html?mode=run&theme=light',
    d => d.querySelector('[aria-label="Run-mode simulator"]'), 'Run at 390px')).contentDocument
  press(phone, '+ New')
  await until(() => phone.body.innerText.includes('Guided Update Form'), 'Guided Update Form template')
  clickBtn(phone, b => b.textContent.includes('Guided Update Form'), 'Guided Update Form')
  await until(() => phone.querySelector('#f-record'), 'Record number')
  await wait(350)
  for (const el of phone.querySelectorAll('*')) {
    if (el.scrollWidth > el.clientWidth && (el === phone.scrollingElement ||
        ['auto', 'scroll'].includes(getComputedStyle(el).overflowX))) {
      throw new Error('Mobile Run overflow at ' + el.tagName + ' (' + el.scrollWidth + 'px > ' + el.clientWidth + 'px)')
    }
  }
  await post('/capture', {
    id: 'mobile-390-run',
    title: 'Mobile 390×844 — Run',
    action: 'Open the Guided Update Form in Run mode at phone width.',
    check: 'Check toolbar wrapping and confirm the form fits without horizontal scrolling.',
  })

  // 8h. Reopen the saved draft with a simulated network timeout.
  await post('/emulate', { width: 1000, height: 760, colorScheme: 'light', forcedColors: 'none' })
  const recovery = (await openScene('${STUDIO_PATH}home.html?mode=run&sim=unknown&theme=light',
    d => d.querySelector('#f-record'), 'Guided Update Form with unconfirmed simulator')).contentDocument
  setField(recovery, '#f-record', '240118')
  setField(recovery, '#f-value', 'Approved')
  await until(() => Array.from(recovery.querySelectorAll('button:enabled')).some(b => b.textContent.trim() === 'Update record'), 'Update ready')
  press(recovery, 'Update record')
  await until(() => recovery.querySelector('dialog[open]'), 'Confirm update')
  press(recovery.querySelector('dialog[open]'), 'Update record')
  const banner = () => recovery.querySelector('[aria-label="Reconcile unconfirmed update"]')
  await review('e1-1000-recovery-banner', 'E1 1000×760 — Unconfirmed update',
    'Confirm an update with a simulated timeout.', 'Check the recovery warning, verification and reconciliation actions.',
    banner, banner)

  // 9. 1000x760 Mode A Player (Light & Dark)
  await openScene('${PLAYER_PATH}home.html?theme=light', (d) => (d.body?.innerText || '').includes('Sales Order Hold Release'), 'Player 1000px light')
  await post('/capture', {
    id: 'player-1000-light',
    title: 'Mode A Player 1000×760 — Light Catalog',
    action: 'Open Rondo Player inside 1000×760 E1 shell with populated catalog.',
    check: 'Launcher cards, filters, and action buttons align cleanly at 1000px.',
  })

  await post('/emulate', { width: 1000, height: 760, colorScheme: 'dark', forcedColors: 'none' })
  await openScene('${PLAYER_PATH}home.html?theme=dark', (d) => (d.body?.innerText || '').includes('Sales Order Hold Release'), 'Player 1000px dark')
  await post('/capture', {
    id: 'player-1000-dark',
    title: 'Mode A Player 1000×760 — Dark Catalog',
    action: 'Open Rondo Player inside 1000×760 E1 shell in dark mode.',
    check: 'Dark Redwood surfaces, cards, badges, and filters maintain high legibility.',
  })

  // ---------------------------------------------------------------------------
  // Wave OP1-A Visual Sign-Off Matrix (docs/ORCHESTRATOR_UX_SPEC.md §9)
  // ---------------------------------------------------------------------------
  function setField(doc, selector, value) {
    const el = doc.querySelector(selector)
    if (!el) throw new Error('Missing input: ' + selector)
    el.focus()
    el.value = value
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
  }
  function clickBtn(doc, match, label) {
    const btn = Array.from(doc.querySelectorAll('button')).find(match)
    if (!btn) throw new Error('Missing button: ' + label)
    btn.click()
    return btn
  }
  async function openOrchMockSession(width, height, theme, forcedColors = 'none') {
    await post('/emulate', { width, height, colorScheme: theme === 'dark' ? 'dark' : 'light', forcedColors })
    const frame = await openScene(
      '${STUDIO_PATH}home.html?mode=orchestrator&theme=' + theme,
      (d) => Array.from(d.querySelectorAll('button')).some((b) => (b.textContent || '').includes('Connect AIS')),
      'Orchestrator shell ' + width + ' ' + theme,
    )
    const d = frame.contentDocument
    clickBtn(d, (b) => (b.textContent || '').includes('Connect AIS'), 'Connect AIS')
    await until(() => Boolean(d.querySelector('#direct-ais-url')), 'Direct AIS modal')
    setField(d, '#direct-ais-url', location.origin + '/jderest')
    setField(d, '#direct-ais-user', 'SHOTS_BA')
    setField(d, '#direct-ais-password', 'demo')
    await wait(100)
    clickBtn(d, (b) => (b.textContent || '').trim().includes('Connect to AIS'), 'Connect to AIS')
    await until(() => (d.body?.innerText || '').includes('ORCH_OrderFulfillment'), 'ORCH_OrderFulfillment loaded')
    await wait(300)
    const dismissBtn = Array.from(d.querySelectorAll('button')).find((b) => (b.textContent || '').trim() === 'Dismiss')
    if (dismissBtn) {
      dismissBtn.click()
      await wait(150)
    }
    return frame
  }
  function selectNode(el) {
    if (!el) throw new Error('Node element missing')
    const btn = el.querySelector('button[aria-pressed]')
    if (btn) btn.click()
    else el.click()
  }
  async function selectOrchByName(doc, name) {
    if (doc.querySelector('[data-insert-palette="true"]')) {
      const inp = doc.querySelector('input[aria-label="Find a step type"]')
      if (inp) inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      await wait(150)
    }
    const showCat = Array.from(doc.querySelectorAll('button')).find((b) => (b.textContent || '').includes('Show Catalog'))
    if (showCat) {
      showCat.click()
      await wait(250)
    }
    await until(
      () => Array.from(doc.querySelectorAll('#orch-catalog-sidebar button')).some((b) => (b.textContent || '').includes(name)),
      'Catalog item ' + name + ' (sidebar=' + Boolean(doc.querySelector('#orch-catalog-sidebar')) + ', btns=' + Array.from(doc.querySelectorAll('#orch-catalog-sidebar button')).map((b) => (b.textContent || '').trim().slice(0, 32)).join('|') + ')',
    )
    const item = Array.from(doc.querySelectorAll('#orch-catalog-sidebar button')).find((b) => (b.textContent || '').includes(name))
    if (!item) throw new Error('Catalog item not found: ' + name)
    item.click()
    await until(() => {
      const busy = doc.querySelector('aside[aria-busy="true"]')
      const heading = Array.from(doc.querySelectorAll('h1, h2')).find((h) => (h.textContent || '').trim() === name)
      return !busy && Boolean(heading)
    }, 'Loaded ' + name)
    await wait(350)
    const hideCat = Array.from(doc.querySelectorAll('button')).find((b) => (b.textContent || '').includes('Hide Catalog'))
    if (hideCat && window.innerWidth < 1360) {
      hideCat.click()
      await wait(200)
    }
    doc.defaultView?.scrollTo(0, 0)
  }
  async function setInspectorSection(doc, titleText, wantExpanded) {
    const findBtn = () => {
      const aside = doc.querySelector('aside[aria-label="Step and Orchestration Inspector"]')
      if (!aside) throw new Error('Inspector aside missing')
      return Array.from(aside.querySelectorAll('button[aria-expanded]')).find((b) => (b.textContent || '').trim().startsWith(titleText))
    }
    const btn = findBtn()
    if (!btn) throw new Error('Inspector section not found: ' + titleText)
    const cur = btn.getAttribute('aria-expanded') === 'true'
    if (cur !== wantExpanded) {
      btn.click()
      await until(() => (findBtn()?.getAttribute('aria-expanded') === 'true') === wantExpanded, titleText + ' expanded=' + wantExpanded)
      await wait(150)
    }
  }

  // OP1-A #1: Start selected, Inputs open, 6 inputs including OrderLines array parent & children (Light 1000x760)
  const op1aLight = await openOrchMockSession(1000, 760, 'light')
  const d1 = op1aLight.contentDocument
  clickBtn(d1, (b) => (b.textContent || '').includes('OrderLines') && b.hasAttribute('aria-expanded'), 'Expand OrderLines array')
  await until(() => Boolean(d1.querySelector('[data-array-children]')), 'OrderLines array children')
  const aside1 = d1.querySelector('aside[aria-label="Step and Orchestration Inspector"]')
  if (aside1) aside1.scrollTop = 100
  await wait(250)
  await post('/capture', {
    id: 'op1a-01-start-inputs-array-1000-light',
    title: 'OP1-A §9.1 — Start Inputs + Array Children (1000×760 Light)',
    action: 'Select Start on ORCH_OrderFulfillment and expand OrderLines array input row.',
    check: 'Six inputs visible, OrderLines shows array of 3 fields with 16px indented child fields, zero nested boxes.',
  })

  // OP1-A #2: Start selected, filter set to "file" (Light 1000x760)
  if (aside1) aside1.scrollTop = 0
  setField(d1, 'input[aria-label="Find an option"]', 'file')
  await wait(300)
  await post('/capture', {
    id: 'op1a-02-start-filter-file-1000-light',
    title: 'OP1-A §9.2 — Start Filter "file" with Highlights (1000×760 Light)',
    action: 'Type "file" into Find an option on Start inspector.',
    check: 'Matches shown across Inputs and Files with <mark> highlights and polite match count under filter.',
  })
  setField(d1, 'input[aria-label="Find an option"]', '')
  await wait(250)

  // OP1-A #3a: Start all sections collapsed on configured orchestration
  await setInspectorSection(d1, 'Inputs', false)
  await wait(200)
  await post('/capture', {
    id: 'op1a-03a-start-collapsed-configured-1000-light',
    title: 'OP1-A §9.3a — Start All Sections Collapsed (Configured, 1000×760)',
    action: 'Collapse Inputs so all Start sections show header summaries.',
    check: 'Non-zero summaries only (inputs/required, files, variables, step values, Stateful/Monitored, schedule).',
  })

  // OP1-A #3b: Start all sections collapsed on empty orchestration
  await selectOrchByName(d1, 'ORCH_EmptyDraft')
  await setInspectorSection(d1, 'Inputs', false)
  await wait(250)
  await post('/capture', {
    id: 'op1a-03b-start-collapsed-empty-1000-light',
    title: 'OP1-A §9.3b — Start Collapsed Empty Orchestration (1000×760)',
    action: 'Open ORCH_EmptyDraft with all Start sections collapsed.',
    check: 'Zero section summaries, Start shows "Takes no inputs", End shows "No outputs selected", empty stage CTA visible.',
  })

  // OP1-A #4: End selected, Outputs open, grid expanded, indeterminate group checkbox, Missing source row
  await selectOrchByName(d1, 'ORCH_OrderFulfillment')
  selectNode(d1.querySelector('[data-flow-node="end"]'))
  await until(() => (d1.querySelector('aside[aria-label="Step and Orchestration Inspector"]')?.textContent || '').includes('Lot availability grid'), 'End outputs tree')
  await wait(250)
  clickBtn(d1, (b) => (b.textContent || '').includes('Lot availability grid') && b.hasAttribute('aria-expanded'), 'Expand Lot availability grid')
  await wait(250)
  const endScroll1 = d1.querySelector('aside[aria-label="Step and Orchestration Inspector"] [role="region"]')
  if (endScroll1) endScroll1.scrollTop = endScroll1.scrollHeight
  const endAside1 = d1.querySelector('aside[aria-label="Step and Orchestration Inspector"]')
  if (endAside1) endAside1.scrollTop = 240
  await wait(200)
  await post('/capture', {
    id: 'op1a-04-end-outputs-grid-missing-1000-light',
    title: 'OP1-A §9.4 — End Outputs, Grid Expanded & Missing Source (1000×760 Light)',
    action: 'Select End on ORCH_OrderFulfillment and expand Lot availability grid.',
    check: 'Indeterminate Inputs checkbox, expanded grid options, and Missing source StatusBadge + Remove from outputs.',
  })

  // OP1-A #5: End selected, Output script open with Groovy runtime notice
  await setInspectorSection(d1, 'Outputs', false)
  await setInspectorSection(d1, 'Output script', true)
  await wait(250)
  await post('/capture', {
    id: 'op1a-05-end-output-script-notice-1000-light',
    title: 'OP1-A §9.5 — End Output Script + Runtime Notice (1000×760 Light)',
    action: 'Open Output script section on End inspector when Groovy is not installed on server.',
    check: 'Warning Banner states "Groovy is not installed on this server" with Jython guidance.',
  })

  // OP1-A #6: Step selected, Mappings open at standard 400px dock (Mapped, Uses default, Required, Missing source)
  const checkLotNode = Array.from(d1.querySelectorAll('[data-flow-node="step"]')).find((el) => (el.textContent || '').includes('Check the lot'))
  selectNode(checkLotNode)
  await until(() => (d1.querySelector('aside[aria-label="Step and Orchestration Inspector"]')?.textContent || '').includes('WarehouseCode'), 'Step live sync inputs')
  await wait(350)
  await post('/capture', {
    id: 'op1a-06-step-mappings-standard-1000-light',
    title: 'OP1-A §9.6 — Step Mappings Standard 400px Dock (1000×760 Light)',
    action: 'Select "Check the lot" step at 1000×760 standard 400px dock.',
    check: 'Rows show Mapped, Uses default, Required, and Missing source badges cleanly without crowding.',
  })

  // OP1-A #7: Same step in wide 640px dock
  clickBtn(d1, (b) => b.getAttribute('aria-label') === 'Widen inspector', 'Widen inspector')
  await wait(350)
  await post('/capture', {
    id: 'op1a-07-step-mappings-wide-1000-light',
    title: 'OP1-A §9.7 — Step Mappings Wide 640px Dock (1000×760 Light)',
    action: 'Click Widen inspector on "Check the lot" at 1000×760.',
    check: '640px dock shows single-line mapping rows while leaving 360px canvas visible beside it.',
  })
  clickBtn(d1, (b) => b.getAttribute('aria-label') === 'Narrow inspector', 'Narrow inspector')
  await wait(250)

  // OP1-A #8b: Wire view in XL ModalDialog at 1000px
  clickBtn(d1, (b) => (b.textContent || '').includes('Open wire view'), 'Open wire view modal')
  await until(() => Boolean(d1.querySelector('[aria-label="Visual Wire Mapper"]')), 'WireMapper modal')
  await wait(450)
  await post('/capture', {
    id: 'op1a-08b-wire-view-modal-1000-light',
    title: 'OP1-A §9.8b — Wire View XL Dialog (1000×760 Light)',
    action: 'Open wire view at 1000×760 (< 1360px).',
    check: 'Opens inside ModalDialog size="xl" with paired tables, solid brand wires, dashed danger missing wire, Close wire view CTA.',
  })
  clickBtn(d1, (b) => (b.textContent || '').includes('Close wire view'), 'Close wire view modal')
  await wait(250)

  // OP1-A #9: If this step fails with Continue + orchestration handler (2 inputs)
  const postTransferNode = Array.from(d1.querySelectorAll('[data-flow-node="step"]')).find((el) => (el.textContent || '').includes('Post the transfer'))
  selectNode(postTransferNode)
  await wait(300)
  await setInspectorSection(d1, 'Step', false)
  await setInspectorSection(d1, 'Mappings', false)
  await setInspectorSection(d1, 'If this step fails', true)
  await wait(250)
  await post('/capture', {
    id: 'op1a-09-step-if-fails-1000-light',
    title: 'OP1-A §9.9 — If This Step Fails (Continue + Handler, 1000×760)',
    action: 'Select "Post the transfer" and open If this step fails.',
    check: 'SegmentedControl on Continue, errorResponseVariable & additionalErrorText visible, summary shows Continues · Runs ORCH_FailureEscalation.',
  })

  // OP1-A #10a & #10b: Insert palette open & filtered to "rep"
  const addStepEdge = d1.querySelector('button[aria-label="Add a step here"]')
  if (!addStepEdge) throw new Error('Edge + button not found')
  addStepEdge.click()
  await until(() => Boolean(d1.querySelector('[data-insert-palette="true"]')), 'Insert palette open')
  await wait(300)
  await post('/capture', {
    id: 'op1a-10a-insert-palette-open-1000-light',
    title: 'OP1-A §9.10a — Insert Palette Open (1000×760 Light)',
    action: 'Click edge + button to open grouped 16-entry insert palette.',
    check: 'Popover does not clip, sentence-case group headings, icon + title + description rows.',
  })
  setField(d1, 'input[aria-label="Find a step type"]', 'rep')
  await wait(250)
  await post('/capture', {
    id: 'op1a-10b-insert-palette-rep-1000-light',
    title: 'OP1-A §9.10b — Insert Palette Filtered "rep" (1000×760 Light)',
    action: 'Type "rep" into Find a step type.',
    check: 'Filters cleanly to matching step types (Report, While loop, etc.) with unclipped popover.',
  })
  d1.querySelector('input[aria-label="Find a step type"]')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await wait(200)

  // OP1-A #11: 15-step branched sample at 1000px with End selected & keyboard focus on a branch step
  await selectOrchByName(d1, 'ORCH_Branched15')
  selectNode(d1.querySelector('[data-flow-node="end"]'))
  await wait(300)
  const branchSteps = Array.from(d1.querySelectorAll('[data-flow-node="step"]'))
  const focusTarget = branchSteps[3] || branchSteps[1] || branchSteps[0]
  if (focusTarget) {
    focusTarget.scrollIntoView({ block: 'center' })
    focusTarget.focus()
    focusTarget.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
  }
  await wait(350)
  await post('/capture', {
    id: 'op1a-11-branched-15-focus-end-1000-light',
    title: 'OP1-A §9.11 — 15-Step Branched Sample, Branch Focused & End Selected (1000×760)',
    action: 'Open 15-step branched sample at 1000×760, select End, focus a branch step via keyboard.',
    check: 'End inspector stays open while visible keyboard focus ring sits on a branch step; zero horizontal page overflow.',
  })

  // OP1-A #12: Read-only orchestration with single Reserve banner
  await selectOrchByName(d1, 'ORCH_SharedReadOnly')
  await wait(300)
  await post('/capture', {
    id: 'op1a-12-readonly-reserve-banner-1000-light',
    title: 'OP1-A §9.12 — Read-Only Orchestration with Reserve Banner (1000×760)',
    action: 'Open ORCH_SharedReadOnly (Shared lifecycle).',
    check: 'Single info Banner under filter ("Reserve this orchestration to make changes" + Reserve), disabled controls, no Add/Remove buttons.',
  })

  // OP1-A #8a: Wire view docked beside canvas at 1440x900
  const op1a1440 = await openOrchMockSession(1440, 900, 'light')
  const d1440 = op1a1440.contentDocument
  const step1440 = Array.from(d1440.querySelectorAll('[data-flow-node="step"]')).find((el) => (el.textContent || '').includes('Check the lot'))
  selectNode(step1440)
  await until(() => (d1440.querySelector('aside[aria-label="Step and Orchestration Inspector"]')?.textContent || '').includes('WarehouseCode'), 'Step sync 1440')
  await setInspectorSection(d1440, 'Step', false)
  await wait(200)
  clickBtn(d1440, (b) => (b.textContent || '').includes('Open wire view'), 'Open wire view docked')
  await until(() => Boolean(d1440.querySelector('[aria-label="Visual Wire Mapper"]')), 'Docked WireMapper')
  await wait(450)
  await post('/capture', {
    id: 'op1a-08a-wire-view-docked-1440-light',
    title: 'OP1-A §9.8a — Wire View Docked Beside Canvas (1440×900 Light)',
    action: 'Open wire view on "Check the lot" at 1440×900.',
    check: 'Dock widens to min(820px, ...), canvas stays visible beside it, solid + dashed danger bezier wires align with rows.',
  })

  // OP1-A Dark mode 1000x760 (Start Inputs + End Outputs + Step Mappings)
  const op1aDark = await openOrchMockSession(1000, 760, 'dark')
  const dDark = op1aDark.contentDocument
  clickBtn(dDark, (b) => (b.textContent || '').includes('OrderLines') && b.hasAttribute('aria-expanded'), 'Dark expand OrderLines')
  await wait(300)
  await post('/capture', {
    id: 'op1a-dark-01-start-inputs-1000',
    title: 'OP1-A Dark 1000×760 — Start Inputs + Array Children',
    action: 'Open ORCH_OrderFulfillment Start inspector in dark theme at 1000×760.',
    check: 'Dark Redwood tokens preserve contrast across pills, array indentation, switches, and inputs.',
  })
  selectNode(dDark.querySelector('[data-flow-node="end"]'))
  await until(() => (dDark.querySelector('aside[aria-label="Step and Orchestration Inspector"]')?.textContent || '').includes('Lot availability grid'), 'Dark End outputs')
  await wait(250)
  clickBtn(dDark, (b) => (b.textContent || '').includes('Lot availability grid') && b.hasAttribute('aria-expanded'), 'Dark expand grid')
  await wait(300)
  await post('/capture', {
    id: 'op1a-dark-04-end-outputs-1000',
    title: 'OP1-A Dark 1000×760 — End Outputs + Grid + Missing Source',
    action: 'Select End on ORCH_OrderFulfillment in dark theme and expand grid.',
    check: 'Dark checkboxes, indeterminate state, grid panel, and Missing source badge preserve contrast.',
  })
  const stepDark = Array.from(dDark.querySelectorAll('[data-flow-node="step"]')).find((el) => (el.textContent || '').includes('Check the lot'))
  selectNode(stepDark)
  await until(() => (dDark.querySelector('aside[aria-label="Step and Orchestration Inspector"]')?.textContent || '').includes('WarehouseCode'), 'Dark step sync')
  await wait(350)
  await post('/capture', {
    id: 'op1a-dark-06-step-mappings-1000',
    title: 'OP1-A Dark 1000×760 — Step Mappings Standard Dock',
    action: 'Select "Check the lot" step in dark theme at 1000×760.',
    check: 'All four mapping status badges and live sync line maintain WCAG AA contrast in dark mode.',
  })

  // OP1-A 640px wide CaféOne pane (Light & Dark)
  async function openMobileInspector(doc) {
    const drawer = () => doc.querySelector('[role="dialog"][aria-label="Inspector"] aside')
    if (!drawer()) press(doc, 'Show Inspector')
    await until(drawer, 'Inspector drawer')
    await wait(300)
  }
  const op1a640 = await openOrchMockSession(640, 760, 'light')
  const d640 = op1a640.contentDocument
  await wait(250)
  await post('/capture', {
    id: 'op1a-640-canvas-light',
    title: 'OP1-A 640×760 — CaféOne Narrow Canvas (Light)',
    action: 'Open ORCH_OrderFulfillment at 640px CaféOne width.',
    check: 'Inspector closed by default, Start shows at most 3 pills + "+N" overflow, zero horizontal page overflow.',
  })
  selectNode(d640.querySelector('[data-flow-node="start"]'))
  await wait(300)
  await openMobileInspector(d640)
  await post('/capture', {
    id: 'op1a-640-inspector-light',
    title: 'OP1-A 640×760 — CaféOne Narrow Inspector Open (Light)',
    action: 'Open inspector at 640px wide.',
    check: 'Inspector opens cleanly as overlay/drawer without widen button or horizontal overflow.',
  })

  // OP1-A 640px wide CaféOne pane (Dark)
  const op1a640Dark = await openOrchMockSession(640, 760, 'dark')
  const d640d = op1a640Dark.contentDocument
  await openMobileInspector(d640d)
  await post('/capture', {
    id: 'op1a-640-inspector-dark',
    title: 'OP1-A 640×760 — CaféOne Narrow Inspector Open (Dark)',
    action: 'Open inspector at 640px wide in dark mode.',
    check: 'Dark narrow inspector drawer/overlay has clean contrast and zero horizontal overflow.',
  })

  // OP1-A #13: forced-colors: active with Start selected and focused (1000x760)
  const op1aFc = await openOrchMockSession(1000, 760, 'light', 'active')
  const dFc = op1aFc.contentDocument
  const startFc = dFc.querySelector('[data-flow-node="start"]')
  if (startFc) {
    selectNode(startFc)
    startFc.focus()
  }
  await wait(300)
  await post('/capture', {
    id: 'op1a-13-forced-colors-start-focused-1000',
    title: 'OP1-A §9.13 — Forced Colors Active, Start Selected & Focused (1000×760)',
    action: 'Emulate forced-colors: active at 1000×760 with Start selected and keyboard-focused.',
    check: 'CanvasText borders, Highlight selection/focus outline, pills with 1px CanvasText border.',
  })

  // OP2-B visual review. Wait for the surface itself before allowing layout to settle.
  async function review(id, title, action, check, ready, reveal) {
    await until(ready, id)
    reveal?.().scrollIntoView({ block: 'nearest', inline: 'nearest' })
    await wait(300)
    await post('/capture', { id, title, action, check })
  }
  function press(doc, label) {
    clickBtn(doc, b => b.textContent.trim() === label || b.getAttribute('aria-label') === label, label)
  }
  async function sandbox() {
    await post('/emulate', { width: 1000, height: 760, colorScheme: 'light', forcedColors: 'none' })
    const frame = await openScene(
      '${STUDIO_PATH}home.html?mode=orchestrator&theme=light',
      d => d.body?.innerText.includes('ORCH_InventoryTransfer'),
      'Offline inventory transfer',
    )
    return frame.contentDocument
  }
  const contrast = (await openOrchMockSession(1000, 760, 'high-contrast')).contentDocument
  await review('op2b-01-high-contrast-orchestrator-1000', 'High contrast — Order fulfillment',
    'Open the high-contrast theme.', 'Check node outlines, text and badge contrast.',
    () => contrast.querySelector('[data-flow-node="step"]')?.textContent.includes('unmapped'))

  const live = (await openOrchMockSession(1000, 760, 'light')).contentDocument
  await selectOrchByName(live, 'ORCH_CheckAvailability')
  selectNode(live.querySelector('[data-flow-node="step"]'))
  await review('op2b-02-step-checking-failed-states-1000', 'Step input lookup failed',
    'Select Check availability with AIS returning HTTP 500.', 'Check saved inputs, warning and retry action.',
    () => live.body.innerText.includes("Couldn't load this step's inputs from JD Edwards"),
    () => Array.from(live.querySelectorAll('button')).find(b => b.textContent.trim() === 'Show error details'))

  const offline = await sandbox()
  selectNode(offline.querySelector('[data-flow-node="step"]'))
  await review('op2b-03-offline-sample-data-1000', 'Offline step mappings',
    'Select Check the lot in Sandbox.', 'Sample data identifies the offline inputs.',
    () => offline.querySelector('aside[aria-label="Step and Orchestration Inspector"]')?.innerText.includes('Sample data'),
    () => Array.from(offline.querySelectorAll('aside span')).find(el => el.textContent.trim() === 'Sample data'))

  const flow = (await openOrchMockSession(1000, 760, 'light')).contentDocument
  await selectOrchByName(flow, 'ORCH_Branched15')
  press(flow, 'Hide Inspector')
  await until(() => flow.querySelector('button[aria-label="Show Inspector"]'), 'Full-width graph')
  press(flow, '85%')
  setField(flow, 'input[aria-label="Find a step"]', 'Nested Lane Rule')
  await until(() => flow.querySelector('[data-step-search-count]')?.textContent === '0/1', 'One branch match')
  press(flow, 'Next match')
  await review('op2b-04-large-graph-search-unmapped-1000', 'Search a branched flow',
    'Find Nested Lane Rule in ORCH_Branched15.', 'Check search highlighting and unmapped badges.',
    () => flow.querySelector('[data-step-search-count]')?.textContent === '1/1' &&
      Array.from(flow.querySelectorAll('[data-flow-node="step"]')).some(el => el.textContent.includes('Nested Lane Rule') && el.textContent.includes('unmapped')))
  press(flow, 'Show Inspector')
  await selectOrchByName(flow, 'ORCH_OrderFulfillment')
  selectNode(flow.querySelector('[data-flow-node="step"]'))
  await until(() => flow.querySelector('#insp-step-name-step_check_lot'), 'Editable lot step')
  setField(flow, '#insp-step-name-step_check_lot', 'Verify the lot')
  await until(() => flow.body.innerText.includes('local change'), 'Local rename')
  press(flow, 'Review wire changes')
  await review('op2b-05-outgoing-wire-diff-drawer-1000', 'Outgoing wire changes',
    'Rename Check the lot and review wire changes.', 'Check the old and new values and drawer actions.',
    () => flow.querySelector('[role="dialog"]')?.innerText.includes('Verify the lot'))
  press(flow, 'Continue to lifecycle and save')
  const notes = () => Array.from(flow.querySelectorAll('dialog button[aria-expanded="false"]')).find(b => b.textContent.trim() === 'Notes')
  await review('op2b-06-lifecycle-collapsed-notes-1000', 'Lifecycle and publishing',
    'Continue from the wire review.', 'Check lifecycle actions and the collapsed Notes section.',
    notes, notes)

  const ops = await sandbox()
  press(ops, 'Ops')
  await review('op2b-07-ops-tab-p95-errors-1000', 'Operations — scheduler health',
    'Open Ops in Sandbox.', 'Check P95, SLA, disabled Pause and expandable error details.',
    () => Array.from(ops.querySelectorAll('tr')).some(row =>
      row.innerText.includes('P95') && row.innerText.includes('SLA exceeded') &&
      row.innerText.includes('Show raw error') && row.querySelector('button:disabled')?.textContent.trim() === 'Pause'))

  for (const [id, family, title] of [
    ['op2b-08-editor-form-request-1000', 'form_request', 'Form Request'],
    ['op2b-09-editor-logic-extension-1000', 'logic_extension', 'Logic Extension'],
    ['op2b-10-editor-workflow-1000', 'workflow', 'Workflow'],
    ['op2b-11-editor-connection-1000', 'connection', 'Connections Manager'],
  ]) {
    const editor = await sandbox()
    if (!editor.querySelector('#orch-component-type')) press(editor, 'Show Catalog')
    await until(() => editor.querySelector('#orch-component-type'), 'Catalog family')
    setField(editor, '#orch-component-type', family)
    await until(() => editor.querySelector('[data-component-editor-surface]'), title)
    if (editor.querySelector('#orch-component-type')) press(editor, 'Hide Catalog')
    await review(id, title, 'Open the first Sandbox component in ' + title + '.',
      family === 'connection' ? 'Check the masked password.' : 'Check editor fields, tabs and spacing.',
      () => family !== 'connection' || editor.querySelector('#cm-password')?.value === 'Hidden by the server',
      family === 'connection' ? () => editor.querySelector('#cm-password') : undefined)
  }

  const mobile = (await openOrchMockSession(640, 760, 'light')).contentDocument
  press(mobile, 'Show Catalog')
  await review('op2b-12-mobile-640-catalog-drawer', 'CaféOne — Catalog',
    'Show Catalog at 640px.', 'Check the scrim, drawer and catalog controls.',
    () => mobile.querySelector('[role="dialog"][aria-label="Catalog"] #orch-catalog-sidebar'))

  // ---------------------------------------------------------------------------
  // Wave F12 Orchestrator FlowCanvas Visual & Drag Hill-Climb Matrix
  // ---------------------------------------------------------------------------
  async function openSandboxFlow(width, height, theme) {
    await post('/emulate', { width, height, colorScheme: theme === 'dark' ? 'dark' : 'light', forcedColors: 'none' })
    const frame = await openScene(
      '${STUDIO_PATH}home.html?mode=orchestrator&theme=' + theme,
      (d) => {
        const card = d.querySelector('[data-flow-stage-world="true"] [data-step-id="step_p4113_transfer"]')
        return Boolean(card && card.getBoundingClientRect().height > 70)
      },
      'F12 FlowCanvas ' + width + ' ' + theme,
    )
    await wait(250)
    return frame
  }
  async function reserveSandboxOrch(doc) {
    const aside = doc.querySelector('aside[aria-label="Step and Orchestration Inspector"]')
    const reserveBtn = aside && Array.from(aside.querySelectorAll('button')).find((b) => b.textContent.trim() === 'Reserve')
    if (!reserveBtn) return
    reserveBtn.click()
    await until(() => Boolean(doc.querySelector('dialog[open]')), 'Reserve dialog')
    const dialog = doc.querySelector('dialog[open]')
    const confirmBtn = Array.from(dialog.querySelectorAll('button')).find((b) => b.textContent.trim() === 'Reserve')
    if (confirmBtn) confirmBtn.click()
    await until(() => {
      const a = doc.querySelector('aside[aria-label="Step and Orchestration Inspector"]')
      return !a || !Array.from(a.querySelectorAll('button')).some((b) => b.textContent.trim() === 'Reserve')
    }, 'Reserved orchestration')
    const closeBtn = doc.querySelector('dialog[open] button') && Array.from(doc.querySelectorAll('dialog[open] button')).find((b) => b.textContent.trim() === 'Close')
    if (closeBtn) closeBtn.click()
    await until(() => !doc.querySelector('dialog[open]'), 'Reserve dialog closed')
    await wait(200)
  }

  // F12 #1: 1440x900 Light — Branched FlowCanvas at rest
  const f12Light1440 = await openSandboxFlow(1440, 900, 'light')
  await post('/capture', {
    id: 'f12-01-flow-1440-light',
    title: 'F12 §1 — Orchestrator FlowCanvas 1440×900 Light (Rest)',
    action: 'Open branched ORCH_InventoryTransfer in Orchestrator Studio at 1440×900 Light.',
    check: 'Cards, True (1)/False (1) lane pills, + insert slots, and connectors align cleanly.',
  })

  // F12 #2: 1000x760 E1 Light — Branched FlowCanvas at rest
  await openSandboxFlow(1000, 760, 'light')
  await post('/capture', {
    id: 'f12-02-flow-1000-e1-light',
    title: 'F12 §2 — Orchestrator FlowCanvas 1000×760 E1 Light (Rest)',
    action: 'Open branched ORCH_InventoryTransfer at 1000×760 EnterpriseOne Classic Page width.',
    check: 'Branched lanes, cards, badges, and connectors fit cleanly with zero horizontal clipping.',
  })

  // F12 #3: 1440x900 Dark — Branched FlowCanvas at rest
  await openSandboxFlow(1440, 900, 'dark')
  await post('/capture', {
    id: 'f12-03-flow-1440-dark',
    title: 'F12 §3 — Orchestrator FlowCanvas 1440×900 Dark (Rest)',
    action: 'Open branched ORCH_InventoryTransfer in Dark theme at 1440×900.',
    check: 'Dark Redwood surfaces, connector stroke contrast, lane pills, and step cards remain legible.',
  })

  // F12 #4 & #5: 1440x900 Light — Mid-Drag Cross-Branch Preview & Post-Branch-Move Committed
  const f12DragFrame = await openSandboxFlow(1440, 900, 'light')
  const f12Doc = f12DragFrame.contentDocument
  const f12Win = f12DragFrame.contentWindow
  await reserveSandboxOrch(f12Doc)
  selectNode(f12Doc.querySelector('[data-flow-node="start"]'))
  await wait(150)
  const postCard = f12Doc.querySelector('[data-flow-stage-world="true"] [data-step-id="step_p4113_transfer"]')
  const alertCard = f12Doc.querySelector('[data-flow-stage-world="true"] [data-step-id="step_notify_hold"]')
  if (!postCard || !alertCard) throw new Error('Missing F12 drag cards')
  const postRect = postCard.getBoundingClientRect()
  const alertRect = alertCard.getBoundingClientRect()
  const startX = postRect.left + postRect.width / 2
  const startY = postRect.top + postRect.height / 2
  const targetX = alertRect.left + alertRect.width / 2
  const targetY = alertRect.top + alertRect.height / 2
  const mkPtr = (type, x, y) => new f12Win.PointerEvent(type, {
    clientX: x,
    clientY: y,
    button: 0,
    pointerId: 1,
    bubbles: true,
    cancelable: true,
  })
  postCard.dispatchEvent(mkPtr('pointerdown', startX, startY))
  postCard.focus()
  f12Win.dispatchEvent(mkPtr('pointermove', startX + 20, startY - 10))
  f12Win.dispatchEvent(mkPtr('pointermove', targetX - 30, targetY - 12))
  await until(() => {
    const floating = f12Doc.querySelector('[data-drag-floating="true"]')
    const trueText = f12Doc.querySelector('[data-lane-label="true"] [data-branch-pill]')?.textContent
    return Boolean(floating && floating.getBoundingClientRect().height > 70 && trueText === 'True (0)')
  }, 'F12 mid-drag reflow preview')
  await wait(280)
  await post('/capture', {
    id: 'f12-04-flow-1440-mid-drag',
    title: 'F12 §4 — Orchestrator FlowCanvas 1440×900 Light (Mid-Drag Preview)',
    action: 'Grab unfocused "Post the transfer" and drag into the False branch.',
    check: 'Full-height lifted floating card follows pointer, dimmed slot sits in False branch, True (0)/False (2) update live, + buttons hide.',
  })

  f12Win.dispatchEvent(mkPtr('pointerup', targetX - 30, targetY - 12))
  await until(() => {
    const floating = f12Doc.querySelector('[data-drag-floating="true"]')
    const trueText = f12Doc.querySelector('[data-lane-label="true"] [data-branch-pill]')?.textContent
    const falseText = f12Doc.querySelector('[data-lane-label="false"] [data-branch-pill]')?.textContent
    return !floating && trueText === 'True (0)' && falseText === 'False (2)'
  }, 'F12 post-branch-move commit')
  await wait(250)
  await post('/capture', {
    id: 'f12-05-flow-1440-post-branch-move',
    title: 'F12 §5 — Orchestrator FlowCanvas 1440×900 Light (Post-Branch-Move)',
    action: 'Drop "Post the transfer" into the False branch.',
    check: 'Empty True (0) branch has zero stray connectors, False (2) stacks cleanly, End merge bus and + slots align.',
  })

  await post('/done', {})
}

run().catch((err) => {
  void post('/done', { error: err && err.stack ? err.stack : String(err) })
})
</script>
</body>
</html>`

async function main(): Promise<void> {
  if (!existsSync(join(STUDIO_DIST, 'home.html'))) {
    throw new Error('Studio dist missing. Run `pnpm run stacks:build` first.')
  }
  if (!existsSync(join(PLAYER_DIST, 'home.html'))) {
    throw new Error('Player dist missing. Run `pnpm run player:build` first.')
  }
  rmSync(join(OUT_DIR, 'screenshots'), { recursive: true, force: true })
  mkdirSync(OUT_DIR, { recursive: true })
  const steps = await captureInHeadlessE1Shell({
    shellHtml: SHELL_HTML,
    distDir: STUDIO_DIST,
    pagePath: STUDIO_PATH,
    outDir: OUT_DIR,
    width: 1000,
    height: 760,
    deviceScaleFactor: 2,
    timeoutMs: 180_000,
    extraRoute: (path, req, res) => {
      if (handleMockAisStudioRoute(path, req, res)) {
        return true
      }
      if (path.startsWith(PLAYER_PATH)) {
        serveStaticDist(PLAYER_DIST, path.slice(PLAYER_PATH.length), res)
        return true
      }
      return false
    },
  })
  const html = renderReviewGallery({
    title: 'Rondo Page Builder — Visual & Usability Shots',
    description:
      'Reproducible headless Chrome CDP scene matrix across E1 1000px, CaféOne, Dark, Forced-Colors, Failure, and Player states',
    viewport: 'Multi-viewport (390×844, 640×760, 1000×760 & 1440×900)',
    capturedOn: new Date().toISOString().slice(0, 10),
    steps,
  })
  writeFileSync(join(OUT_DIR, 'index.html'), html, 'utf8')
  process.stdout.write(`Captured ${steps.length} scenes → ${join(OUT_DIR, 'index.html')}\n`)
}

void main()
