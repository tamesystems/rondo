// Interactive stand-in EnterpriseOne JAS shell HTML generator for local testing of any Classic Page
// inside a real same-origin iframe (`top.AISProxy.callOrchestration` + `top.getUserId`).

export interface InteractiveShellOptions {
  readonly page: string
  readonly pagePath: string
  readonly userId?: string
  readonly environment?: string
  readonly fixturesJson?: string
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

const SHELL_CSS = `
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: #262523; color: #f5f4f2; display: grid; grid-template-rows: auto 1fr auto; height: 100vh; }
    header { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 14px; padding: 10px 16px; background: #161513; border-bottom: 1px solid #3c3a37; font-size: 13px; }
    header strong { color: #7dd3fc; letter-spacing: 0.02em; }
    label { display: inline-flex; align-items: center; gap: 6px; color: #d6d3ce; }
    input, select, button { font: inherit; font-size: 12px; border-radius: 4px; border: 1px solid #4e4b47; background: #2b2927; color: #f5f4f2; padding: 4px 8px; }
    button { cursor: pointer; }
    button:hover { background: #3b3835; }
    main { display: flex; gap: 12px; padding: 12px; overflow: auto; justify-content: center; align-items: stretch; }
    .frame-wrap { display: flex; flex-direction: column; flex: 1 1 1000px; max-width: 1000px; min-width: 360px; background: #fff; border-radius: 6px; overflow: hidden; box-shadow: 0 4px 20px rgb(0 0 0 / 0.35); }
    main.full .frame-wrap { max-width: none; }
    .frame-bar { display: flex; justify-content: space-between; align-items: center; padding: 4px 10px; background: #312f2c; font-size: 12px; color: #d6d3ce; }
    iframe { width: 100%; flex: 1; border: 0; background: #fff; }
    details.log { background: #161513; border-top: 1px solid #3c3a37; font-size: 12px; }
    details.log summary { padding: 8px 16px; cursor: pointer; user-select: none; color: #d6d3ce; }
    #log-list { margin: 0; padding: 0 16px 10px; max-height: 180px; overflow: auto; list-style: none; font-family: ui-monospace, monospace; }
    #log-list li { padding: 3px 0; border-top: 1px solid #262523; white-space: pre-wrap; word-break: break-word; }
`

const DEFAULT_DISCOVER_JSON = JSON.stringify({
  orchestrations: [
    {
      name: 'DEMO_ORCH_HELD_ORDERS_GET',
      udoGroup: 'SALES_OPS',
      description:
        'Returns open sales orders currently on credit or margin hold for a branch plant.',
      inputFormat: 'JDE Standard',
      inputs: [
        { name: 'Branch_Plant', type: 'String', required: true },
        { name: 'Hold_Code', type: 'String', required: false },
      ],
      outputs: [{ name: 'fs_DATABROWSE_F4201', type: 'Array' }],
    },
    {
      name: 'DEMO_ORCH_RELEASE_HOLD',
      udoGroup: 'SALES_OPS',
      description:
        'Releases a credit or margin hold on a single sales order and records a reason code.',
      inputFormat: 'JDE Standard',
      containsContinueOnError: true,
      inputs: [
        { name: 'Order_Number', type: 'String', required: true },
        { name: 'Order_Type', type: 'String', required: true },
        { name: 'Release_Reason', type: 'String', required: true },
      ],
      outputs: [{ name: 'jde__status', type: 'String' }],
    },
    {
      name: 'DEMO_ORCH_ADDRESSBOOKUPDATE',
      udoGroup: 'MASTER_DATA',
      description: 'Updates an Address Book alpha name.',
      inputFormat: 'JDE Standard',
      inputs: [
        { name: 'Address_Number', type: 'String', required: true },
        { name: 'Name', type: 'String', required: true },
      ],
    },
  ],
}).replaceAll('<', '\\u003c')

const DEFAULT_CAPABILITIES_JSON = JSON.stringify({
  aisVersion: '9.2.26.2',
  keepJasSessionOpen: true,
  capabilityList: [
    'orchestrator',
    'orchestrationDiscovery',
    'dataservice',
    'dataServiceAggregation',
    'jargon',
    'watchlist',
    'urlMediaObjects',
  ],
}).replaceAll('<', '\\u003c')

const SHELL_HOST_SYNC_SCRIPT = `
    function syncHostGlobals() {
      if (scenarioEl.value === 'detached') {
        delete window.AISProxy;
        delete window.getUserId;
        delete window.getUserName;
        delete window.getEnvironment;
        delete window.getLoginRole;
        delete window.getUserInfo;
        delete window.runE1App;
        delete window.runE1AppWithQuery;
        delete window.runE1AppFromWatchlist;
        delete window.runE1UBE;
        delete window.launchE1Page;
        delete window.doFastPath;
        delete window.openMessageCenter;
        delete window.sendEmailRequest;
        delete window.sendMeetingInviteRequest;
        delete window.syncRecentReports;
        delete window.setCloseMainWin;
        delete window.CheckForOracleSSOLoginPage;
        delete window.CHP_SP;
      } else {
        window.AISProxy = realProxy;
        window.getUserId = () => userEl.value.trim();
        window.getUserName = () => userEl.value.trim() + ' (E1 Shell)';
        window.getEnvironment = () => envEl.value;
        window.getLoginRole = () => 'DEMOROLE1';
        window.getUserInfo = () => ({
          userId: userEl.value.trim(),
          fullName: userEl.value.trim() + ' (E1 Shell)',
          env: envEl.value,
          role: 'DEMOROLE1',
          addressNumber: '4242',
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
          activeE1page: { omwObjectName: 'E1P_LOCAL_SHELL', prodCode: '55', name: 'Local E1 Shell' },
        };
        window.runE1App = (appId, formId, version, _menuSysCode, _taskName, tmpl, data, mode) => {
          const detail = [appId, formId, version].filter(Boolean).join('/');
          logCall('runE1App ' + detail + ' mode=' + (mode ?? 1) + (tmpl ? ' ' + tmpl + ' = ' + data : ''));
        };
        window.runE1AppWithQuery = (appId, formId, version, queryWOBNM, _tmpl, _data, adhoc) => {
          logCall('runE1AppWithQuery ' + [appId, formId, version, queryWOBNM].filter(Boolean).join('/') + (adhoc ? ' adhoc=' + adhoc.slice(0, 80) : ''));
        };
        window.runE1AppFromWatchlist = (appId, formId, version, watchlistId) => {
          logCall('runE1AppFromWatchlist ' + [appId, formId, version, watchlistId].filter(Boolean).join('/'));
        };
        window.runE1UBE = (ubeId, launchAction, version, promptPO) => {
          logCall('runE1UBE ' + [ubeId, version, launchAction, promptPO].filter(Boolean).join('/'));
        };
        window.launchE1Page = (pageKey, pageNav) => {
          logCall('launchE1Page ' + pageKey + (pageNav ? ' (' + pageNav + ')' : ''));
        };
        window.doFastPath = (cmd) => logCall('doFastPath ' + cmd);
        window.openMessageCenter = () => logCall('openMessageCenter');
        window.sendEmailRequest = (emailJSON) => logCall('sendEmailRequest ' + JSON.stringify(emailJSON || {}));
        window.sendMeetingInviteRequest = (meetingInviteJSON) => logCall('sendMeetingInviteRequest ' + JSON.stringify(meetingInviteJSON || {}));
        window.syncRecentReports = (force) => logCall('syncRecentReports force=' + Boolean(force));
        window.setCloseMainWin = (allow) => logCall('setCloseMainWin allow=' + Boolean(allow));
        window.CheckForOracleSSOLoginPage = (text) => typeof text === 'string' && text.includes('Oracle Access Manager');
      }
    }
`

function shellScript(pagePath: string, safeFixtures: string): string {
  return `
    const PAGE_URL = ${JSON.stringify(`${pagePath}home.html`)};
    const FIXTURES = ${safeFixtures};
    const DEFAULT_DISCOVER = ${DEFAULT_DISCOVER_JSON};
    const DEFAULT_CAPABILITIES = ${DEFAULT_CAPABILITIES_JSON};
    const browse = (form, rowset) => ({ ServiceRequest1: { [form]: { data: { gridData: { rowset } } } } });
    const stage = document.getElementById('stage');
    const logList = document.getElementById('log-list');
    const logCount = document.getElementById('log-count');
    const scenarioEl = document.getElementById('scenario');
    const userEl = document.getElementById('user-id');
    const envEl = document.getElementById('env-select');
    let frameSeq = 0;
    let callSeq = 0;

    function logCall(text) {
      callSeq += 1;
      logCount.textContent = String(callSeq);
      const li = document.createElement('li');
      li.textContent = new Date().toLocaleTimeString() + '  ' + text;
      logList.prepend(li);
    }

    function defaultReply(name, input) {
      if (FIXTURES[name]) return FIXTURES[name];
      if (name === 'E1STACKS_ORCH_USERROLES') {
        return browse('fs_DATABROWSE_V95921', [{ F95921_FRROLE: 'DEMOROLE1' }]);
      }
      if (name === 'DEMO_ORCH_HELD_ORDERS_GET') {
        return browse('fs_DATABROWSE_F4201', [
          { F4201_DOCO: '240118', F4201_DCTO: 'SO', F4201_AN8: '4242', F4201_MCU: '00030', F4201_HOLD: 'C1', F4201_OTOT: '14850.00' },
          { F4201_DOCO: '240145', F4201_DCTO: 'SO', F4201_AN8: '5180', F4201_MCU: '00030', F4201_HOLD: 'M1', F4201_OTOT: '8420.50' },
        ]);
      }
      if (name === 'DEMO_ORCH_RELEASE_HOLD') {
        return { jde__status: 'SUCCESS', jde__simpleMessage: 'Sales order hold released in EnterpriseOne.' };
      }
      const text = JSON.stringify(input ?? {});
      if (text.includes('FAIL')) {
        return { status: 'ERROR', message: 'Simulated EnterpriseOne rejection for row containing FAIL.' };
      }
      return { jde__status: 'SUCCESS' };
    }

    const realProxy = {
      callOrchestration(name, input, reply) {
        const mode = scenarioEl.value;
        const respond = () => {
          let body;
          if (mode === 'fail') {
            body = { status: 'ERROR', message: 'Simulated EnterpriseOne validation failure.' };
          } else if (mode === 'expired') {
            body = { status: 'ERROR', message: 'JAS session is invalid or expired (444).' };
          } else {
            body = defaultReply(name, input);
          }
          logCall(name + ' [' + mode + '] -> ' + JSON.stringify(body).slice(0, 180));
          reply(JSON.stringify(body));
        };
        setTimeout(respond, mode === 'slow' ? 3000 : 40);
      },
      callService(input, service, reply, version) {
        const mode = scenarioEl.value;
        const respond = () => {
          let body;
          if (mode === 'fail' || mode === 'expired') {
            body = { status: 'ERROR', message: 'Simulated AIS service failure for ' + service + '.' };
          } else if (service === '/discover.ais') {
            body = FIXTURES['/discover.ais'] ?? DEFAULT_DISCOVER;
          } else if (service === '/capabilities.ais') {
            body = FIXTURES['/capabilities.ais'] ?? DEFAULT_CAPABILITIES;
          } else if (service === '/dataservice.ais' || service === '/v2/dataservice') {
            body = FIXTURES[service] ?? FIXTURES['/dataservice.ais'] ?? { fs_DATABROWSE_F4201: { data: { gridData: { rowset: [] } } } };
          } else if (service === '/jargonservice.ais' || service === '/jargon.ais') {
            body = FIXTURES['/jargonservice.ais'] ?? FIXTURES['/jargon.ais'] ?? { requestedItems: [{ szDict: 'DOCO', colTitle: 'Order Number' }, { szDict: 'OTOT', colTitle: 'Order Total' }] };
          } else if (service === '/watchlist.ais') {
            body = FIXTURES['/watchlist.ais'] ?? { rowcount: { records: 12 }, warningThreshold: 5, criticalThreshold: 10, name: 'Held Orders' };
          } else if (service === '/widget/discover.ais') {
            body = FIXTURES['/widget/discover.ais'] ?? { widgets: [{ id: 'WGT_OPEN_SO', name: 'Open Sales Orders', type: 'BADGE' }] };
          } else if (service === '/widget.ais') {
            body = FIXTURES['/widget.ais'] ?? { value: 42 };
          } else {
            body = FIXTURES[service] ?? {};
          }
          const verTag = version ? ' (' + version + ')' : '';
          logCall('AISProxy.callService ' + service + verTag + ' [' + mode + '] -> ' + JSON.stringify(body).slice(0, 180));
          reply(JSON.stringify(body));
        };
        setTimeout(respond, mode === 'slow' ? 3000 : 40);
      },
    };
${SHELL_HOST_SYNC_SCRIPT}

    function openFrame() {
      syncHostGlobals();
      frameSeq += 1;
      const wrap = document.createElement('div');
      wrap.className = 'frame-wrap';
      const bar = document.createElement('div');
      bar.className = 'frame-bar';
      const label = document.createElement('span');
      label.textContent = 'Frame #' + frameSeq + ' · ' + PAGE_URL;
      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.textContent = 'Remove frame';
      closeBtn.addEventListener('click', () => wrap.remove());
      bar.append(label, closeBtn);
      const iframe = document.createElement('iframe');
      iframe.src = PAGE_URL;
      wrap.append(bar, iframe);
      stage.append(wrap);
    }

    function reloadAll() {
      syncHostGlobals();
      const count = Math.max(1, stage.querySelectorAll('iframe').length);
      stage.innerHTML = '';
      for (let i = 0; i < count; i += 1) openFrame();
    }

    document.getElementById('add-frame').addEventListener('click', openFrame);
    document.getElementById('reload-all').addEventListener('click', reloadAll);
    scenarioEl.addEventListener('change', () => {
      syncHostGlobals();
      if (scenarioEl.value === 'detached') reloadAll();
    });
    const widthBtn = document.getElementById('toggle-width');
    widthBtn.addEventListener('click', () => {
      const full = stage.classList.toggle('full');
      widthBtn.textContent = full ? 'Width: Full' : 'Width: 1000px';
    });

    openFrame();
`
}

/** Renders the local interactive EnterpriseOne shell page that iframes a built Classic Page. */
export function renderInteractiveE1Shell(options: InteractiveShellOptions): string {
  const {
    page,
    pagePath,
    userId = 'E1SHELLUSER',
    environment = 'JDV920',
    fixturesJson = '{}',
  } = options
  const safeFixtures = fixturesJson.replaceAll('<', '\\u003c')
  const title = `E1 Shell · ${escapeHtml(page)}`

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${title}</title>
  <style>${SHELL_CSS}</style>
</head>
<body>
  <header>
    <strong>EnterpriseOne Shell</strong>
    <span>Page: <code>${escapeHtml(page)}</code></span>
    <label>User <input id="user-id" value="${escapeHtml(userId)}" size="12" /></label>
    <label>Env
      <select id="env-select">
        <option value="JDV920"${environment === 'JDV920' ? ' selected' : ''}>JDV920</option>
        <option value="PY920"${environment === 'PY920' ? ' selected' : ''}>PY920</option>
        <option value="JPD920"${environment === 'JPD920' ? ' selected' : ''}>JPD920</option>
      </select>
    </label>
    <label>Scenario
      <select id="scenario">
        <option value="normal">Normal</option>
        <option value="slow">Slow (3s)</option>
        <option value="fail">Validation failure</option>
        <option value="expired">Expired session (444)</option>
        <option value="detached">No host (detached)</option>
      </select>
    </label>
    <button id="toggle-width" type="button">Width: 1000px</button>
    <button id="add-frame" type="button">Open 2nd frame</button>
    <button id="reload-all" type="button">Reload frames</button>
  </header>
  <main id="stage"></main>
  <details class="log" open>
    <summary>AISProxy call log (<span id="log-count">0</span>)</summary>
    <ul id="log-list"></ul>
  </details>
  <script>${shellScript(pagePath, safeFixtures)}</script>
</body>
</html>`
}
