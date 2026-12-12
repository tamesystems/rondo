import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { createZip, type ZipEntry } from '../packages/rondo-packager/src/zip.ts'

export interface JdeSetupKitOptions {
  readonly version: string
  readonly projectName?: string | undefined
  readonly productCode?: string | undefined
  readonly environment?: string | undefined
  readonly includeWarehouse?: boolean | undefined
}

export interface JdeSetupKitResult {
  readonly outputZipPath: string
  readonly manifestPath: string
  readonly fileCount: number
  readonly byteLength: number
  readonly files: readonly string[]
}

interface UdoOrchestrationTemplate {
  readonly omwObjectName: string
  readonly description: string
  readonly mode: 'query' | 'mutation'
  readonly securityRoles: readonly string[]
  readonly inputs: readonly {
    readonly name: string
    readonly type: string
    readonly required: boolean
  }[]
  readonly stepSummary: readonly string[]
}

const F55STACKS_COLUMNS = [
  {
    alias: 'KY',
    column: 'F55STACKS_KY',
    type: 'String',
    length: 40,
    primaryKey: true,
    purpose: 'Unique Stack ID (meta.id)',
  },
  {
    alias: 'ROLE',
    column: 'F55STACKS_ROLE',
    type: 'String',
    length: 15,
    primaryKey: true,
    purpose: 'Authorized EnterpriseOne role (*ALL, WH_OP, etc.)',
  },
  {
    alias: 'DL01',
    column: 'F55STACKS_DL01',
    type: 'String',
    length: 60,
    primaryKey: false,
    purpose: 'Display title (meta.title)',
  },
  {
    alias: 'DESC',
    column: 'F55STACKS_DESC',
    type: 'String',
    length: 120,
    primaryKey: false,
    purpose: 'Short subtitle / operator description',
  },
  {
    alias: 'CAT',
    column: 'F55STACKS_CAT',
    type: 'String',
    length: 30,
    primaryKey: false,
    purpose: 'Launcher category',
  },
  {
    alias: 'OBNM',
    column: 'F55STACKS_OBNM',
    type: 'String',
    length: 60,
    primaryKey: false,
    purpose: 'GT55STACKS Media Object key',
  },
  {
    alias: 'MODE',
    column: 'F55STACKS_MODE',
    type: 'String',
    length: 10,
    primaryKey: false,
    purpose: 'QUERY or MUTATION',
  },
  {
    alias: 'STAT',
    column: 'F55STACKS_STAT',
    type: 'String',
    length: 12,
    primaryKey: false,
    purpose: 'DRAFT or PUBLISHED',
  },
  {
    alias: 'VER',
    column: 'F55STACKS_VER',
    type: 'String',
    length: 20,
    primaryKey: false,
    purpose: 'Semantic version (e.g. 1.0.0)',
  },
  {
    alias: 'USER',
    column: 'F55STACKS_USER',
    type: 'String',
    length: 10,
    primaryKey: false,
    purpose: 'Last publishing JDE user ID',
  },
  {
    alias: 'UPMJ',
    column: 'F55STACKS_UPMJ',
    type: 'Date',
    length: 6,
    primaryKey: false,
    purpose: 'Last updated Julian date',
  },
  {
    alias: 'UPMT',
    column: 'F55STACKS_UPMT',
    type: 'Numeric',
    length: 6,
    primaryKey: false,
    purpose: 'Last updated time',
  },
] as const

