import { createBrowserZip, type BrowserZipEntry } from './browser-zip.ts'

// Isomorphic Ignition 8.3 Perspective Project generator (Mode B baked & Mode A Launcher).
// Runs in both Studio's browser Export modal and Node CLI (`scripts/bake-stack.ts`, `scripts/eject-stack.ts`).

export interface IgnitionExportTagSpec {
  readonly label: string
  readonly defaultPath?: string | undefined
  readonly mode: 'read' | 'write'
  readonly dataType?: 'string' | 'number' | 'boolean' | undefined
  readonly requireGoodQuality?: boolean | undefined
}

export interface IgnitionExportSpecLike {
  readonly version: 1
  readonly meta: {
    readonly id: string
    readonly title: string
    readonly subtitle?: string | undefined
    readonly description?: string | undefined
  }
  readonly orchestrations?:
    | Readonly<
        Record<string, { readonly name?: string | undefined; readonly mode?: string | undefined }>
      >
    | undefined
  readonly tags?: Readonly<Record<string, IgnitionExportTagSpec>> | undefined
  readonly transactions?: Readonly<Record<string, unknown>> | undefined
  readonly scripts?: Readonly<Record<string, unknown>> | undefined
  readonly approvals?: Readonly<Record<string, unknown>> | undefined
  readonly cards?: readonly unknown[] | undefined
}

export interface IgnitionProjectOptions {
  readonly spec: IgnitionExportSpecLike
  readonly version: string
  readonly mode?: 'baked' | 'catalog' | undefined
  readonly projectName?: string | undefined
  readonly connectionProfile?: string | undefined
  readonly pageRoute?: string | undefined
  readonly includeJythonHooks?: boolean | undefined
  /** Zero-`.modl` fallback: compile Tier-1 cards into native `ia.*` Perspective views + Jython safety library. */
  readonly nativePerspectiveOnly?: boolean | undefined
}

export interface IgnitionGatewayPushOptions {
  readonly gatewayUrl: string
  readonly apiToken: string
  readonly projectName: string
  readonly zipBytes: Uint8Array
  readonly allowInsecureHttp?: boolean | undefined
  /** Verifies the imported project is present via Gateway readback (defaults to `true`). */
  readonly verifyReadback?: boolean | undefined
  readonly fetch?: typeof globalThis.fetch | undefined
}

export interface IgnitionGatewayPushResult {
  readonly gatewayUrl: string
  readonly projectName: string
  readonly statusCode: number
  readonly byteLength: number
  readonly verifiedReadback: boolean
}

export interface IgnitionBrowserZipResult {
  readonly filename: string
  readonly bytes: Uint8Array
  readonly files: readonly string[]
}

function sanitizeViewSlug(raw: string): string {
  const clean = raw
    .trim()
    .replaceAll(/[^A-Za-z0-9_-]+/g, '-')
    .replaceAll(/^-+|-+$/g, '')
  return clean !== '' ? clean : 'E1Stack'
}

export function defaultIgnitionProjectName(spec: IgnitionExportSpecLike): string {
  const slug = sanitizeViewSlug(spec.meta.id)
    .split('-')
    .map((part) => (part ? `${part[0]?.toUpperCase() ?? ''}${part.slice(1)}` : ''))
    .join('')
  return `E1Stacks_${slug || 'App'}`
}

function ignitionResourceManifest(files: readonly string[]): string {
  return `${JSON.stringify(
    {
      scope: 'G',
      version: 1,
      restricted: false,
      overridable: true,
      files,
      attributes: {
        lastModification: {
          actor: 'e1-pages-studio',
          timestamp: '2026-01-01T00:00:00Z',
        },
        lastModificationSignature: 'e1-stacks-generated',
      },
    },
    null,
    2,
  )}\n`
}

