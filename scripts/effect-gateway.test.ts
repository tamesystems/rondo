import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { afterEach, describe, expect, it } from 'vite-plus/test'

import { checkEffectGateway, findEffectTransportFindings } from './effect-gateway.ts'

const tempDirs: string[] = []

function makeTempWorkspace(): string {
  const dir = mkdtempSync(join(tmpdir(), 'e1-pages-effect-gateway-'))
  tempDirs.push(dir)
  return dir
}

function writeRel(root: string, relPath: string, content: string): void {
  const abs = join(root, relPath)
  mkdirSync(join(abs, '..'), { recursive: true })
  writeFileSync(abs, content, 'utf8')
}

function writeAllowlist(root: string, entries: readonly unknown[]): void {
  writeRel(
    root,
    'docs/verifiability/effect-gateway-allowlist.json',
    `${JSON.stringify({ version: 1, entries }, null, 2)}\n`,
  )
}

const TAG_BYPASS = `export async function newBypass(bridge: { writeTag(key: string, value: unknown): Promise<void> }): Promise<void> {
  await bridge.writeTag('ack', true)
}
`

const TAG_REFERENCE_BYPASS = `export function getWriter(bridge: { writeTag(key: string, value: unknown): Promise<void> }) {
  const write = bridge.writeTag
  return write
}
`

