// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test'

import {
  analyzeJdeGroovyScript,
  countLogicExtensionStatements,
  createOfflineStudioClient,
  extractJdeFootprint,
  JDE_GROOVY_SNIPPETS,
  OrchestratorStudio,
  parseComponentDocument,
  parseOrchestrationMetadata,
  serializeComponentDocument,
  simulateLogicExtension,
  tokenizeGroovyLine,
  type LogicExtensionDoc,
  type RuleDoc,
} from './index.ts'

// happy-dom can't parse `@layer` rules Remix inserts for `css()`; styles aren't under test here.
// oxlint-disable-next-line typescript/unbound-method -- re-bound below with .call(this)
const insertRule = CSSStyleSheet.prototype.insertRule
CSSStyleSheet.prototype.insertRule = function (this: CSSStyleSheet, rule: string, index?: number) {
  try {
    return insertRule.call(this, rule, index)
  } catch {
    return 0
  }
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 30))
}

function clickButton(container: HTMLElement, text: string): void {
  const btn = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
    b.textContent?.includes(text),
  )
  expect(btn, `Expected button "${text}"`).toBeDefined()
  btn?.click()
}

describe('JDE Groovy static analyzer & tokenizer', () => {
  it('detects inputMap/returnMap bindings and reports clean status for valid JDE Groovy', () => {
    const snippet = JDE_GROOVY_SNIPPETS.find((s) => s.id === 'main-entrypoint')
    expect(snippet).toBeDefined()
    const report = analyzeJdeGroovyScript(snippet?.code ?? '', 'custom_request')
    expect(report.valid).toBe(true)
    expect(report.lineCount).toBeGreaterThan(5)
    expect(report.detectedInputs).toContain('InputValue')
    expect(report.detectedOutputs).toContain('Result')
    expect(report.diagnostics.filter((d) => d.severity === 'error')).toHaveLength(0)
  })

  it('flags unbalanced braces and AIS JVM safety hazards', () => {
    const badScript = [
      'HashMap<String, Object> main(orchAttr, HashMap inputMap) {',
      '  System.exit(1)',
      '  Thread.sleep(5000)',
      '  return [:]',
    ].join('\n')
    const report = analyzeJdeGroovyScript(badScript, 'custom_request')
    expect(report.valid).toBe(false)
    const codes = report.diagnostics.map((d) => d.code)
    expect(codes).toContain('GRV_UNCLOSED_DELIM')
    expect(codes).toContain('GRV_SYSTEM_EXIT')
    expect(codes).toContain('GRV_THREAD_SLEEP')
  })

  it('validates Groovy Rule scripts expecting a boolean return', () => {
    const okRule = analyzeJdeGroovyScript(
      'def qty = (inputMap.get("Qty") ?: 0) as BigDecimal\nreturn qty > 0',
      'rule',
    )
    expect(okRule.valid).toBe(true)
    expect(okRule.detectedInputs).toContain('Qty')

    const missingReturn = analyzeJdeGroovyScript('def x = 42', 'rule')
    expect(missingReturn.diagnostics.some((d) => d.code === 'GRV_RULE_RETURN')).toBe(true)
  })

  it('tokenizes comments, strings, keywords, JDE globals, and numbers', () => {
    const tokens = tokenizeGroovyLine('def val = inputMap.get("LOT") ?: 42 // fallback')
    const kinds = tokens.map((t) => t.kind)
    expect(kinds).toContain('keyword')
    expect(kinds).toContain('jdeGlobal')
    expect(kinds).toContain('string')
    expect(kinds).toContain('number')
    expect(kinds).toContain('comment')
  })
})