function buildPerspectiveTagPropConfig(
  tags: Readonly<Record<string, IgnitionExportTagSpec>> | undefined,
): Record<string, unknown> {
  const propConfig: Record<string, unknown> = {
    'props.theme': {
      binding: {
        type: 'property',
        config: { path: 'session.props.theme' },
      },
    },
  }
  for (const [key, tagSpec] of Object.entries(tags ?? {})) {
    if (tagSpec.mode !== 'read' || !tagSpec.defaultPath) {
      continue
    }
    propConfig[`props.tagInputs.${key}.value`] = {
      binding: {
        type: 'tag',
        config: {
          mode: 'direct',
          tagPath: tagSpec.defaultPath,
          fallbackDelay: 2.5,
        },
      },
    }
    propConfig[`props.tagInputs.${key}.quality`] = {
      binding: {
        type: 'tag',
        config: {
          mode: 'direct',
          tagPath: `${tagSpec.defaultPath}.Quality`,
          fallbackDelay: 2.5,
        },
      },
    }
  }
  return propConfig
}

function buildTagDefaults(tags: Readonly<Record<string, IgnitionExportTagSpec>> | undefined): {
  readonly tagInputs: Record<
    string,
    { readonly value: null; readonly quality: string; readonly sourcePath?: string }
  >
  readonly tagOutputs: Record<string, string>
} {
  const tagInputs: Record<
    string,
    { readonly value: null; readonly quality: string; readonly sourcePath?: string }
  > = {}
  const tagOutputs: Record<string, string> = {}
  for (const [key, tagSpec] of Object.entries(tags ?? {})) {
    if (tagSpec.mode === 'read') {
      tagInputs[key] = {
        value: null,
        quality: 'Unknown',
        ...(tagSpec.defaultPath ? { sourcePath: tagSpec.defaultPath } : {}),
      }
    } else {
      tagOutputs[key] = tagSpec.defaultPath ?? `[default]E1Stacks/${key}`
    }
  }
  return { tagInputs, tagOutputs }
}

function buildPerspectiveViewJson(options: {
  readonly spec: IgnitionExportSpecLike
  readonly mode: 'baked' | 'catalog'
  readonly connectionProfile: string
  readonly includeJythonHooks: boolean
}): string {
  const { tagInputs, tagOutputs } = buildTagDefaults(options.spec.tags)
  const componentEvents = options.includeJythonHooks
    ? {
        onMutationSuccess: {
          config: {
            script: '\te1_stacks.hooks.handle_mutation_success(self, event)\n',
          },
          scope: 'G',
          type: 'script',
        },
        onMutationUnconfirmed: {
          config: {
            script: '\te1_stacks.hooks.handle_mutation_unconfirmed(self, event)\n',
          },
          scope: 'G',
          type: 'script',
        },
        onMutationFailure: {
          config: {
            script: '\te1_stacks.hooks.handle_mutation_failure(self, event)\n',
          },
          scope: 'G',
          type: 'script',
        },
      }
    : {}

  const view = {
    custom: {},
    params: {},
    props: {
      defaultSize: { width: 1280, height: 800 },
    },
    root: {
      type: 'ia.container.flex',
      meta: { name: 'root' },
      props: { direction: 'column', style: { height: '100%', width: '100%' } },
      children: [
        {
          type: 'e1.stacks.player',
          meta: { name: 'E1StackPlayer' },
          position: { grow: 1, shrink: 0, basis: '100%' },
          props: {
            mode: options.mode,
            stackId: options.spec.meta.id,
            viewport: 'hmi',
            theme: 'light',
            connectionProfile: options.connectionProfile,
            bakedSpec: options.mode === 'baked' ? options.spec : null,
            tagInputs,
            tagOutputs,
          },
          propConfig: buildPerspectiveTagPropConfig(options.spec.tags),
          events: { component: componentEvents },
        },
      ],
    },
  }
  return `${JSON.stringify(view, null, 2)}\n`
}

