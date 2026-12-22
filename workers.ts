import { setImmediate } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { policyDigest, retryFailure } from './policy.ts'
import { citationChecker } from './evidence.ts'
import type { Draft, Finding, Snapshot, ScanProgress } from './contracts.ts'

const warning = 'SHALLOW_VERIFICATION: offline rule checks only; no independent model verification. Independent human review required.'
const disclaimer = 'Static review only. The submitted code was not executed. No tests were run on it.'
const maxFindings = 256
const fingerprint=(url:URL)=>createHash('sha256').update(readFileSync(url)).digest('hex')
const producer=Object.freeze({node:process.version,policy:policyDigest,
  rules:fingerprint(new URL(import.meta.url)),renderer:fingerprint(new URL('./report.ts',import.meta.url))})

// Keep block state across physical lines without altering citation text.
function codeReader(python: boolean) {
  let end = ''
  return (line: string) => {
    let code = ''
    for (let i = 0; i < line.length;) {
      if (end) {
        if (line.startsWith(end, i)) {
          i += end.length
          end = ''
        } else i += end !== '*/' && line[i] === '\\' ? 2 : 1
      } else if (python ? line[i] === '#' : line.startsWith('//', i)) break
      else if (!python && line.startsWith('/*', i)) {
        code += ' '
        end = '*/'
        i += 2
      } else if (line[i] === '"' || line[i] === "'") {
        code += 'S'
        end = python && line.startsWith(line[i].repeat(3), i) ? line[i].repeat(3) : line[i]
        i += end.length
      } else code += line[i++]
    }
    if (end.length === 1 && !line.endsWith('\\')) end = ''
    return code
  }
}

