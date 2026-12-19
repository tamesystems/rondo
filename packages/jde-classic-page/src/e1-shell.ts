import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path'

import { CLASSIC_PAGE_ENTRY_FILE } from './classic-page.ts'
import { renderE1ShellHtml, type E1ShellScenario } from './e1-shell-html.ts'

// Reusable EnterpriseOne Classic Page iframe shell harness for:
// 1) Automated headless Chrome smoke tests against any app's built `dist/home.html`
// 2) Interactive local testing behind a real same-origin `top.AISProxy` frame

const BROWSER_EXIT_TIMEOUT_MS = 5_000

const CONTENT_TYPES: Readonly<Record<string, string>> = {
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

/**
 * Resolved static asset read safely from a Classic Page build directory.
 *
 * @public
 */
export interface StaticDistFile {
  readonly filePath: string
  readonly contentType: string
  readonly data: Uint8Array
}

/**
 * Options for `startInteractiveE1Shell`.
 *
 * @public
 */
export interface E1ShellOptions {
  readonly page: string
  readonly distDir: string
  readonly port?: number | undefined
  readonly host?: string | undefined
  readonly entryFile?: string | undefined
  readonly userId?: string | undefined
  readonly environment?: string | undefined
  readonly scenario?: E1ShellScenario | undefined
  readonly fixtures?: Readonly<Record<string, unknown>> | undefined
}

/**
 * Handle for a running local EnterpriseOne JAS shell server.
 *
 * @public
 */
export interface E1ShellServer {
  readonly url: string
  readonly port: number
  readonly pagePath: string
  close(): Promise<void>
}

/**
 * Minimal HTTP request view passed to `HeadlessE1ShellOptions.extraRoute`.
 *
 * @public
 */
export interface HeadlessE1ShellRequest {
  readonly method: string
  readonly url: string
  readonly headers: Readonly<Record<string, string | readonly string[] | undefined>>
  readonly body: Promise<string>
}

/**
 * Minimal HTTP response writer passed to `HeadlessE1ShellOptions.extraRoute`.
 *
 * @public
 */
export interface HeadlessE1ShellResponse {
  writeHead(statusCode: number, headers?: Readonly<Record<string, string>>): this
  end(body?: string | Uint8Array): void
}

/**
 * Options for `runInHeadlessE1Shell`.
 *
 * @public
 */
export interface HeadlessE1ShellOptions {
  readonly shellHtml: string
  readonly distDir: string
  readonly pagePath: string
  readonly chromePath?: string | undefined
  readonly timeoutMs?: number | undefined
  readonly extraRoute?:
    | ((
        path: string,
        request: HeadlessE1ShellRequest,
        response: HeadlessE1ShellResponse,
      ) => boolean | Promise<boolean>)
    | undefined
  readonly onReport: (report: Record<string, unknown>, downloadsDir: string) => Promise<void>
}

/**
 * Resolves and reads a static file from `distDir`, returning `undefined` when the file is missing
 * or the path attempts to traverse outside `distDir`.
 *
 * @public
 */
export function resolveStaticDistFile(
  distDir: string,
  requestPath: string,
): StaticDistFile | undefined {
  const root = resolve(distDir)
  const filePath = resolve(root, requestPath)
  if (!isContained(root, filePath)) {
    return undefined
  }
  try {
    const physicalFile = realpathSync(filePath)
    if (!isContained(realpathSync(root), physicalFile) || !statSync(physicalFile).isFile()) {
      return undefined
    }
    const contentType = CONTENT_TYPES[extname(filePath).toLowerCase()] ?? 'application/octet-stream'
    return { filePath, contentType, data: readFileSync(physicalFile) }
  } catch (error) {
    if (error instanceof Error && 'code' in error) {
      return undefined
    }
    throw error
  }
}

function isContained(root: string, file: string): boolean {
  const rel = relative(root, file)
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

function requestPath(request: IncomingMessage): string | undefined {
  try {
    return decodeURIComponent(new URL(request.url ?? '/', 'http://127.0.0.1').pathname)
  } catch (error) {
    if (error instanceof URIError || error instanceof TypeError) {
      return undefined
    }
    throw error
  }
}

function serveStaticDist(distDir: string, requestPath: string, response: ServerResponse): void {
  const resolved = resolveStaticDistFile(distDir, requestPath)
  if (resolved === undefined) {
    response.writeHead(404).end()
    return
  }
  response.writeHead(200, { 'Content-Type': resolved.contentType }).end(resolved.data)
}

const PLAYWRIGHT_CHROMIUM_BINARIES = [
  join('chrome-linux64', 'chrome'),
  join('chrome-linux', 'chrome'),
  join(
    'chrome-mac-arm64',
    'Google Chrome for Testing.app',
    'Contents',
    'MacOS',
    'Google Chrome for Testing',
  ),
  join(
    'chrome-mac-x64',
    'Google Chrome for Testing.app',
    'Contents',
    'MacOS',
    'Google Chrome for Testing',
  ),
  join('chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
  join('chrome-win64', 'chrome.exe'),
  join('chrome-win', 'chrome.exe'),
] as const

function playwrightRevision(entry: string): number {
  const match = /^chromium-(\d+)$/.exec(entry)
  return match?.[1] === undefined ? -1 : Number.parseInt(match[1], 10)
}

function findPlaywrightChromium(
  env: Readonly<Record<string, string | undefined>>,
): string | undefined {
  const roots = [
    env['PLAYWRIGHT_BROWSERS_PATH'],
    env['HOME'] && join(env['HOME'], '.cache', 'ms-playwright'),
    env['HOME'] && join(env['HOME'], 'Library', 'Caches', 'ms-playwright'),
    env['LOCALAPPDATA'] && join(env['LOCALAPPDATA'], 'ms-playwright'),
  ].filter((root): root is string => typeof root === 'string' && root !== '' && root !== '0')

  for (const root of roots) {
    if (!existsSync(root)) {
      continue
    }
    let dirs: string[]
    try {
      dirs = readdirSync(root)
        .filter((entry) => playwrightRevision(entry) >= 0)
        .sort((a, b) => playwrightRevision(b) - playwrightRevision(a))
    } catch {
      continue
    }
    for (const dir of dirs) {
      for (const rel of PLAYWRIGHT_CHROMIUM_BINARIES) {
        const candidate = join(root, dir, rel)
        if (existsSync(candidate)) {
          return candidate
        }
      }
    }
  }
  return undefined
}

/**
 * Locates Chrome, Chromium, or Edge on macOS, Linux, or Windows. `CHROME_PATH` takes precedence;
 * falls back to Playwright's cached Chromium binary when system Chrome/Edge is absent.
 *
 * @public
 */
export function findChrome(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string | undefined {
  const candidates = [
    env['CHROME_PATH'],
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    ...[env['PROGRAMFILES'], env['PROGRAMFILES(X86)'], env['LOCALAPPDATA']].map(
      (root) => root && join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    ),
    env['PROGRAMFILES(X86)'] &&
      join(env['PROGRAMFILES(X86)'], 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ].filter((path): path is string => typeof path === 'string' && path !== '')
  return candidates.find((path) => existsSync(path)) ?? findPlaywrightChromium(env)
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
  const grace = setTimeout(() => running.kill('SIGKILL'), BROWSER_EXIT_TIMEOUT_MS)
  try {
    await exited
  } finally {
    clearTimeout(grace)
  }
}

const MAX_BODY_BYTES = 8 * 1024 * 1024
class BodyTooLarge extends Error {}

function readRequestBody(request: IncomingMessage): Promise<string> {
  return new Promise<string>((resolveBody, rejectBody) => {
    const chunks: Buffer[] = []
    let size = 0
    function append(chunk: Buffer): void {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        request.off('data', append)
        chunks.length = 0
        rejectBody(new BodyTooLarge('The shell request body is too large'))
        return
      }
      chunks.push(chunk)
    }
    request.on('data', append)
    request.once('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')))
    request.once('error', rejectBody)
  })
}

function parseReport(body: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(body)
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch (error) {
    if (!(error instanceof SyntaxError)) {
      throw error
    }
  }
  return undefined
}

function wrapExtraRouteRequest(request: IncomingMessage): HeadlessE1ShellRequest {
  let cachedBody: Promise<string> | undefined
  return {
    method: request.method ?? 'GET',
    url: request.url ?? '/',
    headers: request.headers,
    get body(): Promise<string> {
      cachedBody ??= readRequestBody(request)
      return cachedBody
    },
  }
}

function wrapExtraRouteResponse(response: ServerResponse): HeadlessE1ShellResponse {
  const wrapper: HeadlessE1ShellResponse = {
    writeHead(statusCode, headers) {
      response.writeHead(statusCode, headers)
      return wrapper
    },
    end(body) {
      response.end(body)
    },
  }
  return wrapper
}

function spawnHeadlessChrome(chrome: string, profileDir: string, port: number): ChildProcess {
  return spawn(
    chrome,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-sandbox',
      '--lang=en-US',
      `--user-data-dir=${profileDir}`,
      `http://127.0.0.1:${port}/`,
    ],
    {
      env: { ...process.env, LANGUAGE: 'en_US', LC_ALL: 'en_US.UTF-8', LANG: 'en_US.UTF-8' },
    },
  )
}

/**
 * Runs `shellHtml` in headless Chrome against `distDir` and passes the JSON posted to `/report` to
 * `onReport`.
 *
 * @public
 */
export async function runInHeadlessE1Shell(options: HeadlessE1ShellOptions): Promise<void> {
  const chrome = options.chromePath ?? findChrome()
  if (chrome === undefined) {
    throw new Error('Neither Chrome nor Edge was found. Set CHROME_PATH.')
  }
  const timeoutMs = options.timeoutMs ?? 30_000
  const server = createServer()
  const profile = mkdtempSync(join(tmpdir(), 'jde-e1-smoke-'))
  const downloads = join(profile, 'downloads')
  let browser: ChildProcess | undefined
  let deadline: ReturnType<typeof setTimeout> | undefined
  let reported = false
  try {
    await new Promise<void>((done, fail) => {
      deadline = setTimeout(() => fail(new Error('The browser run timed out')), timeoutMs)
      mkdirSync(join(profile, 'Default'), { recursive: true })
      writeFileSync(
        join(profile, 'Default', 'Preferences'),
        JSON.stringify({ download: { default_directory: downloads, prompt_for_download: false } }),
      )

      async function handleRequest(
        request: IncomingMessage,
        response: ServerResponse,
      ): Promise<void> {
        const path = requestPath(request)
        if (path === undefined) {
          response.writeHead(400).end()
          return
        }
        if (path === '/') {
          response.writeHead(200, { 'Content-Type': 'text/html' }).end(options.shellHtml)
          return
        }
        if (path === '/report') {
          if (request.method !== 'POST') {
            response.writeHead(405, { Allow: 'POST' }).end()
            return
          }
          const report = parseReport(await readRequestBody(request))
          if (report === undefined) {
            response.writeHead(400).end()
            return
          }
          response.writeHead(204).end()
          if (reported) {
            return
          }
          reported = true
          if (typeof report['error'] === 'string') {
            throw new Error(report['error'])
          }
          await options.onReport(report, downloads)
          done()
          return
        }
        if (
          await options.extraRoute?.(
            path,
            wrapExtraRouteRequest(request),
            wrapExtraRouteResponse(response),
          )
        ) {
          return
        }
        if (path.startsWith(options.pagePath)) {
          serveStaticDist(options.distDir, path.slice(options.pagePath.length), response)
        } else {
          response.writeHead(404).end()
        }
      }

      server.on('request', (request, response) => {
        void handleRequest(request, response).catch((error: unknown) => {
          if (error instanceof BodyTooLarge && !response.headersSent) {
            response.writeHead(413).end()
          } else {
            fail(error)
          }
        })
      })
      server.on('error', fail)
      server.listen(0, '127.0.0.1', () => {
        try {
          const address = server.address()
          if (!address || typeof address === 'string') {
            throw new Error('The shell has no listening port')
          }
          browser = spawnHeadlessChrome(chrome, profile, address.port)
          browser.once('error', fail)
          browser.once('exit', (code, signal) => {
            if (!reported) {
              fail(new Error(`The browser exited before reporting (${code ?? signal})`))
            }
          })
        } catch (error) {
          fail(error)
        }
      })
    })
  } finally {
    clearTimeout(deadline)
    const closed = new Promise<void>((finished) => server.close(() => finished()))
    server.closeAllConnections()
    await Promise.all([closed, stopBrowser(browser)])
    try {
      rmSync(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
    } catch (error: unknown) {
      process.stderr.write(`The browser profile was left at ${profile}: ${String(error)}\n`)
    }
  }
}

/**
 * Starts a loopback interactive EnterpriseOne JAS shell server serving `distDir` inside a
 * same-origin iframe at `/jde/e1pages/<page>/<entryFile>`.
 *
 * @public
 */
export async function startInteractiveE1Shell(options: E1ShellOptions): Promise<E1ShellServer> {
  const host = options.host ?? '127.0.0.1'
  const pagePath = `/jde/e1pages/${options.page}/`
  const shellHtml = renderE1ShellHtml({
    page: options.page,
    pagePath,
    entryFile: options.entryFile ?? CLASSIC_PAGE_ENTRY_FILE,
    userId: options.userId,
    environment: options.environment,
    scenario: options.scenario,
    fixturesJson: JSON.stringify(options.fixtures ?? {}),
  })

  const server = createServer((request, response) => {
    const path = requestPath(request)
    if (path === '/' || path === '/index.html') {
      response.writeHead(200, { 'Content-Type': 'text/html' }).end(shellHtml)
    } else if (path?.startsWith(pagePath)) {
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
    url: `http://${host.includes(':') ? `[${host}]` : host}:${actualPort}/`,
    port: actualPort,
    pagePath,
    close: () =>
      new Promise<void>((resolveClose, reject) =>
        server.close((error) => (error ? reject(error) : resolveClose())),
      ),
  }
}
