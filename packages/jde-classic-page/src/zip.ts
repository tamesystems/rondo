import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib'

// Minimal deterministic zip writer and reader using only Node built-ins. Timestamps are fixed to
// 1980-01-01 so identical inputs always produce identical zip bytes.

const LOCAL_HEADER_SIGNATURE = 0x04034b50
const CENTRAL_HEADER_SIGNATURE = 0x02014b50
const END_OF_DIRECTORY_SIGNATURE = 0x06054b50
const ZIP_VERSION = 20
const STORE_METHOD = 0
const DEFLATE_METHOD = 8
const UTF8_NAMES_FLAG = 0x0800
/** 1980-01-01, the earliest date the DOS zip header format can hold. */
const FIXED_DOS_DATE = 0x0021

const DESCRIPTOR_FLAG = 0x0008
const DESCRIPTOR_SIGNATURE = 0x08074b50
const DEFLATE_OPTION_FLAGS = 0x0006
const DECODED_BYTES_MAX = 64 * 1024 * 1024
const ENTRY_COUNT_MAX = 0xffff
const ARCHIVE_BYTES_MAX = 0xffffffff
const EOCD_MIN_BYTES = 22
const EOCD_MAX_SEARCH_BYTES = 22 + 0xffff

/**
 * Single file entry inside a zip archive.
 *
 * @public
 */
export interface ZipEntry {
  readonly path: string
  readonly data: Uint8Array
}

function assertValidEntryPath(path: string): void {
  if (path === '' || path.startsWith('/') || /^[A-Za-z]:/.test(path) || path.includes('\\')) {
    throw new Error(`Invalid zip entry path "${path}": must be relative with forward slashes`)
  }
  const segments = path.split('/')
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    throw new Error(`Invalid zip entry path "${path}": path traversal segments are not allowed`)
  }
}

function commonFields(name: Buffer, data: Uint8Array, compressed: Uint8Array): Buffer {
  const fields = Buffer.alloc(26)
  fields.writeUInt16LE(ZIP_VERSION, 0)
  fields.writeUInt16LE(UTF8_NAMES_FLAG, 2)
  fields.writeUInt16LE(DEFLATE_METHOD, 4)
  fields.writeUInt16LE(0, 6)
  fields.writeUInt16LE(FIXED_DOS_DATE, 8)
  fields.writeUInt32LE(crc32(data), 10)
  fields.writeUInt32LE(compressed.length, 14)
  fields.writeUInt32LE(data.length, 18)
  fields.writeUInt16LE(name.length, 22)
  fields.writeUInt16LE(0, 24)
  return fields
}

function localHeader(fields: Buffer): Buffer {
  const signature = Buffer.alloc(4)
  signature.writeUInt32LE(LOCAL_HEADER_SIGNATURE, 0)
  return Buffer.concat([signature, fields])
}

function centralHeader(fields: Buffer, offsetBytes: number): Buffer {
  const start = Buffer.alloc(6)
  start.writeUInt32LE(CENTRAL_HEADER_SIGNATURE, 0)
  start.writeUInt16LE(ZIP_VERSION, 4)
  const end = Buffer.alloc(14)
  end.writeUInt32LE(offsetBytes, 10)
  return Buffer.concat([start, fields, end])
}

function endOfDirectory(entryCount: number, directoryBytes: number, offsetBytes: number): Buffer {
  const record = Buffer.alloc(EOCD_MIN_BYTES)
  record.writeUInt32LE(END_OF_DIRECTORY_SIGNATURE, 0)
  record.writeUInt16LE(entryCount, 8)
  record.writeUInt16LE(entryCount, 10)
  record.writeUInt32LE(directoryBytes, 12)
  record.writeUInt32LE(offsetBytes, 16)
  return record
}

function checkDecodedBytes(bytes: number): void {
  if (bytes > DECODED_BYTES_MAX) {
    throw new Error('Zip archive exceeds the 64 MiB decoded size limit')
  }
}

function checkWriterLimits(entries: readonly ZipEntry[]): void {
  let archiveBytes = EOCD_MIN_BYTES
  let decodedBytes = 0
  for (const { path, data } of entries) {
    const nameBytes = Buffer.byteLength(path, 'utf8')
    if (nameBytes > 0xffff) {
      throw new Error('Zip entry name exceeds 65535 UTF-8 bytes')
    }
    decodedBytes += data.length
    checkDecodedBytes(decodedBytes)
    // zlib compressBound for default settings, also an upper bound for raw DEFLATE.
    const n = data.length
    const payloadBound = n + (n >>> 12) + (n >>> 14) + (n >>> 25) + 13
    archiveBytes += 30 + 46 + 2 * nameBytes + payloadBound
    if (archiveBytes > ARCHIVE_BYTES_MAX) {
      throw new Error('Too large for a zip archive')
    }
    assertValidEntryPath(path)
  }
}

