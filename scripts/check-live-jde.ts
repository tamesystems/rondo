import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

import { findChrome } from '../packages/rondo-packager/src/e1-shell.ts'
import { parseDotEnvFile, resolveLocalhostFetch } from './live-jde-transport.ts'

// Live EnterpriseOne AIS & JAS Classic Page verification script.
// Reads connection details from `.env.local` (git-ignored, chmod 600) or process.env.
//
// Usage:
//   pnpm run check:live-jde
//   pnpm run check:live-jde -- --jas-upload=release/player-classic-page-*.zip --screenshot=/tmp/jas-player.png
//   pnpm run check:live-jde -- --jas-upload=release/player-classic-page-*.zip --test-save=RONDO_PLAYER_SMOKE

interface LiveConfig {
  readonly aisUrl: string
  readonly aisUsername: string
  readonly aisPassword: string
  readonly aisEnv: string
  readonly aisInsecureLocalTls: boolean
  readonly jasUrl: string
}

interface CliFlags {
  readonly jasUpload?: string | undefined
  readonly testSave?: string | undefined
  readonly screenshot?: string | undefined
}

function loadLiveConfig(): LiveConfig {
  const fileEnv = parseDotEnvFile(resolve('.env.local'))
  const read = (key: string): string => process.env[key] ?? fileEnv[key] ?? ''
  const aisUrl = read('AIS_URL').replace(/\/$/, '')
  const aisUsername = read('AIS_USERNAME')
  const aisPassword = read('AIS_PASSWORD')
  if (!aisUrl || !aisUsername || !aisPassword) {
    throw new Error(
      'Missing AIS_URL, AIS_USERNAME, or AIS_PASSWORD. Populate git-ignored .env.local (chmod 600) or export env vars.',
    )
  }
  return {
    aisUrl,
    aisUsername,
    aisPassword,
    aisEnv: read('AIS_ENV') || 'JPS920',
    aisInsecureLocalTls: read('AIS_INSECURE_TLS').toLowerCase() === 'true',
    jasUrl: (read('JAS_URL') || 'https://localhost:8080').replace(/\/$/, ''),
  }
}

function parseCliFlags(argv: readonly string[]): CliFlags {
  let jasUpload: string | undefined
  let testSave: string | undefined
  let screenshot: string | undefined
  for (const arg of argv) {
    if (arg.startsWith('--jas-upload=')) {
      jasUpload = resolve(arg.slice('--jas-upload='.length))
    } else if (arg.startsWith('--test-save=')) {
      testSave = arg.slice('--test-save='.length)
    } else if (arg.startsWith('--screenshot=')) {
      screenshot = resolve(arg.slice('--screenshot='.length))
    }
  }
  return { jasUpload, testSave, screenshot }
}

async function httpJson(
  url: string,
  options: {
    readonly method?: 'GET' | 'POST'
    readonly body?: unknown
    readonly insecureLocalTls: boolean
  },
): Promise<{ readonly status: number; readonly body: string }> {
  const method = options.method ?? 'GET'
  const payload = options.body !== undefined ? JSON.stringify(options.body) : undefined
  const fetchFn = resolveLocalhostFetch(url, options.insecureLocalTls)
  const init: RequestInit = { method }
  if (payload !== undefined) {
    init.headers = { 'Content-Type': 'application/json' }
    init.body = payload
  }
  const response = await fetchFn(url, init)
  return { status: response.status, body: await response.text() }
}

function asText(value: unknown, fallback = ''): string {
  if (typeof value === 'string') {
    return value
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
  }
  return fallback
}

