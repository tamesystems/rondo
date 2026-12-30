import * as fc from 'fast-check'
import { describe, expect, it } from 'vite-plus/test'

import { createAisTokenAuthClient, parseAisTokenSession } from './ais-auth.ts'
import {
  parseCapabilitiesResponse,
  parseDiscoverResponse,
  resolveDiscoveredOrchestration,
} from './discover.ts'
import { AisAuthError, isAisAuthError } from './errors.ts'
import { parseResponse } from './orchestration.ts'
import {
  isValidHttpUrl,
  normalizeBinaryReply,
  parseContentDispositionFilename,
  parseQueryString,
  readDisplayString,
  readFiniteNumber,
  readTrimmedText,
  utf8Encode,
} from './runtime.ts'
import type { FetchResponseLike } from './transport-types.ts'

const safeText = fc
  .stringMatching(/^[A-Za-z0-9é水_][A-Za-z0-9é水_ .-]{0,15}$/)
  .filter((text) => text === text.trim())
const safeName = fc.stringMatching(/^[A-Za-z][A-Za-z0-9_-]{0,15}$/)

function replyWithText(text: string, status = 200): FetchResponseLike {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'Error',
    headers: { get: () => null },
    text: async () => text,
    arrayBuffer: async () => new TextEncoder().encode(text).buffer,
  }
}

function jsonReply(body: unknown, status = 200): FetchResponseLike {
  return replyWithText(JSON.stringify(body), status)
}

function headerText(payload: unknown): string {
  if (typeof payload === 'string') {
    return payload
  }
  if (typeof payload === 'bigint') {
    return ''
  }
  return JSON.stringify(payload) ?? ''
}

function assertDiscoveryResults(payload: unknown, queryName: string, queryOmw: string): void {
  const parsedOrchestrations = parseDiscoverResponse(payload)
  expect(Array.isArray(parsedOrchestrations)).toBe(true)
  for (const item of parsedOrchestrations) {
    expect(typeof item.name).toBe('string')
    expect(typeof item.description).toBe('string')
    expect(Array.isArray(item.inputs)).toBe(true)
    if (item.inputFormat !== undefined) {
      expect(typeof item.inputFormat).toBe('string')
    }
    if (item.outputs !== undefined) {
      expect(Array.isArray(item.outputs)).toBe(true)
    }
  }
  const lookup = resolveDiscoveredOrchestration(parsedOrchestrations, {
    name: queryName,
    omwObjectName: queryOmw,
  })
  expect(['found', 'not_found', 'ambiguous']).toContain(lookup.status)

  const capabilities = parseCapabilitiesResponse(payload)
  expect(Array.isArray(capabilities.capabilities)).toBe(true)
  for (const capability of capabilities.capabilities) {
    expect(typeof capability).toBe('string')
  }
  if (capabilities.aisVersion !== undefined) {
    expect(typeof capabilities.aisVersion).toBe('string')
  }
  if (capabilities.keepJasSessionOpen !== undefined) {
    expect(typeof capabilities.keepJasSessionOpen).toBe('boolean')
  }
}

function assertTokenSessionResult(payload: unknown): void {
  try {
    const session = parseAisTokenSession(payload)
    expect(session.version).toBe(1)
    expect(typeof session.endpoint).toBe('string')
    expect(typeof session.token).toBe('string')
    expect(typeof session.user.userId).toBe('string')
  } catch (error: unknown) {
    expect(isAisAuthError(error)).toBe(true)
    expect(error).toBeInstanceOf(AisAuthError)
  }
}

function assertRuntimeParserResults(payload: unknown, header: string): void {
  expect(typeof parseContentDispositionFilename(header)).toBe('string')
  expect(typeof parseQueryString(header)).toBe('object')

  expect(typeof readDisplayString(payload)).toBe('string')
  const trimmed = readTrimmedText(payload)
  expect(trimmed === undefined || typeof trimmed === 'string').toBe(true)
  const finite = readFiniteNumber(payload)
  expect(finite === undefined || Number.isFinite(finite)).toBe(true)

  try {
    const normalized = normalizeBinaryReply(payload, 'fallback.bin', 'application/octet-stream')
    expect(normalized.bytes).toBeInstanceOf(Uint8Array)
    expect(typeof normalized.mimeType).toBe('string')
    expect(typeof normalized.fileName).toBe('string')
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(Error)
  }
}

function wrapDiscoveryReply(
  wrapper: 'array' | 'orchestrations' | 'services',
  entry: Record<string, unknown>,
): unknown {
  if (wrapper === 'array') {
    return [entry]
  }
  if (wrapper === 'orchestrations') {
    return { orchestrations: [entry] }
  }
  return { services: [entry] }
}

