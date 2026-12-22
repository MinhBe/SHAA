import { createHash } from 'node:crypto'
import { isUtf8 } from 'node:buffer'
import { crc32, inflateRawSync } from 'node:zlib'
import type { Input, Snapshot, Source } from './contracts.ts'

const maxBytes = 4 * 1024 * 1024
const maxEntries = 512
const maxFile = 1024 * 1024

type Entry = { path: string; bytes: Buffer; directory?: boolean }

function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new Error(reason)
}

function safePath(path: string) {
  check(typeof path === 'string' && path.length <= 512 && path.isWellFormed(), 'Invalid path')
  const parts = path.split('/')
  check(parts.length <= 32 && parts.every(part => part && !/[<>:"\\|?*\x00-\x1f\x7f]|[. ]$/.test(part)
    && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)), 'Unsafe path')
  return path.normalize('NFC')
}

function supplied(files?: Source[]): Entry[] {
  check(Array.isArray(files) && files.length <= maxEntries, 'Missing files or entry limit exceeded')
  let total = 0
  return files.map(({ path, text }) => {
    check(typeof text === 'string' && text.length <= maxFile && text.isWellFormed(), 'Invalid text or file limit exceeded')
    const size = Buffer.byteLength(text)
    total += size
    check(size <= maxFile && total <= maxBytes, 'Snapshot byte limit exceeded')
    return { path: safePath(path), bytes: Buffer.from(text) }
  })
}

// Single-disk ZIP32. Never materialize archive paths on the host.
function unzip(archive?: string): Entry[] {
  check(typeof archive === 'string' && archive.length <= 4 * Math.ceil(maxBytes / 3), 'ZIP input limit exceeded')
  const data = Buffer.from(archive, 'base64')
  check(data.length <= maxBytes && data.toString('base64') === archive, 'Invalid base64 ZIP')
  const u16 = (offset: number) => data.readUInt16LE(offset)
  const u32 = (offset: number) => data.readUInt32LE(offset)
  let end = data.length - 22
  while (end >= 0 && data.length - end <= 65557 && u32(end) !== 0x06054b50) end--
  check(end >= 0 && end + 22 + u16(end + 20) === data.length && u32(end + 4) === 0, 'Invalid ZIP end')
  const count = u16(end + 10)
  const central = u32(end + 16)
  check(count === u16(end + 8) && count <= maxEntries && central + u32(end + 12) === end, 'Invalid ZIP directory or entry limit')

  let cursor = central
  let total = 0
  const records = []
  for (let i = 0; i < count; i++) {
    check(cursor + 46 <= end && u32(cursor) === 0x02014b50 && u16(cursor + 34) === 0, 'Invalid ZIP record')
    const flags = u16(cursor + 8)
    const method = u16(cursor + 10)
    const size = u32(cursor + 24)
    const packed = u32(cursor + 20)
    total += size
    check(size <= maxFile && total <= maxBytes, 'ZIP expansion limit exceeded')
    check(!(flags & ~0x080e) && (method === 8 || (method === 0 && size === packed)), 'Unsupported ZIP encoding')
    const name = data.subarray(cursor + 46, cursor + 46 + u16(cursor + 28))
    const mode = u16(cursor + 40) & 0xf000
    const directory = name.at(-1) === 47
    check(isUtf8(name) && (!mode || mode === (directory ? 0x4000 : 0x8000)) && !(u16(cursor + 38) & 0x408)
      && (directory ? size === 0 : !(u16(cursor + 38) & 16)), 'Unsafe ZIP entry')
    const path = safePath(name.toString().replace(/\/$/, ''))
    records.push({ path, name, directory, flags, method, size, packed, crc: u32(cursor + 16), offset: u32(cursor + 42) })
    cursor += 46 + name.length + u16(cursor + 30) + u16(cursor + 32)
  }
  check(cursor === end, 'Malformed ZIP directory')

  // Bound each compressed span before inflation; overlapping records cannot reuse input.
  cursor = 0
  const entries = records.sort((a, b) => a.offset - b.offset).map(record => {
    const { path, name, directory, flags, method, size, packed, crc, offset } = record
    check(offset === cursor && offset + 30 <= central && u32(offset) === 0x04034b50
      && u16(offset + 6) === flags && u16(offset + 8) === method && u16(offset + 26) === name.length
      && data.subarray(offset + 30, offset + 30 + name.length).equals(name), 'Invalid ZIP local header')
    const start = offset + 30 + name.length + u16(offset + 28)
    cursor = start + packed
    let fields = offset + 14
    if (flags & 8) {
      fields = cursor + (u32(cursor) === 0x08074b50 ? 4 : 0)
      cursor = fields + 12
    }
    check(cursor <= central && u32(fields) === crc && u32(fields + 4) === packed && u32(fields + 8) === size, 'ZIP size or CRC mismatch')
    const payload = data.subarray(start, start + packed)
    const bytes = method === 8 ? inflateRawSync(payload, { maxOutputLength: size || 1 }) : payload
    check(bytes.length === size && crc32(bytes) === crc, 'ZIP size or CRC mismatch')
    check(!/\.(zip|jar|tar|gz|tgz|7z|rar|xz|bz2)$/i.test(path) && !/^(PK\x03\x04|PK\x05\x06|PK\x07\x08|\x1f\x8b|Rar!|7z\xbc\xaf)/.test(bytes.toString('latin1', 0, 4)), 'Nested archive')
    return { path, bytes, directory }
  })
  check(cursor === central, 'Unexpected ZIP data')
  return entries
}