const CATALOG_ORCHESTRATIONS: readonly UdoOrchestrationTemplate[] = [
  {
    omwObjectName: 'E1STACKS_ORCH_USERROLES',
    description: 'Return active EnterpriseOne security roles for a user from V95921 (F95921).',
    mode: 'query',
    securityRoles: ['*PUBLIC'],
    inputs: [{ name: 'USER', type: 'String', required: true }],
    stepSummary: ['DataRequest V95921 where FRUSER = USER returning FRROLE'],
  },
  {
    omwObjectName: 'E1STACKS_ORCH_STACKLIST',
    description: 'Return published Rondo Stacks authorized for a given JDE role from F55STACKS.',
    mode: 'query',
    securityRoles: ['*PUBLIC'],
    inputs: [{ name: 'ROLE', type: 'String', required: true }],
    stepSummary: [
      'DataRequest V55STACKS where ROLE = ROLE and STAT = PUBLISHED returning KY,DL01,DESC,CAT,OBNM,MODE,STAT,VER',
    ],
  },
  {
    omwObjectName: 'E1STACKS_ORCH_GETSPEC',
    description: 'Load validated StackSpec JSON or signed envelope from GT55STACKS Media Object.',
    mode: 'query',
    securityRoles: ['*PUBLIC'],
    inputs: [{ name: 'NAME', type: 'String', required: true }],
    stepSummary: ['AttachmentRequest GT55STACKS GetText with key NAME'],
  },
  {
    omwObjectName: 'E1STACKS_ORCH_PUBLISH',
    description:
      'Upsert F55STACKS catalog row and write versioned GT55STACKS Media Object text (Admin only).',
    mode: 'mutation',
    securityRoles: ['E1STACKS_ADMIN'],
    inputs: [
      { name: 'STACK_ID', type: 'String', required: true },
      { name: 'STACK_TITLE', type: 'String', required: true },
      { name: 'STACK_DESC', type: 'String', required: false },
      { name: 'CATEGORY', type: 'String', required: false },
      { name: 'ROLE', type: 'String', required: true },
      { name: 'VERSION', type: 'String', required: true },
      { name: 'MODE', type: 'String', required: true },
      { name: 'STATUS', type: 'String', required: true },
      { name: 'NOTES', type: 'String', required: false },
      { name: 'SPEC_JSON', type: 'String', required: true },
    ],
    stepSummary: [
      'AttachmentRequest GT55STACKS PutText under key ${STACK_ID}_v${VERSION}',
      'TableUpdate F55STACKS upsert KY=STACK_ID, ROLE=ROLE, VER=VERSION, STAT=STATUS, OBNM=${STACK_ID}_v${VERSION}',
    ],
  },
  {
    omwObjectName: 'E1STACKS_ORCH_ROLLBACK',
    description:
      'Repoint F55STACKS active pointer to a previously archived GT55STACKS version key (Admin only).',
    mode: 'mutation',
    securityRoles: ['E1STACKS_ADMIN'],
    inputs: [
      { name: 'STACK_ID', type: 'String', required: true },
      { name: 'TARGET_VERSION', type: 'String', required: true },
      { name: 'REASON', type: 'String', required: true },
    ],
    stepSummary: [
      'AttachmentRequest GT55STACKS verify key ${STACK_ID}_v${TARGET_VERSION}',
      'TableUpdate F55STACKS set VER=TARGET_VERSION, OBNM=${STACK_ID}_v${TARGET_VERSION} where KY=STACK_ID',
    ],
  },
]

const WAREHOUSE_ORCHESTRATIONS: readonly UdoOrchestrationTemplate[] = [
  {
    omwObjectName: 'ORCH_STOCK_LOOKUP',
    description:
      'Query F41021 on-hand item availability by BranchPlant, ItemNumber, and optional Location.',
    mode: 'query',
    securityRoles: ['WH_OP'],
    inputs: [
      { name: 'BranchPlant', type: 'String', required: true },
      { name: 'ItemNumber', type: 'String', required: true },
      { name: 'Location', type: 'String', required: false },
    ],
    stepSummary: ['DataRequest F41021 returning LOCN, LOTN, PQOH, UOM1'],
  },
  {
    omwObjectName: 'ORCH_INVENTORY_TRANSFER',
    description: 'Post Inventory Transfer via P4113 / W4113A.',
    mode: 'mutation',
    securityRoles: ['WH_OP'],
    inputs: [
      { name: 'BranchPlant', type: 'String', required: true },
      { name: 'ItemNumber', type: 'String', required: true },
      { name: 'FromLocation', type: 'String', required: true },
      { name: 'ToLocation', type: 'String', required: true },
      { name: 'LotNumber', type: 'String', required: false },
      { name: 'Quantity', type: 'Numeric', required: true },
      { name: 'UnitOfMeasure', type: 'String', required: false },
    ],
    stepSummary: ['FormRequest P4113_W4113A Inventory Transfer'],
  },
  {
    omwObjectName: 'ORCH_PO_OPEN_LINES',
    description: 'Query open Purchase Order lines from F4311.',
    mode: 'query',
    securityRoles: ['WH_OP'],
    inputs: [
      { name: 'BranchPlant', type: 'String', required: true },
      { name: 'OrderNumber', type: 'String', required: true },
      { name: 'OrderType', type: 'String', required: false },
    ],
    stepSummary: ['DataRequest F4311 returning LNID, LITM, DSC1, UOPN, UOM, LOCN'],
  },
  {
    omwObjectName: 'ORCH_PO_RECEIPT',
    description: 'Post Purchase Order Receipt via P4312 / W4312F.',
    mode: 'mutation',
    securityRoles: ['WH_OP'],
    inputs: [
      { name: 'BranchPlant', type: 'String', required: true },
      { name: 'OrderNumber', type: 'String', required: true },
      { name: 'OrderType', type: 'String', required: true },
      { name: 'LineNumber', type: 'String', required: true },
      { name: 'ReceiveQuantity', type: 'Numeric', required: true },
      { name: 'Location', type: 'String', required: true },
      { name: 'LotNumber', type: 'String', required: false },
    ],
    stepSummary: ['FormRequest P4312_W4312F PO Receipts'],
  },
  {
    omwObjectName: 'ORCH_CYCLE_COUNT_LINES',
    description: 'Query Cycle Count sheet lines from F4141.',
    mode: 'query',
    securityRoles: ['WH_OP'],
    inputs: [
      { name: 'BranchPlant', type: 'String', required: true },
      { name: 'CycleNumber', type: 'String', required: true },
      { name: 'Location', type: 'String', required: false },
    ],
    stepSummary: ['DataRequest F4141 returning LITM, LOCN, LOTN, TQOH, UOM1'],
  },
  {
    omwObjectName: 'ORCH_CYCLE_COUNT_POST',
    description: 'Post physical Cycle Count quantity (0 allowed) via P41240 / W41240A.',
    mode: 'mutation',
    securityRoles: ['WH_OP'],
    inputs: [
      { name: 'BranchPlant', type: 'String', required: true },
      { name: 'CycleNumber', type: 'String', required: true },
      { name: 'ItemNumber', type: 'String', required: true },
      { name: 'Location', type: 'String', required: true },
      { name: 'LotNumber', type: 'String', required: false },
      { name: 'CountedQuantity', type: 'Numeric', required: true },
    ],
    stepSummary: ['FormRequest P41240_W41240A Cycle Count Entry'],
  },
]

