import { crc32, deflateRawSync } from 'node:zlib'

// A minimal zip writer, so packaging doesn't depend on a `zip` command being installed. Timestamps
// are fixed, which makes the same build produce the same bytes.

const LOCAL_HEADER_SIGNATURE = 0x04034b50
const CENTRAL_HEADER_SIGNATURE = 0x02014b50
const END_OF_DIRECTORY_SIGNATURE = 0x06054b50
const ZIP_VERSION = 20
const DEFLATE_METHOD = 8
const UTF8_NAMES_FLAG = 0x0800
/** 1980-01-01, the earliest time the format can hold. */
const FIXED_DOS_DATE = 0x0021

/** The 32-bit format's limits, which a build of a few files never approaches. */
const ENTRY_COUNT_MAX = 0xffff
const ARCHIVE_BYTES_MAX = 0xffffffff

export interface ZipEntry {
  readonly path: string
  readonly data: Uint8Array
}

/** The fields the local and central headers share, in the order both store them. */
function commonFields(name: Buffer, data: Uint8Array, compressed: Uint8Array): Buffer {
  const fields = Buffer.alloc(26)
  fields.writeUInt16LE(UTF8_NAMES_FLAG, 2)
  fields.writeUInt16LE(DEFLATE_METHOD, 4)
  fields.writeUInt16LE(0, 6)
  fields.writeUInt16LE(FIXED_DOS_DATE, 8)
  fields.writeUInt32LE(crc32(data), 10)
  fields.writeUInt32LE(compressed.length, 14)
  fields.writeUInt32LE(data.length, 18)
  fields.writeUInt16LE(name.length, 22)
  fields.writeUInt16LE(0, 24)
  fields.writeUInt16LE(ZIP_VERSION, 0)
  return fields
}

function localHeader(fields: Buffer): Buffer {
  const signature = Buffer.alloc(4)
  signature.writeUInt32LE(LOCAL_HEADER_SIGNATURE)
  return Buffer.concat([signature, fields])
}

function centralHeader(fields: Buffer, offsetBytes: number): Buffer {
  const start = Buffer.alloc(6)
  start.writeUInt32LE(CENTRAL_HEADER_SIGNATURE)
  start.writeUInt16LE(ZIP_VERSION, 4)
  // Comment length, disk number, internal and external attributes, then the entry's offset.
  const end = Buffer.alloc(14)
  end.writeUInt32LE(offsetBytes, 10)
  return Buffer.concat([start, fields, end])
}

function endOfDirectory(entryCount: number, directoryBytes: number, offsetBytes: number): Buffer {
  const record = Buffer.alloc(22)
  record.writeUInt32LE(END_OF_DIRECTORY_SIGNATURE, 0)
  record.writeUInt16LE(entryCount, 8)
  record.writeUInt16LE(entryCount, 10)
  record.writeUInt32LE(directoryBytes, 12)
  record.writeUInt32LE(offsetBytes, 16)
  return record
}

export function createZip(entries: readonly ZipEntry[]): Buffer {
  if (entries.length > ENTRY_COUNT_MAX) {
    throw new Error('Too many files for a zip archive')
  }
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
  if (offsetBytes + directoryBuffer.length > ARCHIVE_BYTES_MAX) {
    throw new Error('Too large for a zip archive')
  }
  const end = endOfDirectory(entries.length, directoryBuffer.length, offsetBytes)
  return Buffer.concat([...body, directoryBuffer, end])
}
