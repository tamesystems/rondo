import { spawn, spawnSync } from 'node:child_process'
import { X509Certificate } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

import { buildIgnitionProjectFiles } from '../packages/rondo-packager/src/ignition-project.ts'
import { findChrome } from '../packages/rondo-packager/src/e1-shell.ts'
import type { StackSpec } from '../packages/rondo-stacks/src/spec.ts'
import { assertDistFreeOfTestSentinels } from './check-registry.ts'

// Real headless Chrome (and optional Ignition 8.3 Docker Gateway) smoke test for the
// Ignition Perspective target (`@tamesystems/rondo-ignition-web` UMD bundle + `packages/rondo-ignition-module` `.modl`).
//
// Usage:
//   pnpm run smoke:ignition           # Fast local Gateway harness + real headless Chrome (~3s)
//   pnpm run smoke:ignition -- --docker # Boots inductiveautomation/ignition:8.3 with E1Stacks.modl

const WEB_BUNDLE_PATH = resolve(
  'packages',
  'rondo-ignition-web',
  'dist',
  'e1-stacks-perspective.umd.js',
)
const MODL_BUILD_DIR = resolve('packages', 'rondo-ignition-module', 'build')
const IGNITION_IMAGE = process.env.IGNITION_DOCKER_IMAGE ?? 'inductiveautomation/ignition:8.3'
const RUN_TIMEOUT_MS = 35_000
const DOCKER_READY_TIMEOUT_MS = 180_000

const SMOKE_STACK_SPEC: StackSpec = {
  version: 1,
  meta: {
    id: 'ignition-wo-smoke',
    title: 'Line 1 Work Order Completion',
    subtitle: 'Ignition 8.3 HMI Smoke',
    targets: ['ignition'],
  },
  orchestrations: {
    completeWo: {
      name: 'ORCH_WO_COMPLETE',
      label: 'Complete Work Order',
      mode: 'mutation',
      inputFormat: 'inputs',
    },
  },
  tags: {
    scaleWeight: {
      label: 'Scale Net Weight',
      defaultPath: '[default]Line1/Scale/NetWeight',
      mode: 'read',
      dataType: 'number',
      requireGoodQuality: true,
    },
    completeAck: {
      label: 'PLC Complete Ack',
      defaultPath: '[default]Line1/MES/CompleteAck',
      mode: 'write',
      dataType: 'boolean',
    },
  },
  initialState: {
    workOrder: '00480102',
  },
  initialCard: 'main',
  cards: [
    {
      id: 'main',
      title: 'Complete Order',
      blocks: [
        {
          id: 'facts',
          kind: 'facts',
          items: [
            { label: 'Work Order', value: { $state: 'workOrder' } },
            { label: 'Scale Weight', value: { $tag: 'scaleWeight' } },
            { label: 'Tag Quality', value: { $tagQuality: 'scaleWeight' } },
          ],
        },
        {
          id: 'actions',
          kind: 'actions',
          buttons: [
            {
              id: 'btn-submit',
              label: 'Post Completion',
              variant: 'primary',
              actions: [
                {
                  type: 'callOrchestration',
                  binding: 'completeWo',
                  confirm: true,
                  inputs: {
                    WorkOrder: { $state: 'workOrder' },
                    ScaleWeight: { $tag: 'scaleWeight' },
                  },
                  onSuccess: [{ type: 'writeTag', tag: 'completeAck', value: true }],
                },
              ],
            },
          ],
        },
      ],
    },
  ],
}

interface SmokeReport {
  readonly registeredComponentType?: string
  readonly initialRendered?: boolean
  readonly badTagBlocked?: boolean
  readonly aisCallsWhileBad?: number
  readonly failureReconcileShown?: boolean
  readonly survivedReloadReconcile?: boolean
  readonly successAfterAck?: boolean
  readonly writeTagDispatched?: boolean
  readonly mutationSuccessEventFired?: boolean
  readonly error?: string
}

async function readRequestBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of req as AsyncIterable<Uint8Array | string>) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk))
  }
  return Buffer.concat(chunks).toString('utf8')
}

interface MockGatewayControl {
  aisMode: 'success' | '500' | '444'
  aisCalls: number
  fenceGeneration: number
  readonly checkpoints: Map<string, string>
  readonly locks: Map<string, string>
}

