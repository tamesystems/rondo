import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { chromium, defineConfig } from '@playwright/test'

function findChrome(): string | undefined {
  const env = process.env
  const candidates = [
    env['CHROME_PATH'],
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    env['PROGRAMFILES'] === undefined
      ? undefined
      : join(env['PROGRAMFILES'], 'Google', 'Chrome', 'Application', 'chrome.exe'),
    env['PROGRAMFILES(X86)'] === undefined
      ? undefined
      : join(env['PROGRAMFILES(X86)'], 'Google', 'Chrome', 'Application', 'chrome.exe'),
    env['PROGRAMFILES(X86)'] === undefined
      ? undefined
      : join(env['PROGRAMFILES(X86)'], 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ].filter((path): path is string => typeof path === 'string' && path !== '')
  return candidates.find((path) => existsSync(path))
}

const bundledChromium = chromium.executablePath()
const executablePath = findChrome() ?? (existsSync(bundledChromium) ? bundledChromium : undefined)

const witnessReport = process.env['RONDO_E2E_WITNESS_REPORT']

export default defineConfig({
  testDir: resolve(import.meta.dirname),
  testMatch: ['journeys/**/*.spec.ts', 'breadth/**/*.spec.ts'],
  outputDir: join(tmpdir(), 'rondo-e2e-results'),
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter:
    witnessReport === undefined || witnessReport === ''
      ? [['list']]
      : [['list'], [resolve(import.meta.dirname, 'playwright-witness-reporter.ts')]],
  use: {
    headless: true,
    viewport: { width: 1000, height: 900 },
    launchOptions: {
      ...(executablePath === undefined ? {} : { executablePath }),
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    },
    screenshot: 'only-on-failure',
    trace: 'off',
  },
})
