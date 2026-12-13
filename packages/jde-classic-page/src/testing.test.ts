import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vite-plus/test'

import {
  findChrome,
  renderE1ShellHtml,
  resolveStaticDistFile,
  startInteractiveE1Shell,
} from './testing.ts'

describe('E1 Shell testing harness', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('renders an EnterpriseOne JAS shell HTML document with scenario and host globals', () => {
    const html = renderE1ShellHtml({
      page: 'orders',
      pagePath: '/jde/e1pages/orders/',
      userId: 'OPERATOR1',
      environment: 'PY920',
      scenario: 'expired',
    })
    expect(html).toContain('/jde/e1pages/orders/home.html')
    expect(html).toContain('window.AISProxy = realProxy')
    expect(html).toContain('callService(input, service, reply, version)')
    expect(html).toContain('window.getUserInfo = () =>')
    expect(html).toContain('OPERATOR1')
    expect(html).toContain('<option value="PY920" selected>PY920</option>')
    expect(html).toContain('<option value="expired" selected>Expired session (444)</option>')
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
  })
})
