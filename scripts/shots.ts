import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import {
  captureInHeadlessE1Shell,
  renderReviewGallery,
  serveStaticDist,
} from '../packages/rondo-packager/src/index.ts'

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
          F55STACKS_DESC: 'Monitor F4108 expiring lots and place quality holds.',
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
  const emptyBtn = Array.from(emptyFrame.contentDocument.querySelectorAll('button')).find((b) => (b.textContent || '').trim() === 'Empty')
  if (emptyBtn) {
    emptyBtn.click()
    await wait(350)
  }
  await post('/capture', {
    id: 'design-1440-empty-scenario',
    title: 'Design 1440×900 — Empty Data Scenario',
    action: 'Click Empty in the Canvas Data-Scenario bar.',
    check: 'Table renders true empty state without substituting fake preview rows.',
  })

  // 8d. 1440x900 Run Mode — Causal Debugger (Wave 1 Live state panel)
  const runFrame = await openScene('${STUDIO_PATH}home.html?mode=run&theme=light', (d) => Array.from(d.querySelectorAll('button')).some((b) => (b.textContent || '').includes('Dev tools')), 'Run Causal Debugger')
  const devToolsBtn = Array.from(runFrame.contentDocument.querySelectorAll('button')).find((b) => (b.textContent || '').includes('Dev tools'))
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

  // 8e. 1000x760 Add Data Source Modal — Form Service (Read & Create)
  await post('/emulate', { width: 1000, height: 760, colorScheme: 'light', forcedColors: 'none' })
  const fsFrame = await openScene('${STUDIO_PATH}home.html?mode=design&theme=light', (d) => Array.from(d.querySelectorAll('button')).some((b) => (b.textContent || '').includes('JDE data')), 'Add Data Source modal')
  const addDataBtn = Array.from(fsFrame.contentDocument.querySelectorAll('button')).find((b) => (b.textContent || '').includes('JDE data'))
  if (addDataBtn) {
    addDataBtn.click()
    await wait(250)
    const fsSourceSelect = fsFrame.contentDocument.querySelector('#add-orch-source-kind')
    if (fsSourceSelect) {
      fsSourceSelect.value = 'formService'
      fsSourceSelect.dispatchEvent(new Event('change', { bubbles: true }))
      await wait(250)
    }
    const fsActionSelect = fsFrame.contentDocument.querySelector('#add-fs-action')
    if (fsActionSelect) {
      fsActionSelect.value = 'C'
      fsActionSelect.dispatchEvent(new Event('change', { bubbles: true }))
      await wait(250)
      const submitCtrl = fsFrame.contentDocument.querySelector('#add-fs-submit-ctrl')
      if (submitCtrl) {
        submitCtrl.scrollIntoView({ block: 'center' })
        await wait(150)
      }
    }
  }
  await post('/capture', {
    id: 'e1-1000-form-service-modal',
    title: 'E1 1000×760 — Add Data Source (Form Service Create)',
    action: 'Open + JDE data modal, select Form Service, and switch action to Create.',
    check: 'OK button control ID appears only for mutations, with hints replacing placeholders.',
  })

  // 9. 1000x760 Mode A Player (Light & Dark)
  await post('/emulate', { width: 1000, height: 760, colorScheme: 'light', forcedColors: 'none' })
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
    timeoutMs: 90_000,
    extraRoute: (path, _req, res) => {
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
    viewport: 'Multi-viewport (1000×760 & 1440×900)',
    capturedOn: new Date().toISOString().slice(0, 10),
    steps,
  })
  writeFileSync(join(OUT_DIR, 'index.html'), html, 'utf8')
  process.stdout.write(`Captured ${steps.length} scenes → ${join(OUT_DIR, 'index.html')}\n`)
}

void main()
