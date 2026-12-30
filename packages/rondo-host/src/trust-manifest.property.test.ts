import * as fc from 'fast-check'
import { describe, expect, it } from 'vite-plus/test'

import {
  buildStackTrustManifest,
  parseStackTrustManifest,
  parseStackTrustManifestScript,
  renderStackTrustManifestScript,
  stringifyStackTrustManifest,
  trustManifestToVerifyOptions,
  TRUST_MANIFEST_GLOBAL,
  type StackTrustManifest,
  type TrustManifestInput,
  type TrustManifestKeyLifecycleEntry,
} from './trust-manifest.ts'

// R13.A6: trust manifests are parsed once where they enter (shipped script or JSON), so every
// valid manifest must round-trip exactly and every other input must fail closed without throwing.

const keyIdArb = fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9._-]{0,15}$/)
const publicKeyArb = fc
  .uint8Array({ minLength: 32, maxLength: 32 })
  .map((bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(''))
const environmentArb = fc.stringMatching(/^J?[A-Z]{2}\d{3}$/)
const isoArb = fc
  .integer({ min: Date.UTC(2000, 0, 1), max: Date.UTC(2100, 0, 1) })
  .map((ms) => new Date(ms).toISOString())
const keyStateArb: fc.Arbitrary<TrustManifestKeyLifecycleEntry> = fc.record(
  {
    state: fc.constantFrom('active', 'retired', 'compromised'),
    revokedAt: isoArb,
    notAfter: isoArb,
  },
  { requiredKeys: ['state'] },
)

function subsetRecord<T>(keyIds: readonly string[], value: fc.Arbitrary<T>) {
  return fc
    .subarray([...keyIds])
    .chain((ids) => fc.tuple(...ids.map((id) => value.map((v) => [id, v] as const))))
    .map((entries) => Object.fromEntries(entries))
}

const inputArb: fc.Arbitrary<TrustManifestInput> = fc
  .uniqueArray(keyIdArb, { minLength: 1, maxLength: 5 })
  .chain((keyIds) =>
    fc.record(
      {
        publicKeys: fc
          .tuple(...keyIds.map(() => publicKeyArb))
          .map((keys) => Object.fromEntries(keyIds.map((id, i) => [id, keys[i] ?? ''] as const))),
        allowedEnvironments: fc.array(environmentArb, { minLength: 1, maxLength: 4 }),
        keyNotAfter: subsetRecord(keyIds, isoArb),
        revokedKeyIds: fc.subarray(keyIds),
        keyStates: subsetRecord(keyIds, keyStateArb),
      },
      { requiredKeys: ['publicKeys', 'allowedEnvironments'] },
    ),
  )

const manifestArb: fc.Arbitrary<StackTrustManifest> = inputArb.map((input) => {
  const built = buildStackTrustManifest(input)
  if (!built.ok) {
    throw new Error(`Generator produced an invalid manifest: ${built.error}`)
  }
  return built.manifest
})

function expectFailClosed(run: () => ReturnType<typeof parseStackTrustManifest>): void {
  let result: ReturnType<typeof parseStackTrustManifest> | undefined
  expect(() => {
    result = run()
  }).not.toThrow()
  expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/^Trust manifest/) })
}

