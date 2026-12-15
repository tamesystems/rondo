import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { cpus, platform, arch } from 'node:os'
import { join, resolve } from 'node:path'

import {
  chromium,
  type Browser,
  type BrowserContext,
  type CDPSession,
  type Frame,
  type Page,
} from '@playwright/test'

import { CANVAS_BENCH_INSTRUMENTATION } from './canvas-bench-instrumentation.ts'
import { CANVAS_FIXTURE_NAMES, type CanvasFixtureName } from './canvas-fixtures.ts'

// Off-CI canvas benchmark over the production Flow canvas inside a production 1000×760 iframe.
// Measures the real bundled Chromium at 600/360 px stages, 4× CPU throttle, 5 warmups + 30
// scripted traces per fixture and stage, plus edit-to-paint, DOM count and retained heap after
// 100 cancelled drags + forced GC. Results are written under .verifiability-cache/bench/.

const ROOT = resolve(import.meta.dirname, '..')
const HARNESS_DIST = resolve(ROOT, '.verifiability-cache', 'bench', 'harness-dist')
const HARNESS_CONFIG = resolve(ROOT, 'scripts', 'canvas-bench', 'vite.config.ts')
const VP_BIN = resolve(ROOT, 'node_modules', 'vite-plus', 'bin', 'vp')
const STAGE_WIDTHS = [600, 360] as const
const FIXTURE_SEED = 20261215

interface BenchOptions {
  readonly only: ReadonlySet<string> | undefined
  readonly warmups: number
  readonly traces: number
  readonly cancelled: number
  readonly includeUnthrottled: boolean
}

interface FixtureInfo {
  readonly name: CanvasFixtureName
  readonly steps: number
  readonly dragStepId: string
}

interface ProbeAction {
  readonly name: string
  readonly start: number
  readonly end: number
  readonly js: number
}

interface ProbeRaf {
  readonly ts: number
  readonly start: number
  readonly end: number
  readonly js: number
}

interface ProbeData {
  readonly actions: readonly ProbeAction[]
  readonly raf: readonly ProbeRaf[]
}

interface CardPoint {
  readonly id: string
  readonly x: number
  readonly y: number
}

interface TraceSample {
  readonly dragStartJs: number
  readonly reflowFrames: readonly { readonly js: number; readonly total: number }[]
  readonly editToPaint: number
}

interface TimingStats {
  readonly p50: number
  readonly p95: number
  readonly samples: readonly number[]
}

interface PageHarness {
  readonly page: Page
  readonly context: BrowserContext
  readonly cdp: CDPSession
  readonly frame: Frame
  readonly offsetX: number
  readonly offsetY: number
}

function parseOptions(args: readonly string[]): BenchOptions {
  let only: Set<string> | undefined
  let warmups = 5
  let traces = 30
  let cancelled = 100
  let includeUnthrottled = true
  for (const arg of args) {
    if (arg.startsWith('--only=')) {
      only = new Set(
        arg
          .slice('--only='.length)
          .split(',')
          .filter((entry) => entry !== ''),
      )
    } else if (arg.startsWith('--warmups=')) {
      warmups = Number(arg.slice('--warmups='.length))
    } else if (arg.startsWith('--traces=')) {
      traces = Number(arg.slice('--traces='.length))
    } else if (arg.startsWith('--cancelled=')) {
      cancelled = Number(arg.slice('--cancelled='.length))
    } else if (arg === '--no-unthrottled') {
      includeUnthrottled = false
    }
  }
  return { only, warmups, traces, cancelled, includeUnthrottled }
}

function findChrome(): string {
  const candidates = [
    process.env['CHROME_PATH'],
    '/home/exedev/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome',
    '/usr/bin/chromium',
    '/usr/bin/google-chrome',
    chromium.executablePath(),
  ].filter((path): path is string => typeof path === 'string' && path !== '')
  const found = candidates.find((path) => existsSync(path))
  if (found === undefined) {
    throw new Error('No Chromium binary found; set CHROME_PATH.')
  }
  return found
}

