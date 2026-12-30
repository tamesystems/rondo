import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import * as fc from 'fast-check'
import { afterEach, describe, expect, it } from 'vite-plus/test'

import {
  buildIgnitionMaterialIssueStack,
  buildIgnitionScrapReportingStack,
  buildIgnitionWoCompletionStack,
} from '../apps/studio/app/stacks/ignition-templates.ts'
import { AttemptConflictError } from '../packages/durable-effects/src/index.ts'
import { createNodeSqliteJournalStore } from '../packages/durable-effects/src/node-sqlite.ts'
import { OutcomeUnknownError } from '../packages/jde-ais/src/index.ts'
import {
  bakeIgnitionProjectBrowserZip,
  buildIgnitionProjectFiles,
  pushIgnitionProjectToGateway,
  type IgnitionProjectOptions,
} from '../packages/rondo-packager/src/ignition-project.ts'
import {
  compileIgnitionProjectPushIntent,
  hasLintErrors,
  lintStackSpec,
  runStudioDurableIntent,
} from '../packages/rondo-stacks/src/core.ts'

import { parseBakeArgs } from './bake-stack.ts'
import { ejectStack, parseEjectArgs } from './eject-stack.ts'
import { bakeIgnitionStackProject } from './ignition-generators.ts'

const tempDirs: string[] = []

const HOOKS_PATH = 'ignition/script-python/e1_stacks/hooks/code.py'
const SAFETY_PATH = 'ignition/script-python/e1_stacks/safety/code.py'
const VIEW_PATH = 'com.inductiveautomation.perspective/views/E1Stacks/fixture/view.json'
const GOLDEN_DIR = join(import.meta.dirname, '../fixtures/ignition-golden')

function fixtureOptions({
  title = 'Line 1 — Completion',
  label = 'Complete "work order"',
  orchestration = 'Compléter 😀',
  tagPath = '[default]Ligne/État',
} = {}): IgnitionProjectOptions {
  return {
    version: '1.2.0',
    projectName: 'Line1_Completion',
    spec: {
      version: 1,
      meta: { id: 'fixture', title },
      orchestrations: { complete: { name: orchestration, mode: 'mutation' } },
      tags: {
        ready: { label: 'Ready', mode: 'read', defaultPath: tagPath },
        fallback: { label: 'Interlock', mode: 'read' },
        optional: { label: 'Optional', mode: 'read', requireGoodQuality: false },
        output: { label: 'Output', mode: 'write' },
      },
      cards: [
        {
          blocks: [
            {
              kind: 'form',
              id: 'completion',
              fields: [],
              actions: [
                {
                  id: 'complete',
                  label,
                  actions: [{ type: 'callOrchestration', binding: 'complete' }],
                },
                { id: 'check', label: 'Check readiness', actions: [] },
              ],
            },
          ],
        },
      ],
    },
  }
}

const INSPECT_JYTHON = String.raw`
import ast
import json
import sys
from types import SimpleNamespace

data = json.load(sys.stdin)
for path, source in data["modules"]:
    ast.parse(source.encode("utf-8"), filename=path)

calls = []
def record_mutation(_url, name, _payload, paths):
    calls.append(["mutation", name, paths])
def record_check(paths):
    calls.append(["check", paths])

for path, script in data["events"]:
    tree = ast.parse("def runAction(self, event):\n" + script, filename=path)
    if data["evaluate"]:
        # Python 3 treats bare literals as Unicode. Jython 2.7 requires the u prefix.
        # Encoding also rejects surrogate-pair escapes in place of a single code point.
        script.encode("ascii")
        for node in ast.walk(tree):
            if isinstance(node, ast.Constant) and isinstance(node.value, str) and node.value not in ("aisBaseUrl", ""):
                assert node.kind == "u", "Expected a Python 2 Unicode literal: " + repr(node.value)
                node.value.encode("utf-8")
        scope = {"e1_stacks": SimpleNamespace(safety=SimpleNamespace(
            invoke_safe_mutation=record_mutation, check_required_tags_good=record_check))}
        exec(compile(tree, path, "exec"), scope)
        scope["runAction"](SimpleNamespace(view=SimpleNamespace(custom={})), None)

print(json.dumps(calls))
`

