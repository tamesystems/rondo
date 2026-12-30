# JDE Classic Pages

How Rondo Classic Pages reach users. Apps are deployed as a Classic EnterpriseOne Page of type **Upload HTML
Content**, and that is how it is tested and used. The system is on release 9.2.7.2, so items below
tied to a later Tools release don't apply until an upgrade.

Each statement is tagged with how far it can be trusted:

- **[Oracle]** stated in Oracle's documentation. Links are under [Sources](#sources).
- **[Oracle 9.1]** stated only in the 9.1 guide. It may still hold, but no 9.2 page says so.
- **[Helper]** read from the copy of Oracle's `e1pagehelper.js` that shipped with the legacy app. That
  copy predates Tools 9.2.7, so it shows what one release did, not a supported contract.
- **[Observed 9.2.26.2]** empirically verified against an EnterpriseOne Tools 9.2.26.2 JAS + AIS
  environment.
- **[Community]** reported by practitioners, not confirmed by Oracle.
- **[Unverified]** an open question. Check it on the real system before relying on it.

## What a Classic Page is

- HTML built outside EnterpriseOne, then added to it. Called E1 Pages until Tools 9.2.0.2, Classic
  Pages since. [Oracle][overview]
- Created at Personalization > Manage Content - Classic Pages. The page type is either **Page URL** or
  **Upload HTML Content**, a zip. [Oracle][creating]
- Oracle recommends product code 55 for custom pages; its JET tutorial uses the 52-59 range.
  [Oracle][creating] [Oracle][jet-test]
- **View Content** previews the page. **Download** rebuilds a zip of what was uploaded, which is a way
  to recover the deployed version. [Oracle][creating]

## The zip