function handleMockLock(
  req: IncomingMessage,
  res: ServerResponse,
  key: string,
  body: string,
  ctrl: MockGatewayControl,
): boolean {
  if (req.method === 'POST') {
    const parsed = JSON.parse(body || '{}') as { readonly ownerId?: string }
    const ownerId = parsed.ownerId || 'smoke'
    const fenceToken = `ft-smoke-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    ctrl.locks.set(key, `${ownerId}|${fenceToken}`)
    res
      .writeHead(200, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ acquired: true, ownerId, fenceToken }))
    return true
  }
  if (req.method === 'DELETE') {
    ctrl.locks.delete(key)
    res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"released":true}')
    return true
  }
  return false
}

function handleMockStationFence(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  ctrl: MockGatewayControl,
): boolean {
  const fenceMatch = /^\/data\/e1-stacks\/stations\/([^/]+)\/fence$/.exec(pathname)
  if (fenceMatch === null || req.method !== 'POST') {
    return false
  }
  const token = req.headers['x-e1-perspective-token']
  if (typeof token !== 'string' || token.trim() === '') {
    res
      .writeHead(401, { 'Content-Type': 'application/json' })
      .end('{"error":"PERSPECTIVE_SESSION_REQUIRED"}')
    return true
  }
  ctrl.fenceGeneration += 1
  const stationKey = decodeURIComponent(fenceMatch[1] ?? 'hmi-station')
  res.writeHead(200, { 'Content-Type': 'application/json' }).end(
    JSON.stringify({
      acquired: true,
      stationKey,
      sessionId: 'smoke-perspective-session',
      generation: ctrl.fenceGeneration,
      updatedAtMs: Date.now(),
    }),
  )
  return true
}

function handleMockCheckpointOrLock(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  body: string,
  ctrl: MockGatewayControl,
): boolean {
  const { pathname } = url
  if (pathname.startsWith('/data/e1-stacks/checkpoints/')) {
    const rest = pathname.slice('/data/e1-stacks/checkpoints/'.length)
    const slash = rest.indexOf('/')
    if (req.method === 'GET' && slash < 0) {
      const stationPrefix = `${rest}/`
      const prefix = url.searchParams.get('prefix') ?? ''
      const entries = Array.from(ctrl.checkpoints.entries())
        .filter(([k]) => k.startsWith(stationPrefix))
        .map(([k, value]) => ({
          key: decodeURIComponent(k.slice(stationPrefix.length)),
          value,
        }))
        .filter((entry) => entry.key.startsWith(prefix))
      res
        .writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ entries, dispatches: [] }))
      return true
    }
    const key = rest
    if (req.method === 'GET') {
      const val = ctrl.checkpoints.get(key)
      if (val === undefined) {
        res.writeHead(404, { 'Content-Type': 'application/json' }).end('{"error":"NOT_FOUND"}')
      } else {
        res
          .writeHead(200, { 'Content-Type': 'application/json' })
          .end(JSON.stringify({ value: val }))
      }
      return true
    }
    if (req.method === 'PUT') {
      const parsed = JSON.parse(body || '{}') as { readonly value?: string }
      if (typeof parsed.value === 'string') {
        ctrl.checkpoints.set(key, parsed.value)
      }
      res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"ok":true}')
      return true
    }
    if (req.method === 'DELETE') {
      ctrl.checkpoints.delete(key)
      res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"ok":true}')
      return true
    }
  }
  if (pathname.startsWith('/data/e1-stacks/locks/')) {
    return handleMockLock(req, res, pathname.slice('/data/e1-stacks/locks/'.length), body, ctrl)
  }
  return handleMockStationFence(req, res, pathname, ctrl)
}

function handleMockControl(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  body: string,
  ctrl: MockGatewayControl,
): boolean {
  if (pathname === '/control/mode' && req.method === 'POST') {
    const parsed = JSON.parse(body || '{}') as { readonly mode?: 'success' | '500' | '444' }
    if (parsed.mode === 'success' || parsed.mode === '500' || parsed.mode === '444') {
      ctrl.aisMode = parsed.mode
    }
    res
      .writeHead(200, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ mode: ctrl.aisMode, aisCalls: ctrl.aisCalls }))
    return true
  }
  if (pathname === '/control/stats' && req.method === 'GET') {
    res
      .writeHead(200, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ mode: ctrl.aisMode, aisCalls: ctrl.aisCalls }))
    return true
  }
  return false
}

function handleMockAisOrControl(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  body: string,
  ctrl: MockGatewayControl,
): boolean {
  if (handleMockControl(req, res, pathname, body, ctrl)) {
    return true
  }
  if (
    pathname === '/data/e1-stacks/ais/invoke' ||
    pathname.startsWith('/jderest/v3/orchestrator/')
  ) {
    ctrl.aisCalls += 1
    if (ctrl.aisMode === '500') {
      res.writeHead(500, { 'Content-Type': 'application/json' }).end('{"message":"JDE AIS 500"}')
      return true
    }
    if (ctrl.aisMode === '444') {
      res.writeHead(444, { 'Content-Type': 'application/json' }).end('{"error":"SESSION_EXPIRED"}')
      return true
    }
    res
      .writeHead(200, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ jde__status: 'SUCCESS', orderNumber: '00480102' }))
    return true
  }
  if (pathname === '/jderest/v2/capabilities' || pathname === '/data/e1-stacks/health') {
    res
      .writeHead(200, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ ok: true, sqliteReady: true, aisReachable: true, authMode: 'token' }))
    return true
  }
  return false
}

const PERSPECTIVE_GLOBAL_SHIM = `window.React = {
  Component: class Component {
    constructor(props) { this.props = props; }
  },
  createRef: () => ({ current: null }),
  createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
};
window.ReactDOM = {};
window.__registeredMeta = null;
class SmokeComponentStoreDelegate {
  constructor(component) {
    this.component = component;
  }
  fireEvent(name, payload) {
    if (this.onFireEvent) this.onFireEvent(name, payload);
  }
  handleEvent() {}
}
window.PerspectiveClient = {
  ComponentRegistry: {
    register(meta) {
      window.__registeredMeta = meta;
    },
  },
  ComponentStoreDelegate: SmokeComponentStoreDelegate,
};`

const SMOKE_HELPERS_JS = `const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check, label) {
  for (let i = 0; i < 160; i += 1) {
    const val = check();
    if (val) return val;
    await wait(50);
  }
  throw new Error('Timed out waiting for ' + label + ' (body: ' + (document.body.innerText || '').slice(0, 400) + ')');
}
const findBtn = (label) =>
  [...document.querySelectorAll('button')].find((b) => b.textContent.trim().includes(label));

function mountBridge(meta, props, eventsLog, writeTagLog) {
  const container = document.getElementById('mount');
  container.innerHTML = '';
  const ViewComp = meta.getViewComponent();
  const store = {};
  const delegate = meta.createDelegate(store);
  store.delegate = delegate;
  delegate.onFireEvent = (name, payload) => {
    if (name !== 'writeTag') return;
    writeTagLog.push(payload);
    setTimeout(() => {
      delegate.handleEvent('onTagWriteResult', {
        requestId: payload.requestId,
        tagKey: payload.tagKey,
        ok: true,
      });
    }, 0);
  };
  const instance = new ViewComp({
    props,
    emit: () => ({ id: 'e1-player-root' }),
    store,
    componentEvents: {
      fireEvent(name, payload) {
        eventsLog.push({ name, payload });
      },
    },
  });
  const vnode = instance.render();
  const div = document.createElement('div');
  if (vnode.props['data-e1-ignition-host']) div.setAttribute('data-e1-ignition-host', 'true');
  container.appendChild(div);
  vnode.props.ref.current = div;
  instance.componentDidMount();
  delegate.handleEvent('onSessionIdentity', {
    userId: props.user && props.user.userId ? props.user.userId : 'HMI_OP',
    environment: props.user && props.user.environment ? props.user.environment : 'JPD920',
    perspectiveSessionToken: 'smoke-perspective-token-1',
  });
  return {
    update(nextProps) {
      instance.props = { ...instance.props, props: nextProps };
      instance.componentDidUpdate();
    },
    unmount() {
      instance.componentWillUnmount();
      container.innerHTML = '';
    },
  };
}`

function buildSmokeHostHtml(bundleUrl: string): string {
  const specLiteral = JSON.stringify(SMOKE_STACK_SPEC)
  return `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Ignition 8.3 Perspective Smoke</title></head>
<body>
<div id="mount"></div>
<script>${PERSPECTIVE_GLOBAL_SHIM}</script>
<script src="${bundleUrl}"></script>
<script>
${SMOKE_HELPERS_JS}
async function runScenario() {
  const report = {};
  const meta = window.__registeredMeta;
  if (!meta) throw new Error('E1StacksPerspective did not auto-register with PerspectiveClient.ComponentRegistry');
  report.registeredComponentType = meta.getComponentType();

  const eventsLog = [];
  const writeTagLog = [];
  const baseProps = {
    mode: 'baked',
    bakedSpec: ${specLiteral},
    viewport: 'hmi',
    theme: 'dark',
    connectionProfile: 'default',
    stationKey: 'line-01',
    basePath: '/data/e1-stacks',
    csrfToken: 'smoke-csrf',
    user: { userId: 'HMI_OP', environment: 'JPD920' },
    gatewayConnected: true,
    tagInputs: { scaleWeight: { value: 1420.5, quality: 'Good' } },
  };

  // 1. Mount & verify HMI render with Good tag value
  let bridge = mountBridge(meta, baseProps, eventsLog, writeTagLog);
  await until(() => document.body.innerText.includes('1420.5'), 'initial scaleWeight render');
  report.initialRendered = document.body.innerText.includes('00480102');

  // 2. Flip OPC-UA tag to Bad_Stale -> verify fault banner & zero AIS writes dispatched
  bridge.update({ ...baseProps, tagInputs: { scaleWeight: { value: 1420.5, quality: 'Bad_Stale' } } });
  await until(() => document.body.innerText.includes('PLC tag quality fault'), 'PLC tag fault banner');
  findBtn('Post Completion').click();
  await wait(200);
  const statsAfterBad = await (await fetch('/control/stats')).json();
  report.badTagBlocked = statsAfterBad.aisCalls === 0;
  report.aisCallsWhileBad = statsAfterBad.aisCalls;

  // 3. Return tag to Good, inject AIS 500 -> verify Unconfirmed GuardedReconcileNotice
  bridge.update(baseProps);
  await until(() => !document.body.innerText.includes('PLC tag quality fault'), 'tag quality restored');
  await fetch('/control/mode', { method: 'POST', body: JSON.stringify({ mode: '500' }) });
  findBtn('Post Completion').click();
  const confirmBtn = await until(() => findBtn('Complete Work Order'), 'confirm dialog action button');
  confirmBtn.click();
  await until(
    () =>
      document.body.innerText.includes('Confirm "Complete Work Order" in JD Edwards before continuing') &&
      document.body.innerText.includes('Not posted in JD Edwards — allow retry'),
    'unconfirmed reconcile notice',
  );
  report.failureReconcileShown = true;

  // 4. Simulate browser/HMI unmount + remount (reload) -> recover durable Gateway checkpoint
  bridge.unmount();
  bridge = mountBridge(meta, baseProps, eventsLog, writeTagLog);
  await until(
    () =>
      document.body.innerText.includes('Confirm "Complete Work Order" in JD Edwards before continuing') &&
      document.body.innerText.includes('Not posted in JD Edwards — allow retry'),
    'rehydrated checkpoint notice after reload',
  );
  report.survivedReloadReconcile = true;

  // 5. Acknowledge reconcile (requires attestation checkbox first), switch AIS to 200 -> verify success + onMutationSuccess + writeTag
  const ackBtn = await until(() => findBtn('Not posted in JD Edwards — allow retry'), 'acknowledge reconcile button');
  if (!ackBtn.disabled) {
    throw new Error('Expected reconcile continue button to stay disabled until operator attests.');
  }
  const attestBox = await until(
    () => document.querySelector('input[type="checkbox"]'),
    'reconcile attestation checkbox',
  );
  attestBox.click();
  await until(() => {
    const b = findBtn('Not posted in JD Edwards — allow retry');
    return b && !b.disabled ? b : null;
  }, 'enabled acknowledge reconcile button after attestation');
  findBtn('Not posted in JD Edwards — allow retry').click();
  await until(
    () => !document.body.innerText.includes('Not posted in JD Edwards — allow retry'),
    'reconcile notice dismissed',
  );
  await fetch('/control/mode', { method: 'POST', body: JSON.stringify({ mode: 'success' }) });
  const retryBtn = await until(() => {
    const b = findBtn('Post Completion');
    return b && !b.disabled ? b : null;
  }, 'enabled Post Completion after reconcile unlock');
  retryBtn.click();
  const confirm2 = await until(() => findBtn('Complete Work Order'), 'second confirm dialog button');
  confirm2.click();
  await until(() => eventsLog.some((e) => e.name === 'onMutationSuccess'), 'onMutationSuccess event');
  await until(
    () =>
      writeTagLog.some(
        (w) =>
          w.tagKey === 'completeAck' &&
          w.value === true &&
          typeof w.stationFenceGeneration === 'number' &&
          w.stationFenceGeneration > 0,
      ),
    'writeTag dispatch with station fence generation',
  );
  report.successAfterAck = eventsLog.some((e) => e.name === 'onMutationSuccess');
  report.mutationSuccessEventFired = eventsLog.some((e) => e.name === 'onMutationSuccess');
  report.writeTagDispatched = writeTagLog.some(
    (w) =>
      w.tagKey === 'completeAck' &&
      w.value === true &&
      typeof w.stationFenceGeneration === 'number' &&
      w.stationFenceGeneration > 0,
  );

  bridge.unmount();
  await fetch('/report', { method: 'POST', body: JSON.stringify(report) });
}

runScenario().catch((err) => {
  fetch('/report', { method: 'POST', body: JSON.stringify({ error: String(err && err.stack || err) }) });
});
</script>
</body>
</html>`
}

async function startHarnessServer(
  bundleBytes: Buffer,
  bundleUrlOverride?: string,
): Promise<{
  readonly server: Server
  readonly port: number
  readonly reportPromise: Promise<SmokeReport>
}> {
  const ctrl: MockGatewayControl = {
    aisMode: 'success',
    aisCalls: 0,
    fenceGeneration: 0,
    checkpoints: new Map(),
    locks: new Map(),
  }
  let resolveReport!: (report: SmokeReport) => void
  const reportPromise = new Promise<SmokeReport>((res) => {
    resolveReport = res
  })

  const server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      const body = req.method === 'POST' || req.method === 'PUT' ? await readRequestBody(req) : ''
      if (url.pathname === '/report' && req.method === 'POST') {
        res.writeHead(200).end('ok')
        resolveReport(JSON.parse(body || '{}') as SmokeReport)
        return
      }
      if (url.pathname === '/perspective-session.html') {
        const scriptUrl = bundleUrlOverride ?? '/res/e1-stacks/e1-stacks-perspective.umd.js'
        res
          .writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
          .end(buildSmokeHostHtml(scriptUrl))
        return
      }
      if (url.pathname === '/res/e1-stacks/e1-stacks-perspective.umd.js') {
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' }).end(bundleBytes)
        return
      }
      if (handleMockCheckpointOrLock(req, res, url, body, ctrl)) {
        return
      }
      if (handleMockAisOrControl(req, res, url.pathname, body, ctrl)) {
        return
      }
      res.writeHead(404).end('not found')
    })()
  })

  await new Promise<void>((res) => server.listen(0, '0.0.0.0', () => res()))
  const { port } = server.address() as AddressInfo
  return { server, port, reportPromise }
}

async function runChromeSmoke(
  url: string,
  reportPromise: Promise<SmokeReport>,
): Promise<SmokeReport> {
  const chrome = findChrome()
  if (chrome === undefined) {
    throw new Error(
      'Chrome/Chromium binary not found; set CHROME_PATH to run Ignition browser smoke.',
    )
  }
  const userDataDir = mkdtempSync(join(tmpdir(), 'e1-ignition-chrome-'))
  const child = spawn(
    chrome,
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      `--user-data-dir=${userDataDir}`,
      '--window-size=1280,800',
      url,
    ],
    { stdio: 'ignore' },
  )
  try {
    return await Promise.race([
      reportPromise,
      delay(RUN_TIMEOUT_MS).then(() => {
        throw new Error(`Ignition browser smoke timed out after ${RUN_TIMEOUT_MS}ms.`)
      }),
    ])
  } finally {
    child.kill('SIGTERM')
    await delay(300)
    if (child.exitCode === null) {
      child.kill('SIGKILL')
    }
    rmSync(userDataDir, { recursive: true, force: true })
  }
}

function findBuiltModlPath(preferSigned = false): string {
  if (!existsSync(MODL_BUILD_DIR)) {
    throw new Error('Built .modl directory missing; run `pnpm run ignition:build` first.')
  }
  const files = readdirSync(MODL_BUILD_DIR).filter((f) => f.endsWith('.modl'))
  const match = preferSigned ? (files.find((f) => !f.includes('.unsigned.')) ?? files[0]) : files[0]
  if (match === undefined) {
    throw new Error(
      `No .modl found under ${MODL_BUILD_DIR}; run \`pnpm run ignition:build\` first.`,
    )
  }
  return join(MODL_BUILD_DIR, match)
}