const JYTHON_SAFETY_LIBRARY_PY = `# Auto-generated JD Edwards E1 Stacks Zero-.modl Safety Library (Jython 2.7.4 / Ignition Perspective).
# Enforces non-negotiable JDE invariants: outcome classification, WARNING/5xx -> unconfirmed (no auto-retry),
# leading-zero string preservation, and OPC-UA Good tag quality gating before any AIS mutation.

import system

LOGGER = system.util.getLogger("e1.stacks.safety")


def classify_jde_outcome(status_code, body):
\t"""Classifies an AIS HTTP status + parsed JSON dict into 'success', 'failure', or 'unknown'."""
\tif status_code is None or int(status_code) >= 500 or int(status_code) == 408:
\t\treturn {"status": "unknown", "retryable": False, "message": "HTTP %s: check JD Edwards before retrying." % status_code}
\tif int(status_code) in (401, 403, 444):
\t\treturn {"status": "failure", "retryable": False, "sessionExpired": True, "message": "JD Edwards session expired."}
\tif not isinstance(body, dict):
\t\treturn {"status": "unknown", "retryable": False, "message": "Unreadable AIS response; reconcile in JD Edwards."}
\tjde_status = str(body.get("jde__status", "")).upper()
\tif "WARN" in jde_status:
\t\treturn {"status": "unknown", "retryable": False, "message": "JD Edwards returned WARNING; verify record before retrying."}
\tif "ERROR" in jde_status or int(status_code) >= 400:
\t\treturn {"status": "failure", "retryable": False, "message": str(body.get("message", "JD Edwards rejected the request."))}
\treturn {"status": "success", "retryable": False, "message": "Confirmed by JD Edwards."}


def check_required_tags_good(tag_paths):
\t"""Blocks dispatch if any declared PLC tag is non-Good quality (never coerces Bad tags to 0 or '')."""
\tif not tag_paths:
\t\treturn {"ok": True, "faults": []}
\tqvs = system.tag.readBlocking(list(tag_paths))
\tfaults = []
\tfor idx, qv in enumerate(qvs):
\t\tif qv is None or not qv.quality.isGood():
\t\t\tfaults.append("%s (%s)" % (tag_paths[idx], str(qv.quality) if qv else "Unknown"))
\treturn {"ok": len(faults) == 0, "faults": faults}


def invoke_safe_mutation(ais_url, orch_name, payload, required_tag_paths=None, headers=None):
\t"""Checks OPC-UA tag quality, dispatches a single non-retried POST to AIS, and classifies outcome."""
\tgate = check_required_tags_good(required_tag_paths or [])
\tif not gate["ok"]:
\t\treturn {"status": "failure", "message": "PLC tag quality fault: %s" % ", ".join(gate["faults"])}
\tclient = system.net.httpClient(timeout=30000)
\turl = "%s/jderest/orchestrator/%s" % (ais_url.rstrip("/"), orch_name)
\ttry:
\t\tresp = client.post(url, data=payload, headers=headers or {})
\t\ttry:
\t\t\tbody = resp.json
\t\texcept Exception:
\t\t\tbody = None
\t\treturn classify_jde_outcome(resp.statusCode, body)
\texcept Exception as ex:
\t\tLOGGER.warn("AIS mutation uncertain for %s: %s" % (orch_name, str(ex)))
\t\treturn {"status": "unknown", "retryable": False, "message": "Connection lost mid-write; reconcile in JD Edwards."}
`

function nativeFieldComponentType(kind: string): string {
  if (kind === 'number' || kind === 'quantity') {
    return 'ia.input.numeric-entry-field'
  }
  return kind === 'select' ? 'ia.input.dropdown' : 'ia.input.text-field'
}

function nativeBannerHeading(block: Record<string, unknown>, id: string): string {
  if (typeof block.title === 'string') {
    return block.title
  }
  return typeof block.message === 'string' ? block.message : `Block ${id}`
}

const NATIVE_PERSPECTIVE_SUPPORTED_KINDS: ReadonlySet<string> = new Set([
  'banner',
  'form',
  'table',
  'facts',
  'metrics',
  'actions',
  'section',
  'split',
])

