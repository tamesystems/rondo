import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vite-plus/test'

import {
  buildExtractorConfigObject,
  discoverTypedExportEntries,
  extractExportedSymbolNames,
  isEcosystemPackageDir,
  reportFileNameForSubpath,
  verifySubpathForgottenExports,
} from './api-report.ts'

describe('api-report helpers', () => {
  it('identifies ecosystem packages without matching product packages', () => {
    expect(isEcosystemPackageDir('jde-wire')).toBe(true)
    expect(isEcosystemPackageDir('jde-ais')).toBe(true)
    expect(isEcosystemPackageDir('durable-effects')).toBe(true)
    expect(isEcosystemPackageDir('floor-io')).toBe(true)
    expect(isEcosystemPackageDir('rondo-host')).toBe(false)
    expect(isEcosystemPackageDir('rondo-stacks')).toBe(false)
  })

  it('generates deterministic per-subpath report filenames', () => {
    expect(reportFileNameForSubpath('@tamesystems/jde-wire', '.')).toBe('jde-wire.api.md')
    expect(reportFileNameForSubpath('@tamesystems/jde-wire', './zod')).toBe('jde-wire.zod.api.md')
    expect(reportFileNameForSubpath('@tamesystems/durable-effects', './node-sqlite')).toBe(
      'durable-effects.node-sqlite.api.md',
    )
  })

  it('discovers typed subpaths from publishConfig.exports and skips bin & package.json entries', () => {
    const entries = discoverTypedExportEntries({
      name: '@tamesystems/jde-testing',
      bin: {
        'jde-fixtures': './dist/cli.mjs',
      },
      publishConfig: {
        exports: {
          './msw': { types: './dist/msw.d.mts', default: './dist/msw.mjs' },
          './cli': { types: './dist/cli.d.mts', default: './dist/cli.mjs' },
          './package.json': './package.json',
          '.': { types: './dist/index.d.mts', default: './dist/index.mjs' },
        },
      },
    })

    expect(entries).toEqual([
      {
        subpath: '.',
        isRoot: true,
        typesPath: './dist/index.d.mts',
        reportFileName: 'jde-testing.api.md',
      },
      {
        subpath: './msw',
        isRoot: false,
        typesPath: './dist/msw.d.mts',
        reportFileName: 'jde-testing.msw.api.md',
      },
    ])
  })

  it('disables rollups, docModel, and tsdocMetadata and enforces root errors cleanly', () => {
    const rootConfig = buildExtractorConfigObject({
      packageFolder: '/tmp/pkg',
      entry: {
        subpath: '.',
        isRoot: true,
        typesPath: './dist/index.d.mts',
        reportFileName: 'jde-wire.api.md',
      },
      reportFolder: '/tmp/pkg/etc',
      tempFolder: '/tmp/tmp',
    })

    expect(rootConfig.dtsRollup?.enabled).toBe(false)
    expect(rootConfig.docModel?.enabled).toBe(false)
    expect(rootConfig.tsdocMetadata?.enabled).toBe(false)
    expect(rootConfig.messages?.extractorMessageReporting?.['ae-forgotten-export']).toEqual({
      logLevel: 'error',
      addToApiReportFile: false,
    })
    expect(rootConfig.messages?.extractorMessageReporting?.['ae-missing-release-tag']).toEqual({
      logLevel: 'error',
      addToApiReportFile: false,
    })

    const subConfig = buildExtractorConfigObject({
      packageFolder: '/tmp/pkg',
      entry: {
        subpath: './zod',
        isRoot: false,
        typesPath: './dist/zod.d.mts',
        reportFileName: 'jde-wire.zod.api.md',
      },
      reportFolder: '/tmp/pkg/etc',
      tempFolder: '/tmp/tmp',
    })
    expect(subConfig.messages?.extractorMessageReporting?.['ae-forgotten-export']).toEqual({
      logLevel: 'warning',
      addToApiReportFile: true,
    })
  })

  it('mechanically verifies cross-subpath ae-forgotten-export warnings against root exports', () => {
    const rootReport = [
      'export interface JdeBrowseGrid { readonly form: string; }',
      'export declare class JdeError extends Error {}',
      'export declare function isJdeSuccess(value: unknown): boolean;',
    ].join('\n')

    expect(extractExportedSymbolNames(rootReport)).toEqual(
      new Set(['JdeBrowseGrid', 'JdeError', 'isJdeSuccess']),
    )

    const okSubpathReport =
      '// Warning: (ae-forgotten-export) The symbol "JdeBrowseGrid" needs to be exported by the entry point zod.d.mts'
    expect(verifySubpathForgottenExports(rootReport, okSubpathReport, 'jde-wire (./zod)')).toEqual(
      [],
    )

    const leakySubpathReport =
      '// Warning: (ae-forgotten-export) The symbol "InternalSecretHelper" needs to be exported by the entry point zod.d.mts'
    expect(
      verifySubpathForgottenExports(rootReport, leakySubpathReport, 'jde-wire (./zod)'),
    ).toEqual([
      'jde-wire (./zod): ae-forgotten-export symbol "InternalSecretHelper" is NOT exported from the package root; export it or fix the leak',
    ])
  })

  it('records the additive WirePatch transfer union member in the jde-orchestrator API report', () => {
    const report = readFileSync(
      new URL('../packages/jde-orchestrator/etc/jde-orchestrator.api.md', import.meta.url),
      'utf8',
    )
    expect(report).toContain('readonly op: "transfer";')
    expect(report).toContain('readonly fromPath: readonly WirePathSegment[];')
    expect(report).toContain('readonly fromIndex: number;')
    expect(report).toContain('readonly path: readonly WirePathSegment[];')
    expect(report).toContain('readonly index: number;')
  })
})
