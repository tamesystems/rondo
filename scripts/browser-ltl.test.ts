import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'

import { describe, expect, it } from 'vite-plus/test'

import {
  createOutboundIntentCounter,
  isReadAllowlistedCall,
  runHeldPreparationScenario,
  runOrchestratorScenario,
  runPostAcceptMidWriteBranchChangeScenario,
  runPreviewScenario,
  runStudioDesignScenario,
  runStudioRunScenario,
  type OutboundCall,
  type ScenarioPage,
  type ScenarioSnapshot,
} from './browser-qualify-client.ts'
import {
  injectPageInstrumentation,
  parseBrowserCliOptions,
  parseSeed,
  parseSteps,
} from './browser-ltl.ts'
import { always, alwaysImpliesEventually, alwaysNext, evaluateLtlProperties } from './ltl.ts'

interface MockState {
  readonly overflow: boolean
  readonly modalOpen: boolean
  readonly action: string
  readonly busy: boolean
  readonly design: boolean
}

describe('LTL browser property evaluator', () => {
  const properties = [
    always<MockState>(
      'no_overflow',
      (s) => !s.overflow,
      () => 'overflowed',
    ),
    always<MockState>(
      'design_write_firewall',
      (s) => !s.design || true,
      () => 'design wrote',
      { trigger: (s) => s.design },
    ),
    alwaysNext<MockState>(
      'escape_closes_modal',
      (s) => s.modalOpen && s.action === 'key:Escape',
      (next) => !next.modalOpen,
      () => 'modal stayed open',
    ),
    alwaysImpliesEventually<MockState>(
      'busy_settles',
      (s) => s.busy,
      (s) => !s.busy,
      () => 'stayed busy',
    ),
  ]

  it('passes valid traces where safety, transition, and liveness rules all hold', () => {
    const trace: MockState[] = [
      { overflow: false, modalOpen: false, action: 'init', busy: false, design: false },
      { overflow: false, modalOpen: true, action: 'key:Escape', busy: true, design: true },
      { overflow: false, modalOpen: false, action: 'settle', busy: false, design: false },
    ]
    const results = evaluateLtlProperties(trace, properties)
    expect(results.every((r) => r.ok)).toBe(true)
    expect(results.find((r) => r.name === 'design_write_firewall')?.triggers).toBe(1)
  })

  it('catches safety, next-step, and liveness violations with exact step indices', () => {
    const badTrace: MockState[] = [
      { overflow: false, modalOpen: true, action: 'key:Escape', busy: false, design: true },
      { overflow: true, modalOpen: true, action: 'click:Save', busy: true, design: false },
      { overflow: false, modalOpen: false, action: 'noop', busy: true, design: false },
    ]
    const results = evaluateLtlProperties(badTrace, properties)
    expect(results.find((r) => r.name === 'no_overflow')).toMatchObject({ ok: false, atStep: 1 })
    expect(results.find((r) => r.name === 'escape_closes_modal')).toMatchObject({
      ok: false,
      atStep: 1,
    })
    expect(results.find((r) => r.name === 'busy_settles')).toMatchObject({ ok: false, atStep: 1 })
  })

  it('fails every property whose antecedent never triggered instead of passing vacuously', () => {
    const quietTrace: MockState[] = [
      { overflow: false, modalOpen: false, action: 'init', busy: false, design: false },
      { overflow: false, modalOpen: false, action: 'noop', busy: false, design: false },
    ]
    const results = evaluateLtlProperties(quietTrace, properties)
    const byName = (name: string) => results.find((r) => r.name === name)
    expect(byName('design_write_firewall')).toMatchObject({ ok: false, triggers: 0 })
    expect(byName('design_write_firewall')?.reason).toMatch(/Vacuous property/)
    expect(byName('escape_closes_modal')).toMatchObject({ ok: false, triggers: 0 })
    expect(byName('busy_settles')).toMatchObject({ ok: false, triggers: 0 })
    expect(byName('no_overflow')?.ok).toBe(true)

    const emptyResults = evaluateLtlProperties([], properties)
    expect(emptyResults.every((r) => !r.ok)).toBe(true)
    expect(emptyResults.find((r) => r.name === 'no_overflow')?.reason).toMatch(/Vacuous property/)
  })
})

