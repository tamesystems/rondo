import { writeFileSync } from 'node:fs'
import { relative, sep } from 'node:path'

// Minimal Playwright reporter that records each test's file, title and terminal status for
// the R8 P2 coverage gate. It never changes test behaviour or retries.

export interface WitnessTestResult {
  readonly file: string
  readonly title: string
  readonly status: string
}

interface PlaywrightTestInfo {
  readonly location: { readonly file: string }
  readonly title: string
}

interface PlaywrightTestResult {
  readonly status: string
}

export default class WitnessReporter {
  readonly #results: WitnessTestResult[] = []

  onTestEnd(test: PlaywrightTestInfo, result: PlaywrightTestResult): void {
    const file = relative(process.cwd(), test.location.file).split(sep).join('/')
    this.#results.push({ file, title: test.title, status: result.status })
  }

  onEnd(): void {
    const output = process.env['RONDO_E2E_WITNESS_REPORT']
    if (output === undefined || output === '') {
      return
    }
    const results = this.#results.toSorted((a, b) =>
      `${a.file}::${a.title}`.localeCompare(`${b.file}::${b.title}`),
    )
    writeFileSync(output, `${JSON.stringify({ results }, null, 2)}\n`)
  }
}
