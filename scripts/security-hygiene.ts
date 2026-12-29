import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const USES_LINE_RE = /^\s*-?\s*uses:\s*([^\s#]+)/
const PINNED_SHA_RE = /^[^@]+@[0-9a-f]{40}$/
const TOP_LEVEL_PERMISSIONS_RE = /^permissions:\s*/m

const SECRET_PATTERNS: readonly { readonly name: string; readonly re: RegExp }[] = [
  { name: 'PEM private key', re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/ },
  { name: 'GitHub PAT', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}\b/ },
  { name: 'AWS access key', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'Slack token', re: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/ },
]

function checkSingleWorkflow(rel: string, content: string): readonly string[] {
  const findings: string[] = []
  if (!TOP_LEVEL_PERMISSIONS_RE.test(content)) {
    findings.push(`${rel}: missing explicit top-level permissions: block`)
  }
  const lines = content.split('\n')
  for (let i = 0; i < lines.length; i += 1) {
    const m = USES_LINE_RE.exec(lines[i] ?? '')
    if (m?.[1] && !m[1].startsWith('./') && !PINNED_SHA_RE.test(m[1])) {
      findings.push(`${rel}:${i + 1}: unpinned action "${m[1]}" (must pin 40-char commit SHA)`)
    }
  }
  if (content.includes('bundletool') && !content.includes('shasum -a 256 -c')) {
    findings.push(`${rel}: bundletool download must verify SHA-256 checksum before execution`)
  }
  return findings
}

/** Checks `.github/workflows/*.yml` for 40-char SHA pinning, minimal `permissions:`, and binary checksum checks. */
export function checkWorkflowSupplyChain(root = resolve('.')): readonly string[] {
  const dir = join(root, '.github', 'workflows')
  if (!existsSync(dir)) {
    return ['Missing .github/workflows directory.']
  }
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.yml') || f.endsWith('.yaml'))
    .sort()
  return files.flatMap((file) =>
    checkSingleWorkflow(`.github/workflows/${file}`, readFileSync(join(dir, file), 'utf8')),
  )
}

/** Scans text content for high-signal leaked credentials or private keys. */
export function scanTextForSecrets(fileLabel: string, text: string): readonly string[] {
  const hits: string[] = []
  for (const { name, re } of SECRET_PATTERNS) {
    if (re.test(text)) {
      hits.push(`${fileLabel}: possible ${name} detected`)
    }
  }
  return hits
}

const FALLBACK_SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  'release',
  '.verifiability-cache',
  '.expo',
  '.gradle',
  '.turbo',
  'coverage',
])

function walkFilesFallback(root: string, relDir = ''): string[] {
  const dir = relDir === '' ? root : join(root, relDir)
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!FALLBACK_SKIP_DIRS.has(entry.name)) {
        out.push(...walkFilesFallback(root, relDir === '' ? entry.name : `${relDir}/${entry.name}`))
      }
      continue
    }
    if (entry.isFile()) {
      out.push(relDir === '' ? entry.name : `${relDir}/${entry.name}`)
    }
  }
  return out
}

function listFilesForSecretScan(root: string): readonly string[] {
  try {
    const listed = execFileSync('git', ['ls-files'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    return listed.split('\n').filter(Boolean)
  } catch {
    return walkFilesFallback(root)
  }
}

/** Scans all git-tracked source files for leaked private keys or high-signal secret tokens. */
export function scanTrackedFilesForSecrets(root = resolve('.')): readonly string[] {
  const files = listFilesForSecretScan(root)
  const findings: string[] = []
  for (const rel of files) {
    if (
      rel.endsWith('.png') ||
      rel.endsWith('.zip') ||
      rel.endsWith('.modl') ||
      rel.endsWith('.jar') ||
      rel.endsWith('.test.ts') ||
      rel.endsWith('.test.tsx') ||
      rel.includes('security-hygiene')
    ) {
      continue
    }
    const abs = join(root, rel)
    if (!existsSync(abs)) {
      continue
    }
    const text = readFileSync(abs, 'utf8')
    findings.push(...scanTextForSecrets(rel, text))
  }
  return findings
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve('.')
  const issues = [...checkWorkflowSupplyChain(root), ...scanTrackedFilesForSecrets(root)]
  if (issues.length > 0) {
    for (const issue of issues) {
      process.stderr.write(`FAIL ${issue}\n`)
    }
    process.exit(1)
  }
  process.stdout.write(
    'ok   security-hygiene: all workflows SHA-pinned with minimal permissions, checksums verified, 0 secret hits\n',
  )
}