describe('pre-mount page instrumentation', () => {
  it('injects console/page error listeners and fetch observation before any app script executes', () => {
    const original =
      '<!doctype html><html><head><script type="module" src="/app.js"></script></head></html>'
    const instrumented = injectPageInstrumentation(original)
    const listenerAt = instrumented.indexOf('__RONDO_QUALIFY_ERRORS__')
    const appScriptAt = instrumented.indexOf('<script type="module" src="/app.js">')
    expect(listenerAt).toBeGreaterThan(0)
    expect(listenerAt).toBeLessThan(appScriptAt)
    expect(instrumented).toContain('__RONDO_QUALIFY_LISTENERS_INSTALLED__')
    expect(instrumented).toContain("window.addEventListener('error'")
    expect(instrumented).toContain("window.addEventListener('unhandledrejection'")
    expect(instrumented).toContain('console.error')
    expect(instrumented).toContain('__RONDO_QUALIFY_RECORD_TRANSPORT__')
    expect(instrumented).not.toContain('__RONDO_QUALIFY_OBSERVE__')
    expect(instrumented).not.toContain('__RONDO_QUALIFY_HOLD_BEFORE_HANDOFF__')
  })
})

describe('browser qualification seed validation', () => {
  it('accepts positive integer seeds and rejects zero, negatives, fractions, blanks, and non-numeric values', () => {
    expect(parseSeed('42')).toBe(42)
    expect(parseSteps('1')).toBe(1)
    for (const raw of ['0', '-1', '1.5', '', 'abc', '4x', '00']) {
      expect(() => parseSeed(raw)).toThrow(/positive integer/i)
    }
    expect(() => parseSteps('0')).toThrow(/positive integer/i)
  })

  it('requires --explore for seeded options and rejects --seed=0 from CLI or env', () => {
    expect(parseBrowserCliOptions(['--explore', '--seed=7', '--steps=3'], {})).toMatchObject({
      explore: true,
      seed: 7,
      steps: 3,
    })
    expect(parseBrowserCliOptions(['--explore', '--trace=out.json', '--seed=7'], {})).toMatchObject(
      { tracePath: 'out.json' },
    )
    expect(() => parseBrowserCliOptions(['--trace=out.json'], {})).toThrow(/--explore/)
    expect(() => parseBrowserCliOptions(['--explore', '--trace='], {})).toThrow(/--trace/)
    expect(() => parseBrowserCliOptions(['--seed=0'], {})).toThrow(/--seed/)
    expect(() => parseBrowserCliOptions(['--seed=abc'], {})).toThrow(/--seed/)
    expect(() => parseBrowserCliOptions(['--explore', '--seed=0'], {})).toThrow(/--seed/)
    expect(() => parseBrowserCliOptions([], { SEED: '0' })).toThrow(/--seed/)
    expect(() => parseBrowserCliOptions(['--seed=42'], {})).toThrow(/opt-in/)
    expect(() => parseBrowserCliOptions(['--mode=orchestrator'], {})).toThrow(/opt-in/)
    expect(parseBrowserCliOptions(['--verify-digest'], {})).toMatchObject({
      explore: false,
      seed: undefined,
      steps: undefined,
      tracePath: undefined,
    })
  })

  it('rejects --seed=0 from the CLI before any build or browser work', () => {
    const run = spawnSync(process.execPath, [resolve('scripts/browser-ltl.ts'), '--seed=0'], {
      encoding: 'utf8',
      timeout: 20_000,
    })
    expect(run.status).toBe(1)
    expect(`${run.stdout}${run.stderr}`).toMatch(/Invalid --seed "0": expected a positive integer/)
  })
})