function buildEphemeralSignedModl(stagingDir: string): {
  readonly modlPath: string
  readonly certFingerprint: string
} {
  const keystore = join(stagingDir, 'smoke.p12')
  const certFile = join(stagingDir, 'smoke.pem')
  const pass = 'smoke1234'
  const gen = spawnSync(
    'keytool',
    [
      '-genkeypair',
      '-alias',
      'e1stacks',
      '-keyalg',
      'RSA',
      '-keysize',
      '2048',
      '-validity',
      '30',
      '-storetype',
      'PKCS12',
      '-keystore',
      keystore,
      '-storepass',
      pass,
      '-keypass',
      pass,
      '-dname',
      'CN=E1Stacks Smoke, O=TameSystems, C=US',
    ],
    { encoding: 'utf8' },
  )
  if (gen.status !== 0) {
    throw new Error(`Failed generating ephemeral PKCS#12 cert: ${gen.stderr || gen.stdout}`)
  }
  const exp = spawnSync(
    'keytool',
    [
      '-exportcert',
      '-rfc',
      '-alias',
      'e1stacks',
      '-keystore',
      keystore,
      '-storepass',
      pass,
      '-file',
      certFile,
    ],
    { encoding: 'utf8' },
  )
  if (exp.status !== 0) {
    throw new Error(`Failed exporting ephemeral PEM cert: ${exp.stderr || exp.stdout}`)
  }
  const certFingerprint = new X509Certificate(readFileSync(certFile, 'utf8')).fingerprint
    .replaceAll(':', '')
    .toLowerCase()
  const sign = spawnSync(
    'gradle',
    ['-p', 'packages/rondo-ignition-module', 'modl', '--no-daemon'],
    {
      cwd: resolve('.'),
      encoding: 'utf8',
      env: {
        ...process.env,
        IGNITION_SIGNING_KEYSTORE_FILE: keystore,
        IGNITION_SIGNING_KEYSTORE_PASSWORD: pass,
        IGNITION_SIGNING_CERT_FILE: certFile,
        IGNITION_SIGNING_CERT_ALIAS: 'e1stacks',
        IGNITION_SIGNING_CERT_PASSWORD: pass,
      },
    },
  )
  if (sign.status !== 0) {
    throw new Error(`Failed signing E1Stacks.modl with Gradle: ${sign.stderr || sign.stdout}`)
  }
  return { modlPath: findBuiltModlPath(true), certFingerprint }
}