function buildHarness(): void {
  const result = spawnSync(process.execPath, [VP_BIN, 'build', '--config', HARNESS_CONFIG], {
    cwd: ROOT,
    stdio: 'inherit',
  })
  if (result.status !== 0) {
    throw new Error(`Canvas harness build failed with status ${String(result.status)}`)
  }
}

function contentType(path: string): string {
  if (path.endsWith('.html')) {
    return 'text/html; charset=utf-8'
  }
  if (path.endsWith('.js')) {
    return 'text/javascript; charset=utf-8'
  }
  if (path.endsWith('.css')) {
    return 'text/css; charset=utf-8'
  }
  if (path.endsWith('.json')) {
    return 'application/json; charset=utf-8'
  }
  return 'application/octet-stream'
}

function shellHtml(fixture: string, stage: number): string {
  const src = `/index.html?fixture=${encodeURIComponent(fixture)}&stage=${String(stage)}`
  return `<!doctype html><html><head><meta charset="utf-8"><title>Canvas Bench Shell</title><style>html,body{margin:0;padding:0;background:#fff}iframe{display:block;width:1000px;height:760px;border:0;background:#fff}</style></head><body><iframe id="canvas-frame" width="1000" height="760" src="${src}"></iframe></body></html>`
}

function startServer(): Promise<{ readonly server: Server; readonly baseUrl: string }> {
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    if (url.pathname === '/shell') {
      const fixture = url.searchParams.get('fixture') ?? 'empty'
      const stage = Number(url.searchParams.get('stage') ?? '600') === 360 ? 360 : 600
      response
        .writeHead(200, { 'Content-Type': contentType('shell.html') })
        .end(shellHtml(fixture, stage))
      return
    }
    const fixturePrefix = '/fixtures/orchestrator/canvas/'
    if (url.pathname.startsWith(fixturePrefix)) {
      const name = url.pathname.slice(fixturePrefix.length)
      if (!CANVAS_FIXTURE_NAMES.includes(name.replace(/\.json$/, '') as CanvasFixtureName)) {
        response.writeHead(404).end()
        return
      }
      const file = resolve(ROOT, 'fixtures', 'orchestrator', 'canvas', name)
      if (!existsSync(file)) {
        response.writeHead(404).end()
        return
      }
      response.writeHead(200, { 'Content-Type': contentType(file) }).end(readFileSync(file))
      return
    }
    const relativePath = url.pathname === '/' ? '/index.html' : url.pathname
    const file = resolve(HARNESS_DIST, `.${relativePath}`)
    if (!file.startsWith(HARNESS_DIST) || !existsSync(file)) {
      response.writeHead(404).end()
      return
    }
    response.writeHead(200, { 'Content-Type': contentType(file) }).end(readFileSync(file))
  })
  return new Promise((resolveListen, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address !== null ? address.port : 0
      resolveListen({ server, baseUrl: `http://127.0.0.1:${String(port)}` })
    })
  })
}

function readFixtureInfo(name: CanvasFixtureName): FixtureInfo {
  const file = resolve(ROOT, 'fixtures', 'orchestrator', 'canvas', `${name}.json`)
  const raw = JSON.parse(readFileSync(file, 'utf8')) as {
    readonly dragStepId: string
    readonly counts: { readonly steps: number }
  }
  return { name, steps: raw.counts.steps, dragStepId: raw.dragStepId }
}