function collectUnsupportedBlockKinds(blocks: readonly unknown[], found: Set<string>): void {
  for (const raw of blocks) {
    if (typeof raw !== 'object' || raw === null) {
      continue
    }
    const blk = raw as Record<string, unknown>
    const kind = typeof blk.kind === 'string' ? blk.kind : ''
    if (kind !== '' && !NATIVE_PERSPECTIVE_SUPPORTED_KINDS.has(kind)) {
      found.add(kind)
    }
    if (Array.isArray(blk.blocks)) {
      collectUnsupportedBlockKinds(blk.blocks, found)
    }
    if (Array.isArray(blk.left)) {
      collectUnsupportedBlockKinds(blk.left, found)
    }
    if (Array.isArray(blk.right)) {
      collectUnsupportedBlockKinds(blk.right, found)
    }
  }
}

function hasNonEmptyMap(record: Readonly<Record<string, unknown>> | undefined): boolean {
  return record !== undefined && Object.keys(record).length > 0
}

function collectCardUnsupportedBlockKinds(cards: readonly unknown[]): readonly string[] {
  const found = new Set<string>()
  for (const card of cards) {
    if (typeof card === 'object' && card !== null) {
      const blocks = (card as Record<string, unknown>).blocks
      if (Array.isArray(blocks)) {
        collectUnsupportedBlockKinds(blocks, found)
      }
    }
  }
  return [...found].toSorted()
}

/**
 * Checks whether a StackSpec can be compiled safely with `--native-perspective-only` (zero `.modl`).
 * Returns human-readable blocking reasons when the spec requires the full `e1.stacks.player` runtime.
 */
export function findNativePerspectiveUnsupportedReasons(
  spec: IgnitionExportSpecLike,
): readonly string[] {
  const reasons: string[] = []
  const cards = Array.isArray(spec.cards) ? spec.cards : []
  if (cards.length > 1) {
    reasons.push(`multi-card navigation (${cards.length} cards)`)
  }
  if (hasNonEmptyMap(spec.transactions)) {
    reasons.push('durable multi-step transactions')
  }
  if (hasNonEmptyMap(spec.scripts)) {
    reasons.push('confined Psychoscript scripts')
  }
  if (hasNonEmptyMap(spec.approvals)) {
    reasons.push('multi-tier approval policies')
  }
  const unsupportedKinds = collectCardUnsupportedBlockKinds(cards)
  if (unsupportedKinds.length > 0) {
    reasons.push(`unsupported native Perspective blocks: ${unsupportedKinds.join(', ')}`)
  }
  return reasons
}

function buildNativeButtonJythonScript(
  button: Record<string, unknown>,
  spec: IgnitionExportSpecLike,
): string {
  const requiredTagPaths = Object.entries(spec.tags ?? {})
    .filter(([, tag]) => tag.mode === 'read' && tag.requireGoodQuality !== false)
    .map(([key, tag]) => tag.defaultPath?.trim() || `[default]E1Stacks/${spec.meta.id}/${key}`)
  const rawActions = Array.isArray(button.actions) ? button.actions : []
  const callAction = rawActions.find(
    (entry): entry is Record<string, unknown> =>
      typeof entry === 'object' &&
      entry !== null &&
      (entry as Record<string, unknown>).type === 'callOrchestration',
  )
  const bindingKey = typeof callAction?.binding === 'string' ? callAction.binding : ''
  const orchName = spec.orchestrations?.[bindingKey]?.name ?? bindingKey
  if (orchName !== '') {
    return `\ta = self.view.custom.get("aisBaseUrl", "")\n\te1_stacks.safety.invoke_safe_mutation(a, ${JSON.stringify(orchName)}, {}, ${JSON.stringify(requiredTagPaths)})\n`
  }
  return `\te1_stacks.safety.check_required_tags_good(${JSON.stringify(requiredTagPaths)})\n`
}

