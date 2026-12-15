import { TRUST_MANIFEST_FILE, renderStackTrustManifestScript } from '@tamesystems/rondo-host'

import type { WorldTrustConfig } from './types.ts'

// Renders the stand-in EnterpriseOne JAS shell: a same-origin iframe around the built Classic
// Page plus the top.AISProxy / callAISService bridge that forwards AIS REST calls to the World.

function safeJson(value: unknown): string {
  return JSON.stringify(value).replaceAll('<', '\\u003c')
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

export interface RenderJasShellOptions {
  readonly page: 'studio' | 'player'
  readonly pagePath: string
  readonly environment: string
  readonly userId: string
  readonly role: string
  readonly stackId?: string | undefined
  readonly embed?: boolean | undefined
}

const SHELL_SCRIPT = String.raw`
const SHELL_CONFIG = __SHELL_CONFIG__;

function readCookieRole() {
  return SHELL_CONFIG.role;
}

window.getUserId = () => SHELL_CONFIG.userId;
window.getUserName = () => SHELL_CONFIG.userId + ' (E2E World)';
window.getEnvironment = () => SHELL_CONFIG.environment;
window.getLoginRole = () => readCookieRole();
window.getRole = () => readCookieRole();
window.getUserInfo = () => ({
  userId: SHELL_CONFIG.userId,
  fullName: SHELL_CONFIG.userId + ' (E2E World)',
  env: SHELL_CONFIG.environment,
  role: readCookieRole(),
  addressNumber: '1001',
  servicePack: '9.2.26.2',
  locale: 'en_US',
  country: 'US',
  lang: 'en',
  simpleDateFormat: 'MM/dd/yyyy',
  dateSeperator: '/',
  decimalFormat: '.',
  userTimeZone: 'America/New_York',
});
window.CHP_SP = {
  userHasCreateAuthority: true,
  userHasPublishAuthority: true,
  userHasReserveAuthority: true,
  activeE1page: { omwObjectName: 'E1P_E2E_WORLD', prodCode: '55', name: SHELL_CONFIG.page },
};
window.CheckForOracleSSOLoginPage = (text) =>
  typeof text === 'string' && text.includes('Oracle Access Manager');
function serviceUrl(service, version, path) {
  const clean = String(service).replace(/^\/+/, '').replace(/\.ais$/i, '');
  const lower = clean.toLowerCase();
  if (lower === 'discover') return '/jderest/discover';
  if (lower === 'capabilities') return '/jderest/v2/defaultconfig';
  const trimmed = clean;
  let slug = trimmed;
  let inferred = '';
  const match = /^(v[23])\/(.+)$/i.exec(trimmed);
  if (match) {
    inferred = match[1].toLowerCase();
    slug = match[2];
  }
  const resolvedVersion = version || inferred || 'v2';
  const base = '/jderest/' + resolvedVersion + '/' + slug;
  const segments = (path || [])
    .map((part) => String(part).trim())
    .filter((part) => part !== '')
    .map((part) => encodeURIComponent(part));
  return segments.length > 0 ? base + '/' + segments.join('/') : base;
}

function appendGetQuery(url, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return url;
  const params = [];
  for (const key of Object.keys(input)) {
    const value = input[key];
    if (value === undefined || value === null) continue;
    params.push(
      encodeURIComponent(key) +
        '=' +
        encodeURIComponent(typeof value === 'string' ? value : JSON.stringify(value)),
    );
  }
  return params.length === 0 ? url : url + (url.includes('?') ? '&' : '?') + params.join('&');
}

function aisFetch(url, method, input, reply) {
  const init = { method: method || 'POST', headers: { Accept: 'application/json' } };
  let target = url;
  if (init.method === 'GET') {
    target = appendGetQuery(url, input);
  } else {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(input ?? {});
  }
  fetch(target, init)
    .then(async (response) => {
      const text = await response.text();
      reply(text);
    })
    .catch((error) => {
      reply(JSON.stringify({ status: 'ERROR', message: String(error) }));
    });
}

const realProxy = {
  callOrchestration(name, input, reply) {
    aisFetch(
      '/jderest/orchestrator/' + encodeURIComponent(String(name)),
      'POST',
      input,
      reply,
    );
  },
  callService(input, service, reply, version, method, path) {
    aisFetch(serviceUrl(service, version, path), method || 'POST', input, reply);
  },
};

window.AISProxy = realProxy;
window.callAISService = (input, service, reply) => realProxy.callService(input, service, reply);
window.callAISServiceV2 = (input, service, reply) =>
  realProxy.callService(input, service, reply, 'v2');
window.callAISServiceV3 = (input, service, reply) =>
  realProxy.callService(input, service, reply, 'v3');
`

const TRUST_SCRIPT_TAG = `<script src="./${TRUST_MANIFEST_FILE}"></script>`

/** Renders the deployment-time trust-manifest.js script exactly as Classic Page packaging does. */
export function renderClassicPageTrustManifestScript(trust: WorldTrustConfig): string {
  return renderStackTrustManifestScript(trust)
}

/** Injects the trust-manifest.js script before the module entry, matching Classic Page packaging. */
export function injectClassicPageTrustManifestTag(html: string): string {
  if (html.includes(TRUST_MANIFEST_FILE)) {
    return html
  }
  const moduleScript = /<script\b[^>]*\btype=["']module["'][^>]*>/i.exec(html)
  if (moduleScript?.index !== undefined) {
    return `${html.slice(0, moduleScript.index)}    ${TRUST_SCRIPT_TAG}\n    ${html.slice(moduleScript.index)}`
  }
  const headEnd = /<\/head>/i.exec(html)
  if (headEnd?.index !== undefined) {
    return `${html.slice(0, headEnd.index)}    ${TRUST_SCRIPT_TAG}\n  ${html.slice(headEnd.index)}`
  }
  return `${TRUST_SCRIPT_TAG}\n${html}`
}

export function renderJasShellHtml(options: RenderJasShellOptions): string {
  const params = new URLSearchParams()
  if (options.stackId !== undefined) {
    params.set('stack', options.stackId)
  }
  if (options.embed === true) {
    params.set('embed', '1')
  }
  const search = params.toString()
  const query = search === '' ? '' : `?${search}`
  const pageUrl = `${options.pagePath}home.html${query}`
  const config = {
    page: options.page,
    environment: options.environment,
    userId: options.userId,
    role: options.role,
  }
  const script = SHELL_SCRIPT.replace('__SHELL_CONFIG__', safeJson(config))
  const title = escapeHtml(`E1 World JAS Shell · ${options.page}`)
  const frameTitle = escapeHtml(`${options.page} Classic Page`)
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<link rel="icon" href="data:," />
<title>${title}</title>
<style>
html, body { margin: 0; height: 100%; }
body { display: grid; grid-template-rows: auto 1fr; }
header { font: 12px system-ui, sans-serif; padding: 6px 10px; background: #161513; color: #f5f4f2; }
iframe { width: 100%; height: 100%; border: 0; display: block; background: #fff; }
main { min-height: 0; }
</style>
</head>
<body>
<header>JD Edwards EnterpriseOne JAS World · ${escapeHtml(options.environment)} · ${escapeHtml(options.userId)}</header>
<main><iframe id="e1-classic-page" title="${frameTitle}" src="${escapeHtml(pageUrl)}"></iframe></main>
<script>${script}</script>
</body>
</html>
`
}