function getInlineScripts(value: unknown, path = 'view.json'): [string, string][] {
  if (typeof value !== 'object' || value === null) {
    return []
  }
  return Object.entries(value).flatMap(([key, child]: [string, unknown]) => {
    const childPath = `${path}.${key}`
    if (
      key === 'config' &&
      child &&
      typeof child === 'object' &&
      'script' in child &&
      typeof child.script === 'string'
    ) {
      return [[`${childPath}.script`, child.script]]
    }
    return getInlineScripts(child, childPath)
  })
}

function inspectJython(projects: readonly Readonly<Record<string, string>>[], evaluate = false) {
  const files = projects.flatMap((project) => Object.entries(project))
  const modules = files.filter(([path]) => path.endsWith('.py'))
  const events = files.flatMap(([path, source]) =>
    path.endsWith('/view.json') ? getInlineScripts(JSON.parse(source), path) : [],
  )
  const python = process.platform === 'win32' ? 'python' : 'python3'
  const run = spawnSync(python, ['-c', INSPECT_JYTHON], {
    input: JSON.stringify({ modules, events, evaluate }),
    encoding: 'utf8',
    timeout: 5000,
  })
  if (run.error) {
    throw run.error
  }
  return run
}

describe('R13.A4 generated Ignition files', () => {
  it('parses every generated Jython module and inline event and rejects invalid syntax', () => {
    const baked = buildIgnitionProjectFiles(fixtureOptions())
    const native = buildIgnitionProjectFiles({ ...fixtureOptions(), nativePerspectiveOnly: true })
    expect(baked[HOOKS_PATH]).toBeDefined()
    expect(native[SAFETY_PATH]).toBeDefined()
    expect(getInlineScripts(JSON.parse(baked[VIEW_PATH]!))).toHaveLength(3)
    expect(getInlineScripts(JSON.parse(native[VIEW_PATH]!))).toHaveLength(2)
    const valid = inspectJython([baked, native])
    expect(valid.stderr).toBe('')
    expect(valid.status).toBe(0)

    const invalid = inspectJython([
      { ...native, [SAFETY_PATH]: native[SAFETY_PATH] + '\ndef ):\n' },
    ])
    expect(invalid.status).toBe(1)
    expect(invalid.stderr).toContain(SAFETY_PATH)
    expect(invalid.stderr).toContain('SyntaxError')

    const invalidView = native[VIEW_PATH]!.replace(
      'invoke_safe_mutation(a,',
      'invoke_safe_mutation(,',
    )
    expect(invalidView).not.toBe(native[VIEW_PATH])
    const invalidEvent = inspectJython([{ ...native, [VIEW_PATH]: invalidView }])
    expect(invalidEvent.status).toBe(1)
    expect(invalidEvent.stderr).toContain('onActionPerformed.config.script')
    expect(invalidEvent.stderr).toContain('SyntaxError')
  })

  it('matches the committed Ignition project, hooks, safety and view golden files', async () => {
    const baked = buildIgnitionProjectFiles(fixtureOptions())
    const native = buildIgnitionProjectFiles({ ...fixtureOptions(), nativePerspectiveOnly: true })
    await expect(native['project.json']).toMatchFileSnapshot(join(GOLDEN_DIR, 'project.json'))
    await expect(baked[HOOKS_PATH]).toMatchFileSnapshot(join(GOLDEN_DIR, 'hooks/code.py'))
    await expect(native[SAFETY_PATH]).toMatchFileSnapshot(join(GOLDEN_DIR, 'safety/code.py'))
    await expect(baked[VIEW_PATH]).toMatchFileSnapshot(join(GOLDEN_DIR, 'baked/view.json'))
    await expect(native[VIEW_PATH]).toMatchFileSnapshot(join(GOLDEN_DIR, 'native/view.json'))
  })

  it('round-trips generated view text and Jython orchestration arguments under Unicode escaping', async () => {
    const special = [
      '"',
      "'",
      '"""',
      "'''",
      '\\',
      '\\u00e9',
      '\\U0001f600',
      '\n',
      '\r',
      '\t',
      '\x00',
      '\x1f',
      'é',
      '😀',
      '\u2028',
    ]
    const text = fc
      .array(fc.oneof(fc.constantFrom(...special), fc.string({ unit: 'binary', maxLength: 5 })), {
        minLength: 1,
        maxLength: 10,
      })
      .map((parts) => parts.join(''))

    const batch = fc.array(fc.tuple(text, text, text, text), { minLength: 8, maxLength: 8 })
    const sample = special.join('')
    await fc.assert(
      fc.property(batch, (cases) => {
        const expectedCalls: unknown[] = []
        const projects = cases.map(([title, label, name, path]) => {
          const orchestration = 'Run' + name
          const tagPath = '[default]Line/' + path
          const files = buildIgnitionProjectFiles({
            ...fixtureOptions({ title, label, orchestration, tagPath }),
            nativePerspectiveOnly: true,
          })
          const view = JSON.parse(files[VIEW_PATH]!) as {
            root: {
              children: { props: { text?: string }; children?: { props: { text: string } }[] }[]
            }
          }
          expect(view.root.children[0]?.props.text).toBe(title)
          expect(view.root.children[1]?.children?.[0]?.props.text).toBe(label)
          const paths = [tagPath, '[default]E1Stacks/fixture/fallback']
          expectedCalls.push(['mutation', orchestration, paths], ['check', paths])
          return files
        })

        const evaluated = inspectJython(projects, true)
        expect(evaluated.status, evaluated.stderr).toBe(0)
        const calls: unknown = JSON.parse(evaluated.stdout)
        expect(calls).toEqual(expectedCalls)
      }),
      {
        seed: 1304,
        numRuns: 12,
        examples: [[[[sample, sample, sample, sample + ' ']]]],
      },
    )
  })
})

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('Ignition Perspective Phase I-4: MES templates, Mode B bake & Level 5 eject', () => {
  it('ships 3 lint-clean MES templates targeting ignition', () => {
    const existing = new Set<string>()
    const templates = [
      buildIgnitionWoCompletionStack(existing),
      buildIgnitionScrapReportingStack(existing),
      buildIgnitionMaterialIssueStack(existing),
    ]
    for (const spec of templates) {
      const findings = lintStackSpec(spec)
      expect(hasLintErrors(findings)).toBe(false)
      expect(findings.filter((f) => f.code.startsWith('IGNITION_'))).toEqual([])
      expect(spec.meta.targets).toEqual(['ignition'])
    }
  })

  it('generates valid Ignition 8.3 Mode B Perspective project files & pre-wired tag bindings', () => {
    const spec = buildIgnitionWoCompletionStack(new Set())
    const files = buildIgnitionProjectFiles({
      spec,
      version: '1.2.0',
      projectName: 'Plant1_MES',
      connectionProfile: 'jde-prod',
      pageRoute: '/e1/wo-complete',
    })

    expect(files['project.json']).toBeDefined()
    const projectJson = JSON.parse(files['project.json'] ?? '{}') as { title?: string }
    expect(projectJson.title).toBe('Plant1_MES')

    const viewPath = `com.inductiveautomation.perspective/views/E1Stacks/${spec.meta.id}/view.json`
    const resourcePath = `com.inductiveautomation.perspective/views/E1Stacks/${spec.meta.id}/resource.json`
    expect(files[viewPath]).toBeDefined()
    expect(files[resourcePath]).toBeDefined()

    const view = JSON.parse(files[viewPath] ?? '{}') as {
      root: {
        children: {
          type: string
          props: { connectionProfile: string; mode: string }
          propConfig: Record<string, unknown>
        }[]
      }
    }
    const player = view.root.children[0]!
    expect(player.type).toBe('e1.stacks.player')
    expect(player.props.mode).toBe('baked')
    expect(player.props.connectionProfile).toBe('jde-prod')
    expect(player.propConfig['props.tagInputs.scaleWeight.value']).toBeDefined()
    expect(player.propConfig['props.tagInputs.scaleWeight.quality']).toBeDefined()
    expect(files['ignition/script-python/e1_stacks/hooks/code.py']).toContain(
      'handle_mutation_unconfirmed',
    )
  })

  it('bakes Mode B .zip archives and Mode A Launcher .zip archives cleanly', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'e1-ign-bake-'))
    tempDirs.push(dir)
    const spec = buildIgnitionWoCompletionStack(new Set())
    const outZip = join(dir, 'wo-completion.zip')

    const baked = await bakeIgnitionStackProject({
      spec,
      outputPath: outZip,
      version: '1.2.0',
      connectionProfile: 'plant-dv',
    })
    expect(existsSync(baked.outputPath)).toBe(true)
    expect(baked.byteLength).toBeGreaterThan(200)
    expect(baked.files).toContain('project.json')
    expect(baked.files).toContain('com.inductiveautomation.perspective/page-config/config.json')
    // Verify PK zip magic header
    const bytes = readFileSync(baked.outputPath)
    expect(bytes[0]).toBe(0x50)
    expect(bytes[1]).toBe(0x4b)

    const launcher = await bakeIgnitionProjectBrowserZip({
      spec,
      version: '1.2.0',
      mode: 'catalog',
      projectName: 'E1Stacks_Launcher',
    })
    expect(launcher.filename).toContain('e1-stacks-launcher-ignition-')
    expect(launcher.files).toContain(
      'com.inductiveautomation.perspective/views/E1Stacks/Launcher/view.json',
    )
  })

  it('ejects a Level 5 Git-ready Ignition 8.3 project directory under projects/<slug>/', () => {
    const dir = mkdtempSync(join(tmpdir(), 'e1-ign-eject-'))
    tempDirs.push(dir)
    const spec = buildIgnitionScrapReportingStack(new Set())

    const written = ejectStack({
      root: dir,
      slug: 'line1-scrap',
      spec,
      target: 'ignition',
      ignitionProfile: 'plant-py',
    })
    expect(written).toContain('projects/line1-scrap/project.json')
    expect(written).toContain('projects/line1-scrap/push-to-gateway.mjs')
    expect(existsSync(join(dir, 'projects/line1-scrap/project.json'))).toBe(true)
  })

  it('parses --target=ignition flags in bake-stack and eject-stack CLI parsers', () => {
    const bakeParsed = parseBakeArgs([
      'handheld-transfer',
      '--target=ignition',
      '--project=PlantFloor',
      '--profile=jde-py',
      '--mode=baked',
    ])
    expect(typeof bakeParsed).toBe('object')
    if (typeof bakeParsed === 'object') {
      expect(bakeParsed.target).toBe('ignition')
      expect(bakeParsed.ignitionProject).toBe('PlantFloor')
      expect(bakeParsed.ignitionProfile).toBe('jde-py')
    }

    const ejectParsed = parseEjectArgs([
      'handheld-transfer',
      'line1-mes',
      '--target=ignition',
      '--profile=jde-pd',
    ])
    expect(typeof ejectParsed).toBe('object')
    if (typeof ejectParsed === 'object') {
      expect(ejectParsed.target).toBe('ignition')
      expect(ejectParsed.ignitionProfile).toBe('jde-pd')
    }
  })

  it('compiles zero-.modl --native-perspective-only views with Jython safety library and pushes via Ignition 8.3 REST API', async () => {
    const spec = buildIgnitionWoCompletionStack(new Set())
    const nativeFiles = buildIgnitionProjectFiles({
      spec,
      version: '1.3.0',
      nativePerspectiveOnly: true,
    })
    const viewPath = `com.inductiveautomation.perspective/views/E1Stacks/${spec.meta.id}/view.json`
    const viewJson = nativeFiles[viewPath] ?? ''
    expect(viewJson).toContain('ia.container.flex')
    expect(viewJson).not.toContain('e1.stacks.player')
    expect(nativeFiles['ignition/script-python/e1_stacks/safety/code.py']).toContain(
      'def classify_jde_outcome',
    )
    expect(nativeFiles['ignition/script-python/e1_stacks/safety/code.py']).toContain(
      'def check_required_tags_good',
    )

    const bakeFlags = parseBakeArgs([
      'handheld-transfer',
      '--target=ignition',
      '--native-perspective-only',
      '--gateway-url=https://ignition.plant.example:8043',
    ])
    expect(typeof bakeFlags).toBe('object')
    if (typeof bakeFlags === 'object') {
      expect(bakeFlags.nativePerspectiveOnly).toBe(true)
      expect(bakeFlags.ignitionGatewayUrl).toBe('https://ignition.plant.example:8043')
    }

    const calls: { url: string; method: string; token: string | null }[] = []
    const fakeFetch: typeof globalThis.fetch = async (input, init) => {
      let url: string
      if (typeof input === 'string') {
        url = input
      } else {
        url = input instanceof URL ? input.href : input.url
      }
      const hdrs = new Headers(init?.headers)
      calls.push({ url, method: init?.method ?? 'GET', token: hdrs.get('X-Ignition-API-Token') })
      if ((init?.method ?? 'GET') === 'GET') {
        return new Response(JSON.stringify({ name: 'Plant1_MES' }), { status: 200 })
      }
      return new Response('{}', { status: 200 })
    }
    const pushed = await pushIgnitionProjectToGateway({
      gatewayUrl: 'https://ignition.plant.example:8043/',
      apiToken: 'ign-rbac-secret',
      projectName: 'Plant1_MES',
      zipBytes: new Uint8Array([0x50, 0x4b, 0x03, 0x04]),
      fetch: fakeFetch,
    })
    expect(pushed.statusCode).toBe(200)
    expect(pushed.verifiedReadback).toBe(true)
    expect(calls).toEqual([
      {
        url: 'https://ignition.plant.example:8043/data/api/v1/projects/import/Plant1_MES',
        method: 'POST',
        token: 'ign-rbac-secret',
      },
      {
        url: 'https://ignition.plant.example:8043/data/api/v1/projects/find/Plant1_MES',
        method: 'GET',
        token: 'ign-rbac-secret',
      },
    ])

    // GC-2.2: HTTP 200 with error body or failed readback must fail closed
    await expect(
      pushIgnitionProjectToGateway({
        gatewayUrl: 'https://ignition.plant.example:8043/',
        apiToken: 'ign-rbac-secret',
        projectName: 'Plant1_MES',
        zipBytes: new Uint8Array([1, 2]),
        fetch: async () =>
          new Response(JSON.stringify({ error: 'Import rejected' }), { status: 200 }),
      }),
    ).rejects.toThrow(/Import rejected/i)

    await expect(
      pushIgnitionProjectToGateway({
        gatewayUrl: 'https://ignition.plant.example:8043/',
        apiToken: 'ign-rbac-secret',
        projectName: 'Plant1_MES',
        zipBytes: new Uint8Array([1, 2]),
        fetch: async (_input, init) =>
          (init?.method ?? 'GET') === 'POST'
            ? new Response('{}', { status: 200 })
            : new Response('Not Found', { status: 404 }),
      }),
    ).rejects.toThrow(/readback verification/i)

    await expect(
      pushIgnitionProjectToGateway({
        gatewayUrl: 'http://insecure.plant.example:8088',
        apiToken: 'tok',
        projectName: 'Plant1_MES',
        zipBytes: new Uint8Array([1, 2]),
        fetch: fakeFetch,
      }),
    ).rejects.toThrow(/https/i)
  })

  it('routes bakeIgnitionStackProject gateway pushes through the durable SQLite claiming gateway without persisting secrets', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'e1-ign-durable-push-'))
    tempDirs.push(dir)
    const spec = buildIgnitionWoCompletionStack(new Set())
    const outputPath = join(dir, 'wo-complete.zip')
    const secretToken = 'ign-rbac-ultra-secret-9988'
    let postCount = 0

    // 1. Confirmed push succeeds and settles cleanly via the persistent SQLite journal.
    const okResult = await bakeIgnitionStackProject({
      spec,
      outputPath,
      version: '0.4.0',
      projectName: 'Plant1_Durable',
      gatewayUrl: 'https://ignition.plant.example:8043/',
      gatewayApiToken: secretToken,
      fetch: async (_input, init) => {
        if ((init?.method ?? 'GET') === 'POST') {
          postCount += 1
          return new Response('{}', { status: 200 })
        }
        return new Response(JSON.stringify({ name: 'Plant1_Durable' }), { status: 200 })
      },
    })
    expect(okResult.pushedGatewayUrl).toBe('https://ignition.plant.example:8043')
    expect(postCount).toBe(1)

    // 2. Uncertain push (HTTP 200 upload + failed readback) fails closed with OutcomeUnknownError
    //    and retains a blocking SQLite claim that refuses blind retry with zero duplicate POST.
    let uncertainPosts = 0
    const uncertainDir = mkdtempSync(join(tmpdir(), 'e1-ign-uncertain-push-'))
    tempDirs.push(uncertainDir)
    const uncertainOut = join(uncertainDir, 'wo-complete.zip')
    const uncertainFetch: typeof globalThis.fetch = async (_input, init) => {
      if ((init?.method ?? 'GET') === 'POST') {
        uncertainPosts += 1
        return new Response('{}', { status: 200 })
      }
      return new Response('Not Found', { status: 404 })
    }
    await expect(
      bakeIgnitionStackProject({
        spec,
        outputPath: uncertainOut,
        version: '0.4.0',
        projectName: 'Plant1_Uncertain',
        gatewayUrl: 'https://ignition.plant.example:8043',
        gatewayApiToken: secretToken,
        fetch: uncertainFetch,
      }),
    ).rejects.toThrow(OutcomeUnknownError)
    expect(uncertainPosts).toBe(1)

    const journalPath = join(uncertainDir, '.rondo-ignition-push-journal.sqlite')
    const inspectStore = createNodeSqliteJournalStore({ path: journalPath })
    try {
      const claim = await inspectStore.read(
        'v2|ignition-project-push|https://ignition.plant.example:8043|Plant1_Uncertain',
      )
      expect(claim?.status).toBe('uncertain')
      expect(JSON.stringify(claim)).not.toContain(secretToken)
    } finally {
      await inspectStore.close()
    }

    await expect(
      bakeIgnitionStackProject({
        spec,
        outputPath: uncertainOut,
        version: '0.4.0',
        projectName: 'Plant1_Uncertain',
        gatewayUrl: 'https://ignition.plant.example:8043',
        gatewayApiToken: secretToken,
        fetch: uncertainFetch,
      }),
    ).rejects.toThrow(AttemptConflictError)
    expect(uncertainPosts).toBe(1)

    // 3. Tampered ZIP bytes against a compiled intent fail closed before transport handoff.
    const tamperStore = createNodeSqliteJournalStore({ path: join(dir, 'tamper.sqlite') })
    try {
      const originalBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04])
      const tamperedBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x05])
      const intent = compileIgnitionProjectPushIntent({
        gatewayUrl: 'https://ignition.plant.example:8043',
        projectName: 'Plant1_Tamper',
        bytes: originalBytes,
      })
      let dispatched = 0
      await expect(
        runStudioDurableIntent({
          scopeKey: 'v2|ignition-project-push|https://ignition.plant.example:8043|Plant1_Tamper',
          intent,
          journalStore: tamperStore,
          transports: {
            mediaUploadBytes: tamperedBytes,
            ignitionProjectPush: {
              gatewayUrl: intent.gatewayUrl,
              apiToken: secretToken,
              projectName: intent.projectName,
              pusher: async () => {
                dispatched += 1
                return {
                  gatewayUrl: intent.gatewayUrl,
                  projectName: intent.projectName,
                  statusCode: 200,
                  byteLength: originalBytes.byteLength,
                  verifiedReadback: true,
                }
              },
            },
          },
        }),
      ).rejects.toThrow(/do not match claimed digest/i)
      expect(dispatched).toBe(0)
    } finally {
      await tamperStore.close()
    }
  })
})
