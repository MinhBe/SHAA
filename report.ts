import type { Review } from './contracts.ts'
import { citationChecker } from './evidence.ts'
import { diffEvidence } from './intake.ts'

// JSON string quoting keeps untrusted line breaks and control characters within a field.
const value = (text: string) => JSON.stringify(text)

function languageHint(path: string): string {
  if (/\.py$/i.test(path)) return 'Python (file extension)'
  if (/\.c$/i.test(path)) return 'C (file extension)'
  if (/\.h$/i.test(path)) return 'C/C++ header (file extension; ambiguous)'
  return 'unknown'
}

function coverageLines({snapshot,draft}:Review):string[] {
  if(!draft?.scanned) return ['Detailed reviewed and unread ranges, truncation and tool-failure records: not recorded; any recorded scope limitations appear in the summary, exclusions and activity.']
  const cursors=new Map(draft.scanned.map(item=>[item.path,item.through]))
  const diff=snapshot.kind==='diff'||snapshot.patch!==undefined
  const ranges=diff && snapshot.patch ? diffEvidence(snapshot.patch).ranges : undefined
  const rows=['Local rule scan only; not evidence of requirement compliance. Unread ranges refer to supplied current lines only.']
  for(const {path,text} of snapshot.files) {
    if(diff && !path.startsWith('new/')) {rows.push(`- ${value(path)}; removed side excluded from current-code scan.`);continue}
    const through=cursors.get(path)??0
    const read:string[]=[], unread:string[]=[]
    const last=diff || !text ? 0 : text.split(/\r\n?|\n/).length-Number(/[\r\n]$/.test(text))
    for(const [start,end] of ranges?.get(path)??(last?[[1,last]]:[])) {
      if(start<=through) read.push(`${start}-${Math.min(end,through)}`)
      if(end>through) unread.push(`${Math.max(start,through+1)}-${end}`)
    }
    rows.push(`- ${value(path)}; rule-scanned: ${read.join(', ')||'none'}; unread: ${unread.join(', ')||'none'}`)
  }
  return rows
}