async function openHarness(
  browser: Browser,
  baseUrl: string,
  fixture: string,
  stage: number,
  cpuRate: number,
): Promise<PageHarness> {
  const context = await browser.newContext({
    viewport: { width: 1100, height: 860 },
    deviceScaleFactor: 1,
  })
  await context.addInitScript({ content: CANVAS_BENCH_INSTRUMENTATION })
  const page = await context.newPage()
  const cdp = await context.newCDPSession(page)
  await cdp.send('Runtime.enable')
  await cdp.send('HeapProfiler.enable')
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpuRate })
  await page.goto(`${baseUrl}/shell?fixture=${encodeURIComponent(fixture)}&stage=${String(stage)}`)
  const iframe = await page.waitForSelector('#canvas-frame')
  const frame = await iframe.contentFrame()
  if (frame === null) {
    throw new Error('Canvas iframe did not load')
  }
  await frame.waitForFunction(
    () => {
      const bench = (window as unknown as { __canvasBench?: { ready?: boolean; fixture?: string } })
        .__canvasBench
      return (
        (bench?.ready === true && bench.fixture !== '') ||
        document.querySelector('#bench-error') !== null
      )
    },
    undefined,
    { timeout: 120_000 },
  )
  const errorText = await frame.evaluate(
    () => document.querySelector('#bench-error')?.textContent ?? null,
  )
  if (errorText !== null) {
    throw new Error(`Canvas harness failed: ${errorText}`)
  }
  const box = await iframe.boundingBox()
  return {
    page,
    context,
    cdp,
    frame,
    offsetX: box?.x ?? 0,
    offsetY: box?.y ?? 0,
  }
}

async function resetProbe(frame: Frame): Promise<void> {
  await frame.evaluate(() => {
    const probe = (window as unknown as { __canvasBenchProbe?: { reset(): void } })
      .__canvasBenchProbe
    probe?.reset()
  })
}

async function readProbe(frame: Frame): Promise<ProbeData> {
  return frame.evaluate(() => {
    const probe = (
      window as unknown as {
        __canvasBenchProbe?: { actions: ProbeAction[]; raf: ProbeRaf[] }
      }
    ).__canvasBenchProbe
    return { actions: probe?.actions ?? [], raf: probe?.raf ?? [] }
  }) as Promise<ProbeData>
}

async function waitFrames(frame: Frame, count: number): Promise<void> {
  await frame.evaluate(
    (remaining: number) =>
      new Promise<void>((resolveFrames) => {
        let left = remaining
        const step = () => {
          left -= 1
          if (left <= 0) {
            resolveFrames()
          } else {
            requestAnimationFrame(step)
          }
        }
        requestAnimationFrame(step)
      }),
    count,
  )
}

async function visibleCards(frame: Frame): Promise<readonly CardPoint[]> {
  return frame.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>('[data-step-id]'))
      .map((element) => {
        const rect = element.getBoundingClientRect()
        return {
          id: element.getAttribute('data-step-id') ?? '',
          x: rect.left + rect.width / 2,
          y: rect.top + rect.height / 2,
          visible:
            rect.width > 0 &&
            rect.height > 0 &&
            rect.bottom > 0 &&
            rect.top < window.innerHeight &&
            rect.right > 0 &&
            rect.left < window.innerWidth,
        }
      })
      .filter((point) => point.visible)
      .map(({ id, x, y }) => ({ id, x, y })),
  )
}

function chooseTracePoints(
  points: readonly CardPoint[],
  dragStepId: string,
): {
  readonly source: CardPoint
  readonly targetA: CardPoint
  readonly targetB: CardPoint
} {
  const source = points.find((point) => point.id === dragStepId)
  if (source === undefined) {
    throw new Error(`Drag card ${dragStepId} is not visible`)
  }
  const others = points.filter((point) => point.id !== dragStepId)
  if (others.length < 2) {
    throw new Error('Not enough visible cards for scripted drag targets')
  }
  const targetA = others[Math.floor(others.length / 2)] ?? others[0]
  const targetB = others[others.length - 1] ?? others[1]
  if (targetA === undefined || targetB === undefined) {
    throw new Error('Missing scripted drag targets')
  }
  return { source, targetA, targetB }
}

interface ReflowMeasure {
  readonly js: number
  readonly total: number
}

function measureReflow(probe: ProbeData, startMark: number, endMark: number): ReflowMeasure {
  const actions = probe.actions.filter(
    (entry) => entry.name === 'pointermove' && entry.start >= startMark && entry.start < endMark,
  )
  const action = actions[0]
  if (action === undefined) {
    return { js: 0, total: 0 }
  }
  const actionJs = actions.reduce((sum, entry) => sum + entry.js, 0)
  const rafs = probe.raf.filter((frame) => frame.start >= action.start && frame.start < endMark)
  const rafJs = rafs.reduce((sum, frame) => sum + frame.js, 0)
  const lastActionEnd = actions.reduce((max, entry) => Math.max(max, entry.end), action.end)
  const lastEnd = rafs.reduce((max, frame) => Math.max(max, frame.end), lastActionEnd)
  const js = actionJs + rafJs
  return { js, total: Math.max(js, lastEnd - action.start) }
}

