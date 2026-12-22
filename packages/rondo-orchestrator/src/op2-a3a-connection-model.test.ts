import { describe, expect, it } from 'vite-plus/test'

import {
  applyConnectionSecretOverridesForSubmit,
  assertConnectionExportAllowed,
  CONNECTION_TAB_LABELS,
  connectionSecretKey,
  createConnectionSecretReplacement,
  evaluateConnectionWriteGuard,
  hasUnreplacedMaskedSecrets,
  isMaskedServerSecret,
  MASKED_SERVER_SECRET_LABEL,
  patchConnectionDeletePropertyRow,
  patchConnectionField,
  patchConnectionInsertPropertyRow,
  patchConnectionPropertyRow,
  propertySecretTarget,
  readConnectionEditorModel,
  retainValidConnectionSecrets,
} from './connection-editor-model.ts'
import { saveScopedDraft } from './draft-workspace.ts'
import { applyWirePatches, diffWireTrees, getFamilySchema, schemaFieldPath } from './graph-ir.ts'
import { buildWorkbenchGitBundle, openWorkbenchDoc, pushWorkbenchPatches } from './workbench-doc.ts'

function endpointConnectionFixture(): Record<string, unknown> {
  return {
    name: 'CONN_CarrierRest',
    shortDesc: 'Carrier shipment webhook connection',
    connectionType: 'REST',
    endpoint: 'https://carrier.example.com/api',
    environment: 'JDV920',
    role: '*ALL',
    owner: 'JDE_ADMIN',
    user: 'CARRIER_SVC',
    softCodingKey: 'SC_CARRIER_API',
    policy: {
      timeoutMs: 15000,
      maxRetries: 3,
      useConnectionSecurity: true,
      securityPolicy: 'OAUTH2',
      customPolicyFlag: 'keep-me',
    },
    oauth: {
      enabled: true,
      grantType: 'client_credentials',
      tokenUrl: 'https://auth.carrier.example.com/token',
      clientId: 'jde-carrier-client',
      scope: 'shipments:write',
    },
    proxy: {
      enabled: true,
      host: 'proxy.corp.example.com',
      port: 8443,
      user: 'proxy_svc',
      nonProxyHosts: '*.corp.example.com',
    },
    provider: {
      providerType: 'REST_JSON',
      driverClass: 'com.example.CarrierProvider',
      properties: [
        { key: 'region', value: 'us-east-1', customMeta: 'v1' },
        { name: 'poolSize', value: '8' },
      ],
    },
    unknownVendorBlock: { preserved: true, nested: [1, 2, 3] },
  }
}

function uriAliasedConnectionFixture(): Record<string, unknown> {
  return {
    name: 'CONN_UriAlias',
    connectionType: 'FTP',
    uri: 'sftp://files.example.com:22/outbound',
    environment: 'JDV920',
    role: 'WAREHOUSE',
    owner: 'OPS_OWNER',
    user: 'SFTP_USER',
    softCodingKey: 'SC_SFTP_WH',
    extraWireFlag: 42,
  }
}

function maskedSecretsConnectionFixture(): Record<string, unknown> {
  return {
    name: 'CONN_MaskedSecrets',
    connectionType: 'REST',
    endpoint: 'https://vault.example.com/v2',
    environment: 'JDV920',
    role: '*ALL',
    owner: 'SEC_ADMIN',
    user: 'SVC_USER',
    softCodingKey: 'SC_VAULT',
    password: 'real-plaintext-password-never-expose',
    apiKey: '****',
    oauth: {
      enabled: true,
      grantType: 'client_credentials',
      tokenUrl: 'https://vault.example.com/oauth/token',
      clientId: 'vault-app',
      clientSecret: '••••',
      accessToken: '[masked]',
      issuerTag: 'corp-sso',
    },
    proxy: {
      enabled: true,
      host: 'proxy.corp.example.com',
      port: 3128,
      user: 'proxy-user',
      proxyPassword: { value: 'opaque-proxy-ref', isMasked: true, keyVersion: 4 },
    },
    provider: {
      providerType: 'CUSTOM',
      properties: [
        { key: 'region', value: 'eu-west-1' },
        { key: 'webhookSecret', value: '****', refId: 'srv-1' },
        { key: 'signingKey', value: '••••', refId: 'srv-2' },
        { key: 'vaultToken', value: '[masked]', refId: 'srv-3' },
        { key: 'maskedFlagSecret', value: 'opaque-ref-a', isMasked: true },
        { key: 'encryptedSecret', value: 'enc-blob-b', encrypted: true },
        { key: 'flaggedSecret', value: 'raw-secret-c', isSecret: true },
        { key: 'customApiKey', value: 'sk-live-do-not-leak' },
      ],
    },
    unknownRootKey: { keep: 'byte-for-byte' },
  }
}

