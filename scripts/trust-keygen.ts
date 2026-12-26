import {
  buildStackTrustManifest,
  renderStackTrustManifestScript,
  stringifyStackTrustManifest,
} from '../packages/rondo-host/src/trust-manifest.ts'
import { generateEd25519SigningKeyPair } from '../packages/rondo-stacks/src/spec-signing.ts'

function readFlag(args: readonly string[], prefix: string): string | undefined {
  const hit = args.find((arg) => arg.startsWith(prefix))
  return hit !== undefined ? hit.slice(prefix.length).trim() : undefined
}

function main(): void {
  const args = process.argv.slice(2)
  const now = new Date()
  const ym = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`
  const keyId = readFlag(args, '--key-id=') || `rondo-prod-${ym}`
  const envRaw = readFlag(args, '--env=') || 'JPD920'
  const notAfter = readFlag(args, '--not-after=')
  const jsonOutput = args.includes('--json')
  const allowedEnvironments = envRaw
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '')

  const pair = generateEd25519SigningKeyPair()
  const built = buildStackTrustManifest({
    publicKeys: { [keyId]: pair.publicKeyHex },
    allowedEnvironments,
    ...(notAfter ? { keyNotAfter: { [keyId]: notAfter } } : {}),
  })
  if (!built.ok) {
    process.stderr.write(`error: ${built.error}\n`)
    process.exitCode = 1
    return
  }
  const manifestJson = stringifyStackTrustManifest(built.manifest)
  const manifestScript = renderStackTrustManifestScript(built.manifest)

  if (jsonOutput) {
    process.stdout.write(
      `${JSON.stringify(
        {
          keyId,
          privateKeyHex: pair.privateKeyHex,
          publicKeyHex: pair.publicKeyHex,
          trustManifest: built.manifest,
          trustManifestScript: manifestScript,
        },
        null,
        2,
      )}\n`,
    )
    return
  }

  process.stdout.write(
    [
      `Generated Ed25519 signing key pair for keyId="${keyId}"`,
      '',
      'PRIVATE KEY (store in password vault / CI secret — NEVER commit or bake into artifacts):',
      `  ${pair.privateKeyHex}`,
      '',
      'PUBLIC KEY (safe to pin in trust-manifest.js / Ignition trust.json / Android MDM):',
      `  ${pair.publicKeyHex}`,
      '',
      '--- trust-manifest.json ---',
      manifestJson.trimEnd(),
      '',
      '--- trust-manifest.js (Classic Page Player) ---',
      manifestScript.trimEnd(),
      '',
    ].join('\n'),
  )
}

main()