`pnpm run package` builds `release/studio-classic-page-<version>.zip` (with version dots replaced by underscores, e.g. `studio-classic-page-0_6_0.zip`, to satisfy Oracle's single-extension filename rule) and refuses to if these rules
would fail, or if the build has no version from git. The rules live in `packages/jde-classic-page/src/classic-page.ts`
(re-exported through `@tamesystems/rondo-packager`). The version is in `home.html` as `<meta name="studio-version">`,
not in a file of its own, because the default extension list allows neither `.json` nor `.txt`. See [`RELEASING.md`](./RELEASING.md).

- **Entry file:** `home.html` at the root of the zip, "for EnterpriseOne to recognize and display it".
  [Oracle 9.1][design] The 9.2 tutorials still use `home.html`. [Oracle][jet-test] What a zip without
  it does on current Tools, whether rejected or accepted and blank, is [Unverified].
- **File types:** the default `E1PageContentExtensionList` allows `asp, bmp, css, dat, dip, gif, htm,
  html, ico, img, jfif, jpe, jpeg, jpg, js, mf, pdf, png, svg, tif, tiff, xml`. Administrators can
  change it. [Oracle][inclusion] So `json`, `map`, and `woff` need an administrator's change.
- **File names:** no `;` or `:`, and no more than one extension, so `main.abc.js` fails. Files with no
  extension need `noext` on the list. Zip contents are scanned for names, types, and image
  signatures. [Oracle][restrictions]
- **Build it from inside the folder.** Zipping the folder itself nests `home.html` one level down.
  A stray `.DS_Store` has been reported to fail an upload with "File upload failed. Check logs for
  errors" [Community][mos-upload]; that Oracle note could not be read in full. Finder's Compress
  adds that kind of file, so use `pnpm run package`.
- **Subfolders:** Rondo's `assets/` folder relies on them. On Tools 9.2.26.2 **View Content**
  preview, five relative assets under `img/` resolved against the page directory and returned HTTP
  200 even though the entry URL (`.../home.e1page?...`) included a query string. [Observed 9.2.26.2]
  Published UDO URL routing on 9.2.7.2 remains [Unverified].

## Publishing

- A page is a UDO (user-defined object). It must be shared and approved before it is available at
  runtime, and users need View permission. [Oracle][creating] Pages run through an external form need
  sharing but not UDO View security. [Oracle][jet-test]
- Approve or share in P98220U or P98220W. To reach other path codes, advance the project with Transfer
  Activity Rules, then Approve/Share again while signed in to that environment. [Oracle][ux-import]
- Moving a page between environments has also been done by importing the downloaded zip into a new
  page, which does not carry over its identity or security. [Community][shannon-move]
- After an update, users may need to clear the browser cache or sign in again. Oracle requires a cache
  clear after UDO View security changes. [Oracle][udo-view] The wider advice is [Community][jdelist-jet].
- Whether a re-upload replaces content in place, and how uploads reach every JAS server in a cluster,
  are [Unverified]. So is the URL an uploaded page is served from: Rondo's relative asset paths
  assume nothing about it, but a query-string URL would break them.

## How a page talks to EnterpriseOne

- **Frames:** the page runs in a frame under the EnterpriseOne shell, one level deeper inside a
  composite page. [Helper] On Tools 9.2.26.2, an uploaded Classic Page preview opened two levels
  below `top` (`top.9.0`), same-origin, with no `sandbox` attribute on either ancestor iframe.
  [Observed 9.2.26.2] Exact depth is not documented, which is why Rondo reads `top` rather than
  counting parents.
- **Oracle's API:** the documented route is `e1pagehelper.js`, with `callAISOrchestration`, `getUserId`,
  and so on. [Oracle][ais-apis] The helper's versions are thin wrappers over
  `top.AISProxy.callOrchestration(name, input, callback, version?)`,
  `top.AISProxy.callService(input, service, callback, version?, method?, path?)`, and
  `top.getUserInfo()` / `top.getUserId()`. [Helper] [Observed 9.2.26.2] Note that `top.AISProxy`
  exposes `callService` (not `callAISService`), mutates plain-object `input` arguments in place, and
  expects servlet paths like `/dataservice.ais` with `version: 'v2'` rather than `/v2/dataservice`.
  `@tamesystems/rondo-host` calls `top.AISProxy` directly with cloned payloads. A community gist that uses
  `parent.parent.AISProxy` is a modified standalone copy. [Community][gist]
- **The shell's globals are an undocumented dependency.** `top` itself is the standard
  [`window.top`](https://developer.mozilla.org/en-US/docs/Web/API/Window/top). What Oracle doesn't
  document is what the shell page defines on it, such as `AISProxy`, `getUserInfo`, `runE1App`
  (8 arguments on `top`, vs. 7 on `e1pagehelper.js`), and `getUserId`; it documents the helper's
  functions instead. Recheck these after any Tools upgrade. Reading them also needs the page to be
  same-origin with the shell, which an uploaded page should be.
- **Identity:** the helper's comments require "display system information" to be enabled for
  `getUserId` and `getEnvironment`, and "show name in menu" for `getUserName`. [Helper] On Tools
  9.2.26.2, `top.getUserId()` and `top.getEnvironment()` each trigger a synchronous
  `getAboutInformation()` XHR, and `top.getRole` is absent; `top.getUserInfo()` returns `userId`,
  `fullName`, `role`, `env`, `addressNumber`, `locale`, `dateFormat`, `decimalFormat`,
  `userTimeZone`, and `servicePack` in a single call. [Observed 9.2.26.2]
- **Auth:** pages using the helper authenticate with a PS Token and run as the signed-in user. AIS
  sessions correspond to JAS sessions. [Oracle][auth] Keep JAS Session Open must be on. [Oracle][keep-jas]
- **Orchestration access:** users need View security on each orchestration they call. [Oracle][orch-trouble]

## AIS responses

The orchestration endpoint documents `200`, `400`, `403`, `415`, `444` (invalid token), and `500`. The
`444` and `500` bodies are a `ServiceErrorResponse` with `message`, `exception` (the class of the
exception), `status` (`ERROR` or `WARNING`), and others. [Oracle][orch-post]

A success body is defined by each orchestration. Oracle documents `jde__simpleMessage` and
`jde__status` as output elements, added in Tools 9.2.5.4, but not `jde__status`'s values. A warning
comes back through `jde__simpleMessage` when an orchestration completes although a step failed under
Continue on Error. [Oracle][response-messages] Rondo reads a message starting with a warning or
error word as unconfirmed or failed, but the wording is unverified, so capture what these look like
on your orchestrations.

`classifyOutcome` in `@tamesystems/jde-wire` (and `classifyJdeMutationOutcome` in `@tamesystems/rondo-stacks`) recognizes the error body. **What `AISProxy` hands the callback for these statuses is
partially verified**: inspection of `E1AJAX` on Tools 9.2.26.2 confirms error paths that handle
failures without invoking the caller's callback [Observed 9.2.26.2], validating our timeout and
unknown-outcome ledger design. Exact callback payloads for individual orchestration failures,
expired sessions, and timeouts remain [Unverified]—capture real callbacks for each case before
trusting a large run:

- complete success, and a validation failure
- partial failure of a grouped order
- authorization failure, and an expired session
- a server error, and a request that outlives the 2 minute timeout

## Security settings that can affect the page

- **Framebusting** governs EnterpriseOne's own pages. The default, `differentDomain`, makes them take
  over a cross-origin parent. [Oracle][framebusting]
- **CSP** is enabled from Tools 9.2.8.3, with `CSP_ALLOWED_DIRECTIVE_SCHEME` soft coding in P954000
  from 9.2.8.4. Changes need a fresh sign-in. [Oracle][csp] [Oracle][csp-create] That is later than
  9.2.7.2, so treat this as an upgrade check. On Tools 9.2.26.2, the authenticated shell sent an
  enforcing CSP while the uploaded Classic Page preview returned HTTP 200 with no CSP,
  CSP-Report-Only, or `X-Frame-Options` header. [Observed 9.2.26.2] Published page headers on target
  environments remain [Unverified].
- If CSP does apply, note that an iframe loaded over HTTP follows its own response's policy; it does
  not inherit the shell's just for being same-origin. Check for violations in the browser console on
  the real page instead of loosening the policy in advance. Rondo uses no `eval`. Its inline style
  attributes, in `home.html`, only lay out the loading message.

## Checks on the real system

1. Object name, and that the HTML and AIS servers are both on 9.2.7.2. In the console of the Classic Page
   frame, `typeof top.AISProxy?.callOrchestration` should be `'function'`.
2. In DevTools, on the Classic Page frame: final URL, `document.baseURI`, response headers (CSP, including
   report-only, and `X-Frame-Options`), and any `sandbox` attribute on ancestor iframes.
3. Both JavaScript files return JavaScript content types, not a sign-in page. Module scripts fail on
   anything else.
4. CSV import, XLSX import, exports, and the grouped results email all work. An export should be
   opened, not just triggered: a sandboxed frame can block a download without an error.
5. The `AISProxy` callback cases above.
6. Switching EnterpriseOne tabs mid-run. If that replaces the frame, the run record is what survives.
7. Whether AIS enforces authorization on the server, since Rondo only filters what it shows.
8. What the results email orchestration delivers, and how a partly successful grouped request reports
   its lines.

## Metadata Endpoint Verification Checklist (Tools 9.2.26 Spike)

Verified live against **EnterpriseOne Tools 9.2.26.2 (`JPS920`, `SYSADMIN` / `*ALL`)** on 2026-12-13 (both direct AIS REST and embedded inside the live JAS `E1Menu.maf` Classic Page frame):

- **Direct `F0005` UDC Data Service (`/jderest/v2/dataservice` & `top.AISProxy.callService('/dataservice.ais', ..., 'v2')`):** **Verified HTTP 200** both direct and via `top.AISProxy.callService` inside a live Classic Page iframe. **Critical wire-format requirement:** AIS Data Service requires unprefixed Data Dictionary aliases (`F0005.SY`, `F0005.RT`, `F0005.KY`, `F0005.DL01`); SQL-prefixed names (`F0005.DRSY`, `F0005.DRRT`, `F0005.DRKY`) fail with **HTTP 500** (`Unable to initialize request (invalid inputs)`). Returned `F0005_KY` values are left-padded to 10 characters (e.g. `"         A"`, `" "`), so consumers must `.trim()` while preserving intentional blank entries. *(Still verify table View Security for non-SYSADMIN customer BA roles during rollout.)*
- **Data Dictionary & Object Metadata:** **Verified HTTP 200** across all four metadata paths:
  - `/jderest/v2/jargonservice` returns `requestedItems[].colTitle` and `rowDescription` cleanly (note: `/jderest/v2/jargon` returns 404 and legacy `/jderest/jargonservice` returns `"deprecated": true`).
  - `/jderest/v2/dataservice` on `F9210` (filtered by `F9210.DTAI`) returns full DD specifications including `F9210_DTAT` (data type), `F9210_DTAS` (size), `F9210_DTAD` / `F9210_CDEC` (decimals), `F9210_OWDI` (human name), `F9210_ERUL` / `F9210_ERO1` / `F9210_ERO2` (UDC `SY`/`RT` edit rules), and `F9210_SFMN` (Visual Assist form).
  - `/jderest/v2/dataservice` on `F9200` (Data Item Master) and `F9860` (Object Librarian) both return HTTP 200.
  - `/jderest/studio/datarequest/getTableOrView/F4108` returns full column titles and grid metadata via **POST** with `{ token, deviceName }` (GET returns HTTP 405).
- **UDO Discovery & View Security Pre-Check:** **Verified**:
  - `POST /jderest/discover` returns HTTP 200 with all visible orchestrations (175 on `JPS920`), including `omwObjectName`, `udoGroup` (`"Shared"` vs `"Personal"`), `version`, `exposeOrchInDiscovery`, and `inputs`.
  - `/jderest/studio/udo/getList/ORCH` and `/jderest/studio/udo/getActionSecurity/ORCH` return HTTP 200 via **POST** (`createAuthority`, `reserveAuthority`, `publishAuthority`, `udoGroup`/`group`).
  - Calling a missing **or** unshared orchestration via `/jderest/orchestrator/<NAME>` returns **HTTP 500** with `{"message":"Endpoint not defined: <NAME>. Add the orchestration, or make sure it is shared to this user.","status":"ERROR"}`, confirming that pre-flight checking `/jderest/discover` (or `/jderest/studio/udo/getList/ORCH`) is the right way to distinguish missing/unshared UDOs before runtime execution.
- **Live JAS Classic Page Frame & CaféOne Host APIs (`E1Menu.maf` Preview):** **Verified** with packaged Rondo Studio Classic Page zips (including `studio-classic-page-0_2_0.zip`, `<meta name="studio-version" content="0.2.0">`) uploaded via `E1PageManagerService.mafService` Preview (`pnpm run check:live-jde -- --jas-upload=release/studio-classic-page-0_2_0.zip`):
  - Upload succeeds (`"File Uploaded Successfully."`), module JS assets serve with `Content-Type: text/javascript; charset=UTF-8`, zero console errors, `hasAISProxy: true` / `hasCallService: true` / `hasGetUserId: true` / `hasOfflineMock: false`, live `F4108` and `F0005` (`41/L`) load directly through `top.AISProxy.callService(..., '/dataservice.ais', cb, 'v2')`.
  - Live `/jde/e1pages/e1pagehelper.js` exposes `formInterconnectAvailable()`, `getFormInterconnectById(id)`, and `getFormInterconnectByDesc(description)` backed by the JAS `FISTRUCT` array (`{ id, description, value }`), matching `@tamesystems/jde-jas`'s `readCafeOneInterconnect` contract.
- **Least-Privilege Non-SYSADMIN & Security-Denial Captures (`JPS920`, Tools 9.2.26.2):** **Verified** and committed under `fixtures/jde/` (`41` total sanitized captures verified by `pnpm run check:jde-drift`), including non-SYSADMIN allowed reads (`F0005`, `F9210`, `F9200`, `F9860`), `F00950W` table-level `F9860` HTTP 403 denial (`stacks--ais-databrowse-f9860-denied-live--ordinary--failure.json`), and ORCH UDO View Security denials (`orchestrator--studio-tree-list-orch-denied-live--ordinary--unknown.json`, `stacks--ais-discover-denied-live--ordinary--unknown.json`). *(Live captures on target **Tools 9.2.7.2** and live parent-row change events inside an active Composite Page / CaféOne layout with a parent E1 form remain to be validated on a customer `JDV920`/`PY920` environment.)*

## Sources

Oracle:

- [Classic EnterpriseOne Pages overview][overview]
- [Creating a Classic EnterpriseOne Page][creating]
- [Designing EnterpriseOne Pages, 9.1][design]
- [User-defined inclusion list][inclusion]
- [Additional rules for uploading files][restrictions]
- [Testing and uploading a JET page as an EnterpriseOne Page][jet-test]
- [Importing UX One content][ux-import]
- [Managing UDO View security from P98220U][udo-view]
- [AIS Call APIs][ais-apis]
- [AIS authentication][auth]
- [Keep JAS Session Open][keep-jas]
- [Execute an Orchestration][orch-post]
- [Orchestrator troubleshooting][orch-trouble]
- [Defining orchestration response messages][response-messages]
- [Framebusting][framebusting]
- [Content Security Policy overview][csp]
- [Creating a CSP allowed directive][csp-create]
- [Support note 2654495.1 on zip upload failures][mos-upload] (not readable without support access)

Community:

- [Moving an E1 Page from 9.1 to 9.2][shannon-move], Shannon's JD Edwards CNC Blog, 2017
- [How to compose a JET dashboard page in E1][jdelist-jet], JDEList, 2023-2026
- [Helper scripts to run a standalone E1 Page][gist], GitHub gist, 2018

[overview]: https://docs.oracle.com/en/applications/jd-edwards/cross-product/9.2/eotpr/classic-enterpriseone-pages-overview.html
[creating]: https://docs.oracle.com/en/applications/jd-edwards/cross-product/9.2/eotpr/creating-a-classic-enterpriseone-page.html
[design]: https://docs.oracle.com/cd/E24705_01/doc.91/e24262/admin_design_eone_pages.htm
[inclusion]: https://docs.oracle.com/en/applications/jd-edwards/administration/9.2.x/eotsc/user-defined-inclusion-list.html
[restrictions]: https://docs.oracle.com/en/applications/jd-edwards/administration/9.2.x/eotsc/additional-rules-and-restrictions-for-uploading-files.html
[jet-test]: https://docs.oracle.com/en/applications/jd-edwards/tutorial-test-jet/
[ux-import]: https://docs.oracle.com/en/applications/jd-edwards/cross-product/9.2/eotjt/importing-ux-one-content.html
[udo-view]: https://docs.oracle.com/en/applications/jd-edwards/administration/9.2.x/eotsc/managing-udo-view-security-from-p98220u.html
[ais-apis]: https://docs.oracle.com/en/applications/jd-edwards/cross-product/9.2/eotjt/ais-call-apis.html
[auth]: https://docs.oracle.com/en/applications/jd-edwards/cross-product/9.2/rest-api/Authentication.html
[keep-jas]: https://docs.oracle.com/en/applications/jd-edwards/interoperability/9.2.x/eoiis/configuring-the-keep-jas-session-open-setting-for-the-ais-server.html
[orch-post]: https://docs.oracle.com/en/applications/jd-edwards/cross-product/9.2/rest-api/op-orchestrator-orchestration-post.html
[response-messages]: https://docs.oracle.com/en/applications/jd-edwards/cross-product/9.2/eotos/defining-orchestration-response-messages-tools-release-9-2-5-4.html
[orch-trouble]: https://docs.oracle.com/en/applications/jd-edwards/cross-product/9.2/eotpr/troubleshooting.html
[framebusting]: https://docs.oracle.com/en/applications/jd-edwards/administration/9.2.x/eotsc/framebusting.html
[csp]: https://docs.oracle.com/en/applications/jd-edwards/administration/9.2.x/eotsc/overviewcsp.html
[csp-create]: https://docs.oracle.com/en/applications/jd-edwards/administration/9.2.x/eotsc/creating-a-csp-allowed-directive-and-scheme.html
[mos-upload]: https://support.oracle.com/knowledge/JD%20Edwards%20EnterpriseOne/2654495_1.html
[shannon-move]: https://shannonscncjdeblog.blogspot.com/2017/01/move-e1page-from-jde91-to-jde92.html
[jdelist-jet]: https://www.jdelist.com/community/threads/how-to-compose-a-jet-dashboard-page-in-e1.58500/
[gist]: https://gist.github.com/Herdubreid/5daff3c5108a732b24ea1c735e1e721e