describe('op2-a3a pure FamilySchema-resolved Connections Manager model', () => {
  it('AT1: resolves endpoint and aliased uri via FamilySchema with zero shadow writes, preserves unknown keys, and returns [] for no-op edits', () => {
    const schema = getFamilySchema('connection')
    const endpointSpec = schema.fields.find((f) => f.id === 'endpoint')!

    const canonicalRaw = endpointConnectionFixture()
    const canonicalView = readConnectionEditorModel(canonicalRaw)
    expect(schemaFieldPath(endpointSpec, canonicalRaw)).toEqual(['endpoint'])
    expect(canonicalView.connectionType).toBe('REST')
    expect(canonicalView.endpoint).toBe('https://carrier.example.com/api')
    expect(canonicalView.endpointPath).toEqual(['endpoint'])
    expect(canonicalView.usesUriAlias).toBe(false)
    expect(canonicalView.environment).toBe('JDV920')
    expect(canonicalView.role).toBe('*ALL')
    expect(canonicalView.ownership).toEqual({
      owner: 'JDE_ADMIN',
      user: 'CARRIER_SVC',
      softCodingKey: 'SC_CARRIER_API',
      softCodingKeyPath: ['softCodingKey'],
    })
    expect(canonicalView.policy).toEqual({
      timeoutMs: 15000,
      maxRetries: 3,
      useConnectionSecurity: true,
      securityPolicy: 'OAUTH2',
    })
    expect(canonicalView.oauth).toMatchObject({
      enabled: true,
      grantType: 'client_credentials',
      tokenUrl: 'https://auth.carrier.example.com/token',
      clientId: 'jde-carrier-client',
      scope: 'shipments:write',
    })
    expect(canonicalView.proxy).toMatchObject({
      enabled: true,
      host: 'proxy.corp.example.com',
      port: 8443,
      user: 'proxy_svc',
      nonProxyHosts: '*.corp.example.com',
    })
    expect(canonicalView.provider.providerType).toBe('REST_JSON')
    expect(canonicalView.provider.driverClass).toBe('com.example.CarrierProvider')
    expect(canonicalView.provider.properties).toHaveLength(2)
    expect(canonicalView.provider.properties[0]).toMatchObject({
      key: 'region',
      value: 'us-east-1',
      isMasked: false,
      maskedLabel: '',
    })
    expect(canonicalView.provider.properties[1]).toMatchObject({
      key: 'poolSize',
      value: '8',
      isMasked: false,
    })
    expect(canonicalView.editableFlags).toEqual({
      connectionType: true,
      endpoint: true,
      environment: true,
      softCodingKey: true,
    })
    expect(CONNECTION_TAB_LABELS).toEqual({
      policy: 'Policy',
      oauth: 'OAuth',
      proxy: 'Proxy',
      provider: 'Provider',
    })

    // No-op edits emit []
    expect(
      patchConnectionField(canonicalRaw, 'endpoint', 'https://carrier.example.com/api'),
    ).toEqual([])
    expect(patchConnectionField(canonicalRaw, 'environment', 'JDV920')).toEqual([])
    expect(patchConnectionField(canonicalRaw, 'role', '*ALL')).toEqual([])
    expect(patchConnectionField(canonicalRaw, 'owner', 'JDE_ADMIN')).toEqual([])
    expect(patchConnectionField(canonicalRaw, 'softCodingKey', 'SC_CARRIER_API')).toEqual([])
    expect(patchConnectionField(canonicalRaw, 'timeoutMs', 15000)).toEqual([])

    // Surgical edits on canonical fixture keep unknown keys untouched and emit zero shadow keys
    const canonicalPatches = [
      ...patchConnectionField(canonicalRaw, 'endpoint', 'https://carrier.example.com/v2'),
      ...patchConnectionField(canonicalRaw, 'role', 'LOGISTICS'),
      ...patchConnectionField(canonicalRaw, 'owner', 'NEW_OWNER'),
      ...patchConnectionField(canonicalRaw, 'user', 'NEW_USER'),
      ...patchConnectionField(canonicalRaw, 'softCodingKey', 'SC_CARRIER_V2'),
      ...patchConnectionField(canonicalRaw, 'timeoutMs', 30000),
      ...patchConnectionField(canonicalRaw, 'grantType', 'authorization_code'),
      ...patchConnectionField(canonicalRaw, 'proxyPort', 9443),
    ]
    const canonicalNext = applyWirePatches(canonicalRaw, canonicalPatches) as Record<
      string,
      unknown
    >
    expect(canonicalNext['endpoint']).toBe('https://carrier.example.com/v2')
    expect(Object.hasOwn(canonicalNext, 'uri')).toBe(false)
    expect(canonicalNext['role']).toBe('LOGISTICS')
    expect(canonicalNext['owner']).toBe('NEW_OWNER')
    expect(canonicalNext['user']).toBe('NEW_USER')
    expect(canonicalNext['softCodingKey']).toBe('SC_CARRIER_V2')
    expect(canonicalNext['unknownVendorBlock']).toEqual(canonicalRaw['unknownVendorBlock'])
    expect((canonicalNext['policy'] as Record<string, unknown>)['customPolicyFlag']).toBe('keep-me')
    expect(
      diffWireTrees(canonicalRaw, canonicalNext)
        .map((d) => d.path)
        .sort(),
    ).toEqual([
      'endpoint',
      'oauth.grantType',
      'owner',
      'policy.timeoutMs',
      'proxy.port',
      'role',
      'softCodingKey',
      'user',
    ])

    // Aliased `uri` snapshot preserves `uri` with zero shadow `endpoint` key
    const uriRaw = uriAliasedConnectionFixture()
    const uriView = readConnectionEditorModel(uriRaw)
    expect(schemaFieldPath(endpointSpec, uriRaw)).toEqual(['uri'])
    expect(uriView.endpoint).toBe('sftp://files.example.com:22/outbound')
    expect(uriView.endpointPath).toEqual(['uri'])
    expect(uriView.usesUriAlias).toBe(true)

    expect(
      patchConnectionField(uriRaw, 'endpoint', 'sftp://files.example.com:22/outbound'),
    ).toEqual([])
    expect(patchConnectionField(uriRaw, 'uri', 'sftp://files.example.com:22/outbound')).toEqual([])

    const uriPatches = patchConnectionField(uriRaw, 'endpoint', 'sftp://files.example.com:22/inbox')
    expect(uriPatches).toEqual([
      { op: 'set', path: ['uri'], value: 'sftp://files.example.com:22/inbox' },
    ])
    const uriNext = applyWirePatches(uriRaw, uriPatches) as Record<string, unknown>
    expect(uriNext['uri']).toBe('sftp://files.example.com:22/inbox')
    expect(Object.hasOwn(uriNext, 'endpoint')).toBe(false)
    expect(uriNext['extraWireFlag']).toBe(42)
    expect(diffWireTrees(uriRaw, uriNext).map((d) => d.path)).toEqual(['uri'])

    // Plain provider property row update preserves sibling fields and key spelling (`name` vs `key`)
    const propPatches = [
      ...patchConnectionPropertyRow(canonicalRaw, 0, { value: 'us-west-2' }),
      ...patchConnectionPropertyRow(canonicalRaw, 1, { key: 'maxPoolSize', value: '16' }),
    ]
    const propNext = applyWirePatches(canonicalRaw, propPatches) as Record<string, unknown>
    const props = (propNext['provider'] as Record<string, unknown>)['properties'] as Record<
      string,
      unknown
    >[]
    expect(props[0]).toEqual({ key: 'region', value: 'us-west-2', customMeta: 'v1' })
    expect(props[1]).toEqual({ name: 'maxPoolSize', value: '16' })
    expect(Object.hasOwn(props[1]!, 'key')).toBe(false)

    // Insert and delete non-masked property rows round-trip cleanly
    const inserted = applyWirePatches(
      canonicalRaw,
      patchConnectionInsertPropertyRow(canonicalRaw, { key: 'retryBackoff', value: '250' }),
    ) as Record<string, unknown>
    expect(readConnectionEditorModel(inserted).provider.properties).toHaveLength(3)
    const deleted = applyWirePatches(
      inserted,
      patchConnectionDeletePropertyRow(inserted, 2),
    ) as Record<string, unknown>
    expect(diffWireTrees(canonicalRaw, deleted)).toEqual([])
  })

  it('AT2: marks masked and non-empty secrets across OAuth, Proxy, root/auth, and Provider properties as Hidden by the server without leaking values', () => {
    const raw = maskedSecretsConnectionFixture()
    const view = readConnectionEditorModel(raw)

    expect(MASKED_SERVER_SECRET_LABEL).toBe('Hidden by the server')
    expect(isMaskedServerSecret('****')).toBe(true)
    expect(isMaskedServerSecret('••••')).toBe(true)
    expect(isMaskedServerSecret('[masked]')).toBe(true)

    // Root/auth secrets
    expect(view.auth.password).toMatchObject({
      id: 'password',
      wirePath: ['password'],
      present: true,
      isMasked: true,
      maskedLabel: 'Hidden by the server',
      displayValue: '',
    })
    expect(view.auth.apiKey).toMatchObject({
      id: 'apiKey',
      wirePath: ['apiKey'],
      present: true,
      isMasked: true,
      maskedLabel: 'Hidden by the server',
      displayValue: '',
    })

    // OAuth secrets
    expect(view.oauth.clientSecret).toMatchObject({
      id: 'clientSecret',
      wirePath: ['oauth', 'clientSecret'],
      present: true,
      isMasked: true,
      maskedLabel: 'Hidden by the server',
      displayValue: '',
    })
    expect(view.oauth.accessToken).toMatchObject({
      id: 'accessToken',
      wirePath: ['oauth', 'accessToken'],
      present: true,
      isMasked: true,
      maskedLabel: 'Hidden by the server',
      displayValue: '',
    })

    // Proxy secret
    expect(view.proxy.proxyPassword).toMatchObject({
      id: 'proxyPassword',
      wirePath: ['proxy', 'proxyPassword'],
      present: true,
      isMasked: true,
      maskedLabel: 'Hidden by the server',
      displayValue: '',
    })

    // Provider properties: row 0 is plain, rows 1..7 are all masked secrets
    expect(view.provider.properties[0]).toMatchObject({
      key: 'region',
      value: 'eu-west-1',
      isMasked: false,
      maskedLabel: '',
    })
    for (let i = 1; i < view.provider.properties.length; i += 1) {
      const row = view.provider.properties[i]!
      expect(row.isMasked, `property row ${row.key} should be masked`).toBe(true)
      expect(row.maskedLabel).toBe('Hidden by the server')
      expect(row.value).toBe('')
    }

    expect(view.hasMaskedSecrets).toBe(true)
    expect(view.maskedSecretCount).toBe(12)

    // Ensure no raw secret string leaks anywhere in the serialized read model
    const serialized = JSON.stringify(view)
    for (const secret of [
      'real-plaintext-password-never-expose',
      'opaque-proxy-ref',
      'opaque-ref-a',
      'enc-blob-b',
      'raw-secret-c',
      'sk-live-do-not-leak',
      '****',
      '••••',
      '[masked]',
    ]) {
      expect(serialized).not.toContain(secret)
    }
  })

  it('AT3: emits zero patches and keeps opaque server references byte-for-byte intact on accidental secret writes, masked property edits, or unconfirmed replacements', () => {
    const raw = maskedSecretsConnectionFixture()
    const beforeJson = JSON.stringify(raw)

    // Calling patchConnectionField on any secret field emits []
    const fieldPatches = [
      ...patchConnectionField(raw, 'password', 'overwritten'),
      ...patchConnectionField(raw, 'apiKey', 'overwritten'),
      ...patchConnectionField(raw, 'clientSecret', 'overwritten'),
      ...patchConnectionField(raw, 'accessToken', 'overwritten'),
      ...patchConnectionField(raw, 'proxyPassword', 'overwritten'),
    ]
    expect(fieldPatches).toEqual([])

    // Calling patchConnectionPropertyRow on masked rows (key change, sentinel value, or arbitrary value) emits []
    const maskedRowPatches = [
      ...patchConnectionPropertyRow(raw, 1, { key: 'renamedWebhookSecret' }),
      ...patchConnectionPropertyRow(raw, 1, { value: MASKED_SERVER_SECRET_LABEL }),
      ...patchConnectionPropertyRow(raw, 2, {
        key: 'renamedSigningKey',
        value: 'Hidden by the server',
      }),
      ...patchConnectionPropertyRow(raw, 4, { value: 'accidental-overwrite' }),
      ...patchConnectionPropertyRow(raw, 5, { key: 'renamedEncrypted' }),
      ...patchConnectionPropertyRow(raw, 6, { value: 'new-unconfirmed-secret' }),
      ...patchConnectionPropertyRow(raw, 7, { key: 'customApiKey', value: 'Hidden by the server' }),
      ...patchConnectionDeletePropertyRow(raw, 1),
      ...patchConnectionInsertPropertyRow(raw, { key: 'forgedSecret', value: '****' }),
      ...patchConnectionInsertPropertyRow(raw, {
        key: 'forgedLabel',
        value: MASKED_SERVER_SECRET_LABEL,
      }),
    ]
    expect(maskedRowPatches).toEqual([])

    // Calling createConnectionSecretReplacement with explicitReplace: false, blank, or masked sentinel returns undefined
    const maskedProps = readConnectionEditorModel(raw).provider.properties
    const propTarget1 = propertySecretTarget(maskedProps[1]!)!
    const propTarget4 = propertySecretTarget(maskedProps[4]!)!
    const rejectedReplacements = [
      createConnectionSecretReplacement(raw, {
        target: { kind: 'field', field: 'clientSecret' },
        nextValue: 'brand-new-secret',
        explicitReplace: false,
      }),
      createConnectionSecretReplacement(raw, {
        target: propTarget1,
        nextValue: 'brand-new-prop-secret',
        explicitReplace: false,
      }),
      createConnectionSecretReplacement(raw, {
        target: { kind: 'field', field: 'clientSecret' },
        nextValue: '',
        explicitReplace: true,
      }),
      createConnectionSecretReplacement(raw, {
        target: { kind: 'field', field: 'password' },
        nextValue: '   ',
        explicitReplace: true,
      }),
      createConnectionSecretReplacement(raw, {
        target: { kind: 'field', field: 'apiKey' },
        nextValue: '****',
        explicitReplace: true,
      }),
      createConnectionSecretReplacement(raw, {
        target: { kind: 'field', field: 'accessToken' },
        nextValue: '••••',
        explicitReplace: true,
      }),
      createConnectionSecretReplacement(raw, {
        target: { kind: 'field', field: 'proxyPassword' },
        nextValue: '[masked]',
        explicitReplace: true,
      }),
      createConnectionSecretReplacement(raw, {
        target: propTarget4,
        nextValue: MASKED_SERVER_SECRET_LABEL,
        explicitReplace: true,
      }),
    ].filter(Boolean)
    expect(rejectedReplacements).toEqual([])

    const after = applyWirePatches(raw, [...fieldPatches, ...maskedRowPatches])
    expect(diffWireTrees(raw, after)).toEqual([])
    expect(JSON.stringify(after)).toBe(beforeJson)
  })

  it('AT4: emits surgical set patch at exact existing wire path when patchConnectionSecretReplacement runs with explicitReplace: true and a non-masked secret', () => {
    const raw = maskedSecretsConnectionFixture()

    // Replace nested OAuth clientSecret via ephemeral in-memory submission channel (zero WirePatches)
    const oauthRep = createConnectionSecretReplacement(raw, {
      target: { kind: 'field', field: 'clientSecret' },
      nextValue: 'rotated-oauth-secret-2026',
      explicitReplace: true,
    })
    expect(oauthRep).toEqual({
      target: { kind: 'field', field: 'clientSecret' },
      nextValue: 'rotated-oauth-secret-2026',
    })
    const afterOauth = applyConnectionSecretOverridesForSubmit({
      serverSnapshot: raw,
      draftSnapshot: raw,
      pendingSecrets: [oauthRep!],
    })
    expect(diffWireTrees(raw, afterOauth).map((d) => d.path)).toEqual(['oauth.clientSecret'])
    expect((afterOauth['oauth'] as Record<string, unknown>)['accessToken']).toBe('[masked]')
    expect((afterOauth['oauth'] as Record<string, unknown>)['issuerTag']).toBe('corp-sso')
    expect(afterOauth['password']).toBe('real-plaintext-password-never-expose')
    expect(afterOauth['apiKey']).toBe('****')

    // Replace object-wrapped Proxy proxyPassword preserving sibling metadata
    const proxyRep = createConnectionSecretReplacement(raw, {
      target: { kind: 'field', field: 'proxyPassword' },
      nextValue: 'rotated-proxy-pass-99',
      explicitReplace: true,
    })
    expect(proxyRep).toEqual({
      target: { kind: 'field', field: 'proxyPassword' },
      nextValue: 'rotated-proxy-pass-99',
    })
    const afterProxy = applyConnectionSecretOverridesForSubmit({
      serverSnapshot: raw,
      draftSnapshot: raw,
      pendingSecrets: [proxyRep!],
    })
    expect(diffWireTrees(raw, afterProxy).map((d) => d.path)).toEqual(['proxy.proxyPassword.value'])
    expect((afterProxy['proxy'] as Record<string, unknown>)['proxyPassword']).toEqual({
      value: 'rotated-proxy-pass-99',
      isMasked: true,
      keyVersion: 4,
    })

    // Replace a masked Provider property row preserving sibling metadata and other rows
    const webhookTarget = propertySecretTarget(
      readConnectionEditorModel(raw).provider.properties[1]!,
    )!
    const propRep = createConnectionSecretReplacement(raw, {
      target: webhookTarget,
      nextValue: 'rotated-webhook-secret',
      explicitReplace: true,
    })
    expect(propRep).toEqual({
      target: webhookTarget,
      nextValue: 'rotated-webhook-secret',
    })
    expect(connectionSecretKey(webhookTarget)).not.toBe('property:1')
    const afterProp = applyConnectionSecretOverridesForSubmit({
      serverSnapshot: raw,
      draftSnapshot: raw,
      pendingSecrets: [propRep!],
    })
    expect(diffWireTrees(raw, afterProp).map((d) => d.path)).toEqual([
      'provider.properties[1].value',
    ])
    const propsAfter = (afterProp['provider'] as Record<string, unknown>)['properties'] as Record<
      string,
      unknown
    >[]
    expect(propsAfter[1]).toEqual({
      key: 'webhookSecret',
      value: 'rotated-webhook-secret',
      refId: 'srv-1',
    })
    expect(propsAfter[2]).toEqual({ key: 'signingKey', value: '••••', refId: 'srv-2' })

    // Tampering with an untouched masked secret path fails closed at Save submit
    expect(() =>
      applyConnectionSecretOverridesForSubmit({
        serverSnapshot: raw,
        draftSnapshot: { ...raw, apiKey: 'tampered' },
        pendingSecrets: [oauthRep!],
      }),
    ).toThrow(/changed unexpectedly/)

    // Unreplaced masked secrets and pending replacements block Git export / Save As
    expect(hasUnreplacedMaskedSecrets(raw, [oauthRep!])).toBe(true)
    expect(() => assertConnectionExportAllowed(raw, [])).toThrow(/server-masked secrets/)
    expect(() => assertConnectionExportAllowed(endpointConnectionFixture(), [oauthRep!])).toThrow(
      /pending connection secret/,
    )
    const connDoc = openWorkbenchDoc({
      family: 'connection',
      single: {
        udoType: 'CONNECTIONS',
        omwObjectName: 'CONN_1',
        name: 'CONN_MaskedSecrets',
        description: '',
        productCode: '55',
        lifecycle: 'reserved',
        metaData: raw,
        rawEnvelope: {},
      },
    })
    expect(() => buildWorkbenchGitBundle(connDoc)).toThrow(/server-masked secrets/)
    expect(() =>
      pushWorkbenchPatches(connDoc, [
        { op: 'set', path: ['oauth', 'clientSecret'], value: 'leak' },
      ]),
    ).toThrow(/Refused non-editable connection/)
    expect(() =>
      saveScopedDraft({
        scope: {
          serverOrigin: 'https://dv.example',
          environment: 'JDV920',
          user: 'JDE',
          componentId: 'connection',
          omwObjectName: 'CONN_1',
        },
        baseFingerprint: 'fp',
        baselineSnapshot: raw,
        patches: [{ op: 'set', path: ['password'], value: 'leak' }],
      }),
    ).toThrow(/Refused to persist connection secret/)

    // Flat top-level secret path is preserved without creating nested containers
    const flatRaw: Record<string, unknown> = {
      connectionType: 'REST',
      endpoint: 'https://flat.example.com',
      username: 'FLAT_USER',
      timeout: '5000',
      proxyHost: 'flat-proxy.corp',
      proxyPort: '8080',
      clientSecret: '****',
      proxyPassword: '••••',
      properties: [{ key: 'flatSecret', value: '[masked]', keepTag: 'flat' }],
    }
    const flatView = readConnectionEditorModel(flatRaw)
    expect(flatView.ownership.user).toBe('FLAT_USER')
    expect(flatView.policy.timeoutMs).toBe(5000)
    expect(flatView.proxy.host).toBe('flat-proxy.corp')
    expect(flatView.proxy.port).toBe(8080)
    expect(flatView.provider.propertiesPath).toEqual(['properties'])
    expect(flatView.provider.properties[0]).toMatchObject({
      key: 'flatSecret',
      value: '',
      isMasked: true,
      maskedLabel: 'Hidden by the server',
    })
    const flatPatches = [
      ...patchConnectionField(flatRaw, 'user', 'FLAT_USER_2'),
      ...patchConnectionField(flatRaw, 'timeoutMs', 7000),
      ...patchConnectionField(flatRaw, 'proxyHost', 'flat-proxy-2.corp'),
    ]
    expect(flatPatches).toEqual([
      { op: 'set', path: ['username'], value: 'FLAT_USER_2' },
      { op: 'set', path: ['timeout'], value: 7000 },
      { op: 'set', path: ['proxyHost'], value: 'flat-proxy-2.corp' },
    ])
    const flatDraft = applyWirePatches(flatRaw, flatPatches)
    const flatPropTarget = propertySecretTarget(flatView.provider.properties[0]!)!
    const flatSecrets = [
      createConnectionSecretReplacement(flatRaw, {
        target: { kind: 'field', field: 'clientSecret' },
        nextValue: 'flat-oauth-secret',
        explicitReplace: true,
      })!,
      createConnectionSecretReplacement(flatRaw, {
        target: { kind: 'field', field: 'proxyPassword' },
        nextValue: 'flat-proxy-pass',
        explicitReplace: true,
      })!,
      createConnectionSecretReplacement(flatRaw, {
        target: flatPropTarget,
        nextValue: 'flat-prop-secret',
        explicitReplace: true,
      })!,
    ]
    expect(flatSecrets.map((s) => s.target)).toEqual([
      { kind: 'field', field: 'clientSecret' },
      { kind: 'field', field: 'proxyPassword' },
      flatPropTarget,
    ])
    const flatNext = applyConnectionSecretOverridesForSubmit({
      serverSnapshot: flatRaw,
      draftSnapshot: flatDraft,
      pendingSecrets: flatSecrets,
    })
    expect(
      diffWireTrees(flatDraft, flatNext)
        .map((d) => d.path)
        .sort(),
    ).toEqual(['clientSecret', 'properties[0].value', 'proxyPassword'])
    expect(Object.hasOwn(flatNext, 'oauth')).toBe(false)
    expect(Object.hasOwn(flatNext, 'proxy')).toBe(false)
    expect(Object.hasOwn(flatNext, 'provider')).toBe(false)
    expect(Object.hasOwn(flatNext, 'user')).toBe(false)
  })

  it('AT5: fails closed in evaluateConnectionWriteGuard for PY/PD, blank environment, canWriteInEnvironment: false, or readOnly: true with clear single-line copy', () => {
    const blockedCases = [
      {
        label: 'PY environment (JPY920)',
        input: { environment: 'JPY920', canWriteInEnvironment: true, readOnly: false },
        expectText: 'JPY920',
      },
      {
        label: 'PD environment (JPD920)',
        input: { environment: 'JPD920', canWriteInEnvironment: true, readOnly: false },
        expectText: 'JPD920',
      },
      {
        label: 'blank environment',
        input: { environment: '', canWriteInEnvironment: true, readOnly: false },
        expectText: 'environment',
      },
      {
        label: 'whitespace-only unconfirmed environment',
        input: { environment: '   ', canWriteInEnvironment: true, readOnly: false },
        expectText: 'environment',
      },
      {
        label: 'canWriteInEnvironment is false in DV',
        input: { environment: 'JDV920', canWriteInEnvironment: false, readOnly: false },
        expectText: 'JDV920',
      },
      {
        label: 'readOnly is true in DV',
        input: { environment: 'JDV920', canWriteInEnvironment: true, readOnly: true },
        expectText: 'read-only',
      },
      {
        label: 'connection targeting PD from DV session',
        input: {
          environment: 'JDV920',
          canWriteInEnvironment: true,
          readOnly: false,
          connectionEnvironment: 'JPD920',
        },
        expectText: 'JPD920',
      },
    ] as const

    for (const tc of blockedCases) {
      const result = evaluateConnectionWriteGuard(tc.input)
      expect(result.allowed, tc.label).toBe(false)
      if (!result.allowed) {
        expect(result.reason.length, tc.label).toBeGreaterThan(10)
        expect(result.reason, tc.label).not.toContain('\n')
        expect(result.reason.toLowerCase(), tc.label).toContain(tc.expectText.toLowerCase())
      }
    }

    // Allowed in confirmed DV / SANDBOX writable non-read-only sessions
    expect(
      evaluateConnectionWriteGuard({
        environment: 'JDV920',
        canWriteInEnvironment: true,
        readOnly: false,
      }),
    ).toEqual({ allowed: true })
    expect(
      evaluateConnectionWriteGuard({
        environment: 'SANDBOX',
        canWriteInEnvironment: true,
        readOnly: false,
        connectionEnvironment: 'DV920',
      }),
    ).toEqual({ allowed: true })

    // Even with allowNonDevEnvironments override, blank environment, readOnly, and canWriteInEnvironment: false still fail closed
    expect(
      evaluateConnectionWriteGuard({
        environment: '',
        canWriteInEnvironment: true,
        readOnly: false,
        policy: { allowNonDevEnvironments: true },
      }).allowed,
    ).toBe(false)
    expect(
      evaluateConnectionWriteGuard({
        environment: 'JPD920',
        canWriteInEnvironment: false,
        readOnly: false,
        policy: { allowNonDevEnvironments: true },
      }).allowed,
    ).toBe(false)
    expect(
      evaluateConnectionWriteGuard({
        environment: 'JPD920',
        canWriteInEnvironment: true,
        readOnly: true,
        policy: { allowNonDevEnvironments: true },
      }).allowed,
    ).toBe(false)
  })
})

