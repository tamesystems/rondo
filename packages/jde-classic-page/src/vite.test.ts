import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { Plugin, ProxyOptions } from 'vite-plus'
import { afterEach, describe, expect, it } from 'vite-plus/test'

import {
  aisProxy,
  buildVersion,
  classicPageEntry,
  classicPagePlugin,
  createAisProxyConfig,
  loadDotEnvFiles,
  parseDevProxy,
  parseProxyPath,
  versionMeta,
  type ClassicPageBundleAsset,
  type ClassicPagePluginContext,
} from './vite.ts'

describe('parseProxyPath and parseDevProxy', () => {
  it('validates VITE_AIS_PROXY_PATH and AIS_* env settings', () => {
    expect(parseProxyPath({})).toBeUndefined()
    expect(parseProxyPath({ VITE_AIS_PROXY_PATH: '/ais' })).toBe('/ais')
    expect(() => parseProxyPath({ VITE_AIS_PROXY_PATH: '/ais/' })).toThrow(/no trailing slash/)

    expect(parseDevProxy({})).toBeUndefined()
    expect(
      parseDevProxy({
        VITE_AIS_PROXY_PATH: '/ais',
        AIS_URL: 'https://ais.example.com:9200',
        AIS_USERNAME: 'JDEUSER',
        AIS_PASSWORD: 'secret with spaces',
        AIS_INSECURE_TLS: 'true',
      }),
    ).toEqual({
      path: '/ais',
      target: 'https://ais.example.com:9200',
      insecureTls: true,
      auth: 'JDEUSER:secret with spaces',
    })
  })

  it('rejects partial credentials or invalid TLS flags', () => {
    expect(() => parseDevProxy({ VITE_AIS_PROXY_PATH: '/ais' })).toThrow(/needs AIS_URL/)
    expect(() =>
      parseDevProxy({
        VITE_AIS_PROXY_PATH: '/ais',
        AIS_URL: 'https://ais.example.com',
        AIS_USERNAME: 'JDEUSER',
      }),
    ).toThrow(/AIS_PASSWORD/)
    expect(() =>
      parseDevProxy({
        VITE_AIS_PROXY_PATH: '/ais',
        AIS_URL: 'https://ais.example.com',
        AIS_INSECURE_TLS: 'maybe',
      }),
    ).toThrow(/true or false/)
  })
})

describe('createAisProxyConfig and loadDotEnvFiles', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('matches the AIS path and its children without forwarding neighboring routes', () => {
    const map = createAisProxyConfig({
      VITE_AIS_PROXY_PATH: '/ais',
      AIS_URL: 'https://ais.example.com',
    })
    const matches = (url: string) =>
      Object.keys(map).some((key) =>
        key.startsWith('^') ? new RegExp(key).test(url) : url.startsWith(key),
      )
    expect(['/ais', '/ais?x=1', '/ais/task', '/aisle'].map(matches)).toEqual([
      true,
      true,
      true,
      false,
    ])
  })

  it('preserves quoted credentials with comments, newlines and spaces', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jde-classic-credentials-'))
    dirs.push(dir)
    writeFileSync(
      join(dir, '.env'),
      'VITE_AIS_PROXY_PATH=/ais\nAIS_URL=https://ais.example.com\nAIS_USERNAME="demo" # account\nAIS_PASSWORD="  first\nsecond  "',
    )
    const map = createAisProxyConfig(loadDotEnvFiles('development', [dir], {}))
    expect(Object.values(map)[0]?.auth).toBe('demo:  first\nsecond  ')
  })

  it('rewrites orchestrator and __jderest proxy paths cleanly', () => {
    const config = createAisProxyConfig({
      VITE_AIS_PROXY_PATH: '/ais',
      AIS_URL: 'https://ais.example.com',
    })
    const rule = Object.values(config)[0]
    expect(rule).toBeDefined()
    expect(rule?.target).toBe('https://ais.example.com')
    expect(rule?.secure).toBe(true)
    expect(rule?.rewrite?.('/ais/ORCH_TEST')).toBe('/jderest/orchestrator/ORCH_TEST')
    expect(rule?.rewrite?.('/ais/__jderest/v2/dataservice')).toBe('/jderest/v2/dataservice')
  })

  it('loads .env files in precedence order and passes them through aisProxy', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jde-classic-dotenv-'))
    dirs.push(dir)
    writeFileSync(
      join(dir, '.env'),
      'VITE_AIS_PROXY_PATH=/ais\nAIS_URL=https://base.example.com # comment\n',
    )
    writeFileSync(join(dir, '.env.development.local'), 'AIS_URL="https://override.example.com"\n')

    const loaded = loadDotEnvFiles('development', [dir], {})
    expect(loaded['VITE_AIS_PROXY_PATH']).toBe('/ais')
    expect(loaded['AIS_URL']).toBe('https://override.example.com')

    const proxyMap = aisProxy('development', [dir])
    expect(Object.values(proxyMap)[0]?.target).toBe('https://override.example.com')
  })
})