type Job = { snapshot: Snapshot; requirement: string }
async function scan({ snapshot }: Job, signal: AbortSignal, progress?:ScanProgress): Promise<Finding[]> {
  const findings: Finding[] = []
  for (const { path, text } of snapshot.files) {
    if ((snapshot.kind==='diff' || snapshot.patch!==undefined) && !path.startsWith('new/')) continue
    const python = /\.py$/i.test(path)
    if (!python && !/\.[ch]$/i.test(path)) continue
    const read = codeReader(python)
    const lines = text.split(/\r\n?|\n/)
    if(snapshot.kind!=='diff' && snapshot.patch===undefined && lines.at(-1)==='') lines.pop()
    const cursor={path,through:0}
    progress?.push(cursor)
    for (const [index, quote] of lines.entries()) {
      if (index % 1024 === 0) await setImmediate(undefined, { signal })
      const code = read(quote)
      const add = (message: string) => findings.push({ path, line: index + 1, quote, message })
      if (/(?:\/\/?|%)\s*0(?![\w.])/.test(code))
        add('logic: A literal zero divisor can make this operation fail. Check the denominator before division or remainder.')
      if (python && /^\s*(?:async\s+)?def\s+\w+\s*\([^)]*=\s*(?:\[\]|\{\})/.test(code))
        add('logic: A mutable default can share state between calls. Use None and create a fresh collection inside the function.')
      if (!python && /\b(?:if|while)\s*\(\s*\w+\s*=(?!=)/.test(code))
        add('logic: Assignment in a condition changes the value. Use == if a comparison was intended.')
      if ((python && /^\s*\t/.test(code)) || /[ \t]$/.test(quote))
        add('style: Nonstandard whitespace obscures changes. Remove trailing spaces and use spaces for Python indentation.')
      if (!python && /\b(?:if|while|for|switch)\(/.test(code))
        add('style: Add a space before the opening parenthesis to distinguish control flow from a function call.')
      cursor.through=index+1
      if (findings.length >= maxFindings) return findings.slice(0, maxFindings)
    }
  }
  return findings
}

function template({ snapshot }: Job, findings: Finding[], version: number, scanned:ScanProgress): Draft {
  const coverage = findings.length >= maxFindings ? 'Finding limit reached; coverage incomplete.'
    : snapshot.partial || snapshot.excluded.length ? 'Partial scope.' : 'Supplied scope only.'
  return {
    warning, findings, outcome: 'insufficient', calls: 0, tokens: null,
    version, scanned, producer,
    summary: `Offline report v${version}. ${findings.length} possible issues. ${coverage} Limited Python/C logic and style checks; requirement compliance unverified. ${disclaimer}`,
  }
}

type Verdict = 'PASS' | 'FAIL' | 'INSUFFICIENT_EVIDENCE'
type Result<T> = T | Promise<T>
type Roles = {
  assess: (job: Job, signal: AbortSignal) => Result<Finding[]>
  build: (job: Job, signal: AbortSignal, attempt: number) => Result<Finding[]>
  verify: (job: Job, assessment: Finding[], candidate: Finding[]) => Result<Verdict>
  report: (draft: Draft, version: number) => Result<Draft>
  final: (job: Job, draft: Draft, version: number, assessment: Finding[], scanned:ScanProgress) => Result<Verdict>
}

function held(stage: string, reason: string): Draft {
  return {
    warning: `${warning} ${stage}: ${reason}. Escalate to a tester.`,
    summary: `No validated draft available. ${disclaimer}`,
    findings: [], outcome: 'insufficient', calls: 0, tokens: null, producer,
  }
}

// PASS here only means the local consistency gate matched, never release authority.
const offline: Roles = {
  assess: scan,
  build: (job,signal) => scan(job,signal),
  verify: (_, assessment, candidate) => isDeepStrictEqual(assessment, candidate) ? 'PASS' : 'FAIL',
  report: draft => draft,
  final: (job, draft, version, assessment, scanned) => isDeepStrictEqual(draft, template(job, assessment, version, scanned)) ? 'PASS' : 'FAIL',
}

// Per-runner overrides keep doubles out of other reviews; no global provider switch.
export function offlineReview(overrides: Partial<Roles> = {}) {
  const roles = { ...offline, ...overrides }
  return async (snapshot: Snapshot, requirement: string, signal: AbortSignal, record: (stage:string)=>void = () => {}): Promise<Draft> => {
    signal.throwIfAborted()
    if (!requirement.trim() || !snapshot.files.length) return held('Input', 'INSUFFICIENT_EVIDENCE')
    const job = structuredClone({ snapshot, requirement })
    // The verifier commits an assessment before it can see a builder answer.
    record('Offline assessment started.')
    const scanned:ScanProgress=[]
    const assessment = roles.assess===scan ? await scan(job,signal,scanned) : structuredClone(await roles.assess(structuredClone(job), signal))
    signal.throwIfAborted()
    const expected = roles.assess === scan ? assessment : await scan(job, signal,scanned)
    if (!isDeepStrictEqual(assessment, expected)) return held('Disputed assessment', 'INSUFFICIENT_EVIDENCE')
    if (expected.length && !expected.every(citationChecker(job.snapshot))) return held('Source citation', 'INSUFFICIENT_EVIDENCE')

    for (let attempt = 1; attempt <= 4; attempt++) {
      record(`Builder pass ${attempt} started.`)
      const candidate = await roles.build(structuredClone(job), signal, attempt)
      signal.throwIfAborted()
      const verdict = isDeepStrictEqual(candidate, expected)
        ? await roles.verify(structuredClone(job), structuredClone(assessment), structuredClone(candidate)) : 'FAIL'
      signal.throwIfAborted()
      record(`Consistency check ${attempt}: ${verdict}.`)
      if (verdict === 'PASS') break
      if (verdict !== 'FAIL' || !retryFailure(attempt)) return held('Builder', verdict === 'FAIL' ? 'FAIL' : 'INSUFFICIENT_EVIDENCE')
    }

    for (let version = 1; version <= 4; version++) {
      const canonical = template(job, expected, version,scanned)
      const draft = structuredClone(await roles.report(structuredClone(canonical), version))
      signal.throwIfAborted()
      record(`Draft version ${version} prepared.`)
      // Compare the complete deliverable, including every citation, total and status.
      const verdict = isDeepStrictEqual(draft, canonical)
        ? await roles.final(structuredClone(job), structuredClone(draft), version, structuredClone(assessment),structuredClone(scanned)) : 'FAIL'
      signal.throwIfAborted()
      record(`Template check ${version}: ${verdict}. Not independent verification.`)
      if (verdict === 'PASS') return draft
      if (verdict !== 'FAIL') return held('Report', 'INSUFFICIENT_EVIDENCE')
      if (!retryFailure(version)) break
    }
    return held('Report', 'FAIL')
  }
}

export const review = offlineReview()
