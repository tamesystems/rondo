import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CHECKER = path.join(ROOT, '.agents', 'skills', 'stately', 'scripts', 'stately-check.mjs')

function walkFiles(dir: string, predicate: (filePath: string) => boolean): string[] {
  if (!existsSync(dir)) {
    return []
  }
  const found: string[] = []
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist' || entry.startsWith('.')) {
      continue
    }
    const full = path.join(dir, entry)
    const stat = statSync(full)
    if (stat.isDirectory()) {
      found.push(...walkFiles(full, predicate))
    } else if (predicate(full)) {
      found.push(full)
    }
  }
  return found.sort()
}

function runChecker(args: string[]): string {
  return execFileSync(process.execPath, [CHECKER, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

function checkModelSources(): number {
  const files = [
    ...walkFiles(path.join(ROOT, 'apps'), (file) => file.endsWith('.model.test.ts')),
    ...walkFiles(path.join(ROOT, 'packages'), (file) => file.endsWith('.model.test.ts')),
  ]
  for (const file of files) {
    const relative = path.relative(ROOT, file)
    const output = runChecker(['check-source', relative])
    process.stdout.write(`${output}\n`)
  }
  return files.length
}

function checkProtocolModels(): number {
  const modelsDir = path.join(ROOT, 'docs', 'models')
  const models = walkFiles(
    modelsDir,
    (file) => file.endsWith('.json') && !file.endsWith('.rules.json'),
  )
  let checked = 0
  for (const model of models) {
    const rules = model.replace(/\.json$/, '.rules.json')
    if (!existsSync(rules)) {
      continue
    }
    const outDir = mkdtempSync(path.join(tmpdir(), 'e1-stately-check-'))
    try {
      const output = runChecker([
        'check',
        path.relative(ROOT, model),
        '--rules',
        path.relative(ROOT, rules),
        '--out',
        outDir,
        '--compact',
      ])
      const firstLine = output.split('\n')[0] ?? output
      process.stdout.write(`${path.relative(ROOT, model)}: ${firstLine}\n`)
      checked += 1
    } finally {
      rmSync(outDir, { recursive: true, force: true })
    }
  }
  return checked
}

if (!existsSync(CHECKER)) {
  throw new Error(`Stately checker not found at ${CHECKER}`)
}

const sourceCount = checkModelSources()
const protocolCount = checkProtocolModels()
process.stdout.write(
  `Statechart checks passed (${sourceCount} model test file(s), ${protocolCount} formal protocol model(s)).\n`,
)
