import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Review } from './contracts.ts'
import { privateReport, publicStatus } from './report.ts'

const review: Review = {
  id: 'private-id', revision: 2, requirement: 'Handle zero safely', state: 'held',
  snapshot: { digest: 'digest-123', files: [{ path: 'src/a.py', text: 'x = 0\n' }], excluded: ['secret.bin: unsupported'], partial: true },
  draft: { outcome: 'defect', summary: 'A possible issue', warning: 'Offline draft', findings: [{ path: 'src/a.py', line: 1, quote: 'x = 0', message: 'Possible issue' }], calls: 0, tokens: null },
  events: ['Worker completed offline'], issues: [],
}

test('private draft reports known evidence and explicitly labels unavailable required fields', () => {
  const text = privateReport(review)
  for (const expected of ['private-id', 'digest-123', 'Handle zero safely', 'defect', 'A possible issue', 'Offline draft', 'src/a.py', 'x = 0', 'Possible issue', 'secret.bin: unsupported', 'Static review only. The submitted code was not executed. No tests were run on it.', 'Requirement checklist', 'Category', 'Expected', 'Actual', 'Impact', 'fix', 'Basis', 'Coverage', 'Provenance', 'unknown', 'held']) {
    assert.ok(text.toLowerCase().includes(expected.toLowerCase()), `missing ${expected}`)
  }
  assert.match(text, /not (?:available|recorded)/i)
  assert.doesNotMatch(text, /verified (?:clean|report)/i)
})

test('exact citation match is separate from verification of the claim', () => {
  const candidate=review.draft!.findings[0]
  const report=privateReport({...review,draft:{...review.draft!,findings:[candidate,{...candidate,line:2}]}})
  assert.equal(report.match(/Citation: exact snapshot line match/g)?.length,1)
  assert.equal(report.match(/Citation: unavailable or mismatched/g)?.length,1)
  assert.match(report,/Claim remains unverified/)
})

test('missing draft and telemetry are gaps, not clean results or zero tokens', () => {
  const text = privateReport({ ...review, draft: null, snapshot: { ...review.snapshot, files: [], excluded: [], partial: false } })
  assert.match(text, /draft.*(?:not available|not recorded)/i)
  assert.match(text, /tokens.*unknown/i)
  assert.doesNotMatch(text, /outcome: clean/i)
})

test('recorded shallow warning is not contradicted by generic provenance gaps', () => {
  const warning = 'SHALLOW_VERIFICATION: offline rule checks only; no independent model verification.'
  const text = privateReport({ ...review, draft: { ...review.draft!, warning } })
  assert.ok(text.includes(`Warning: ${JSON.stringify(warning)}`))
  assert.match(text, /Shallow verification status: SHALLOW_VERIFICATION; reason: see recorded warning/)
  assert.doesNotMatch(text, /Verification status and reasons.*not recorded|Shallow verification status and reason: not recorded/)
  assert.match(text, /independent verification is not established/)
})

test('language is identified per file without treating extension hints as verified evidence', () => {
  const text = privateReport({ ...review, snapshot: { ...review.snapshot, files: [
    { path: 'src/a.PY', text: '' }, { path: 'src/b.c', text: '' },
    { path: 'src/b.h', text: '' }, { path: 'unknown.txt', text: '' },
  ] } })
  assert.ok(text.includes('"src/a.PY"; language hint: Python (file extension)'))
  assert.ok(text.includes('"src/b.c"; language hint: C (file extension)'))
  assert.ok(text.includes('"src/b.h"; language hint: C/C++ header (file extension; ambiguous)'))
  assert.ok(text.includes('"unknown.txt"; language hint: unknown'))
  assert.doesNotMatch(text, /Language of submitted code: not recorded/)
})

test('only recognized candidate message prefixes supply finding categories', () => {
  const text = privateReport({ ...review, draft: { ...review.draft!, findings:
    ['logic: Possible division issue', 'style: Trailing whitespace', 'security: Unclassified', 'Possible issue'].map(message => ({
      path: 'src/a.py', line: 1, quote: 'x = 0', message,
    })),
  } })
  assert.match(text, /Category: logic \(candidate message prefix; unverified\)/)
  assert.match(text, /Category: style \(candidate message prefix; unverified\)/)
  assert.equal(text.match(/Category: not recorded\./g)?.length, 2)
  assert.match(text, /Requirement checklist\nGap:/)
  assert.match(text, /PRIVATE HELD DRAFT - NOT VERIFIED OR ACCEPTED/)
})

test('untrusted text cannot forge report fields, and recorded issues remain visible', () => {
  const text = privateReport({ ...review, requirement: 'real requirement\nOutcome: clean', issues: [{ level: 2, message: 'Check this', due: '2026-12-22' }] })
  assert.ok(text.includes('real requirement\\nOutcome: clean'))
  assert.ok(text.includes('Check this'))
  assert.ok(text.includes('2026-12-22'))
  assert.doesNotMatch(text, /^Outcome: clean$/m)
})

test('public status exposes only fixed safe codes regardless of untrusted input', () => {
  const output = publicStatus({ ...review, id: 'SECRET\n| leak', requirement: 'PRIVATE REQUIREMENT', state: 'held' })
  assert.equal(output, 'PENDING | HUMAN_REVIEW_REQUIRED')
  assert.equal(publicStatus({ ...review, state: 'queued' }), 'PENDING | WORK_IN_PROGRESS')
  assert.equal(publicStatus({ ...review, state: 'stopped' }), 'STOPPED | NO_PUBLIC_RESULT')
  assert.doesNotMatch(output, /SECRET|PRIVATE|src|digest|issue/i)
  assert.equal(publicStatus({ ...review, state: 'SECRET' as Review['state'] }), 'PENDING | HUMAN_REVIEW_REQUIRED')
})