function parseJsonRecord(text: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(text)
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

async function browseLiveTables(
  config: LiveConfig,
  token: string,
  deviceName: string,
): Promise<void> {
  const f4108Res = await httpJson(`${config.aisUrl}/jderest/v2/dataservice`, {
    method: 'POST',
    body: {
      token,
      deviceName,
      targetName: 'F4108',
      targetType: 'table',
      dataServiceType: 'BROWSE',
      outputType: 'GRID_DATA',
      findOnEntry: 'TRUE',
      maxPageSize: '5',
      returnControlIDs: 'F4108.LOTN|F4108.LITM|F4108.MCU',
    },
    insecureLocalTls: config.aisInsecureLocalTls,
  })
  const f4108Json = parseJsonRecord(f4108Res.body)
  const f4108Block = parseJsonRecord(JSON.stringify(f4108Json.fs_DATABROWSE_F4108 ?? {}))
  const f4108Data = parseJsonRecord(JSON.stringify(f4108Block.data ?? {}))
  const f4108Grid = parseJsonRecord(JSON.stringify(f4108Data.gridData ?? {}))
  const rowCount = Array.isArray(f4108Grid.rowset) ? f4108Grid.rowset.length : 0
  process.stdout.write(`[AIS] F4108 browse HTTP ${f4108Res.status} · rows=${rowCount}\n`)

  const f55Res = await httpJson(`${config.aisUrl}/jderest/v2/dataservice`, {
    method: 'POST',
    body: {
      token,
      deviceName,
      targetName: 'F55STACKS',
      targetType: 'table',
      dataServiceType: 'BROWSE',
      outputType: 'GRID_DATA',
      findOnEntry: 'TRUE',
      maxPageSize: '5',
    },
    insecureLocalTls: config.aisInsecureLocalTls,
  })
  const catalogNote =
    f55Res.status === 200
      ? 'F55STACKS installed and readable'
      : `F55STACKS not installed/authorized yet (HTTP ${f55Res.status})`
  process.stdout.write(`[AIS] Mode A catalog check: ${catalogNote}\n`)
}

async function runLiveAisChecks(config: LiveConfig): Promise<void> {
  const deviceName = 'RondoLiveCheck'
  const defRes = await httpJson(`${config.aisUrl}/jderest/v2/defaultconfig`, {
    insecureLocalTls: config.aisInsecureLocalTls,
  })
  if (defRes.status !== 200) {
    throw new Error(`AIS defaultconfig failed with HTTP ${defRes.status}`)
  }
  const defJson = parseJsonRecord(defRes.body)
  process.stdout.write(
    `[AIS] defaultconfig OK · version=${asText(defJson.aisVersion, '?')} · defaultEnv=${asText(defJson.defaultEnvironment, '?')}\n`,
  )

  const authRes = await httpJson(`${config.aisUrl}/jderest/v2/tokenrequest`, {
    method: 'POST',
    body: {
      username: config.aisUsername,
      password: config.aisPassword,
      environment: config.aisEnv,
      role: '*ALL',
      deviceName,
    },
    insecureLocalTls: config.aisInsecureLocalTls,
  })
  const authJson = parseJsonRecord(authRes.body)
  const userInfo = parseJsonRecord(JSON.stringify(authJson.userInfo ?? {}))
  const token = asText(userInfo.token)
  if (authRes.status !== 200 || !token) {
    throw new Error(`AIS tokenrequest failed (HTTP ${authRes.status})`)
  }
  process.stdout.write(`[AIS] tokenrequest OK · env=${config.aisEnv}\n`)

  try {
    await browseLiveTables(config, token, deviceName)
  } finally {
    await httpJson(`${config.aisUrl}/jderest/v2/tokenrequest/logout`, {
      method: 'POST',
      body: { token, deviceName },
      insecureLocalTls: config.aisInsecureLocalTls,
    })
    process.stdout.write('[AIS] token logout OK\n')
  }
}

interface CdpMessage {
  readonly id?: number
  readonly method?: string
  readonly params?: Record<string, unknown>
  readonly result?: Record<string, unknown>
  readonly error?: { readonly message?: string }
}

class SimpleCdp {
  private seq = 0
  private readonly pending = new Map<
    number,
    {
      readonly resolve: (val: Record<string, unknown>) => void
      readonly reject: (err: Error) => void
    }
  >()
  private readonly listeners = new Map<string, ((params: Record<string, unknown>) => void)[]>()
  private readonly ws: WebSocket

  constructor(ws: WebSocket) {
    this.ws = ws
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data)) as CdpMessage
      if (msg.id !== undefined && this.pending.has(msg.id)) {
        const entry = this.pending.get(msg.id)
        this.pending.delete(msg.id)
        if (msg.error) {
          entry?.reject(new Error(msg.error.message ?? 'CDP error'))
        } else {
          entry?.resolve(msg.result ?? {})
        }
      } else if (msg.method) {
        for (const fn of this.listeners.get(msg.method) ?? []) {
          fn(msg.params ?? {})
        }
      }
    })
  }

  on(method: string, handler: (params: Record<string, unknown>) => void): void {
    const list = this.listeners.get(method) ?? []
    list.push(handler)
    this.listeners.set(method, list)
  }

  send(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const id = ++this.seq
    return new Promise((resolvePromise, rejectPromise) => {
      this.pending.set(id, { resolve: resolvePromise, reject: rejectPromise })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }

  async eval(expression: string, contextId?: number): Promise<unknown> {
    const result = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      ...(contextId !== undefined ? { contextId } : {}),
    })
    if (result.exceptionDetails !== undefined) {
      throw new Error(`CDP eval error: ${JSON.stringify(result.exceptionDetails)}`)
    }
    const valObj = result.result as { readonly value?: unknown } | undefined
    return valObj?.value
  }
}

