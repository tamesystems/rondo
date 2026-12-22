import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { startInteractiveE1Shell } from '../packages/rondo-packager/src/testing.ts'

// Interactive local EnterpriseOne JAS Shell for manually testing any built Classic Page inside a
// real same-origin iframe (`top.AISProxy.callOrchestration` + `top.getUserId`).
// Usage: pnpm e1:shell [page] [--port=4190]

function loadFixtures(page: string): Record<string, unknown> {
  const dir = resolve('fixtures', 'jde')
  if (!existsSync(dir)) {
    return {}
  }
  const fixtures: Record<string, unknown> = {}
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) {
      continue
    }
    try {
      const parsed = JSON.parse(readFileSync(join(dir, entry.name), 'utf8')) as {
        page?: string
        orchestration?: string
        expected?: string
        response?: unknown
      }
      if (parsed.page === page && parsed.expected === 'success' && parsed.orchestration) {
        fixtures[parsed.orchestration] = parsed.response
      }
    } catch {
      // Ignore unreadable fixture files in interactive dev mode.
    }
  }
  return fixtures
}

const args = process.argv.slice(2)
const page = args.find((arg) => !arg.startsWith('--')) ?? 'studio'
const portFlag = args.find((arg) => arg.startsWith('--port='))?.slice('--port='.length)
const port = portFlag === undefined ? 4190 : Number(portFlag)
const distDir = resolve('apps', page, 'dist')

if (!existsSync(join(distDir, 'home.html'))) {
  process.stderr.write(
    `No built page at apps/${page}/dist/home.html. Run: pnpm --filter @tamesystems/rondo-${page} build\n`,
  )
  process.exit(1)
}

const shell = await startInteractiveE1Shell({
  page,
  distDir,
  port,
  fixtures: loadFixtures(page),
})

process.stdout.write(`EnterpriseOne Shell for "${page}" listening at ${shell.url}\n`)
process.stdout.write(`Serving apps/${page}/dist at /jde/e1pages/${page}/home.html\n`)

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void shell.close().then(() => process.exit(0))
  })
}
