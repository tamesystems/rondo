import type { ServerResponse } from 'node:http'

import {
  checkProductionConfig,
  type ProductionConfigCheckOptions,
} from '@tamesystems/jde-classic-page'
import {
  findChrome,
  resolveStaticDistFile,
  runInHeadlessE1Shell,
  startInteractiveE1Shell as jdeStartInteractiveE1Shell,
  type E1ShellOptions,
  type E1ShellServer,
  type HeadlessE1ShellOptions,
} from '@tamesystems/jde-classic-page/testing'

import {
  renderInteractiveE1Shell,
  RONDO_E1_SHELL_DEFAULT_FIXTURES,
  type InteractiveShellOptions,
} from './e1-shell-html.ts'

// Reusable EnterpriseOne Classic Page iframe shell harness delegating to
// `@tamesystems/jde-classic-page` and `@tamesystems/jde-classic-page/testing`.

export {
  checkProductionConfig,
  findChrome,
  renderInteractiveE1Shell,
  runInHeadlessE1Shell,
  type HeadlessE1ShellOptions as HeadlessSmokeOptions,
  type InteractiveShellOptions,
  type ProductionConfigCheckOptions,
}

export type InteractiveShellServerOptions = E1ShellOptions

/** Serves a static file from `distDir`, refusing paths that escape it. */
export function serveStaticDist(
  distDir: string,
  requestPath: string,
  response: ServerResponse,
): void {
  const resolved = resolveStaticDistFile(distDir, requestPath)
  if (resolved === undefined) {
    response.writeHead(404).end()
    return
  }
  response.writeHead(200, { 'Content-Type': resolved.contentType }).end(resolved.data)
}

/** Starts a loopback interactive EnterpriseOne JAS shell serving `distDir` in a same-origin iframe. */
export function startInteractiveE1Shell(
  options: InteractiveShellServerOptions,
): Promise<E1ShellServer> {
  return jdeStartInteractiveE1Shell({
    ...options,
    fixtures: {
      ...RONDO_E1_SHELL_DEFAULT_FIXTURES,
      ...options.fixtures,
    },
  })
}
