import assert from 'node:assert/strict'
import { test } from 'node:test'
import { capture } from './intake.ts'
import { checkCitation } from './evidence.ts'
import type { Finding, Snapshot } from './contracts.ts'

const finding = (path = 'a.py', line = 1, quote = 'one'): Finding => ({ path, line, quote, message: 'Not evaluated' })
const folder = (text = 'one\r\n  two \r\n') => capture({ kind: 'folder', files: [{ path: 'a.py', text }] })
const patch = '--- a/a.py\n+++ b/a.py\n@@ -3,3 +5,4 @@\n context\n-removed\n+added\n+\n end\n@@ -10 +20 @@\n-old\n+last\n\\ No newline at end of file\n'

test('matches exact paths and full lines with CRLF delimiters', () => {
  const snapshot = folder()
  assert.equal(checkCitation(snapshot, finding()), true)
  assert.equal(checkCitation(snapshot, finding('a.py', 2, '  two ')), true)
  for (const f of [finding('A.py'), finding('./a.py'), finding('a.py', 2, 'two'), finding('a.py', 1, 'on'), finding('a.py', 1, 'one\r'), finding('a.py', 1, 'one\n')]) {
    assert.equal(checkCitation(snapshot, f), false)
  }
})

test('rejects invalid positions and nonexistent trailing or empty-file lines', () => {
  for (const line of [0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, 3]) {
    assert.equal(checkCitation(folder(), finding('a.py', line, '')), false)
  }
  assert.equal(checkCitation(folder(''), finding('a.py', 1, '')), false)
  assert.equal(checkCitation(folder('\n'), finding('a.py', 1, '')), true)
  assert.equal(checkCitation(folder('one'), finding()), true)
})

test('rejects absent, duplicate, and malformed evidence without throwing', () => {
  const snapshot = folder()
  assert.equal(checkCitation({ ...snapshot, files: [] }, finding()), false)
  assert.equal(checkCitation({ ...snapshot, files: [...snapshot.files, ...snapshot.files] }, finding()), false)
  for (const invalid of [null, {}, { files: [null] }, { files: [{ path: 'a.py', text: null }] }, { ...snapshot, excluded: 'invalid' }]) {
    assert.equal(checkCitation(invalid as unknown as Snapshot, finding()), false)
  }
  for (const invalid of [null, {}, { ...finding(), quote: 2 }, { ...finding(), line: '1' }]) {
    assert.equal(checkCitation(snapshot, invalid as Finding), false)
  }
})

test('maps only evidenced new-side diff lines, including real blank lines', () => {
  const snapshot = capture({ kind: 'diff', patch })
  for (const [line, quote] of [[5, 'context'], [6, 'added'], [7, ''], [8, 'end'], [20, 'last']] as const) {
    assert.equal(checkCitation(snapshot, finding('new/a.py', line, quote)), true)
  }
  for (const f of [finding('old/a.py', 4, 'removed'), finding('a.py', 6, 'added'), finding('new/a.py', 4, ''), finding('new/a.py', 9, ''), finding('new/a.py', 21, ''), finding('new/a.py', 6, 'removed')]) {
    assert.equal(checkCitation(snapshot, f), false)
  }
})

test('requires valid original diff and agreement with snapshot text', () => {
  const snapshot = capture({ kind: 'diff', patch })
  const citation = finding('new/a.py', 6, 'added')
  for (const badPatch of [undefined, '', patch.replace('+5,4', '+5,9'), patch.replace('+added', '+different')]) {
    assert.equal(checkCitation({ ...snapshot, patch: badPatch } as Snapshot, citation), false)
  }
  assert.equal(checkCitation(capture({ kind: 'diff', patch: patch.replaceAll('\n', '\r\n') }), citation), true)
})

test('handles new files, deletion-only patches, renamed paths and literal new/ folder paths', () => {
  const added = capture({ kind: 'diff', patch: '--- /dev/null\n+++ b/b.py\n@@ -0,0 +1 @@\n+\n' })
  assert.equal(checkCitation(added, finding('new/b.py', 1, '')), true)
  const deleted = capture({ kind: 'diff', patch: '--- a/b.py\n+++ /dev/null\n@@ -1 +0,0 @@\n-gone\n' })
  assert.equal(checkCitation(deleted, finding('old/b.py', 1, 'gone')), false)
  const renamed = capture({ kind: 'diff', patch: '--- a/old.py\n+++ b/new.py\n@@ -1 +1 @@\n-before\n+after\n' })
  assert.equal(checkCitation(renamed, finding('new/new.py', 1, 'after')), true)
  const ordinary = capture({ kind: 'folder', files: [{ path: 'new/a.py', text: 'one' }] })
  assert.equal(checkCitation(ordinary, finding('new/a.py')), true)
})

test('does not mutate inputs or evaluate the finding message', () => {
  const snapshot = folder()
  const citation = finding()
  const before = JSON.stringify([snapshot, citation])
  assert.equal(checkCitation(snapshot, citation), true)
  assert.equal(JSON.stringify([snapshot, citation]), before)
})

test('does not mistake hunk content for headers in multi-file patches', () => {
  const patch = '--- a/a.py\n+++ b/a.py\n@@ -1 +1,2 @@\n-old\n+++ b/fake.py\n+first\n--- a/b.py\n+++ b/b.py\n@@ -1 +4 @@\n-old\n+second\n'
  const snapshot = capture({ kind: 'diff', patch })
  assert.equal(checkCitation(snapshot, finding('new/a.py', 1, '++ b/fake.py')), true)
  assert.equal(checkCitation(snapshot, finding('new/b.py', 4, 'second')), true)
  assert.equal(checkCitation(snapshot, finding('new/b.py', 1, '')), false)
  assert.equal(checkCitation({ ...snapshot, patch: patch + patch } as Snapshot, finding('new/b.py', 4, 'second')), false)
})