function measureDragStart(probe: ProbeData, startMark: number, endMark: number): number {
  const actions = probe.actions.filter(
    (entry) => entry.name === 'pointermove' && entry.start >= startMark && entry.start < endMark,
  )
  return actions.reduce((max, entry) => Math.max(max, entry.js), 0)
}

async function runTrace(
  harness: PageHarness,
  points: ReturnType<typeof chooseTracePoints>,
): Promise<TraceSample> {
  const { page, frame, offsetX, offsetY } = harness
  await resetProbe(frame)
  const sx = points.source.x + offsetX
  const sy = points.source.y + offsetY
  await page.mouse.move(sx, sy)
  await page.mouse.down()
  const startMark = await frame.evaluate(() => performance.now())
  await page.mouse.move(sx + 12, sy)
  await waitFrames(frame, 1)
  const dragEndMark = await frame.evaluate(() => performance.now())

  const reflowA = await timeReflowMove(harness, points.targetA)
  const reflowB = await timeReflowMove(harness, points.targetB)

  const commitBefore = await frame.evaluate(
    () =>
      (window as unknown as { __canvasBenchCommitCount?: number }).__canvasBenchCommitCount ?? 0,
  )
  const upMark = await frame.evaluate(() => performance.now())
  await page.mouse.up()
  await frame.waitForFunction(
    (before) =>
      ((window as unknown as { __canvasBenchCommitCount?: number }).__canvasBenchCommitCount ?? 0) >
      before,
    commitBefore,
    { timeout: 10_000 },
  )
  const paintAt = await frame.evaluate(
    () =>
      new Promise<number>((resolvePaint) =>
        requestAnimationFrame(() => resolvePaint(performance.now())),
      ),
  )
  const probe = await readProbe(frame)
  const dragStartJs = measureDragStart(probe, startMark, dragEndMark)
  const pointerUp = probe.actions.find(
    (entry) => entry.name === 'pointerup' && entry.start >= upMark,
  )
  const editToPaint = pointerUp === undefined ? paintAt - upMark : paintAt - pointerUp.start
  return {
    dragStartJs,
    reflowFrames: [reflowA, reflowB],
    editToPaint,
  }
}

async function timeReflowMove(harness: PageHarness, target: CardPoint): Promise<ReflowMeasure> {
  const { page, frame, offsetX, offsetY } = harness
  const mark = await frame.evaluate(() => performance.now())
  await page.mouse.move(target.x + offsetX, target.y + offsetY)
  await waitFrames(frame, 2)
  const endMark = await frame.evaluate(() => performance.now())
  const probe = await readProbe(frame)
  return measureReflow(probe, mark, endMark)
}

async function resetHarness(frame: Frame): Promise<void> {
  await frame.evaluate(
    () =>
      new Promise<void>((resolveReset) => {
        const bench = (window as unknown as { __canvasBench?: { reset(): Promise<void> } })
          .__canvasBench
        if (bench === undefined) {
          resolveReset()
          return
        }
        void bench.reset().then(() => resolveReset())
      }),
  )
}

async function runScriptedTraces(
  harness: PageHarness,
  points: ReturnType<typeof chooseTracePoints>,
  warmups: number,
  traces: number,
): Promise<readonly TraceSample[]> {
  for (let index = 0; index < warmups; index += 1) {
    await resetHarness(harness.frame)
    await runTrace(harness, points)
  }
  const samples: TraceSample[] = []
  for (let index = 0; index < traces; index += 1) {
    await resetHarness(harness.frame)
    samples.push(await runTrace(harness, points))
  }
  return samples
}

function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) {
    return 0
  }
  const sorted = [...values].sort((left, right) => left - right)
  const rank = Math.ceil((p / 100) * sorted.length)
  const index = Math.max(0, Math.min(sorted.length - 1, rank - 1))
  return sorted[index] ?? 0
}