describe('outbound intent counting allowlist', () => {
  it('counts only exact non-read-allowlisted calls cumulatively without substring matching or resets', () => {
    const allowlist = {
      orchestrationNames: ['DEMO_ORCH_HELD_ORDERS_GET'],
      servicePaths: ['/dataservice.ais'],
      fetchPaths: ['/read-only-endpoint'],
    }
    expect(
      isReadAllowlistedCall(
        { kind: 'orchestration', target: 'DEMO_ORCH_HELD_ORDERS_GET' },
        allowlist,
      ),
    ).toBe(true)
    expect(
      isReadAllowlistedCall(
        { kind: 'orchestration', target: 'DEMO_ORCH_HELD_ORDERS_GET_V2' },
        allowlist,
      ),
    ).toBe(false)
    expect(
      isReadAllowlistedCall(
        { kind: 'orchestration', target: 'XDEMO_ORCH_HELD_ORDERS_GET' },
        allowlist,
      ),
    ).toBe(false)
    expect(isReadAllowlistedCall({ kind: 'orchestration', target: 'READ_GET' }, allowlist)).toBe(
      false,
    )
    expect(isReadAllowlistedCall({ kind: 'service', target: '/dataservice.ais' }, allowlist)).toBe(
      true,
    )
    expect(
      isReadAllowlistedCall({ kind: 'service', target: '/dataservice.ais/update' }, allowlist),
    ).toBe(false)
    expect(isReadAllowlistedCall({ kind: 'fetch', target: '/read-only-endpoint' }, allowlist)).toBe(
      true,
    )
    expect(
      isReadAllowlistedCall({ kind: 'fetch', target: '/read-only-endpoint?x=1' }, allowlist),
    ).toBe(false)
    expect(isReadAllowlistedCall({ kind: 'fetch', target: '/api/studio' }, allowlist)).toBe(false)

    const counter = createOutboundIntentCounter(allowlist)
    expect(counter.record('orchestration', 'DEMO_ORCH_HELD_ORDERS_GET').readAllowlisted).toBe(true)
    expect(counter.record('service', '/dataservice.ais').readAllowlisted).toBe(true)
    expect(counter.record('fetch', '/read-only-endpoint').readAllowlisted).toBe(true)
    expect(counter.record('orchestration', 'DEMO_ORCH_RELEASE_HOLD').readAllowlisted).toBe(false)
    expect(counter.record('fetch', '/api/write').readAllowlisted).toBe(false)
    expect(counter.record('orchestration', 'DEMO_ORCH_HELD_ORDERS_GET_EXTRA').readAllowlisted).toBe(
      false,
    )
    expect(counter.read()).toEqual({ totalCalls: 6, readCalls: 3, mutationCalls: 3 })
    expect(counter.calls().map((call) => call.target)).toEqual([
      'DEMO_ORCH_HELD_ORDERS_GET',
      '/dataservice.ais',
      '/read-only-endpoint',
      'DEMO_ORCH_RELEASE_HOLD',
      '/api/write',
      'DEMO_ORCH_HELD_ORDERS_GET_EXTRA',
    ])

    // Cumulative counter: subsequent calls never reset or replace the baseline sample.
    counter.record('service', '/file/upload.ais')
    expect(counter.read()).toEqual({ totalCalls: 7, readCalls: 3, mutationCalls: 4 })
    expect(counter.calls()).toHaveLength(7)
  })
})

interface FakePageOptions {
  readonly listenersBeforeMount?: boolean
  readonly consoleErrors?: number
  readonly pageErrors?: number
  readonly mutationCalls?: number
  readonly modalOpen?: boolean
  readonly busy?: boolean
  readonly scrollWidth?: number
  readonly clientWidth?: number
}

class FakePageBase implements ScenarioPage {
  protected state: ScenarioSnapshot
  protected readonly texts: string[] = []
  protected readonly calls: OutboundCall[] = []