/**
 * Writes a deterministic DEFLATE-compressed zip archive with fixed DOS timestamps so identical
 * inputs always produce identical bytes.
 *
 * @public
 */
export function writeZip(entries: readonly ZipEntry[]): Uint8Array {
  if (entries.length > ENTRY_COUNT_MAX) {
    throw new Error('Too many files for a zip archive')
  }
  checkWriterLimits(entries)
  const body: Buffer[] = []
  const directory: Buffer[] = []
  let offsetBytes = 0
  for (const { path, data } of entries) {
    const name = Buffer.from(path, 'utf8')
    const compressed = deflateRawSync(data)
    const fields = commonFields(name, data, compressed)
    const record = Buffer.concat([localHeader(fields), name, compressed])
    body.push(record)
    directory.push(centralHeader(fields, offsetBytes), name)
    offsetBytes += record.length
  }
  const directoryBuffer = Buffer.concat(directory)
  const end = endOfDirectory(entries.length, directoryBuffer.length, offsetBytes)
  const combined = Buffer.concat([...body, directoryBuffer, end])
  return new Uint8Array(combined.buffer, combined.byteOffset, combined.byteLength)
}

function findEndOfCentralDirectory(buf: Buffer): number {
  const minOffset = Math.max(0, buf.length - EOCD_MAX_SEARCH_BYTES)
  for (let offset = buf.length - EOCD_MIN_BYTES; offset >= minOffset; offset -= 1) {
    if (buf.readUInt32LE(offset) === END_OF_DIRECTORY_SIGNATURE) {
      const commentLength = buf.readUInt16LE(offset + 20)
      if (offset + EOCD_MIN_BYTES + commentLength === buf.length) {
        return offset
      }
    }
  }
  throw new Error('Invalid zip archive: missing End of Central Directory record')
}

function decodeEntryPayload(
  method: number,
  compressed: Uint8Array,
  expectedSize: number,
  expectedCrc: number,
  path: string,
): Uint8Array {
  let raw: Buffer
  if (method === STORE_METHOD) {
    if (compressed.length !== expectedSize) {
      throw new Error(`Stored zip entry "${path}" has inconsistent sizes`)
    }
    raw = Buffer.from(compressed)
  } else if (method === DEFLATE_METHOD) {
    raw = inflateRawSync(compressed, { maxOutputLength: Math.max(1, expectedSize) })
  } else {
    throw new Error(`Unsupported zip compression method ${method} for "${path}"`)
  }
  if (raw.length !== expectedSize) {
    throw new Error(
      `Zip entry "${path}" size mismatch: expected ${expectedSize}, got ${raw.length}`,
    )
  }
  if (crc32(raw) !== expectedCrc) {
    throw new Error(`Zip entry "${path}" CRC32 checksum mismatch`)
  }
  return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
}

interface CentralEntry {
  readonly name: Buffer
  readonly flags: number
  readonly method: number
  readonly compressedSize: number
  readonly uncompressedSize: number
  readonly crc: number
}

function checkDescriptor(body: Buffer, offset: number, entry: CentralEntry): void {
  const matches = (start: number) =>
    start + 12 <= body.length &&
    body.readUInt32LE(start) === entry.crc &&
    body.readUInt32LE(start + 4) === entry.compressedSize &&
    body.readUInt32LE(start + 8) === entry.uncompressedSize
  if (matches(offset)) {
    return
  }
  if (
    offset + 16 <= body.length &&
    body.readUInt32LE(offset) === DESCRIPTOR_SIGNATURE &&
    matches(offset + 4)
  ) {
    return
  }
  throw new Error('Invalid zip data descriptor')
}

function checkLocalIdentity(
  body: Buffer,
  localOffset: number,
  name: Buffer,
  entry: CentralEntry,
): void {
  const supportedFlags =
    UTF8_NAMES_FLAG | DESCRIPTOR_FLAG | (entry.method === DEFLATE_METHOD ? DEFLATE_OPTION_FLAGS : 0)
  if (
    (entry.flags & ~supportedFlags) !== 0 ||
    body.readUInt16LE(localOffset + 6) !== entry.flags ||
    body.readUInt16LE(localOffset + 8) !== entry.method ||
    !name.equals(entry.name)
  ) {
    throw new Error(`Inconsistent or unsupported zip header for "${entry.name.toString('utf8')}"`)
  }
}

