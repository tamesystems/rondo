import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

import { findChrome, serveStaticDist } from './e1-shell.ts'

// Headless Chrome CDP screenshot capture + static HTML review gallery generator for E1 Classic
// Pages. Uses Node's built-in WebSocket and Chrome DevTools Protocol with zero extra dependencies.

const EXIT_TIMEOUT_MS = 5_000

export interface CapturedStep {
  readonly number: number
  readonly id: string
  readonly title: string
  readonly action: string
  readonly check: string
  readonly file: string
  readonly width: number
  readonly height: number
}

export interface HeadlessCaptureOptions {
  readonly shellHtml: string
  readonly distDir: string
  readonly pagePath: string
  readonly outDir: string
  readonly width?: number | undefined
  readonly height?: number | undefined
  readonly deviceScaleFactor?: number | undefined
  readonly timeoutMs?: number | undefined
  readonly extraRoute?:
    | ((path: string, request: IncomingMessage, response: ServerResponse) => boolean)
    | undefined
}

interface CdpClient {
  send<T = Record<string, unknown>>(method: string, params?: Record<string, unknown>): Promise<T>
  close(): void
}

async function connectCdp(wsUrl: string): Promise<CdpClient> {
  const socket = new WebSocket(wsUrl)
  await new Promise<void>((resolveOpen, rejectOpen) => {
    socket.addEventListener('open', () => resolveOpen(), { once: true })
    socket.addEventListener(
      'error',
      () => rejectOpen(new Error('Failed to open Chrome DevTools WebSocket.')),
      { once: true },
    )
  })

  let nextId = 1
  const pending = new Map<
    number,
    { resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void }
  >()

  socket.addEventListener('message', (event) => {
    const payload = JSON.parse(String(event.data)) as {
      id?: number
      result?: Record<string, unknown>
      error?: { message?: string }
    }
    if (payload.id === undefined) {
      return
    }
    const waiter = pending.get(payload.id)
    if (!waiter) {
      return
    }
    pending.delete(payload.id)
    if (payload.error) {
      waiter.reject(new Error(payload.error.message ?? 'CDP error'))
    } else {
      waiter.resolve(payload.result ?? {})
    }
  })

  return {
    send<T = Record<string, unknown>>(
      method: string,
      params: Record<string, unknown> = {},
    ): Promise<T> {
      const id = nextId++
      return new Promise<T>((resolve, reject) => {
        pending.set(id, {
          resolve: (value) => resolve(value as T),
          reject,
        })
        socket.send(JSON.stringify({ id, method, params }))
      })
    },
    close() {
      socket.close()
    },
  }
}