export function privateReport(review: Review): string {
  const draft = review.draft
  const attempt=review.attempt
  const matches=citationChecker(review.snapshot)
  const lines = [
    'PRIVATE HELD DRAFT - NOT VERIFIED OR ACCEPTED',
    'This offline draft is evidence for human review, not an approved report.',
    ...(draft?.warning ? [`Warning: ${value(draft.warning)}`] : ['Warning: Verification status and warning reason are not recorded.']),
    draft?.warning.startsWith('SHALLOW_VERIFICATION:')
      ? 'Shallow verification status: SHALLOW_VERIFICATION; reason: see recorded warning; independent verification is not established.'
      : 'Shallow verification status: not recorded; any recorded warning is shown above; independent verification is not established.',
    'Static review only. The submitted code was not executed. No tests were run on it.',
    '',
    'Review details',
    `Review ID: ${value(review.id)}`,
    `Revision: ${review.revision}`,
    `Requester: ${review.owner ? value(review.owner.id) : 'not recorded'}`,
    `Department: ${review.owner ? value(review.owner.department) : 'not recorded'}`,
    `Run approved by: ${review.approvedBy ? value(review.approvedBy) : 'not recorded'}. Run approval is not acceptance.`,
    `Snapshot identity: ${value(review.snapshot.digest)}`,
    `Requirement: ${value(review.requirement)}`,
    `Input kind: ${review.snapshot.kind ?? 'not recorded'}. Scope limited to the supplied snapshot inventory and exclusions below.`,
    'Language of submitted code: file-extension hints in inventory below; content language is not verified.',
    `Report version: ${draft?.version ?? 'not recorded'}.`,
    '',
    'Conclusion',
    `Review state: ${review.state}`,
    `Outcome: ${draft?.outcome ?? 'unknown; draft not available'}`,
    `Summary: ${draft ? value(draft.summary) : 'not available; draft not recorded.'}`,
    'Recorded candidate checks and limitations: see summary and findings; these are not verified conclusions.',
    'Next action: an independent qualified person must review the evidence and all gaps before any release or acceptance.',
    '',
    'Requirement checklist',
    'Gap: no verified requirement-to-evidence mapping. Release is blocked.',
    'Each nonempty request line is listed literally, not interpreted as a verified condition.',
    ...review.requirement.split(/\r\n?|\n/).filter(line=>line.trim()).map((line,i)=>
      `Requirement ${i+1}: ${value(line)} — NOT ASSESSED`),
    '',
    'Findings',
  ]

  if (!draft) lines.push('Draft not available; findings are unknown.')
  else if (!draft.findings.length) lines.push('No candidate findings recorded. This does not establish a clean result.')
  for (const [index, finding] of (draft?.findings ?? []).entries()) {
    const category = /^(logic|style):/.exec(finding.message)?.[1]
    lines.push(
      `Finding ${index + 1}`,
      category ? `Category: ${category} (candidate message prefix; unverified).` : 'Category: not recorded.',
      `File: ${value(finding.path)}`,
      `Line: ${finding.line}`,
      `Quote (unverified candidate): ${value(finding.quote)}`,
      `Candidate message: ${value(finding.message)}`,
      matches(finding) ? 'Citation: exact snapshot line match. Claim remains unverified.'
        : 'Citation: unavailable or mismatched. Do not rely on this candidate.',
      `Diff side: ${review.snapshot.kind==='diff' ? (finding.path.startsWith('new/')?'new':'not confirmed') : 'not applicable or unknown'}.`,
      ...(review.snapshot.kind==='diff' || review.snapshot.patch!==undefined
        ? ['Unknown lexical context: omitted lines may place this quote inside a string or comment. Check the complete source.'] : []),
      'Expected behavior: not recorded. Actual behavior: not recorded.',
      'Verified impact and suggested fix: not recorded; any candidate explanation or advice is in the message above.',
      'Basis and evidence references: not recorded. No tests were run on submitted code.',
    )
  }

  lines.push(
    '', 'Coverage',
    `Snapshot partial: ${review.snapshot.partial ? 'yes' : 'no; this does not establish complete review'}.`,
    'Snapshot file inventory (not proof of review):',
    ...(review.snapshot.files.length ? review.snapshot.files.map(file => `- ${value(file.path)}; language hint: ${languageHint(file.path)}`) : ['- No files recorded; language unknown.']),
    'Exclusions:',
    ...(review.snapshot.excluded.length ? review.snapshot.excluded.map(item => `- ${value(item)}`) : ['- None recorded; completeness is unknown.']),
    ...coverageLines(review),
    '', 'Provenance',
    ...(attempt ? [
      `Offline attempt ${attempt.number}: ${attempt.id}`,
      `Attempt started: ${new Date(attempt.startedAt).toISOString()}`,
      `Attempt elapsed: ${attempt.finishedAt!==undefined && attempt.finishedAt>=attempt.startedAt ? `${attempt.finishedAt-attempt.startedAt} ms` : 'unknown'}`,
    ] : ['Offline attempt: not recorded.']),
    ...(draft?.producer ? [
      'No models used. Assessment and builder use the same local rules, not independent models.',
      `Runtime: Node ${draft.producer.node}`,
      `Offline rules SHA-256: ${draft.producer.rules}`,
      `Report renderer SHA-256: ${draft.producer.renderer}`,
      `Rust policy WASM SHA-256: ${draft.producer.policy}`,
    ] : ['Models and versions by role and tool versions: not recorded.']),
    'Independent verification evidence: not recorded. Local checks and retries are shown in activity.',
    `Recorded model calls: ${draft ? draft.calls : 'unknown'}.`,
    `Tokens: ${draft?.tokens ?? 'unknown'}.`,
    'Recorded activity (not verification):',
    ...(review.events.length ? review.events.map(event => `- ${value(event)}`) : ['- None recorded.']),
    'Recorded issues (not acceptance decisions):',
    ...(review.issues.length ? review.issues.map(issue => `- Level ${issue.level}; due ${value(issue.due)}; ${value(issue.message)}`) : ['- None recorded.']),
    '',
  )
  return lines.join('\n')
}

export function publicStatus(review: Review): string {
  switch (review.state) {
    case 'pending': return 'PENDING | RUN_APPROVAL_REQUIRED'
    case 'waiting': return 'PENDING | INPUT_REQUIRED'
    case 'queued': return 'PENDING | WORK_IN_PROGRESS'
    case 'stopped': return 'STOPPED | NO_PUBLIC_RESULT'
    default: return 'PENDING | HUMAN_REVIEW_REQUIRED'
  }
}
