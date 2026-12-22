import assert from 'node:assert/strict'
import { test } from 'node:test'
import { referenceDataWait, referenceToolWait, referenceQueueWait, referenceApprovalWait, type WaitJob } from './wait-policy.ts'

test('tool threshold is inclusive at expected duration plus fifteen minutes', () => {
  for (const [now, overdue] of [[960999, false], [961000, true], [961001, true]] as const) {
    assert.equal(referenceToolWait(now, 1000, 60000).overdue, overdue)
  }
  assert.equal(referenceToolWait(1000, 1000, 60000).overdue, false)
})

test('queue threshold is strictly after backlog plus fifteen minutes', () => {
  for (const [now, slipped] of [[960999, false], [961000, false], [961001, true]] as const) {
    assert.deepEqual(referenceQueueWait(now, 1000, 60000), { estimateMs: 960000, slipped })
  }
})

test('all missing starts a continuous five-minute interval; polling never resets it', () => {
  const first = referenceDataWait(1000, null, ['data', 'data'])
  assert.deepEqual(first, { sinceMs: 1000, expired: false })
  for (const [now, expired] of [[300999, false], [301000, true], [301001, true]] as const) {
    assert.deepEqual(referenceDataWait(now, first.sinceMs, ['data', 'complete']), { sinceMs: 1000, expired })
  }
  assert.deepEqual(referenceDataWait(300000, 0, ['data']), { sinceMs: 0, expired: true })
})

test('one working, human, capacity or stopped job resets missing-data time', () => {
  for (const blocker of ['working', 'human', 'capacity', 'stopped'] as const) {
    const reset = referenceDataWait(400000, 1000, ['data', blocker])
    assert.deepEqual(reset, { sinceMs: null, expired: false })
    assert.deepEqual(referenceDataWait(500000, reset.sinceMs, ['data']), { sinceMs: 500000, expired: false })
  }
  for (const jobs of [[], ['complete']] as const) {
    assert.deepEqual(referenceDataWait(400000, 1000, jobs), { sinceMs: null, expired: false })
  }
})

test('approval waits have elapsed time but no timeout or inferred approval', () => {
  for (const now of [300999, 301000, 301001, 901000, 90000000]) {
    assert.deepEqual(referenceApprovalWait(now, 1000), { elapsedMs: now - 1000, status: 'awaiting-human' })
  }
  assert.equal(referenceToolWait(901000, 1000, 0).overdue, true)
  assert.equal(referenceDataWait(901000, null, ['data']).expired, false)
})

test('clock regression saturates elapsed time at zero as Rust DataWait does', () => {
  assert.deepEqual(referenceDataWait(999, 1000, ['data']), { sinceMs: 1000, expired: false })
  assert.deepEqual(referenceApprovalWait(999, 1000), { elapsedMs: 0, status: 'awaiting-human' })
  assert.equal(referenceToolWait(999, 1000, 0).overdue, false)
  assert.equal(referenceQueueWait(999, 1000, 0).slipped, false)
})

test('reject invalid time values in every position without coercion', () => {
  for (const bad of [-1, 0.5, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1, '1000', null, undefined]) {
    const value = bad as number
    for (const call of [
      () => referenceToolWait(value, 0, 0), () => referenceToolWait(0, value, 0), () => referenceToolWait(0, 0, value),
      () => referenceQueueWait(value, 0, 0), () => referenceQueueWait(0, value, 0), () => referenceQueueWait(0, 0, value),
      () => referenceApprovalWait(value, 0), () => referenceApprovalWait(0, value),
      () => referenceDataWait(value, null, ['data']),
    ]) assert.throws(call, RangeError)
    if (bad !== null) assert.throws(() => referenceDataWait(0, value, ['data']), RangeError)
  }
  assert.throws(() => referenceQueueWait(0, 0, Number.MAX_SAFE_INTEGER), RangeError)
})

test('reject invalid job lists, including sparse arrays; do not mutate inputs', () => {
  for (const jobs of [null, 'data', ['unknown'], ['data', undefined], new Array(1)]) {
    assert.throws(() => referenceDataWait(0, null, jobs as readonly WaitJob[]), TypeError)
  }
  const jobs = Object.freeze(['data', 'complete'] as const)
  assert.deepEqual(referenceDataWait(301000, 1000, jobs), referenceDataWait(301000, 1000, jobs))
  assert.deepEqual(jobs, ['data', 'complete'])
})