describe('Logic Extension & Groovy Rule lossless codecs + local simulator', () => {
  it('losslessly round-trips Logic Extension statements including nested if_else, while_loop, and extra keys', () => {
    const rawMeta: Record<string, unknown> = {
      name: 'LEX_RoundTrip',
      description: 'Tests full statement round-trip',
      vendorMeta: { keepMe: true },
      parameters: [
        { name: 'Limit', dataType: 'Numeric', ioType: 'in', customParamTag: 'p1' },
        { name: 'Total', dataType: 'Numeric', ioType: 'out' },
      ],
      statements: [
        {
          id: 's1',
          type: 'table_io',
          operation: 'update',
          table: 'F03012',
          where: [{ column: 'AN8', value: '4242' }],
          mappings: [{ column: 'ACL', value: 'Limit' }],
          jdeInternalFlag: 9,
        },
        {
          id: 's2',
          type: 'if_else',
          condition: 'Limit > 100',
          thenStatements: [
            { id: 's2a', type: 'assignment', target: 'Total', expression: 'Limit * 2' },
          ],
          elseStatements: [
            { id: 's2b', type: 'diagnostics', level: 'warning', message: 'Low limit ${Limit}' },
          ],
        },
        {
          id: 's3',
          type: 'while_loop',
          condition: 'Counter < 3',
          bodyStatements: [
            { id: 's3a', type: 'assignment', target: 'Counter', expression: 'Counter + 1' },
            { id: 's3b', type: 'array_op', arrayName: 'Log', action: 'append', value: 'Counter' },
          ],
        },
        {
          id: 's4',
          type: 'business_function',
          bfnName: 'B4200310',
          functionName: 'F4211FSBeginDoc',
          mappings: [{ column: 'mnJobNo', value: 'Total' }],
        },
      ],
    }

    const parsed = parseComponentDocument('logic_extension', rawMeta, 'LEX_RoundTrip')
    expect(parsed?.kind).toBe('logic_extension')
    const lex = parsed as LogicExtensionDoc
    expect(countLogicExtensionStatements(lex.statements)).toBe(8)
    expect(lex.statementCount).toBe(8)

    const serialized = serializeComponentDocument(lex)
    expect(serialized['vendorMeta']).toEqual({ keepMe: true })
    const reparsed = parseComponentDocument('logic_extension', serialized, 'LEX_RoundTrip')
    expect(reparsed).toEqual({
      ...lex,
      sourceFingerprint: reparsed?.sourceFingerprint,
      rawSnapshot: reparsed?.rawSnapshot,
    })

    // Footprint classifies F03012 update table_io as a JDE write
    const orchView = parseOrchestrationMetadata(serialized, { omwObjectName: 'LEX_RT' })
    const footprint = extractJdeFootprint(orchView)
    const f03012 = footprint.find((tp) => tp.objectId === 'F03012')
    expect(f03012?.access).toBe('write')
  })

  it('losslessly round-trips Groovy Rule scriptBody and customGroovy flag', () => {
    const rawMeta = {
      name: 'RULE_GroovyCheck',
      matchType: 'matchAll',
      customGroovy: true,
      scriptBody: 'return (inputMap.get("Qty") as BigDecimal) > 0',
      conditions: [],
    }
    const parsed = parseComponentDocument('rule', rawMeta, 'RULE_GroovyCheck') as RuleDoc
    expect(parsed.customGroovy).toBe(true)
    expect(parsed.groovyScript).toContain('inputMap.get("Qty")')
    const serialized = serializeComponentDocument(parsed)
    expect(serialized['customGroovy']).toBe(true)
    expect(serialized['scriptBody']).toBe(rawMeta.scriptBody)
  })

  it('simulates LEX_CreditExposure across both OK and HOLD credit branches plus while loops', async () => {
    const client = createOfflineStudioClient()
    const single = await client.getSingleUdo('LEX', 'LEX_CreditExposure')
    const doc = parseComponentDocument('logic_extension', single.metaData, single.name)
    expect(doc?.kind).toBe('logic_extension')
    const lex = doc as LogicExtensionDoc

    // Default F03012/F4201 mock rows for AN8=4242: 50000 - 14850 - 18500 = 16650 -> OK
    const okRun = simulateLogicExtension(lex, { CustomerAN8: 4242 })
    expect(okRun.ok).toBe(true)
    expect(okRun.outputs['AvailableCredit']).toBe(16650)
    expect(okRun.outputs['CreditStatus']).toBe('OK')
    expect(okRun.diagnostics).toHaveLength(0)

    // Override F03012 with low CreditLimit & high OpenAR so AvailableCredit < 0 -> HOLD + warning diagnostic
    const holdRun = simulateLogicExtension(
      lex,
      { CustomerAN8: 4242 },
      { F03012: { AN8: 4242, ACL: 10000, APRC: 9500 } },
    )
    expect(holdRun.ok).toBe(true)
    expect(holdRun.outputs['AvailableCredit']).toBe(-14350)
    expect(holdRun.outputs['CreditStatus']).toBe('HOLD')
    expect(holdRun.diagnostics).toHaveLength(1)
    expect(holdRun.diagnostics[0]?.level).toBe('warning')
    expect(holdRun.diagnostics[0]?.message).toContain('4242')

    // While loop + array_op simulation terminates cleanly
    const loopDoc: LogicExtensionDoc = {
      ...lex,
      parameters: [
        { name: 'Counter', dataType: 'Numeric', ioType: 'both', extra: {} },
        { name: 'ItemCount', dataType: 'Numeric', ioType: 'out', extra: {} },
      ],
      statements: [
        {
          id: 'w1',
          kind: 'while_loop',
          condition: 'Counter < 3',
          bodyStatements: [
            {
              id: 'w1a',
              kind: 'assignment',
              target: 'Counter',
              expression: 'Counter + 1',
              extra: {},
            },
            {
              id: 'w1b',
              kind: 'array_op',
              arrayName: 'Batch',
              action: 'append',
              value: 'Counter',
              extra: {},
            },
          ],
          extra: {},
        },
        {
          id: 'a1',
          kind: 'array_op',
          arrayName: 'Batch',
          action: 'length',
          value: 'ItemCount',
          extra: {},
        },
      ],
    }
    const loopRun = simulateLogicExtension(loopDoc, { Counter: 0 })
    expect(loopRun.outputs['Counter']).toBe(3)
    expect(loopRun.outputs['ItemCount']).toBe(3)
  })
})

