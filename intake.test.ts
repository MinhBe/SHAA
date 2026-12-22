import { test } from 'node:test'
import assert from 'node:assert/strict'
import { crc32, deflateRawSync } from 'node:zlib'
import { capture } from './intake.ts'

const source = { path: 'src/main.py', text: 'raise Exception()\r\n' }

test('folder copies exact text, inventories exclusions and hashes all content deterministically', () => {
  const files = [{ ...source }, { path: 'a.c', text: 'int i;' }, { path: 'x.h', text: '\0' }, { path: 'readme', text: 'note' }]
  const snapshot = capture({ kind: 'folder', files })
  assert.deepEqual(snapshot.files, [files[1], source])
  assert.match(snapshot.excluded.join(' '), /readme/)
  assert.match(snapshot.excluded.join(' '), /x\.h/)
  assert.equal(snapshot.partial, true)
  assert.equal(capture({ kind: 'folder', files: files.reverse() }).digest, snapshot.digest)
  files[0].text = 'changed'
  assert.notEqual(capture({ kind: 'folder', files }).digest, snapshot.digest)
  files[3].text = ''
  assert.equal(snapshot.files[1].text, source.text)
})

test('rejects unsafe paths, aliases, too many entries and oversized text', () => {
  for (const path of ['../x.py', '/x.py', 'C:/x.py', 'a\\x.py', 'a//b.c', 'NUL.c', 'src', 'SRC/Main.py']) {
    assert.throws(() => capture({ kind: 'folder', files: [source, { path, text: '' }] }))
  }
  assert.throws(() => capture({ kind: 'folder', files: Array(5000).fill(source) }), /limit/)
  assert.throws(() => capture({ kind: 'folder', files: [{ ...source, text: 'X'.repeat(5_000_000) }] }), /limit/)
})

test('Git requires a full commit and records the unverified pin', () => {
  const input = { kind: 'git', files: [source], commit: 'a'.repeat(40) } as const
  const snapshot = capture({ ...input, files: [source] })
  assert.equal(snapshot.partial, true)
  assert.match(snapshot.excluded.join(' '), /unverified/i)
  assert.match(snapshot.excluded.join(' '), /a{40}/)
  assert.notEqual(snapshot.digest, capture({ ...input, files: [source], commit: 'b'.repeat(64) }).digest)
  assert.throws(() => capture({ ...input, files: [source], commit: 'HEAD' }))
})

function zip(path: string, text: string, method = 0) {
  const name = Buffer.from(path)
  const data = Buffer.from(text)
  const packed = method === 8 ? deflateRawSync(data) : data
  const local = Buffer.alloc(30)
  local.writeUInt32LE(0x04034b50)
  local.writeUInt16LE(20, 4)
  local.writeUInt16LE(method, 8)
  local.writeUInt32LE(crc32(data), 14)
  local.writeUInt32LE(packed.length, 18)
  local.writeUInt32LE(data.length, 22)
  local.writeUInt16LE(name.length, 26)
  const central = Buffer.alloc(46)
  central.writeUInt32LE(0x02014b50)
  local.copy(central, 6, 4)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(1, 8)
  end.writeUInt16LE(1, 10)
  end.writeUInt32LE(central.length + name.length, 12)
  end.writeUInt32LE(local.length + name.length + packed.length, 16)
  return Buffer.concat([local, name, packed, central, name, end])
}

const unpack = (data: Buffer) => capture({ kind: 'zip', archive: data.toString('base64') })

test('stored and raw deflate ZIP preserve source bytes', () => {
  for (const method of [0, 8]) {
    const snapshot = unpack(zip('x.c', 'int x;\r\n', method))
    assert.deepEqual(snapshot.files, [{ path: 'x.c', text: 'int x;\r\n' }])
    assert.equal(snapshot.partial, false)
  }
})

test('ZIP rejects corrupt, unsafe, nested and oversized entries', () => {
  const corrupt = zip('x.c', 'int x;')
  corrupt[33] ^= 1
  assert.throws(() => unpack(corrupt), /CRC/)
  const link = zip('x.c', 'path')
  link.writeUInt16LE(0xa1ff, link.length - 22 - 3 - 8)
  for (const data of [link, zip('../x.c', ''), zip('x.c', 'PK\x03\x04'), zip('x.zip', ''), zip('x.c', '', 9),
    zip('x.c', 'X'.repeat(2_000_000), 8), corrupt.subarray(5)]) assert.throws(() => unpack(data))
  assert.throws(() => capture({ kind: 'zip', archive: '!' + zip('x.c', '').toString('base64') }))
})

test('diff preserves patch and original side coordinates across hunks and files', () => {
  const patch = 'diff --git a/a.py b/b.py\n--- a/a.py\n+++ b/b.py\n@@ -8,2 +8,3 @@\n x\n-y\n+y2\n+z\n@@ -12 +13 @@\n-q\n+t\n--- /dev/null\n+++ b/x.c\n@@ -0,0 +1 @@\n+int x;\n'
  const snapshot = capture({ kind: 'diff', patch })
  assert.equal(snapshot.partial, true)
  assert.equal('patch' in snapshot && snapshot.patch, patch)
  const line = (path: string, n: number) => snapshot.files.find(f => f.path === path)?.text.split('\n')[n - 1]
  assert.equal(line('old/a.py', 9), 'y')
  assert.equal(line('new/b.py', 10), 'z')
  assert.equal(line('new/b.py', 13), 't')
  assert.equal(line('new/x.c', 1), 'int x;')
})

test('diff rejects traversal, mismatched counts and oversized coordinates', () => {
  const patch = '--- a/a.py\n+++ b/a.py\n@@ -1 +1 @@\n-x\n+y'
  for (const bad of [patch.replace('a/a', 'a/../a'), patch.replace('+1', '+1,2'), patch.replace('-1', '-999999999'), patch + '\n+z']) {
    assert.throws(() => capture({ kind: 'diff', patch: bad }))
  }
})