function readLocalEntry(body: Buffer, localOffset: number, entry: CentralEntry): ZipEntry {
  const path = entry.name.toString('utf8')
  assertValidEntryPath(path)
  if (localOffset + 30 > body.length || body.readUInt32LE(localOffset) !== LOCAL_HEADER_SIGNATURE) {
    throw new Error(`Invalid local file header for "${path}"`)
  }
  const nameStart = localOffset + 30
  const nameEnd = nameStart + body.readUInt16LE(localOffset + 26)
  const dataStart = nameEnd + body.readUInt16LE(localOffset + 28)
  const dataEnd = dataStart + entry.compressedSize
  if (dataEnd > body.length) {
    throw new Error(`Truncated zip payload for "${path}"`)
  }
  checkLocalIdentity(body, localOffset, body.subarray(nameStart, nameEnd), entry)
  const hasDescriptor = (entry.flags & DESCRIPTOR_FLAG) !== 0
  const matchesField = (offset: number, value: number) => {
    const local = body.readUInt32LE(localOffset + offset)
    return local === value || (hasDescriptor && local === 0)
  }
  if (
    !matchesField(14, entry.crc) ||
    !matchesField(18, entry.compressedSize) ||
    !matchesField(22, entry.uncompressedSize)
  ) {
    throw new Error(`Zip entry "${path}" size or CRC32 mismatch between headers`)
  }
  if (hasDescriptor) {
    checkDescriptor(body, dataEnd, entry)
  }
  const compressed = body.subarray(dataStart, dataEnd)
  const data = decodeEntryPayload(entry.method, compressed, entry.uncompressedSize, entry.crc, path)
  return { path, data }
}

/**
 * Reads and verifies entries from a standard 32-bit zip archive (STORED or DEFLATE). Checks
 * central/local headers, uncompressed byte counts, and CRC32 checksums.
 *
 * @public
 */
export function readZipEntries(archive: Uint8Array): readonly ZipEntry[] {
  const buf = Buffer.from(archive.buffer, archive.byteOffset, archive.byteLength)
  const eocdOffset = findEndOfCentralDirectory(buf)
  const entryCount = buf.readUInt16LE(eocdOffset + 10)
  const directoryOffset = buf.readUInt32LE(eocdOffset + 16)

  if (
    buf.readUInt16LE(eocdOffset + 4) !== 0 ||
    buf.readUInt16LE(eocdOffset + 6) !== 0 ||
    buf.readUInt16LE(eocdOffset + 8) !== entryCount ||
    directoryOffset + buf.readUInt32LE(eocdOffset + 12) !== eocdOffset
  ) {
    throw new Error('Invalid single-disk zip directory')
  }
  const body = buf.subarray(0, directoryOffset)
  let decodedBytes = 0
  const entries: ZipEntry[] = []
  let cursor = directoryOffset

  for (let index = 0; index < entryCount; index += 1) {
    if (cursor + 46 > eocdOffset || buf.readUInt32LE(cursor) !== CENTRAL_HEADER_SIGNATURE) {
      throw new Error('Invalid central directory header in zip archive')
    }
    const method = buf.readUInt16LE(cursor + 10)
    const expectedCrc = buf.readUInt32LE(cursor + 16)
    const compressedSize = buf.readUInt32LE(cursor + 20)
    const uncompressedSize = buf.readUInt32LE(cursor + 24)
    const nameLen = buf.readUInt16LE(cursor + 28)
    const extraLen = buf.readUInt16LE(cursor + 30)
    const commentLen = buf.readUInt16LE(cursor + 32)
    const localOffset = buf.readUInt32LE(cursor + 42)
    const pathStart = cursor + 46
    const pathEnd = pathStart + nameLen
    const next = pathEnd + extraLen + commentLen
    if (next > eocdOffset) {
      throw new Error('Truncated central directory entry in zip archive')
    }
    if (buf.readUInt16LE(cursor + 34) !== 0) {
      throw new Error('Unsupported multi-disk zip entry')
    }
    decodedBytes += uncompressedSize
    checkDecodedBytes(decodedBytes)
    entries.push(
      readLocalEntry(body, localOffset, {
        name: buf.subarray(pathStart, pathEnd),
        flags: buf.readUInt16LE(cursor + 8),
        method,
        compressedSize,
        uncompressedSize,
        crc: expectedCrc,
      }),
    )
    cursor = next
  }
  if (cursor !== eocdOffset) {
    throw new Error('Zip entry count does not match the directory length')
  }
  return entries
}
