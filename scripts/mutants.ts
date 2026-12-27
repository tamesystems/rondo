import type { Mutant } from './mutation-check.ts'

// Each entry is one plausible break to code where being wrong costs a double entry or a false
// report. `equivalent` records why a survivor changes nothing observable; it needs a real reason.

export const MUTANTS: Mutant[] = [
  {
    name: 'studio: unknown AIS environment grants development writes',
    file: 'apps/studio/app/stacks/studio-auth.ts',
    find: "session.user.environment?.trim() ?? ''",
    replace: "session.user.environment?.trim() ?? 'JDV920'",
  },
  {
    name: 'host: throw is plain error',
    file: 'packages/jde-jas/src/host-client.ts',
    find: 'reject(outcomeUnknown(`EnterpriseOne couldn’t send ${orchestration}.`, error))',
    replace: 'reject(error as Error)',
  },
  {
    name: 'host: blank id allowed',
    file: 'packages/jde-jas/src/user-profile.ts',
    find: "if (typeof userId === 'string' && userId.trim() !== '') {",
    replace: "if (typeof userId === 'string') {",
  },
  {
    name: 'host: default deadline halved',
    file: 'packages/jde-jas/src/host-client.ts',
    find: 'const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS',
    replace: 'const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS / 2',
  },
  {
    name: 'dev: a request drops its payload',
    file: 'packages/jde-ais/src/dev-proxy.ts',
    find: 'body: JSON.stringify(payload),',
    replace: "body: '{}',",
  },
  {
    name: 'links: script link allowed',
    file: 'packages/rondo-ui/src/links.ts',
    find: "return protocol === 'http:' || protocol === 'https:' ? trimmed : undefined",
    replace: 'return trimmed',
  },
  {
    name: 'dialog: Escape does not stop',
    file: 'packages/rondo-ui/src/ModalDialog.tsx',
    find: 'event.preventDefault()\n              onCancel()',
    replace: 'event.preventDefault()',
  },
  {
    name: 'version: new files hidden by a personal setting',
    file: 'packages/jde-classic-page/src/build-version.ts',
    find: "'--untracked-files=normal', ",
    replace: '',
  },
  {
    name: 'version: a candidate beats its release',
    file: 'packages/jde-classic-page/src/build-version.ts',
    find: "const final = releases.filter((release) => !release.includes('-'))",
    replace: 'const final: string[] = []',
    // Stopped by describeBuild's own refusal: it throws rather than give a wrong version.
    crashes: 'more than one release tag',
  },
  {
    name: 'version: two releases on a commit allowed',
    file: 'packages/jde-classic-page/src/build-version.ts',
    find: 'if (candidates.length > 1) {',
    replace: 'if (candidates.length > 9) {',
  },
  {
    name: 'version: leading zeros accepted',
    file: 'packages/jde-classic-page/src/build-version.ts',
    find: "const NUMBER = '(?:0|[1-9]\\\\d*)'",
    replace: "const NUMBER = '\\\\d+'",
  },
  {
    name: 'version: a release zip replaced',
    file: 'packages/jde-classic-page/src/build-version.ts',
    find: 'isScratch(version) ? renameSync(partial, path) : linkSync(partial, path)',
    replace: 'renameSync(partial, path)',
  },
  {
    name: 'version: every build treated as scratch',
    file: 'packages/jde-classic-page/src/build-version.ts',
    find: "return version.split('+')[1]?.split('.').includes('dirty') === true",
    replace: 'return true',
  },
  {
    name: 'version: page version not checked',
    file: 'packages/jde-classic-page/src/build-version.ts',
    find: 'return version !== undefined && isBuildVersion(version) ? version : undefined',
    replace: 'return version',
  },
  {
    name: 'version: tags read in columns',
    file: 'packages/jde-classic-page/src/build-version.ts',
    find: "'--no-column', '--points-at'",
    replace: "'--points-at'",
    // Stopped by describeBuild's own refusal: it throws rather than give a wrong version.
    crashes: "isn't a release tag",
  },
  {
    name: 'version: describe trusted over the release',
    file: 'packages/jde-classic-page/src/build-version.ts',
    find: 'const release = releaseAt(git, `${tag}^{commit}`)',
    replace: 'const release = releaseOf(tag)',
  },
  {
    name: 'release: no recheck after the checks',
    file: 'scripts/release.ts',
    find: "    unchanged(tools, repository.commit, 'while the checks ran')\n",
    replace: '',
  },
  {
    name: 'release: no recheck before packaging',
    file: 'scripts/release.ts',
    find: "  unchanged(tools, commit, 'while it built')\n",
    replace: '',
  },
  {
    name: 'release: a base from another branch',
    file: 'scripts/release.ts',
    find: 'if (released && !isAncestor(tools, `v${latest}`, commit)) {',
    replace: 'if (false) {',
  },
  {
    name: 'release: a copy overwrites',
    file: 'scripts/release.ts',
    find: 'copyFileSync(source, target, constants.COPYFILE_EXCL)',
    replace: 'copyFileSync(source, target)',
  },
  {
    name: 'release: a saved zip loses its tag',
    file: 'scripts/release.ts',
    find: 'return options.packageSucceeded || (options.buildAndSmokePassed && !options.hadPreExistingZip)',
    replace: 'return false',
  },
  {
    name: 'release: a changed zip vouched for',
    file: 'scripts/release.ts',
    find: "if (readFileSync(path, 'utf8') !== line) {",
    replace: 'if (false) {',
  },
  {
    name: 'release: a failed tag lookup reads as none',
    file: 'scripts/release.ts',
    find: 'const atHead = releaseAt(strict(tools), commit)',
    replace: 'const atHead = releaseAt(tools.git, commit)',
  },
  {
    name: 'release: two releases at once',
    file: 'scripts/release.ts',
    find: 'return withLock(tools, () => makeRelease(tools, request, bump))',
    replace: 'return makeRelease(tools, request, bump)',
  },
  {
    name: 'release: wrong build version accepted',
    file: 'scripts/release.ts',
    find: 'if (built !== version) {',
    replace: 'if (false) {',
  },
  // --- E1 Stacks & jde-wire safety, classification, preflight, bulk durability, import, & confinement ---
  {
    name: 'jde-wire: classify ERROR status ignored',
    file: 'packages/jde-wire/src/reply-scan.ts',
    find: 'if (FAILED_STATUSES.has(upper)) {',
    replace: 'if (false) {',
  },
  {
    name: 'jde-wire: classify HTTP 400 boundary off by one',
    file: 'packages/jde-wire/src/reply-scan.ts',
    find: 'if (part >= 400) {',
    replace: 'if (part >= 401) {',
  },
  {
    name: 'jde-wire: classify WARNING treated as success',
    file: 'packages/jde-wire/src/reply-scan.ts',
    find: "  if (state.warning) {\n    return 'warning'\n  }",
    replace: "  if (false) {\n    return 'warning'\n  }",
  },
  {
    name: 'jde-wire: classify non-SUCCESS jde__status passes',
    file: 'packages/jde-wire/src/reply-scan.ts',
    find: "if (upper === 'SUCCESS') {\n    return\n  }",
    replace: "if (upper !== '') {\n    return\n  }",
  },
  {
    name: 'jde-wire: classify bare message passes',
    file: 'packages/jde-wire/src/reply.ts',
    find: "return keys.length > 0 && (keys.length !== 1 || keys[0] !== 'message')",
    replace: 'return keys.length > 0',
  },
  {
    name: 'jde-wire: classify non-object reply passes',
    file: 'packages/jde-wire/src/reply-scan.ts',
    find: "if (!isPlainRecord(value)) {\n    return { status: 'invalid', rawSummary }\n  }",
    replace: "if (false) {\n    return { status: 'invalid', rawSummary }\n  }",
  },
  {
    name: 'jde-wire: classify nested ServiceRequest ignored',
    file: 'packages/jde-wire/src/reply-scan.ts',
    find: "return ENVELOPE_DESCENT_KEYS.has(key) || key.startsWith('fs_') || SERVICE_REQUEST_RE.test(key)",
    replace: "return ENVELOPE_DESCENT_KEYS.has(key) || key.startsWith('fs_')",
  },
  {
    name: 'stacks: lint allows mutation on card open',
    file: 'packages/rondo-stacks/src/lint.ts',
    find: "if (trigger === 'onEnter') {",
    replace: 'if (false) {',
  },
  {
    name: 'stacks: lint allows mutation on field change',
    file: 'packages/rondo-stacks/src/lint.ts',
    find: "} else if (trigger === 'onChange') {",
    replace: '} else if (false) {',
  },
  {
    name: 'stacks: lint allows mutation without confirm warning',
    file: 'packages/rondo-stacks/src/lint.ts',
    find: 'const hasConfirm = Boolean(action.confirm || binding.confirmMessage?.trim())',
    replace: 'const hasConfirm = true',
  },
  {
    name: 'stacks: session allows second mutation while reconcile pending',
    file: 'packages/rondo-stacks/src/stack-session.ts',
    find: 'if (this.#blockIfReconcilePending(options.label)) {',
    replace: 'if (false) {',
  },
  {
    name: 'stacks: lint allows unknown orchestration',
    file: 'packages/rondo-stacks/src/lint.ts',
    find: "  if (binding === undefined) {\n    env.findings.push({\n      severity: 'error',\n      code: 'UNKNOWN_ORCHESTRATION',\n      message: `Orchestration binding \"${action.binding}\" is not declared.`,\n      location,\n    })\n    return\n  }",
    replace: '  if (binding === undefined) {\n    return\n  }',
  },
  {
    name: 'stacks: lint allows javascript: docUrl',
    file: 'packages/rondo-stacks/src/lint.ts',
    find: '!webLink(spec.meta.docUrl)',
    replace: 'false',
  },
  {
    name: 'stacks: eval allows prototype traversal',
    file: 'packages/rondo-stacks/src/eval.ts',
    find: 'if (FORBIDDEN_SEGMENTS.has(segment) || current === null || current === undefined) {',
    replace: 'if (current === null || current === undefined) {',
  },
  {
    name: 'stacks: eval Object.hasOwn check removed',
    file: 'packages/rondo-stacks/src/eval.ts',
    find: 'if (!Object.hasOwn(record, segment)) {',
    replace: 'if (false) {',
  },
  {
    name: 'stacks: session does not stop bulk on unknown',
    file: 'packages/rondo-stacks/src/session-bulk.ts',
    find: "  if (res.kind === 'uncertain') {",
    replace: '  if (false) {',
  },
  {
    name: 'stacks: session overwrites unacknowledged ledger',
    file: 'packages/rondo-stacks/src/session-bulk.ts',
    find: 'if (unacknowledged !== undefined) {',
    replace: 'if (false) {',
  },
  {
    name: 'stacks: session retry re-sends unconfirmed rows',
    file: 'packages/rondo-stacks/src/session-bulk.ts',
    find: ".filter((item) => item.status === 'failure')",
    replace: ".filter((item) => item.status !== 'success')",
  },
  {
    name: 'stacks: session ignores OutcomeUnknownError in bulk',
    file: 'packages/rondo-stacks/src/invoke-binding.ts',
    find: "    if (result.thrown.outcome === 'rejected') {",
    replace: '    if (true) {',
  },
  {
    name: 'stacks: session ignores busy Web Lock',
    file: 'packages/rondo-stacks/src/bulk-recovery.ts',
    find: 'if (lock === null || abandoned) {',
    replace: 'if (false) {',
  },
  {
    name: 'stacks: session number max bound ignored',
    file: 'packages/rondo-stacks/src/field-rules.ts',
    find: 'if (rule.max !== undefined && parsed.value > rule.max) {',
    replace: 'if (false) {',
  },
  {
    name: 'stacks: session textarea maxLength ignored',
    file: 'packages/rondo-stacks/src/field-rules.ts',
    find: 'if (measured <= rule.maxLength) {',
    replace: 'if (true) {',
  },
  {
    name: 'stacks: urlParams allowlist bypassed',
    file: 'packages/rondo-stacks/src/table-utils.ts',
    find: 'if (allowed.has(key) && !FORBIDDEN_URL_KEYS.has(key)) {',
    replace: 'if (!FORBIDDEN_URL_KEYS.has(key)) {',
  },
  {
    name: 'stacks: csv export formula injection protection off',
    file: 'packages/rondo-stacks/src/table-utils.ts',
    find: "const safe = FORMULA_PREFIX.test(raw) ? `'${raw}` : raw",
    replace: 'const safe = raw',
  },
  {
    name: 'stacks: fileUpload missing required columns ignored',
    file: 'packages/rondo-stacks/src/file-import.ts',
    find: 'if (missing.length > 0) {',
    replace: 'if (false) {',
  },
  {
    name: 'stacks: fileUpload maxRows cap ignored',
    file: 'packages/rondo-stacks/src/file-import.ts',
    find: 'if (maxRows > 0 && dataRows.length > maxRows) {',
    replace: 'if (false) {',
  },
  {
    name: 'stacks: script runner bypasses mutates capability guard',
    file: 'packages/rondo-stacks/src/script-runner.ts',
    find: "if (binding.mode === 'mutation' && bridge.script.mutates !== true) {",
    replace: 'if (false) {',
  },
  // --- Classic Page packager upload rules ---
  {
    name: 'classic-page: allows forbidden .json or .wasm extension',
    file: 'packages/rondo-packager/src/classic-page.ts',
    find: 'if (ALLOWED_EXTENSIONS.has(extension.toLowerCase())) {',
    replace: 'if (true) {',
  },
  {
    name: 'classic-page: allows zip missing home.html at root',
    file: 'packages/rondo-packager/src/classic-page.ts',
    find: 'if (!paths.includes(ENTRY_FILE)) {',
    replace: 'if (false) {',
  },
  // --- Direct AIS REST transport safety invariants ---
  {
    name: 'ais-rest: allows insecure http endpoint by default',
    file: 'packages/jde-wire/src/operation.ts',
    find: "(options.allowInsecureHttp === true && scheme === 'http')",
    replace: "(scheme === 'http')",
  },
  {
    name: 'ais-rest: silently truncates grid when moreRecords is true',
    file: 'packages/jde-wire/src/grid.ts',
    find: 'if (!allowMoreRecords && hasMoreRecords(form)) {',
    replace: 'if (false) {',
  },
  {
    name: 'ais-rest: treats HTTP 5xx as plain error instead of OutcomeUnknownError',
    file: 'packages/jde-ais/src/ais-rest-client.ts',
    find: 'throw response.status >= 500 ? new OutcomeUnknownError(detail) : new Error(detail)',
    replace: 'throw new Error(detail)',
  },
  {
    name: 'ais-rest: ignores HTTP 444 session expiry',
    file: 'packages/jde-ais/src/ais-rest-client.ts',
    find: "if (response.status === 444 || (authMode === 'bearer' && response.status === 401)) {",
    replace: 'if (false) {',
  },
  // --- JDE Orchestrator Studio safety, concurrency, redaction, & PR gate invariants ---
  {
    name: 'orch: PY/PD write environment gate bypassed',
    file: 'packages/jde-orchestrator/src/studio-write.ts',
    find: '  return pattern.test(environment.trim())',
    replace: '  return true',
  },
  {
    name: 'orch: path traversal allowed in Studio write path',
    file: 'packages/jde-orchestrator/src/studio-write.ts',
    find: "if (path.includes('..') || path.includes('\\\\') || /[\\r\\n]/.test(path)) {",
    replace: 'if (false) {',
  },
  {
    name: 'orch: stale fingerprint conflict ignored on save',
    file: 'packages/jde-orchestrator/src/studio-write.ts',
    find: 'if (currentFp !== undefined && currentFp !== doc.sourceFingerprint) {',
    replace: 'if (false) {',
  },
  {
    name: 'orch: DV hardcoded host hazard ignored on PY/PD promote',
    file: 'packages/jde-orchestrator/src/env-compare.ts',
    find: '  const match = DV_HOST_RE.exec(serialized)\n  if (match) {',
    replace: '  const match = DV_HOST_RE.exec(serialized)\n  if (false && match) {',
  },
  {
    name: 'orch: Golden Trace secret redaction skipped',
    file: 'packages/jde-orchestrator/src/golden-trace.ts',
    find: "out[k] = SENSITIVE_KEY_RE.test(k) ? '[REDACTED]' : redactValue(v)",
    replace: 'out[k] = redactValue(v)',
  },
  {
    name: 'orch: Groovy PR gate ignores diagnostics',
    file: 'packages/rondo-orchestrator/src/orch-git-sync.ts',
    find: "if (d.severity === 'error' || d.severity === 'warning') {",
    replace: 'if (false) {',
  },
  // --- Rugged Handheld Offline FIFO Outbox safety invariants ---
  {
    name: 'offline: flush skips unresolved conflict head-of-line barrier',
    file: 'packages/rondo-stacks/src/offline-queue.ts',
    find: "    const head = live.find(\n      (item) => isOfflineConflictStatus(item.status) || item.status === 'queued',\n    )\n    if (head === undefined || isOfflineConflictStatus(head.status)) {",
    replace:
      "    const head = live.find((item) => item.status === 'queued')\n    if (head === undefined) {",
  },
  {
    name: 'offline: flush drops uncertain unknown JDE reply as success',
    file: 'packages/rondo-stacks/src/offline-queue.ts',
    find: "  if (result.status === 'success') {",
    replace: "  if (result.status !== 'failure') {",
  },
  {
    name: 'offline: flush continues past new conflict instead of halting FIFO',
    file: 'packages/rondo-stacks/src/offline-queue.ts',
    find: '      await persistOfflineItemAsync(settled, store, env)',
    replace:
      '      await deleteJournalIndexRecord({ store, scopeKey: offlineItemScopeKey(specId, pending.id), nowMs: env.now() })',
  },
  // --- Ignition Perspective SCADA OPC-UA tag quality safety invariants ---
  {
    name: 'ignition: bad OPC-UA tag quality allowed through call quality gate',
    file: 'packages/rondo-stacks/src/ignition-tags.ts',
    find: "    const quality = snapshot[key]?.quality ?? 'unknown'\n    if (quality !== 'good') {\n      faults.push({ key, label: tagSpec?.label ?? key, quality })",
    replace:
      "    const quality = snapshot[key]?.quality ?? 'unknown'\n    if (false) {\n      faults.push({ key, label: tagSpec?.label ?? key, quality })",
  },
  {
    name: 'ignition: unknown OPC-UA quality string treated as good',
    file: 'packages/rondo-stacks/src/ignition-tags.ts',
    find: '  if (EXACT_GOOD_LABELS.has(clean)) {',
    replace: '  if (true) {',
  },
  // --- Phase 20 (Waves 1-3) reactive resources, Saga journal, approvals, SPC, & portal gateway ---
  {
    name: 'phase20: reactive resource allowed to invoke mutation',
    file: 'packages/rondo-stacks/src/lint.ts',
    find: "    if (orch.mode === 'mutation') {\n      findings.push({\n        severity: 'error',\n        code: 'RESOURCE_MUTATION_FORBIDDEN',",
    replace:
      "    if (false) {\n      findings.push({\n        severity: 'error',\n        code: 'RESOURCE_MUTATION_FORBIDDEN',",
  },
  {
    name: 'phase20: crash recovery treats dispatched Saga step as safe paused_failed',
    file: 'packages/rondo-stacks/src/run-store.ts',
    find: "const [loaded, bs] = [await loadScopeOrThrow(s, st, 'reload'), resolveBlobStore(env)]",
    replace: "const [loaded, bs] = [await loadScopeOrThrow(s, st, 'live'), resolveBlobStore(env)]",
  },
  {
    name: 'phase20: approval role authority bypassed',
    file: 'packages/rondo-stacks/src/approval-decision.ts',
    find: '    (operatorRole) => operatorRole.trim().toUpperCase() === target,',
    replace: '    () => true,',
  },
  {
    name: 'phase20: SPC window includes non-good PLC/scale samples',
    file: 'packages/rondo-stacks/src/signal-stream.ts',
    find: "    if (sample.quality !== 'good') {\n      continue",
    replace: '    if (false) {\n      continue',
  },
  {
    name: 'phase20: portal gateway skips HMAC signature verification',
    file: 'packages/rondo-packager/src/portal-gateway.ts',
    find: '  if (!constantTimeEquals(sig, expectedSig)) {',
    replace: '  if (false) {',
  },
  {
    name: 'phase20: portal gateway accepts expired signed tokens',
    file: 'packages/rondo-packager/src/portal-gateway.ts',
    find: "  if ((parsed['exp'] as number) + clockSkewMs <= nowMs) {",
    replace: '  if (false) {',
  },
  {
    name: 'phase20: portal gateway allows external invite replay',
    file: 'packages/rondo-packager/src/portal-gateway.ts',
    find: "  if (!consumed) {\n    rt.audit(\n      requestId,\n      'invite',",
    replace: "  if (false) {\n    rt.audit(\n      requestId,\n      'invite',",
  },
  {
    name: 'phase20: portal gateway bypasses kiosk orchestration allowlist',
    file: 'packages/rondo-packager/src/portal-gateway.ts',
    find: "  if (orchestration === '' || !rt.kioskAllow.has(orchestration)) {",
    replace: "  if (orchestration === '') {",
  },
  // --- Wave 0 structural safety invariants ---
  {
    name: 'wave0: offline queue skips pre-dispatch persistence before execute',
    file: 'packages/rondo-stacks/src/offline-queue.ts',
    find: '    await persistOfflineItemAsync(pending, store, env)\n    return { ok: true, entry: pending }',
    replace: '    void pending\n    return { ok: true, entry: pending }',
  },
  {
    name: 'wave0: offline queue reload leaves interrupted dispatching entry active',
    file: 'packages/rondo-stacks/src/offline-queue.ts',
    find: "  if (entry.status === 'pending') {",
    replace: '  if (false) {',
  },
  {
    name: 'wave0: Ignition Gateway checkpoint PUT ignores HTTP error status',
    file: 'packages/rondo-ignition-web/src/runtime-env.ts',
    find: '      if (!res.ok) {\n        throw new Error(`Gateway checkpoint write failed (HTTP ${res.status}) for "${key}".`)\n      }',
    replace:
      '      if (false) {\n        throw new Error(`Gateway checkpoint write failed (HTTP ${res.status}) for "${key}".`)\n      }',
  },
  {
    name: 'wave0: Ignition Gateway lock fails open on non-OK HTTP status',
    file: 'packages/rondo-ignition-web/src/runtime-env.ts',
    find: "    if (!res.ok) {\n      return {\n        kind: 'denied',\n        status: res.status,\n        reason: `Ignition Gateway denied lock acquisition (HTTP ${res.status}).`,\n      }\n    }",
    replace:
      "    if (res.status === 409) {\n      return {\n        kind: 'denied',\n        status: res.status,\n        reason: `Ignition Gateway denied lock acquisition (HTTP ${res.status}).`,\n      }\n    }",
  },
  {
    name: 'wave0: moveBlockToContainer ignores split descendant guard',
    file: 'packages/rondo-stacks/src/block-descriptors.ts',
    find: 'export function blockContainsDescendantId(block: StackBlock, descendantId: string): boolean {\n  for (const child of getBlockChildLists(block)) {\n    if (findBlockInTree(child.blocks, descendantId) !== undefined) {\n      return true\n    }\n  }\n  return false\n}',
    replace:
      'export function blockContainsDescendantId(_block: StackBlock, _descendantId: string): boolean {\n  return false\n}',
  },
  {
    name: 'wave0: parseStackSpec skips recursive card block validation',
    file: 'packages/rondo-stacks/src/spec.ts',
    find: '  card.blocks.forEach((block, blockIdx) =>\n    checkBlock(block, `${path}.blocks[${blockIdx}]`, errors, 0),\n  )',
    replace: '  void card.blocks',
  },
  {
    name: 'wave0: Studio read path allowlist allows query/fragment/encoded traversal smuggling',
    file: 'packages/jde-orchestrator/src/studio.ts',
    find: '    /[\\r\\n?#]/.test(path) ||\n    /%2e/i.test(path) ||\n    /%5c/i.test(path)',
    replace: '    false',
  },
  {
    name: 'wave3: mutation checkpoint discards quarantined corrupt record',
    file: 'packages/rondo-stacks/src/mutation-checkpoint-journal.ts',
    find: '  record: JournalRecord<MutationCheckpointPayload, undefined> | null,\n): MutationCheckpoint | undefined {\n  if (record === null || !isBlockingStatus(record.status)) {',
    replace:
      "  record: JournalRecord<MutationCheckpointPayload, undefined> | null,\n): MutationCheckpoint | undefined {\n  if (record === null || record.status === 'quarantined' || !isBlockingStatus(record.status)) {",
  },
  {
    name: 'waveA: session startup hydration uses runSeq instead of sessionEpoch',
    file: 'packages/rondo-stacks/src/stack-session.ts',
    find: '      const epochTicket = this.#captureEpochTicket()\n      this.#hydrateEffectsForCurrentScope(epochTicket)',
    replace:
      '      const capturedRun = this.#runSeq\n      const baseTicket = this.#captureEpochTicket()\n      const epochTicket: SessionEpochTicket = {\n        ...baseTicket,\n        isCurrent: () => baseTicket.isCurrent() && this.#runSeq === capturedRun,\n        isCurrentScope: () => baseTicket.isCurrentScope() && this.#runSeq === capturedRun,\n        commit: (fn) => (baseTicket.isCurrent() && this.#runSeq === capturedRun ? fn() : undefined),\n        commitInScope: (fn) => (baseTicket.isCurrentScope() && this.#runSeq === capturedRun ? fn() : undefined),\n      }\n      this.#hydrateEffectsForCurrentScope(epochTicket)',
  },
  {
    name: 'waveA: session sync ignores host user/env identity switch',
    file: 'packages/rondo-stacks/src/stack-session.ts',
    find: '      this.#activeSpecId === spec.meta.id &&\n      this.#activeUrlSearch === urlSearch &&\n      this.#activeEnvelopeKey === nextEnvelopeKey',
    replace:
      '      this.#activeSpecId === spec.meta.id &&\n      this.#activeUrlSearch === urlSearch',
  },
  {
    name: 'waveA: transaction post-reply settlement error halts as paused_failed',
    file: 'packages/rondo-stacks/src/transaction-runner.ts',
    find: '    return haltStepRun(\n      dispatchedRun,\n      stepIndex,\n      true,\n      `EnterpriseOne confirmed this step, but saving the local journal failed (${detail}). Receipt retained for automatic recovery.`,',
    replace:
      '    return haltStepRun(\n      dispatchedRun,\n      stepIndex,\n      false,\n      `EnterpriseOne confirmed this step, but saving the local journal failed (${detail}). Receipt retained for automatic recovery.`,',
  },
  {
    name: 'waveA: executeJournalRun dispatches step already marked dispatched',
    file: 'packages/rondo-stacks/src/transaction-runner.ts',
    find: '    if (hasStepInFlightPriorWork(run, step, run.steps[i])) {',
    replace: '    if (false) {',
  },
  {
    name: 'waveA: offline queue settle stops flushing instead of re-reading newly enqueued items',
    file: 'packages/rondo-stacks/src/offline-queue.ts',
    find: "      await bestEffortReleaseTerminalRecord({ store, token: receiptToken, env })\n      return {\n        action: 'continue',\n        syncedDelta: 1,\n        conflictDelta: 0,\n        remaining: settled.remaining,\n      }",
    replace:
      "      await bestEffortReleaseTerminalRecord({ store, token: receiptToken, env })\n      return {\n        action: 'break',\n        syncedDelta: 1,\n        conflictDelta: 0,\n        remaining: settled.remaining,\n      }",
  },
  {
    name: 'waveA: active-dispatch ownership guard skips live reconcile check',
    file: 'packages/durable-effects/src/kernel.ts',
    find: '  if (await isActiveDispatch(store, scopeKey, attemptId)) {',
    replace: '  if (false) {',
  },
  {
    name: 'waveA: hydrateScopedPatchDraft overwrites stale baseFingerprint with server baseline',
    file: 'packages/rondo-orchestrator/src/draft-workspace.ts',
    find: '  const hasBaselineConflict = stored.baseFingerprint !== serverBaseline.fingerprint\n  try {\n    const snapshot = applyWirePatches(serverBaseline.snapshot, stored.patches)\n    return {\n      scope: stored.scope,\n      baseFingerprint: stored.baseFingerprint,',
    replace:
      '  const hasBaselineConflict = false\n  try {\n    const snapshot = applyWirePatches(serverBaseline.snapshot, stored.patches)\n    return {\n      scope: stored.scope,\n      baseFingerprint: serverBaseline.fingerprint,',
  },
  {
    name: 'waveA: parseStackSpec skips card onEnter action validation',
    file: 'packages/rondo-stacks/src/spec.ts',
    find: '  if (card.onEnter !== undefined) {\n    checkActionList(card.onEnter, `${path}.onEnter`, errors, 0)\n  }',
    replace:
      '  if (card.onEnter !== undefined && !Array.isArray(card.onEnter)) {\n    errors.push(`${path}.onEnter must be an array.`)\n  }',
  },
  {
    name: 'waveB: dispatchPreparedMutation swallows OutcomeUnknownError as failure',
    file: 'packages/rondo-stacks/src/prepared-dispatch.ts',
    find: '      isRejectedError: isThrownNotSentRejection,',
    replace: '      isRejectedError: () => true,',
  },
  {
    name: 'waveB: session reconcile gate ignores paused_unconfirmed transaction runs',
    file: 'packages/rondo-stacks/src/stack-session.ts',
    find: "    const unconfirmedTx = this.#journalRuns.find((run) => run.status === 'paused_unconfirmed')",
    replace: '    const unconfirmedTx = undefined',
  },
  {
    name: 'waveB: script runner sends further mutations after an unknown write',
    file: 'packages/rondo-stacks/src/script-runner.ts',
    find: "      if (binding.mode === 'mutation' && worstStatus === 'unknown') {",
    replace: '      if (false) {',
  },
  {
    name: 'waveB: Ed25519 verifier accepts invalid signature',
    file: 'packages/rondo-stacks/src/spec-signing.ts',
    find: '  if (!verified) {',
    replace: '  if (false) {',
  },
  {
    name: 'waveC: session FSM accepts START_WORK while reconciling',
    file: 'packages/rondo-stacks/src/session-fsm.ts',
    find: "  reconciling: new Set(['ACK_RECONCILE', 'CHANGE_CONTEXT', 'RESET']),",
    replace: "  reconciling: new Set(['ACK_RECONCILE', 'CHANGE_CONTEXT', 'RESET', 'START_WORK']),",
  },
  {
    name: 'waveD: walkStackSpec skips top-level resources/signals/transactions/approvals',
    file: 'packages/rondo-stacks/src/stack-ir.ts',
    find: 'export function walkStackSpec(spec: StackSpec, visitor: StackSpecVisitor): void {\n  walkTopLevelSpecSections(spec, visitor)',
    replace:
      'export function walkStackSpec(spec: StackSpec, visitor: StackSpecVisitor): void {\n  void walkTopLevelSpecSections',
  },
  {
    name: 'waveE: decisionBar view model drops post-decision reject reason reset',
    file: 'packages/rondo-stacks/src/block-viewmodels.ts',
    find: "    onSuccess: [{ type: 'setState', key: reasonKey, value: '' }],",
    replace: '    onSuccess: [],',
  },
  {
    name: 'waveF: resolveHostTrustPolicy omits signature enforcement in Production PD',
    file: 'packages/rondo-stacks/src/host-controller.ts',
    find: '    requireSignature: nonProduction ? options?.requireSignature : true,',
    replace: '    requireSignature: nonProduction ? options?.requireSignature : false,',
  },
  {
    name: 'waveF: nativePerspectiveOnly skips unsupported feature fail-closed guard',
    file: 'packages/rondo-packager/src/ignition-project.ts',
    find: '  const unsupported = findNativePerspectiveUnsupportedReasons(spec)\n  if (unsupported.length > 0) {',
    replace:
      '  const unsupported = findNativePerspectiveUnsupportedReasons(spec)\n  if (false && unsupported.length > 0) {',
  },
  // --- Wave A9 Audit #9 P0 safety mutants ---
  {
    name: 'waveA9: connection secret isolation allows saveScopedDraft to persist secret patches',
    file: 'packages/rondo-orchestrator/src/draft-workspace.ts',
    find: "    if (\n      options.scope.componentId === 'connection' &&\n      (!isWirePathEditable('connection', formatWirePath(validated.path)) ||\n        isConnectionSecretWirePath(options.baselineSnapshot, validated.path))\n    ) {",
    replace: '    if (false) {',
  },
  {
    name: 'waveA9: workflow confirmWorkflowAction accepts bare success reply without explicit target/state or readback',
    file: 'packages/jde-orchestrator/src/studio-write.ts',
    find: '  const ok =\n    (valid && hasExplicitWorkflowConfirm(rec, active, expected)) ||\n    (valid && (await verifyWorkflowActionReadback(readClient, expected)))',
    replace: '  const ok = valid',
  },
  {
    name: 'waveA9: ZIP import commitStagedImport skips per-object-type assertImportAuthority',
    file: 'packages/jde-orchestrator/src/studio-write.ts',
    find: '      await assertImportAuthority(options.readClient, selectedFiles, stagedTypesById.get(uniqueId))',
    replace: '      void selectedFiles',
  },
  {
    name: 'waveA9: effects.ts skips schedule/widget orchestrationName dependency edge',
    file: 'packages/rondo-orchestrator/src/effects.ts',
    find: "  if (omwObjectName && words('schedule widget').includes(key)) {",
    replace: '  if (false) {',
  },
  {
    name: 'waveA9: studio-gateway classifies execute routes as read, bypassing write gating and 444 replay block',
    file: 'packages/rondo-packager/src/studio-gateway.ts',
    find: "      const isMutating = kind === 'write' || kind === 'execute'",
    replace: "      const isMutating = kind === 'write'",
  },
  // --- Wave A10 Audit #10 P0 safety mutants ---
  {
    name: 'waveA10: studio-gateway skips pre-normalization %2e%2e and dot-segment path-traversal guard',
    file: 'packages/rondo-packager/src/studio-gateway.ts',
    find: "  if (isUnsafeRawUpstreamPath(upstreamPath, rawPath)) {\n    return { kind: 'denied', auditPath: rawPath }\n  }",
    replace:
      "  if (false && isUnsafeRawUpstreamPath(upstreamPath, rawPath)) {\n    return { kind: 'denied', auditPath: rawPath }\n  }",
  },
  // --- Wave A11 Audit #11 P0 safety mutants ---
  {
    name: 'waveA11: terminal run cleanup releases claims and deletes the head before the plan',
    file: 'packages/rondo-stacks/src/run-plan.ts',
    find: '  const deletedPlan = pe !== null && (await del(pe))\n  const rel = await Promise.all(term.map((token) => relTerm({ store, token, env })))\n  const delSubs = await Promise.all(recs.filter((e) => e.key !== headKey).map(del))\n  const delHead = await Promise.all(recs.filter((e) => e.key === headKey).map(del))',
    replace:
      '  const rel = await Promise.all(term.map((token) => relTerm({ store, token, env })))\n  const delSubs = await Promise.all(recs.filter((e) => e.key !== headKey).map(del))\n  const delHead = await Promise.all(recs.filter((e) => e.key === headKey).map(del))\n  const deletedPlan = pe !== null && (await del(pe))',
  },
  {
    name: 'waveA11: studio-gateway forwards an upstream redirect instead of refusing it',
    file: 'packages/rondo-packager/src/studio-gateway.ts',
    find: '  return isUpstreamRedirect(res)\n',
    replace: '  return false && isUpstreamRedirect(res)\n',
  },
]