type LineRanges = Map<string, [number, number][]>
function diff(patch?: string, ranges?:LineRanges): Entry[] {
  check(typeof patch === 'string' && Buffer.byteLength(patch) <= maxFile && patch.isWellFormed() && !patch.includes('\0'), 'Invalid patch or patch limit exceeded')
  const lines = patch.split(/\r?\n/, 100001)
  check(lines.length <= 100000, 'Patch line limit exceeded')
  const files: Source[] = []
  let i = 0
  let remaining = 200000
  function header(marker: string, prefix: string) {
    const line = lines[i++]
    check(line?.startsWith(marker), 'Expected unified diff header')
    const path = line.slice(4).split('\t', 1)[0]
    return path === '/dev/null' ? null : safePath(path.startsWith(prefix) ? path.slice(2) : path)
  }
  // Blank padding preserves the 1-based coordinates expected by quote validation.
  function position(side: string[], path: string | null, start: number, count: number) {
    if (!count) return
    const gap = start - 1 - side.length
    check(path && gap >= 0 && gap + count <= remaining, 'Invalid or excessive diff coordinates')
    remaining -= gap + count
    side.length += gap
  }
  while (i < lines.length) {
    if (!lines[i]) { i++; continue }
    if (lines[i].startsWith('diff --git ')) {
      i++
      while (/^(index |(?:new file|deleted file|old|new) mode |similarity index |rename (?:from|to) )/.test(lines[i])) i++
    }
    const oldPath = header('--- ', 'a/')
    const newPath = header('+++ ', 'b/')
    const old: string[] = []
    const current: string[] = []
    let changed = false
    while (lines[i]?.startsWith('@@')) {
      const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: .*)?$/.exec(lines[i++])
      check(hunk, 'Invalid diff hunk')
      let before = Number(hunk[2] ?? 1)
      let after = Number(hunk[4] ?? 1)
      position(old, oldPath, Number(hunk[1]), before)
      position(current, newPath, Number(hunk[3]), after)
      if(ranges && newPath && after) {
        const key=`new/${newPath}`
        const list=ranges.get(key)??[]
        list.push([current.length+1,current.length+after])
        ranges.set(key,list)
      }
      while (before || after) {
        const line = lines[i++]
        check(line && /^[ +-]/.test(line), 'Incomplete diff hunk')
        if (line[0] !== '+') { old.push(line.slice(1)); before-- }
        if (line[0] !== '-') { current.push(line.slice(1)); after-- }
        check(before >= 0 && after >= 0, 'Diff count mismatch')
        if (line[0] !== ' ') changed = true
        if (lines[i] === '\\ No newline at end of file') i++
      }
    }
    check(changed, 'Missing diff changes')
    if (old.length) files.push({ path: `old/${oldPath}`, text: old.join('\n') })
    if (current.length) files.push({ path: `new/${newPath}`, text: current.join('\n') })
    check(files.length <= maxEntries, 'Diff file limit exceeded')
  }
  return supplied(files)
}

export function capture(input: Input): Snapshot {
  return captureWithRanges(input)
}

// Rebuild coordinates using the same validated hunk parser as intake. Blank
// padding for omitted lines is not source evidence, even for an empty quote.
export function diffEvidence(patch:string) {
  const ranges:LineRanges=new Map()
  const snapshot=captureWithRanges({kind:'diff',patch},ranges)
  return {snapshot,ranges}
}

function captureWithRanges(input:Input,ranges?:LineRanges):Snapshot {
  const excluded: string[] = []
  let entries: Entry[]
  switch (input.kind) {
    case 'git':
      check(typeof input.commit === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(input.commit) && !/^0+$/.test(input.commit), 'Full Git commit required')
      excluded.push(`Git commit ${input.commit.toLowerCase()}: supplied files unverified`)
      entries = supplied(input.files)
      break
    case 'folder': entries = supplied(input.files); break
    case 'zip': entries = unzip(input.archive); break
    case 'diff':
      entries = diff(input.patch,ranges)
      excluded.push('Diff only: old/ and new/ identify sides; base and omitted lines are unavailable')
      break
    default: throw new Error('Unsupported input kind')
  }

  const files: Source[] = []
  const seen = new Set<string>()
  const regular = new Set<string>()
  const original = input.kind === 'diff' ? { patch: input.patch } : {}
  const hash = createHash('sha256').update(JSON.stringify([input.kind, excluded, original]))
  entries.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
  for (const { path, bytes, directory } of entries) {
    const key = path.toUpperCase()
    check(!seen.has(key), 'Duplicate path')
    seen.add(key)
    hash.update(JSON.stringify([path, !!directory, bytes.length])).update(bytes)
    if (directory) continue
    regular.add(key)
    if (!isUtf8(bytes) || bytes.includes(0)) excluded.push(`${path}: binary or not UTF-8`)
    else if (!/\.(py|c|h)$/i.test(path)) excluded.push(`${path}: unsupported file`)
    else files.push({ path, text: bytes.toString('utf8') })
  }
  for (const key of seen) {
    for (let i = key.indexOf('/'); i !== -1; i = key.indexOf('/', i + 1)) {
      check(!regular.has(key.slice(0, i)), 'File and directory collision')
    }
  }
  check(regular.size, 'No files supplied')
  return { kind:input.kind, files, excluded, digest: hash.digest('hex'), partial: excluded.length > 0, ...original }
}