async function waitForPageTarget(debugPort: number): Promise<string> {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${debugPort}/json/list`)
      if (response.ok) {
        const targets = (await response.json()) as Array<{
          type?: string
          webSocketDebuggerUrl?: string
        }>
        const page = targets.find((item) => item.type === 'page' && item.webSocketDebuggerUrl)
        if (page?.webSocketDebuggerUrl) {
          return page.webSocketDebuggerUrl
        }
      }
    } catch {
      // Chrome is still starting its debugging socket.
    }
    await delay(100)
  }
  throw new Error('Timed out waiting for headless Chrome DevTools page target.')
}

function readPngDimensions(png: Buffer): { width: number; height: number } {
  if (png.length < 24 || png.toString('ascii', 12, 16) !== 'IHDR') {
    throw new Error('Captured screenshot is not a valid PNG.')
  }
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) }
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of request) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer))
  }
  return Buffer.concat(chunks).toString('utf8')
}

async function stopProcess(browser: ChildProcess | undefined): Promise<void> {
  if (browser?.pid === undefined || browser.exitCode !== null || browser.signalCode !== null) {
    return
  }
  const exited = new Promise((resolveExit) => browser.once('exit', resolveExit))
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(browser.pid), '/T', '/F'], { stdio: 'ignore' })
  } else {
    browser.kill()
  }
  const outcome = await Promise.race([exited.then(() => 'exited'), delay(EXIT_TIMEOUT_MS, 'alive')])
  if (outcome !== 'exited') {
    browser.kill('SIGKILL')
  }
}

function launchHeadlessChrome(
  chrome: string,
  profile: string,
  width: number,
  height: number,
  scale: number,
): Promise<{ browser: ChildProcess; debugPort: number }> {
  return new Promise((resolveLaunch, rejectLaunch) => {
    const browser = spawn(
      chrome,
      [
        '--headless=new',
        '--disable-gpu',
        '--no-first-run',
        '--no-sandbox',
        '--lang=en-US',
        '--remote-debugging-port=0',
        `--window-size=${width},${height}`,
        `--force-device-scale-factor=${scale}`,
        `--user-data-dir=${profile}`,
        'about:blank',
      ],
      {
        stdio: ['ignore', 'ignore', 'pipe'],
        env: { ...process.env, LANGUAGE: 'en_US', LC_ALL: 'en_US.UTF-8', LANG: 'en_US.UTF-8' },
      },
    )
    let stderr = ''
    browser.once('error', rejectLaunch)
    browser.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
      const match = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(stderr)
      if (match?.[1]) {
        resolveLaunch({ browser, debugPort: Number(match[1]) })
      }
    })
  })
}

interface CapturePayload {
  readonly id?: string
  readonly title?: string
  readonly action?: string
  readonly check?: string
  readonly fullPage?: boolean
}

interface EmulatePayload {
  readonly width?: number
  readonly height?: number
  readonly deviceScaleFactor?: number
  readonly colorScheme?: 'light' | 'dark'
  readonly forcedColors?: 'none' | 'active'
}

async function applyCdpEmulation(
  cdp: CdpClient,
  defaultScale: number,
  body: EmulatePayload,
): Promise<void> {
  if (typeof body.width === 'number' && typeof body.height === 'number') {
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: body.width,
      height: body.height,
      deviceScaleFactor: body.deviceScaleFactor ?? defaultScale,
      mobile: false,
    })
  }
  const features: Array<{ name: string; value: string }> = []
  if (body.colorScheme !== undefined) {
    features.push({ name: 'prefers-color-scheme', value: body.colorScheme })
  }
  if (body.forcedColors !== undefined) {
    features.push({ name: 'forced-colors', value: body.forcedColors })
  }
  if (features.length > 0) {
    await cdp.send('Emulation.setEmulatedMedia', { features })
  }
}

async function saveScreenshotStep(
  cdp: CdpClient,
  shotsDir: string,
  scale: number,
  body: CapturePayload,
  number: number,
): Promise<CapturedStep> {
  const shot = await cdp.send<{ data: string }>('Page.captureScreenshot', {
    format: 'png',
    captureBeyondViewport: body.fullPage === true,
  })
  const png = Buffer.from(shot.data, 'base64')
  const slug = (body.id ?? `step-${number}`).replaceAll(/[^a-zA-Z0-9_-]/g, '-')
  const fileName = `${String(number).padStart(2, '0')}-${slug}.png`
  writeFileSync(join(shotsDir, fileName), png)
  const dims = readPngDimensions(png)
  return {
    number,
    id: slug,
    title: body.title ?? slug,
    action: body.action ?? '',
    check: body.check ?? '',
    file: `screenshots/${fileName}`,
    width: Math.round(dims.width / scale),
    height: Math.round(dims.height / scale),
  }
}

/**
 * Drives `shellHtml` in headless Chrome against `distDir`, saving PNG screenshots each time the
 * shell POSTs `{ id, title, action, check, fullPage }` to `/capture` until it POSTs `/done`.
 */
export async function captureInHeadlessE1Shell(
  options: HeadlessCaptureOptions,
): Promise<CapturedStep[]> {
  const chrome = findChrome()
  if (chrome === undefined) {
    throw new Error('Neither Chrome nor Edge was found. Set CHROME_PATH.')
  }
  const width = options.width ?? 1000
  const height = options.height ?? 800
  const scale = options.deviceScaleFactor ?? 2
  const timeoutMs = options.timeoutMs ?? 45_000
  const shotsDir = join(options.outDir, 'screenshots')
  mkdirSync(shotsDir, { recursive: true })

  const profile = mkdtempSync(join(tmpdir(), 'e1-capture-'))
  let browser: ChildProcess | undefined
  let cdp: CdpClient | undefined
  let deadline: ReturnType<typeof setTimeout> | undefined
  const steps: CapturedStep[] = []

  const server = createServer()
  const finished = new Promise<void>((resolveDone, rejectDone) => {
    server.on('request', (request, response) => {
      void handleCaptureRequest(request, response).catch((error: unknown) => {
        response.writeHead(500).end(String(error))
        rejectDone(error instanceof Error ? error : new Error(String(error)))
      })
    })

    async function handleCapturePost(path: string, request: IncomingMessage): Promise<boolean> {
      if (path === '/emulate') {
        if (!cdp) {
          throw new Error('CDP connection not ready for /emulate.')
        }
        await applyCdpEmulation(cdp, scale, JSON.parse(await readBody(request)) as EmulatePayload)
        return true
      }
      if (path === '/capture') {
        if (!cdp) {
          throw new Error('CDP connection not ready for /capture.')
        }
        const body = JSON.parse(await readBody(request)) as CapturePayload
        steps.push(await saveScreenshotStep(cdp, shotsDir, scale, body, steps.length + 1))
        return true
      }
      if (path === '/done') {
        const body = JSON.parse(await readBody(request)) as { error?: string }
        if (body.error) {
          rejectDone(new Error(body.error))
        } else {
          resolveDone()
        }
        return true
      }
      return false
    }

    async function handleCaptureRequest(
      request: IncomingMessage,
      response: ServerResponse,
    ): Promise<void> {
      const path = new URL(request.url ?? '/', 'http://localhost').pathname
      if (path === '/') {
        response.writeHead(200, { 'Content-Type': 'text/html' }).end(options.shellHtml)
        return
      }
      if (request.method === 'POST' && (await handleCapturePost(path, request))) {
        response.writeHead(204).end()
        return
      }
      if (options.extraRoute?.(path, request, response) === true) {
        return
      }
      if (path.startsWith(options.pagePath)) {
        serveStaticDist(options.distDir, path.slice(options.pagePath.length), response)
        return
      }
      response.writeHead(404).end()
    }
  })

  try {
    await new Promise<void>((resolveListen, rejectListen) => {
      server.once('error', rejectListen)
      server.listen(0, '127.0.0.1', () => resolveListen())
    })
    const address = server.address()
    const port = typeof address === 'object' && address !== null ? address.port : 0

    const launched = await launchHeadlessChrome(chrome, profile, width, height, scale)
    browser = launched.browser
    const wsUrl = await waitForPageTarget(launched.debugPort)
    cdp = await connectCdp(wsUrl)
    await cdp.send('Page.enable')
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: scale,
      mobile: false,
    })
    await cdp.send('Page.navigate', { url: `http://localhost:${port}/` })

    await Promise.race([
      finished,
      new Promise<never>((_resolve, rejectTimeout) => {
        deadline = setTimeout(
          () => rejectTimeout(new Error(`Capture timed out after ${timeoutMs}ms`)),
          timeoutMs,
        )
      }),
    ])
    return steps
  } finally {
    clearTimeout(deadline)
    cdp?.close()
    server.close()
    await stopProcess(browser)
    rmSync(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
  }
}