describe('trust manifest properties (R13.A6)', () => {
  it('builds exactly the manifest it was given, in canonical form', async () => {
    await fc.assert(
      fc.property(inputArb, (input) => {
        const built = buildStackTrustManifest(input)
        expect(built).toEqual({ ok: true, manifest: { version: 1, ...input } })
      }),
    )
  })

  it('round-trips every valid manifest through JSON text and the shipped script', async () => {
    await fc.assert(
      fc.property(manifestArb, (manifest) => {
        const json = stringifyStackTrustManifest(manifest)
        expect(parseStackTrustManifest(json)).toEqual({ ok: true, manifest })
        expect(stringifyStackTrustManifest(JSON.parse(json))).toBe(json)

        const script = renderStackTrustManifestScript(manifest)
        expect(script).not.toContain('<')
        expect(parseStackTrustManifestScript(script)).toEqual({ ok: true, manifest })
        expect(renderStackTrustManifestScript(JSON.parse(json))).toBe(script)
      }),
    )
  })

  it('hands verification exactly the pins, environments and key lifecycle of the manifest', async () => {
    await fc.assert(
      fc.property(manifestArb, (manifest) => {
        const { version, ...pins } = manifest
        expect(version).toBe(1)
        expect(trustManifestToVerifyOptions(manifest)).toEqual(pins)
      }),
    )
  })

  it('fails closed without throwing on arbitrary values, JSON text and scripts', async () => {
    await fc.assert(
      fc.property(fc.anything(), (raw) => {
        const result = parseStackTrustManifest(raw)
        expect(result.ok).toBe(false)
      }),
    )
    await fc.assert(
      fc.property(fc.oneof(fc.string(), fc.json()), (text) => {
        const json = parseStackTrustManifest(text)
        const script = parseStackTrustManifestScript(text)
        expect(json.ok).toBe(false)
        expect(script.ok).toBe(false)
      }),
    )
  })

  it('fails closed on truncated, appended, renamed or doubled scripts', async () => {
    await fc.assert(
      fc.property(manifestArb, fc.nat(), (manifest, cut) => {
        const script = renderStackTrustManifestScript(manifest)
        const closingQuote = script.lastIndexOf('"')
        expectFailClosed(() => parseStackTrustManifestScript(script.slice(0, cut % closingQuote)))
        expectFailClosed(() =>
          parseStackTrustManifestScript(`${script}globalThis.__evil__ = "x";\n`),
        )
        expectFailClosed(() => parseStackTrustManifestScript(`${script}${script}`))
        expectFailClosed(() =>
          parseStackTrustManifestScript(script.replace(TRUST_MANIFEST_GLOBAL, 'trustManifest')),
        )
      }),
    )
  })

  it('fails closed on tampered manifest JSON', async () => {
    await fc.assert(
      fc.property(manifestArb, fc.nat(), (manifest, pick) => {
        const json = stringifyStackTrustManifest(manifest)
        const keyIds = Object.keys(manifest.publicKeys)
        const keyId = keyIds[pick % keyIds.length] ?? ''
        const publicKey = manifest.publicKeys[keyId] ?? ''
        const pinned = `"${keyId}": "${publicKey}"`

        expectFailClosed(() =>
          parseStackTrustManifest(json.replace(pinned, `${pinned},\n    ${pinned}`)),
        )
        expectFailClosed(() =>
          parseStackTrustManifest(json.replace(publicKey, `${publicKey.slice(1)}g`)),
        )
        expectFailClosed(() => parseStackTrustManifest(json.replace(publicKey, publicKey.slice(1))))
        expectFailClosed(() =>
          parseStackTrustManifest(json.replace('"version": 1', '"version": 2')),
        )
        expectFailClosed(() => parseStackTrustManifest(json.slice(0, pick % (json.length - 1))))
        const script = renderStackTrustManifestScript(manifest)
        expectFailClosed(() =>
          parseStackTrustManifestScript(script.replace(publicKey, publicKey.slice(1))),
        )
      }),
    )
  })

  it('never throws on a single-character mutation of a shipped script', async () => {
    await fc.assert(
      fc.property(manifestArb, fc.nat(), fc.string({ maxLength: 2 }), (manifest, at, insert) => {
        const script = renderStackTrustManifestScript(manifest)
        const index = at % script.length
        const mutated = `${script.slice(0, index)}${insert}${script.slice(index + 1)}`
        const result = parseStackTrustManifestScript(mutated)
        if (result.ok) {
          expect(
            parseStackTrustManifestScript(renderStackTrustManifestScript(result.manifest)),
          ).toEqual(result)
        } else {
          expect(result.error).toMatch(/^Trust manifest/)
        }
      }),
    )
  })
})