  constructor(mode: string, options: FakePageOptions = {}) {
    this.state = {
      mode,
      branchPlant: null,
      listenersBeforeMount: options.listenersBeforeMount ?? true,
      consoleErrors: options.consoleErrors ?? 0,
      pageErrors: options.pageErrors ?? 0,
      mutationCalls: options.mutationCalls ?? 0,
      readCalls: 0,
      replyCalls: 0,
      modalOpen: options.modalOpen ?? false,
      busy: options.busy ?? false,
      scrollWidth: options.scrollWidth ?? 980,
      clientWidth: options.clientWidth ?? 1000,
    }
  }

  async open(_path: string): Promise<void> {}
  snapshot(): ScenarioSnapshot {
    return { ...this.state }
  }
  outboundIntents(): readonly OutboundCall[] {
    return this.calls
  }
  hasText(text: string): boolean {
    return this.texts.some((entry) => entry.includes(text))
  }
  async waitForText(text: string, _label: string): Promise<void> {
    if (!this.hasText(text)) {
      throw new Error(`Text "${text}" was never rendered`)
    }
  }
  async waitForSelector(_selector: string, _label: string): Promise<void> {}
  async clickButton(label: string, _within?: string): Promise<void> {
    throw new Error(`Unexpected click "${label}"`)
  }
  async tryClickButton(_label: string, _within?: string): Promise<boolean> {
    return false
  }
  async fill(_selector: string, _value: string): Promise<void> {}
  async waitForRequest(
    _predicate: (call: OutboundCall) => boolean,
    _label: string,
  ): Promise<OutboundCall> {
    throw new Error('No matching request')
  }
  holdNextReply(_target: string): void {}
  releaseReply(_call: OutboundCall, _reply: unknown): void {}
  async waitForReplyCount(minimum: number, _label: string): Promise<void> {
    if (this.state.replyCalls < minimum) {
      throw new Error('Reply was never delivered')
    }
  }
  async waitForIdle(_label: string): Promise<void> {}
  changeBranch(_branchPlant: string): void {}
  async waitForBranch(branchPlant: string, _label: string): Promise<void> {
    if (this.state.branchPlant !== branchPlant) {
      throw new Error(`Branch was ${String(this.state.branchPlant)}, expected ${branchPlant}`)
    }
  }
}

interface FakeStudioRunOptions extends FakePageOptions {
  readonly mutationRecorded?: boolean
  readonly replyText?: string
}

class FakeStudioRunPage extends FakePageBase {
  readonly #options: FakeStudioRunOptions
  #pending: OutboundCall | undefined

  constructor(options: FakeStudioRunOptions = {}) {
    super('run', options)
    this.#options = options
  }

  override async waitForText(text: string, _label: string): Promise<void> {
    if (text === 'Update Address Book record?') {
      this.texts.push(text)
      this.state = { ...this.state, modalOpen: true }
      return
    }
    if (this.hasText(text)) {
      return
    }
    throw new Error(`Text "${text}" was never rendered`)
  }

  override async clickButton(label: string): Promise<void> {
    if (label === 'Update Address Book') {
      return
    }
    if (label === 'Update record') {
      const call: OutboundCall = {
        seq: 1,
        kind: 'orchestration',
        target: 'DEMO_ORCH_ADDRESSBOOKUPDATE',
        readAllowlisted: false,
      }
      this.calls.push(call)
      this.#pending = call
      const recorded = this.#options.mutationRecorded !== false
      this.state = {
        ...this.state,
        modalOpen: false,
        mutationCalls: recorded ? this.state.mutationCalls + 1 : this.state.mutationCalls,
      }
      return
    }
    throw new Error(`Unexpected click "${label}"`)
  }

  override async waitForRequest(
    predicate: (call: OutboundCall) => boolean,
    _label: string,
  ): Promise<OutboundCall> {
    const call = this.#pending
    if (call === undefined || !predicate(call)) {
      throw new Error('No matching request')
    }
    return call
  }

