import { spawnSync } from 'node:child_process'
import { accessSync, constants, existsSync, readFileSync } from 'node:fs'

import { describe, expect, it } from 'vite-plus/test'
import { parse } from 'yaml'

interface WorkflowStep {
  readonly name?: string
  readonly uses?: string
  readonly run?: string
  readonly with?: Record<string, unknown>
  readonly if?: string
}

interface WorkflowJob {
  readonly needs?: string | readonly string[]
  readonly steps?: readonly WorkflowStep[]
  readonly if?: string
}

interface Workflow {
  readonly jobs: Record<string, WorkflowJob>
}

function readNativeReleaseWorkflow(): Workflow {
  const text = readFileSync('.github/workflows/native-release.yml', 'utf8')
  return parse(text) as Workflow
}

function needsOf(job: WorkflowJob | undefined): readonly string[] {
  if (job?.needs === undefined) {
    return []
  }
  return typeof job.needs === 'string' ? [job.needs] : job.needs
}

function stepsOf(job: WorkflowJob | undefined): readonly WorkflowStep[] {
  return job?.steps ?? []
}

function artifactUploadName(
  steps: readonly WorkflowStep[],
  artifactName: string,
): WorkflowStep | undefined {
  return steps.find(
    (step) =>
      step.uses?.startsWith('actions/upload-artifact@') === true &&
      step.with?.name === artifactName,
  )
}

describe('native release evidence gates (M9)', () => {
  it('runs emulator Maestro tests against the exact signed release artifact', () => {
    const workflow = readNativeReleaseWorkflow()
    const signedJob = workflow.jobs['eas-signed-build']
    const emulatorJob = workflow.jobs['maestro-android-e2e']
    expect(signedJob).toBeDefined()
    expect(emulatorJob).toBeDefined()
    expect(needsOf(emulatorJob)).toContain('eas-signed-build')

    const signedSteps = stepsOf(signedJob)
    const emulatorSteps = stepsOf(emulatorJob)
    const signedUpload = signedSteps.find(
      (step) =>
        step.uses?.startsWith('actions/upload-artifact@') === true &&
        typeof step.with?.name === 'string' &&
        !String(step.with.name).includes('debug'),
    )
    expect(signedUpload).toBeDefined()
    const artifactName = String(signedUpload?.with?.name)
    expect(artifactName).toMatch(/signed|release/i)

    const emulatorDownload = emulatorSteps.find(
      (step) =>
        step.uses?.startsWith('actions/download-artifact@') === true &&
        step.with?.name === artifactName,
    )
    expect(emulatorDownload).toBeDefined()

    const workflowText = readFileSync('.github/workflows/native-release.yml', 'utf8')
    expect(workflowText).not.toContain('app-debug.apk')
    expect(workflowText).not.toContain('e1-player-android-debug-apk')
    expect(workflowText).not.toContain('assembleDebug')
  })

  it('records the tested signed artifact SHA-256 in the job summary', () => {
    const workflow = readNativeReleaseWorkflow()
    const emulatorSteps = stepsOf(workflow.jobs['maestro-android-e2e'])
    const script = emulatorSteps
      .map((step) => {
        const embedded = step.with?.script
        return step.run ?? (typeof embedded === 'string' ? embedded : '')
      })
      .join('\n')
    expect(script).toMatch(/(?:shasum\s+-a\s+256|sha256sum)/)
    expect(script).toContain('GITHUB_STEP_SUMMARY')
    expect(script).toMatch(/sha256/i)
  })

  it('invokes the emulator smoke through one checked-in executable script line', () => {
    const workflow = readNativeReleaseWorkflow()
    const emulatorSteps = stepsOf(workflow.jobs['maestro-android-e2e'])
    const runnerSteps = emulatorSteps.filter(
      (step) => step.uses?.startsWith('reactivecircus/android-emulator-runner@') === true,
    )
    expect(runnerSteps.length).toBeGreaterThan(0)

    let referencedScripts = 0
    for (const step of runnerSteps) {
      const script = step.with?.script
      expect(typeof script).toBe('string')
      const text = String(script)
      const lines = text.split(/\r?\n/).filter((line) => line.trim() !== '')
      expect(lines).toHaveLength(1)
      expect(lines[0]?.trim()).not.toBe('')

      expect(text).not.toContain('[[')
      expect(text).not.toMatch(/(?:^|\n)\s*if(?:\s|$)/)
      expect(text).not.toMatch(/(?:^|\n)\s*fi(?:\s|$)/)

      const scripts = Array.from(
        text.matchAll(/(?<![\w./-])((?:[\w.-]+\/)*[\w.-]+\.sh)(?![\w./-])/g),
        (match) => match[1] ?? '',
      )
      expect(scripts.length).toBeGreaterThan(0)
      for (const relativePath of scripts) {
        referencedScripts += 1
        expect(existsSync(relativePath)).toBe(true)
        expect(() => accessSync(relativePath, constants.X_OK)).not.toThrow()
        const syntaxCheck = spawnSync('bash', ['-n', relativePath], { encoding: 'utf8' })
        expect(syntaxCheck.status, syntaxCheck.stderr).toBe(0)
      }
    }
    expect(referencedScripts).toBeGreaterThan(0)
  })

  it('gates publishing the signed release on the passing emulator job', () => {
    const workflow = readNativeReleaseWorkflow()
    const publishJob = workflow.jobs['publish-signed-release']
    expect(publishJob).toBeDefined()
    const needs = needsOf(publishJob)
    expect(needs).toContain('eas-signed-build')
    expect(needs).toContain('maestro-android-e2e')
    expect(publishJob?.if ?? '').not.toMatch(/always\(\)|failure\(\)|cancelled\(\)/)

    const publishSteps = stepsOf(publishJob)
    const upload = publishSteps.find(
      (step) => step.uses?.startsWith('actions/upload-artifact@') === true,
    )
    expect(upload).toBeDefined()
    expect(artifactUploadName(publishSteps, String(upload?.with?.name))).toBeDefined()
  })
})
