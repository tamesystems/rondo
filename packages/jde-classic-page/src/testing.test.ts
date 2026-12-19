import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Window, type HTMLSelectElement } from 'happy-dom'
import { afterEach, describe, expect, it } from 'vite-plus/test'

import {
  findChrome,
  renderE1ShellHtml,
  resolveStaticDistFile,
  startInteractiveE1Shell,
  type RenderE1ShellHtmlOptions,
} from './testing.ts'

describe('E1 Shell testing harness', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('starts a local E1 Shell server on port 0, serves shell + assets, blocks traversal, and closes cleanly', async () => {
    const distDir = mkdtempSync(join(tmpdir(), 'jde-e1-shell-dist-'))
    dirs.push(distDir)
    writeFileSync(join(distDir, 'home.html'), '<!doctype html><p>Hello Classic Page</p>')
    writeFileSync(join(distDir, 'app.js'), 'console.error("loaded")')

    const shell = await startInteractiveE1Shell({
      page: 'demo',
      distDir,
      port: 0,
      userId: 'TESTUSER',
      fixtures: { ORCH_PING: { jde__status: 'SUCCESS' } },
    })

    try {
      expect(shell.port).toBeGreaterThan(0)
      expect(shell.pagePath).toBe('/jde/e1pages/demo/')

      const rootRes = await fetch(shell.url)
      expect(rootRes.status).toBe(200)
      const rootHtml = await rootRes.text()
      expect(rootHtml).toContain('/jde/e1pages/demo/home.html')
      expect(rootHtml).toContain('TESTUSER')
      expect(rootHtml).toContain('ORCH_PING')

      const pageRes = await fetch(`${shell.url}jde/e1pages/demo/home.html`)
      expect(pageRes.status).toBe(200)
      expect(pageRes.headers.get('content-type')).toBe('text/html')
      expect(await pageRes.text()).toContain('Hello Classic Page')

      const jsRes = await fetch(`${shell.url}jde/e1pages/demo/app.js`)
      expect(jsRes.status).toBe(200)
      expect(jsRes.headers.get('content-type')).toBe('text/javascript')

      const escapedRes = await fetch(`${shell.url}jde/e1pages/demo/../../etc/passwd`)
      expect(escapedRes.status).toBe(404)

      const unknownRes = await fetch(`${shell.url}does-not-exist`)
      expect(unknownRes.status).toBe(404)
    } finally {
      await shell.close()
    }
  })

  it('blocks directory traversal in resolveStaticDistFile and honors CHROME_PATH in findChrome', () => {
    const distDir = mkdtempSync(join(tmpdir(), 'jde-e1-static-'))
    dirs.push(distDir)
    const homePath = join(distDir, 'home.html')
    writeFileSync(homePath, '<!doctype html>')

    expect(resolveStaticDistFile(distDir, 'home.html')?.contentType).toBe('text/html')
    expect(resolveStaticDistFile(distDir, '../etc/passwd')).toBeUndefined()
    expect(resolveStaticDistFile(distDir, 'missing.html')).toBeUndefined()

    expect(findChrome({ CHROME_PATH: homePath })).toBe(homePath)

    const pwRoot = mkdtempSync(join(tmpdir(), 'jde-pw-browsers-'))
    dirs.push(pwRoot)
    const olderChrome = join(pwRoot, 'chromium-1200', 'chrome-linux64', 'chrome')
    const newerChrome = join(pwRoot, 'chromium-1255', 'chrome-linux64', 'chrome')
    mkdirSync(join(pwRoot, 'chromium-1200', 'chrome-linux64'), { recursive: true })
    mkdirSync(join(pwRoot, 'chromium-1255', 'chrome-linux64'), { recursive: true })
    writeFileSync(olderChrome, '')
    writeFileSync(newerChrome, '')
    const discovered = findChrome({ PLAYWRIGHT_BROWSERS_PATH: pwRoot })
    expect(discovered).toBeDefined()
    if (discovered !== undefined && discovered.startsWith(pwRoot)) {
      expect(discovered).toBe(newerChrome)
    }
  })
})

describe('interactive shell HTML', () => {
  const page = { page: 'orders', pagePath: '/jde/e1pages/orders/' }
  const windows: Window[] = []

  type Reply = (json: string) => void

  function openShell(options: Partial<RenderE1ShellHtmlOptions>) {
    const window = new Window({
      settings: {
        enableJavaScriptEvaluation: true,
        suppressInsecureJavaScriptEnvironmentWarning: true,
        disableIframePageLoading: true,
      },
    })
    windows.push(window)
    window.document.write(renderE1ShellHtml({ ...page, ...options }))
    const host = window as Window & {
      AISProxy: {
        callService(input: object, service: string, reply: Reply): void
        callOrchestration(name: string, input: object, reply: Reply): void
      }
      getEnvironment(): string
      getUserInfo(): { userId: string; env: string }
    }
    return host
  }

  afterEach(async () => {
    for (const window of windows.splice(0)) {
      await window.happyDOM.close()
    }
  })

  it('returns invalid-token evidence for expired discovery and session text for orchestration', async () => {
    const host = openShell({ userId: 'OPERATOR1', environment: 'PY920', scenario: 'expired' })
    expect(host.document.querySelector('iframe')?.getAttribute('src')).toBe(
      '/jde/e1pages/orders/home.html',
    )
    expect(host.getUserInfo()).toMatchObject({ userId: 'OPERATOR1', env: 'PY920' })
    expect(host.document.querySelector('#scenario option[selected]')?.textContent).toBe(
      'Expired session (444)',
    )
    const selector = host.document.querySelector<HTMLSelectElement>('#scenario')!
    selector.value = 'expired'
    selector.dispatchEvent(new host.Event('change'))
    const orchestration = await new Promise<string>((reply) =>
      host.AISProxy.callOrchestration('PING', {}, reply),
    )
    expect(JSON.parse(orchestration)).toEqual({
      status: 'ERROR',
      message: 'JAS session is invalid or expired (444).',
    })
    const service = await new Promise<string>((reply) =>
      host.AISProxy.callService({}, '/discover.ais', reply),
    )
    expect(JSON.parse(service)).toEqual({ sysErrors: [{ TITLE: 'JAS_MSG317: Invalid Token' }] })
  })

  it.each([' ', '{', '[]', 'null', '42', '"text"'])(
    'rejects invalid fixture records before rendering (%j)',
    (fixturesJson) => {
      expect(() => renderE1ShellHtml({ ...page, fixturesJson })).toThrow()
    },
  )

  it('returns the own __proto__ fixture with its literal closing script text', async () => {
    const host = openShell({ fixturesJson: '{"__proto__":{"message":"</script>"}}' })
    const service = await new Promise<string>((reply) =>
      host.AISProxy.callService({}, '__proto__', reply),
    )
    expect(JSON.parse(service)).toEqual({ message: '</script>' })
  })

  it.each(['TEST920', 'TEST<&"920'])(
    'selects the requested environment %s for both identity methods',
    (environment) => {
      const host = openShell({ environment })
      expect(host.getEnvironment()).toBe(environment)
      expect(host.getUserInfo().env).toBe(environment)
    },
  )
})