function compileNativePerspectiveBlock(
  block: Record<string, unknown>,
  idx: number,
  spec: IgnitionExportSpecLike,
): Record<string, unknown> {
  const kind = typeof block.kind === 'string' ? block.kind : 'banner'
  const id = typeof block.id === 'string' ? block.id : `blk_${idx}`
  if (kind === 'form' && Array.isArray(block.fields)) {
    const fieldNodes = block.fields.map((rawField, fIdx) => {
      const f = (rawField ?? {}) as Record<string, unknown>
      const fKind = typeof f.kind === 'string' ? f.kind : 'text'
      const fLabel = typeof f.label === 'string' ? f.label : `Field ${fIdx + 1}`
      const fId = typeof f.id === 'string' ? f.id : `field_${fIdx}`
      return {
        type: 'ia.container.flex',
        meta: { name: `FieldWrap_${fId}` },
        props: { direction: 'column', style: { gap: '4px', marginBottom: '8px' } },
        children: [
          { type: 'ia.display.label', meta: { name: `Label_${fId}` }, props: { text: fLabel } },
          {
            type: nativeFieldComponentType(fKind),
            meta: { name: `Input_${fId}` },
            props: { placeholder: typeof f.placeholder === 'string' ? f.placeholder : '' },
          },
        ],
      }
    })
    const actionNodes = Array.isArray(block.actions)
      ? block.actions.map((rawBtn, bIdx) => {
          const b = (rawBtn ?? {}) as Record<string, unknown>
          const bLabel = typeof b.label === 'string' ? b.label : `Action ${bIdx + 1}`
          return {
            type: 'ia.input.button',
            meta: { name: `Btn_${typeof b.id === 'string' ? b.id : bIdx}` },
            props: { text: bLabel, primary: b.variant === 'primary' },
            events: {
              component: {
                onActionPerformed: {
                  config: {
                    script: buildNativeButtonJythonScript(b, spec),
                  },
                  scope: 'G',
                  type: 'script',
                },
              },
            },
          }
        })
      : []
    return {
      type: 'ia.container.flex',
      meta: { name: `Form_${id}` },
      props: { direction: 'column', style: { padding: '12px', gap: '8px' } },
      children: [...fieldNodes, ...actionNodes],
    }
  }
  if (kind === 'table') {
    const title = typeof block.title === 'string' ? block.title : 'Records'
    return {
      type: 'ia.display.table',
      meta: { name: `Table_${id}` },
      props: {
        data: [],
        pager: { top: false, bottom: true },
        emptyMessage: { noData: { text: `No ${title} loaded` } },
      },
    }
  }
  return {
    type: 'ia.display.label',
    meta: { name: `Banner_${id}` },
    props: { text: nativeBannerHeading(block, id) },
  }
}

function buildNativePerspectiveViewJson(spec: IgnitionExportSpecLike): string {
  const unsupported = findNativePerspectiveUnsupportedReasons(spec)
  if (unsupported.length > 0) {
    throw new Error(
      `Cannot compile "${spec.meta.title}" with --native-perspective-only because it uses features requiring the E1Stacks.modl Perspective runtime: ${unsupported.join('; ')}. Export without --native-perspective-only instead.`,
    )
  }
  const firstCard = Array.isArray(spec.cards)
    ? (spec.cards[0] as Record<string, unknown> | undefined)
    : undefined
  const rawBlocks = Array.isArray(firstCard?.blocks) ? firstCard.blocks : []
  const children = [
    {
      type: 'ia.display.label',
      meta: { name: 'StackTitle' },
      props: {
        text: spec.meta.title,
        style: { fontSize: '20px', fontWeight: '700', marginBottom: '12px' },
      },
    },
    ...rawBlocks.map((b, idx) =>
      compileNativePerspectiveBlock((b ?? {}) as Record<string, unknown>, idx, spec),
    ),
  ]
  const view = {
    custom: { stackId: spec.meta.id, exporter: 'rondo-native-perspective-only' },
    params: {},
    props: { defaultSize: { width: 1280, height: 800 } },
    root: {
      type: 'ia.container.flex',
      meta: { name: 'root' },
      props: {
        direction: 'column',
        style: { height: '100%', width: '100%', padding: '16px', gap: '12px' },
      },
      children,
    },
  }
  return `${JSON.stringify(view, null, 2)}\n`
}

