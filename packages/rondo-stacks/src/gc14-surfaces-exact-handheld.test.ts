import { describe, expect, it, vi } from 'vite-plus/test'

import {
  addExactDecimals,
  assembleVerifiedBase64PdfChunks,
  classifyThermalPrintDelivery,
  createExactDecimalFieldCodec,
  createPhotoOutboxDag,
  createSingleFlightAuthCoordinator,
  formatExactDecimal,
  formatIsoCalendarDate,
  parseExactDecimal,
  parseStrictJdeDate,
  sumExactDecimals,
} from './core.ts'

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  const digest = await crypto.subtle.digest('SHA-256', copy)
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

describe('GC-14.1: Exact BigInt decimals, strict JDE dates, FieldCodec & verified chunked Classic Page PDFs', () => {
  it('GC-14.1: preserves exact precision across 15-digit JDE amounts and blank currency without float drift', () => {
    const a = parseExactDecimal('9999999999999.99')
    const b = parseExactDecimal('0.01')
    expect(a.kind).toBe('valid')
    expect(b.kind).toBe('valid')
    if (a.kind !== 'valid' || b.kind !== 'valid') {
      return
    }
    const sum = addExactDecimals(a.value, b.value)
    expect(formatExactDecimal(sum, { scale: 2 })).toBe('10000000000000.00')

    // Classic IEEE-754 trap: 0.10 + 0.20 === 0.30 exact
    const p1 = parseExactDecimal('0.10')
    const p2 = parseExactDecimal('0.20')
    expect(p1.kind === 'valid' && p2.kind === 'valid').toBe(true)
    if (p1.kind === 'valid' && p2.kind === 'valid') {
      expect(formatExactDecimal(sumExactDecimals([p1.value, p2.value]), { scale: 2 })).toBe('0.30')
    }

    // Bidirectional currency codec keeps blank as empty string (never "$0.00") and rejects excess scale
    const codec = createExactDecimalFieldCodec({ kind: 'currency', scale: 2, currencySymbol: '$' })
    expect(codec.formatDisplay(codec.decode(''))).toBe('')
    expect(codec.encodeWire(codec.decode(''))).toBeNull()
    const valid = codec.decode('$12,345.67')
    expect(valid.kind).toBe('valid')
    expect(codec.formatDisplay(valid)).toBe('$12,345.67')
    expect(codec.encodeWire(valid)).toBe('12345.67')
    expect(codec.formatExport(valid)).toBe('12345.67')
    expect(codec.decode('12.345').kind).toBe('invalid')
  })

  it('GC-14.1: rejects impossible DMY/MDY/ISO/Julian dates and parses valid JDE Julian dates', () => {
    expect(parseStrictJdeDate('31/02/2026', 'DMY').kind).toBe('invalid')
    expect(parseStrictJdeDate('2026-02-29', 'ISO').kind).toBe('invalid')
    expect(parseStrictJdeDate('126366', 'ISO').kind).toBe('invalid') // 2026 is not leap year
    const okDmy = parseStrictJdeDate('28/02/2026', 'DMY')
    expect(okDmy.kind).toBe('valid')
    if (okDmy.kind === 'valid') {
      expect(formatIsoCalendarDate(okDmy.value)).toBe('2026-02-28')
    }
    const okJulian = parseStrictJdeDate('126032') // Feb 1, 2026
    expect(okJulian.kind).toBe('valid')
    if (okJulian.kind === 'valid') {
      expect(formatIsoCalendarDate(okJulian.value)).toBe('2026-02-01')
    }
  })

  it('GC-14.1: assembles and SHA-256 verifies chunked base64 Classic Page PDFs and rejects tamper or gaps', async () => {
    const pdfBytes = new TextEncoder().encode('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n')
    const fullB64 = Buffer.from(pdfBytes).toString('base64')
    const expectedSha = await sha256Hex(pdfBytes)
    const mid = Math.floor(fullB64.length / 2)

    const assembled = await assembleVerifiedBase64PdfChunks({
      chunks: [
        { index: 1, totalChunks: 2, base64Data: fullB64.slice(mid) },
        { index: 0, totalChunks: 2, base64Data: fullB64.slice(0, mid) },
      ],
      expectedSha256Hex: expectedSha,
    })
    expect(assembled.ok).toBe(true)
    if (assembled.ok) {
      expect(assembled.sha256Hex).toBe(expectedSha)
      expect(assembled.dataUri.startsWith('data:application/pdf;base64,')).toBe(true)
    }

    // Tampered SHA fails closed
    const badSha = await assembleVerifiedBase64PdfChunks({
      chunks: [{ index: 0, totalChunks: 1, base64Data: fullB64 }],
      expectedSha256Hex: '0'.repeat(64),
    })
    expect(badSha.ok).toBe(false)
    if (!badSha.ok) {
      expect(badSha.reason).toBe('sha256-mismatch')
    }

    // Non-PDF bytes fail closed
    const notPdf = await assembleVerifiedBase64PdfChunks({
      chunks: [
        {
          index: 0,
          totalChunks: 1,
          base64Data: Buffer.from('<html>not pdf</html>').toString('base64'),
        },
      ],
      expectedSha256Hex: await sha256Hex(new TextEncoder().encode('<html>not pdf</html>')),
    })
    expect(notPdf.ok).toBe(false)
    if (!notPdf.ok) {
      expect(notPdf.reason).toBe('invalid-pdf-header')
    }
  })
})