export interface ReviewGalleryOptions {
  readonly title: string
  readonly description: string
  readonly viewport: string
  readonly capturedOn: string
  readonly steps: readonly CapturedStep[]
}

function escapeHtml(value: string): string {
  return value.replaceAll(
    /[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] ?? ch,
  )
}

/** Renders a self-contained static HTML gallery for design hill-climbing reviews. */
export function renderReviewGallery(options: ReviewGalleryOptions): string {
  const cards = options.steps
    .map(
      (step) => `<article class="step" id="step-${step.number}">
  <div class="meta">
    <p class="eyebrow">Step ${step.number} · ${step.width}×${step.height}</p>
    <h2>${escapeHtml(step.title)}</h2>
    <dl>
      <dt>Action</dt><dd>${escapeHtml(step.action)}</dd>
      <dt>Check</dt><dd>${escapeHtml(step.check)}</dd>
    </dl>
    <a class="open" href="${escapeHtml(step.file)}" target="_blank" rel="noopener">Open full-size PNG ↗</a>
  </div>
  <a class="frame" href="${escapeHtml(step.file)}" target="_blank" rel="noopener">
    <img src="${escapeHtml(step.file)}" alt="${escapeHtml(step.title)}" width="${step.width}" height="${step.height}" loading="lazy" />
  </a>
</article>`,
    )
    .join('\n')

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(options.title)} — Visual Review</title>
<style>
  :root { color-scheme: light; font-family: system-ui, -apple-system, "Segoe UI", Arial, sans-serif; }
  * { box-sizing: border-box; }
  body { margin: 0; background: #f8f8f8; color: #111111; line-height: 1.45; }
  header { background: #111111; color: #ffffff; padding: 20px 32px; }
  header h1 { margin: 0 0 4px; font-size: 20px; }
  header p { margin: 0; color: #c6c6c6; font-size: 13px; }
  main { max-width: 1440px; margin: 0 auto; padding: 24px 32px 48px; display: grid; gap: 24px; }
  .step { background: #ffffff; border: 1px solid #dedede; border-radius: 8px; padding: 20px; display: grid; grid-template-columns: 300px minmax(0, 1fr); gap: 24px; align-items: start; }
  @media (max-width: 960px) { .step { grid-template-columns: 1fr; } }
  .eyebrow { margin: 0 0 4px; font-size: 12px; font-weight: 600; color: #666666; text-transform: uppercase; letter-spacing: 0.04em; }
  .meta h2 { margin: 0 0 12px; font-size: 17px; }
  dl { margin: 0 0 14px; display: grid; gap: 6px; font-size: 13px; }
  dt { font-weight: 600; color: #111111; }
  dd { margin: 0 0 6px; color: #666666; }
  .open { color: #00688c; font-size: 13px; font-weight: 600; text-decoration: none; }
  .open:hover { text-decoration: underline; }
  .frame { display: block; border: 1px solid #dedede; border-radius: 6px; overflow: hidden; background: #f2f2f2; }
  .frame img { display: block; width: 100%; height: auto; }
</style>
</head>
<body>
<header>
  <h1>${escapeHtml(options.title)}</h1>
  <p>${escapeHtml(options.description)} · Viewport ${escapeHtml(options.viewport)} · Captured ${escapeHtml(options.capturedOn)} · ${options.steps.length} states</p>
</header>
<main>
${cards}
</main>
</body>
</html>
`
}