interface DomNode {
  readonly nodeId: number
  readonly nodeName: string
  readonly attributes?: readonly string[]
  readonly children?: readonly DomNode[]
  readonly contentDocument?: DomNode
}

function findDomNodeById(node: DomNode, targetId: string): DomNode | undefined {
  const attrs = node.attributes ?? []
  for (let i = 0; i < attrs.length; i += 2) {
    if (attrs[i] === 'id' && attrs[i + 1] === targetId) {
      return node
    }
  }
  for (const child of node.children ?? []) {
    const found = findDomNodeById(child, targetId)
    if (found) {
      return found
    }
  }
  return node.contentDocument ? findDomNodeById(node.contentDocument, targetId) : undefined
}

async function launchChromeCdp(
  profile: string,
): Promise<{ readonly child: ChildProcess; readonly cdp: SimpleCdp }> {
  const chrome = findChrome()
  if (!chrome) {
    throw new Error('Chrome/Chromium binary not found; set CHROME_PATH.')
  }
  const child = spawn(
    chrome,
    [
      '--headless=new',
      '--ignore-certificate-errors',
      '--disable-gpu',
      '--no-sandbox',
      '--no-first-run',
      '--remote-debugging-port=0',
      '--window-size=1440,900',
      `--user-data-dir=${profile}`,
      'about:blank',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  )
  const port = await new Promise<number>((resolvePort, rejectPort) => {
    child.stderr.on('data', (chunk: Buffer) => {
      const match = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(chunk.toString())
      if (match?.[1]) {
        resolvePort(Number(match[1]))
      }
    })
    child.once('exit', (code) => rejectPort(new Error(`Chrome exited early (${String(code)})`)))
  })
  const targets = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()) as readonly {
    readonly type: string
    readonly webSocketDebuggerUrl: string
  }[]
  const pageTarget = targets.find((t) => t.type === 'page')
  if (!pageTarget) {
    throw new Error('No Chrome page target available.')
  }
  const ws = new WebSocket(pageTarget.webSocketDebuggerUrl)
  await new Promise<void>((resolveOpen, rejectOpen) => {
    ws.addEventListener('open', () => resolveOpen())
    ws.addEventListener('error', () => rejectOpen(new Error('CDP WebSocket failed to connect')))
  })
  return { child, cdp: new SimpleCdp(ws) }
}

interface JasRunState {
  readonly dialogs: string[]
  readonly consoleErrors: string[]
  readonly saveCalls: {
    readonly status: number
    readonly url: string
    readonly body: string
  }[]
  readonly contextIds: Set<number>
}