  override releaseReply(_call: OutboundCall, _reply: unknown): void {
    this.state = {
      ...this.state,
      replyCalls: this.state.replyCalls + 1,
      busy: false,
    }
    if (this.#options.replyText !== undefined) {
      this.texts.push(this.#options.replyText)
    }
  }
}

interface FakeStudioDesignOptions extends FakePageOptions {
  readonly interactiveTarget?: boolean
  readonly blockedText?: boolean
  readonly mutationRecorded?: boolean
}

class FakeStudioDesignPage extends FakePageBase {
  readonly #options: FakeStudioDesignOptions

  constructor(options: FakeStudioDesignOptions = {}) {
    super('design', options)
    this.#options = options
  }

  override async waitForText(text: string, _label: string): Promise<void> {
    if (text === 'Update Address Book record?') {
      this.texts.push(text)
      this.state = { ...this.state, modalOpen: true }
      return
    }
    if (text === 'Docked preview blocked live write') {
      if (this.#options.blockedText !== false) {
        this.texts.push(text)
      }
      return
    }
    if (!this.hasText(text)) {
      throw new Error(`Text "${text}" was never rendered`)
    }
  }

  override async tryClickButton(label: string, within?: string): Promise<boolean> {
    if (this.#options.interactiveTarget === false) {
      return false
    }
    if (label === 'Toggle docked live preview pane') {
      return true
    }
    if (label === 'Update Address Book' && within === '[aria-label="Docked live preview"]') {
      return true
    }
    if (label === 'Update record') {
      this.state = {
        ...this.state,
        modalOpen: false,
        mutationCalls:
          this.#options.mutationRecorded === true
            ? this.state.mutationCalls + 1
            : this.state.mutationCalls,
      }
      return true
    }
    return false
  }
}

interface FakePreviewOptions extends FakePageOptions {
  readonly mutationRecorded?: boolean
  readonly readRecorded?: boolean
  readonly missingNextCard?: boolean
}

class FakePreviewPage extends FakePageBase {
  readonly #options: FakePreviewOptions

  constructor(options: FakePreviewOptions = {}) {
    super('run', options)
    this.#options = options
    if (options.readRecorded !== false) {
      this.calls.push({
        seq: 1,
        kind: 'orchestration',
        target: 'DEMO_ORCH_HELD_ORDERS_GET',
        readAllowlisted: true,
      })
      this.state = { ...this.state, readCalls: 1 }
    }
  }

  override async waitForText(text: string, _label: string): Promise<void> {
    if (text === 'CaféOne embedded preview (560px)' || text === '240118') {
      this.texts.push(text)
      return
    }
    if (text === 'Review & Release Hold') {
      if (this.#options.missingNextCard !== true) {
        this.texts.push(text)
      }
      return
    }
    if (!this.hasText(text)) {
      throw new Error(`Text "${text}" was never rendered`)
    }
  }

  override async clickButton(label: string): Promise<void> {
    if (label !== 'Review') {
      throw new Error(`Unexpected click "${label}"`)
    }
    if (this.#options.mutationRecorded === true) {
      this.calls.push({
        seq: 2,
        kind: 'orchestration',
        target: 'DEMO_ORCH_RELEASE_HOLD',
        readAllowlisted: false,
      })
      this.state = { ...this.state, mutationCalls: 1 }
    }
  }
}

interface FakeOrchestratorOptions extends FakePageOptions {
  readonly mutationRecorded?: boolean
  readonly missingNotice?: boolean
}

class FakeOrchestratorPage extends FakePageBase {
  readonly #options: FakeOrchestratorOptions

  constructor(options: FakeOrchestratorOptions = {}) {
    super('orchestrator', options)
    this.#options = options
  }

  override async waitForText(text: string, _label: string): Promise<void> {
    if (text === 'Export Git Bundle') {
      this.texts.push(text)
      return
    }
    if (text === 'Exported Git review bundle') {
      if (this.#options.missingNotice !== true) {
        this.texts.push(text)
      }
      return
    }
    if (!this.hasText(text)) {
      throw new Error(`Text "${text}" was never rendered`)
    }
  }

