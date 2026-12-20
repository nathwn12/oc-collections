import { gunzipSync } from "node:zlib"

const BLOCK = 512
const DEFAULT_MAX_PATH = 512

export type ArchiveErrorKind = "unsafe" | "unsupported-entry" | "limit" | "malformed"

export class ArchiveError extends Error {
  readonly kind: ArchiveErrorKind

  constructor(kind: ArchiveErrorKind, message: string) {
    super(message)
    this.name = "ArchiveError"
    this.kind = kind
  }
}

export interface ArchiveLimits {
  maxBytes: number
  maxFiles: number
  maxPathLength?: number
}

export interface ArchiveFile {
  path: string
  bytes: Uint8Array
}

export interface ArchiveContents {
  files: ArchiveFile[]
  totalBytes: number
}

const UTF8 = new TextDecoder("utf-8")

function display(value: string, max = 160): string {
  const escaped = value.replace(/[\u0000-\u001f\u007f\u0080-\u009f]/g, (c) =>
    `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  )
  return escaped.length > max ? `${escaped.slice(0, max)}…(truncated)` : escaped
}

function readField(field: Uint8Array): string {
  return UTF8.decode(field).replace(/\0+$/, "")
}

function readCString(data: Uint8Array): string {
  return UTF8.decode(data).replace(/\0+$/, "")
}

function isZeroBlock(block: Uint8Array): boolean {
  for (const byte of block) {
    if (byte !== 0) return false
  }
  return true
}

function parseNumeric(field: Uint8Array): number | undefined {
  if (field.length === 0) return undefined
  const first = field[0] ?? 0
  if ((first & 0x80) !== 0) {
    let value = first & 0x7f
    for (let index = 1; index < field.length; index++) {
      value = value * 256 + (field[index] ?? 0)
      if (!Number.isSafeInteger(value)) return undefined
    }
    return value
  }
  const end = field.indexOf(0)
  const text = UTF8.decode(end === -1 ? field : field.subarray(0, end)).trim()
  if (text === "") return 0
  if (!/^[0-7]+$/.test(text)) return undefined
  const value = parseInt(text, 8)
  return Number.isSafeInteger(value) ? value : undefined
}

function verifyChecksum(header: Uint8Array, offset: number): void {
  const expected = parseNumeric(header.subarray(148, 156))
  if (expected === undefined) {
    throw new ArchiveError("malformed", `tar header at offset ${offset} has an unreadable checksum field`)
  }
  let sum = 0
  for (let index = 0; index < BLOCK; index++) {
    sum += index >= 148 && index < 156 ? 0x20 : (header[index] ?? 0)
  }
  if (sum !== expected) {
    throw new ArchiveError("malformed", `tar header at offset ${offset} failed its checksum (expected ${expected}, computed ${sum})`)
  }
}

function parsePax(data: Uint8Array): Record<string, string> {
  const records: Record<string, string> = {}
  let position = 0
  while (position < data.length) {
    if (data[position] === 0) break
    const space = data.indexOf(0x20, position)
    if (space === -1) throw new ArchiveError("malformed", "pax record has no length separator")
    const lengthText = UTF8.decode(data.subarray(position, space))
    if (!/^[1-9][0-9]*$/.test(lengthText)) {
      throw new ArchiveError("malformed", `pax record has an invalid length field (${display(lengthText, 24)})`)
    }
    const length = Number(lengthText)
    if (position + length > data.length) throw new ArchiveError("malformed", "pax record runs past the end of its header block")
    const record = data.subarray(position, position + length)
    if (record[record.length - 1] !== 0x0a) throw new ArchiveError("malformed", "pax record does not end with a newline")
    const equals = record.indexOf(0x3d, space - position)
    if (equals === -1 || equals === space - position + 1) {
      throw new ArchiveError("malformed", "pax record has no key/value separator")
    }
    const key = UTF8.decode(record.subarray(space - position + 1, equals))
    const value = UTF8.decode(record.subarray(equals + 1, record.length - 1))
    records[key] = value
    position += length
  }
  return records
}

function resolveEntryName(raw: string, topLevelLower: string, isDirectory: boolean, maxPathLength: number): string {
  const name = isDirectory ? raw.replace(/\/+$/, "") : raw
  const label = display(name)
  if (name === "") throw new ArchiveError("unsafe", "an archive entry has an empty name")
  if (name.includes("\0")) throw new ArchiveError("unsafe", `an archive entry name contains a NUL byte ("${label}")`)
  if (name.startsWith("/")) throw new ArchiveError("unsafe", `archive entry "${label}" is an absolute path`)
  if (name.includes("\\")) throw new ArchiveError("unsafe", `archive entry "${label}" uses backslashes`)
  const segments = name.split("/")
  for (const segment of segments) {
    if (segment === "" || segment === "." || segment === "..") {
      throw new ArchiveError("unsafe", `archive entry "${label}" contains an empty, "." or ".." path segment`)
    }
  }
  const top = segments[0] as string
  if (top.toLowerCase() !== topLevelLower) {
    throw new ArchiveError(
      "unsafe",
      `archive entry "${label}" is not under the expected top-level directory "${display(topLevelLower)}"`,
    )
  }
  const relative = segments.slice(1)
  for (const segment of relative) {
    if (segment.includes(":")) {
      throw new ArchiveError("unsafe", `archive entry "${label}" contains ":" (a Windows alternate-data-stream separator)`)
    }
  }
  if (relative.length === 0) return ""
  const resolved = relative.join("/")
  if (resolved.length > maxPathLength) {
    throw new ArchiveError("limit", `archive entry path exceeds ${maxPathLength} characters ("${label}")`)
  }
  return resolved
}

function isSizeError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  if (code === "ERR_BUFFER_TOO_LARGE") return true
  const message = error instanceof Error ? error.message : String(error)
  return /larger than|maxoutputlength|maximum/i.test(message)
}

export function readTarGz(compressed: Uint8Array, topLevel: string, limits: ArchiveLimits): ArchiveContents {
  if (!Number.isSafeInteger(limits.maxBytes) || limits.maxBytes <= 0) {
    throw new ArchiveError("limit", "the archive reader needs a positive maxBytes cap")
  }
  if (!Number.isSafeInteger(limits.maxFiles) || limits.maxFiles <= 0) {
    throw new ArchiveError("limit", "the archive reader needs a positive maxFiles cap")
  }
  if (topLevel === "" || topLevel.includes("/") || /[\u0000-\u001f]/.test(topLevel)) {
    throw new ArchiveError("unsafe", `invalid archive top-level directory "${display(topLevel)}"`)
  }
  const maxPathLength = limits.maxPathLength ?? DEFAULT_MAX_PATH
  const topLevelLower = topLevel.toLowerCase()

  let tar: Buffer
  try {
    tar = gunzipSync(compressed, { maxOutputLength: limits.maxBytes })
  } catch (error) {
    if (isSizeError(error)) {
      throw new ArchiveError("limit", `the repository snapshot exceeds the ${limits.maxBytes}-byte uncompressed cap`)
    }
    throw new ArchiveError("malformed", `the repository snapshot is not readable gzip data (${display(error instanceof Error ? error.message : String(error), 120)})`)
  }
  if (tar.length > limits.maxBytes) {
    throw new ArchiveError("limit", `the repository snapshot exceeds the ${limits.maxBytes}-byte uncompressed cap`)
  }
  if (tar.length % BLOCK !== 0 || tar.length === 0) {
    throw new ArchiveError("malformed", `the repository snapshot is not a whole number of ${BLOCK}-byte tar blocks`)
  }

  const files: ArchiveFile[] = []
  const seen = new Set<string>()
  let totalBytes = 0
  let offset = 0
  let pendingName: string | undefined
  let pendingPax: Record<string, string> | undefined

  while (offset + BLOCK <= tar.length) {
    const header = tar.subarray(offset, offset + BLOCK)
    if (isZeroBlock(header)) break
    const typeByte = header[156] ?? 0
    const type = typeByte === 0 ? "\\0" : String.fromCharCode(typeByte)

    const magic = readField(header.subarray(257, 263))
    if (!magic.startsWith("ustar")) {
      throw new ArchiveError("malformed", `tar header at offset ${offset} has unrecognised magic "${display(magic, 16)}"`)
    }
    verifyChecksum(header, offset)

    const size = parseNumeric(header.subarray(124, 136))
    if (size === undefined) throw new ArchiveError("malformed", `tar header at offset ${offset} has an unreadable size field`)
    const dataStart = offset + BLOCK
    if (dataStart + size > tar.length) {
      throw new ArchiveError("malformed", `tar entry at offset ${offset} declares ${size} bytes but the archive ends early`)
    }
    const data = tar.subarray(dataStart, dataStart + size)
    offset = dataStart + Math.ceil(size / BLOCK) * BLOCK

    if (typeByte === 0x78) {
      pendingPax = parsePax(data)
      continue
    }
    if (typeByte === 0x67) continue
    if (typeByte === 0x4c) {
      pendingName = readCString(data)
      continue
    }
    if (typeByte === 0x4b) continue

    const fieldName = joinUstarName(header)
    const rawName = pendingName ?? pendingPax?.["path"] ?? fieldName
    pendingName = undefined
    pendingPax = undefined

    const isDirectory = typeByte === 0x35 || rawName.endsWith("/")
    const resolved = resolveEntryName(rawName, topLevelLower, isDirectory, maxPathLength)
    if (isDirectory) continue

    if (typeByte !== 0 && typeByte !== 0x30 && typeByte !== 0x37) {
      throw new ArchiveError(
        "unsupported-entry",
        `archive entry "${display(rawName)}" is not a regular file (tar type "${type}"); links and device nodes are never materialized`,
      )
    }
    if (resolved === "") {
      throw new ArchiveError("unsafe", `archive entry "${display(rawName)}" is the top-level directory, not a file`)
    }
    if (seen.has(resolved)) {
      throw new ArchiveError("unsafe", `archive path "${display(resolved)}" appears more than once; refusing an ambiguous snapshot`)
    }
    if (files.length >= limits.maxFiles) {
      throw new ArchiveError("limit", `the repository snapshot holds more than ${limits.maxFiles} files`)
    }
    if (totalBytes + data.byteLength > limits.maxBytes) {
      throw new ArchiveError("limit", `the repository snapshot exceeds the ${limits.maxBytes}-byte uncompressed cap`)
    }
    seen.add(resolved)
    files.push({ path: resolved, bytes: data })
    totalBytes += data.byteLength
  }

  return { files, totalBytes }
}

function joinUstarName(header: Uint8Array): string {
  const prefix = readField(header.subarray(345, 500))
  const name = readField(header.subarray(0, 100))
  return prefix === "" ? name : `${prefix}/${name}`
}