function attachJasListeners(cdp: SimpleCdp): JasRunState {
  const state: JasRunState = {
    dialogs: [],
    consoleErrors: [],
    saveCalls: [],
    contextIds: new Set(),
  }
  cdp.on('Runtime.executionContextCreated', (params) => {
    const ctx = params.context as { readonly id?: number } | undefined
    if (typeof ctx?.id === 'number') {
      state.contextIds.add(ctx.id)
    }
  })
  cdp.on('Runtime.executionContextDestroyed', (params) => {
    if (typeof params.executionContextId === 'number') {
      state.contextIds.delete(params.executionContextId)
    }
  })
  cdp.on('Page.javascriptDialogOpening', (params) => {
    state.dialogs.push(asText(params.message))
    void cdp.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => undefined)
  })
  cdp.on('Runtime.consoleAPICalled', (params) => {
    if (params.type === 'error') {
      const args = Array.isArray(params.args) ? (params.args as { value?: unknown }[]) : []
      state.consoleErrors.push(args.map((a) => asText(a.value)).join(' '))
    }
  })
  cdp.on('Network.responseReceived', (params) => {
    const response = params.response as { readonly url?: string; readonly status?: number }
    const url = response.url ?? ''
    if (url.includes('E1PageManagerService') && url.includes('cmd=save')) {
      const requestId = asText(params.requestId)
      void cdp
        .send('Network.getResponseBody', { requestId })
        .then((bodyRes) => {
          state.saveCalls.push({
            status: response.status ?? 0,
            url,
            body: asText(bodyRes.body).slice(0, 1200),
          })
        })
        .catch(() => undefined)
    }
  })
  return state
}

async function signInToJas(cdp: SimpleCdp, config: LiveConfig): Promise<void> {
  await cdp.send('Page.navigate', { url: `${config.jasUrl}/jde/E1Menu.maf` })
  await delay(2500)
  await cdp.eval(`(() => {
    const u = document.querySelector('#User, input[name="User"]');
    const p = document.querySelector('#Password, input[name="Password"]');
    if (u && p) {
      u.value = ${JSON.stringify(config.aisUsername)};
      p.value = ${JSON.stringify(config.aisPassword)};
      const btn = document.querySelector('input[type="submit"], button[type="submit"], .buttonstylenormal');
      if (btn) btn.click(); else document.forms[0].submit();
    }
  })()`)
  for (let i = 0; i < 30; i += 1) {
    await delay(1000)
    const ready = await cdp
      .eval(
        `Boolean(window.AISProxy && typeof window.showHomePageManagementPane === 'function' && document.getElementById('e1menuAppIframe'))`,
      )
      .catch(() => false)
    if (ready === true) {
      await delay(1500)
      return
    }
  }
  throw new Error('Timed out waiting for JAS E1Menu.maf shell after login.')
}

