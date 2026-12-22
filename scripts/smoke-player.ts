import { resolve } from 'node:path'

import { HELD_ORDERS_STACK } from '../packages/rondo-stacks/src/core.ts'
import { checkProductionConfig } from '../packages/rondo-packager/src/index.ts'
import { runInHeadlessE1Shell } from '../packages/rondo-packager/src/testing.ts'
import { assertDistFreeOfTestSentinels } from './check-registry.ts'

// Real headless Chrome smoke test for Mode A `apps/player` behind a stand-in EnterpriseOne shell.
// Verifies role-scoped JDE catalog loading, Media Object StackSpec fetch & live execution,
// `?stack=<id>` deep-linking, and hostless production safety. Run via `pnpm run smoke:player`.

const APP_DIR = resolve('apps', 'player')
const DIST = resolve(APP_DIR, 'dist')
const PAGE_PATH = '/jde/e1pages/player/'
const RUN_TIMEOUT_MS = 30_000

const PUBLISHED_SPEC_JSON = JSON.stringify(HELD_ORDERS_STACK)

const SHELL = String.raw`<!doctype html><title>player-smoke-shell</title><body><script>
const browse = (form, rowset) => ({ ServiceRequest1: { [form]: { data: { gridData: { rowset } } } } })
const SPEC_TEXT = ${JSON.stringify(PUBLISHED_SPEC_JSON)}
window.getUserId = () => 'PLAYER_SMOKE'
window.getEnvironment = () => 'JDV920'
window.AISProxy = {
  callOrchestration(name, _input, reply) {
    if (name === 'E1STACKS_ORCH_USERROLES') {
      return reply(JSON.stringify(browse('fs_DATABROWSE_V95921', [{ F95921_FRROLE: 'BUYER' }])))
    }
    if (name === 'E1STACKS_ORCH_STACKLIST') {
      return reply(JSON.stringify(browse('fs_DATABROWSE_F55STACKS', [{
        F55STACKS_KY: 'held-orders-workbench',
        F55STACKS_DL01: 'Sales Order Hold Release',
        F55STACKS_DESC: 'Filter and release held sales orders',
        F55STACKS_CAT: 'Order Management',
        F55STACKS_OBNM: 'STACK|HELD_ORDERS',
        F55STACKS_MODE: 'MUTATION',
      }])))
    }
    if (name === 'E1STACKS_ORCH_GETSPEC') {
      return reply(JSON.stringify({ text: SPEC_TEXT }))
    }
    if (name === 'DEMO_ORCH_HELD_ORDERS_GET') {
      return reply(JSON.stringify(browse('fs_DATABROWSE_F4201', [
        { F4201_DOCO: '240118', F4201_DCTO: 'SO', F4201_AN8: '424200', F4201_MCU: '30', F4201_HOLD: 'C1', F4201_OTOT: 14850 },
      ])))
    }
    return reply(JSON.stringify({ jde__status: 'SUCCESS' }))
  },
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(check, what) {
  for (let i = 0; i < 200; i += 1) {
    const val = check()
    if (val) return val
    await wait(50)
  }
  throw new Error('Timed out waiting for ' + what)
}
const textOf = (frame) => frame.contentDocument?.body?.innerText ?? ''
const buttonIn = (frame, label) =>
  [...frame.contentDocument.querySelectorAll('button')].find((b) =>
    b.textContent.trim().includes(label),
  )

async function scenario() {
  const report = {}

  // 1. Load catalog launcher and open published Stack
  const launcher = document.createElement('iframe')
  launcher.src = '${PAGE_PATH}home.html'
  document.body.append(launcher)
  await until(() => textOf(launcher).includes('Sales Order Hold Release'), 'catalog card')
  report.catalogLoaded = true
  buttonIn(launcher, 'Open').click()
  await until(() => buttonIn(launcher, 'Load held orders'), 'opened Stack')
  buttonIn(launcher, 'Load held orders').click()
  await until(() => textOf(launcher).includes('240118'), 'loaded JDE order row')
  report.stackExecuted = true

  // 2. Deep-link directly via ?stack=held-orders-workbench
  const deep = document.createElement('iframe')
  deep.src = '${PAGE_PATH}home.html?stack=held-orders-workbench'
  document.body.append(deep)
  await until(() => buttonIn(deep, 'Load held orders'), 'deep-linked Stack')
  report.deepLinkOpened = true

  // 3. No-host production firewall
  delete window.AISProxy
  const hostless = document.createElement('iframe')
  hostless.src = '${PAGE_PATH}home.html'
  document.body.append(hostless)
  await until(() => textOf(hostless).includes('Open Rondo Player from JD Edwards'), 'hostless notice')
  report.hostlessBlocked = !textOf(hostless).includes('Sales Order Hold Release')
  return report
}

scenario().then(
  (report) => fetch('/report', { method: 'POST', body: JSON.stringify(report) }),
  (error) => fetch('/report', { method: 'POST', body: JSON.stringify({ error: String(error?.stack ?? error) }) }),
)
</script>`.replaceAll('${PAGE_PATH}', PAGE_PATH)

function check(failures: string[], passed: boolean, claim: string): void {
  process.stdout.write(`${passed ? 'ok  ' : 'FAIL'} ${claim}\n`)
  if (!passed) {
    failures.push(claim)
  }
}

const sentinels = ['PLAYER_SENTINEL_USER_77b2', '/player-sentinel-proxy-77b2']
checkProductionConfig({
  appDir: APP_DIR,
  vpBin: resolve('node_modules/vite-plus/bin/vp'),
  sentinels,
  env: {
    VITE_DEV_USER_ID: sentinels[0],
    VITE_AIS_PROXY_PATH: sentinels[1],
    AIS_URL: 'https://player-sentinel.invalid',
  },
})
process.stdout.write('ok  development settings are absent from apps/player production assets\n')
assertDistFreeOfTestSentinels(DIST)
process.stdout.write(
  'ok  apps/player/dist is free of forbidden test, memory-factory, and qualification sentinels\n',
)

let failures = ['the player smoke run did not finish']

try {
  await runInHeadlessE1Shell({
    shellHtml: SHELL,
    distDir: DIST,
    pagePath: PAGE_PATH,
    timeoutMs: RUN_TIMEOUT_MS,
    onReport: async (report) => {
      if (typeof report.error === 'string') {
        failures = [report.error]
        process.stderr.write(`${report.error}\n`)
        return
      }
      failures = []
      check(
        failures,
        report.catalogLoaded === true,
        'role-scoped catalog loads from E1STACKS_ORCH_STACKLIST',
      )
      check(
        failures,
        report.stackExecuted === true,
        'published Stack loads from Media Object and runs live JDE lookup',
      )
      check(
        failures,
        report.deepLinkOpened === true,
        '?stack=held-orders-workbench deep-link opens Stack directly',
      )
      check(
        failures,
        report.hostlessBlocked === true,
        'production build without top.AISProxy refuses offline fallback',
      )
    },
  })
} catch (error: unknown) {
  failures = [String(error)]
  process.stderr.write(`${String(error)}\n`)
}

process.exit(failures.length === 0 ? 0 : 1)
