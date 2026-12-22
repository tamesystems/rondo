import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

import { runInHeadlessE1Shell } from '../packages/rondo-packager/src/testing.ts'
import { QUALIFICATION_READ_ALLOWLIST } from './browser-qualify-client.ts'
import { injectPageInstrumentation } from './browser-page-instrumentation.ts'
import type { BrowserCliOptions } from './browser-ltl.ts'
import { resolveBuildReceiptPath, verifyDistDigest } from './check-registry.ts'
import {
  always,
  alwaysImpliesEventually,
  alwaysNext,
  evaluateLtlProperties,
  type LtlProperty,
} from './ltl.ts'

// --- Seeded exploration diagnostic (`--explore`, never part of release qualification) ---

const DIST = resolve('apps', 'studio', 'dist')
const PAGE_PATH = '/jde/e1pages/stacks/'
const RUN_TIMEOUT_MS = 45_000

export interface BrowserTraceState {
  readonly step: number
  readonly action: string
  readonly mode: 'run' | 'design' | 'orchestrator' | 'json' | 'create'
  readonly mutationCalls: number
  readonly prevMutationCalls: number
  readonly consoleErrorCount: number
  readonly pageErrorCount: number
  readonly scrollWidth: number
  readonly clientWidth: number
  readonly modalOpen: boolean
  readonly preflightHasErrors: boolean
  readonly exportButtonDisabled: boolean
  readonly callingBannerVisible: boolean
}

export const EXPLORATION_PROPERTIES: readonly LtlProperty<BrowserTraceState>[] = [
  always(
    'always_no_page_or_console_errors',
    (s) => s.pageErrorCount === 0 && s.consoleErrorCount === 0,
    (s) =>
      `Browser reported ${s.pageErrorCount} page errors and ${s.consoleErrorCount} console errors after "${s.action}".`,
  ),
  always(
    'always_within_1000px_classic_page_budget',
    (s) => s.scrollWidth <= s.clientWidth + 2,
    (s) =>
      `Horizontal overflow (${s.scrollWidth}px > ${s.clientWidth}px) in ${s.mode} mode after "${s.action}".`,
  ),
  always(
    'always_design_mode_write_firewall',
    (s) => !(s.mode === 'design' && s.mutationCalls > s.prevMutationCalls),
    (s) => `Design mode fired a JDE write orchestration after "${s.action}"!`,
    { trigger: (s) => s.mode === 'design' },
  ),
  always(
    'always_preflight_blocks_export_on_errors',
    (s) => !(s.preflightHasErrors && !s.exportButtonDisabled),
    (s) =>
      `Export Classic Page (.zip) remained enabled despite preflight errors after "${s.action}".`,
  ),
  alwaysNext(
    'always_cancel_or_escape_closes_modal',
    (s) => s.modalOpen,
    (next) =>
      !(
        next.action.includes('Cancel') ||
        next.action.includes('Close') ||
        next.action === 'key:Escape'
      ) || !next.modalOpen,
    (_s, next) => `Modal remained open after "${next.action}".`,
  ),
  alwaysImpliesEventually(
    'eventually_calling_banner_settles',
    (s) => s.callingBannerVisible,
    (s) => !s.callingBannerVisible,
    (s) => `Calling EnterpriseOne banner never settled after step ${s.step} ("${s.action}").`,
  ),
]

const EXPLORATION_SHELL_TEMPLATE = String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>E1 Stacks LTL Diagnostic Explorer</title>
<style>
  html, body { margin: 0; padding: 0; width: 1000px; height: 800px; overflow: hidden; }
  iframe { display: block; width: 1000px; height: 800px; border: 0; }
</style>
</head>
<body>
<script>
const SEED = __SEED__
const STEPS = __STEPS__
const START_MODE = __START_MODE__
const READ_ALLOWLIST = __READ_ALLOWLIST__
const browse = (form, rowset) => ({ ServiceRequest1: { [form]: { data: { gridData: { rowset } } } } })
const orders = [
  { F4201_DOCO: '240118', F4201_DCTO: 'SO', F4201_AN8: '424200', F4201_MCU: '30', F4201_HOLD: 'C1', F4201_OTOT: 14850 },
  { F4201_DOCO: '240145', F4201_DCTO: 'SO', F4201_AN8: '518000', F4201_MCU: '40', F4201_HOLD: 'M1', F4201_OTOT: 8420.5 },
]