describe('GC-14.3: Handheld single-flight 444 auth, Photo Outbox DAG & honest thermal printer truth', () => {
  it('GC-14.3: deduplicates concurrent 444 re-auth prompts and auto-resumes only proven not-sent operations', async () => {
    const auth = createSingleFlightAuthCoordinator()
    let resolveLogin!: (ok: boolean) => void
    const loginSpy = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveLogin = resolve
        }),
    )

    const p1 = auth.handleHttp444(loginSpy)
    const p2 = auth.handleHttp444(loginSpy)
    expect(auth.phase()).toBe('reauthenticating')
    expect(loginSpy).toHaveBeenCalledTimes(1)

    resolveLogin(true)
    expect(await Promise.all([p1, p2])).toEqual([true, true])
    expect(auth.phase()).toBe('session-ready')
    expect(auth.reauthInvocations()).toBe(1)

    const plan = auth.planPostReauthRecovery([
      { id: 'op-unsent', dispatch: 'not-sent' },
      { id: 'op-sent', dispatch: 'sent' },
      { id: 'op-uncertain', dispatch: 'uncertain' },
    ])
    expect(plan.autoResumeIds).toEqual(['op-unsent'])
    expect(plan.reconcileRequiredIds).toEqual(['op-sent', 'op-uncertain'])
  })

  it('GC-14.3: drains parent mutation before deferred F00165 photo upload, resolves symbolic moKey, and guards blob GC until confirmed', async () => {
    const dag = createPhotoOutboxDag()
    const blobSha = 'a'.repeat(64)
    dag.enqueueParent('po-receipt-1')
    dag.enqueueDeferredPhoto({
      opId: 'photo-1',
      dependsOnOpId: 'po-receipt-1',
      blobSha256: blobSha,
      moKeyTemplate: 'GT4312|{{parent.orderNumber}}|{{parent.lineNumber}}',
    })
    expect(dag.canGarbageCollectBlob(blobSha)).toBe(false)

    const uploadedMoKeys: string[] = []
    const res = await dag.drain({
      runParent: async () => ({ orderNumber: '88041', lineNumber: '1.000' }),
      verifyBlobSha256: async (sha) => sha === blobSha,
      uploadPhoto: async ({ resolvedMoKey }) => {
        uploadedMoKeys.push(resolvedMoKey)
        return { sequence: '1' }
      },
    })
    expect(res.confirmedOpIds).toEqual(['po-receipt-1', 'photo-1'])
    expect(uploadedMoKeys).toEqual(['GT4312|88041|1.000'])
    expect(dag.canGarbageCollectBlob(blobSha)).toBe(true)
  })

  it('GC-14.3: classifies raw TCP :9100 ZPL with pre-send ~HS as sent-unconfirmed (never Printed)', () => {
    const rawTcp = classifyThermalPrintDelivery({
      transport: 'tcp-9100',
      bytesSent: true,
      preSendHsReady: true,
    })
    expect(rawTcp.status).toBe('sent-unconfirmed')
    expect(rawTcp.confirmed).toBe(false)
    expect(rawTcp.displayLabel).not.toBe('Printed')

    const verified = classifyThermalPrintDelivery({
      transport: 'tcp-9100',
      bytesSent: true,
      preSendHsReady: true,
      barcodeScanBackConfirmed: true,
    })
    expect(verified.status).toBe('confirmed-printed')
    expect(verified.confirmed).toBe(true)
  })
})