function shiftedPropertiesConnectionFixture(includeApiToken = false): Record<string, unknown> {
  const properties: Record<string, unknown>[] = [
    { key: 'host', value: 'api.example.com' },
    { key: 'clientSecret', value: '****', refId: 'srv-client-secret' },
    { key: 'region', value: 'us-east-1' },
  ]
  if (includeApiToken) {
    properties.push({ key: 'apiToken', value: '[masked]', refId: 'srv-api-token' })
  }
  return {
    name: 'CONN_ShiftSecrets',
    connectionType: 'REST',
    endpoint: 'https://api.example.com/v1',
    environment: 'JDV920',
    role: '*ALL',
    owner: 'SEC_ADMIN',
    user: 'SVC_USER',
    softCodingKey: 'SC_SHIFT',
    provider: {
      providerType: 'CUSTOM',
      properties,
    },
  }
}

describe('a10-3a stable connection property secret identity', () => {
  it('AT1: applies staged secret to moved masked property after deleting a non-masked row above without leaking plaintext into neighboring rows', () => {
    const serverSnapshot = shiftedPropertiesConnectionFixture()
    const secretTarget = propertySecretTarget(
      readConnectionEditorModel(serverSnapshot).provider.properties[1]!,
    )!
    expect(secretTarget.rowKey).toBe('clientSecret')
    expect(secretTarget.maskedDigest.length).toBeGreaterThan(0)
    const staged = createConnectionSecretReplacement(serverSnapshot, {
      target: secretTarget,
      nextValue: 'rotated-client-secret-plain',
      explicitReplace: true,
    })
    expect(staged).toBeDefined()

    const draftSnapshot = applyWirePatches(
      serverSnapshot,
      patchConnectionDeletePropertyRow(serverSnapshot, 0),
    )
    expect(retainValidConnectionSecrets(draftSnapshot, [staged!])).toEqual([staged!])
    const submitted = applyConnectionSecretOverridesForSubmit({
      serverSnapshot,
      draftSnapshot,
      pendingSecrets: [staged!],
    })
    const props = (submitted['provider'] as Record<string, unknown>)['properties'] as Record<
      string,
      unknown
    >[]
    expect(props).toHaveLength(2)
    expect(props[0]).toEqual({
      key: 'clientSecret',
      value: 'rotated-client-secret-plain',
      refId: 'srv-client-secret',
    })
    expect(props[1]).toEqual({ key: 'region', value: 'us-east-1' })
    expect(isMaskedServerSecret(props[0]!['value'])).toBe(false)
  })

  it('AT2: preserves untouched masked property across benign index shift while throwing on mutation or removal', () => {
    const serverSnapshot = shiftedPropertiesConnectionFixture(true)
    const secretTarget = propertySecretTarget(
      readConnectionEditorModel(serverSnapshot).provider.properties[1]!,
    )!
    const staged = createConnectionSecretReplacement(serverSnapshot, {
      target: secretTarget,
      nextValue: 'rotated-client-secret-plain',
      explicitReplace: true,
    })
    expect(staged).toBeDefined()

    const draftSnapshot = applyWirePatches(
      serverSnapshot,
      patchConnectionDeletePropertyRow(serverSnapshot, 0),
    )
    const submitted = applyConnectionSecretOverridesForSubmit({
      serverSnapshot,
      draftSnapshot,
      pendingSecrets: [staged!],
    })
    const props = (submitted['provider'] as Record<string, unknown>)['properties'] as Record<
      string,
      unknown
    >[]
    expect(props).toEqual([
      { key: 'clientSecret', value: 'rotated-client-secret-plain', refId: 'srv-client-secret' },
      { key: 'region', value: 'us-east-1' },
      { key: 'apiToken', value: '[masked]', refId: 'srv-api-token' },
    ])

    const mutatedApiTokenDraft = structuredClone(draftSnapshot)
    const mutatedProps = (mutatedApiTokenDraft['provider'] as Record<string, unknown>)[
      'properties'
    ] as Record<string, unknown>[]
    mutatedProps[2] = { key: 'apiToken', value: 'tampered-token', refId: 'srv-api-token' }
    expect(() =>
      applyConnectionSecretOverridesForSubmit({
        serverSnapshot,
        draftSnapshot: mutatedApiTokenDraft,
        pendingSecrets: [staged!],
      }),
    ).toThrow(/apiToken/)

    const removedApiTokenDraft = structuredClone(draftSnapshot)
    const removedProps = (removedApiTokenDraft['provider'] as Record<string, unknown>)[
      'properties'
    ] as Record<string, unknown>[]
    removedProps.splice(2, 1)
    expect(() =>
      applyConnectionSecretOverridesForSubmit({
        serverSnapshot,
        draftSnapshot: removedApiTokenDraft,
        pendingSecrets: [staged!],
      }),
    ).toThrow(/apiToken/)
  })

  it('AT3: throws an explicit error when a staged masked property row is removed, altered, or duplicated in draftSnapshot', () => {
    const serverSnapshot = shiftedPropertiesConnectionFixture()
    const secretTarget = propertySecretTarget(
      readConnectionEditorModel(serverSnapshot).provider.properties[1]!,
    )!
    const staged = createConnectionSecretReplacement(serverSnapshot, {
      target: secretTarget,
      nextValue: 'rotated-client-secret-plain',
      explicitReplace: true,
    })
    expect(staged).toBeDefined()

    // Case 1: staged row removed and replaced by a non-masked row at the same position
    const removedDraft = structuredClone(serverSnapshot)
    ;(removedDraft['provider'] as Record<string, unknown>)['properties'] = [
      { key: 'host', value: 'api.example.com' },
      { key: 'region', value: 'us-east-1' },
    ]
    expect(retainValidConnectionSecrets(removedDraft, [staged!])).toEqual([])
    expect(() =>
      applyConnectionSecretOverridesForSubmit({
        serverSnapshot,
        draftSnapshot: removedDraft,
        pendingSecrets: [staged!],
      }),
    ).toThrow(/clientSecret/)

    // Case 2: staged row altered (masked digest changed)
    const alteredDraft = structuredClone(serverSnapshot)
    ;(alteredDraft['provider'] as Record<string, unknown>)['properties'] = [
      { key: 'host', value: 'api.example.com' },
      { key: 'clientSecret', value: '****', refId: 'srv-different-ref' },
      { key: 'region', value: 'us-east-1' },
    ]
    expect(retainValidConnectionSecrets(alteredDraft, [staged!])).toEqual([])
    expect(() =>
      applyConnectionSecretOverridesForSubmit({
        serverSnapshot,
        draftSnapshot: alteredDraft,
        pendingSecrets: [staged!],
      }),
    ).toThrow(/clientSecret/)

    // Case 3: staged row duplicated (ambiguous rowKey + maskedDigest)
    const duplicateDraft = structuredClone(serverSnapshot)
    ;(duplicateDraft['provider'] as Record<string, unknown>)['properties'] = [
      { key: 'host', value: 'api.example.com' },
      { key: 'clientSecret', value: '****', refId: 'srv-client-secret' },
      { key: 'clientSecret', value: '****', refId: 'srv-client-secret' },
      { key: 'region', value: 'us-east-1' },
    ]
    expect(retainValidConnectionSecrets(duplicateDraft, [staged!])).toEqual([])
    expect(() =>
      applyConnectionSecretOverridesForSubmit({
        serverSnapshot,
        draftSnapshot: duplicateDraft,
        pendingSecrets: [staged!],
      }),
    ).toThrow(/ambiguous/i)
  })

  it('AT4: resolves hasUnreplacedMaskedSecrets by stable row identity after deleting a non-masked row above a staged secret', () => {
    const serverSnapshot = shiftedPropertiesConnectionFixture()
    const secretTarget = propertySecretTarget(
      readConnectionEditorModel(serverSnapshot).provider.properties[1]!,
    )!
    const staged = createConnectionSecretReplacement(serverSnapshot, {
      target: secretTarget,
      nextValue: 'rotated-client-secret-plain',
      explicitReplace: true,
    })
    expect(staged).toBeDefined()

    const draftSnapshot = applyWirePatches(
      serverSnapshot,
      patchConnectionDeletePropertyRow(serverSnapshot, 0),
    )
    expect(hasUnreplacedMaskedSecrets(draftSnapshot, [staged!])).toBe(false)
    expect(hasUnreplacedMaskedSecrets(draftSnapshot, [])).toBe(true)
  })
})
