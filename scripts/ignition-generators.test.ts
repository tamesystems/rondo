import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vite-plus/test'

import {
  buildIgnitionMaterialIssueStack,
  buildIgnitionScrapReportingStack,
  buildIgnitionWoCompletionStack,
} from '../apps/studio/app/stacks/ignition-templates.ts'
import {
  bakeIgnitionProjectBrowserZip,
  buildIgnitionProjectFiles,
} from '../packages/rondo-packager/src/ignition-project.ts'
import { hasLintErrors, lintStackSpec } from '../packages/rondo-stacks/src/core.ts'

import { parseBakeArgs } from './bake-stack.ts'
import { ejectStack, parseEjectArgs } from './eject-stack.ts'
import { bakeIgnitionStackProject } from './ignition-generators.ts'

const tempDirs: string[] = []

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
})
