import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vite-plus/test'

import { renderInteractiveE1Shell, startInteractiveE1Shell } from './e1-shell.ts'

describe('E1 Shell iframe harness', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('renders an EnterpriseOne shell pointing at the page under /jde/e1pages/<page>/home.html', () => {
    const html = renderInteractiveE1Shell({
      page: 'stacks',
      pagePath: '/jde/e1pages/stacks/',
      userId: 'OPERATOR1',
    })
    expect(html).toContain('/jde/e1pages/stacks/home.html')
    expect(html).toContain('window.AISProxy = realProxy')
    expect(html).toContain('callService(input, service, reply, version)')
    expect(html).toContain('window.getUserInfo = () =>')
    expect(html).toContain('OPERATOR1')
  })

  it('serves the interactive shell and static page assets while blocking path traversal', async () => {
    const distDir = mkdtempSync(join(tmpdir(), 'e1-shell-dist-'))
    dirs.push(distDir)
    writeFileSync(join(distDir, 'home.html'), '<!doctype html><p>Hello E1</p>')

    const shell = await startInteractiveE1Shell({ page: 'demo', distDir, port: 0 })
    try {
      const rootRes = await fetch(shell.url)
      expect(rootRes.status).toBe(200)
      expect(await rootRes.text()).toContain('/jde/e1pages/demo/home.html')

      const pageRes = await fetch(`${shell.url}jde/e1pages/demo/home.html`)
      expect(pageRes.status).toBe(200)
      expect(pageRes.headers.get('content-type')).toBe('text/html')
      expect(await pageRes.text()).toContain('Hello E1')

      const escapedRes = await fetch(`${shell.url}jde/e1pages/demo/../../etc/passwd`)
      expect(escapedRes.status).toBe(404)
    } finally {
      await shell.close()
    }
  })
})
