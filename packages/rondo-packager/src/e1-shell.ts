import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { extname, join, relative, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

import { renderInteractiveE1Shell } from './e1-shell-html.ts'

// Reusable EnterpriseOne Classic Page iframe shell harness for:
// 1) Automated headless Chrome smoke tests against any app's built `dist/home.html`
// 2) Interactive local testing behind a real same-origin `top.AISProxy` frame (`pnpm e1:shell`)

const BROWSER_EXIT_TIMEOUT_MS = 5_000

const CONTENT_TYPES: Record<string, string> = {
  '.css': 'text/css',
  '.gif': 'image/gif',
  '.htm': 'text/html',
  '.html': 'text/html',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.xml': 'application/xml',
}

/** Serves a static file from `distDir`, refusing paths that escape it. */
export function serveStaticDist(
  distDir: string,
  requestPath: string,
  response: ServerResponse,
): void {
  const root = resolve(distDir)
  const file = resolve(root, requestPath)
  const rel = relative(root, file)
  if (rel.startsWith('..') || !existsSync(file)) {
    response.writeHead(404).end()
    return
  }
  const contentType = CONTENT_TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream'
  response.writeHead(200, { 'Content-Type': contentType }).end(readFileSync(file))
}

/** Locates Chrome or Edge on macOS, Linux, or Windows; `CHROME_PATH` overrides. */
export function findChrome(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string | undefined {
  const candidates = [
    env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    ...[env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].map(
      (root) => root && join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    ),
    env['PROGRAMFILES(X86)'] &&
      join(env['PROGRAMFILES(X86)'], 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ].filter((path): path is string => typeof path === 'string' && path !== '')
  return candidates.find((path) => existsSync(path))
}

export interface ProductionConfigCheckOptions {
  readonly appDir: string
  readonly vpBin: string
  readonly sentinels: readonly string[]
  readonly env: Readonly<Record<string, string | undefined>>
}

/** Builds `appDir` with identifiable dev settings and proves none reach production assets. */
export function checkProductionConfig(options: ProductionConfigCheckOptions): void {
  const output = mkdtempSync(join(tmpdir(), 'e1-config-'))
  try {
    const run = spawnSync(process.execPath, [options.vpBin, 'build', '--outDir', output], {
      cwd: options.appDir,
      env: { ...process.env, ...options.env },
      encoding: 'utf8',
    })
    if (run.status !== 0) {
      throw new Error(`The production config check could not build: ${run.stderr}`)
    }
    for (const entry of readdirSync(output, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) {
        continue
      }
      const source = readFileSync(join(entry.parentPath, entry.name), 'utf8')
      if (options.sentinels.some((value) => source.includes(value))) {
        throw new Error('Development settings reached a production asset.')
      }
    }
  } finally {
    rmSync(output, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
  }
}

async function stopBrowser(running: ChildProcess | undefined): Promise<void> {
  if (running?.pid === undefined || running.exitCode !== null || running.signalCode !== null) {
    return
  }
  const exited = new Promise((resolveExit) => running.once('exit', resolveExit))
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(running.pid), '/T', '/F'], { stdio: 'ignore' })
  } else {
    running.kill()
  }
  const outcome = await Promise.race([
    exited.then(() => 'exited'),
    delay(BROWSER_EXIT_TIMEOUT_MS, 'still running'),
  ])
  if (outcome !== 'exited') {
    running.kill('SIGKILL')
    process.stderr.write(`The browser (process ${running.pid}) didn't exit when asked.\n`)
  }
}

export interface HeadlessSmokeOptions {
  readonly shellHtml: string
  readonly distDir: string
  readonly pagePath: string
  readonly timeoutMs?: number
  readonly extraRoute?: (
    path: string,
    request: IncomingMessage,
    response: ServerResponse,
  ) => boolean
  readonly onReport: (report: Record<string, unknown>, downloadsDir: string) => Promise<void>
}

/** Runs `shellHtml` in headless Chrome against `distDir` and passes the `/report` JSON to `onReport`. */
export async function runInHeadlessE1Shell(options: HeadlessSmokeOptions): Promise<void> {
  const chrome = findChrome()
  if (chrome === undefined) {
    throw new Error('Neither Chrome nor Edge was found. Set CHROME_PATH.')
  }
  const timeoutMs = options.timeoutMs ?? 30_000
  const profile = mkdtempSync(join(tmpdir(), 'e1-smoke-'))
  const downloads = join(profile, 'downloads')
  mkdirSync(join(profile, 'Default'), { recursive: true })
  writeFileSync(
    join(profile, 'Default', 'Preferences'),
    JSON.stringify({ download: { default_directory: downloads, prompt_for_download: false } }),
  )

  let browser: ChildProcess | undefined
  let deadline: ReturnType<typeof setTimeout> | undefined

  const finished = new Promise<string>((resolveReport, reject) => {
    const server = createServer((request, response) => {
      const path = new URL(request.url ?? '/', 'http://localhost').pathname
      if (path === '/') {
        response.writeHead(200, { 'Content-Type': 'text/html' }).end(options.shellHtml)
      } else if (path === '/report') {
        let body = ''
        request.on('data', (chunk: Buffer) => (body += chunk.toString()))
        request.on('end', () => {
          response.writeHead(204).end()
          server.close()
          resolveReport(body)
        })
      } else if (options.extraRoute?.(path, request, response) === true) {
        return
      } else if (path.startsWith(options.pagePath)) {
        serveStaticDist(options.distDir, path.slice(options.pagePath.length), response)
      } else {
        response.writeHead(404).end()
      }
    })
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address !== null ? address.port : 0
      browser = spawn(
        chrome,
        [
          '--headless=new',
          '--disable-gpu',
          '--no-first-run',
          '--no-sandbox',
          '--lang=en-US',
          `--user-data-dir=${profile}`,
          `http://localhost:${port}/`,
        ],
        {
          env: { ...process.env, LANGUAGE: 'en_US', LC_ALL: 'en_US.UTF-8', LANG: 'en_US.UTF-8' },
        },
      )
      browser.once('error', reject)
      deadline = setTimeout(() => reject(new Error('The browser run timed out')), timeoutMs)
    })
  })

  try {
    const report = JSON.parse(await finished) as Record<string, unknown>
    if (typeof report.error === 'string') {
      throw new Error(report.error)
    }
    await options.onReport(report, downloads)
  } finally {
    clearTimeout(deadline)
    await stopBrowser(browser)
    try {
      rmSync(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
    } catch (error: unknown) {
      process.stderr.write(`The browser profile was left at ${profile}: ${String(error)}\n`)
    }
  }
}