function round2(value: number): number {
  return Math.round(value * 100) / 100
}

function statsOf(values: readonly number[]): TimingStats {
  const rounded = values.map(round2)
  return {
    p50: round2(percentile(rounded, 50)),
    p95: round2(percentile(rounded, 95)),
    samples: rounded,
  }
}

function summarizeTimings(samples: readonly TraceSample[]): {
  readonly dragStartJs: TimingStats
  readonly frameJs: TimingStats
  readonly frameTotal: TimingStats
  readonly editToPaint: TimingStats
} {
  return {
    dragStartJs: statsOf(samples.map((sample) => sample.dragStartJs)),
    frameJs: statsOf(samples.flatMap((sample) => sample.reflowFrames.map((frame) => frame.js))),
    frameTotal: statsOf(
      samples.flatMap((sample) => sample.reflowFrames.map((frame) => frame.total)),
    ),
    editToPaint: statsOf(samples.map((sample) => sample.editToPaint)),
  }
}

async function measureHeap(cdp: CDPSession): Promise<number> {
  await cdp.send('HeapProfiler.collectGarbage')
  await cdp.send('HeapProfiler.collectGarbage')
  const usage = (await cdp.send('Runtime.getHeapUsage')) as { readonly usedSize: number }
  return usage.usedSize
}

async function measureEmptyHeap(browser: Browser, baseUrl: string, stage: number): Promise<number> {
  const harness = await openHarness(browser, baseUrl, 'empty', stage, 1)
  try {
    await waitFrames(harness.frame, 2)
    return await measureHeap(harness.cdp)
  } finally {
    await harness.context.close()
  }
}

async function runCancelledDrags(
  harness: PageHarness,
  source: CardPoint,
  count: number,
): Promise<void> {
  const { page, frame, offsetX, offsetY } = harness
  const sx = source.x + offsetX
  const sy = source.y + offsetY
  for (let index = 0; index < count; index += 1) {
    await page.mouse.move(sx, sy)
    await page.mouse.down()
    await frame.evaluate(
      ({ x, y }) => {
        window.dispatchEvent(
          new PointerEvent('pointercancel', {
            clientX: x,
            clientY: y,
            bubbles: true,
            cancelable: true,
          }),
        )
      },
      { x: source.x, y: source.y },
    )
    await page.mouse.up()
  }
  await waitFrames(frame, 2)
}

interface StageResult {
  readonly fixture: CanvasFixtureName
  readonly stageWidth: number
  readonly steps: number
  readonly dragStepId: string
  readonly domElements: number
  readonly warmups: number
  readonly traces: number
  readonly cpuThrottle: number
  readonly throttled: ReturnType<typeof summarizeTimings>
  readonly unthrottled: ReturnType<typeof summarizeTimings> | null
  readonly heap: {
    readonly cancelledDrags: number
    readonly emptyUsedBytes: number
    readonly usedBytes: number
    readonly retainedBytes: number
  }
}

async function runStageFixture(
  browser: Browser,
  baseUrl: string,
  fixture: FixtureInfo,
  stageWidth: number,
  options: BenchOptions,
  emptyHeap: number,
): Promise<StageResult> {
  const harness = await openHarness(browser, baseUrl, fixture.name, stageWidth, 4)
  try {
    await waitFrames(harness.frame, 2)
    const domElements = await harness.frame.evaluate(
      () => document.getElementsByTagName('*').length,
    )
    const points = chooseTracePoints(await visibleCards(harness.frame), fixture.dragStepId)
    const throttledSamples = await runScriptedTraces(
      harness,
      points,
      options.warmups,
      options.traces,
    )
    let unthrottledSamples: readonly TraceSample[] | null = null
    if (options.includeUnthrottled) {
      await harness.cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 })
      await resetHarness(harness.frame)
      unthrottledSamples = await runScriptedTraces(harness, points, options.warmups, options.traces)
      await harness.cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 })
    }
    await resetHarness(harness.frame)
    if (options.cancelled > 0) {
      await runCancelledDrags(harness, points.source, options.cancelled)
    }
    const usedBytes = await measureHeap(harness.cdp)
    return {
      fixture: fixture.name,
      stageWidth,
      steps: fixture.steps,
      dragStepId: fixture.dragStepId,
      domElements,
      warmups: options.warmups,
      traces: options.traces,
      cpuThrottle: 4,
      throttled: summarizeTimings(throttledSamples),
      unthrottled: unthrottledSamples === null ? null : summarizeTimings(unthrottledSamples),
      heap: {
        cancelledDrags: options.cancelled,
        emptyUsedBytes: emptyHeap,
        usedBytes,
        retainedBytes: usedBytes - emptyHeap,
      },
    }
  } finally {
    await harness.context.close()
  }
}

