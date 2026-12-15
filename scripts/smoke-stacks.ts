import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

import * as XLSX from 'xlsx'

import {
  checkProductionConfig,
  findPackageProblems,
  runInHeadlessE1Shell,
} from '../packages/rondo-packager/src/index.ts'
import { computeDistDigest, resolveBuildReceiptPath, verifyDistDigest } from './check-registry.ts'

// Real headless Chrome smoke test for `apps/studio` behind a stand-in EnterpriseOne Classic Page
// shell. Verifies what happy-dom cannot: lazy SheetJS .xlsx loading, real cross-frame Web Locks,
// iframe-unmount ledger recovery, browser CompressionStream Classic Page .zip baking, and hostless
// production safety. Run via `pnpm run smoke:stacks`.

const APP_DIR = resolve('apps', 'studio')
const DIST = resolve(APP_DIR, 'dist')
const PAGE_PATH = '/jde/e1pages/stacks/'
const RUN_TIMEOUT_MS = 40_000
const DOWNLOAD_TIMEOUT_MS = 10_000

function deflatedWorkbook(): Buffer {
  const workbook = XLSX.utils.book_new()
  const rows = [
    ['Order', 'Type', 'Reason'],
    ['00240118', 'SO', 'CRED'],
    ['00240145', 'SO', 'MARG'],
  ]
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), 'Orders')
  return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx', compression: true }) as Buffer
}

/** Extracts filenames from a standard ZIP central directory to validate Oracle upload rules. */
function listZipEntries(bytes: Uint8Array): string[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let eocd = bytes.byteLength - 22
  while (eocd >= 0 && view.getUint32(eocd, true) !== 0x06054b50) {
    eocd -= 1
  }
  if (eocd < 0) {
    return []
  }
  const count = view.getUint16(eocd + 10, true)
  let offset = view.getUint32(eocd + 16, true)
  const decoder = new TextDecoder()
  const names: string[] = []
  for (let i = 0; i < count; i += 1) {
    if (view.getUint32(offset, true) !== 0x02014b50) {
      break
    }
    const nameLen = view.getUint16(offset + 28, true)
    const extraLen = view.getUint16(offset + 30, true)
    const commentLen = view.getUint16(offset + 32, true)
    names.push(decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLen)))
    offset += 46 + nameLen + extraLen + commentLen
  }
  return names
}