function sha256Hex(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex')
}

function buildUdoJson(
  template: UdoOrchestrationTemplate,
  productCode: string,
  version: string,
): string {
  const payload = {
    schema: 'rondo-jde-udo-v1',
    udoType: 'ORCH',
    omwObjectName: template.omwObjectName,
    productCode,
    version,
    description: template.description,
    mode: template.mode,
    recommendedSecurityRoles: template.securityRoles,
    orchestration: {
      name: template.omwObjectName,
      description: template.description,
      inputFormat: 'inputs',
      inputs: template.inputs.map((inp) => ({
        name: inp.name,
        type: inp.type,
        required: inp.required,
      })),
      orchestrationSteps: template.stepSummary.map((summary, idx) => ({
        sequence: idx + 1,
        type: 'ServiceRequest',
        name: `${template.omwObjectName}_STEP_${idx + 1}`,
        description: summary,
      })),
    },
  }
  return `${JSON.stringify(payload, null, 2)}\n`
}

function buildImportScript(projectName: string): string {
  return `#!/usr/bin/env node
// Guarded DV-only UDO import helper for ${projectName}.
// Usage:
//   JDE_STUDIO_URL=https://ais.dv.example.com JDE_STUDIO_TOKEN=<token> JDE_ENV=JDV920 node scripts/import-udos.mjs [--dry-run]

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const dryRun = process.argv.includes('--dry-run')
const baseUrl = (process.env.JDE_STUDIO_URL || '').replace(/\\/$/, '')
const token = process.env.JDE_STUDIO_TOKEN || ''
const envName = process.env.JDE_ENV || 'JDV920'

if (!/^J?DV|DEV|SANDBOX/i.test(envName)) {
  process.stderr.write(\`Refusing direct UDO import into non-DV environment "\${envName}". Promote through OMW instead.\\n\`)
  process.exit(1)
}

const manifest = JSON.parse(readFileSync(resolve(import.meta.dirname, '..', 'omw-project.manifest.json'), 'utf8'))
const udos = manifest.objects.filter((o) => o.objectType === 'UDO_ORCH')

if (dryRun || !baseUrl || !token) {
  process.stdout.write(\`[dry-run] Would import \${udos.length} UDO definitions from \${manifest.projectName} into \${envName}\\n\`)
  for (const item of udos) {
    process.stdout.write(\`  - \${item.name} (\${item.path})\\n\`)
  }
  if (!dryRun) {
    process.stderr.write('Set JDE_STUDIO_URL (HTTPS) and JDE_STUDIO_TOKEN to execute import.\\n')
    process.exit(1)
  }
  process.exit(0)
}

if (!baseUrl.startsWith('https://')) {
  process.stderr.write('JDE_STUDIO_URL must use https://\\n')
  process.exit(1)
}

for (const item of udos) {
  const udoBody = readFileSync(resolve(import.meta.dirname, '..', item.path), 'utf8')
  const res = await fetch(\`\${baseUrl}/jderest/studio/udo/save/ORCH\`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'jde-AIS-Auth': token,
      'jde-AIS-Auth-Device': 'JDE__Studio',
    },
    body: udoBody,
  })
  if (!res.ok) {
    process.stderr.write(\`Failed importing \${item.name}: HTTP \${res.status}\\n\`)
    process.exit(1)
  }
  process.stdout.write(\`Imported \${item.name} -> HTTP \${res.status}\\n\`)
}
`
}