function materializeIgnitionProjectDir(targetDir: string): void {
  const files = buildIgnitionProjectFiles({
    spec: SMOKE_STACK_SPEC,
    version: '0.1.0-smoke',
    mode: 'baked',
    projectName: 'E1Stacks_Smoke',
    connectionProfile: 'default',
    pageRoute: '/smoke',
    includeJythonHooks: true,
  })
  for (const [relPath, content] of Object.entries(files)) {
    const full = join(targetDir, relPath)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, content, 'utf8')
  }
}

async function waitForIgnitionGateway(gatewayPort: number): Promise<void> {
  const deadline = Date.now() + DOCKER_READY_TIMEOUT_MS
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${gatewayPort}/StatusPing`)
      if (res.ok) {
        const text = await res.text()
        if (text.includes('RUNNING') && !text.toUpperCase().includes('COMMISSIONING')) {
          return
        }
      }
    } catch {
      // Gateway still booting
    }
    await delay(2_000)
  }
  throw new Error(
    `Ignition 8.3 Docker Gateway did not reach commissioned RUNNING within ${DOCKER_READY_TIMEOUT_MS}ms.`,
  )
}

function installModlIntoCommissionedGateway(options: {
  readonly containerName: string
  readonly modlPath: string
  readonly certFingerprint: string
  readonly profilesFile: string
  readonly projectDir: string
  readonly stagingDir: string
}): void {
  const { containerName, modlPath, certFingerprint, profilesFile, projectDir, stagingDir } = options
  const mkdirs = spawnSync(
    'docker',
    [
      'exec',
      containerName,
      'sh',
      '-c',
      'mkdir -p /usr/local/bin/ignition/data/config/modules/com.e1pages.ignition.stacks /usr/local/bin/ignition/data/projects/E1Stacks_Smoke',
    ],
    { encoding: 'utf8' },
  )
  if (mkdirs.status !== 0) {
    throw new Error(`Failed creating Ignition module/project dirs: ${mkdirs.stderr}`)
  }
  const copies: readonly (readonly [string, string])[] = [
    [modlPath, '/usr/local/bin/ignition/user-lib/modules/E1Stacks.modl'],
    [
      profilesFile,
      '/usr/local/bin/ignition/data/config/modules/com.e1pages.ignition.stacks/profiles.json',
    ],
    [`${projectDir}/.`, '/usr/local/bin/ignition/data/projects/E1Stacks_Smoke/'],
  ]
  for (const [src, dest] of copies) {
    const res = spawnSync('docker', ['cp', src, `${containerName}:${dest}`], { encoding: 'utf8' })
    if (res.status !== 0) {
      throw new Error(`Failed copying ${src} -> ${dest}: ${res.stderr}`)
    }
  }
  const readJson = spawnSync(
    'docker',
    ['exec', containerName, 'cat', '/usr/local/bin/ignition/data/modules.json'],
    { encoding: 'utf8' },
  )
  if (readJson.status !== 0) {
    throw new Error(`Failed reading Ignition 8.3 modules.json: ${readJson.stderr}`)
  }
  const modulesMap = JSON.parse(readJson.stdout) as Record<string, unknown>
  modulesMap['com.e1pages.ignition.stacks'] = {
    filename: '/usr/local/bin/ignition/user-lib/modules/E1Stacks.modl',
    onStartup: 'enabled',
    certFingerprint,
  }
  const nextModulesFile = join(stagingDir, 'modules.json')
  writeFileSync(nextModulesFile, `${JSON.stringify(modulesMap, null, 2)}\n`, 'utf8')
  const cpJson = spawnSync(
    'docker',
    ['cp', nextModulesFile, `${containerName}:/usr/local/bin/ignition/data/modules.json`],
    { encoding: 'utf8' },
  )
  if (cpJson.status !== 0) {
    throw new Error(`Failed updating Ignition 8.3 modules.json: ${cpJson.stderr}`)
  }
  const chown = spawnSync(
    'docker',
    [
      'exec',
      '-u',
      'root',
      containerName,
      'chown',
      '-R',
      '2003:2003',
      '/usr/local/bin/ignition/user-lib/modules/E1Stacks.modl',
      '/usr/local/bin/ignition/data/modules.json',
      '/usr/local/bin/ignition/data/config/modules/com.e1pages.ignition.stacks',
      '/usr/local/bin/ignition/data/projects/E1Stacks_Smoke',
    ],
    { encoding: 'utf8' },
  )
  if (chown.status !== 0) {
    throw new Error(`Failed setting Ignition file ownership: ${chown.stderr}`)
  }
  const restart = spawnSync('docker', ['restart', containerName], { encoding: 'utf8' })
  if (restart.status !== 0) {
    throw new Error(`Failed restarting Ignition 8.3 container: ${restart.stderr}`)
  }
}

async function runDockerGatewayCheck(aisPort: number): Promise<Buffer> {
  const staging = mkdtempSync(join(tmpdir(), 'e1-ignition-docker-'))
  const { modlPath, certFingerprint } = buildEphemeralSignedModl(staging)
  const containerName = `e1-ignition-smoke-${Date.now()}`
  const hostPort = 18_088
  const projectDir = join(staging, 'project')
  const profilesFile = join(staging, 'profiles.json')
  materializeIgnitionProjectDir(projectDir)
  writeFileSync(
    profilesFile,
    JSON.stringify(
      {
        profiles: [
          {
            profileId: 'default',
            baseUrl: `http://host.docker.internal:${aisPort}`,
            authMode: 'token',
            timeoutMs: 10_000,
            maxResponseBytes: 4_194_304,
            allowInsecureHttp: true,
            allowedOrchPrefix: 'ORCH_',
          },
        ],
      },
      null,
      2,
    ),
  )

  const run = spawnSync(
    'docker',
    [
      'run',
      '-d',
      '--name',
      containerName,
      '-p',
      `${hostPort}:8088`,
      '--add-host=host.docker.internal:host-gateway',
      '-e',
      'ACCEPT_IGNITION_EULA=Y',
      '-e',
      'GATEWAY_ADMIN_USERNAME=admin',
      '-e',
      'GATEWAY_ADMIN_PASSWORD=password',
      '-e',
      'IGNITION_EDITION=standard',
      IGNITION_IMAGE,
    ],
    { encoding: 'utf8' },
  )
  if (run.status !== 0) {
    rmSync(staging, { recursive: true, force: true })
    throw new Error(`Failed starting Ignition 8.3 Docker container: ${run.stderr || run.stdout}`)
  }

  try {
    process.stdout.write(
      `Waiting for Ignition 8.3 Gateway (${containerName}) initial commissioning on port ${hostPort}...\n`,
    )
    await waitForIgnitionGateway(hostPort)
    installModlIntoCommissionedGateway({
      containerName,
      modlPath,
      certFingerprint,
      profilesFile,
      projectDir,
      stagingDir: staging,
    })
    await delay(4_000)
    await waitForIgnitionGateway(hostPort)
    const res = await fetch(
      `http://127.0.0.1:${hostPort}/res/e1-stacks/e1-stacks-perspective.umd.js`,
    )
    if (!res.ok) {
      throw new Error(
        `Live Ignition 8.3 Gateway returned HTTP ${res.status} for /res/e1-stacks/e1-stacks-perspective.umd.js`,
      )
    }
    const text = await res.text()
    if (!text.includes('e1.stacks.player')) {
      throw new Error(
        'Mounted bundle served by Ignition 8.3 Gateway did not contain e1.stacks.player.',
      )
    }
    process.stdout.write(
      `Live Ignition 8.3 Gateway mounted E1Stacks.modl and served /res/e1-stacks/e1-stacks-perspective.umd.js (${text.length} bytes).\n`,
    )
    return Buffer.from(text, 'utf8')
  } finally {
    spawnSync('docker', ['rm', '-f', containerName], { stdio: 'ignore' })
    rmSync(staging, { recursive: true, force: true })
  }
}

