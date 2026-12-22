/**
 * Offline reference oracle ONLY; not a live policy or authorization mechanism.
 * The actual policy exports live in core/examples/policy.rs. The parity tests
 * compare those WebAssembly decisions against this independent calculation.
 * No timers, effects, persistence, dispatch, cancellation or automatic approval.
 * Times are nonnegative safe integer milliseconds in one caller-supplied clock
 * domain. Clock regression saturates elapsed time at zero, like Rust Duration.
 * Millisecond precision and safe-integer limits are narrower than Rust Duration.
 */
export type WaitJob = 'working' | 'data' | 'human' | 'capacity' | 'stopped' | 'complete'
export type DataWaitObservation = Readonly<{ sinceMs: number | null; expired: boolean }>

const BUFFER_MS = 900000
const DATA_WAIT_MS = 300000

function milliseconds(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError('Expected nonnegative safe integer milliseconds')
  return value
}

function elapsed(nowMs: number, startedAtMs: number): number {
  return Math.max(0, milliseconds(nowMs) - milliseconds(startedAtMs))
}

/** Rust tool_overdue: inclusive fifteen-minute buffer after expected tool time. */
export function referenceToolWait(nowMs: number, startedAtMs: number, expectedMs: number): Readonly<{ overdue: boolean }> {
  const elapsedMs = elapsed(nowMs, startedAtMs)
  milliseconds(expectedMs)
  return { overdue: elapsedMs - expectedMs >= BUFFER_MS }
}

/** Rust queue_slipped is strict (>), unlike the tool and missing-data thresholds.
 * Reject unrepresentable estimates instead of silently rounding or emulating the
 * much larger Rust Duration saturation limit.
 */
export function referenceQueueWait(nowMs: number, queuedAtMs: number, backlogMs: number): Readonly<{ estimateMs: number; slipped: boolean }> {
  const elapsedMs = elapsed(nowMs, queuedAtMs)
  const estimateMs = milliseconds(milliseconds(backlogMs) + BUFFER_MS)
  return { estimateMs, slipped: elapsedMs > estimateMs }
}

/** Pure form of Rust DataWait::expired. Feed back sinceMs on EVERY job change
 * and expiry observation, not just periodic polls. At least one data job must
 * exist and all other jobs must be data or complete. Any blocker resets time;
 * completed/empty lists never start it. This does not infer unobserved changes.
 */
export function referenceDataWait(nowMs: number, sinceMs: number | null, jobs: readonly WaitJob[]): DataWaitObservation {
  milliseconds(nowMs)
  if (sinceMs !== null) milliseconds(sinceMs)
  if (!Array.isArray(jobs)) throw new TypeError('Expected a job list')
  for (const job of jobs) {
    if (!['working', 'data', 'human', 'capacity', 'stopped', 'complete'].includes(job)) {
      throw new TypeError('Unknown wait job')
    }
  }
  if (!jobs.includes('data') || jobs.some(job => job !== 'data' && job !== 'complete')) {
    return { sinceMs: null, expired: false }
  }
  const start = sinceMs ?? nowMs
  return { sinceMs: start, expired: elapsed(nowMs, start) >= DATA_WAIT_MS }
}

/** Proposal only: Rust defines no approval timeout. Observe human waiting
 * independently; neither the tool buffer nor missing-data expiry grants consent.
 */
export function referenceApprovalWait(nowMs: number, requestedAtMs: number): Readonly<{ elapsedMs: number; status: 'awaiting-human' }> {
  return { elapsedMs: elapsed(nowMs, requestedAtMs), status: 'awaiting-human' }
}