const JYTHON_HOOKS_PY = `# Auto-generated JD Edwards E1 Stacks Perspective event hooks (Ignition 8.3).
# Customize these functions to drive plant-floor stack lights, alarm journals, or MES audit logs.

import system

LOGGER = system.util.getLogger("e1.stacks.hooks")


def handle_mutation_success(component, event):
\t"""Called after JD Edwards confirms a write orchestration succeeded."""
\torch = event.get("orchestration", "")
\tLOGGER.info("JDE mutation confirmed: %s (%s ms)" % (orch, event.get("durationMs", 0)))


def handle_mutation_unconfirmed(component, event):
\t"""Called when a JDE write settles to Unconfirmed (HTTP 5xx, timeout, or WARNING)."""
\torch = event.get("orchestration", "")
\tLOGGER.warn("JDE mutation UNCONFIRMED — operator reconciliation required: %s" % orch)


def handle_mutation_failure(component, event):
\t"""Called when JD Edwards rejects a write or OPC-UA tag quality gate blocks dispatch."""
\torch = event.get("orchestration", "")
\tLOGGER.warn("JDE mutation rejected/blocked: %s — %s" % (orch, event.get("message", "")))
`

function buildIgnitionProjectReadme(options: {
  readonly projectName: string
  readonly mode: 'baked' | 'catalog'
  readonly specId: string
  readonly pageRoute: string
  readonly connectionProfile: string
  readonly version: string
}): string {
  const modeSummary =
    options.mode === 'catalog'
      ? 'Mode A — Dynamic JDE Catalog Launcher'
      : `Mode B — Baked Stack (${options.specId})`
  return [
    `# ${options.projectName} (Ignition 8.3 Perspective Project)`,
    '',
    `- **Mode:** ${modeSummary}`,
    `- **Perspective Route:** \`${options.pageRoute}\``,
    `- **Gateway Connection Profile:** \`${options.connectionProfile}\``,
    `- **Generated by:** E1 Pages Studio (${options.version})`,
    '',
    '## Prerequisites',
    '1. Install the signed `E1Stacks.modl` module on your Ignition 8.3+ Gateway.',
    `2. Configure JDE AIS Connection Profile \`${options.connectionProfile}\` under Gateway Config → E1 Stacks.`,
    '3. Import this `.zip` via Gateway Config → Projects → Import Project (or commit to Ignition 8.3 Git storage).',
    '',
  ].join('\n')
}