export interface InteractiveShellServerOptions {
  readonly page: string
  readonly distDir: string
  readonly port?: number
  readonly host?: string
  readonly fixtures?: Readonly<Record<string, unknown>>
}

/** Starts a loopback interactive EnterpriseOne JAS shell serving `distDir` in a same-origin iframe. */
export async function startInteractiveE1Shell(
  options: InteractiveShellServerOptions,
): Promise<{ readonly url: string; readonly server: Server; close(): Promise<void> }> {
  const host = options.host ?? '127.0.0.1'
  const pagePath = `/jde/e1pages/${options.page}/`
  const shellHtml = renderInteractiveE1Shell({
    page: options.page,
    pagePath,
    fixturesJson: JSON.stringify(options.fixtures ?? {}),
  })

  const server = createServer((request, response) => {
    const path = new URL(request.url ?? '/', 'http://localhost').pathname
    if (path === '/' || path === '/index.html') {
      response.writeHead(200, { 'Content-Type': 'text/html' }).end(shellHtml)
    } else if (path.startsWith(pagePath)) {
      serveStaticDist(options.distDir, path.slice(pagePath.length), response)
    } else {
      response.writeHead(404).end()
    }
  })

  await new Promise<void>((resolveListen, reject) => {
    server.once('error', reject)
    server.listen(options.port ?? 4190, host, () => resolveListen())
  })
  const address = server.address()
  const actualPort = typeof address === 'object' && address !== null ? address.port : 0
  return {
    url: `http://${host}:${actualPort}/`,
    server,
    close: () =>
      new Promise<void>((resolveClose, reject) =>
        server.close((error) => (error ? reject(error) : resolveClose())),
      ),
  }
}

export { renderInteractiveE1Shell, type InteractiveShellOptions } from './e1-shell-html.ts'