let rngState = SEED >>> 0
function nextRand() {
  rngState = (rngState + 0x6d2b79f5) >>> 0
  let t = Math.imul(rngState ^ (rngState >>> 15), 1 | rngState)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
function pick(list) {
  return list[Math.floor(nextRand() * list.length)]
}

window.mutationCalls = 0
window.getUserId = () => 'FUZZUSER'
window.getEnvironment = () => 'JDV920'
window.AISProxy = {
  callOrchestration(name, _input, reply) {
    if (!READ_ALLOWLIST.includes(name)) {
      window.mutationCalls += 1
    }
    if (name === 'DEMO_ORCH_HELD_ORDERS_GET') {
      return setTimeout(() => reply(JSON.stringify(browse('fs_DATABROWSE_F4201', orders))), 160)
    }
    return setTimeout(() => reply(JSON.stringify({ jde__status: 'SUCCESS' })), 10)
  },
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(check, label) {
  for (let i = 0; i < 120; i += 1) {
    const val = check()
    if (val) return val
    await wait(50)
  }
  throw new Error('Timed out waiting for ' + label)
}

function isVisible(el, win) {
  if (!el || el.disabled) return false
  const rect = el.getBoundingClientRect()
  if (rect.width === 0 || rect.height === 0) return false
  const style = win.getComputedStyle(el)
  return style.visibility !== 'hidden' && style.display !== 'none'
}

function detectMode(doc) {
  if (doc.body.innerText.includes('Create a new Stack')) return 'create'
  const orchestrator = doc.querySelector('section[aria-label="JDE Orchestrator Studio"]')
  if (orchestrator && orchestrator.getBoundingClientRect().height > 0) return 'orchestrator'
  const activeTab = [...doc.querySelectorAll('[role="tablist"][aria-label="Active Stack view"] [role="tab"][aria-selected="true"]')][0]
  const text = activeTab?.textContent?.trim().toLowerCase() ?? 'run'
  if (text.includes('orchestration')) return 'orchestrator'
  if (text.includes('design')) return 'design'
  if (text.includes('json')) return 'json'
  return 'run'
}

function snapshot(step, action, prevMutationCalls, doc, win) {
  const exportBtn = [...doc.querySelectorAll('button')].find((b) =>
    b.textContent.trim() === 'Export / Deploy',
  )
  const preflightBtn = doc.querySelector('[aria-label^="Safety preflight"]')
  const preflightLabel = preflightBtn?.getAttribute('aria-label') ?? ''
  const errors = win.__RONDO_QUALIFY_ERRORS__ || { consoleErrors: 0, pageErrors: 0 }
  return {
    step,
    action,
    mode: detectMode(doc),
    mutationCalls: window.mutationCalls,
    prevMutationCalls,
    consoleErrorCount: errors.consoleErrors,
    pageErrorCount: errors.pageErrors,
    scrollWidth: doc.documentElement.scrollWidth,
    clientWidth: win.innerWidth,
    modalOpen: doc.querySelector('dialog[open], [role="dialog"][aria-modal="true"]') !== null,
    preflightHasErrors: preflightLabel.includes('error'),
    exportButtonDisabled: Boolean(exportBtn?.disabled),
    callingBannerVisible: doc.body.innerText.includes('Calling EnterpriseOne'),
  }
}

const SKIP_LABELS = [
  'Export Classic Page',
  'Download .stack.json',
  'Export CSV',
  'Copy AI catalog prompt',
  'Reset built-in samples',
  'Export Git review bundle',
  'Download Promotion Manifest',
  'Download .zip',
  'Download Golden',
  'Open in E1',
]

function performRandomAction(doc, win) {
  const modal = doc.querySelector('dialog[open], [role="dialog"][aria-modal="true"]')
  if (modal) {
    if (nextRand() < 0.5) {
      const cancel = [...modal.querySelectorAll('button')].find((b) => {
        const label = (b.textContent || b.getAttribute('aria-label') || '').trim()
        return label.includes('Cancel') || label === 'Close'
      })
      if (cancel) {
        const label = (cancel.textContent || cancel.getAttribute('aria-label') || '').trim()
        cancel.click()
        return 'click:' + label
      }
    }
    modal.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    modal.dispatchEvent(new win.Event('cancel', { cancelable: true }))
    return 'key:Escape'
  }

  const buttons = [...doc.querySelectorAll('button, [role="button"]')].filter((el) => {
    if (!isVisible(el, win)) return false
    const txt = (el.textContent || el.getAttribute('aria-label') || '').trim()
    if (txt === '' || SKIP_LABELS.some((skip) => txt.includes(skip))) return false
    if (START_MODE === 'orchestrator') {
      if (el.getAttribute('role') === 'tab' && /^(Run|Design|JSON)$/i.test(txt)) return false
      if (txt.includes('Create Stack App') || txt.includes('Connect AIS')) return false
    }
    return true
  })
  const selects = [...doc.querySelectorAll('select')].filter((el) => isVisible(el, win))
  const inputs = [...doc.querySelectorAll('input[type="text"], input[type="search"], textarea')].filter((el) =>
    isVisible(el, win),
  )

  if (selects.length > 0 && nextRand() < 0.14) {
    const sel = pick(selects)
    const opts = [...sel.options].filter((o) => !o.disabled)
    if (opts.length > 0) {
      const chosen = pick(opts)
      sel.value = chosen.value
      sel.dispatchEvent(new win.Event('change', { bubbles: true }))
      return 'select:' + (sel.id || sel.getAttribute('aria-label') || 'select') + '=' + chosen.value
    }
  }

  if (inputs.length > 0 && nextRand() < 0.22) {
    const field = pick(inputs)
    const sample = pick(['30', 'C1', '240118', '', 'Test note'])
    field.value = sample
    field.dispatchEvent(new win.Event('input', { bubbles: true }))
    return 'type:' + (field.id || field.getAttribute('aria-label') || 'input')
  }
  if (buttons.length > 0) {
    const btn = pick(buttons)
    const label = (btn.getAttribute('aria-label') || btn.textContent || 'button').trim().slice(0, 40)
    btn.click()
    return 'click:' + label
  }
  return 'noop'
}

async function run() {
  const frame = document.createElement('iframe')
  frame.src = START_MODE === 'orchestrator'
    ? '${PAGE_PATH}home.html?mode=orchestrator'
    : '${PAGE_PATH}home.html?stack=held-orders-workbench'
  document.body.appendChild(frame)
  await until(
    () =>
      START_MODE === 'orchestrator'
        ? frame.contentDocument?.body?.innerText?.includes('JDE Orchestrator Studio')
        : frame.contentDocument?.querySelector('#stack-picker'),
    'workbench mount',
  )
  if (START_MODE === 'orchestrator') {
    const sandboxBtn = [...frame.contentDocument.querySelectorAll('button')].find((b) =>
      b.textContent.includes('Open Offline Sandbox'),
    )
    if (sandboxBtn) {
      sandboxBtn.click()
      await until(
        () => frame.contentDocument?.body?.innerText?.includes('Export Git review bundle'),
        'orchestrator sandbox mount',
      )
    }
  }

  const doc = frame.contentDocument
  const win = frame.contentWindow

  const trace = [snapshot(0, 'init', 0, doc, win)]
  let visitedDesign = false
  for (let step = 1; step <= STEPS; step += 1) {
    const prevMut = window.mutationCalls
    let action = ''
    if (START_MODE === 'default' && !visitedDesign && step === Math.max(1, Math.floor(STEPS / 3))) {
      const designTab = [...doc.querySelectorAll('[role="tablist"][aria-label="Active Stack view"] [role="tab"]')].find((el) =>
        (el.textContent || '').trim().toLowerCase().includes('design'),
      )
      if (designTab && isVisible(designTab, win)) {
        designTab.click()
        action = 'click:Design (coverage-guided)'
      }
    }
    if (action === '') {
      action = performRandomAction(doc, win)
    }
    await wait(60)
    const snap = snapshot(step, action, prevMut, doc, win)
    if (snap.mode === 'design') visitedDesign = true
    trace.push(snap)
  }
  await until(() => !doc.body.innerText.includes('Calling EnterpriseOne'), 'calling banner settle')
  trace.push(snapshot(STEPS + 1, 'settle', window.mutationCalls, doc, win))
  return { seed: SEED, steps: STEPS, trace }
}

run().then(
  (report) => fetch('/report', { method: 'POST', body: JSON.stringify(report) }),
  (error) => fetch('/report', { method: 'POST', body: JSON.stringify({ error: String(error?.stack ?? error) }) }),
)
</script>
</body>
</html>`

function buildExplorationShellHtml(seed: number, steps: number, startMode: string): string {
  return EXPLORATION_SHELL_TEMPLATE.replaceAll('__SEED__', String(seed))
    .replaceAll('__STEPS__', String(steps))
    .replaceAll('__START_MODE__', JSON.stringify(startMode))
    .replaceAll(
      '__READ_ALLOWLIST__',
      JSON.stringify(QUALIFICATION_READ_ALLOWLIST.orchestrationNames),
    )
    .replaceAll('${PAGE_PATH}', PAGE_PATH)
}

function makeExplorationRoute(): (
  path: string,
  request: { readonly method: string; readonly url: string },
  response: {
    writeHead(statusCode: number, headers?: Readonly<Record<string, string>>): unknown
    end(body?: string | Uint8Array): void
  },
) => boolean {
  return (path, _request, response) => {
    if (path !== `${PAGE_PATH}home.html`) {
      return false
    }
    const html = readFileSync(resolve(DIST, 'home.html'), 'utf8')
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    response.end(injectPageInstrumentation(html))
    return true
  }
}

function writeExplorationTrace(
  tracePath: string | undefined,
  payload: Readonly<Record<string, unknown>>,
): void {
  if (tracePath === undefined) {
    return
  }
  const absolute = resolve(tracePath)
  mkdirSync(dirname(absolute), { recursive: true })
  writeFileSync(absolute, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
}

export function explorationReproduceCommand(
  seed: number,
  steps: number,
  startMode: string,
): string {
  const script = startMode === 'orchestrator' ? 'fuzz:orchestrator' : 'fuzz:browser'
  return `SEED=${seed} STEPS=${steps} pnpm run ${script}`
}

export async function runSeededExploration(options: BrowserCliOptions): Promise<boolean> {
  const seed = options.seed ?? 42
  const steps = options.steps ?? 60
  let failed = false
  process.stdout.write(
    `Seeded exploration seed=${seed} steps=${steps} mode=${options.startMode} (reproduce: ${explorationReproduceCommand(seed, steps, options.startMode)})\n`,
  )
  try {
    const receipt = verifyDistDigest({
      rootDir: resolve('.'),
      distDir: DIST,
      page: 'studio',
      receiptPath: resolveBuildReceiptPath(resolve('.'), 'studio'),
    })
    process.stdout.write(
      `ok  verified immutable dist/ digest for studio (sha256:${receipt.digest.slice(0, 12)}, src:${receipt.sourceFingerprint.slice(0, 12)})\n`,
    )
    await runInHeadlessE1Shell({
      shellHtml: buildExplorationShellHtml(seed, steps, options.startMode),
      distDir: DIST,
      pagePath: PAGE_PATH,
      timeoutMs: RUN_TIMEOUT_MS,
      extraRoute: makeExplorationRoute(),
      onReport: async (report) => {
        if (typeof report['error'] === 'string') {
          failed = true
          process.stderr.write(`${report['error']}\n`)
          writeExplorationTrace(options.tracePath, {
            mode: 'explore',
            startMode: options.startMode,
            seed,
            steps,
            error: report['error'],
          })
          return
        }
        const trace = (report['trace'] as BrowserTraceState[]) ?? []
        const modesSeen = [...new Set(trace.map((s) => s.mode))].sort()
        const verdicts = evaluateLtlProperties(trace, EXPLORATION_PROPERTIES)
        process.stdout.write(
          `LTL diagnostic exploration: seed=${seed}, steps=${steps}, states=${trace.length}, modes=[${modesSeen.join(', ')}]\n`,
        )
        for (const verdict of verdicts) {
          process.stdout.write(
            `${verdict.ok ? 'ok  ' : 'FAIL'} ${verdict.name} (triggers:${verdict.triggers ?? 0})${verdict.ok ? '' : ` (step ${verdict.atStep}: ${verdict.reason})`}\n`,
          )
          if (!verdict.ok) {
            failed = true
          }
        }
        writeExplorationTrace(options.tracePath, {
          mode: 'explore',
          startMode: options.startMode,
          seed,
          steps,
          reproduce: explorationReproduceCommand(seed, steps, options.startMode),
          trace,
          verdicts,
          failed,
        })
      },
    })
  } catch (error: unknown) {
    failed = true
    const detail = error instanceof Error ? error.message : String(error)
    process.stderr.write(`${detail}\n`)
    writeExplorationTrace(options.tracePath, {
      mode: 'explore',
      startMode: options.startMode,
      seed,
      steps,
      error: detail,
    })
  }
  return !failed
}
