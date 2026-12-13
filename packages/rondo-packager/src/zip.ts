import { writeZip, type ZipEntry } from '@tamesystems/jde-classic-page'

// Thin compatibility shim over `@tamesystems/jde-classic-page`'s deterministic zip writer.
// Preserves the `Buffer` return type expected by legacy Rondo callers and tests.

export type { ZipEntry }

export function createZip(entries: readonly ZipEntry[]): Buffer {
  const bytes = writeZip(entries)
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}
