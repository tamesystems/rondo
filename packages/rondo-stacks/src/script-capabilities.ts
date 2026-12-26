// Browser capability guard for confined Level 4 `psychoscript` execution.
// Tier-1 declarative Stacks run on all modern browsers; `psychoscript` requires a secure context
// (`crypto.randomUUID`) and a recent JS engine (Chrome/Edge >= 140, Firefox >= 134, Safari >= 18.2).

export interface ScriptSupportResult {
  readonly supported: boolean
  readonly reason?: string | undefined
}

export interface ScriptSupportEnv {
  readonly userAgent?: string | undefined
  readonly isSecureContext?: boolean | undefined
  readonly hasRandomUUID?: boolean | undefined
}

interface BrowserFloorRule {
  readonly name: string
  readonly pattern: RegExp
  readonly minMajor: number
  readonly minMinor?: number | undefined
}

const BROWSER_RULES: readonly BrowserFloorRule[] = [
  { name: 'Microsoft Edge', pattern: /Edg\/(\d+)/, minMajor: 140 },
  { name: 'Chrome', pattern: /(?:Chrome|Chromium|HeadlessChrome)\/(\d+)/, minMajor: 140 },
  { name: 'Firefox', pattern: /Firefox\/(\d+)/, minMajor: 134 },
  {
    name: 'Safari',
    pattern: /Version\/(\d+)\.(\d+)(?:\.\d+)?\s+Safari\//,
    minMajor: 18,
    minMinor: 2,
  },
]

function readRuntimeEnv(override?: ScriptSupportEnv): {
  readonly userAgent: string
  readonly isSecureContext: boolean
  readonly hasRandomUUID: boolean
} {
  const userAgent =
    override?.userAgent ?? (typeof navigator !== 'undefined' ? navigator.userAgent : '')
  const isSecureContext =
    override?.isSecureContext ??
    (typeof globalThis.isSecureContext === 'boolean' ? globalThis.isSecureContext : true)
  const hasRandomUUID =
    override?.hasRandomUUID ??
    (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function')
  return { userAgent, isSecureContext, hasRandomUUID }
}

function isBelowVersion(major: number, minor: number, minMajor: number, minMinor: number): boolean {
  return major < minMajor || (major === minMajor && minor < minMinor)
}

function isSyntheticTestRuntime(override?: ScriptSupportEnv): boolean {
  if (override?.userAgent !== undefined) {
    return /happy-?dom|jsdom|node\.js/i.test(override.userAgent)
  }
  return (
    typeof (globalThis as { readonly happyDOM?: unknown }).happyDOM !== 'undefined' ||
    (typeof navigator !== 'undefined' && /happy-?dom|jsdom|node\.js/i.test(navigator.userAgent))
  )
}

function checkBrowserFloor(ua: string, allowSyntheticRuntime: boolean): string | undefined {
  if (ua === '' || allowSyntheticRuntime) {
    return undefined
  }
  for (const rule of BROWSER_RULES) {
    const match = rule.pattern.exec(ua)
    if (match === null) {
      continue
    }
    const major = Number(match[1])
    const minor = match[2] !== undefined ? Number(match[2]) : 0
    const minMinor = rule.minMinor ?? 0
    if (Number.isFinite(major) && isBelowVersion(major, minor, rule.minMajor, minMinor)) {
      const found = rule.minMinor !== undefined ? `${major}.${minor}` : String(major)
      const needed =
        rule.minMinor !== undefined ? `${rule.minMajor}.${rule.minMinor}` : String(rule.minMajor)
      return `${rule.name} ${found} is below the minimum version (${needed}) required for Stack scripts.`
    }
    return undefined
  }
  return 'Unrecognized browser runtime; Stack scripts require Chrome/Edge 140+, Firefox 134+, or Safari 18.2+.'
}

/** Checks whether the current browser context can safely run confined `psychoscript` scripts. */
export function checkScriptRuntimeSupport(override?: ScriptSupportEnv): ScriptSupportResult {
  const env = readRuntimeEnv(override)
  if (!env.isSecureContext || !env.hasRandomUUID) {
    return {
      supported: false,
      reason:
        'Stack scripts require HTTPS (a secure browser context with crypto.randomUUID). Declarative cards and lookups remain available.',
    }
  }
  const browserProblem = checkBrowserFloor(env.userAgent, isSyntheticTestRuntime(override))
  if (browserProblem !== undefined) {
    return {
      supported: false,
      reason: `${browserProblem} Declarative cards and lookups remain available.`,
    }
  }
  return { supported: true }
}