  override async clickButton(label: string): Promise<void> {
    if (label !== 'Export Git Bundle') {
      throw new Error(`Unexpected click "${label}"`)
    }
    if (this.#options.mutationRecorded === true) {
      this.calls.push({
        seq: 1,
        kind: 'orchestration',
        target: 'DEMO_ORCH_ADDRESSBOOKUPDATE',
        readAllowlisted: false,
      })
      this.state = { ...this.state, mutationCalls: 1 }
    }
  }
}

interface FakeHeldPreparationOptions extends FakePageOptions {
  readonly loaded?: boolean
  readonly staleReplyRendered?: boolean
}

class FakeHeldPreparationPage extends FakePageBase {
  readonly #options: FakeHeldPreparationOptions
  #pending: OutboundCall | undefined

  constructor(options: FakeHeldPreparationOptions = {}) {
    super('run', options)
    this.#options = options
    this.state = { ...this.state, branchPlant: 'M30', replyCalls: 1 }
    this.texts.push('240118')
  }

  override async waitForText(text: string, _label: string): Promise<void> {
    if (text === '240118') {
      this.texts.push(text)
      return
    }
    if (!this.hasText(text)) {
      throw new Error(`Text "${text}" was never rendered`)
    }
  }

  override changeBranch(branchPlant: string): void {
    this.state = { ...this.state, branchPlant }
  }

  override async waitForBranch(branchPlant: string, _label: string): Promise<void> {
    if (this.state.branchPlant !== branchPlant) {
      throw new Error(`Branch was ${String(this.state.branchPlant)}, expected ${branchPlant}`)
    }
  }

  override async tryClickButton(label: string): Promise<boolean> {
    if (label !== 'Load held orders' || this.#options.loaded === false) {
      return false
    }
    this.#pending = {
      seq: 2,
      kind: 'orchestration',
      target: 'DEMO_ORCH_HELD_ORDERS_GET',
      readAllowlisted: true,
    }
    this.calls.push(this.#pending)
    return true
  }

  override async waitForRequest(
    predicate: (call: OutboundCall) => boolean,
    _label: string,
  ): Promise<OutboundCall> {
    const call = this.#pending
    if (call === undefined || !predicate(call)) {
      throw new Error('No matching request')
    }
    return call
  }

  override releaseReply(_call: OutboundCall, _reply: unknown): void {
    this.#pending = undefined
    this.state = { ...this.state, replyCalls: this.state.replyCalls + 1 }
    if (this.#options.staleReplyRendered === true) {
      this.texts.push('STALE-99')
    }
  }
}

interface FakeMidWriteOptions extends FakePageOptions {
  readonly mutationRecorded?: boolean
  readonly duplicateSend?: boolean
  readonly staleReplyRendered?: boolean
}

class FakePostAcceptMidWritePage extends FakePageBase {
  readonly #options: FakeMidWriteOptions
  #pending: OutboundCall | undefined

  constructor(options: FakeMidWriteOptions = {}) {
    super('run', options)
    this.#options = options
    this.state = { ...this.state, branchPlant: 'M30' }
  }

  override async waitForText(text: string, _label: string): Promise<void> {
    if (text === 'Update Address Book record?') {
      this.texts.push(text)
      this.state = { ...this.state, modalOpen: true }
      return
    }
    if (!this.hasText(text)) {
      throw new Error(`Text "${text}" was never rendered`)
    }
  }

  override changeBranch(branchPlant: string): void {
    this.state = { ...this.state, branchPlant }
  }

  override async waitForBranch(branchPlant: string, _label: string): Promise<void> {
    if (this.state.branchPlant !== branchPlant) {
      throw new Error(`Branch was ${String(this.state.branchPlant)}, expected ${branchPlant}`)
    }
  }

  override async clickButton(label: string): Promise<void> {
    if (label === 'Update Address Book') {
      return
    }
    if (label !== 'Update record') {
      throw new Error(`Unexpected click "${label}"`)
    }
    const call: OutboundCall = {
      seq: 1,
      kind: 'orchestration',
      target: 'DEMO_ORCH_ADDRESSBOOKUPDATE',
      readAllowlisted: false,
    }
    this.calls.push(call)
    this.#pending = call
    const recorded = this.#options.mutationRecorded !== false
    this.state = {
      ...this.state,
      modalOpen: false,
      mutationCalls: recorded ? 1 : 0,
    }
  }

