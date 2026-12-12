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
  readonly tags?: Readonly<Record<string, IgnitionExportTagSpec>> | undefined
}

export interface IgnitionProjectOptions {
  readonly spec: IgnitionExportSpecLike
  readonly version: string
  readonly mode?: 'baked' | 'catalog' | undefined
  readonly projectName?: string | undefined
  readonly connectionProfile?: string | undefined
  readonly pageRoute?: string | undefined
  readonly includeJythonHooks?: boolean | undefined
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

  const viewDir = `com.inductiveautomation.perspective/views/E1Stacks/${viewSlug}`
  const pageCfgDir = 'com.inductiveautomation.perspective/page-config'
  const hooksDir = 'ignition/script-python/e1_stacks/hooks'
  const pageTitle = mode === 'catalog' ? 'JD Edwards Stack Launcher' : options.spec.meta.title

  const files: Record<string, string> = {
    'project.json': `${JSON.stringify(
      {
        title: projectName,
        description:
          mode === 'catalog'
            ? 'JD Edwards EnterpriseOne Mode A Stack Player Launcher (E1 Stacks)'
            : `${options.spec.meta.title} — Baked JD Edwards Stack (${options.version})`,
        parent: '',
        enabled: true,
        inheritable: false,
      },
      null,
      2,
    )}\n`,
    [`${viewDir}/view.json`]: buildPerspectiveViewJson({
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
    files[`${hooksDir}/code.py`] = JYTHON_HOOKS_PY
    files[`${hooksDir}/resource.json`] = ignitionResourceManifest(['code.py'])
  }

  return files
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