const SHELL = String.raw`<!doctype html><title>stacks-smoke-shell</title><script>
window.sent = 0
window.heldReplies = []
const releaseReply = () => window.heldReplies.shift()(JSON.stringify({ jde__status: 'SUCCESS' }))
window.getUserId = () => 'SMOKEUSER'
window.getEnvironment = () => 'JDV920'
window.AISProxy = {
  callOrchestration(name, _input, reply) {
    if (name === 'DEMO_ORCH_RELEASE_HOLD') {
      window.sent += 1
      window.heldReplies.push(reply)
      return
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
async function untilAsync(check, what) {
  for (let i = 0; i < 200; i += 1) {
    if (await check()) return
    await wait(50)
  }
  throw new Error('Timed out waiting for ' + what)
}
const buttonIn = (frame, label) =>
  [...frame.contentDocument.querySelectorAll('button')].find((b) =>
    b.textContent.trim().includes(label),
  )
const textOf = (frame) => frame.contentDocument?.body?.innerText ?? ''
const locks = async (frame) =>
  (await frame.contentWindow.navigator.locks.query()).held.map((l) => l.name)

async function openFrame() {
  const frame = document.createElement('iframe')
  frame.src = '${PAGE_PATH}home.html'
  document.body.append(frame)
  await until(() => frame.contentDocument?.querySelector('#stack-picker'), 'workbench toolbar')
  return frame
}

async function uploadWorkbookAndSelectRows(frame, bytes) {
  const win = frame.contentWindow
  const doc = frame.contentDocument
  const input = await until(() => doc.querySelector('input[type="file"][accept*=".csv"]'), 'upload input')
  const dt = new win.DataTransfer()
  dt.items.add(new win.File([bytes], 'rows.xlsx'))
  input.files = dt.files
  input.dispatchEvent(new win.Event('change', { bubbles: true }))
  await until(() => textOf(frame).includes('Loaded 2 rows from rows.xlsx'), 'loaded badge')
  doc.querySelector('[aria-label="Select row 1"]').click()
  await wait(80)
  doc.querySelector('[aria-label="Select row 2"]').click()
  await until(() => buttonIn(frame, 'Submit selected (2)'), 'Submit selected (2)')
}

async function startBulkAndConfirm(frame) {
  buttonIn(frame, 'Submit selected (2)').click()
  await until(() => buttonIn(frame, 'Submit rows'), 'confirm button')
  buttonIn(frame, 'Submit rows').click()
}

async function scenario() {
  const report = {}
  const bytes = await (await fetch('/sample.xlsx')).arrayBuffer()

  // 1. Open Frame 1, create Spreadsheet Upload Stack, upload real compressed .xlsx workbook
  const first = await openFrame()
  report.secure = first.contentWindow.isSecureContext
  buttonIn(first, '+ New').click()
  await until(() => buttonIn(first, 'Spreadsheet Upload'), 'Spreadsheet Upload template')
  buttonIn(first, 'Spreadsheet Upload').click()
  await uploadWorkbookAndSelectRows(first, bytes)
  report.leadingZeroPreserved = textOf(first).includes('00240118')

  // 2. Open Frame 2 on the same draft Stack (shared localStorage), test real cross-frame Web Lock
  const second = await openFrame()
  await uploadWorkbookAndSelectRows(second, bytes)

  await startBulkAndConfirm(first)
  await until(() => window.sent === 1, 'first bulk request')
  report.lockedDuringRun = await locks(first)

  await startBulkAndConfirm(second)
  await until(() => textOf(second).includes('is already running'), 'second frame busy notice')
  report.sentWhileBlocked = window.sent

  // Finish Frame 1's 2-row batch
  releaseReply()
  await until(() => window.sent === 2, 'second bulk request')
  releaseReply()
  await until(() => textOf(first).includes('All 2 selected rows succeeded'), 'bulk completion')
  report.lockedAfterRun = await locks(first)

  // 3. Export Classic Page (.zip) using browser CompressionStream
  buttonIn(first, 'Export / Deploy').click()
  await until(() => textOf(first).includes('Download Classic Page'), 'export modal opens')
  buttonIn(first, 'Download Classic Page').click()
  await until(() => textOf(first).includes('Exported '), 'zip export notice')

  // 4. Remove Frame 3 mid-batch -> verify real lock auto-release & Frame 4 recovery ledger
  second.remove()
  const third = await openFrame()
  await uploadWorkbookAndSelectRows(third, bytes)
  await startBulkAndConfirm(third)
  await until(() => window.sent === 3, 'third frame request')
  third.remove()
  await untilAsync(async () => (await locks(first)).length === 0, 'lock released after unmount')
  const fourth = await openFrame()
  await until(() => textOf(fourth).includes('was interrupted'), 'recovered notice in Frame 4')
  report.lockedAfterFrameRemoved = await locks(fourth)
  report.recoveredText = textOf(fourth)

  // Late reply to removed Frame 3 must not send a 4th request or touch the durable ledger
  const readBulkLedgerSnapshot = async () => {
    const fromIdb = await new Promise((resolve) => {
      try {
        const req = indexedDB.open('rondo-stacks-durable-journal')
        req.onerror = () => resolve(null)
        req.onsuccess = () => {
          const db = req.result
          if (!db.objectStoreNames.contains('journal_records')) {
            db.close()
            resolve(null)
            return
          }
          const tx = db.transaction('journal_records', 'readonly')
          const getAll = tx.objectStore('journal_records').getAll()
          getAll.onerror = () => {
            db.close()
            resolve(null)
          }
          getAll.onsuccess = () => {
            const rows = Array.isArray(getAll.result) ? getAll.result : []
            const bulkRow = rows.find((r) => {
              const raw = typeof r === 'string' ? r : JSON.stringify(r)
              return (
                typeof raw === 'string' &&
                (raw.includes('"v2|bulk-ledger|') || raw.includes('"e1-stacks.bulk-ledger.'))
              )
            })
            db.close()
            resolve(
              bulkRow === undefined
                ? null
                : typeof bulkRow === 'string'
                  ? bulkRow
                  : JSON.stringify(bulkRow),
            )
          }
        }
      } catch {
        resolve(null)
      }
    })
    if (fromIdb !== null) {
      return fromIdb
    }
    const ledgerKey = Object.keys(sessionStorage).find(
      (k) => k.startsWith('v2|bulk-ledger|') || k.startsWith('e1-stacks.bulk-ledger.'),
    )
    return ledgerKey ? sessionStorage.getItem(ledgerKey) : null
  }
  const ledgerBefore = await readBulkLedgerSnapshot()
  try {
    releaseReply()
  } catch {
    // Removed frame callback may be gone.
  }
  await wait(300)
  const ledgerAfter = await readBulkLedgerSnapshot()
  report.sentAfterLateReply = window.sent
  report.ledgerUntouched = ledgerBefore !== null && ledgerAfter === ledgerBefore

  // 5. No-host production firewall: built app must never fall back to offline mock
  delete window.AISProxy
  const hostless = document.createElement('iframe')
  hostless.src = '${PAGE_PATH}home.html'
  document.body.append(hostless)
  await until(() => textOf(hostless).includes('Open Rondo Studio from JD Edwards'), 'hostless notice')
  report.hostlessHasToolbar = hostless.contentDocument.querySelector('#stack-picker') !== null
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

async function waitForZipEntries(downloads: string): Promise<string[]> {
  const deadline = Date.now() + DOWNLOAD_TIMEOUT_MS
  while (Date.now() < deadline) {
    try {
      const name = existsSync(downloads)
        ? readdirSync(downloads).find((file) => file.endsWith('.zip'))
        : undefined
      if (name !== undefined) {
        return listZipEntries(readFileSync(join(downloads, name)))
      }
    } catch {
      // Wait until Chrome finishes renaming .crdownload -> .zip.
    }
    await delay(100)
  }
  return []
}

function verify(report: Record<string, unknown>, zipEntries: readonly string[]): string[] {
  const failures: string[] = []
  const heldDuring = Array.isArray(report.lockedDuringRun)
    ? (report.lockedDuringRun as string[]).some((name) => name.startsWith('e1-stacks.bulk.'))
    : false
  const zipProblems = zipEntries.length > 0 ? findPackageProblems(zipEntries) : ['no zip saved']

  check(
    failures,
    report.secure === true,
    'stacks runs in a secure context (real Web Locks & CompressionStream)',
  )
  check(
    failures,
    report.leadingZeroPreserved === true,
    'lazy SheetJS .xlsx workbook loads and preserves leading zeros (00240118)',
  )
  check(failures, heldDuring, 'active bulk run holds real e1-stacks.bulk.* Web Lock')
  check(
    failures,
    report.sentWhileBlocked === 1,
    'second frame is blocked and sends zero duplicate requests',
  )
  check(
    failures,
    JSON.stringify(report.lockedAfterRun) === '[]',
    'Web Lock releases when batch completes',
  )
  check(
    failures,
    JSON.stringify(report.lockedAfterFrameRemoved) === '[]',
    'Web Lock auto-releases when an EnterpriseOne iframe is removed mid-batch',
  )
  check(
    failures,
    String(report.recoveredText).includes('was interrupted'),
    'new frame surfaces the interrupted batch recovery banner',
  )
  check(
    failures,
    report.sentAfterLateReply === 3,
    'late reply to removed frame sends no follow-up request',
  )
  check(
    failures,
    report.ledgerUntouched === true,
    'late reply leaves durable IndexedDB recovery ledger untouched',
  )
  check(
    failures,
    zipProblems.length === 0,
    `browser-baked Classic Page .zip passes Oracle upload rules (${zipEntries.length} files)`,
  )
  check(
    failures,
    report.hostlessHasToolbar === false,
    'production build without top.AISProxy offers no offline mock',
  )
  return failures
}

const verifyDigestFlag = process.argv.includes('--verify-digest')
const receiptPath = resolveBuildReceiptPath(resolve('.'), 'studio')
const beforeDigest = verifyDigestFlag
  ? verifyDistDigest({ rootDir: resolve('.'), distDir: DIST, page: 'studio', receiptPath }).digest
  : computeDistDigest(DIST, 'studio', resolve('.')).digest

const sentinels = ['STACKS_SENTINEL_USER_91a4', '/stacks-sentinel-proxy-91a4']
checkProductionConfig({
  appDir: APP_DIR,
  vpBin: resolve('node_modules/vite-plus/bin/vp'),
  sentinels,
  env: {
    VITE_DEV_USER_ID: sentinels[0],
    VITE_AIS_PROXY_PATH: sentinels[1],
    AIS_URL: 'https://stacks-sentinel.invalid',
  },
})
verifyDistDigest({
  rootDir: resolve('.'),
  distDir: DIST,
  page: 'studio',
  receiptPath,
  expectedDigest: beforeDigest,
})
process.stdout.write(
  `ok  development settings are absent from apps/studio production assets (dist sha256:${beforeDigest.slice(0, 12)} unchanged)\n`,
)

const workbook = deflatedWorkbook()
let failures = ['the smoke run did not finish']

try {
  await runInHeadlessE1Shell({
    shellHtml: SHELL,
    distDir: DIST,
    pagePath: PAGE_PATH,
    timeoutMs: RUN_TIMEOUT_MS,
    extraRoute: (path, _request, response) => {
      if (path !== '/sample.xlsx') {
        return false
      }
      response.writeHead(200).end(workbook)
      return true
    },
    onReport: async (report, downloads) => {
      if (typeof report.error === 'string') {
        failures = [report.error]
        process.stderr.write(`${report.error}\n`)
        return
      }
      const zipEntries = await waitForZipEntries(downloads)
      failures = verify(report, zipEntries)
    },
  })
} catch (error: unknown) {
  failures = [String(error)]
  process.stderr.write(`${String(error)}\n`)
}

process.exit(failures.length === 0 ? 0 : 1)