describe('<OrchestratorStudio /> Groovy & Logic Extension UI integration', () => {
  const roots: { dispose(): void }[] = []
  const originalInnerWidth = window.innerWidth

  beforeEach(() => {
    Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true, writable: true })
  })

  afterEach(() => {
    for (const r of roots.splice(0)) {
      r.dispose()
    }
    Object.defineProperty(window, 'innerWidth', {
      value: originalInnerWidth,
      configurable: true,
      writable: true,
    })
    document.body.innerHTML = ''
  })

  it('switches to Custom Requests (Groovy editor), Logic Extensions (visual builder + simulator), and exposes + LogicExtension / + Custom in Add Step', async () => {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    root.render(<OrchestratorStudio studioClient={createOfflineStudioClient()} />)
    root.flush()
    await flushMicrotasks()
    root.flush()

    // Flow Add Step palette exposes + LogicExtension and + Custom
    clickButton(container, 'Add Step')
    await flushMicrotasks()
    expect(container.textContent).toContain('+ LogicExtension')
    expect(container.textContent).toContain('+ Custom')

    // Switch catalog family to Custom Requests (Groovy)
    const select = container.querySelector<HTMLSelectElement>('#orch-component-type')
    expect(select).not.toBeNull()
    if (select) {
      select.value = 'custom_request'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    }
    await flushMicrotasks()
    await flushMicrotasks()
    root.flush()

    expect(container.textContent).toContain('SREQ_FormatGs1Barcode')
    expect(container.textContent).toContain('Groovy Valid')
    expect(container.textContent).toContain('inputMap reads:')
    expect(container.textContent).toContain('normalizedLot')

    // Switch to Edit mode
    const editTab = [...container.querySelectorAll<HTMLElement>('[role="tab"]')].find(
      (tab) => tab.textContent?.trim() === 'Edit',
    )
    expect(editTab, 'Expected the Groovy editor Edit tab').toBeDefined()
    editTab?.click()
    await flushMicrotasks()
    const textarea = container.querySelector<HTMLTextAreaElement>('#custom-groovy-method')
    expect(textarea).not.toBeNull()
    expect(textarea?.value).toContain('OrchestrationAttributes')

    // Switch catalog family to Logic Extensions
    if (select) {
      select.value = 'logic_extension'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    }
    await flushMicrotasks()
    await flushMicrotasks()
    root.flush()

    expect(container.textContent).toContain('LEX_CreditExposure')
    expect(container.textContent).toContain('Fetch Customer Master Credit Limit')
    expect(container.textContent).toContain('Logic Statements (7)')

    // Run Local Logic Extension Simulator
    clickButton(container, 'Simulate Locally')
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain('16650')
    expect(container.textContent).toContain('OK')
  })
})