async function inspectRenderedE1Page(cdp: SimpleCdp, contextIds: ReadonlySet<number>) {
  for (const ctxId of contextIds) {
    const info = await cdp
      .eval(
        `(async () => {
          const href = location.href;
          if (!href.includes('e1page') && !href.includes('home.html') && !href.includes('viewContent')) return null;
          const text = (document.body?.innerText || '').trim();

          // 1. Origin-scoped IndexedDB checkpoint write/read/cleanup probe in-frame
          let idbRoundTrip = false;
          let idbError = '';
          try {
            const dbName = '__rondo_live_jas_probe__';
            const db = await new Promise((resolve, reject) => {
              const req = indexedDB.open(dbName, 1);
              req.onupgradeneeded = () => {
                if (!req.result.objectStoreNames.contains('checkpoints')) {
                  req.result.createObjectStore('checkpoints', { keyPath: 'scopeKey' });
                }
              };
              req.onsuccess = () => resolve(req.result);
              req.onerror = () => reject(req.error || new Error('open failed'));
            });
            await new Promise((resolve, reject) => {
              const tx = db.transaction('checkpoints', 'readwrite');
              tx.objectStore('checkpoints').put({ scopeKey: 'probe', rev: 1, ok: true });
              tx.oncomplete = () => resolve(true);
              tx.onerror = () => reject(tx.error || new Error('put failed'));
            });
            const row = await new Promise((resolve, reject) => {
              const tx = db.transaction('checkpoints', 'readonly');
              const req = tx.objectStore('checkpoints').get('probe');
              req.onsuccess = () => resolve(req.result);
              req.onerror = () => reject(req.error || new Error('get failed'));
            });
            db.close();
            await new Promise((resolve) => {
              const del = indexedDB.deleteDatabase(dbName);
              del.onsuccess = () => resolve(true);
              del.onerror = () => resolve(false);
              del.onblocked = () => resolve(false);
            });
            idbRoundTrip = Boolean(row && row.rev === 1 && row.ok === true);
          } catch (err) {
            idbError = err instanceof Error ? err.message : String(err);
          }

          // 2. Embedded Ed25519 Trust Manifest & WebCrypto Ed25519 in-frame probe
          const rawManifest = globalThis.__RONDO_TRUST_MANIFEST_JSON__;
          let trustManifest = null;
          if (typeof rawManifest === 'string' && rawManifest.trim() !== '') {
            try {
              const parsed = JSON.parse(rawManifest);
              trustManifest = {
                version: parsed?.version ?? null,
                keyIds: parsed?.publicKeys && typeof parsed.publicKeys === 'object' ? Object.keys(parsed.publicKeys) : [],
                allowedEnvironments: Array.isArray(parsed?.allowedEnvironments) ? parsed.allowedEnvironments : [],
              };
            } catch {
              trustManifest = { parseError: true };
            }
          }
          let webCryptoEd25519 = { available: Boolean(globalThis.crypto?.subtle), verified: false, tamperRejected: false, error: '' };
          if (globalThis.crypto?.subtle) {
            try {
              const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, false, ['sign', 'verify']);
              const payload = new TextEncoder().encode('rondo-jas-ed25519-probe');
              const sig = await crypto.subtle.sign('Ed25519', pair.privateKey, payload);
              const ok = await crypto.subtle.verify('Ed25519', pair.publicKey, sig, payload);
              const tampered = new TextEncoder().encode('rondo-jas-ed25519-tampered');
              const bad = await crypto.subtle.verify('Ed25519', pair.publicKey, sig, tampered);
              webCryptoEd25519 = { available: true, verified: ok === true, tamperRejected: bad === false, error: '' };
            } catch (err) {
              webCryptoEd25519 = { available: true, verified: false, tamperRejected: false, error: err instanceof Error ? err.message : String(err) };
            }
          }

          // 3. CafeOne live interconnect surface check in-frame
          const cafeOne = {
            formInterconnectAvailable: typeof window.formInterconnectAvailable === 'function',
            getFormInterconnectById: typeof window.getFormInterconnectById === 'function',
            getFormInterconnectByDesc: typeof window.getFormInterconnectByDesc === 'function',
            topHasFistruct: Array.isArray(window.top?.FISTRUCT) || Array.isArray(window.FISTRUCT),
          };

          return {
            href,
            origin: location.origin,
            isSecureContext: Boolean(window.isSecureContext),
            title: document.title,
            hasAISProxy: typeof window.top?.AISProxy?.callOrchestration === 'function',
            hasCallService: typeof window.top?.AISProxy?.callService === 'function',
            hasGetUserId: typeof window.top?.getUserId === 'function',
            hasOfflineMock: text.includes('Offline mock'),
            idbRoundTrip,
            ...(idbError ? { idbError } : {}),
            trustManifest,
            webCryptoEd25519,
            cafeOne,
            snippet: text.replace(/\\s+/g, ' ').slice(0, 350),
          };
        })()`,
        ctxId,
      )
      .catch(() => null)
    if (info !== null && info !== undefined) {
      return info
    }
  }
  return undefined
}