function passwordExpiryFields(
  expiry: 'none' | 'message' | 'days',
  message: string,
  days: number,
): Record<string, unknown> {
  if (expiry === 'message') {
    return { passwordAboutToExpire: true, passwordExpirationMessage: message }
  }
  if (expiry === 'days') {
    return { passwordAboutToExpire: true, daysUntilPasswordExpiration: days }
  }
  return {}
}

const arbitraryPayload = fc.oneof(
  fc.jsonValue({ maxDepth: 4 }),
  fc.dictionary(fc.string({ maxLength: 15 }), fc.jsonValue({ maxDepth: 3 }), {
    maxKeys: 5,
  }),
  fc.constant(undefined),
  fc.bigInt(),
)

describe('R13 A6 jde-ais parser properties', () => {
  it('never throws on arbitrary discovery, token, and runtime reply payloads and returns typed results', async () => {
    await fc.assert(
      fc.property(arbitraryPayload, fc.string(), fc.string(), (payload, queryName, queryOmw) => {
        assertDiscoveryResults(payload, queryName, queryOmw)
        assertTokenSessionResult(payload)
        assertRuntimeParserResults(payload, headerText(payload))
      }),
      { numRuns: 150, seed: 20261229 },
    )
  })

  it('never throws unexpected errors when parsing token login responses and runtime HTTP replies', async () => {
    const responseText = fc.oneof(
      fc.jsonValue({ maxDepth: 3 }).map((value) => JSON.stringify(value)),
      fc.string({ maxLength: 40, unit: 'grapheme-ascii' }),
    )
    await fc.assert(
      fc.asyncProperty(
        responseText,
        fc.integer({ min: 100, max: 599 }),
        fc.string({ maxLength: 60, unit: 'grapheme-ascii' }),
        async (text, status, query) => {
          const client = createAisTokenAuthClient({
            baseUrl: 'https://ais.example.com',
            deviceName: 'scanner',
            environment: 'JDV920',
            fetch: async () => replyWithText(text, status),
          })
          try {
            const session = await client.login({ username: 'JDE', password: 'secret' })
            expect(session.version).toBe(1)
            expect(typeof session.token).toBe('string')
            expect(typeof session.user.userId).toBe('string')
            expect(Object.isFrozen(session)).toBe(true)
          } catch (error: unknown) {
            expect(isAisAuthError(error)).toBe(true)
          }

          try {
            const parsed = parseResponse(text)
            expect(parsed).toEqual(JSON.parse(text) as unknown)
          } catch (error: unknown) {
            expect(error).toBeInstanceOf(Error)
          }
          expect(typeof isValidHttpUrl(query)).toBe('boolean')
          expect(() => parseQueryString(query)).not.toThrow()
          expect(() => parseContentDispositionFilename(query)).not.toThrow()
        },
      ),
      { numRuns: 150, seed: 20261229 },
    )
  })

  it('preserves discovery, token, and runtime reply fields faithfully for valid replies', async () => {
    const inputArb = fc.record({
      name: safeName,
      type: safeName,
      required: fc.boolean(),
      nestedName: safeName,
      nestedType: safeName,
      nestedRequired: fc.boolean(),
    })
    const outputArb = fc.record({
      name: safeName,
      type: safeName,
      title: safeText,
      iterateOver: safeName,
      stepName: safeName,
      required: fc.boolean(),
    })
    const orchestrationArb = fc.record({
      wrapper: fc.constantFrom<'array' | 'orchestrations' | 'services'>(
        'array',
        'orchestrations',
        'services',
      ),
      name: safeName,
      omwObjectName: safeName,
      udoGroup: safeText,
      description: safeText,
      inputFormat: safeText,
      version: safeName,
      scheduleUDOName: safeName,
      containsContinueOnError: fc.boolean(),
      exposeOrchInDiscovery: fc.boolean(),
      exposeInputsInDiscovery: fc.boolean(),
      fileInputs: fc.boolean(),
      fileInputsRequired: fc.boolean(),
      fileOutputs: fc.boolean(),
      input: inputArb,
      output: outputArb,
    })

    await fc.assert(
      fc.asyncProperty(
        orchestrationArb,
        fc.record({
          aisVersion: safeText,
          keepJasSessionOpen: fc.boolean(),
          capabilityList: fc.constantFrom(true, false),
          first: safeName,
          second: safeName,
        }),
        fc.record({
          token: safeName,
          deviceName: safeName,
          userId: safeName,
          userName: safeText,
          environment: safeName,
          role: safeName,
          locale: safeName,
          servicePack: safeName,
          notice: safeText,
          isRtl: fc.boolean(),
          accessibilityMode: fc.boolean(),
          canCreate: fc.boolean(),
          canPublish: fc.boolean(),
          canReserve: fc.boolean(),
          roleOne: safeName,
          roleTwo: safeName,
          activeOmwObjectName: safeName,
          activeProdCode: safeName,
          activeName: safeName,
        }),
        fc.record({
          username: safeName,
          token: safeName,
          alphaName: safeText,
          environment: safeName,
          role: safeName,
          locale: safeName,
          addressNumber: fc.integer({ min: 1, max: 999999 }),
          expiry: fc.constantFrom<'none' | 'message' | 'days'>('none', 'message', 'days'),
          expiryMessage: safeText,
          expiryDays: fc.integer({ min: 1, max: 900 }),
        }),
        fc.record({
          key: safeName,
          value: fc.string({ maxLength: 20, unit: 'grapheme-ascii' }),
          filename: safeName,
          headerMode: fc.constantFrom<'plain' | 'utf8'>('plain', 'utf8'),
          mimeType: safeName,
          fileName: safeName,
          binaryText: safeText,
        }),
        async (rawOrchestration, rawCaps, rawSession, rawLogin, rawRuntime) => {
          const rawEntry = {
            name: rawOrchestration.name,
            omwObjectName: rawOrchestration.omwObjectName,
            udoGroup: rawOrchestration.udoGroup,
            description: rawOrchestration.description,
            inputFormat: rawOrchestration.inputFormat,
            version: rawOrchestration.version,
            scheduleUDOName: rawOrchestration.scheduleUDOName,
            containsContinueOnError: rawOrchestration.containsContinueOnError,
            exposeOrchInDiscovery: rawOrchestration.exposeOrchInDiscovery,
            exposeInputsInDiscovery: rawOrchestration.exposeInputsInDiscovery,
            fileInputs: rawOrchestration.fileInputs,
            fileInputsRequired: rawOrchestration.fileInputsRequired,
            fileOutputs: rawOrchestration.fileOutputs,
            inputs: [
              {
                name: rawOrchestration.input.name,
                type: rawOrchestration.input.type,
                required: rawOrchestration.input.required,
                array: [
                  {
                    name: rawOrchestration.input.nestedName,
                    type: rawOrchestration.input.nestedType,
                    required: rawOrchestration.input.nestedRequired,
                  },
                ],
              },
            ],
            outputs: [
              {
                name: rawOrchestration.output.name,
                type: rawOrchestration.output.type,
                title: rawOrchestration.output.title,
                iterateOver: rawOrchestration.output.iterateOver,
                stepName: rawOrchestration.output.stepName,
                required: rawOrchestration.output.required,
              },
            ],
          }
          const parsed = parseDiscoverResponse(
            wrapDiscoveryReply(rawOrchestration.wrapper, rawEntry),
          )
          expect(parsed).toEqual([
            {
              name: rawOrchestration.name,
              description: rawOrchestration.description,
              inputFormat: rawOrchestration.inputFormat,
              inputs: [
                {
                  name: rawOrchestration.input.name,
                  type: rawOrchestration.input.type,
                  required: rawOrchestration.input.required,
                  array: [
                    {
                      name: rawOrchestration.input.nestedName,
                      type: rawOrchestration.input.nestedType,
                      required: rawOrchestration.input.nestedRequired,
                    },
                  ],
                },
              ],
              omwObjectName: rawOrchestration.omwObjectName,
              udoGroup: rawOrchestration.udoGroup,
              version: rawOrchestration.version,
              scheduleUDOName: rawOrchestration.scheduleUDOName,
              containsContinueOnError: rawOrchestration.containsContinueOnError,
              exposeOrchInDiscovery: rawOrchestration.exposeOrchInDiscovery,
              exposeInputsInDiscovery: rawOrchestration.exposeInputsInDiscovery,
              outputs: [
                {
                  name: rawOrchestration.output.name,
                  type: rawOrchestration.output.type,
                  title: rawOrchestration.output.title,
                  iterateOver: rawOrchestration.output.iterateOver,
                  stepName: rawOrchestration.output.stepName,
                  required: rawOrchestration.output.required,
                },
              ],
              fileInputs: rawOrchestration.fileInputs,
              fileInputsRequired: rawOrchestration.fileInputsRequired,
              fileOutputs: rawOrchestration.fileOutputs,
            },
          ])
          const foundByOmw = resolveDiscoveredOrchestration(parsed, {
            omwObjectName: rawOrchestration.omwObjectName,
          })
          expect(foundByOmw.status).toBe('found')
          const foundByName = resolveDiscoveredOrchestration(parsed, {
            name: rawOrchestration.name,
          })
          expect(foundByName.status).toBe('found')

          const capabilitiesReply = rawCaps.capabilityList
            ? {
                aisVersion: rawCaps.aisVersion,
                keepJasSessionOpen: rawCaps.keepJasSessionOpen,
                capabilityList: [rawCaps.first, { name: rawCaps.second }],
              }
            : {
                aisVersion: rawCaps.aisVersion,
                keepJasSessionOpen: rawCaps.keepJasSessionOpen,
                capabilities: [rawCaps.first, rawCaps.second],
              }
          expect(parseCapabilitiesResponse(capabilitiesReply)).toEqual({
            aisVersion: rawCaps.aisVersion,
            keepJasSessionOpen: rawCaps.keepJasSessionOpen,
            capabilities: [rawCaps.first, rawCaps.second],
          })

          const rawSessionObject = {
            version: 1,
            endpoint: 'https://ais.example.com/jderest',
            deviceName: rawSession.deviceName,
            token: rawSession.token,
            passwordExpiryNotice: rawSession.notice,
            user: {
              userId: rawSession.userId,
              userName: rawSession.userName,
              environment: rawSession.environment,
              role: rawSession.role,
              locale: rawSession.locale,
              servicePack: rawSession.servicePack,
              isRtl: rawSession.isRtl,
              accessibilityMode: rawSession.accessibilityMode,
              roles: [rawSession.roleOne, rawSession.roleTwo],
              udoAuthority: {
                canCreate: rawSession.canCreate,
                canPublish: rawSession.canPublish,
                canReserve: rawSession.canReserve,
              },
              activePage: {
                omwObjectName: rawSession.activeOmwObjectName,
                prodCode: rawSession.activeProdCode,
                name: rawSession.activeName,
              },
            },
          }
          const restored = parseAisTokenSession(rawSessionObject)
          expect(restored).toEqual(rawSessionObject)
          expect(Object.isFrozen(restored)).toBe(true)

          const loginBody = {
            username: rawLogin.username,
            environment: 'JDV920',
            role: rawLogin.role,
            ...passwordExpiryFields(rawLogin.expiry, rawLogin.expiryMessage, rawLogin.expiryDays),
            userInfo: {
              token: rawLogin.token,
              alphaName: rawLogin.alphaName,
              addressNumber: rawLogin.addressNumber,
              locale: rawLogin.locale,
            },
          }
          const client = createAisTokenAuthClient({
            baseUrl: 'https://ais.example.com',
            deviceName: 'scanner',
            environment: 'JDV920',
            fetch: async () => jsonReply(loginBody),
          })
          const session = await client.login({
            username: rawLogin.username,
            password: 'secret',
          })
          expect(session.token).toBe(rawLogin.token)
          expect(session.endpoint).toBe('https://ais.example.com/jderest')
          expect(session.deviceName).toBe('scanner')
          expect(session.user.userId).toBe(rawLogin.username)
          expect(session.user.userName).toBe(rawLogin.alphaName)
          expect(session.user.environment).toBe('JDV920')
          expect(session.user.role).toBe(rawLogin.role)
          expect(session.user.locale).toBe(rawLogin.locale)
          expect(session.user.addressNumber).toBe(String(rawLogin.addressNumber))
          if (rawLogin.expiry === 'message') {
            expect(session.passwordExpiryNotice).toBe(rawLogin.expiryMessage)
          } else if (rawLogin.expiry === 'days') {
            expect(session.passwordExpiryNotice).toBe(
              `Your EnterpriseOne password expires in ${rawLogin.expiryDays} ${rawLogin.expiryDays === 1 ? 'day' : 'days'}.`,
            )
          } else {
            expect(session.passwordExpiryNotice).toBeUndefined()
          }

          const query = `${encodeURIComponent(rawRuntime.key)}=${encodeURIComponent(rawRuntime.value)}`
          expect(parseQueryString(`?${query}`)).toEqual({ [rawRuntime.key]: rawRuntime.value })

          const header =
            rawRuntime.headerMode === 'plain'
              ? `attachment; filename="${rawRuntime.filename}"`
              : `attachment; filename*=UTF-8''${encodeURIComponent(rawRuntime.filename)}`
          expect(parseContentDispositionFilename(header)).toBe(rawRuntime.filename)

          const wrapper = { value: { internalValue: rawRuntime.value } }
          expect(readDisplayString(wrapper)).toBe(rawRuntime.value.trim())

          const binary = normalizeBinaryReply(
            {
              data: rawRuntime.binaryText,
              mimeType: rawRuntime.mimeType,
              fileName: rawRuntime.fileName,
            },
            'fallback.bin',
            'application/octet-stream',
          )
          expect(binary.bytes).toEqual(utf8Encode(rawRuntime.binaryText))
          expect(binary.mimeType).toBe(rawRuntime.mimeType)
          expect(binary.fileName).toBe(rawRuntime.fileName)
        },
      ),
      { numRuns: 100, seed: 20261229 },
    )
  })
})
