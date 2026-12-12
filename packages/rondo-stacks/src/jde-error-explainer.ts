import { formatDisplayValue } from './eval.ts'
import type { StackSpec } from './spec.ts'

// Pure plain-English JD Edwards / AIS error explainer for Run-mode Call Log diagnosis.

export interface JdeErrorExplanation {
  readonly summary: string
  readonly suggestion: string
  readonly emptyInputs: readonly string[]
  readonly bindingKey?: string | undefined
}

export interface JdeCallFailureContext {
  readonly orchestration: string
  readonly status: 'ok' | 'dryRun' | 'error' | 'unknown'
  readonly inputs: unknown
  readonly reply?: unknown
  readonly errorMessage?: string | undefined
  readonly spec?: StackSpec | undefined
}

function collectEmptyTupleInputs(tuples: readonly unknown[]): string[] {
  const empty: string[] = []
  for (const tuple of tuples) {
    if (typeof tuple !== 'object' || tuple === null) {
      continue
    }
    const item = tuple as { readonly name?: unknown; readonly value?: unknown }
    const name = typeof item.name === 'string' ? item.name.trim() : ''
    if (name !== '' && formatDisplayValue(item.value).trim() === '') {
      empty.push(name)
    }
  }
  return empty
}

function collectEmptyInputs(inputs: unknown): string[] {
  if (typeof inputs !== 'object' || inputs === null) {
    return []
  }
  const record = inputs as Record<string, unknown>
  if (Array.isArray(record.inputs)) {
    return collectEmptyTupleInputs(record.inputs)
  }
  const empty: string[] = []
  for (const [key, val] of Object.entries(record)) {
    if (formatDisplayValue(val).trim() === '') {
      empty.push(key)
    }
  }
  return empty
}

function combinedErrorText(reply: unknown, errorMessage: string | undefined): string {
  const parts: string[] = []
  if (errorMessage) {
    parts.push(errorMessage)
  }
  if (reply !== undefined) {
    try {
      parts.push(typeof reply === 'string' ? reply : JSON.stringify(reply))
    } catch {
      parts.push(formatDisplayValue(reply))
    }
  }
  return parts.join(' ')
}

function findMatchingBindingKey(
  spec: StackSpec | undefined,
  orchestration: string,
): string | undefined {
  if (!spec) {
    return undefined
  }
  for (const [key, binding] of Object.entries(spec.orchestrations)) {
    if (binding.name === orchestration) {
      return key
    }
  }
  return undefined
}

interface ErrorPatternRule {
  readonly test: (text: string) => boolean
  readonly summary: string
  readonly suggestion: string
}

const JDE_ERROR_RULES: readonly ErrorPatternRule[] = [
  {
    test: (t) => /\b032E\b|branch.?plant.*invalid|invalid.*mcu/i.test(t),
    summary: 'Branch / Plant (MCU) was rejected by JD Edwards.',
    suggestion:
      'JDE Branch / Plant codes are often right-justified (e.g. "00030" or leading spaces) and must exist in F0006.',
  },
  {
    test: (t) => /\b0002\b|record invalid|not found in/i.test(t),
    summary: 'JD Edwards could not find the referenced record (Error 0002).',
    suggestion:
      'Verify the key input (Order Number, Address Book AN8, or Item Number) exists in this environment.',
  },
  {
    test: (t) => /\b0003\b|blanks? invalid|required.*missing/i.test(t),
    summary: 'A required JD Edwards input field was left blank (Error 0003).',
    suggestion:
      'Mark the corresponding form field as Required and check the input binding in Design mode.',
  },
  {
    test: (t) => /\b4363\b|hold code/i.test(t),
    summary: 'The sales order hold code is invalid or already released.',
    suggestion: 'Refresh the order list to confirm the current hold code in F4201 before retrying.',
  },
  {
    test: (t) => /\b(401|403)\b|unauthorized|forbidden|permission|security/i.test(t),
    summary: 'EnterpriseOne denied access (401/403 security or UDO permission).',
    suggestion:
      'Confirm your F95921 role has UDO execution permission for this orchestration or table in this environment.',
  },
  {
    test: (t) => /\b404\b|not found|does not exist/i.test(t),
    summary: 'Orchestration or AIS service endpoint was not found (404).',
    suggestion:
      'Check the exact orchestration name and confirm it is published to this EnterpriseOne environment.',
  },
]

/** Translates a failed or unconfirmed JD Edwards AIS call into plain-English cause & next action. */
export function explainJdeCallFailure(ctx: JdeCallFailureContext): JdeErrorExplanation | undefined {
  if (ctx.status !== 'error' && ctx.status !== 'unknown') {
    return undefined
  }
  const bindingKey = findMatchingBindingKey(ctx.spec, ctx.orchestration)
  const emptyInputs = collectEmptyInputs(ctx.inputs)
  if (ctx.status === 'unknown') {
    return {
      summary: 'EnterpriseOne timed out before confirming whether this request completed.',
      suggestion:
        'Check the record directly in JD Edwards before re-running any update to avoid duplicate transactions.',
      emptyInputs,
      bindingKey,
    }
  }
  const haystack = combinedErrorText(ctx.reply, ctx.errorMessage)
  const matched = JDE_ERROR_RULES.find((rule) => rule.test(haystack))
  if (matched !== undefined) {
    return {
      summary: matched.summary,
      suggestion: matched.suggestion,
      emptyInputs,
      bindingKey,
    }
  }
  if (emptyInputs.length > 0) {
    return {
      summary: `JD Edwards rejected the call, and ${emptyInputs.length} input(s) were sent blank (${emptyInputs.join(', ')}).`,
      suggestion:
        'Open this binding in Design mode to verify each input maps to a filled form field or selected table column.',
      emptyInputs,
      bindingKey,
    }
  }
  return {
    summary: 'JD Edwards returned an error for this call.',
    suggestion:
      'Inspect the sent inputs and raw reply below, or open this binding in Design mode to verify field mappings.',
    emptyInputs,
    bindingKey,
  }
}