function gitHead(): string {
  const result = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' })
  return result.status === 0 ? result.stdout.trim() : 'unknown'
}

function printResult(result: StageResult): void {
  const t = result.throttled
  process.stdout.write(
    `${result.fixture}@${String(result.stageWidth)}px ` +
      `dragStartJs p95=${String(t.dragStartJs.p95)}ms ` +
      `frameJs p95=${String(t.frameJs.p95)}ms ` +
      `frameTotal p95=${String(t.frameTotal.p95)}ms ` +
      `editToPaint p95=${String(t.editToPaint.p95)}ms ` +
      `dom=${String(result.domElements)} ` +
      `heap+${String(Math.round(result.heap.retainedBytes / 1024))}KiB\n`,
  )
}

async function main(): Promise<void> {
  const options = parseOptions(process.argv.slice(2))
  if (
    !Number.isInteger(options.warmups) ||
    options.warmups < 0 ||
    !Number.isInteger(options.traces) ||
    options.traces < 1 ||
    !Number.isInteger(options.cancelled) ||
    options.cancelled < 0
  ) {
    throw new Error(
      'Benchmark warmups/traces/cancelled must be non-negative integers (traces >= 1).',
    )
  }
  buildHarness()
  const { server, baseUrl } = await startServer()
  const browser = await chromium.launch({
    executablePath: findChrome(),
    headless: true,
    args: ['--no-sandbox', '--disable-gpu', '--force-device-scale-factor=1'],
  })
  try {
    const fixtures = CANVAS_FIXTURE_NAMES.filter(
      (name) => options.only === undefined || options.only.has(name),
    ).map(readFixtureInfo)
    const results: StageResult[] = []
    for (const stageWidth of STAGE_WIDTHS) {
      const emptyHeap = await measureEmptyHeap(browser, baseUrl, stageWidth)
      for (const fixture of fixtures) {
        const result = await runStageFixture(
          browser,
          baseUrl,
          fixture,
          stageWidth,
          options,
          emptyHeap,
        )
        results.push(result)
        printResult(result)
      }
    }
    const recordedAt = new Date().toISOString()
    const stamp = recordedAt.replaceAll(':', '-').replaceAll('.', '-')
    const outDir = resolve(ROOT, '.verifiability-cache', 'bench')
    mkdirSync(outDir, { recursive: true })
    const resultPath = join(outDir, `canvas-bench-${stamp}.json`)
    const payload = {
      schemaVersion: 1,
      recordedAt,
      fixtureSeed: FIXTURE_SEED,
      build: { gitHead: gitHead() },
      machine: {
        platform: platform(),
        arch: arch(),
        cpuCount: cpus().length,
        node: process.version,
        chrome: browser.version(),
      },
      method: {
        iframe: '1000x760',
        stages: STAGE_WIDTHS,
        cpuThrottle: 4,
        warmups: options.warmups,
        traces: options.traces,
        cancelledDrags: options.cancelled,
        unthrottled: options.includeUnthrottled,
      },
      results,
    }
    writeFileSync(resultPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
    process.stdout.write(`Wrote ${resultPath}\n`)
  } finally {
    await browser.close()
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()))
  }
}

if (import.meta.main) {
  await main().catch((error: unknown) => {
    process.stderr.write(
      `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
    )
    process.exitCode = 1
  })
}