const GATEWAY_SOURCE = `export async function executeIntent(attempt: { client: { invoke(name: string, payload: unknown): Promise<unknown> } }): Promise<unknown> {
  return attempt.client.invoke('ORCH_WRITE', {})
}
`

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('R10.1 effect gateway ratchet', () => {
  it('keeps every effect transport in the repository inside the gateway or the explicit shrinking allowlist', () => {
    expect(checkEffectGateway()).toEqual([])
  })

  it('catches a synthetic new bypass outside the gateway while allowing gateway transport calls', () => {
    const root = makeTempWorkspace()
    writeRel(root, 'packages/rondo-stacks/src/durable-write-capability.ts', GATEWAY_SOURCE)
    writeRel(root, 'apps/studio/app/stacks/NewBypass.tsx', TAG_BYPASS)
    writeAllowlist(root, [])

    const findings = findEffectTransportFindings(root)
    expect(findings).toHaveLength(1)
    expect(findings[0]).toMatchObject({
      file: 'apps/studio/app/stacks/NewBypass.tsx',
      symbol: 'writeTag',
      locator: 'newBypass',
      kind: 'call',
    })

    const failures = checkEffectGateway({ rootDir: root })
    expect(failures).toHaveLength(1)
    expect(failures[0]).toContain('unallowlisted effect transport writeTag in newBypass')
  })

  it('catches a transport reference used as a value, not only a direct call', () => {
    const root = makeTempWorkspace()
    writeRel(root, 'apps/studio/app/stacks/ReferenceBypass.tsx', TAG_REFERENCE_BYPASS)
    writeAllowlist(root, [])

    const findings = findEffectTransportFindings(root)
    expect(findings).toHaveLength(1)
    expect(findings[0]).toMatchObject({
      file: 'apps/studio/app/stacks/ReferenceBypass.tsx',
      symbol: 'writeTag',
      locator: 'getWriter',
      kind: 'reference',
    })
    expect(checkEffectGateway({ rootDir: root })[0]).toContain(
      'unallowlisted effect transport writeTag in getWriter',
    )
  })

  it('fails on a stale allowlist entry whose bypass no longer exists in code', () => {
    const root = makeTempWorkspace()
    writeRel(
      root,
      'apps/studio/app/stacks/Clean.tsx',
      'export function clean(): number { return 1 }\n',
    )
    writeAllowlist(root, [
      {
        file: 'apps/studio/app/stacks/Clean.tsx',
        symbol: 'writeTag',
        locator: 'removedWrite',
        r9: 'new',
        reason: 'stale negative control',
      },
    ])

    const failures = checkEffectGateway({ rootDir: root })
    expect(failures).toHaveLength(1)
    expect(failures[0]).toContain(
      'stale allowlist entry apps/studio/app/stacks/Clean.tsx writeTag@removedWrite',
    )
  })

  it('passes when an existing bypass matches the allowlist exactly (positive control)', () => {
    const root = makeTempWorkspace()
    writeRel(root, 'apps/studio/app/stacks/NewBypass.tsx', TAG_BYPASS)
    writeAllowlist(root, [
      {
        file: 'apps/studio/app/stacks/NewBypass.tsx',
        symbol: 'writeTag',
        locator: 'newBypass',
        r9: 'new',
        reason: 'fixture positive control',
      },
    ])

    expect(checkEffectGateway({ rootDir: root })).toEqual([])
  })

  it('exits nonzero from the verify CLI on a new bypass and on a stale allowlist entry', () => {
    const script = resolve(import.meta.dirname, 'effect-gateway.ts')

    const newBypassRoot = makeTempWorkspace()
    writeRel(newBypassRoot, 'apps/studio/app/stacks/NewBypass.tsx', TAG_BYPASS)
    writeAllowlist(newBypassRoot, [])
    const newBypassRun = spawnSync(process.execPath, [script], {
      cwd: newBypassRoot,
      encoding: 'utf8',
    })
    expect(newBypassRun.status).toBe(1)
    expect(newBypassRun.stderr).toContain('unallowlisted effect transport writeTag in newBypass')

    const staleRoot = makeTempWorkspace()
    writeRel(
      staleRoot,
      'apps/studio/app/stacks/Clean.tsx',
      'export function clean(): number { return 1 }\n',
    )
    writeAllowlist(staleRoot, [
      {
        file: 'apps/studio/app/stacks/Clean.tsx',
        symbol: 'writeTag',
        locator: 'removedWrite',
        r9: 'new',
        reason: 'stale CLI negative control',
      },
    ])
    const staleRun = spawnSync(process.execPath, [script], {
      cwd: staleRoot,
      encoding: 'utf8',
    })
    expect(staleRun.status).toBe(1)
    expect(staleRun.stderr).toContain(
      'stale allowlist entry apps/studio/app/stacks/Clean.tsx writeTag@removedWrite',
    )

    const cleanRoot = makeTempWorkspace()
    writeRel(
      cleanRoot,
      'apps/studio/app/stacks/Clean.tsx',
      'export function clean(): number { return 1 }\n',
    )
    writeAllowlist(cleanRoot, [])
    const cleanRun = spawnSync(process.execPath, [script], {
      cwd: cleanRoot,
      encoding: 'utf8',
    })
    expect(cleanRun.status).toBe(0)
    expect(cleanRun.stdout).toContain('ok  ')
  })

  it('GC-2.2: catches dispatchWorkflowAction, destructured aliases, and spoofed wrapper names outside transport modules', () => {
    const root = makeTempWorkspace()
    writeRel(
      root,
      'apps/studio/app/stacks/SpoofedBypass.tsx',
      `export function invoke(client: any) { return client.invoke('ORCH_X', {}) }
export function aliasBypass(client: any) { const { invoke: run } = client; return run('ORCH_X', {}) }
export function workflowBypass(wf: any) { return wf.dispatchWorkflowAction({}) }
`,
    )
    writeAllowlist(root, [])
    const failures = checkEffectGateway({ rootDir: root })
    expect(failures.some((f) => f.includes('invoke in invoke'))).toBe(true)
    expect(failures.some((f) => f.includes('invoke in aliasBypass'))).toBe(true)
    expect(failures.some((f) => f.includes('dispatchWorkflowAction in workflowBypass'))).toBe(true)
  })

  it('GC-9.1: catches unallowlisted effect transport bypasses inside scripts/', () => {
    const root = makeTempWorkspace()
    writeRel(
      root,
      'scripts/live-bypass.ts',
      `export async function runLive(client: { saveUdo(payload: unknown): Promise<unknown> }) {
  return client.saveUdo({ name: 'ORCH_LIVE' })
}
`,
    )
    writeAllowlist(root, [])
    const failures = checkEffectGateway({ rootDir: root })
    expect(failures).toHaveLength(1)
    expect(failures[0]).toContain(
      'scripts/live-bypass.ts:2: unallowlisted effect transport saveUdo in runLive',
    )
  })
})