describe('Vite plugins', () => {
  it('stays structurally assignable to vite-plus Plugin and ProxyOptions', () => {
    const entryPlugin: Plugin = classicPageEntry()
    const composedPlugins: Plugin[] = classicPagePlugin({ page: 'orders', version: '1.0.0' })
    const proxyMap: Record<string, ProxyOptions> = createAisProxyConfig({
      VITE_AIS_PROXY_PATH: '/ais',
      AIS_URL: 'https://ais.example.com',
    })
    expect(entryPlugin.name).toBe('jde-classic-page:entry')
    expect(composedPlugins).toHaveLength(2)
    expect(Object.values(proxyMap)[0]?.target).toBe('https://ais.example.com')
  })

  it('renames index.html to home.html via classicPageEntry', () => {
    const plugin = classicPageEntry()
    expect(plugin.apply).toBe('build')
    expect(plugin.enforce).toBe('post')

    const bundle: Record<string, ClassicPageBundleAsset> = {
      'index.html': { type: 'asset', source: '<!doctype html><title>Test</title>' },
    }
    const emitted: { fileName: string; source: string | Uint8Array }[] = []
    const ctx: ClassicPagePluginContext = {
      error(message) {
        throw new Error(message)
      },
      emitFile(file) {
        emitted.push({ fileName: file.fileName, source: file.source })
        return 'ref-1'
      },
    }

    plugin.generateBundle?.call(ctx, {}, bundle)
    expect(bundle['index.html']).toBeUndefined()
    expect(emitted).toEqual([
      { fileName: 'home.html', source: '<!doctype html><title>Test</title>' },
    ])
  })

  it.each(['01.0.0', '1.2.0-01'])('refuses to stamp invalid SemVer %s', (version) => {
    expect(() => versionMeta('orders', version)).toThrow()
    expect(versionMeta('orders', '0.0.0-0+01').transformIndexHtml?.()[0]?.attrs?.['content']).toBe(
      '0.0.0-0+01',
    )
  })

  it('requires the HTML asset even when both entry names are home.html', () => {
    const hook = classicPageEntry({ sourceEntry: 'home.html' }).generateBundle
    const ctx: ClassicPagePluginContext = {
      error(message) {
        throw new Error(message)
      },
      emitFile() {
        throw new Error('unexpected emission')
      },
    }
    const bundle: Record<string, ClassicPageBundleAsset> = { 'app.js': { type: 'chunk' } }
    expect(() => hook?.call(ctx, {}, bundle)).toThrow(/home.html/)
    bundle['home.html'] = { type: 'chunk' }
    expect(() => hook?.call(ctx, {}, bundle)).toThrow(/home.html/)
    bundle['home.html'] = { type: 'asset', source: '<title>Orders</title>' }
    hook?.call(ctx, {}, bundle)
    expect(bundle['home.html']?.source).toBe('<title>Orders</title>')
  })

  it('injects version meta tag and composes plugins in classicPagePlugin', () => {
    const meta = versionMeta('orders', '1.2.0+abc1234')
    expect(meta.transformIndexHtml?.()).toEqual([
      {
        tag: 'meta',
        attrs: { name: 'orders-version', content: '1.2.0+abc1234' },
        injectTo: 'head',
      },
    ])

    expect(() => versionMeta('orders', '1.2.0"bad')).toThrow(/SemVer/)
    expect(() => classicPagePlugin({ version: '1.0.0' })).toThrow(/requires options\.page/)

    const composed = classicPagePlugin({ page: 'orders', version: '1.0.0' })
    expect(composed).toHaveLength(2)
    expect(composed[0]?.name).toBe('jde-classic-page:entry')
    expect(composed[1]?.name).toBe('jde-classic-page:orders-version-meta')
  })

  it('returns UNKNOWN_VERSION in serve mode outside a git repo', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jde-classic-nogit-'))
    try {
      expect(buildVersion('serve', dir)).toBe('0.0.0+unknown')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