function normalizePageRoute(raw: string | undefined, viewSlug: string): string {
  const trimmed = raw?.trim() || `/e1/${viewSlug}`
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`
}

function buildProjectJsonText(
  projectName: string,
  mode: 'baked' | 'catalog',
  title: string,
  version: string,
  nativeOnly: boolean,
): string {
  const bakedLabel = nativeOnly ? 'Zero-.modl Native Perspective' : 'Baked JD Edwards Stack'
  const description =
    mode === 'catalog'
      ? 'JD Edwards EnterpriseOne Mode A Stack Player Launcher (E1 Stacks)'
      : `${title} — ${bakedLabel} (${version})`
  return `${JSON.stringify({ title: projectName, description, parent: '', enabled: true, inheritable: false }, null, 2)}\n`
}

/**
 * Generates an Ignition 8.3 file-based Perspective project file map for Mode B (baked)
 * or Mode A (catalog launcher), complete with `project.json`, Perspective `view.json`,
 * `resource.json` manifests, `page-config`, and Jython event hooks.
 */
export function buildIgnitionProjectFiles(
  options: IgnitionProjectOptions,
): Readonly<Record<string, string>> {
  const mode = options.mode ?? 'baked'
  const viewSlug = sanitizeViewSlug(mode === 'catalog' ? 'Launcher' : options.spec.meta.id)
  const projectName = options.projectName?.trim() || defaultIgnitionProjectName(options.spec)
  const connectionProfile = options.connectionProfile?.trim() || 'default'
  const pageRoute = normalizePageRoute(options.pageRoute, viewSlug)
  const includeJythonHooks = options.includeJythonHooks !== false
  const nativeOnly = options.nativePerspectiveOnly === true

  const viewDir = `com.inductiveautomation.perspective/views/E1Stacks/${viewSlug}`
  const pageCfgDir = 'com.inductiveautomation.perspective/page-config'
  const pageTitle = mode === 'catalog' ? 'JD Edwards Stack Launcher' : options.spec.meta.title

  const files: Record<string, string> = {
    'project.json': buildProjectJsonText(
      projectName,
      mode,
      options.spec.meta.title,
      options.version,
      nativeOnly,
    ),
    [`${viewDir}/view.json`]: nativeOnly
      ? buildNativePerspectiveViewJson(options.spec)
      : buildPerspectiveViewJson({
          spec: options.spec,
          mode,
          connectionProfile,
          includeJythonHooks,
        }),
    [`${viewDir}/resource.json`]: ignitionResourceManifest(['view.json']),
    [`${pageCfgDir}/config.json`]: `${JSON.stringify(
      {
        pages: { [pageRoute]: { title: pageTitle, viewPath: `E1Stacks/${viewSlug}` } },
        sharedDocks: { cornerPriority: 'top-bottom' },
      },
      null,
      2,
    )}\n`,
    [`${pageCfgDir}/resource.json`]: ignitionResourceManifest(['config.json']),
    'README.md': buildIgnitionProjectReadme({
      projectName,
      mode,
      specId: options.spec.meta.id,
      pageRoute,
      connectionProfile,
      version: options.version,
    }),
  }

  if (includeJythonHooks) {
    files['ignition/script-python/e1_stacks/hooks/code.py'] = JYTHON_HOOKS_PY
    files['ignition/script-python/e1_stacks/hooks/resource.json'] = ignitionResourceManifest([
      'code.py',
    ])
  }

  if (nativeOnly) {
    files['ignition/script-python/e1_stacks/safety/code.py'] = JYTHON_SAFETY_LIBRARY_PY
    files['ignition/script-python/e1_stacks/safety/resource.json'] = ignitionResourceManifest([
      'code.py',
    ])
  }

  return files
}

function tryParseJsonObject(rawText: string): Record<string, unknown> | undefined {
  const trimmed = rawText.trim()
  if (trimmed === '' || !trimmed.startsWith('{')) {
    return undefined
  }
  try {
    const parsed: unknown = JSON.parse(trimmed)
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined
  } catch {
    return undefined
  }
}

function assertIgnitionPushBodyClean(rawText: string, projectName: string): void {
  const rec = tryParseJsonObject(rawText)
  if (rec === undefined) {
    return
  }
  const status = typeof rec['status'] === 'string' ? rec['status'].trim().toUpperCase() : ''
  const errorText = typeof rec['error'] === 'string' ? rec['error'].trim() : ''
  const hasErrors =
    rec['success'] === false ||
    status === 'ERROR' ||
    status === 'FAILED' ||
    errorText !== '' ||
    (Array.isArray(rec['errors']) && rec['errors'].length > 0)
  if (hasErrors) {
    throw new Error(
      errorText || `Ignition Gateway reported an import failure for "${projectName}".`,
    )
  }
}

async function verifyIgnitionProjectReadback(options: {
  readonly fetcher: typeof globalThis.fetch
  readonly cleanUrl: string
  readonly token: string
  readonly projectName: string
}): Promise<void> {
  const findEndpoint = `${options.cleanUrl}/data/api/v1/projects/find/${encodeURIComponent(options.projectName)}`
  const readback = await options.fetcher(findEndpoint, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      'X-Ignition-API-Token': options.token,
    },
  })
  if (!readback.ok) {
    throw new Error(
      `Ignition Gateway accepted the upload, but readback verification for "${options.projectName}" failed (HTTP ${readback.status}). Check the Gateway before retrying.`,
    )
  }
  const text = (await readback.text().catch(() => '')).trim()
  assertIgnitionPushBodyClean(text, options.projectName)
  if (text.startsWith('{')) {
    try {
      const rec = JSON.parse(text) as Record<string, unknown>
      if (typeof rec['name'] === 'string' && rec['name'].trim() !== options.projectName) {
        throw new Error(
          `Ignition Gateway readback returned project "${rec['name'].trim()}" instead of "${options.projectName}".`,
        )
      }
    } catch (caught: unknown) {
      if (caught instanceof Error && caught.message.includes('readback returned project')) {
        throw caught
      }
    }
  }
}

/**
 * Pushes a baked Ignition 8.3 Perspective Project `.zip` directly to an Ignition 8.3 Gateway
 * via its OpenAPI REST API using an RBAC API token (`X-Ignition-API-Token`), validating the
 * reply payload and confirming presence via Gateway readback.
 */
export async function pushIgnitionProjectToGateway(
  options: IgnitionGatewayPushOptions,
): Promise<IgnitionGatewayPushResult> {
  const cleanUrl = options.gatewayUrl.trim().replace(/\/+$/, '')
  if (
    !cleanUrl.startsWith('https://') &&
    !(options.allowInsecureHttp && cleanUrl.startsWith('http://'))
  ) {
    throw new Error(
      'Ignition Gateway URL must use https:// (set allowInsecureHttp only on non-prod dev Gateways).',
    )
  }
  const token = options.apiToken.trim()
  if (token === '') {
    throw new Error(
      'An Ignition 8.3 RBAC API token (IGNITION_API_TOKEN) is required to push projects.',
    )
  }
  const fetcher = options.fetch ?? globalThis.fetch
  const endpoint = `${cleanUrl}/data/api/v1/projects/import/${encodeURIComponent(options.projectName)}`
  const bodyBytes = new Uint8Array(options.zipBytes)
  const response = await fetcher(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/zip',
      'X-Ignition-API-Token': token,
    },
    body: bodyBytes,
  })
  const rawBody = await response.text().catch(() => '')
  if (!response.ok) {
    const snippet = rawBody.trim().slice(0, 200)
    throw new Error(
      `Ignition 8.3 REST push failed (HTTP ${response.status}): ${snippet || response.statusText}`,
    )
  }
  assertIgnitionPushBodyClean(rawBody, options.projectName)
  const verifyReadback = options.verifyReadback !== false
  if (verifyReadback) {
    await verifyIgnitionProjectReadback({
      fetcher,
      cleanUrl,
      token,
      projectName: options.projectName,
    })
  }
  return {
    gatewayUrl: cleanUrl,
    projectName: options.projectName,
    statusCode: response.status,
    byteLength: options.zipBytes.byteLength,
    verifiedReadback: verifyReadback,
  }
}

/** Builds an importable Ignition 8.3 Perspective Project `.zip` directly in browsers or Node. */
export async function bakeIgnitionProjectBrowserZip(
  options: IgnitionProjectOptions,
): Promise<IgnitionBrowserZipResult> {
  const fileMap = buildIgnitionProjectFiles(options)
  const encoder = new TextEncoder()
  const entries: BrowserZipEntry[] = Object.entries(fileMap)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([path, content]) => ({ path, data: encoder.encode(content) }))
  const bytes = await createBrowserZip(entries)
  const slug = sanitizeViewSlug(
    options.mode === 'catalog' ? 'e1-stacks-launcher' : options.spec.meta.id,
  )
  return {
    filename: `${slug}-ignition-${options.version}.zip`,
    bytes,
    files: entries.map((e) => e.path),
  }
}