function buildCncRunbook(
  projectName: string,
  productCode: string,
  version: string,
  environment: string,
  udoNames: readonly string[],
): string {
  return `# CNC Import Runbook — ${projectName} (v${version})

- **OMW Project:** \`${projectName}\`
- **Product Code:** \`${productCode}\`
- **Initial Target Environment:** \`${environment}\`
- **Minimum Tools Release:** JD Edwards EnterpriseOne Tools 9.2.26+

## 1. Create Data Dictionary & Database Objects (OMW)
1. Create OMW Project \`${projectName}\` in \`${environment}\`.
2. Create Table \`F55STACKS\` from \`schema/F55STACKS.table.json\` (Primary Key: \`KY\`, \`ROLE\`) and generate in DV/PY/PD (\`GH9011\`).
3. Create Business View \`V55STACKS\` from \`schema/V55STACKS.view.json\`.
4. Create Media Object Data Structure \`GT55STACKS\` from \`schema/GT55STACKS.gt.json\` (Key 1: \`OBNM\`).

## 2. Import Orchestrator Studio UDO Definitions
Import each JSON definition under \`udo/\` via Orchestrator Studio **Tools → Import** or run the DV-only helper:
\`\`\`sh
JDE_STUDIO_URL=https://ais.dv.example.com JDE_STUDIO_TOKEN=<token> JDE_ENV=${environment} node scripts/import-udos.mjs --dry-run
\`\`\`

Included UDO objects:
${udoNames.map((n) => `- \`${n}\``).join('\n')}

## 3. UDO Security & Verification
1. Grant **View + Run** security (\`P00950\` / \`P98220U\`) on query orchestrations to operator roles.
2. Restrict \`E1STACKS_ORCH_PUBLISH\` and \`E1STACKS_ORCH_ROLLBACK\` strictly to \`E1STACKS_ADMIN\`.
3. Open Rondo Studio → **Health** and verify all 5 read-only probes pass before promoting \`${projectName}\` via OMW (\`DV → PY → PD\`).
`
}