function assertSmokeReport(report: SmokeReport): void {
  if (report.error !== undefined) {
    throw new Error(`Ignition smoke browser error: ${report.error}`)
  }
  const checks: readonly (readonly [string, boolean | undefined])[] = [
    [
      'registeredComponentType === e1.stacks.player',
      report.registeredComponentType === 'e1.stacks.player',
    ],
    ['initialRendered', report.initialRendered],
    ['badTagBlocked', report.badTagBlocked],
    ['failureReconcileShown', report.failureReconcileShown],
    ['survivedReloadReconcile', report.survivedReloadReconcile],
    ['successAfterAck', report.successAfterAck],
    ['mutationSuccessEventFired', report.mutationSuccessEventFired],
    ['writeTagDispatched', report.writeTagDispatched],
  ]
  const failed = checks.filter(([, ok]) => ok !== true).map(([name]) => name)
  if (failed.length > 0) {
    throw new Error(
      `Ignition smoke assertions failed: ${failed.join(', ')}\nReport: ${JSON.stringify(report)}`,
    )
  }
}

async function main(): Promise<void> {
  const args = new Set(process.argv.slice(2))
  const useDocker = args.has('--docker')
  if (!existsSync(WEB_BUNDLE_PATH)) {
    throw new Error(
      `Perspective UMD bundle missing at ${WEB_BUNDLE_PATH}; run \`pnpm run ignition:web:build\` first.`,
    )
  }
  assertDistFreeOfTestSentinels(resolve('packages', 'rondo-ignition-web', 'dist'))
  let bundleBytes: Buffer = readFileSync(WEB_BUNDLE_PATH)
  const harness = await startHarnessServer(bundleBytes)
  try {
    if (useDocker) {
      bundleBytes = await runDockerGatewayCheck(harness.port)
    }
    const report = await runChromeSmoke(
      `http://127.0.0.1:${harness.port}/perspective-session.html`,
      harness.reportPromise,
    )
    assertSmokeReport(report)
    process.stdout.write(
      `Ignition Perspective smoke passed (${useDocker ? 'Docker 8.3 Gateway + Chrome' : 'Fast Harness + Chrome'}): ${JSON.stringify(report)}\n`,
    )
  } finally {
    harness.server.close()
  }
}

await main()