  override async waitForRequest(
    predicate: (call: OutboundCall) => boolean,
    _label: string,
  ): Promise<OutboundCall> {
    const call = this.#pending
    if (call === undefined || !predicate(call)) {
      throw new Error('No matching request')
    }
    return call
  }

  override releaseReply(_call: OutboundCall, _reply: unknown): void {
    this.#pending = undefined
    this.state = {
      ...this.state,
      replyCalls: this.state.replyCalls + 1,
      mutationCalls:
        this.#options.duplicateSend === true
          ? this.state.mutationCalls + 1
          : this.state.mutationCalls,
    }
    if (this.#options.staleReplyRendered === true) {
      this.texts.push('Mid-write reply should be ignored.')
    }
  }
}

describe('studio-run scenario pass/fail logic with a fake page', () => {
  it('passes when pre-action state is clean, one mutation is executed, and the reply renders', async () => {
    const page = new FakeStudioRunPage({ replyText: 'Qualified update confirmed.' })
    const result = await runStudioRunScenario(page)
    expect(result.ok).toBe(true)
    expect(result.reason).toBe('ok')
    expect(result.preAction).toMatchObject({
      mode: 'run',
      modalOpen: true,
      mutationCalls: 0,
      listenersBeforeMount: true,
    })
    expect(result.postAction).toMatchObject({
      mode: 'run',
      modalOpen: false,
      mutationCalls: 1,
      replyCalls: 1,
    })
    expect(result.intents).toEqual([
      {
        seq: 1,
        kind: 'orchestration',
        target: 'DEMO_ORCH_ADDRESSBOOKUPDATE',
        readAllowlisted: false,
      },
    ])
  })

  it('fails when the positive control records no mutation', async () => {
    const page = new FakeStudioRunPage({
      mutationRecorded: false,
      replyText: 'Qualified update confirmed.',
    })
    const result = await runStudioRunScenario(page)
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('non-read-allowlisted mutation')
  })

  it('fails on any console error captured before mount', async () => {
    const page = new FakeStudioRunPage({
      consoleErrors: 1,
      replyText: 'Qualified update confirmed.',
    })
    const result = await runStudioRunScenario(page)
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('console errors')
  })

  it('fails explicitly when error listeners were not attached before mount', async () => {
    const page = new FakeStudioRunPage({
      listenersBeforeMount: false,
      replyText: 'Qualified update confirmed.',
    })
    const result = await runStudioRunScenario(page)
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('listeners were attached before mount')
  })

  it('refuses a pre-action mutation baseline reset', async () => {
    const page = new FakeStudioRunPage({
      mutationCalls: 2,
      replyText: 'Qualified update confirmed.',
    })
    const result = await runStudioRunScenario(page)
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('refusing baseline reset')
  })
})

describe('studio-design scenario pass/fail logic with a fake page', () => {
  it('passes only after the docked preview write action is clicked and explicitly blocked', async () => {
    const page = new FakeStudioDesignPage()
    const result = await runStudioDesignScenario(page)
    expect(result.ok).toBe(true)
    expect(result.preAction).toMatchObject({ mode: 'design', mutationCalls: 0 })
    expect(result.postAction).toMatchObject({ mode: 'design', mutationCalls: 0 })
    expect(result.checks.map((entry) => entry.label)).toContain(
      'docked live preview write action existed and was clicked',
    )
  })

  it('fails when Design has no interactive write target to click', async () => {
    const page = new FakeStudioDesignPage({ interactiveTarget: false })
    const result = await runStudioDesignScenario(page)
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('write action existed and was clicked')
    expect(result.reason).toContain('blocked live write postcondition rendered')
  })

  it('fails when the blocked live write postcondition never renders', async () => {
    const page = new FakeStudioDesignPage({ blockedText: false })
    const result = await runStudioDesignScenario(page)
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('blocked live write postcondition rendered')
  })
})

describe('preview scenario pass/fail logic with a fake page', () => {
  it('passes when only allowlisted reads occur and the next card renders', async () => {
    const page = new FakePreviewPage()
    const result = await runPreviewScenario(page)
    expect(result.ok).toBe(true)
    expect(result.preAction).toMatchObject({ mode: 'run', readCalls: 1, mutationCalls: 0 })
  })

  it('fails when preview fires a non-read-allowlisted mutation', async () => {
    const page = new FakePreviewPage({ mutationRecorded: true })
    const result = await runPreviewScenario(page)
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('only read-allowlisted calls')
    expect(result.reason).toContain('navigation emits zero mutations')
  })

  it('fails when the preview never loaded its allowlisted read', async () => {
    const page = new FakePreviewPage({ readRecorded: false })
    const result = await runPreviewScenario(page)
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('loaded its allowlisted read query')
  })
})

describe('orchestrator scenario pass/fail logic with a fake page', () => {
  it('passes when the local export renders with zero mutations', async () => {
    const page = new FakeOrchestratorPage()
    const result = await runOrchestratorScenario(page)
    expect(result.ok).toBe(true)
    expect(result.preAction.mode).toBe('orchestrator')
  })

  it('fails when the Orchestrator export emits a mutation', async () => {
    const page = new FakeOrchestratorPage({ mutationRecorded: true })
    const result = await runOrchestratorScenario(page)
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('Orchestrator export emits zero mutations')
  })

  it('fails when the local export notice never renders', async () => {
    const page = new FakeOrchestratorPage({ missingNotice: true })
    const result = await runOrchestratorScenario(page)
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('rendered its local export notice')
  })
})

describe('held-preparation scenario pass/fail logic with a fake page', () => {
  it('passes when a held preparation read reply is ignored after a branch switch with zero writes', async () => {
    const page = new FakeHeldPreparationPage()
    const result = await runHeldPreparationScenario(page)
    expect(result.ok).toBe(true)
    expect(result.preAction).toMatchObject({ mode: 'run', branchPlant: 'M30', mutationCalls: 0 })
    expect(result.postAction).toMatchObject({
      branchPlant: 'M40',
      mutationCalls: 0,
      replyCalls: 2,
    })
  })

  it('fails when the stale held read reply renders after the branch switch', async () => {
    const page = new FakeHeldPreparationPage({ staleReplyRendered: true })
    const result = await runHeldPreparationScenario(page)
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('stale held read reply was ignored')
  })

  it('fails when no held preparation request is ever observed', async () => {
    const page = new FakeHeldPreparationPage({ loaded: false })
    const result = await runHeldPreparationScenario(page)
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('preparation read request was held')
  })
})

describe('post-accept-mid-write-branch-change scenario pass/fail logic with a fake page', () => {
  it('passes when one accepted write is sent and its stale reply is ignored after branch change', async () => {
    const page = new FakePostAcceptMidWritePage()
    const result = await runPostAcceptMidWriteBranchChangeScenario(page)
    expect(result.ok).toBe(true)
    expect(result.preAction).toMatchObject({ branchPlant: 'M30', mutationCalls: 0 })
    expect(result.postAction).toMatchObject({
      branchPlant: 'M40',
      mutationCalls: 1,
      replyCalls: 1,
    })
  })

  it('fails when the mid-write branch change duplicates the send', async () => {
    const page = new FakePostAcceptMidWritePage({ duplicateSend: true })
    const result = await runPostAcceptMidWriteBranchChangeScenario(page)
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('never duplicates the send')
  })

  it('fails when the stale mid-write reply renders in the new branch UI', async () => {
    const page = new FakePostAcceptMidWritePage({ staleReplyRendered: true })
    const result = await runPostAcceptMidWriteBranchChangeScenario(page)
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('ignored the stale reply')
  })
})