/** Builds deterministic, importable JDE OMW manifest, schema specs, UDO JSONs, and CNC runbook. */
export function buildJdeSetupKitFiles(options: JdeSetupKitOptions): Record<string, string> {
  const projectName = (options.projectName?.trim() || 'E1STACKS_BASE').toUpperCase()
  const productCode = (options.productCode?.trim() || '55').toUpperCase()
  const environment = (options.environment?.trim() || 'JDV920').toUpperCase()
  const includeWarehouse = options.includeWarehouse ?? true
  const udos = includeWarehouse
    ? [...CATALOG_ORCHESTRATIONS, ...WAREHOUSE_ORCHESTRATIONS]
    : [...CATALOG_ORCHESTRATIONS]

  const files: Record<string, string> = {}

  files['schema/F55STACKS.table.json'] = `${JSON.stringify(
    {
      schema: 'rondo-jde-table-v1',
      objectType: 'TBLE',
      name: 'F55STACKS',
      productCode,
      description: 'Rondo Mode A Published Stacks Catalog',
      primaryKey: ['KY', 'ROLE'],
      columns: F55STACKS_COLUMNS,
    },
    null,
    2,
  )}\n`

  files['schema/V55STACKS.view.json'] = `${JSON.stringify(
    {
      schema: 'rondo-jde-bsvw-v1',
      objectType: 'BSVW',
      name: 'V55STACKS',
      baseTable: 'F55STACKS',
      productCode,
      description: 'Business View over F55STACKS for AIS DataBrowse',
      columns: F55STACKS_COLUMNS.map((c) => c.column),
    },
    null,
    2,
  )}\n`

  files['schema/GT55STACKS.gt.json'] = `${JSON.stringify(
    {
      schema: 'rondo-jde-gt-v1',
      objectType: 'GT',
      name: 'GT55STACKS',
      productCode,
      description:
        'Media Object Data Structure storing validated StackSpec JSON or signed envelopes',
      keys: [
        {
          sequence: 1,
          alias: 'OBNM',
          description: 'Media Object key (<STACK_ID> or <STACK_ID>_v<VERSION>)',
        },
      ],
      maxRecommendedBytes: 512_000,
    },
    null,
    2,
  )}\n`

  for (const udo of udos) {
    files[`udo/${udo.omwObjectName}.udo.json`] = buildUdoJson(udo, productCode, options.version)
  }

  files['scripts/import-udos.mjs'] = buildImportScript(projectName)
  files['CNC_IMPORT_RUNBOOK.md'] = buildCncRunbook(
    projectName,
    productCode,
    options.version,
    environment,
    udos.map((u) => u.omwObjectName),
  )

  const objectEntries = [
    {
      objectType: 'TBLE',
      name: 'F55STACKS',
      productCode,
      path: 'schema/F55STACKS.table.json',
      sha256: sha256Hex(files['schema/F55STACKS.table.json']),
    },
    {
      objectType: 'BSVW',
      name: 'V55STACKS',
      productCode,
      path: 'schema/V55STACKS.view.json',
      sha256: sha256Hex(files['schema/V55STACKS.view.json']),
    },
    {
      objectType: 'GT',
      name: 'GT55STACKS',
      productCode,
      path: 'schema/GT55STACKS.gt.json',
      sha256: sha256Hex(files['schema/GT55STACKS.gt.json']),
    },
    ...udos.map((u) => {
      const path = `udo/${u.omwObjectName}.udo.json`
      return {
        objectType: 'UDO_ORCH',
        name: u.omwObjectName,
        productCode,
        mode: u.mode,
        securityRoles: u.securityRoles,
        path,
        sha256: sha256Hex(files[path] ?? ''),
      }
    }),
  ]

  files['omw-project.manifest.json'] = `${JSON.stringify(
    {
      schema: 'rondo-omw-kit-v1',
      projectName,
      productCode,
      version: options.version,
      initialEnvironment: environment,
      toolsMinimum: '9.2.26',
      objects: objectEntries,
    },
    null,
    2,
  )}\n`

  return files
}

/** Writes the customer installer kit as an exploded directory + deterministic `.zip` (OMW `.par`-style archive). */
export function writeJdeSetupKitBundle(
  options: JdeSetupKitOptions & { readonly outputDir: string },
): JdeSetupKitResult {
  const files = buildJdeSetupKitFiles(options)
  const outRoot = resolve(options.outputDir)
  const explodedDir = join(outRoot, `rondo-jde-setup-kit-${options.version}`)
  mkdirSync(explodedDir, { recursive: true })

  const sortedPaths = Object.keys(files).sort()
  const zipEntries: ZipEntry[] = []
  for (const relPath of sortedPaths) {
    const content = files[relPath] ?? ''
    const targetFile = join(explodedDir, relPath)
    mkdirSync(dirname(targetFile), { recursive: true })
    writeFileSync(targetFile, content, 'utf8')
    zipEntries.push({ path: relPath, data: Buffer.from(content, 'utf8') })
  }

  const zipBytes = createZip(zipEntries)
  const outputZipPath = join(outRoot, `rondo-jde-setup-kit-${options.version}.zip`)
  writeFileSync(outputZipPath, zipBytes)

  return {
    outputZipPath,
    manifestPath: join(explodedDir, 'omw-project.manifest.json'),
    fileCount: sortedPaths.length,
    byteLength: zipBytes.byteLength,
    files: sortedPaths,
  }
}

function parseCliFlag(args: readonly string[], prefix: string): string | undefined {
  const found = args.find((arg) => arg.startsWith(prefix))
  return found ? found.slice(prefix.length) : undefined
}

const isMain =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isMain) {
  const args = process.argv.slice(2)
  const version = parseCliFlag(args, '--version=') ?? '1.0.0'
  const outDir = parseCliFlag(args, '--out=') ?? resolve(process.cwd(), 'release/jde-setup-kit')
  const projectName = parseCliFlag(args, '--project=')
  const productCode = parseCliFlag(args, '--product=')
  const environment = parseCliFlag(args, '--env=')
  const includeWarehouse = !args.includes('--catalog-only')
  const result = writeJdeSetupKitBundle({
    version,
    outputDir: outDir,
    projectName,
    productCode,
    environment,
    includeWarehouse,
  })
  process.stdout.write(
    `Built JDE Setup Kit (${result.fileCount} files, ${result.byteLength} bytes): ${result.outputZipPath}\n`,
  )
}