async function triggerJasSaveTest(
  cdp: SimpleCdp,
  pageName: string,
  state: JasRunState,
): Promise<void> {
  await cdp.eval(`(() => {
    const prod = document.getElementById('E1PprodCode');
    const desc = document.getElementById('E1PDescription');
    if (prod) { prod.value = '55'; prod.dispatchEvent(new Event('change', { bubbles: true })); prod.dispatchEvent(new Event('blur', { bubbles: true })); }
    if (desc) { desc.value = 'Rondo live verification smoke'; desc.dispatchEvent(new Event('change', { bubbles: true })); }
  })()`)
  await delay(1500)
  await cdp.eval(`document.getElementById('E1PSaveIcon')?.click()`)
  await delay(1500)
  await cdp.eval(`(() => {
    const nameEl = document.getElementById(window.CHP_SP?.ID_NAME_ENTERED || '');
    if (nameEl) {
      nameEl.value = ${JSON.stringify(pageName)};
      nameEl.dispatchEvent(new Event('input', { bubbles: true }));
      nameEl.dispatchEvent(new Event('change', { bubbles: true }));
    }
    const ok = [...document.querySelectorAll('button, input[type="button"], a')].find(
      (el) => el.offsetParent !== null && /^(OK|Save)$/i.test((el.textContent || el.value || '').trim()),
    );
    if (ok) ok.click();
  })()`)
  await delay(5000)
  const msg = await cdp.eval(`document.getElementById('E1PMessageDiv')?.innerText?.trim() || ''`)
  process.stdout.write(
    `[JAS] Save "${pageName}" · messageDiv=${JSON.stringify(msg)} · responses=${JSON.stringify(state.saveCalls)}\n`,
  )
}

async function runLiveJasUpload(config: LiveConfig, flags: CliFlags): Promise<void> {
  if (!flags.jasUpload || !existsSync(flags.jasUpload)) {
    throw new Error(`Classic Page zip not found: ${String(flags.jasUpload)}`)
  }
  const profile = mkdtempSync(join(tmpdir(), 'rondo-live-jas-'))
  const { child, cdp } = await launchChromeCdp(profile)
  try {
    await cdp.send('Page.enable')
    await cdp.send('Runtime.enable')
    await cdp.send('DOM.enable')
    await cdp.send('Network.enable')
    const state = attachJasListeners(cdp)

    await signInToJas(cdp, config)
    const hostInfo = await cdp.eval(
      `({ userId: window.getUserId?.(), env: window.getUserInfo?.()?.env, tools: window.getUserInfo?.()?.servicePack })`,
    )
    process.stdout.write(`[JAS] Signed in · ${JSON.stringify(hostInfo)}\n`)

    await cdp.eval(`window.showHomePageManagementPane(false)`)
    await delay(2500)
    await cdp.eval(`document.querySelector('input[name="E1PpageType"][value="0"]')?.click()`)
    await delay(1500)

    const docRes = await cdp.send('DOM.getDocument', { depth: -1, pierce: true })
    const uploadNode = findDomNodeById(docRes.root as DomNode, 'E1PfileUpload')
    if (!uploadNode) {
      throw new Error('Could not locate #E1PfileUpload after selecting Upload HTML Content.')
    }
    await cdp.send('DOM.setFileInputFiles', {
      nodeId: uploadNode.nodeId,
      files: [flags.jasUpload],
    })
    await delay(500)
    await cdp.eval(`document.getElementById('E1PBtnLoad')?.click()`)
    await delay(5000)
    process.stdout.write(`[JAS] Upload dialogs: ${JSON.stringify(state.dialogs)}\n`)

    await cdp.eval(`document.getElementById('E1PPreviewButton')?.click()`)
    await delay(4000)

    const rendered = await inspectRenderedE1Page(cdp, state.contextIds)
    process.stdout.write(`[JAS] Rendered E1Page iframe: ${JSON.stringify(rendered)}\n`)
    if (flags.screenshot) {
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' })
      writeFileSync(flags.screenshot, Buffer.from(asText(shot.data), 'base64'))
      process.stdout.write(`[JAS] Screenshot saved: ${flags.screenshot}\n`)
    }

    if (flags.testSave) {
      await triggerJasSaveTest(cdp, flags.testSave, state)
    }
    process.stdout.write(`[JAS] Console errors: ${JSON.stringify(state.consoleErrors)}\n`)
  } finally {
    child.kill('SIGTERM')
    await delay(300)
    rmSync(profile, { recursive: true, force: true })
  }
}

async function main(): Promise<void> {
  const config = loadLiveConfig()
  const flags = parseCliFlags(process.argv.slice(2))
  await runLiveAisChecks(config)
  if (flags.jasUpload) {
    await runLiveJasUpload(config, flags)
  }
}

await main()
